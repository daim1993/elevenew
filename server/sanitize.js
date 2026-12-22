/* Elevé — input sanitisation.
   Everything a browser sends that is later stored (site content, portal sections,
   builder projects) is rebuilt field by field here, so unknown keys, wrong types,
   oversized strings and prototype-polluting keys never reach the database. */
const BAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ID = /^[A-Za-z0-9_:.-]{1,80}$/;

const str = (v, max = 300) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "").replace(/\u0000/g, "").slice(0, max);
const num = (v, min = -1e12, max = 1e12) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0; };
const time = v => { const n = Number(v); return Number.isFinite(n) && Math.abs(n) < 8.64e15 ? n : Date.now(); };
const list = (v, max = 500) => (Array.isArray(v) ? v.slice(0, max) : []);
const oneOf = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const validId = v => typeof v === "string" && ID.test(v) && !BAD_KEYS.has(v);
const id = v => (validId(v) ? v : "x" + Math.random().toString(36).slice(2, 11));

/* images: raster data URLs, or a same-site / https path. No SVG data URLs, no quotes or brackets. */
const MAX_IMG = 6_000_000;
function image(v) {
  if (typeof v !== "string" || !v || v.length > MAX_IMG) return "";
  if (/^data:image\/(png|jpe?g|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(v)) return v;
  if (v.length <= 600 && /^(https:\/\/|\.{0,2}\/|[A-Za-z0-9_-]+\/)[^\s"'()<>\\;]+$/.test(v)) return v;
  return "";
}
/* swatches: an image, or a plain colour / gradient expression */
function swatch(v) {
  const img = image(v); if (img) return img;
  return typeof v === "string" && v.length <= 400 && /^(linear-gradient|radial-gradient|rgba?|hsla?|#)[A-Za-z0-9#(),.%\s-]*$/.test(v) ? v : "linear-gradient(135deg,#d9dce1,#b9bec6)";
}
/* generic JSON copy: drops polluting keys, caps depth and node count (used for builder plans) */
function plain(value, limits = { nodes: 60000, depth: 12, str: 2000 }) {
  let nodes = 0;
  const walk = (v, depth) => {
    if (++nodes > limits.nodes) throw Object.assign(new Error("Too much data"), { status: 413 });
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "number") return Number.isFinite(v) ? v : 0;
    if (typeof v === "string") return v.slice(0, limits.str);
    if (depth >= limits.depth) return null;
    if (Array.isArray(v)) return v.map(x => walk(x, depth + 1));
    if (typeof v === "object") { const o = {}; for (const k of Object.keys(v)) if (!BAD_KEYS.has(k)) o[k] = walk(v[k], depth + 1); return o; }
    return null;
  };
  return walk(value, 0);
}

/* ---------- marketing content published from the CMS ---------- */
function content(c) {
  if (!isObj(c)) return null;
  const map = (o, max, fn) => { const out = {}; if (isObj(o)) for (const k of Object.keys(o).slice(0, max)) if (validId(k)) { const v = fn(o[k]); if (v !== undefined) out[k] = v; } return out; };
  const project = p => { if (!isObj(p)) return undefined; const o = {};
    if (p.name) o.name = str(p.name, 160); if (p.loc) o.loc = str(p.loc, 160); if (p.desc) o.desc = str(p.desc, 3000);
    const imgs = list(p.imgs, 30).map(image).filter(Boolean); if (imgs.length) o.imgs = imgs; else if (image(p.img)) o.img = image(p.img);
    return o; };
  const material = m => { if (!isObj(m)) return undefined; const o = {};
    if (m.name) o.name = str(m.name, 160); if (m.desc) o.desc = str(m.desc, 3000); if (image(m.img)) o.img = image(m.img); return o; };
  return {
    __ts: num(c.__ts, 0, 8.64e15),
    text: map(c.text, 200, v => str(v, 5000)),
    img: map(c.img, 60, v => image(v) || undefined),
    gallery: map(c.gallery, 60, project),
    galleryAdd: list(c.galleryAdd, 100).map(project).filter(Boolean),
    galleryDel: list(c.galleryDel, 100).map(v => num(v, 0, 1000)),
    materials: map(c.materials, 2000, material),
    materialsCat: map(c.materialsCat, 60, v => (isObj(v) ? Object.assign({}, v.name && { name: str(v.name, 160) }, v.sub && { sub: str(v.sub, 300) }) : undefined)),
    materialsDel: map(c.materialsDel, 2000, v => !!v),
    materialsCatDel: map(c.materialsCatDel, 60, v => !!v),
    materialsAdd: map(c.materialsAdd, 60, v => list(v, 300).map(material).filter(Boolean)),
    materialsBooks: list(c.materialsBooks, 40).filter(isObj).map(b => ({ name: str(b.name, 160), sub: str(b.sub, 300), items: list(b.items, 300).map(material).filter(Boolean) })),
  };
}

/* ---------- client-portal sections saved by the studio ----------
   `prev` is what is stored now. Anything the CLIENT owns (their messages, their
   decisions, their render sign-offs) is kept from `prev`, so a studio tab that has
   been open for an hour can never silently erase what the client did meanwhile. */
const TABS = { moodboards: "mood", renders: "rend", approvals: "appr", materials: "mat", budget: "budg", threads: "msg", messages: "msg", schedule: "sched", dashboard: "dash" };
const TAB_IDS = ["dash", "mood", "rend", "appr", "mat", "budg", "msg", "sched"];
const tab = v => oneOf(TABS[v] || v, TAB_IDS, "dash");
const byId = a => new Map(list(a, 5000).filter(isObj).map(x => [x.id, x]));
const section = {
  project(d) {
    if (!isObj(d)) return null;
    const phases = list(d.phases, 12).map(p => str(p, 60).trim()).filter(Boolean); if (!phases.length) phases.push("Concept");
    return { name: str(d.name, 160) || "Untitled", code: str(d.code, 40), location: str(d.location, 160), phases, phase: Math.round(num(d.phase, 0, phases.length - 1)), startedAt: time(d.startedAt), targetAt: time(d.targetAt) };
  },
  actions: d => list(d).filter(isObj).map(a => ({ id: id(a.id), label: str(a.label, 240), tab: tab(a.tab), done: !!a.done })),
  moodboards: d => ({ rooms: list(d && d.rooms, 60).filter(isObj).map(r => ({ id: id(r.id), name: str(r.name, 120), items: list(r.items, 200).filter(isObj).map(i => Object.assign({ id: id(i.id), name: str(i.name, 160), cat: str(i.cat, 80), sw: swatch(i.sw) }, i.ai && { ai: str(i.ai, 240) })) })) }),
  renders(d, prev) {
    const old = byId(prev && prev.rooms);
    return { rooms: list(d && d.rooms, 60).filter(isObj).map(r => { const rid = id(r.id), was = old.get(rid);
      const versions = list(r.versions, 40).filter(isObj).map((v, i) => ({ v: validId(v.v) ? v.v : "v" + (i + 1), label: str(v.label, 120), note: str(v.note, 400), before: swatch(v.before), after: swatch(v.after) }));
      const ok = was && was.approved; return { id: rid, name: str(r.name, 120), approved: ok && versions.some(v => v.v === ok) ? ok : null, versions }; }) };
  },
  approvals(d, prev) {
    const old = byId(prev);
    return list(d).filter(isObj).map(a => { const aid = id(a.id), was = old.get(aid);
      const o = { id: aid, title: str(a.title, 240), room: str(a.room, 120), due: time(a.due), status: oneOf(a.status, ["pending", "approved", "changes"], "pending") };
      if (a.decidedAt) o.decidedAt = time(a.decidedAt); if (a.note) o.note = str(a.note, 2000);
      if (was && was.decidedAt && was.decidedAt !== a.decidedAt) { o.status = was.status; o.decidedAt = was.decidedAt; if (was.note) o.note = was.note; else delete o.note; } // the client decided after this tab loaded
      if (o.status === "pending") { delete o.decidedAt; delete o.note; } else if (!o.decidedAt) o.decidedAt = Date.now();
      return o; });
  },
  materials: d => list(d, 1000).filter(isObj).map(m => Object.assign({ id: id(m.id), name: str(m.name, 160), cat: str(m.cat, 80), finish: str(m.finish, 80), sku: str(m.sku, 80), supplier: str(m.supplier, 120), room: str(m.room, 120), status: oneOf(m.status, ["stock", "lead", "back"], "stock") }, m.lead && { lead: str(m.lead, 40) })),
  budget: d => ({ currency: str(d && d.currency, 4).trim() || "€",
    categories: list(d && d.categories, 200).filter(isObj).map(c => ({ id: id(c.id), name: str(c.name, 160), est: num(c.est, 0), actual: num(c.actual, 0) })),
    milestones: list(d && d.milestones, 200).filter(isObj).map(m => ({ id: id(m.id), label: str(m.label, 240), amount: num(m.amount, 0), due: time(m.due), status: oneOf(m.status, ["paid", "due", "upcoming"], "upcoming") })) }),
  threads(d, prev) { // the studio edits titles and adds / removes threads here; messages only ever arrive through the message endpoints
    const old = byId(prev);
    const out = list(d, 100).filter(isObj).map(t => { const tid = id(t.id), was = old.get(tid); return { id: tid, title: str(t.title, 120) || "Thread", messages: was ? was.messages : [] }; });
    return out.length ? out : list(prev, 100);
  },
  schedule: d => list(d).filter(isObj).map(s => ({ id: id(s.id), date: time(s.date), title: str(s.title, 240), kind: oneOf(s.kind, ["phase", "site", "delivery", "install"], "phase"), status: oneOf(s.status, ["done", "next", "planned"], "planned") })),
};

const EMAIL = /^[^\s@<>"'(),;:\\]{1,64}@[^\s@<>"'(),;:\\]{1,190}\.[^\s@<>"'(),;:\\.]{2,24}$/;
const email = v => { const s = typeof v === "string" ? v.trim().toLowerCase() : ""; return EMAIL.test(s) ? s : null; };
/* one-line fields: no control characters, so nothing can forge log lines or mail headers */
const line = (v, max) => str(v, max * 2).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);

module.exports = { content, section, plain, validId, email, line, str };
