# Elevé — design studio site + room builder

A single, self-contained web project for a high-end interior/architecture/exterior studio, plus two products:

- **Marketing site** — `index.html` (home), `gallery.html` (project viewer), `materials.html` (interactive materials book).
- **Room Builder** — `builder.html`, a browser CAD tool: draw plans, furnish rooms (real mm blocks, CAD layers), 3D wall view, cost estimate, and export **DXF / OBJ / PDF** (with DXF import round-trip); furniture appears in 3D at true size.
- **CMS** — `cms.html`, edits all marketing content (text, photos, projects, materials) with a left-side navigator.
- **Backend** — `server/`, a Node/Express API: accounts, content publishing, per-user builder projects with version history + share links, privacy-first analytics, rate limiting, security headers.

## Run (recommended — enables backend + persistence)

```bash
cd server
npm install
npm start            # → http://localhost:4000
```
Open **http://localhost:4000**. The server hosts the whole site and the API.

Use the server rather than opening the files directly: browsers block 3D modules on `file://`, and accounts, forms, publishing and the security headers all come from the server.

## Structure

```
index.html gallery.html materials.html builder.html book.html pricing.html   # public pages
portal.html cms.html admin.html                                              # client portal, studio CMS, inbox
projects-data.js     # the built-in projects: one list for home, gallery and CMS
materials-data.js    # the materials catalogue
elevate.css          # shared design system: type, header, menu, buttons, footer
chrome.js ambient.js motion.js sfx.js dialog.js stream.js site.js cms.js     # shared behaviour
assets/              # page styles and scripts, project renders, 3D models
cover/               # gallery opening sequence
vendor/              # self-hosted fonts, three.js, cannon-es, jsPDF
server/              # Express API, security, sanitising, tests
docs: SECURITY.md DEPLOY.md BRAND.md CONTENT.md ROADMAP.md PITCH.md
```

A new top-level page or script is public automatically. Anything in a new folder is private until the folder is added to `PUBLIC_DIRS` in `server/security.js`.

## Test

```bash
cd server
npm test             # API, security and regression tests
npm run audit        # known vulnerabilities in dependencies
```

## Honest status

This is a polished product **foundation**, not a finished business. See `ROADMAP.md` for what's real vs. still required (real payments with Stripe keys, professional photography & copy, a full accessibility audit, native DWG/IFC, and — the part code can't fake — users, traffic and revenue).
