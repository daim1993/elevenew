/* Elevé backend v3 — accounts, content, builder projects (versions + sharing),
   live portal sync (SSE), plans/billing stub, analytics, rate limiting, security headers, static hosting.
   Run:  npm install && npm start   → http://localhost:4000
   No native deps. Input rules live in sanitize.js, HTTP hardening in security.js. */
const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { promisify } = require("util");
const compression = require("compression");
const clean = require("./sanitize");
const sec = require("./security");
const scrypt = promisify(crypto.scrypt);

const app = express();
app.disable("x-powered-by");
/* Behind a host's proxy (Render, Railway, Nginx) every visitor shares the proxy's address unless
   Express is told how many hops to trust — without this one attacker could lock everybody out. */
const HOPS = process.env.TRUST_PROXY !== undefined ? Number(process.env.TRUST_PROXY) || 0 : (process.env.RENDER ? 1 : 0);
app.set("trust proxy", HOPS);
const PORT = process.env.PORT || 4000;
const SECRET = process.env.SECRET || "eleve-dev-secret-change-me";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "eleve-admin";
const STRIPE_KEY = process.env.STRIPE_SECRET || "";
const SLACK_WEBHOOK = process.env.SLACK_WEBHOOK || "";
const SITE = path.join(__dirname, "..");
const DB = process.env.DB_FILE || path.join(__dirname, "db.json");
const LOG = process.env.LOG_FILE || path.join(__dirname, "events.log");
const SITE_URL = (process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/, "");

/* ---------- tiny JSON DB (debounced atomic write) ---------- */
let db = { content: {}, users: [], projects: [], analytics: [], messages: [], subscribers: [], consults: [] };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DB, "utf8"))); } catch (e) {}
let saveT = null;
function writeDbNow() { try { fs.writeFileSync(DB + ".tmp", JSON.stringify(db), { mode: 0o600 }); fs.renameSync(DB + ".tmp", DB); } catch (e) { console.error("persist", e.message); } }
function persist() { clearTimeout(saveT); saveT = setTimeout(() => { writeDbNow(); pgMark("db"); }, 200); }
let logN = 0;
function logline(o){ try{ if(logN++ % 500 === 0 && fs.existsSync(LOG) && fs.statSync(LOG).size > 5e6) fs.renameSync(LOG, LOG + ".1"); fs.appendFileSync(LOG, JSON.stringify(Object.assign({t:Date.now()},o))+"\n"); }catch(e){} }
var BACKUPS = process.env.BACKUP_DIR || path.join(__dirname, "backups");
function backup(){ try{ if(!fs.existsSync(DB)) return; if(!fs.existsSync(BACKUPS)) fs.mkdirSync(BACKUPS,{recursive:true});
  var name="db-"+new Date().toISOString().replace(/[:.]/g,"-")+".json"; fs.copyFileSync(DB, path.join(BACKUPS,name));
  var keep=(fs.readdirSync(BACKUPS).filter(function(x){return /^db-.*\.json$/.test(x);}).sort()); while(keep.length>14){ try{ fs.unlinkSync(path.join(BACKUPS,keep.shift())); }catch(e){} }
}catch(e){ console.error("backup", e.message); } }

/* ---------- optional Postgres persistence (hosts with ephemeral disks) ----------
   Set DATABASE_URL (e.g. a free Neon database) and db + client portals survive
   redeploys/restarts on Render's free tier. Local JSON files stay as the dev mode
   and a warm cache; Postgres is the source of truth when enabled. */
const PG_URL = process.env.DATABASE_URL || "";
let pgPool = null, pgSaveT = null; const pgDirty = new Set();
async function pgInit(){
  if(!PG_URL) return;
  const { Pool } = require("pg");
  pgPool = new Pool({ connectionString: PG_URL, max: 3,
    ssl: /localhost|127\.0\.0\.1/.test(PG_URL) ? undefined : { rejectUnauthorized: process.env.PGSSL_INSECURE !== "1" } }); // the database certificate is verified
  try{ await pgPool.query("CREATE TABLE IF NOT EXISTS eleve_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())"); }
  catch(e){ console.error("pg create table (continuing — table may already exist):", e.message); }
  const r = await pgPool.query("SELECT k, v FROM eleve_kv");
  let hadDb = false;
  for(const row of r.rows){
    if(row.k === "db"){ try{ db = Object.assign(db, JSON.parse(row.v)); hadDb = true; }catch(e){ console.error("pg db parse", e.message); } }
    else if(row.k.indexOf("portal:") === 0){ try{ pCache.set(row.k.slice(7), JSON.parse(row.v)); }catch(e){} }
  }
  if(!hadDb && fs.existsSync(DB)) pgMark("db"); // first boot after enabling PG: seed from the local file
  console.log("Postgres persistence: on ("+r.rows.length+" rows loaded)");
}
function pgMark(k){ if(!pgPool) return; pgDirty.add(k); clearTimeout(pgSaveT); pgSaveT = setTimeout(pgFlush, 1500); }
async function pgFlush(){
  if(!pgPool || !pgDirty.size) return;
  clearTimeout(pgSaveT); const keys = [...pgDirty]; pgDirty.clear();
  for(const k of keys){
    try{
      if(k !== "db" && !pCache.get(k.slice(7))){ await pgPool.query("DELETE FROM eleve_kv WHERE k = $1", [k]); continue; } // deleted account → its portal row goes too
      const v = (k === "db") ? JSON.stringify(db) : JSON.stringify(pCache.get(k.slice(7)));
      await pgPool.query("INSERT INTO eleve_kv (k, v, updated_at) VALUES ($1, $2, now()) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()", [k, v]);
    }catch(e){ console.error("pg persist", e.message); pgDirty.add(k); clearTimeout(pgSaveT); pgSaveT = setTimeout(pgFlush, 5000); }
  }
}

/* ---------- helpers ---------- */
const uid = () => crypto.randomBytes(9).toString("base64url");
async function hash(pw, salt){ return (await scrypt(String(pw), salt, 64)).toString("hex"); } // async: a login never blocks other visitors
const MIN_PW = 10;
const pwError = pw => (!validStr(pw,200) || pw.length < MIN_PW) ? "Password must be at least "+MIN_PW+" characters"
  : (/^(.)\1+$/.test(pw) || /^(password|1234567890|qwertyuiop|elevestudio)/i.test(pw)) ? "That password is too easy to guess" : null;
function sign(p){ const b=Buffer.from(JSON.stringify(p)).toString("base64url"); return b+"."+crypto.createHmac("sha256",SECRET).update(b).digest("base64url"); }
function verify(t){ if(!t) return null; const p=String(t).split("."); if(p.length!==2) return null;
  if(!safeEq(crypto.createHmac("sha256",SECRET).update(p[0]).digest("base64url"), p[1])) return null;
  try{ const o=JSON.parse(Buffer.from(p[0],"base64url").toString()); if(!o.exp||Date.now()>o.exp) return null; return o; }catch(e){ return null; } }
function tokenFor(u){ return sign({ uid:u.id, tv:u.tv||0, role:u.role, plan:u.plan, exp:Date.now()+1000*60*60*24*30 }); }
/* the master-password session carries a fingerprint of the password: change ADMIN_PASSWORD and every old one dies */
const masterFp = () => crypto.createHmac("sha256",SECRET).update("master:"+ADMIN_PASSWORD).digest("base64url").slice(0,16);
function authUser(req){ return userFromToken(verify((req.headers.authorization||"").replace(/^Bearer\s+/i,"")), "session"); }
function userFromToken(t, use){ if(!t || (t.use||"session")!==use) return null;
  if(t.uid){ const u=db.users.find(x=>x.id===t.uid);
    if(!u) return null;                        // deleted accounts lose access immediately
    if((t.tv||0)!==(u.tv||0)) return null;     // password changed → every older session is signed out
    return u; }
  return (t.role==="admin" && t.fp===masterFp())?{id:"admin",role:"admin",plan:"pro",email:"studio@master"}:null; // uid-less = the CMS master-password login (synthetic identity so its actions are attributed)
}
const safeUser = u => u && ({ id:u.id, email:u.email, role:u.role, plan:u.plan, createdAt:u.createdAt, can:permsOf(u) });

/* EventSource can't send headers, so live streams use a separate 60-second, stream-only ticket in the URL.
   The real session token never appears in an address, a log or browser history. */
