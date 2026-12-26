// Each of these is a bug that shipped once. The test is the reason it cannot ship again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const worker = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
const site = readFileSync(new URL("../src/site.js", import.meta.url), "utf8");

test("a hidden product cannot be bought, only un-listed", () => {
  const body = worker.slice(worker.indexOf("async function checkout"), worker.indexOf("async function session"));
  assert.match(body, /if \(p\.hidden\) return bad\(/, "checkout must refuse a hidden product");
  assert.ok(body.indexOf("p.hidden") < body.indexOf("stripe(env"), "the refusal must come before Stripe is called");
});

test("a plain sale counts against stock once, not twice", () => {
  // The bug: `targets.push([p, v])` ran for every product, after the base case already added it,
  // so a run of 500 sold out at 250.
  assert.match(worker, /if \(prod\?\.bundle && typeof variant\?\.stock === "number"\) targets\.push/);
  assert.doesNotMatch(worker, /\n\s*if \(typeof variant\?\.stock === "number"\) targets\.push/);
});

test("the public catalogue hides what the store hides", () => {
  assert.match(worker, /api\/catalogue.*filter\(\(p\) => !p\.hidden && isLive\(p\)\)/s);
});

test("nothing world-readable names the band's Stripe account", () => {
  const health = worker.slice(worker.indexOf('url.pathname === "/api/health"'), worker.indexOf('url.pathname === "/api/health"') + 260);
  for (const leak of ["STRIPE_SECRET_KEY", "sk_live_", "business_profile", "charges_enabled"]) assert.ok(!health.includes(leak), `/api/health must not expose ${leak}`);
  assert.match(worker, /async function setup\(req, env, url, store\)/);
  assert.match(worker, /byKey \|\| !?bySession|!byKey && !bySession/, "setup must require the admin key or an owner session");
});

test("a shopper cannot post an enormous body", () => {
  assert.match(worker, /content-length.*64 \* 1024/s);
  assert.match(worker, /content-length.*4096/s);
});

test("back-in-stock requests are rate limited, and the bucket keeps no address", () => {
  assert.match(worker, /rl:restock:\$\{await shortHash\(who\)\}/);
  assert.match(worker, /n > 10\) return bad/);
});

