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
import { builtProducts, sessionSecret } from "../worker/live.js";
import { signToken } from "../worker/admin.js";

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

// --- the webhook: an order is kept, counted once, and remembers what it was paid ----------------

test("a paid order counts against stock once, and its order record survives", async () => {
  // The bug: the webhook's counted-once mark used the key the order record is kept under
  // (`order:<id>`). The record is written first, so the mark always looked set and no sale was
  // ever counted against stock or a ticket allocation; and where storage was slow to show the
  // record, the mark ("1", 30 days) was written over the order itself.
  const p = builtProducts.find((x) => !x.bundle && x.variants.some((v) => typeof v.stock === "number"));
  const v = p.variants.find((x) => typeof x.stock === "number");
  const session = { id: "cs_test_stock", object: "checkout.session", payment_status: "paid", payment_intent: "pi_stock", amount_total: 2 * (v.price ?? p.price), currency: "usd", customer_details: { email: "fan@example.com", name: "A Fan" }, metadata: { items: `${p.id}:${v.id}:2` } };
  const s = fakeStripe({ sessions: { [session.id]: session }, lineItems: { [session.id]: list(line(p.id, v.id, 2, session.amount_total)) } });
  const kv = fakeKV(); const env = { STRIPE_SECRET_KEY: SK, STRIPE_WEBHOOK_SECRET: WHSEC, STOCK: kv };
  const event = { id: "evt_1", type: "checkout.session.completed", data: { object: session } };
  const first = await withStripe(s, () => worker.fetch(delivery(event), env));
  assert.equal(first.status, 200);
  assert.equal(kv.raw.get(`sold:${p.id}:${v.id}`), "2", "two sold");
  const order = JSON.parse(kv.raw.get(`order:${session.id}`));
  assert.equal(typeof order, "object", "the order record is still the order");
  assert.equal(order.email, "fan@example.com");
  await withStripe(s, () => worker.fetch(delivery({ ...event, id: "evt_1_retry" }), env));   // Stripe retries
  assert.equal(kv.raw.get(`sold:${p.id}:${v.id}`), "2", "a retried delivery is not counted again");

  // Storage slow to show the order record it has just been given: the order must still be the order.
  const slow = fakeKV({ lagging: ["order:"] });
  await withStripe(s, () => worker.fetch(delivery({ ...event, id: "evt_1_slow" }), { ...env, STOCK: slow }));
  slow.converge();
  assert.equal(JSON.parse(slow.raw.get(`order:${session.id}`)).email, "fan@example.com", "nothing is written over the order record");
});

test("a new order records what each line was paid, promotion code included", async () => {
  // Two Friday tickets listed at $18 and a shirt at $30, with a 20% promotion code: Stripe's line
  // items say $28.80 and $24.00. That is what the order must remember.
  const session = { id: "cs_test_promo", object: "checkout.session", payment_status: "paid", payment_intent: "pi_promo", amount_total: 5280, currency: "usd", customer_details: { email: "fan@example.com" }, metadata: { items: "fri:advance:2,shirt:m:1" } };
  const s = fakeStripe({ sessions: { [session.id]: session }, lineItems: { [session.id]: list(line("fri", "advance", 2, 2880), line("shirt", "m", 1, 2400)) } });
  const kv = fakeKV(); const env = { STRIPE_SECRET_KEY: SK, STRIPE_WEBHOOK_SECRET: WHSEC, STOCK: kv };
  await withStripe(s, () => worker.fetch(delivery({ id: "evt_2", type: "checkout.session.completed", data: { object: session } }), env));
  const order = JSON.parse(kv.raw.get(`order:${session.id}`));
  assert.deepEqual(order.lines, [{ product: "fri", variant: "advance", qty: 2, paid: 2880 }, { product: "shirt", variant: "m", qty: 1, paid: 2400 }]);
});

// --- refunds: the amount, and never twice -------------------------------------------------------