function ticketFor(u){ return sign({ uid:u.id==="admin"?undefined:u.id, tv:u.tv||0, role:u.role, fp:u.id==="admin"?masterFp():undefined, use:"stream", exp:Date.now()+60000 }); }
const streamUser = req => userFromToken(verify(String(req.query.t||"")), "stream");

/* ---------- hardening: production guard, timing-safe compares, brute-force shield ---------- */
const IS_PROD = process.env.NODE_ENV==="production" || !!process.env.RENDER;
if(IS_PROD && (SECRET==="eleve-dev-secret-change-me" || ADMIN_PASSWORD==="eleve-admin")){
  console.error("FATAL: default SECRET / ADMIN_PASSWORD detected in production. Set both environment variables, then restart.");
  process.exit(1);
}
if(IS_PROD && (SECRET.length<24 || ADMIN_PASSWORD.length<12)){
  console.error("FATAL: SECRET must be 24+ characters and ADMIN_PASSWORD 12+ in production.");
  process.exit(1);
}
function safeEq(a,b){ const A=Buffer.from(String(a)), B=Buffer.from(String(b));
  if(A.length!==B.length){ try{ crypto.timingSafeEqual(A,A); }catch(e){} return false; }
  try{ return crypto.timingSafeEqual(A,B); }catch(e){ return false; } }
/* sign-in brute force: a generous 12 tries, then a short 60-second cool-off that
   grows only if attacks keep coming (auto-expires, logged). Kind to typos, hard on bots. */
const authFails=new Map();
const BRUTE_FREE=12, BRUTE_BASE=60*1000, BRUTE_MAX=10*60*1000;
function bruteKey(req,who){ return (req.ip||"?")+"|"+String(who||"").toLowerCase().slice(0,80); }
function bruteLocked(key){ const e=authFails.get(key); if(!e) return 0;
  if(e.until && Date.now()>e.until){ authFails.delete(key); return 0; } // a real lock-window expired → fresh start
  return e.n>BRUTE_FREE ? Math.ceil((e.until-Date.now())/1000) : 0; }
function bruteFail(req,who){ const key=bruteKey(req,who); const e=authFails.get(key)||{n:0,until:0};
  e.n++; e.t=Date.now();
  if(e.n>BRUTE_FREE){ const over=e.n-BRUTE_FREE; e.until=Date.now()+Math.min(BRUTE_MAX, BRUTE_BASE*over); } // 60s, 120s, 180s… capped 10m
  authFails.set(key,e);
  logline({ev:"login-fail",ip:req.ip,who:String(who||"").slice(0,80)});
  if(authFails.size>5000) for(const [k,v] of authFails){ if(Date.now()>v.until) authFails.delete(k); } }
setInterval(()=>{ for(const [k,v] of authFails) if(Date.now()>(v.until||v.t+15*60000)) authFails.delete(k); }, 5*60000).unref();
function bruteOk(req,who){ authFails.delete(bruteKey(req,who)); }

/* ---------- middleware ---------- */
app.use(sec.headers());
app.use(compression({ filter:(req,res)=> !/event-stream/.test(String(res.getHeader("Content-Type")||"")) && compression.filter(req,res) }));
/* CORS: the site and its API share one origin, so production needs none. ORIGINS (comma-separated) adds
   exact extra sites. In local development, pages opened from file:// or another localhost port may call the API. */
const ORIGINS=(process.env.ORIGINS||"").split(",").map(s=>s.trim().replace(/\/+$/,"")).filter(Boolean);
const okOrigin=o=> ORIGINS.includes(o) || (!IS_PROD && (o==="null" || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)));
app.use("/api",(req,res,next)=>{ if(!IS_PROD && req.method==="OPTIONS") res.setHeader("Access-Control-Allow-Private-Network","true"); next(); });
app.use("/api",cors({ origin:(o,cb)=>cb(null, !!o && okOrigin(o)) }));
app.use("/api",sec.limits.api());
app.use("/api",(req,res,next)=>{ res.setHeader("Cache-Control","no-store"); next(); });
app.use(["/api/contact","/api/consult","/api/subscribe"], sec.limits.forms());
app.use(["/api/analytics","/api/log","/api/presence"], sec.limits.beacons());
/* Bodies: strangers get 64 KB. Only a signed-in session may send a large one (photos, plans), and it is
   checked before a single byte of the body is parsed. */
const small=express.json({ limit:"64kb" }), big=express.json({ limit:"30mb" });
const BIG=/^\/api\/(content$|projects(\/|$)|admin\/portal\/)/;
app.use("/api",(req,res,next)=> (BIG.test(req.originalUrl.split("?")[0]) && authUser(req) ? big : small)(req,res,next));
app.use("/api",(req,res,next)=>{ if(req.body===undefined || req.body===null || typeof req.body!=="object") req.body={}; next(); });
function validStr(v,max){ return typeof v==="string" && v.length<=max; }

/* ---------- content (marketing / CMS) ---------- */
app.get("/healthz",(req,res)=> res.json({ ok:true }));
app.post("/api/stream-ticket",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"}); res.json({ ticket:ticketFor(u) }); });
app.get("/api/content", (req,res)=> res.json({ content: db.content||{} }));
app.post("/api/login", (req,res)=>{ // studio master password (used by the CMS)
  const locked=bruteLocked(bruteKey(req,"admin"));
  if(locked) return res.status(429).json({ error:"Too many attempts — locked for "+locked+"s." });
  if(req.body && safeEq(req.body.password||"", ADMIN_PASSWORD)){
    bruteOk(req,"admin");
    return res.json({ token: sign({ role:"admin", fp:masterFp(), exp:Date.now()+1000*60*60*12 }) });
  }
  bruteFail(req,"admin");
  res.status(401).json({ error:"Wrong password" });
});
app.post("/api/content", (req,res)=>{
  const u=can(req,res,"site","publish"); if(!u) return;
  const c=clean.content(req.body.content); if(!c) return res.status(400).json({error:"Bad content"});
  db.content=c; persist(); logline({ev:"content-publish",by:u.email}); insDirty(); res.json({ ok:true, savedAt:Date.now() });
});

/* async route errors reach the error handler instead of hanging the request */
function wrap(fn){ return (req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next); }

/* ---------- accounts ---------- */
app.post("/api/auth/register", wrap(async (req,res)=>{
  // Public self-registration is CLOSED — the studio creates every account in the CMS (Accounts tab).
  // Single exception: a fresh, empty server accepts its very first account, which becomes the admin (bootstrap).
  if(db.users.length>0) return res.status(403).json({error:"Accounts are created by the studio — sign in with the details you were given."});
  // In production it also needs the master password, so a stranger can't reach a new deployment first and own it.
  const { password } = req.body, email=clean.email(req.body.email);
  const locked=bruteLocked(bruteKey(req,"bootstrap")); if(locked) return res.status(429).json({ error:"Too many attempts — locked for "+locked+"s." });
  if(IS_PROD && !safeEq(req.body.setupKey||"", ADMIN_PASSWORD)){ bruteFail(req,"bootstrap"); return res.status(403).json({error:"First-time setup needs the studio master password (setupKey)."}); }
  if(!email) return res.status(400).json({error:"A valid email is required"});
  if(pwError(password)) return res.status(400).json({error:pwError(password)});
  const salt=crypto.randomBytes(16).toString("hex"), pass=await hash(password,salt);
  if(db.users.length>0) return res.status(403).json({error:"An admin already exists."}); // two setups racing: first one wins
  const u={ id:uid(), email, salt, pass, role:"admin", plan:"free", createdAt:Date.now() };
  db.users.push(u); persist(); logline({ev:"register-bootstrap",uid:u.id});
  res.json({ token:tokenFor(u), user:safeUser(u) });
}));
const DUMMY_SALT=crypto.randomBytes(16).toString("hex");
app.post("/api/auth/login", wrap(async (req,res)=>{
  const email=clean.str(req.body.email,200).trim().toLowerCase(), password=clean.str(req.body.password,200);
  const locked=bruteLocked(bruteKey(req,email));
  if(locked) return res.status(429).json({ error:"Too many attempts — locked for "+locked+"s." });
  const u=db.users.find(x=>x.email===email);
  const h=await hash(password, u?u.salt:DUMMY_SALT); // unknown emails cost the same time, so timing can't reveal who has an account
  if(!u || !safeEq(u.pass, h)){
    bruteFail(req,email);
    return res.status(401).json({error:"Invalid credentials"});
  }
  bruteOk(req,email);
  res.json({ token:tokenFor(u), user:safeUser(u) });
}));
app.get("/api/me",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"}); res.json({ user:safeUser(u) }); });

/* ---------- builder projects (per user, versioned, shareable) ---------- */
const FREE_PROJECTS=5, MAX_PLAN=2_000_000;
function planData(d){ const v=clean.plain(d && typeof d==="object" ? d : {}); if(JSON.stringify(v).length>MAX_PLAN) throw Object.assign(new Error("Plan too large"),{status:413}); return v; }
function ownProject(u,id){ return db.projects.find(p=>p.id===id && p.ownerId===u.id); }
app.get("/api/projects",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  res.json({ projects: db.projects.filter(p=>p.ownerId===u.id).map(p=>({id:p.id,name:p.name,updatedAt:p.updatedAt,shareId:p.shareId||null,versions:(p.versions||[]).length})) }); });
app.post("/api/projects",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const name=clean.line(req.body.name,120)||"Untitled", data=planData(req.body.data);
  if(u.plan==="free" && db.projects.filter(p=>p.ownerId===u.id).length>=(FREE_PROJECTS)) return res.status(402).json({error:"Free plan limit reached (5 projects). Upgrade to Pro.",upgrade:true});
  const p={ id:uid(), ownerId:u.id, name, data, updatedAt:Date.now(), versions:[] };
  db.projects.push(p); persist(); res.json({ id:p.id }); });
