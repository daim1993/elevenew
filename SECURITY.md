# Security model

Everything below is enforced by `server/server.js`, `server/security.js` and `server/sanitize.js`, and covered by `server/test/security.test.js`.

## What the public can download
An **allow-list** (`security.js`): root-level pages, scripts, styles and sounds, plus `assets/`, `cover/` and `vendor/`. Everything else is a 404: the `server/` folder, databases, portals, backups, logs, `.git`, and these docs. New files are private until they match.

> **Before v3 the whole project folder was public**, including `server/db.json` (emails and password hashes), `server/events.log` and `.git`. If an earlier version was ever online, see "If an older version was deployed" below.

## Accounts and sessions
- Accounts are created by the studio. The one exception is the first admin on an empty server; in production that also needs the master password (`setupKey`).
- Passwords: 10+ characters, salted and scrypt-hashed, compared in constant time. Unknown emails take as long as known ones.
- Tokens are HMAC-signed. Changing a password, deleting an account or changing `ADMIN_PASSWORD` ends the sessions concerned at once. Master-password sessions last 12 hours, account sessions 30 days.
- Live updates use a separate one-minute, stream-only ticket, so a session token never appears in a URL.
- Only an admin can create, change or delete staff accounts or grant privileges, whatever other switches a staff member has.

## Attack mitigations
- **XSS:** a hash-based Content-Security-Policy with no `unsafe-inline` for scripts; injected scripts and `onclick=` attributes do not run. All stored text is escaped on output, and content, portal sections and builder plans are rebuilt field by field on input. SVG uploads are refused.
- **No third-party requests:** fonts, three.js, cannon-es and jsPDF are served from `vendor/`.
- **Brute force:** 12 tries per IP and account, then a growing cool-off. API, form and beacon rate limits per IP. Forms carry a hidden honeypot field.
- **Clickjacking and sniffing:** `frame-ancestors 'none'`, `nosniff`, HSTS, COOP, a closed `Permissions-Policy`.
- **CORS:** same-origin only in production. `ORIGINS` adds exact extra sites.
- **Payloads:** 64 KB for visitors; large bodies only for a signed-in session, checked before parsing.
- **Lost updates:** a studio save can never erase client messages, decisions or render approvals made in the meantime.

## Production guard
The server refuses to start in production with default or short secrets (`SECRET` 24+ characters, `ADMIN_PASSWORD` 12+). Behind a proxy set `TRUST_PROXY=1` (automatic on Render) so limits apply to each visitor rather than to the proxy. The Postgres certificate is verified.

## If an older version was deployed
1. Deploy this version.
2. Change `SECRET` and `ADMIN_PASSWORD` in the host's environment settings. Everybody is signed out.
3. Set a new password for every account in CMS → Accounts, and tell clients to change it anywhere they reused it.
4. Treat names, emails and messages stored on that server as possibly seen by others. If clients are in the EU or UK, check whether you have to notify them.

## Known limits
- Styles still allow `unsafe-inline` (the pages use style attributes).
- Session tokens live in `localStorage`; the CSP is what protects them.
- No email verification, self-service password reset or two-factor sign-in yet, and no external penetration test.

Report issues to creative@sentientbyelysian.com.
