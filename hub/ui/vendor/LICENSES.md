# Vendored third-party code

| File | Package | Version | Licence | Source |
|---|---|---|---|---|
| `preact-htm.mjs` | `htm` (file `preact/standalone.module.js`), which bundles Preact and its hooks | htm 3.1.1; bundled Preact 10.x (htm's `preact` dependency range is `^10.2.0`; the exact build version is not recorded in the file) | htm: Apache-2.0. Preact: MIT | `npm pack htm` (2026-12-08), file copied unchanged |

SHA-256 of `preact-htm.mjs`: `72284E8E9079C87817145DF1110F74E8A2AA040B2FC384922E18DFCB46FC1FD7`.

Exports used: `html`, `render`, `h`, `Component`, `createContext`, `useState`, `useReducer`, `useEffect`, `useLayoutEffect`, `useRef`, `useImperativeHandle`, `useMemo`, `useCallback`, `useContext`, `useDebugValue`, `useErrorBoundary`.

> [!note]
> The hub brief expected an MIT file. `htm` itself is **Apache-2.0** (Preact inside it is MIT). Apache-2.0 allows redistribution in a proprietary product if the licence text and any NOTICE are kept. `htm` 3.1.1 ships no NOTICE file. Keep this file and add the full Apache-2.0 and MIT texts to the release bundle before shipping outside the pilot.

To update: `npm pack htm`, extract, copy `package/preact/standalone.module.js` to `hub/ui/vendor/preact-htm.mjs`, then update the version, hash and date above.

# Self-hosted fonts (`hub/ui/fonts/`)

The hub ships two font families as `.woff2` files served by the hub itself (no CDN, no network). Both are under the **SIL Open Font License 1.1**; the full licence texts sit next to the files (`fonts/OFL-Geologica.txt`, `fonts/OFL-IBM-Plex-Mono.txt`) and must ship with them. The OFL allows bundling and redistribution with software; the fonts may not be sold on their own. The outlined `cairn` wordmark (`components/icons.mjs`, `Wordmark`) is artwork drawn from Geologica, not a font file.

| File | Family | Package | Version | Licence | Use |
|---|---|---|---|---|---|
| `fonts/geologica-latin-full-normal.woff2` | Geologica (variable: wght 100–900, SHRP, CRSV, slnt), Latin | `@fontsource-variable/geologica` | 5.3.1 | OFL-1.1 | all text and numbers |
| `fonts/geologica-latin-ext-full-normal.woff2` | Geologica, Latin Extended | `@fontsource-variable/geologica` | 5.3.1 | OFL-1.1 | accented names |
| `fonts/ibm-plex-mono-latin-400-normal.woff2` | IBM Plex Mono 400, Latin | `@fontsource/ibm-plex-mono` | 5.3.2 | OFL-1.1 | code, paths, commands, ids |
| `fonts/ibm-plex-mono-latin-500-normal.woff2` | IBM Plex Mono 500, Latin | `@fontsource/ibm-plex-mono` | 5.3.2 | OFL-1.1 | code, emphasis |

SHA-256:

```
94045871535a36295865420e2e8f23b11cbd11460fb817246ea58a0a7eff3a0e  geologica-latin-full-normal.woff2
8f52d1b0f52ceb3e8a4fe4934211dd857e7d4013e7343fd354208c32aa2de1de  geologica-latin-ext-full-normal.woff2
7ced53420784c93cecccb7c27237594f0e41e5a7990581565f0aef8eda9e9d2f  ibm-plex-mono-latin-400-normal.woff2
6e618344335cc436ffd25deba4f4cb5a60ca6c3a4832e67f236ca43922f74eea  ibm-plex-mono-latin-500-normal.woff2
```

To update: `npm pack @fontsource-variable/geologica` and `npm pack @fontsource/ibm-plex-mono`, copy the `files/*-normal.woff2` listed above and the package `LICENSE` (as `OFL-*.txt`), then update the versions and hashes here.