app.get("/api/projects/:id",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=ownProject(u,req.params.id); if(!p) return res.status(404).json({error:"Not found"}); res.json({ project:p }); });
app.put("/api/projects/:id",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=ownProject(u,req.params.id); if(!p) return res.status(404).json({error:"Not found"});
  if(req.body.data && typeof req.body.data==="object"){ const data=planData(req.body.data);
    p.versions=p.versions||[]; p.versions.push({t:p.updatedAt,data:p.data}); if(p.versions.length>30) p.versions.shift(); p.data=data; }
  if(clean.line(req.body.name,120)) p.name=clean.line(req.body.name,120);
  p.updatedAt=Date.now(); persist(); res.json({ ok:true, versions:(p.versions||[]).length }); });
app.delete("/api/projects/:id",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const i=db.projects.findIndex(p=>p.id===req.params.id && p.ownerId===u.id); if(i<0) return res.status(404).json({error:"Not found"});
  db.projects.splice(i,1); persist(); res.json({ ok:true }); });
app.get("/api/projects/:id/versions",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=ownProject(u,req.params.id); if(!p) return res.status(404).json({error:"Not found"});
  res.json({ versions:(p.versions||[]).map((v,i)=>({index:i,t:v.t})) }); });
app.get("/api/projects/:id/versions/:vi",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=ownProject(u,req.params.id); if(!p) return res.status(404).json({error:"Not found"});
  const v=(p.versions||[])[+req.params.vi]; if(!v) return res.status(404).json({error:"No version"}); res.json({ data:v.data,t:v.t }); });
app.post("/api/projects/:id/share",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=ownProject(u,req.params.id); if(!p) return res.status(404).json({error:"Not found"});
  p.shareId=p.shareId||uid(); persist(); res.json({ shareId:p.shareId }); });
app.delete("/api/projects/:id/share",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=ownProject(u,req.params.id); if(!p) return res.status(404).json({error:"Not found"});
  delete p.shareId; persist(); res.json({ ok:true }); });
app.get("/api/shared/:shareId",(req,res)=>{ const p=db.projects.find(x=>x.shareId&&x.shareId===req.params.shareId); if(!p) return res.status(404).json({error:"Not found"});
  res.json({ name:p.name, data:p.data, updatedAt:p.updatedAt }); });

/* ---------- plans / billing (Stripe scaffold) ---------- */
app.get("/api/plans",(req,res)=> res.json({ plans:[
  { id:"free", name:"Studio Free", price:0, features:["5 cloud projects","DXF / OBJ / PDF export","Version history (30)","Share links"] },
  { id:"pro", name:"Studio Pro", price:24, features:["Unlimited projects","Everything in Free","Priority support","Team seats (soon)"] }
]}));
app.post("/api/billing/checkout",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  res.status(501).json({ error:"Online checkout isn't open yet — write to the studio and we'll switch your account to Pro.", plan:"pro" }); // see server/README (Payments)
});

/* ---------- contact form ---------- */
const bot=b=>!!clean.str(b.website,200); // hidden field real people never see; bots fill it in and get a polite, empty "ok"
function slack(text){ if(!SLACK_WEBHOOK) return; const safe=text.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  fetch(SLACK_WEBHOOK,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:safe}),signal:AbortSignal.timeout(8000)}).catch(e=>console.error("slack",e.message)); }
app.post("/api/contact",(req,res)=>{
  const b=req.body; if(bot(b)) return res.json({ ok:true });
  const name=clean.line(b.name,120), email=clean.email(b.email), message=clean.str(b.message,4000).trim();
  if(!name || !email || message.length<2) return res.status(400).json({error:"Please enter your name, a valid email and a message."});
  db.messages.unshift({ id:uid(), name, email, message, t:Date.now(), read:false }); if(db.messages.length>1000) db.messages.pop(); persist();
  logline({ev:"contact",email}); insDirty(); slack("New Elevé enquiry from "+name+" ("+email+"):\n"+message);
  res.json({ ok:true });
});
app.get("/api/messages",(req,res)=>{ const u=can(req,res,"site","view"); if(!u) return;
  res.json({ messages: db.messages||[] }); });
app.post("/api/subscribe",(req,res)=>{ if(bot(req.body)) return res.json({ ok:true });
  const email=clean.email(req.body.email); if(!email) return res.status(400).json({error:"Please enter a valid email."});
  if(!db.subscribers.find(x=>x.email===email)){ if(db.subscribers.length>=20000) return res.status(503).json({error:"The list is full right now."}); db.subscribers.push({email,t:Date.now()}); persist(); logline({ev:"subscribe",email}); insDirty(); }
  res.json({ ok:true }); });
app.post("/api/consult",(req,res)=>{ const b=req.body; if(bot(b)) return res.json({ ok:true });
  const name=clean.line(b.name,120), email=clean.email(b.email), date=clean.str(b.date,10), note=clean.str(b.note,2000).trim();
  const time=["Morning","Afternoon","Evening"].includes(b.time)?b.time:"Morning";
  if(!name||!email) return res.status(400).json({error:"Please enter your name and a valid email."});
  const day=/^\d{4}-\d{2}-\d{2}$/.test(date)?Date.parse(date+"T12:00:00Z"):NaN;
  if(!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==date) return res.status(400).json({error:"Please choose a valid date."});
  if(day<Date.now()-86400000||day>Date.now()+366*86400000) return res.status(400).json({error:"Please choose a date within the next year."});
  db.consults.unshift({ id:uid(), name, email, date, time, note, t:Date.now() }); if(db.consults.length>1000) db.consults.pop(); persist();
  logline({ev:"consult",email,date}); insDirty(); slack("New consultation booking: "+name+" ("+email+") on "+date+", "+time+(note?("\n"+note):""));
  res.json({ ok:true }); });
app.get("/api/admin/inbox",(req,res)=>{ const u=can(req,res,"site","view"); if(!u) return;
  res.json({ messages:db.messages||[], consults:db.consults||[], subscribers:db.subscribers||[] }); });

/* ---------- CLIENT PORTAL (production) ----------
   Each client owns an ISOLATED database file: server/portals/<uid>.json
   (atomic debounced writes, in-memory cache, migration from legacy db.portal).
   Clients get an empty workspace until the studio publishes content through
   the CMS master-control desk; every event lands in the portal's activity log. */
