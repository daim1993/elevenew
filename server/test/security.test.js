const test = require("node:test");
const assert = require("node:assert");
const http = require("http"), fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { spawnSync } = require("child_process");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eleve-sec-"));
Object.assign(process.env, { DB_FILE: dir + "/db.json", LOG_FILE: dir + "/ev.log", PORTAL_DIR: dir + "/portals", ADMIN_PASSWORD: "test-admin", SECRET: "test-secret", FORM_LIMIT: "8" });
const app = require("../server.js");
let server, base, admin, client, clientId, designer, designerId;

const req = (method, p, body, token, raw) => fetch(base + p, { method, headers: Object.assign({ "Content-Type": "application/json" }, token ? { Authorization: "Bearer " + token } : {}), body: raw ?? (body ? JSON.stringify(body) : undefined) });
const j = async (...a) => { const r = await req(...a); return { status: r.status, headers: r.headers, data: await r.json().catch(() => null) }; };
/* raw request: fetch() would normalise ../ before sending */
const rawGet = p => new Promise((ok, no) => { const u = new URL(base); http.get({ host: u.hostname, port: u.port, path: p }, r => { let b = ""; r.on("data", d => b += d); r.on("end", () => ok({ status: r.statusCode, body: b })); }).on("error", no); });
const login = async (email, password) => (await j("POST", "/api/auth/login", { email, password })).data.token;

