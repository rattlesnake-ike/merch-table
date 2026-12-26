// The template belongs to whoever deploys it: nothing of the demo's, or anybody else's, goes with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker/index.js";
import { builtProducts } from "../worker/live.js";
import { fmtDate, fmtTime, offsetAt } from "../src/lib.mjs";
import { showOver } from "../worker/tickets.js";
import { readProductForm } from "../worker/admin/products.js";

const page = async (env, path = "/") => (await worker.fetch(new Request(`https://store.example${path}`), env)).text();
const buy = (p, env) => worker.fetch(new Request("https://store.example/api/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ country: "US", items: [{ product: p.id, variant: p.variants.find((v) => v.available !== false).id, qty: 1 }] }) }), env);
const sample = builtProducts.find((p) => p.sample && !p.hidden && !p.show && !p.bundle && !p.live_at && p.variants.some((v) => v.available !== false));

test("a fresh copy is Your Band, with no demo notice, statement text or outside links", async () => {
  const s = JSON.parse(readFileSync(new URL("../store.json", import.meta.url), "utf8"));
  assert.equal(s.name, "Your Band");
  assert.ok(!s.demo_banner && !s.statement_descriptor && !s.homepage);
  assert.ok(s.links.every((l) => l.url.startsWith("/")), "no link leads to somebody else's page");
  const cart = await page({}, "/cart/");
  assert.match(cart, /Your Band/); assert.doesNotMatch(cart, /TEST mode/);
});

test("the demo keeps its own name and says it is a demo", async () => {
  const cart = await page({ DEMO_ADMIN: "1" }, "/cart/");
  assert.match(cart, /Northern Dogs/); assert.match(cart, /TEST mode/); assert.doesNotMatch(cart, /Your Band/);
});

test("a sample product cannot be bought with real money, and can be tried with a test key", async () => {
  const real = globalThis.fetch; let asked = 0;
  globalThis.fetch = async () => { asked++; return new Response(JSON.stringify({ id: "cs_1", url: "https://checkout.stripe.com/x" }), { status: 200 }); };
  try {
    const live = await buy(sample, { STRIPE_SECRET_KEY: "sk_live_" + "x".repeat(99) });
    assert.equal(live.status, 400); assert.match((await live.json()).error, /sample/); assert.equal(asked, 0, "Stripe is never asked");
    const trial = await buy(sample, { STRIPE_SECRET_KEY: "sk_test_" + "x".repeat(99) });
    assert.equal(trial.status, 200, await trial.clone().text()); assert.equal(asked, 1);
  } finally { globalThis.fetch = real; }
});

test("a drop shows the band's own date and time, not UTC's", () => {
  assert.equal(fmtDate("2027-11-13T21:00:00-05:00"), "November 13, 2027");
  assert.equal(fmtTime("2027-11-13T21:00:00-05:00").replace(/\s/g, " "), "9:00 PM GMT-5");
  assert.equal(fmtDate("2027-11-13"), "November 13, 2027");
  assert.equal(offsetAt("2027-07-01T21:00", "America/New_York"), "-04:00");
  assert.equal(offsetAt("2027-12-01T21:00", "America/New_York"), "-05:00");
  assert.equal(offsetAt("2027-03-14T03:30", "America/New_York"), "-04:00", "just after the clocks change");
  assert.equal(offsetAt("2027-12-01T21:00", "Asia/Kolkata"), "+05:30");
  assert.equal(offsetAt("2027-12-01T21:00", undefined), "");
});

test("a drop typed in the admin opens on the band's clock, and an untouched one stays put", async () => {
  const fd = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
  const store = { currency: "usd", locale: "en-US" }; const f = { title: "Tee", price: "20", live_at: "2030-07-01T20:00" };
  const { product } = await readProductForm(fd(f), {}, store, null, [], {}, "America/New_York");
  assert.equal(product.live_at, "2030-07-01T20:00:00-04:00");
  const again = await readProductForm(fd(f), {}, store, product, [product], {}, "Europe/London");
  assert.equal(again.product.live_at, "2030-07-01T20:00:00-04:00");
});

test("a show with no time zone saved isn't over while it's still that evening in New York or LA", () => {
  const p = { show: { date: "2027-11-13" } };
  assert.equal(showOver(p, Date.parse("2027-11-13T22:00:00-05:00")), false);
  assert.equal(showOver(p, Date.parse("2027-11-13T22:00:00-08:00")), false);
  assert.equal(showOver(p, Date.parse("2027-11-15T00:00:00Z")), true);
});