const PORTALS = process.env.PORTAL_DIR || path.join(__dirname, "portals");
try{ if(!fs.existsSync(PORTALS)) fs.mkdirSync(PORTALS,{recursive:true}); }catch(e){}
const pCache=new Map(), pTimers=new Map();
function pFile(uidStr){ return path.join(PORTALS, String(uidStr).replace(/[^A-Za-z0-9_-]/g,"")+".json"); }
/* ----- live sync (Server-Sent Events): every save pushes to open portals/CMS ----- */
const pSubs=new Map(); // uid -> Set<res>
function pNotify(uidStr,doc){
  const set=pSubs.get(uidStr); if(!set||!set.size) return;
  const payload="data:"+JSON.stringify({updatedAt:doc.updatedAt})+"\n\n";
  for(const r of set){ try{ r.write(payload); }catch(e){} }
}
function sseOpen(req,res,uidStr){
  res.writeHead(200,{ "Content-Type":"text/event-stream", "Cache-Control":"no-cache, no-transform", "Connection":"keep-alive", "X-Accel-Buffering":"no" });
  res.write("retry: 3000\n\n");
  let set=pSubs.get(uidStr); if(!set){ set=new Set(); pSubs.set(uidStr,set); }
  if(set.size>=20){ const oldest=set.values().next().value; set.delete(oldest); oldest.end(); } // cap open streams per workspace
  set.add(res);
  const hb=setInterval(()=>{ try{ res.write(":hb\n\n"); }catch(e){} },25000); hb.unref();
  req.on("close",()=>{ clearInterval(hb); set.delete(res); if(!set.size) pSubs.delete(uidStr); });
}
function savePortal(uidStr,doc,immediate){
  doc.updatedAt=Date.now(); pCache.set(uidStr,doc); pNotify(uidStr,doc); insDirty();
  clearTimeout(pTimers.get(uidStr));
  const write=()=>{ pTimers.delete(uidStr); try{ fs.writeFileSync(pFile(uidStr)+".tmp",JSON.stringify(doc),{mode:0o600}); fs.renameSync(pFile(uidStr)+".tmp",pFile(uidStr)); }catch(e){ console.error("portal persist",e.message); } pgMark("portal:"+uidStr); };
  if(immediate) write(); else pTimers.set(uidStr,setTimeout(write,200));
}
function loadPortal(uidStr){
  if(pCache.has(uidStr)) return pCache.get(uidStr);
  let doc=null;
  try{ doc=JSON.parse(fs.readFileSync(pFile(uidStr),"utf8")); }catch(e){}
  if(!doc && db.portal && db.portal[uidStr]){ doc=db.portal[uidStr]; doc.activity=doc.activity||[]; delete db.portal[uidStr]; persist(); savePortal(uidStr,doc,true); }
  pCache.set(uidStr,doc||null); return doc||null;
}
function pact(doc,by,text,who){ doc.activity=doc.activity||[]; doc.activity.unshift({t:Date.now(),by:String(by).slice(0,80),text:String(text).slice(0,300),who:who?String(who).slice(0,120):undefined}); if(doc.activity.length>300) doc.activity.pop(); }
function emptyPortal(){ return { project:null, actions:[], moodboards:{rooms:[]}, reactions:{}, comments:{},
  renders:{rooms:[]}, approvals:[], materials:[], budget:{currency:"€",categories:[],milestones:[]},
  threads:[{id:uid(),title:"General",messages:[]}], schedule:[], activity:[], updatedAt:Date.now() }; }
function portalOf(u){ let d=loadPortal(u.id); if(!d){ d=emptyPortal(); pact(d,"system","Workspace created for "+(u.email||u.id)); savePortal(u.id,d,true); } return d; }
function demoPortal(){
  const g=(a,c1,c2)=>"linear-gradient("+a+"deg,"+c1+","+c2+")";
  const now=Date.now(), day=86400000;
  return {
    project:{ name:"Aurora Penthouse", location:"Lisbon · Residential", code:"ELV-2461",
      phases:["Concept","Design Development","Procurement","Execution","Styling"], phase:1,
      startedAt:now-60*day, targetAt:now+140*day },
    actions:[
      { id:"a1", label:"Approve the Living Room moodboard", tab:"mood", done:false },
      { id:"a2", label:"Review Kitchen render v2", tab:"rend", done:false },
      { id:"a3", label:"Confirm marble slab selection", tab:"appr", done:false },
      { id:"a4", label:"Sign off Design Development milestone", tab:"budg", done:false }
    ],
    moodboards:{ rooms:[
      { id:"living", name:"Living Room", items:[
        { id:"mb1", name:"Travertine wall", cat:"Stone", sw:g(135,"#ddd2c0","#bfb09a") },
        { id:"mb2", name:"Smoked oak floor", cat:"Wood", sw:g(150,"#a98a68","#7d6248") },
        { id:"mb3", name:"Bouclé sofa", cat:"Furniture", sw:g(120,"#ebe5da","#d2c9ba"), ai:"Matches your travertine + oak palette" },
        { id:"mb4", name:"Brushed brass sconce", cat:"Lighting", sw:g(160,"#d3b57c","#9c7d49") },
        { id:"mb5", name:"Linen drapery", cat:"Fabric", sw:g(140,"#efeae0","#d8d0c2") },
        { id:"mb6", name:"Basalt coffee table", cat:"Furniture", sw:g(125,"#4b4d51","#2f3134"), ai:"Pairs with the smoked oak tone" }
      ]},
      { id:"suite", name:"Master Suite", items:[
        { id:"mb7", name:"Lime-washed walls", cat:"Finish", sw:g(140,"#ece7dd","#d5ccbd") },
        { id:"mb8", name:"Walnut headboard", cat:"Wood", sw:g(150,"#7a5a42","#523a2a") },
        { id:"mb9", name:"Wool rug — undyed", cat:"Fabric", sw:g(130,"#eae4d8","#cfc5b4"), ai:"Completes the suite's soft neutrals" },
        { id:"mb10", name:"Paper pendant", cat:"Lighting", sw:g(155,"#f4efe4","#dcd3c1") }
      ]},
      { id:"kitchen", name:"Kitchen", items:[
        { id:"mb11", name:"Honed basalt counter", cat:"Stone", sw:g(135,"#585b60","#3b3d41") },
        { id:"mb12", name:"Rift oak cabinetry", cat:"Wood", sw:g(145,"#c9aa80","#a5855d") },
        { id:"mb13", name:"Linear pendant", cat:"Lighting", sw:g(120,"#3a3b3e","#1f2022") }
      ]}
    ]},
    reactions:{}, comments:{
      "mb3":[ { id:uid(), by:"studio", who:"Camille — Lead Designer", text:"We softened the arm profile from the first pass — sits lower against the window line.", t:now-6*day } ],
      "render:living:v2":[ { id:uid(), by:"studio", who:"Atelier — 3D", text:"Lighting re-balanced for the 6pm sun study you asked about.", t:now-2*day } ]
    },
    renders:{ rooms:[
      { id:"living", name:"Living Room", approved:null, versions:[
        { v:"v1", label:"Concept v1", before:"/assets/projects/aurora-1-sketch.jpg", after:"/assets/projects/aurora-1.jpg", note:"First massing + palette" },
        { v:"v2", label:"Concept v2", before:"/assets/projects/aurora-1-sketch.jpg", after:"/assets/projects/aurora-1.jpg", note:"Lower sofa line, warmer light" },
        { v:"final", label:"Final", before:"/assets/projects/aurora-1-sketch.jpg", after:"/assets/projects/aurora-1.jpg", note:"Presentation render" } ]},
      { id:"suite", name:"Terrace", approved:null, versions:[
        { v:"v1", label:"Concept v1", before:"/assets/projects/aurora-3-sketch.jpg", after:"/assets/projects/aurora-3.jpg", note:"Initial layout" },
        { v:"final", label:"Final", before:"/assets/projects/aurora-3-sketch.jpg", after:"/assets/projects/aurora-3.jpg", note:"Presentation render" } ]},
      { id:"kitchen", name:"Kitchen", approved:null, versions:[
        { v:"v1", label:"Concept v1", before:"/assets/projects/aurora-2-sketch.jpg", after:"/assets/projects/aurora-2.jpg", note:"Island study" },
        { v:"v2", label:"Concept v2", before:"/assets/projects/aurora-2-sketch.jpg", after:"/assets/projects/aurora-2.jpg", note:"Pendant + counter revised" } ]}
    ]},
    approvals:[
      { id:"ap1", title:"Living Room moodboard", room:"Living Room", due:now+3*day, status:"pending" },
      { id:"ap2", title:"Kitchen render v2", room:"Kitchen", due:now+5*day, status:"pending" },
      { id:"ap3", title:"Marble slab — Estremoz lot #14", room:"Bathrooms", due:now+7*day, status:"pending" },
      { id:"ap4", title:"Suite lighting concept", room:"Master Suite", due:now-9*day, status:"approved", decidedAt:now-9*day }
    ],
    materials:[
      { id:"m1", name:"Estremoz marble", cat:"Stone", finish:"Honed", sku:"EST-014", supplier:"Solancis", status:"lead", lead:"6 wks", room:"Bathrooms" },
      { id:"m2", name:"Smoked oak — wide plank", cat:"Wood", finish:"UV oil", sku:"OAK-220W", supplier:"Dinesen", status:"stock", room:"Living Room" },
      { id:"m3", name:"Lime paint — Bone", cat:"Paint", finish:"Matt", sku:"LP-BN-05", supplier:"Bauwerk", status:"stock", room:"Whole home" },
      { id:"m4", name:"Brushed brass sconce", cat:"Lighting", finish:"Satin", sku:"SC-114-BR", supplier:"Apparatus", status:"lead", lead:"10 wks", room:"Living Room" },
      { id:"m5", name:"Bouclé — natural", cat:"Fabric", finish:"—", sku:"BC-020", supplier:"Dedar", status:"back", room:"Living Room" },
      { id:"m6", name:"Honed basalt slab", cat:"Stone", finish:"Honed", sku:"BAS-3cm", supplier:"Solancis", status:"lead", lead:"4 wks", room:"Kitchen" }
    ],
    budget:{ currency:"€", categories:[
      { id:"b1", name:"Joinery & millwork", est:64000, actual:58200 },
      { id:"b2", name:"Stone & surfaces", est:38000, actual:41500 },
      { id:"b3", name:"Furniture", est:72000, actual:47300 },
      { id:"b4", name:"Lighting", est:22000, actual:19800 },
      { id:"b5", name:"Fabric & styling", est:18000, actual:6100 } ],
      milestones:[
      { id:"pm1", label:"Engagement — signed", amount:24000, due:now-55*day, status:"paid" },
      { id:"pm2", label:"Concept approval", amount:36000, due:now-20*day, status:"paid" },
      { id:"pm3", label:"Design Development sign-off", amount:48000, due:now+10*day, status:"due" },
      { id:"pm4", label:"Procurement release", amount:60000, due:now+45*day, status:"upcoming" } ]},
    threads:[
      { id:"t1", title:"General", messages:[
        { id:uid(), by:"studio", who:"Camille — Lead Designer", text:"Welcome to your portal. Everything we decide together lives here — moodboards, renders, approvals and the schedule.", t:now-58*day },
        { id:uid(), by:"studio", who:"Rui — Project Manager", text:"Site measurements are confirmed. Design Development is underway.", t:now-30*day } ]},
      { id:"t2", title:"Living Room", messages:[
        { id:uid(), by:"studio", who:"Camille — Lead Designer", text:"Two sofa directions are on the moodboard — the bouclé is our recommendation for the light in that room.", t:now-6*day } ]},
      { id:"t3", title:"Procurement", messages:[
        { id:uid(), by:"studio", who:"Rui — Project Manager", text:"The Dedar bouclé is backordered at the mill. We have two alternatives ready if the 12-week window doesn't work.", t:now-1*day } ]}
    ],
    schedule:[
      { id:"s1", date:now-60*day, title:"Engagement begins — Concept phase", kind:"phase", status:"done" },
      { id:"s2", date:now-32*day, title:"Site survey & measurements", kind:"site", status:"done" },
      { id:"s3", date:now-20*day, title:"Concept approved", kind:"phase", status:"done" },
      { id:"s4", date:now+10*day, title:"Design Development sign-off", kind:"phase", status:"next" },
      { id:"s5", date:now+24*day, title:"Site visit — services first fix", kind:"site", status:"planned" },
      { id:"s6", date:now+45*day, title:"Procurement release", kind:"phase", status:"planned" },
      { id:"s7", date:now+96*day, title:"Stone & joinery delivery", kind:"delivery", status:"planned" },
      { id:"s8", date:now+126*day, title:"Installation week", kind:"install", status:"planned" },
      { id:"s9", date:now+140*day, title:"Styling & reveal", kind:"phase", status:"planned" }
    ]
  };
}
/* ----- client endpoints (each writes to the client's own DB file) ----- */
/* the portal belongs to clients — staff work through the CMS desk and never get a stray workspace of their own */
app.use("/api/portal",(req,res,next)=>{ if(req.path==="/events") return next(); const u=authUser(req);
  if(u && u.role!=="user") return res.status(403).json({error:"This is a studio account — open client workspaces from the CMS.",staff:true}); next(); });
