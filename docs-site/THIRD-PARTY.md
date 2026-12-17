# Third-party software in the documentation site

The documentation site is built with the tools below. They are **development tools only**: Cairn has no runtime dependencies, users never install them, and the hub only serves the static files in `dist/`. Versions are pinned in `package.json` and locked in `package-lock.json` (383 packages including transitive ones, checked 2026-12-08).

## Code that ends up in `dist/` (served to the browser)

| Package | Version | Licence | What is shipped |
|---|---|---|---|
| `@astrojs/starlight` | 0.43.2 | MIT | Page scripts (theme, sidebar, table of contents, search dialog, tabs) and styles |
| `astro` | 7.4.14 | MIT | Small client runtime helpers bundled with the page scripts |
| `@pagefind/default-ui`, `pagefind` | 1.6.0 | MIT | Search UI (bundled as `ui-core`), `pagefind.js`, its worker, WebAssembly and the search index |
| `astro-expressive-code`, `@expressive-code/*` | 0.44.4 | MIT | Code block styles and the copy button script |
| `shiki` themes `night-owl`, `github-light` | 4.6.1 | MIT | Syntax colours, inlined as CSS values |
| `beautiful-mermaid` | 1.1.3 | MIT | Diagram SVG rendered at build time (markup only, no script) |
| Geologica, IBM Plex Mono (fonts) | same files as `hub/ui/fonts/` | SIL OFL 1.1 | The hub's two typefaces as `.woff2`; licences in `dist/licenses/` |

## Build-time only (never shipped)

All other packages run only during `npm run docs:build`. Most are MIT, ISC, BSD or Apache-2.0. Notable others:

| Package | Licence | Role |
|---|---|---|
| `elkjs` | EPL-2.0 | Graph layout used by beautiful-mermaid while rendering diagrams |
| `sharp`, `@img/sharp-*` (libvips) | Apache-2.0, LGPL-3.0-or-later | Image optimisation of the hub screenshots |
| `lightningcss` | MPL-2.0 | CSS minification |

Recheck after a version bump:

```powershell
node -e "const l=require('./docs-site/package-lock.json').packages;const t={};for(const [k,v] of Object.entries(l)){if(k)t[v.license||'?']=(t[v.license||'?']||0)+1}console.log(t)"
```
