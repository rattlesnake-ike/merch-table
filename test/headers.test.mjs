// The security headers are on the pages, not only on the static files.
//
// dist/_headers is applied by Cloudflare to STATIC files (the script, the stylesheet, images). The
// store's pages and the admin are rendered by the Worker, and until 1.2.1 they went out with none
// of these headers: the Content-Security-Policy that keeps third-party scripts off the store
// guarded the stylesheet and not one page (measured on the live demo, 2026-11-09).
//
// The values are written out here on purpose. Loosening the policy should mean changing this
// test too, and knowing it.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { signToken } from "../worker/admin.js";
import { sessionSecret } from "../worker/live.js";

const WANT = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": "default-src 'self'; img-src 'self' data: https:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'self' https:; frame-ancestors 'none'; base-uri 'self'",
};
const ADMIN_KEY = "a-long-random-admin-password-for-testing";
const get = (path, env, headers = {}) => worker.fetch(new Request(`https://store.example${path}`, { headers }), env);

function assertHeaders(res, label) {
  assert.match(res.headers.get("content-type") ?? "", /text\/html/, `${label} is a page`);
  for (const [k, v] of Object.entries(WANT)) assert.equal(res.headers.get(k), v, `${label}: ${k}`);
}

test("the store's own pages carry the security headers", async () => {
  const env = {};
  for (const path of ["/", "/cart/", "/shipping/", "/orders", "/tickets"]) {
    const res = await get(path, env);
    assert.equal(res.status, 200, path);
    assertHeaders(res, path);
  }
});

test("a page that isn't there carries them too", async () => {
  const env = { ASSETS: { fetch: async () => new Response("", { status: 404, headers: { "content-type": "text/html" } }) } };
  const res = await get("/no-such-page", env);
  assert.equal(res.status, 404);
  assertHeaders(res, "the 404 page");
});

test("the admin carries them: signed out, not yet set up, and the door", async () => {
  const signedOut = await get("/admin", { ADMIN_KEY });
  assert.equal(signedOut.status, 200);
  assert.match(await signedOut.clone().text(), /Admin password/, "it is the sign-in form");
  assertHeaders(signedOut, "the admin sign-in");

  const notSetUp = await get("/admin", {});
  assert.equal(notSetUp.status, 503);
  assertHeaders(notSetUp, "the admin before ADMIN_KEY is set");

  const setup = await get("/api/setup", { ADMIN_KEY });
  assert.equal(setup.status, 401);
  assertHeaders(setup, "/api/setup without the key");

  const env = { ADMIN_KEY };
  const token = await signToken(await sessionSecret(env), { t: "session", email: "", via: "key", gen: 0 }, 600);
  const door = await get("/admin/door", env, { cookie: `mt_session=${token}` });
  assert.equal(door.status, 200);
  assert.match(await door.clone().text(), /<h1>Door<\/h1>/, "it is the door screen");
  assertHeaders(door, "the door");
});

test("the static files' _headers says the same as the pages", async () => {
  const lib = await import("../src/lib.mjs");          // imported here, so an older copy fails only this test
  assert.equal(typeof lib.headersFile, "function", "src/lib.mjs writes _headers");
  const file = lib.headersFile();
  const block = file.split("\n/images/*")[0];
  assert.ok(block.startsWith("/*\n"), "the headers apply to every path");
  for (const [k, v] of Object.entries(WANT)) assert.ok(block.toLowerCase().includes(`  ${k}: ${v}`.toLowerCase()), `_headers: ${k}`);
  assert.match(file, /\/images\/\*\n  Cache-Control: public, max-age=31536000, immutable\n$/);
});