app.get("/api/portal",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  res.json({ portal: portalOf(u), user: safeUser(u) }); });
/* live stream — authorised by a one-minute ticket from POST /api/stream-ticket */
app.get("/api/portal/events",(req,res)=>{
  const u=streamUser(req); if(!u||u.id==="admin") return res.status(401).json({error:"Unauthorized"});
  sseOpen(req,res,u.id);
});
app.post("/api/portal/react",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=portalOf(u), { itemId, like }=req.body||{};
  if(!clean.validId(itemId)||!p.moodboards.rooms.some(r=>(r.items||[]).some(i=>i.id===itemId))) return res.status(400).json({error:"Bad item"});
  if(like===true||like===false){ p.reactions[itemId]={like,t:Date.now()}; pact(p,"client",(like?"Liked":"Passed on")+" a moodboard item", u.email); }
  else delete p.reactions[itemId];
  savePortal(u.id,p); res.json({ ok:true, reactions:p.reactions }); });
app.post("/api/portal/comment",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=portalOf(u), { refId, text }=req.body||{};
  if(!clean.validId(refId)||(!p.comments[refId]&&Object.keys(p.comments).length>=2000)||!validStr(text,2000)||!text.trim()) return res.status(400).json({error:"A comment is required"});
  p.comments[refId]=p.comments[refId]||[];
  const c={ id:uid(), by:"client", text:text.trim().slice(0,2000), t:Date.now() };
  p.comments[refId].push(c); if(p.comments[refId].length>500) p.comments[refId].shift(); pact(p,"client","Commented on "+refId, u.email);
  savePortal(u.id,p); res.json({ ok:true, comment:c }); });
app.post("/api/portal/approve",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=portalOf(u), { id, action, note }=req.body||{};
  const a=p.approvals.find(x=>x.id===id); if(!a) return res.status(404).json({error:"Not found"});
  if(a.status!=="pending") return res.status(409).json({error:"This was already decided — message the studio to reopen it."});
  if(action==="approve"){ a.status="approved"; a.decidedAt=Date.now(); delete a.note; pact(p,"client","Approved: "+a.title, u.email); }
  else if(action==="changes"){ a.status="changes"; a.decidedAt=Date.now(); a.note=validStr(note,2000)?note.trim().slice(0,2000):""; pact(p,"client","Requested changes: "+a.title, u.email); }
  else return res.status(400).json({error:"Bad action"});
  savePortal(u.id,p); res.json({ ok:true, approval:a }); });
app.post("/api/portal/render-approve",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=portalOf(u), { roomId, version }=req.body||{};
  const r=p.renders.rooms.find(x=>x.id===roomId); if(!r) return res.status(404).json({error:"Not found"});
  if(!r.versions.find(v=>v.v===version)) return res.status(400).json({error:"Bad version"});
  r.approved=version; pact(p,"client","Approved render "+version+" — "+r.name, u.email);
  savePortal(u.id,p); res.json({ ok:true, approved:version }); });
app.post("/api/portal/message",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=portalOf(u), { threadId, text }=req.body||{};
  const t=p.threads.find(x=>x.id===threadId); if(!t) return res.status(404).json({error:"Not found"});
  if(!validStr(text,4000)||!text.trim()) return res.status(400).json({error:"A message is required"});
  const m={ id:uid(), by:"client", text:text.trim().slice(0,4000), t:Date.now() };
  t.messages.push(m); if(t.messages.length>5000) t.messages.shift(); pact(p,"client","Message in “"+t.title+"”", u.email);
  savePortal(u.id,p); res.json({ ok:true, message:m }); });
app.post("/api/portal/action",(req,res)=>{ const u=authUser(req); if(!u) return res.status(401).json({error:"Unauthorized"});
  const p=portalOf(u), { id, done }=req.body||{};
  const a=p.actions.find(x=>x.id===id); if(!a) return res.status(404).json({error:"Not found"});
  a.done=!!done; if(done) pact(p,"client","Completed action: "+a.label, u.email);
  savePortal(u.id,p); res.json({ ok:true }); });

