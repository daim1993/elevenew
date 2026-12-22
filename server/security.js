/* Elevé — HTTP hardening: headers, a hash-based Content-Security-Policy,
   the static-file allow-list and rate limits. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const helmet = require("helmet");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");

/* ---------- what the public may download ----------
   An allow-list, not a block-list: a new file is private until it matches. The server
   folder, the databases, backups, logs, .git and the project docs never match. */
const PUBLIC_DIRS = new Set(["assets", "cover", "vendor"]);
const ROOT_EXT = /\.(html|js|css|svg|mp3|wav|glb|webmanifest)$/i;
const DIR_EXT = /\.(js|css|svg|png|jpe?g|webp|avif|woff2|mp3|wav|glb|txt)$/i;
const PRIVATE_ROOT = /^(next|tailwind|postcss|jsconfig)[.\w-]*\.js(on)?$/i;
function isPublic(rel) {
  const parts = rel.split("/").filter(Boolean);
  if (!parts.length || parts.some(p => p.startsWith(".") || p.includes("\\") || p.includes("\u0000"))) return false;
  if (parts.length === 1) return ROOT_EXT.test(parts[0]) && !PRIVATE_ROOT.test(parts[0]);
  return PUBLIC_DIRS.has(parts[0]) && DIR_EXT.test(parts[parts.length - 1]);
}

/* ---------- Content-Security-Policy ----------
   Scripts are allowed only from this origin, plus the exact inline blocks shipped in our
   own pages (matched by SHA-256). An injected <script> or onclick= simply does not run. */
const cache = new Map();
function inlineHashes(file) {
  let mtime; try { mtime = fs.statSync(file).mtimeMs; } catch (e) { return []; }
  const hit = cache.get(file); if (hit && hit.mtime === mtime) return hit.hashes;
  const html = fs.readFileSync(file, "utf8").replace(/\r\n?/g, "\n"), hashes = []; // browsers hash the text after newline normalisation
  for (const m of html.matchAll(/<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/type="application\/ld\+json"/.test(m[1])) continue;
    hashes.push("'sha256-" + crypto.createHash("sha256").update(m[2]).digest("base64") + "'");
  }
  cache.set(file, { mtime, hashes }); return hashes;
}
function csp(hashes, https) {
  return ["default-src 'none'", "script-src 'self' " + hashes.join(" "), "script-src-attr 'none'", "style-src 'self' 'unsafe-inline'",
    "font-src 'self'", "img-src 'self' data: blob: https:", "media-src 'self' data: blob:", "connect-src 'self' data: blob:", "worker-src 'self' blob:",
    "manifest-src 'self'", "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"]
    .concat(https ? ["upgrade-insecure-requests"] : []).join("; ");
}

function headers() {
  const h = helmet({
    contentSecurityPolicy: false,                                  // set per page below, with that page's hashes
    crossOriginEmbedderPolicy: false,
    frameguard: { action: "deny" },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    hsts: { maxAge: 63072000, includeSubDomains: true },           // helmet sends it; browsers ignore it over plain http
  });
  return (req, res, next) => h(req, res, () => {
    res.setHeader("Permissions-Policy", "accelerometer=(), camera=(), geolocation=(), gyroscope=(), microphone=(), payment=(), usb=(), browsing-topics=()");
    res.setHeader("Content-Security-Policy", csp([], req.secure));
    next();
  });
}
const pageCsp = (req, res, file) => res.setHeader("Content-Security-Policy", csp(inlineHashes(file), req.secure));

/* ---------- rate limits (per IP) ---------- */
const make = (windowMs, limit, error) => rateLimit({ windowMs, limit, standardHeaders: "draft-7", legacyHeaders: false,
  keyGenerator: req => ipKeyGenerator(req.ip || "local"), message: { error: error || "Too many requests — please slow down." } });
const limits = {
  api: () => make(60_000, 300),
  forms: () => make(10 * 60_000, Number(process.env.FORM_LIMIT) || 12, "That's a lot of messages — please wait a few minutes, or email us."),
  beacons: () => make(60_000, 60),
};

module.exports = { isPublic, headers, pageCsp, limits };