test("a called-off show refunds what each buyer paid, not today's catalogue price", async () => {
  const kv = fakeKV();
  seed(kv, [
    // 20% promotion code: the two tickets cost $28.80, not 2 × $18; the shirt stays paid for.
    { id: "cs_promo", payment: "pi_promo", items: "fri:advance:2,shirt:m:1", total: 5280, lines: [{ product: "fri", variant: "advance", qty: 2, paid: 2880 }, { product: "shirt", variant: "m", qty: 1, paid: 2400 }] },
    // bought when Friday was $15; the catalogue says $18 now
    { id: "cs_early", payment: "pi_early", items: "fri:advance:1", total: 1500, lines: [{ product: "fri", variant: "advance", qty: 1, paid: 1500 }] },
    // a Saturday-only order is not touched by Friday's refund
    { id: "cs_sat", payment: "pi_sat", items: "sat:advance:1", total: 2500, lines: [{ product: "sat", variant: "advance", qty: 1, paid: 2500 }] },
  ]);
  const s = fakeStripe();
  const r = await withStripe(s, () => refundShow({ STRIPE_SECRET_KEY: SK, STOCK: kv }, "fri", SHOWS));
  assert.deepEqual(r.failed, []);
  assert.equal(s.refundedOn("pi_promo"), 2880, "the promotion-code order gets back what it paid for the tickets, and the shirt is untouched");
  assert.equal(s.refundedOn("pi_early"), 1500, "the early buyer gets back the $15 they paid, not $18");
  assert.equal(s.refundedOn("pi_sat"), 0, "another night's order is left alone");
  assert.equal(r.total, 4380);
});

test("pressing Refund twice pays nobody twice, even before storage shows the first press", async () => {
  // The refunded mark is written to KV, which can take up to a minute to show everywhere. A second
  // press inside that minute sees no mark; the Idempotency-Key is what makes Stripe answer it with
  // the first refund instead of a second one.
  const kv = fakeKV({ lagging: ["refunded:"] });
  seed(kv, [{ id: "cs_twice", payment: "pi_twice", items: "fri:advance:2", total: 3600, lines: [{ product: "fri", variant: "advance", qty: 2, paid: 3600 }] }]);
  const env = { STRIPE_SECRET_KEY: SK, STOCK: kv }; const s = fakeStripe();
  await withStripe(s, () => refundShow(env, "fri", SHOWS));
  await withStripe(s, () => refundShow(env, "fri", SHOWS));          // the second press, mark not yet visible
  await withStripe(s, () => Promise.all([refundShow(env, "fri", SHOWS), refundShow(env, "fri", SHOWS)]));   // two at once
  assert.equal(s.refundedOn("pi_twice"), 3600, "money went back once");
  assert.equal(s.refunds.length, 1);
  assert.ok(s.posts().every((c) => c.key === "refund:cs_twice:fri"), "every attempt carries the same key for this order and show");
  kv.converge();
  const after = await withStripe(s, () => refundShow(env, "fri", SHOWS));
  assert.deepEqual(after.skipped.map((x) => x.why), ["already refunded"], "once the mark shows, Stripe is not asked at all");
  assert.equal(s.posts().length, 4);
});

test("one key per order and show: refunding Saturday after Friday is a new refund", async () => {
  const kv = fakeKV();
  seed(kv, [{ id: "cs_both", payment: "pi_both", items: "fri:advance:1,sat:advance:1", total: 4300, lines: [{ product: "fri", variant: "advance", qty: 1, paid: 1800 }, { product: "sat", variant: "advance", qty: 1, paid: 2500 }] }]);
  const env = { STRIPE_SECRET_KEY: SK, STOCK: kv }; const s = fakeStripe();
  await withStripe(s, () => refundShow(env, "fri", SHOWS));
  await withStripe(s, () => refundShow(env, "sat", SHOWS));
  assert.deepEqual(s.posts().map((c) => c.key), ["refund:cs_both:fri", "refund:cs_both:sat"]);
  assert.equal(s.refundedOn("pi_both"), 4300);
});

