// Money in and money back, end to end through the Worker: what a fan pays for is what the store
// records, counts against stock and refunds. Stripe is replaced by a small fake that keeps the
// rules that matter here (it honours Idempotency-Key, and its line items carry what each line
// was paid); storage by a fake KV that can hold writes back, the way KV does for up to a minute.
//
// These import only what the Worker already exported before 1.2.1, so the same file can be run
// against an older copy to see each of these fail there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker from "../worker/index.js";
import { refundShow } from "../worker/refunds.js";
import { builtProducts } from "../worker/live.js";

// Keys are assembled at runtime: a literal that looks like one trips secret scanners.
const SK = "sk_test_" + "x".repeat(40);
const WHSEC = "whsec_" + "y".repeat(32);

/** KV, with an optional lag: puts to a lagging prefix stay invisible until converge(). */
function fakeKV({ lagging = [] } = {}) {
  const m = new Map(); const held = new Map();
  const lags = (k) => lagging.some((p) => k.startsWith(p));
  return {
    get: async (k) => (m.has(k) ? m.get(k) : null),
    put: async (k, v) => { (lags(k) ? held : m).set(k, String(v)); },
    delete: async (k) => { m.delete(k); held.delete(k); },
    list: async ({ prefix = "" } = {}) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    converge() { for (const [k, v] of held) m.set(k, v); held.clear(); },
    raw: m,
  };
}

/** Stripe, as far as these paths use it. */
function fakeStripe({ sessions = {}, lineItems = {} } = {}) {
  const calls = []; const refunds = []; const byKey = new Map(); let created = null;
  const ok = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
  const fail = (status, message) => new Response(JSON.stringify({ error: { message } }), { status, headers: { "content-type": "application/json" } });
  async function fetch(url, init = {}) {
    const u = new URL(String(url)); const method = init.method ?? "GET"; const h = new Headers(init.headers);
    const key = h.get("idempotency-key"); const body = init.body ? new URLSearchParams(String(init.body)) : null;
    calls.push({ method, path: u.pathname, key, body });
    if (u.hostname !== "api.stripe.com") throw new Error(`unexpected fetch to ${u.hostname}`);
    if (method === "POST" && u.pathname === "/v1/checkout/sessions") { created = body; return ok({ id: "cs_test_new", url: "https://checkout.stripe.com/c/pay/cs_test_new" }); }
    if (method === "POST" && u.pathname === "/v1/refunds") {
      if (key && byKey.has(key)) {   // Stripe's rule: the same key is the same request, answered with the first result
        const first = byKey.get(key);
        return first.body === body.toString() ? ok(first.refund) : fail(400, "Keys for idempotent requests can only be used with the same parameters they were first used with.");
      }
      const refund = { id: `re_${refunds.length + 1}`, object: "refund", amount: Number(body.get("amount")), payment_intent: body.get("payment_intent") };
      refunds.push(refund); if (key) byKey.set(key, { body: body.toString(), refund });
      return ok(refund);
    }
    const li = u.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)\/line_items$/);
    if (method === "GET" && li) return lineItems[li[1]] ? ok(lineItems[li[1]]) : fail(404, "No such checkout session");
    const se = u.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)$/);
    if (method === "GET" && se) return sessions[se[1]] ? ok(sessions[se[1]]) : fail(404, "No such checkout session");
    throw new Error(`unexpected Stripe call ${method} ${u.pathname}`);
  }
  return {
    fetch, calls, refunds,
    get created() { return created; },
    refundedOn: (pi) => refunds.filter((r) => r.payment_intent === pi).reduce((n, r) => n + r.amount, 0),
    posts: () => calls.filter((c) => c.method === "POST" && c.path === "/v1/refunds"),
  };
}

/** Run `fn` with the fake standing in for the network, and put the real fetch back after. */
async function withStripe(s, fn) {
  const real = globalThis.fetch; globalThis.fetch = s.fetch;
  try { return await fn(); } finally { globalThis.fetch = real; }
}

/** A line item as Stripe lists it, expanded to the product checkout created (whose metadata names ours). */
const line = (product, variant, qty, amountTotal) => ({ object: "item", quantity: qty, amount_total: amountTotal, currency: "usd", price: { product: { object: "product", metadata: { product, variant } } } });
const list = (...data) => ({ object: "list", data, has_more: false });

/** A signed webhook delivery, the way Stripe sends one. */
function delivery(event) {
  const raw = JSON.stringify(event); const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", WHSEC).update(`${t}.${raw}`).digest("hex");
  return new Request("https://store.example/api/webhook", { method: "POST", headers: { "stripe-signature": `t=${t},v1=${v1}`, "content-type": "application/json" }, body: raw });
}

// A catalogue for the refund tests, with shows far in the future so no date ever expires these.
const SHOWS = [
  { id: "fri", title: "Friday", price: 1800, variants: [{ id: "advance", title: "Advance", price: 1800 }], show: { date: "2099-01-01" } },
  { id: "sat", title: "Saturday", price: 2500, variants: [{ id: "advance", title: "Advance", price: 2500 }], show: { date: "2099-01-02" } },
  { id: "shirt", title: "Shirt", price: 3000, variants: [{ id: "m", title: "M", price: 3000 }] },
];
/** Orders straight into storage, as recordOrder keeps them. */
function seed(kv, orders) {
  kv.raw.set("orders:index", JSON.stringify(orders.map((o) => o.id)));
  for (const o of orders) kv.raw.set(`order:${o.id}`, JSON.stringify({ paid: true, currency: "usd", status: "to pack", ...o }));
}

// --- checkout -----------------------------------------------------------------------------------

test("the quantity a fan pays for is the quantity the store records: Stripe's page cannot change it", async () => {
  // The bug: every line went to Stripe with adjustable_quantity, so a fan could raise 1 to 4 on
  // Stripe's own page and pay for four, while the order, the packing slip, the stock count and the
  // ticket codes all read the cart's 1 from metadata.items.
  const p = builtProducts.find((x) => !x.hidden && !x.show && !x.bundle && (!x.live_at || Date.parse(x.live_at) <= Date.now()) && x.variants.some((v) => v.available !== false && (typeof v.stock !== "number" || v.stock >= 2)));
  const v = p.variants.find((x) => x.available !== false && (typeof x.stock !== "number" || x.stock >= 2));
  const s = fakeStripe();
  const res = await withStripe(s, () => worker.fetch(new Request("https://store.example/api/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ country: "US", items: [{ product: p.id, variant: v.id, qty: 2 }] }) }), { STRIPE_SECRET_KEY: SK }));
  assert.equal(res.status, 200, await res.clone().text());
  const sent = s.created;
  assert.ok(sent, "checkout asked Stripe for a session");
  const adjustable = [...sent.keys()].filter((k) => k.includes("adjustable_quantity"));
  assert.deepEqual(adjustable, [], "no line may let the buyer change its quantity on Stripe's page");
  assert.equal(sent.get("line_items[0][quantity]"), "2");
  assert.equal(sent.get("metadata[items]"), `${p.id}:${v.id}:2`, "what the store will record is what the buyer pays for");
});