/* ----- studio MASTER CONTROL (staff roles; used by the CMS desk) -----
   admin    → everything (accounts, site content, portals)
   editor   → edits & publishes the public website content
   designer → runs client portals: publishes sections, replies to clients
   user     → a client; portal access only, never staff surfaces */
/* ----- per-user privileges: the role gives defaults, u.perms overrides individual switches.
   Areas × actions:  site: view, publish · portal: view, edit, reply, reset · accounts: view, create, edit, delete
   Admins are never restricted; clients (role "user") never gain staff privileges. */
const PERM_SHAPE={ site:["view","publish"], portal:["view","edit","reply","reset"], accounts:["view","create","edit","delete"] };
const DEFAULT_PERMS={
  admin:   { site:["view","publish"], portal:["view","edit","reply","reset"], accounts:["view","create","edit","delete"] },
  editor:  { site:["view","publish"], portal:[], accounts:[] },
  designer:{ site:[], portal:["view","edit","reply","reset"], accounts:[] },
  user:    { site:[], portal:[], accounts:[] }
};
function permsOf(u){
  const role=u.role||"user", out={};
  for(const area in PERM_SHAPE){ out[area]={};
    for(const k of PERM_SHAPE[area]){
      let v=(DEFAULT_PERMS[role]&&DEFAULT_PERMS[role][area]||[]).indexOf(k)>=0;
      if(role==="admin") v=true;
      else if(role!=="user"&&u.perms&&u.perms[area]&&(k in u.perms[area])) v=!!u.perms[area][k];
      else if(role==="user") v=false;
      out[area][k]=v;
    } }
  return out;
}
function can(req,res,area,action){
  const u=authUser(req);
  if(!u){ res.status(401).json({error:"Unauthorized"}); return null; }
  const p=permsOf(u);
  if(!p[area]||!p[area][action]){ res.status(403).json({error:"Missing privilege: "+area+"."+action}); return null; }
  return u;
}
const clientById=id=>db.users.find(x=>x.id===id&&x.role==="user");
const P_SECTIONS=["project","actions","moodboards","renders","approvals","materials","budget","threads","schedule"];
app.get("/api/admin/portal/clients",(req,res)=>{ if(!can(req,res,"portal","view")) return;
  const list=db.users.filter(u=>u.role==="user").map(u=>{ const d=loadPortal(u.id); // clients only — staff never appear as clients
    return { id:u.id, email:u.email, createdAt:u.createdAt,
      project:d&&d.project?d.project.name:null, phase:d&&d.project?(d.project.phases||[])[d.project.phase]||null:null,
      pending:d?d.approvals.filter(a=>a.status==="pending").length:0,
      msgs:d?d.threads.reduce((s,t)=>s+t.messages.length,0):0,
      updatedAt:d?d.updatedAt:null }; });
  res.json({ clients:list }); });
app.get("/api/admin/portal/:uid",(req,res)=>{ if(!can(req,res,"portal","view")) return;
  const target=clientById(req.params.uid); if(!target) return res.status(404).json({error:"No such client"});
  let d=loadPortal(target.id); if(!d){ d=emptyPortal(); pact(d,"studio","Workspace created"); savePortal(target.id,d,true); }
  res.json({ portal:d, client:safeUser(target) }); });
/* live stream for the master-control desk (60-second ticket in ?t= — admin or designer) */
app.get("/api/admin/portal/:uid/events",(req,res)=>{
  const eu=streamUser(req);
  if(!eu||!permsOf(eu).portal.view) return res.status(401).json({error:"Unauthorized"});
  const target=clientById(req.params.uid); if(!target) return res.status(404).json({error:"No such client"});
  sseOpen(req,res,target.id);
});
app.put("/api/admin/portal/:uid",(req,res)=>{ const actor=can(req,res,"portal","edit"); if(!actor) return;
  const target=clientById(req.params.uid); if(!target) return res.status(404).json({error:"No such client"});
  const { section, data }=req.body||{};
  if(P_SECTIONS.indexOf(section)<0) return res.status(400).json({error:"Unknown section"});
  const d=loadPortal(target.id)||emptyPortal(), next=clean.section[section](data,d[section]);
  if(JSON.stringify(next).length>24_000_000) return res.status(413).json({error:"Section too large — try smaller images"});
  d[section]=next; pact(d,"studio","Updated "+section, actor.email);
  savePortal(target.id,d,true); logline({ev:"portal-admin-edit",by:actor.email,client:target.email,section});
  res.json({ ok:true, updatedAt:d.updatedAt, data:next }); });
app.post("/api/admin/portal/:uid/reply",(req,res)=>{ const actor=can(req,res,"portal","reply"); if(!actor) return;
  const target=clientById(req.params.uid); if(!target) return res.status(404).json({error:"No such client"});
  const d=loadPortal(target.id)||emptyPortal();
  const { threadId, refId, text, who }=req.body||{};
  if(!validStr(text,4000)||!text.trim()) return res.status(400).json({error:"A message is required"});
  const entry={ id:uid(), by:"studio", who:validStr(who,80)&&who.trim()?who.trim():"Elevé Studio", text:text.trim().slice(0,4000), t:Date.now() };
  if(threadId){ const t=d.threads.find(x=>x.id===threadId); if(!t) return res.status(404).json({error:"Thread not found"});
    t.messages.push(entry); pact(d,"studio","Replied in “"+t.title+"”", actor.email); }
  else if(clean.validId(refId)){ d.comments[refId]=d.comments[refId]||[]; d.comments[refId].push(entry); pact(d,"studio","Replied on "+refId, actor.email); }
  else return res.status(400).json({error:"threadId or refId required"});
  savePortal(target.id,d,true); logline({ev:"portal-reply",by:actor.email,client:target.email}); res.json({ ok:true, message:entry }); });
app.post("/api/admin/portal/:uid/seed-demo",(req,res)=>{ const actor=can(req,res,"portal","edit"); if(!actor) return;
  const target=clientById(req.params.uid); if(!target) return res.status(404).json({error:"No such client"});
  const d=demoPortal(); d.activity=[]; pact(d,"studio","Published the Aurora Penthouse showcase", actor.email);
  savePortal(target.id,d,true); logline({ev:"portal-seed",by:actor.email,client:target.email}); res.json({ ok:true }); });
app.post("/api/admin/portal/:uid/reset",(req,res)=>{ const actor=can(req,res,"portal","reset"); if(!actor) return;
  const target=clientById(req.params.uid); if(!target) return res.status(404).json({error:"No such client"});
  const d=emptyPortal(); pact(d,"studio","Workspace reset", actor.email);
  savePortal(target.id,d,true); logline({ev:"portal-reset",by:actor.email,client:target.email}); res.json({ ok:true }); });

/* ----- ACCOUNT MANAGEMENT (admin only; used by the CMS Accounts desk) ----- */
app.get("/api/admin/users",(req,res)=>{ if(!can(req,res,"accounts","view")) return;
  res.json({ users: db.users.map(u=>{ const d=loadPortal(u.id);
    return { id:u.id, email:u.email, role:u.role, plan:u.plan, createdAt:u.createdAt,
      can:permsOf(u), perms:u.perms||null,
      project:d&&d.project?d.project.name:null,
      msgs:d?d.threads.reduce((s,t)=>s+t.messages.length,0):0,
      builderProjects:db.projects.filter(p=>p.ownerId===u.id).length }; }) }); });
/* Only an admin may touch admins or staff roles and privileges. Without this, a designer who was given
   "accounts: edit" could promote themselves, or reset an admin's password and sign in as them. */
const isAdmin=u=>u.role==="admin", ROLE_OK=["user","designer","editor","admin"];
const deny=(res,msg)=>{ res.status(403).json({error:msg}); return true; };
app.post("/api/admin/users", wrap(async (req,res)=>{ const actor=can(req,res,"accounts","create"); if(!actor) return;
  const { password }=req.body, email=clean.email(req.body.email), role=ROLE_OK.includes(req.body.role)?req.body.role:"user";
  if(role!=="user"&&!isAdmin(actor)) return deny(res,"Only an admin can create staff accounts.");
  if(!email) return res.status(400).json({error:"A valid email is required"});
  if(pwError(password)) return res.status(400).json({error:pwError(password)});
  const salt=crypto.randomBytes(16).toString("hex"), pass=await hash(password,salt);
  if(db.users.find(u=>u.email===email)) return res.status(409).json({error:"That email is already registered"});
  const u={ id:uid(), email, salt, pass, role, plan:"free", createdAt:Date.now() };
  db.users.push(u); persist(); logline({ev:"admin-user-create",by:actor.email,email:u.email,role:u.role}); insDirty();
  res.json({ ok:true, user:safeUser(u) }); }));