test("an order taken before lines were recorded asks Stripe once, and its record is not rewritten", async () => {
  const kv = fakeKV();
  seed(kv, [{ id: "cs_old", payment: "pi_old", items: "fri:advance:2", total: 3000 }]);   // no `lines`: recorded by an older store
  const before = kv.raw.get("order:cs_old");
  const env = { STRIPE_SECRET_KEY: SK, STOCK: kv };
  const s = fakeStripe({ lineItems: { cs_old: list(line("fri", "advance", 2, 3000)) } });
  const preview = await withStripe(s, () => refundShow(env, "fri", SHOWS, { dryRun: true }));
  assert.equal(preview.total, 3000, "the preview shows what was paid");
  const again = await withStripe(s, () => refundShow(env, "fri", SHOWS, { dryRun: true }));
  assert.equal(again.total, 3000);
  assert.equal(s.calls.filter((c) => c.path === "/v1/checkout/sessions/cs_old/line_items").length, 1, "asked once, then kept");
  await withStripe(s, () => refundShow(env, "fri", SHOWS));
  assert.equal(s.refundedOn("pi_old"), 3000);
  assert.equal(kv.raw.get("order:cs_old"), before, "the order record itself is never rewritten by a refund");
});

test("when Stripe can't say what an order paid, the order is reported by name and nothing is guessed", async () => {
  const kv = fakeKV();
  seed(kv, [{ id: "cs_gone", payment: "pi_gone", email: "fan@example.com", items: "fri:advance:1", total: 1800 }]);
  const s = fakeStripe();   // knows nothing about cs_gone: its line items answer 404
  const r = await withStripe(s, () => refundShow({ STRIPE_SECRET_KEY: SK, STOCK: kv }, "fri", SHOWS));
  assert.equal(s.posts().length, 0, "no refund at a guessed amount");
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].email, "fan@example.com");
  assert.match(r.failed[0].why, /by hand/);
});

test("a show's page in the admin asks Stripe nothing unless the show is called off", async () => {
  // The refund preview is only shown for a called-off show, and it can ask Stripe what an older
  // order paid, so it is only worked out for one.
  const ADMIN_KEY = "a-long-random-admin-password-for-testing";
  const kv = fakeKV();
  kv.raw.set("catalogue", JSON.stringify([
    { ...SHOWS[0], show: { ...SHOWS[0].show, title: "Friday" } },
    { ...SHOWS[1], show: { ...SHOWS[1].show, title: "Saturday", cancelled: true } },
  ]));
  seed(kv, [{ id: "cs_fri_old", payment: "pi_f", items: "fri:advance:1", total: 1800 }, { id: "cs_sat_old", payment: "pi_s", items: "sat:advance:2", total: 4000 }]);
  const env = { ADMIN_KEY, STRIPE_SECRET_KEY: SK, STOCK: kv };
  const token = await signToken(await sessionSecret(env), { t: "session", email: "", via: "key", gen: 0 }, 600);
  const s = fakeStripe({ lineItems: { cs_sat_old: list(line("sat", "advance", 2, 4000)) } });
  const view = (id) => withStripe(s, () => worker.fetch(new Request(`https://store.example/admin/shows/${id}`, { headers: { cookie: `mt_session=${token}` } }), env));
  const on = await view("fri");
  assert.equal(on.status, 200);
  assert.match(await on.text(), /Friday/);
  assert.equal(s.calls.length, 0, "viewing a show that is on asks Stripe nothing");
  const off = await (await view("sat")).text();
  assert.match(off, /1 person is owed \$40\./, "a called-off show says what is owed, from what was paid (2 × $25 in the catalogue today)");
  assert.equal(s.calls.filter((c) => c.path === "/v1/checkout/sessions/cs_sat_old/line_items").length, 1);
});
