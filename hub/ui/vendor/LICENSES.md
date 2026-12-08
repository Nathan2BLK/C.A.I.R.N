# Vendored third-party code

| File | Package | Version | Licence | Source |
|---|---|---|---|---|
| `preact-htm.mjs` | `htm` (file `preact/standalone.module.js`), which bundles Preact and its hooks | htm 3.1.1; bundled Preact 10.x (htm's `preact` dependency range is `^10.2.0`; the exact build version is not recorded in the file) | htm: Apache-2.0. Preact: MIT | `npm pack htm` (2026-12-08), file copied unchanged |

SHA-256 of `preact-htm.mjs`: `72284E8E9079C87817145DF1110F74E8A2AA040B2FC384922E18DFCB46FC1FD7`.

Exports used: `html`, `render`, `h`, `Component`, `createContext`, `useState`, `useReducer`, `useEffect`, `useLayoutEffect`, `useRef`, `useImperativeHandle`, `useMemo`, `useCallback`, `useContext`, `useDebugValue`, `useErrorBoundary`.

> [!note]
> The hub brief expected an MIT file. `htm` itself is **Apache-2.0** (Preact inside it is MIT). Apache-2.0 allows redistribution in a proprietary product if the licence text and any NOTICE are kept. `htm` 3.1.1 ships no NOTICE file. Keep this file and add the full Apache-2.0 and MIT texts to the release bundle before shipping outside the pilot.

To update: `npm pack htm`, extract, copy `package/preact/standalone.module.js` to `hub/ui/vendor/preact-htm.mjs`, then update the version, hash and date above.