app.put("/api/admin/users/:uid", wrap(async (req,res)=>{ const actor=can(req,res,"accounts","edit"); if(!actor) return;
  const u=db.users.find(x=>x.id===req.params.uid); if(!u) return res.status(404).json({error:"No such account"});
  const b=req.body||{};
  if(!isAdmin(actor)){
    if(u.role!=="user") return deny(res,"Only an admin can change staff accounts.");
    if(b.perms!==undefined||(b.role!==undefined&&b.role!=="user")) return deny(res,"Only an admin can grant roles or privileges.");
  }
  /* validate everything first, then apply — a rejected request changes nothing */
  const nextEmail=b.email!==undefined?clean.email(b.email):undefined;
  if(b.email!==undefined&&!nextEmail) return res.status(400).json({error:"Invalid email"});
  if(nextEmail&&db.users.find(x=>x.email===nextEmail&&x.id!==u.id)) return res.status(409).json({error:"That email is already registered"});
  if(b.password!==undefined&&b.password!==""&&pwError(b.password)) return res.status(400).json({error:pwError(b.password)});
  if(b.role!==undefined&&u.role==="admin"&&b.role!=="admin"&&db.users.filter(isAdmin).length<=1) return res.status(409).json({error:"This is the only admin account — make someone else admin first."});
  if(b.perms!==undefined){ /* per-user privilege overrides (staff roles only; admin is never restricted) */
    const p={}; let any=false;
    if(b.perms&&typeof b.perms==="object") for(const area in PERM_SHAPE){
      if(b.perms[area]&&typeof b.perms[area]==="object"){ p[area]={};
        for(const k of PERM_SHAPE[area]) if(k in b.perms[area]){ p[area][k]=!!b.perms[area][k]; any=true; } }
    }
    if(any) u.perms=p; else delete u.perms;
  }
  if(b.email!==undefined){
    u.email=nextEmail;
  }
  if(b.role!==undefined){
    const r=(["user","designer","editor","admin"].indexOf(b.role)>=0)?b.role:"user";
    if(r!==u.role&&b.perms===undefined) delete u.perms; // role change resets custom privileges to the new role's defaults
    u.role=r;
  }
  if(b.password!==undefined&&b.password!==""){
    const salt=crypto.randomBytes(16).toString("hex"), pass=await hash(b.password,salt); u.salt=salt; u.pass=pass;
    u.tv=(u.tv||0)+1; // sign out every existing session for this account, everywhere
  }
  persist(); logline({ev:"admin-user-edit",by:actor.email,email:u.email,changed:Object.keys(b).filter(k=>["email","role","perms","password"].includes(k)).join(",")}); insDirty();
  res.json({ ok:true, user:safeUser(u) }); }));
app.delete("/api/admin/users/:uid",(req,res)=>{ const actor=can(req,res,"accounts","delete"); if(!actor) return;
  const i=db.users.findIndex(x=>x.id===req.params.uid); if(i<0) return res.status(404).json({error:"No such account"});
  const u=db.users[i];
  if(u.role!=="user"&&!isAdmin(actor)) return deny(res,"Only an admin can delete staff accounts.");
  if(u.role==="admin"&&db.users.filter(x=>x.role==="admin").length<=1)
    return res.status(409).json({error:"This is the only admin account — it can't be deleted."});
  db.users.splice(i,1);
  db.projects=db.projects.filter(p=>p.ownerId!==u.id);          // their builder projects
  try{ if(fs.existsSync(pFile(u.id))) fs.unlinkSync(pFile(u.id)); }catch(e){}  // their portal DB
  pCache.delete(u.id); clearTimeout(pTimers.get(u.id)); pTimers.delete(u.id); pgMark("portal:"+u.id);
  const subs=pSubs.get(u.id); if(subs){ for(const r of subs){ try{ r.end(); }catch(e){} } pSubs.delete(u.id); }
  persist(); logline({ev:"admin-user-delete",by:actor.email,email:u.email}); insDirty();
  res.json({ ok:true }); });

/* ---------- analytics (privacy-friendly, no PII/cookies) + client log ---------- */
app.post("/api/analytics",(req,res)=>{ const { page, event } = req.body||{};
  if(validStr(page,200)&&validStr(event,60)){ db.analytics.push({ t:Date.now(), page:page.slice(0,200), event:event.slice(0,60) }); if(db.analytics.length>5000) db.analytics.shift(); persist(); insDirty(); }
  res.json({ ok:true }); });
app.get("/api/analytics/summary",(req,res)=>{ const u=authUser(req); if(!u||u.role!=="admin") return res.status(401).json({error:"Unauthorized"});
  const by={}; (db.analytics||[]).forEach(a=>{ const k=a.event+" "+a.page; by[k]=(by[k]||0)+1; }); res.json({ total:(db.analytics||[]).length, by }); });
app.post("/api/log",(req,res)=>{ const m=req.body&&req.body.msg; if(validStr(m,1000)) logline({ev:"clienterror",msg:m.slice(0,1000)}); res.json({ok:true}); });

/* ---------- live presence (anonymous, ephemeral — powers "who's on now") ---------- */
const presence=new Map(); // ephemeral id -> { area, t, path }  (never persisted, no PII)
function sweepPresence(){ const cut=Date.now()-70000; for(const [k,v] of presence) if(v.t<cut) presence.delete(k); }
function liveCounts(){ sweepPresence(); const by={site:0,builder:0,portal:0,cms:0};
  for(const v of presence.values()) if(by[v.area]!=null) by[v.area]++;
  return { site:by.site, builder:by.builder, portal:by.portal, cms:by.cms, total:by.site+by.builder+by.portal+by.cms }; }
app.post("/api/presence",(req,res)=>{ const b=req.body||{};
  const id=validStr(b.id,60)?b.id:null;
  const area=["site","builder","portal","cms"].indexOf(b.area)>=0?b.area:"site";
  if(id && (presence.has(id)||presence.size<3000)){ presence.set(id,{ area, t:Date.now(), path:validStr(b.path,200)?b.path.slice(0,200):"" }); if(presence.size>3000) sweepPresence(); }
  res.json({ ok:true }); });

/* ---------- realtime push for the admin Insights dashboard ----------
   Tiny "something changed" pings (SSE); the admin's browser then refetches the
   cheap aggregate once, debounced. Bursts coalesce so it stays efficient. */
const insSubs=new Set(); let insPingT=null, lastLive="";
function insEmit(){ const p="data:"+JSON.stringify({t:Date.now()})+"\n\n"; for(const r of insSubs){ try{ r.write(p); }catch(e){} } }
function insDirty(){ if(!insSubs.size||insPingT) return; insPingT=setTimeout(()=>{ insPingT=null; insEmit(); }, 400); } // coalesce a burst into one push (~400ms)
setInterval(()=>{ if(!insSubs.size) return; const lc=JSON.stringify(liveCounts()); if(lc!==lastLive){ lastLive=lc; insEmit(); } }, 5000).unref(); // presence join/leave → push within 5s
app.get("/api/admin/insights/events",(req,res)=>{
  const u=streamUser(req), ok=!!u&&u.role==="admin";
  if(!ok){ res.status(403).end(); return; }
  res.writeHead(200,{ "Content-Type":"text/event-stream","Cache-Control":"no-cache, no-transform","Connection":"keep-alive","X-Accel-Buffering":"no" });
  res.write("retry: 3000\n\n"); insSubs.add(res);
  const hb=setInterval(()=>{ try{ res.write(":hb\n\n"); }catch(e){} },25000);
  req.on("close",()=>{ clearInterval(hb); insSubs.delete(res); });
});

/* ---------- ADMIN INSIGHTS (admin only): live, analytics, all activity, totals ---------- */
function tailEvents(n){ try{ const lines=fs.readFileSync(LOG,"utf8").trim().split("\n"); const out=[];
  for(let i=lines.length-1;i>=0&&out.length<n;i--){ try{ out.push(JSON.parse(lines[i])); }catch(e){} } return out; }catch(e){ return []; } }