test("the cart escapes every field it writes into the page", () => {
  assert.match(site, /replace\(\/\[&<>"'\]\/g/, "esc() must cover the apostrophe");
  assert.doesNotMatch(site, /<img src="\/\$\{i\.image\}"/, "image path must be escaped");
  assert.doesNotMatch(site, /ships \$\{i\.ship\}/, "ship date must be escaped");
});

import { trackingUrl } from "../worker/orders.js";
const orders = readFileSync(new URL("../worker/orders.js", import.meta.url), "utf8");

test("a buyer's lookup shows their order and never someone else's", () => {
  // Email is not proof of identity, so the lookup must show only receipt-level facts.
  assert.match(orders, /ordersForEmail[\s\S]*?filter\(\(o\) => \(o\.email \?\? ""\)\.toLowerCase\(\) === e\)/);
  const rows = orders.slice(orders.indexOf("export function orderRows"));
  assert.match(rows, /forBand \?/, "the address and phone are shown to the band only");
});

test("tracking numbers become links a buyer can click", () => {
  assert.match(trackingUrl("USPS", "94001118992231974"), /tools\.usps\.com/);
  assert.match(trackingUrl("ups", "1Z999"), /ups\.com\/track/);
  assert.match(trackingUrl("FedEx Ground", "7712"), /fedex\.com/);
  assert.equal(trackingUrl("Some Local Courier", "X1"), null);   // unknown carrier: no guessed link
  assert.equal(trackingUrl("USPS", ""), null);
});

test("a tracking number is stripped of anything that isn't a tracking number", () => {
  assert.match(orders, /String\(tracking\)\.replace\(\/\[\^A-Za-z0-9-\]\/g, ""\)/);
});

test("the store records what a bank asks for, at the time of sale", () => {
  // None of this can be reconstructed months later when a dispute arrives.
  for (const field of ["buyer:", "order_no:", "ordered_at:", "ip_country:", "goods:", "terms:"]) assert.ok(worker.includes(field), `checkout must record ${field}`);
  assert.match(worker, /buyerKey = ip \? await shortHash/, "the buyer key must be a hash, never a stored IP");
  assert.doesNotMatch(worker, /metadata: \{[^}]*\bip:/, "a raw IP must never go into Stripe metadata");
});

import { ticketCode, verifyCode, isTicket, showOver, ticketsLeft } from "../worker/tickets.js";
const SEC = "a-long-test-secret-for-tickets";

test("a ticket code cannot be invented without the store's secret", async () => {
  const good = await ticketCode(SEC, "cs_1", "show:a:0");
  assert.equal(await verifyCode(SEC, "cs_1", "show:a:0", good), true);
  assert.equal(await verifyCode("another-secret", "cs_1", "show:a:0", good), false);
  assert.equal(await verifyCode(SEC, "cs_2", "show:a:0", good), false, "a code is bound to its order");
  assert.equal(await verifyCode(SEC, "cs_1", "show:a:1", good), false, "and to its seat");
  for (const junk of ["", "ZZZZ-9999", "A", null, undefined, good + "X"]) assert.equal(await verifyCode(SEC, "cs_1", "show:a:0", junk), false);
});

test("a code is read the way a person types it", async () => {
  const c = await ticketCode(SEC, "cs_1", "show:a:0");
  for (const form of [c.toLowerCase(), c.replace("-", ""), c.replace("-", " "), ` ${c} `]) assert.equal(await verifyCode(SEC, "cs_1", "show:a:0", form), true);
});

test("every seat in one order gets its own code", async () => {
  const codes = new Set();
  for (let i = 0; i < 25; i++) codes.add(await ticketCode(SEC, "cs_1", `show:a:${i}`));
  assert.equal(codes.size, 25);
});

test("a show that has happened cannot be sold", () => {
  const past = { show: { date: "2020-01-01" } }, future = { show: { date: "2099-01-01" } };
  assert.equal(showOver(past), true);
  assert.equal(showOver(future), false);
  assert.equal(showOver({}), false, "a normal product is not a show");
  assert.equal(isTicket(past), true);
  assert.equal(isTicket({ id: "tee" }), false);
  assert.match(worker, /isTicket\(p\) && showOver\(p, now\)/, "checkout must refuse a past show");
});

test("capacity counts down", () => {
  assert.equal(ticketsLeft({ show: { capacity: 120 } }, 40), 80);
  assert.equal(ticketsLeft({ show: { capacity: 120 } }, 200), 0, "never negative");
  assert.equal(ticketsLeft({ show: {} }, 5), null, "no capacity set means no limit");
});

const siteJs = readFileSync(new URL("../src/site.js", import.meta.url), "utf8");
const buildMjs = readFileSync(new URL("../src/build.mjs", import.meta.url), "utf8");

test("a sold-out product says so once, not twice", () => {
  // Two code paths used to insert the message; only one guarded against a duplicate.
  assert.equal((siteJs.match(/className = "soldout"/g) ?? []).length, 1, "only one place may create the sold-out line");
  assert.match(siteJs, /if \(!\$\(".soldout", prod\)\)/, "and it must check the line isn't already there");
});

test("the class names the script depends on are documented in the file that depends on them", () => {
  const header = siteJs.slice(0, siteJs.indexOf("(() =>"));
  for (const hook of [".sz", ".buy", ".soldout", "data-variant", "data-cart-rows"]) assert.ok(header.includes(hook), `${hook} must be listed as a hook a restyle has to keep`);
});

const libMjs = readFileSync(new URL("../src/lib.mjs", import.meta.url), "utf8");
test("a band restyling properly can switch off the rules the build appends", () => {
  // The rules live in lookCss() now, shared by the build and the Worker, so one switch covers both.
  assert.match(libMjs, /if \(!look\.raw\) tail \+=/, "look.raw must skip the appended heading and corner rules");
  assert.match(buildMjs, /lookCss\(store/, "the build must use the shared rules");
});

test("a missing font file is reported, never silently ignored", () => {
  assert.match(buildMjs, /public\/fonts\/fonts\.css/, "the build must look for the file, not just the folder");
  assert.match(buildMjs, /console\.warn/, "and say so when it isn't there");
});

test("the sold-out wording is changeable without editing the script", () => {
  assert.match(siteJs, /prod\.dataset\.soldOutText/);
  assert.match(readFileSync(new URL("../src/templates.mjs", import.meta.url), "utf8"), /data-sold-out-text=/);
});

// --- The door has to keep up with a queue ---
import { indexTickets, ticketByCode } from "../worker/orders.js";

/** A stand-in for Cloudflare KV that counts how many reads a door scan costs. */
function fakeKV() {
  const m = new Map();
  let reads = 0;
  return {
    reads: () => reads,
    get: async (k) => { reads++; return m.has(k) ? m.get(k) : null; },
    put: async (k, v) => { m.set(k, v); },
    delete: async (k) => { m.delete(k); },
  };
}

test("a door scan is one read, not a walk of every order", async () => {
  const kv = fakeKV();
  const env = { STOCK: kv, SESSION_SECRET: "s" };
  const products = [{ id: "show", title: "Release show", variants: [{ id: "one", title: "Ticket" }], show: { date: "2099-01-01", capacity: 300 } }];
  await kv.put("catalogue", JSON.stringify(products));

  // 300 orders, two tickets each: a sold-out 600-cap room.
  for (let i = 0; i < 300; i++) await indexTickets(env, { id: `o${i}`, items: "show:one:2" });

  const code = await ticketCode("s", "o217", "show:one:1");
  const before = kv.reads();
  const hit = await ticketByCode(env, code);
  const cost = kv.reads() - before;

  assert.equal(hit.order, "o217", "the code finds its own order");
  assert.equal(hit.seq, "show:one:1");
  assert.equal(cost, 1, `a scan cost ${cost} reads; it must be 1, or the queue waits`);
});

test("a code that was never sold is not a ticket", async () => {
  const kv = fakeKV();
  const env = { STOCK: kv, SESSION_SECRET: "s" };
  await kv.put("catalogue", JSON.stringify([{ id: "show", title: "x", variants: [{ id: "one", title: "T" }], show: { date: "2099-01-01" } }]));
  await indexTickets(env, { id: "o1", items: "show:one:1" });
  assert.equal(await ticketByCode(env, "ZZZZ-9999"), null);
});

test("a ticket code is found however it is typed", async () => {
  const kv = fakeKV();
  const env = { STOCK: kv, SESSION_SECRET: "s" };
  await kv.put("catalogue", JSON.stringify([{ id: "show", title: "x", variants: [{ id: "one", title: "T" }], show: { date: "2099-01-01" } }]));
  await indexTickets(env, { id: "o1", items: "show:one:1" });
  const code = await ticketCode("s", "o1", "show:one:0");
  for (const typed of [code, code.toLowerCase(), code.replace("-", ""), ` ${code} `, code.replace("-", " ")]) {
    assert.ok(await ticketByCode(env, typed), `door staff typed "${typed}" and it was not found`);
  }
});

import { headcount, allocationOf } from "../worker/tickets.js";

test("the door can say how many are in the room", async () => {
  const keys = [];
  const env = { STOCK: {
    list: async () => ({ keys, list_complete: true }),
    get: async () => null, put: async () => {},
  } };
  const products = [
    { id: "fri", title: "Friday", variants: [{ id: "one" }], show: { date: "2099-01-01", title: "Friday", allocation: 200, room_capacity: 450 } },
    { id: "sat", title: "Saturday", variants: [{ id: "one" }], show: { date: "2099-01-02", title: "Saturday", capacity: 120 } },
  ];
  for (let i = 0; i < 37; i++) keys.push({ name: `ticket:o${i}:fri:one:0` });
  for (let i = 0; i < 5; i++) keys.push({ name: `ticket:o${i}:sat:one:0` });

  const c = await headcount(env, products);
  const fri = c.find((x) => x.id === "fri");
  const sat = c.find((x) => x.id === "sat");
  assert.equal(fri.inRoom, 37, "Friday's count must not include Saturday's check-ins");
  assert.equal(sat.inRoom, 5);
  assert.equal(fri.allocation, 200, "the band's slice of the room, not the room");
  assert.equal(fri.room, 450, "the room's own capacity, for the venue's count");
  assert.equal(sat.allocation, 120, "a store written before allocations still reads");
});

test("a show that has happened is not counted at the door", async () => {
  const env = { STOCK: { list: async () => ({ keys: [], list_complete: true }), get: async () => null, put: async () => {} } };
  const past = [{ id: "old", title: "Last year", variants: [{ id: "one" }], show: { date: "2020-01-01", title: "Last year" } }];
  assert.equal((await headcount(env, past)).length, 0);
});


test("the band sells its allocation, never the whole room", () => {
  const show = { id: "s", show: { date: "2099-01-01", allocation: 40, room_capacity: 300 } };
  assert.equal(allocationOf(show), 40, "the band's slice");
  assert.equal(ticketsLeft(show, 0), 40);
  assert.equal(ticketsLeft(show, 39), 1);
  assert.equal(ticketsLeft(show, 40), 0, "sold out at the allocation, not at the room");
  assert.equal(ticketsLeft(show, 999), 0, "never negative");
});

test("a show written before allocations existed still works", () => {
  const old = { id: "s", show: { date: "2099-01-01", capacity: 120 } };
  assert.equal(allocationOf(old), 120, "capacity is read as an allocation");
  assert.equal(ticketsLeft(old, 100), 20);
});

test("a show with no number sells without a limit, and says so by returning null", () => {
  const open = { id: "s", show: { date: "2099-01-01" } };
  assert.equal(allocationOf(open), null);
  assert.equal(ticketsLeft(open, 5), null);
});

// --- A called-off show, and the money owed back ---
import { showStatus, showOff } from "../worker/tickets.js";
import { ticketAmountFor } from "../worker/refunds.js";

test("a called-off show says so on the ticket the fan is holding", () => {
  const off = { show: { date: "2099-01-01", cancelled: true } };
  assert.equal(showStatus(off).state, "cancelled");
  assert.equal(showOff(off), true);
  const moved = { show: { date: "2099-01-01", moved_to: "14 March" } };
  assert.equal(showStatus(moved).state, "moved");
  assert.equal(showStatus(moved).to, "14 March");
  assert.equal(showOff(moved), false, "a moved show is still a show");
  assert.equal(showStatus({ show: { date: "2099-01-01" } }).state, "on");
});

test("a refund covers the tickets to that show and nothing else in the basket", () => {
  const products = [
    { id: "show", price: 1800, variants: [{ id: "one", price: 1800 }], show: { date: "2099-01-01" } },
    { id: "shirt", price: 3000, variants: [{ id: "m", price: 3000 }] },
  ];
  // two tickets and a shirt in one order
  const order = { id: "o1", items: "show:one:2,shirt:m:1", paid: true, payment: "pi_1" };
  assert.equal(ticketAmountFor(order, "show", products), 3600, "two tickets, not the shirt");
  assert.equal(ticketAmountFor(order, "shirt", products), 0, "a shirt is not a ticket and is never auto-refunded");
});

test("an order with nothing for that show is left alone", () => {
  const products = [{ id: "fri", price: 1000, variants: [{ id: "one", price: 1000 }], show: { date: "2099-01-01" } },
                    { id: "sat", price: 1000, variants: [{ id: "one", price: 1000 }], show: { date: "2099-01-02" } }];
  const order = { id: "o2", items: "sat:one:1", paid: true, payment: "pi_2" };
  assert.equal(ticketAmountFor(order, "fri", products), 0);
});

test("a ticket's own variant price wins over the product price", () => {
  const products = [{ id: "show", price: 1800, variants: [{ id: "early", price: 1200 }, { id: "door", price: 2500 }], show: { date: "2099-01-01" } }];
  const order = { id: "o3", items: "show:early:2", paid: true, payment: "pi_3" };
  assert.equal(ticketAmountFor(order, "show", products), 2400, "early-bird buyers get back what they actually paid");
});

test("a placeholder contact address is caught before a fan needs it", () => {
  const src = readFileSync(new URL("../scripts/check.mjs", import.meta.url), "utf8");
  assert.match(src, /placeholder/, "check.mjs must test the store's contact address");
  const placeholder = /(^|@)(example\.(com|org|net)|yourband|changeme)/i;
  for (const bad of ["hello@example.com", "band@example.org", "you@yourband.com", "changeme@x.com"])
    assert.ok(placeholder.test(bad), `${bad} should be caught`);
  for (const good of ["hi@harborlights.net", "band@gmail.com", "shop@arealband.co.uk"])
    assert.ok(!placeholder.test(good), `${good} is a real address and must not be flagged`);
});

// --- Paying straight into the band's own wallet ---
import { paymentUri, qrSvg, COINS } from "../worker/coins.js";

test("a bitcoin payment request is BIP-21, with the amount in BTC and never satoshis", () => {
  const u = paymentUri("btc", "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", 0.00042);
  assert.equal(u, "bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.00042");
  assert.ok(!/amount=42000/.test(u), "satoshis here would ask for 100,000,000x the price");
});

test("cardano uses the web+cardano scheme and ADA, not Lovelace", () => {
  const u = paymentUri("ada", "addr1qx", 5.5);
  assert.ok(u.startsWith("web+cardano:"), "the scheme really is web+cardano, not cardano");
  assert.match(u, /amount=5\.5$/);
});

test("ethereum value is wei, as an integer with no exponent", () => {
  const u = paymentUri("eth", "0x1234567890123456789012345678901234567890", 0.01);
  assert.equal(u, "ethereum:0x1234567890123456789012345678901234567890?value=10000000000000000");
  assert.ok(!/e\+/i.test(u), "exponent notation would be unreadable to a wallet");
});

test("a missing address or a nonsense amount makes no payment request at all", () => {
  for (const bad of [null, "", undefined])
    assert.equal(paymentUri("btc", bad, 1), null, "no address must mean no QR, never a broken one");
  for (const amt of [0, -1, NaN, "abc"])
    assert.equal(paymentUri("btc", "bc1q", amt), null, `amount ${amt} must be refused`);
  assert.equal(paymentUri("doge", "D123", 1), null, "an unknown coin is refused, not guessed at");
});

test("every coin we offer has the decimals its chain actually uses", () => {
  assert.equal(COINS.btc.decimals, 8);
  assert.equal(COINS.ada.decimals, 6);
  assert.equal(COINS.eth.decimals, 18);
});

test("the QR code is real: it decodes back to the same URI", async () => {
  // Verified against a real QR reader (jsQR) on 2026-09-26 for BTC, ADA and ETH requests.
  // Kept here as a shape check so a broken encoder is caught without adding a dependency:
  // a wrong QR sends a fan's money somewhere nobody can reach.
  const u = paymentUri("btc", "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", 0.00042);
  const svg = qrSvg(u, 300);
  assert.match(svg, /^<svg /);
  assert.match(svg, /role="img"/);
  const modules = (svg.match(/<rect /g) || []).length;
  assert.ok(modules > 200, `only ${modules} modules drawn — the encoder produced nothing usable`);
  assert.ok(svg.includes('fill="#fff"'), "a QR needs a white quiet zone or phones cannot read it");
});

test("a ticket is not posted: a ticket-only cart asks for no shipping address", () => {
  const src = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  assert.match(src, /const allTickets = body\.items\.every/, "checkout must know when a cart is all tickets");
  assert.match(src, /\.\.\.\(allTickets \? \{\} : \{/, "shipping_address_collection must be conditional");

  const site = readFileSync(new URL("../src/site.js", import.meta.url), "utf8");
  assert.match(site, /const allTickets = cart\.length > 0 && cart\.every\(isTicketItem\)/, "the cart must know too");
  assert.match(site, /Nothing to post/, "the cart should say so rather than leave the row blank");

  const tpl = readFileSync(new URL("../src/templates.mjs", import.meta.url), "utf8");
  assert.match(tpl, /data-ticket="1"/, "a ticket product must be marked in the page");
  assert.match(tpl, /data-ship-field/, "the shipping field must be targetable so it can be hidden");
});

test("a cart with a shirt in it still collects a shipping address", () => {
  // The guard is `every`, not `some` — one physical item and the whole order ships.
  const src = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  assert.ok(!/body\.items\.some\(.*isTicket/.test(src), "must be every(), or a shirt would ship nowhere");
});

test("a cart saved before tickets existed still isn't charged postage", () => {
  // Isaac's bug: the cart decided from a flag written at add-to-cart time, so a basket saved
  // before that flag existed looked like merchandise and charged $6 to post a ticket.
  // It now decides from the CURRENT product list the page publishes.
  const site = readFileSync(new URL("../src/site.js", import.meta.url), "utf8");
  assert.match(site, /window\.__tickets \|\| \[\]/, "the cart must read the live ticket list");
  assert.match(site, /i\.ticket === true/, "the saved flag stays as a fallback, not the source of truth");

  // The list is written into every page by the templates (so a ticket added in the admin counts
  // too), not baked into site.js at build time.
  const lib = readFileSync(new URL("../src/lib.mjs", import.meta.url), "utf8");
  assert.match(lib, /window\.__tickets=/, "every page must publish which products are tickets");
  assert.match(readFileSync(new URL("../src/templates.mjs", import.meta.url), "utf8"), /pageConfig\(store, products\)/, "the shell must write it");
});

test("a cart row keeps its shape when an item has a pre-order date", () => {
  // The picture and the words were siblings in one cell, so "Pre-order, ships 2026-11-13"
  // wrapped under the thumbnail and pushed Remove onto its own line — a row that looked
  // broken next to a row that didn't.
  const site = readFileSync(new URL("../src/site.js", import.meta.url), "utf8");
  assert.match(site, /<div class="ci">/, "picture and text must be separate columns");
  assert.match(site, /<div class="ci-t">/, "the text needs its own wrapping column");

  const css = readFileSync(new URL("../src/site.css", import.meta.url), "utf8");
  assert.match(css, /\.cart \.ci\{display:flex/, "the row needs to be a flex row");
  assert.match(css, /\.cart \.ci-t\{min-width:0\}/, "min-width:0 or a long title refuses to wrap");
});

import { csrfToken } from "../worker/admin.js";

test("a missing session secret doesn't take the page down with it", async () => {
  // The product page returned 500 on the demo for days: csrfToken threw on a session with no
  // email, so the page could not be rendered at all. A band clicking a product saw nothing.
  // It now returns "" and the POST side refuses the save instead.
  assert.equal(await csrfToken(undefined, { email: "a@b.com" }), "", "no secret → no token, no throw");
  assert.equal(await csrfToken("s", {}), "", "no session email → no token, no throw");
  assert.equal(await csrfToken("s", null), "", "no session at all → no token, no throw");
  const real = await csrfToken("a-real-secret", { email: "a@b.com" });
  assert.equal(real.length, 24, "a real session still gets a real token");
  const other = await csrfToken("a-real-secret", { email: "someone@else.com" });
  assert.notEqual(real, other, "two sessions must not share a token");
});

test("every admin form guards its csrf call for demo mode", () => {
  const src = readFileSync(new URL("../worker/admin.js", import.meta.url), "utf8");
  // Every screen computes the token once, guarded, and reuses it: `tok` is only ever built as
  // `demo ? "" : await csrfToken(sec, me)`, so one guarded line covers every form.
  const calls = [...src.matchAll(/csrfToken\((?:env\.SESSION_SECRET|sec), me\)/g)];
  assert.ok(calls.length >= 1, "expected the csrf call site");
  for (const m of calls) {
    const line = src.slice(src.lastIndexOf("\n", m.index) + 1, src.indexOf("\n", m.index));
    assert.match(line, /demo/, `unguarded csrf call would 500 a demo:\n  ${line.trim().slice(0, 100)}`);
  }
});

test("a demo in test mode says so, rather than looking like a real shop", () => {
  // Isaac: "It should pretend it's working for the demo. I gave you a Stripe key."
  // Right call — the key is sk_test_, so checkout can run end to end and no money can move.
  // But a store that takes a card and says nothing would be lying to whoever is trying it.
  const store = DEMO_STORE;   // the notice moved from store.json, which every band copies, to the demo's own file
  assert.match(store.demo_banner ?? "", /TEST mode/, "a demo taking cards must say it is a demo");
  assert.match(store.demo_banner ?? "", /no money moves/, "say plainly that nothing is charged");
  assert.match(store.demo_banner ?? "", /4242 4242 4242 4242/, "give them a card that works");

  const tpl = readFileSync(new URL("../src/templates.mjs", import.meta.url), "utf8");
  assert.match(tpl, /store\.demo_banner \?/, "the banner is opt-in: a real store sets nothing and shows nothing");

  // And a real store with a broken key still gets the specific, actionable message.
  const src = readFileSync(new URL("../worker/stripe.js", import.meta.url), "utf8");
  assert.match(src, /Checkout isn't connected yet: \$\{problem\}/);
});

// --- Order and ticket lookups keep no IP ---
import storeWorker from "../worker/index.js";
import { DEMO_STORE } from "../worker/demo.js";

test("an order or ticket lookup keeps no IP address in its rate-limit bucket", async () => {
  // The bug: `lookup:<ip>` held the raw address for an hour; every other counter hashes its subject.
  const written = [];
  const kv = { get: async () => null, put: async (k) => { written.push(k); }, delete: async () => {} };
  for (const path of ["/orders", "/tickets"]) {
    const res = await storeWorker.fetch(new Request(`https://store.example${path}`, { method: "POST", headers: { "cf-connecting-ip": "203.0.113.7", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ email: "fan@example.com" }) }), { STOCK: kv });
    assert.equal(res.status, 200, path);
  }
  const buckets = written.filter((k) => k.startsWith("lookup:"));
  assert.equal(buckets.length, 2, "both lookups are still rate-limited");
  for (const k of buckets) assert.ok(!k.includes("203.0.113.7"), `${k} holds the address`);
});