test.before(async () => {
  server = http.createServer(app); await new Promise(r => server.listen(0, r)); base = "http://localhost:" + server.address().port;
  admin = (await j("POST", "/api/auth/register", { email: "boss@eleve.test", password: "quiet-stone-42" })).data.token;
  clientId = (await j("POST", "/api/admin/users", { email: "client@eleve.test", password: "soft-linen-77", role: "user" }, admin)).data.user.id;
  designerId = (await j("POST", "/api/admin/users", { email: "designer@eleve.test", password: "pale-oak-5151", role: "designer" }, admin)).data.user.id;
  client = await login("client@eleve.test", "soft-linen-77"); designer = await login("designer@eleve.test", "pale-oak-5151");
});
test.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("private files are never served", async () => {
  for (const p of ["/server/server.js", "/server/db.json", "/server/package.json", "/server/portals/x.json", "/server/events.log", "/.git/config", "/.gitignore", "/README.md", "/SECURITY.md", "/package.json", "/render.yaml", "/Start-Eleve.cmd",
    "/next.config.js", "/app/page.jsx", "/assets/../server/server.js", "/assets/..%2fserver/server.js", "/%2e%2e/server/server.js", "/server%2fserver.js", "/assets/..\\server\\server.js", "/vendor/../.git/config", "//server/server.js"])
    assert.notEqual((await rawGet(p)).status, 200, p);
});
test("public pages are served, with and without .html", async () => {
  for (const p of ["/", "/index.html", "/gallery", "/materials.html", "/builder.html", "/portal.html", "/cms.html", "/elevate.css", "/site.js", "/favicon.svg", "/robots.txt", "/sitemap.xml", "/page-turn-01.mp3"]) assert.equal((await rawGet(p)).status, 200, p);
});
test("CSP blocks injected scripts and matches every inline script we ship", async () => {
  for (const f of fs.readdirSync(path.join(__dirname, "../..")).filter(f => f.endsWith(".html"))) {
    const r = await req("GET", "/" + f), policy = r.headers.get("content-security-policy"), html = await r.text();
    const scriptSrc = policy.split(";").find(d => d.trim().startsWith("script-src "));
    assert.ok(!/unsafe-inline|unsafe-eval|https?:/.test(scriptSrc), f);
    for (const m of html.replace(/\r\n/g, "\n").matchAll(/<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/gi)) if (!/ld\+json/.test(m[1])) assert.ok(scriptSrc.includes(crypto.createHash("sha256").update(m[2]).digest("base64")), f + " inline script not allowed by CSP");
    assert.ok(!/\son(click|load|error|submit|change|input)\s*=\s*["']/i.test(html), f + " has an inline handler");
    assert.equal(r.headers.get("x-frame-options"), "DENY"); assert.equal(r.headers.get("x-content-type-options"), "nosniff"); assert.equal(r.headers.get("x-powered-by"), null);
  }
});
test("staff cannot escalate their own privileges", async () => {
  await j("PUT", "/api/admin/users/" + designerId, { perms: { portal: { view: true, edit: true, reply: true, reset: true }, accounts: { view: true, create: true, edit: true, delete: true } } }, admin);
  const boss = (await j("GET", "/api/admin/users", null, admin)).data.users.find(u => u.role === "admin");
  assert.equal((await j("PUT", "/api/admin/users/" + designerId, { role: "admin" }, designer)).status, 403);
  assert.equal((await j("PUT", "/api/admin/users/" + boss.id, { password: "stolen-account-1" }, designer)).status, 403);
  assert.equal((await j("PUT", "/api/admin/users/" + clientId, { role: "admin" }, designer)).status, 403);
  assert.equal((await j("POST", "/api/admin/users", { email: "x@eleve.test", password: "long-enough-99", role: "admin" }, designer)).status, 403);
  assert.equal((await j("DELETE", "/api/admin/users/" + boss.id, null, designer)).status, 403);
  assert.equal((await j("PUT", "/api/admin/users/" + clientId, { email: "client@eleve.test" }, designer)).status, 200); // normal client admin still works
});
test("clients cannot reach staff endpoints; staff get no portal of their own", async () => {
  for (const [m, p] of [["GET", "/api/admin/users"], ["GET", "/api/admin/insights"], ["GET", "/api/admin/inbox"], ["GET", "/api/admin/portal/" + clientId], ["PUT", "/api/admin/portal/" + clientId], ["POST", "/api/content"]]) assert.equal((await j(m, p, m === "GET" ? null : {}, client)).status, 403, p);
  assert.equal((await j("GET", "/api/portal", null, client)).status, 200); assert.equal((await j("GET", "/api/portal", null, admin)).status, 403);
});
test("published content is stripped of hostile values", async () => {
  await j("POST", "/api/content", null, admin, '{"content":{"__proto__":{"polluted":1},"text":{"hero_tag":"Hi"},"img":{"a":"x\') ;background:url(javascript:1)","b":"data:image/svg+xml;base64,PHN2Zz4=","c":"data:image/png;base64,AAAA"},"evil":1,"galleryAdd":[{"name":"N","img":"\\"><script>"}]}}');
  const c = (await j("GET", "/api/content")).data.content;
  assert.equal(c.text.hero_tag, "Hi"); assert.deepEqual(Object.keys(c.img), ["c"]); assert.equal(c.evil, undefined); assert.equal(c.galleryAdd[0].img, undefined); assert.equal({}.polluted, undefined);
});
test("prototype pollution through comment ids is rejected", async () => {
  assert.equal((await j("POST", "/api/portal/comment", { refId: "__proto__", text: "x" }, client)).status, 400);
  assert.equal((await j("POST", "/api/portal/react", { itemId: "constructor", like: true }, client)).status, 400);
});
test("a stale studio save never erases what the client did", async () => {
  const P = "/api/admin/portal/" + clientId;
  await j("POST", P + "/seed-demo", {}, admin);
  const stale = (await j("GET", P, null, admin)).data.portal;                       // studio opens the desk…
  await j("POST", "/api/portal/message", { threadId: "t1", text: "Please call me" }, client);   // …client acts…
  await j("POST", "/api/portal/approve", { id: "ap1", action: "approve" }, client);
  await j("POST", "/api/portal/render-approve", { roomId: "living", version: "v2" }, client);
  for (const s of ["threads", "approvals", "renders"]) assert.equal((await j("PUT", P, { section: s, data: stale[s] }, admin)).status, 200); // …studio saves its old copy
  const now = (await j("GET", "/api/portal", null, client)).data.portal;
  assert.ok(now.threads[0].messages.some(m => m.text === "Please call me")); assert.equal(now.approvals.find(a => a.id === "ap1").status, "approved"); assert.equal(now.renders.rooms[0].approved, "v2");
});
test("every demo action opens a tab that exists", async () => {
  const p = (await j("GET", "/api/portal", null, client)).data.portal, html = fs.readFileSync(path.join(__dirname, "../../portal.html"), "utf8");
  for (const a of p.actions) assert.ok(html.includes('id="p-' + a.tab + '"'), a.tab);
});
test("live streams need a ticket; a ticket is not a session; a session is not a ticket", async () => {
  const t = (await j("POST", "/api/stream-ticket", {}, client)).data.ticket;
  assert.equal((await j("GET", "/api/me", null, t)).status, 401);
  assert.equal((await rawGet("/api/portal/events?t=" + client)).status, 401);
  const ac = new AbortController(), r = await fetch(base + "/api/portal/events?t=" + t, { signal: ac.signal }); assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /event-stream/); ac.abort();
});
test("changing a password ends every session", async () => {
  await j("PUT", "/api/admin/users/" + clientId, { password: "brand-new-pass-1" }, admin);
  assert.equal((await j("GET", "/api/me", null, client)).status, 401); client = await login("client@eleve.test", "brand-new-pass-1"); assert.ok(client);
});
test("weak passwords and bad emails are refused", async () => {
  for (const b of [{ email: "a@b.co", password: "short" }, { email: "a@b.co", password: "aaaaaaaaaaaa" }, { email: "a@b.co", password: "password1234" }, { email: "<img>@b.co", password: "fine-pass-123" }]) assert.equal((await j("POST", "/api/admin/users", b, admin)).status, 400);
});
test("tampered and forged tokens fail", async () => {
  const [b, s] = admin.split("."); const forged = Buffer.from(JSON.stringify({ role: "admin", exp: Date.now() + 1e9 })).toString("base64url");
  for (const t of [b + "." + s.slice(0, -2) + "AA", forged + "." + s, "x", b]) assert.equal((await j("GET", "/api/me", null, t)).status, 401);
});
test("malformed and oversized bodies get short, clean errors", async () => {
  const bad = await j("POST", "/api/login", null, null, "{bad"); assert.equal(bad.status, 400); assert.ok(!JSON.stringify(bad.data).includes("server.js"));
  assert.equal((await j("POST", "/api/contact", { name: "a", email: "a@b.co", message: "x".repeat(100000) })).status, 413);
  assert.equal((await j("POST", "/api/content", { content: { text: { a: "x".repeat(100000) } } })).status, 413); // no session → small limit
  assert.equal((await j("GET", "/api/nope")).status, 404);
});
test("forms: honeypot, dates, and rate limit", async () => {
  const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10), count = async () => (await j("GET", "/api/admin/inbox", null, admin)).data;
  assert.equal((await j("POST", "/api/contact", { name: "Bot", email: "b@b.co", message: "spam", website: "http://x" })).status, 200); assert.equal((await count()).messages.length, 0);
  assert.equal((await j("POST", "/api/consult", { name: "A", email: "a@b.co", date: "2020-01-01" })).status, 400);
  assert.equal((await j("POST", "/api/consult", { name: "A", email: "a@b.co", date: "2026-02-31" })).status, 400);
  assert.equal((await j("POST", "/api/consult", { name: "A", email: "a@b.co", date: day(5) })).status, 200);
  let last; for (let i = 0; i < 9; i++) last = await j("POST", "/api/contact", { name: "A", email: "a@b.co", message: "hello" }); assert.equal(last.status, 429);
});
test("repeated wrong passwords lock the sign-in", async () => {
  let r; for (let i = 0; i < 14; i++) r = await j("POST", "/api/auth/login", { email: "boss@eleve.test", password: "nope" + i }); assert.equal(r.status, 429);
});
test("production refuses default or weak secrets", () => {
  const run = env => spawnSync(process.execPath, [path.join(__dirname, "../server.js")], { env: { ...process.env, NODE_ENV: "production", ...env }, timeout: 5000 }).status;
  assert.equal(run({ SECRET: "", ADMIN_PASSWORD: "" }), 1); assert.equal(run({ SECRET: "short", ADMIN_PASSWORD: "short" }), 1);
});
