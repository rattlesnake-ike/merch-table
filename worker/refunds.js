/* Refunds. A show gets called off and the people who paid are owed their money back — without
   having to chase anyone for it. This is the part of "be straight about refunds" that is code
   rather than a promise: the band marks the night off, presses one button, and every person who
   bought a ticket to it is refunded to the card they paid with.

   Deliberately conservative: it refunds ONLY tickets to the named show, never the rest of an
   order (a shirt in the same basket is still coming), it never refunds the same payment twice,
   and it reports every failure by name instead of swallowing it.

   The amount is what the buyer PAID for those tickets, read from Stripe's record of the payment
   (each line's amount_total: after any promotion code, with its tax). Never today's price in the
   catalogue: a promotion code or a price change since the sale made that the wrong number, too
   much (more than the buyer paid; Stripe refuses it, or takes it out of the shirt in the same
   basket) or too little. When the record cannot be read, the order is reported, not guessed at. */

import { stripe } from "./index.js";
import { listOrders, getOrder, paidLines } from "./orders.js";
import { isTicket } from "./tickets.js";

const K = (orderId, productId) => `refunded:${orderId}:${productId}`;
const PAID = (orderId) => `paid:${orderId}`;

/** What the catalogue says this order's tickets to one show cost TODAY, in the smallest currency
 *  unit. Not what anyone paid, so refunds do not use it: see paidForShow. */
export function ticketAmountFor(order, productId, products) {
  let cents = 0;
  for (const part of String(order.items ?? "").split(",").filter(Boolean)) {
    const [pid, vid, qty] = part.split(":");
    if (pid !== productId) continue;
    const p = products.find((x) => x.id === pid);
    if (!p || !isTicket(p)) continue;
    const v = (p.variants ?? []).find((x) => x.id === vid);
    const unit = typeof v?.price === "number" ? v.price : typeof p.price === "number" ? p.price : 0;
    cents += unit * (Number(qty) || 1);
  }
  return cents;
}

/** How many tickets to one show this order holds. Counted, not priced, so a show whose price is
 *  0 today still refunds the people who paid for it before. */
export function ticketCount(order, productId, products) {
  const p = products.find((x) => x.id === productId);
  if (!p || !isTicket(p)) return 0;
  let n = 0;
  for (const part of String(order.items ?? "").split(",").filter(Boolean)) {
    const [pid, , qty] = part.split(":");
    if (pid === productId) n += Number(qty) || 1;
  }
  return n;
}

/** What was paid for one show's tickets, from the order's paid lines. Null when the lines carry
 *  nothing for it: the record and the order disagree, and a person should look. */
export function paidForShow(lines, productId) {
  const mine = (lines ?? []).filter((l) => l.product === productId);
  return mine.length ? mine.reduce((n, l) => n + l.paid, 0) : null;
}

/** The order's paid lines: recorded with the order, or (an order taken before they were) asked of
 *  Stripe once and kept beside it. Kept under their own key, never written into the order, so this
 *  cannot overwrite a tracking number the band saved a moment ago. */
async function linesFor(env, o) {
  if (Array.isArray(o.lines)) return o.lines;
  const kept = await env.STOCK.get(PAID(o.id));
  if (kept) return JSON.parse(kept);
  const list = await stripe(env, "GET", `/checkout/sessions/${encodeURIComponent(o.id)}/line_items?limit=100&expand[]=data.price.product`);
  const lines = paidLines(list);
  if (lines) await env.STOCK.put(PAID(o.id), JSON.stringify(lines), { expirationTtl: 400 * 24 * 3600 });
  return lines;
}

/**
 * Refund everyone who holds a ticket to this show.
 * Returns what happened per order, so the band can see it rather than trust it.
 *
 * Pressing the button twice must not pay anyone twice. The `refunded:` mark below stops a second
 * press once it is visible, but storage can take up to a minute to show it everywhere, so each
 * refund also carries an Idempotency-Key for that order and that show: Stripe answers a repeat of
 * the same key (for 24 hours) with the first refund instead of making another.
 */
export async function refundShow(env, productId, products, { dryRun = false } = {}) {
  const out = { refunded: [], skipped: [], failed: [], total: 0, currency: null };
  if (!env.STOCK) { out.failed.push({ order: null, why: "This store has no storage set up, so orders can't be read." }); return out; }
  const orders = await listOrders(env, 2000);
  for (const o of orders) {
    if (!ticketCount(o, productId, products)) continue;    // nothing for this show in this order
    if (!o.paid) { out.skipped.push({ order: o.id, why: "never paid" }); continue; }
    if (!o.payment) { out.failed.push({ order: o.id, why: "no payment on file to refund" }); continue; }
    if (await env.STOCK.get(K(o.id, productId))) { out.skipped.push({ order: o.id, why: "already refunded" }); continue; }
    let lines;
    try { lines = await linesFor(env, o); } catch { lines = null; }
    if (!lines) { out.failed.push({ order: o.id, email: o.email ?? null, why: "Stripe didn't say what this order paid, so it isn't guessed at: refund it by hand in Stripe" }); continue; }
    const cents = paidForShow(lines, productId);
    if (cents == null) { out.failed.push({ order: o.id, email: o.email ?? null, why: "Stripe's record of this payment has no tickets to this show: check it in Stripe" }); continue; }
    if (!cents) { out.skipped.push({ order: o.id, why: "nothing was paid for these tickets" }); continue; }
    out.currency ??= o.currency ?? null;
    if (dryRun) { out.refunded.push({ order: o.id, email: o.email ?? null, cents, dryRun: true }); out.total += cents; continue; }
    try {
      const r = await stripe(env, "POST", "/refunds", {
        payment_intent: o.payment,
        amount: cents,
        metadata: { reason: "show called off", show: productId, order: o.id },
      }, { idempotencyKey: `refund:${o.id}:${productId}` });
      await env.STOCK.put(K(o.id, productId), JSON.stringify({ at: new Date().toISOString(), refund: r.id, cents }), { expirationTtl: 400 * 24 * 3600 });
      out.refunded.push({ order: o.id, email: o.email ?? null, cents, refund: r.id });
      out.total += cents;
    } catch (e) {
      out.failed.push({ order: o.id, email: o.email ?? null, cents, why: e?.message ?? String(e) });
    }
  }
  return out;
}

/** Has this order already been refunded for this show? */
export async function refundedAt(env, orderId, productId) {
  if (!env.STOCK) return null;
  const raw = await env.STOCK.get(K(orderId, productId));
  return raw ? JSON.parse(raw) : null;
}