app.get("/api/admin/insights",(req,res)=>{ const u=authUser(req); if(!u||u.role!=="admin") return res.status(403).json({error:"Admins only"});
  const byRole={admin:0,editor:0,designer:0,user:0};
  db.users.forEach(x=>{ byRole[x.role]=(byRole[x.role]||0)+1; });
  let pendingApprovals=0, openComments=0, portalCount=0, clientMsgs=0; const activity=[];
  db.users.filter(x=>x.role==="user").forEach(x=>{ const d=loadPortal(x.id); if(!d) return; portalCount++;
    pendingApprovals+=(d.approvals||[]).filter(a=>a.status==="pending").length;
    const C=d.comments||{}; for(const k in C) openComments+=(C[k]||[]).length;
    (d.threads||[]).forEach(t=>{ clientMsgs+=t.messages.filter(m=>m.by==="client").length; });
    (d.activity||[]).slice(0,20).forEach(a=>activity.push({ t:a.t, by:a.by, who:a.who, text:a.text, client:x.email }));
  });
  activity.sort((a,b)=>b.t-a.t);
  const A=db.analytics||[], pv={}, ev={}, perDay={}, dayCut=Date.now()-7*86400000;
  A.forEach(a=>{ ev[a.event]=(ev[a.event]||0)+1; if(a.event==="pageview") pv[a.page]=(pv[a.page]||0)+1;
    if(a.t>=dayCut){ const key=new Date(a.t).toISOString().slice(0,10); perDay[key]=(perDay[key]||0)+1; } });
  res.json({
    live: liveCounts(),
    totals: { users:db.users.length, admins:byRole.admin, editors:byRole.editor, designers:byRole.designer, clients:byRole.user,
      staff:byRole.admin+byRole.editor+byRole.designer, builderProjects:(db.projects||[]).length, portals:portalCount,
      subscribers:(db.subscribers||[]).length, messages:(db.messages||[]).length, consults:(db.consults||[]).length,
      pendingApprovals, openComments, clientMsgs },
    analytics: { total:A.length, pageviews:pv, events:ev, perDay },
    activity: activity.slice(0,40),
    events: tailEvents(60),
    enquiries: { messages:(db.messages||[]).slice(0,10), consults:(db.consults||[]).slice(0,10) }
  });
});

/* ---------- static site ---------- */
const REAL_SITE=fs.realpathSync(SITE);
/* Published content reaches the public pages as one small script, so the first paint is already right (the old way
   loaded the page, fetched the content, then reloaded). Photos uploaded in the CMS become real cacheable image URLs. */
let live={ from:null, js:"", media:new Map() };
function liveContent(){
  if(live.from===db.content && live.js) return live;
  const media=new Map(), walk=v=>{
    if(typeof v==="string"){ const m=/^data:image\/(png|jpe?g|webp|gif|avif);base64,(.+)$/.exec(v); if(!m) return v;
      const buf=Buffer.from(m[2],"base64"), name=crypto.createHash("sha256").update(buf).digest("hex").slice(0,24)+"."+m[1]; media.set(name,{ buf, type:"image/"+m[1].replace("jpg","jpeg") }); return "media/"+name; }
    if(Array.isArray(v)) return v.map(walk);
    if(v&&typeof v==="object"){ const o={}; for(const k in v) o[k]=walk(v[k]); return o; }
    return v; };
  const out=clean.content(db.content||{})||{};
  return live={ from:db.content, js:"window.__CMS_LIVE="+JSON.stringify(walk(out)).replace(/</g,"\\u003c").replace(/\u2028|\u2029/g,"")+";", media };
}
app.get("/content.js",(req,res)=>{ res.setHeader("Cache-Control","no-cache"); res.type("application/javascript").send(liveContent().js); });
app.get("/media/:name",(req,res,next)=>{ const m=liveContent().media.get(req.params.name); if(!m) return next(); res.setHeader("Cache-Control","public, max-age=31536000, immutable"); res.type(m.type).send(m.buf); });
app.get("/robots.txt",(req,res)=> res.type("text/plain").send("User-agent: *\nAllow: /\nDisallow: /cms.html\nDisallow: /admin.html\nDisallow: /portal.html\nDisallow: /api/\n"+(SITE_URL?"Sitemap: "+SITE_URL+"/sitemap.xml\n":"")));
app.get("/sitemap.xml",(req,res)=>{ const base=SITE_URL||(req.protocol+"://"+String(req.headers.host||"localhost").replace(/[^A-Za-z0-9.:\-[\]]/g,""));
  res.type("application/xml").send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+
    ["","gallery.html","materials.html","builder.html","pricing.html","book.html","privacy.html","terms.html","accessibility.html"].map(p=>"  <url><loc>"+base+"/"+p+"</loc></url>").join("\n")+"\n</urlset>\n"); });
app.use((req,res,next)=>{
  if(req.path.startsWith("/api/")) return res.status(404).json({error:"Not found"});
  if(req.method!=="GET"&&req.method!=="HEAD") return res.status(405).json({error:"Method not allowed"});
  let rel; try{ rel=decodeURIComponent(req.path).replace(/^\/+/,""); }catch(e){ return next(); }
  if(rel==="") rel="index.html";
  if(!/\.[A-Za-z0-9]+$/.test(rel)) rel+=".html";                       // /gallery works as well as /gallery.html
  if(!sec.isPublic(rel)) return next();                                // everything not on the allow-list is a plain 404
  const file=path.join(REAL_SITE,rel);
  let real; try{ real=fs.realpathSync(file); }catch(e){ return next(); }
  if(!real.startsWith(REAL_SITE+path.sep)) return next();              // no escaping through .. or symlinks
  if(/\.html$/i.test(rel)){ sec.pageCsp(req,res,real); res.setHeader("Cache-Control","no-cache"); }
  else if(/\.(js|css)$/i.test(rel) && !rel.startsWith("vendor/")) res.setHeader("Cache-Control","no-cache"); // revalidated by ETag, so a deploy is visible at once
  else res.setHeader("Cache-Control","public, max-age=2592000");
  res.sendFile(real,{ dotfiles:"deny", cacheControl:false },err=>{ if(err&&!res.headersSent) next(); });
});
app.use((req,res)=>{ res.status(404); const f=path.join(REAL_SITE,"404.html");
  if(req.accepts("html")&&fs.existsSync(f)){ sec.pageCsp(req,res,f); return res.sendFile(f); } res.json({error:"Not found"}); });
/* errors: a short JSON answer for the visitor, the detail only in the server console */
app.use((err,req,res,next)=>{ if(res.headersSent) return next(err);
  const status=err.status>=400&&err.status<500?err.status:500; if(status===500) console.error(req.method,req.path,err);
  res.status(status).json({ error: status===413?"That's too large to send.":status===400?"That request couldn't be read.":status===500?"Something went wrong on our side.":err.message }); });

app.ready = pgInit();          // resolves immediately when DATABASE_URL is not set
app.ready.catch(()=>{});       // avoid unhandled-rejection kill when used as a module; main mode handles it below
if (require.main === module) {
  app.ready.then(()=>{
  backup(); setInterval(backup, 1000*60*60*6);
  ["SIGTERM","SIGINT"].forEach(sig=>process.on(sig, ()=>{  // flush pending writes on shutdown (deploys, spin-down)
    try{ clearTimeout(saveT); writeDbNow(); if(pgPool) pgDirty.add("db");
      for(const [k,t] of pTimers){ clearTimeout(t); const doc=pCache.get(k); if(doc) savePortal(k,doc,true); } }catch(e){}
    Promise.resolve(pgFlush()).catch(()=>{}).then(()=>process.exit(0));
  }));
  const srv=app.listen(PORT, ()=>{
    console.log("Elevé server \u2192 http://localhost:"+PORT);
    console.log("Admin password: "+(process.env.ADMIN_PASSWORD?"(env)":"eleve-admin (local default \u2014 set ADMIN_PASSWORD)"));
    console.log("Persistence: "+(PG_URL?"Postgres (DATABASE_URL)":"local JSON file (dev)"));
    console.log("Billing: "+(STRIPE_KEY?"Stripe key present":"not configured (set STRIPE_SECRET)"));
  });
  srv.headersTimeout=15000; srv.requestTimeout=120000; srv.keepAliveTimeout=65000; // slow-client protection
  }).catch(e=>{ console.error("FATAL: could not reach Postgres (DATABASE_URL): "+e.message); process.exit(1); });
}
module.exports = app;
