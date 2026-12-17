# Accessibility

Cairn should be usable by everyone who works with AI coding tools, whatever their way of using a computer. This page says what Cairn commits to, where it runs, what is known not to work yet and how to report a barrier.

## Commitment

The Cairn app and hub aim for [WCAG 2.2](https://www.w3.org/TR/WCAG22/) level AA. The rules below are part of the design system ([DESIGN.md](DESIGN.md), [hub UI guide](hub/ui/CONTRIBUTING-UI.md)) and every change to a screen is expected to keep them:

- **Contrast**: text and status colours pass AA on every surface of the dark and the light theme (body text at least 4.5:1, graphics at least 3:1).
- **Never colour alone**: a status is always a word and a shape as well as a colour. Charts carry a title and a description, bars print their values as text, and tables are real tables.
- **Keyboard**: every screen can be used without a mouse. There is a skip link, a visible focus ring, a command palette (`Ctrl K`), a shortcuts sheet (`?`) and `g` + key navigation; focus moves to the page when you navigate, and dialogs are native dialogs that keep focus and close with `Esc`. Single-key shortcuts are ignored while you type.
- **Structure**: landmarks (navigation, header, main), one main heading per screen and labelled sections.
- **Motion**: `prefers-reduced-motion` removes the arrival animation and every transition.
- **Zoom**: text can be resized to 200 % at 1280 px wide without losing content; the layout steps down to one column.

The command line prints plain text, has a `--json` output on most commands, and never needs a pointer.

## Supported environments

- **Desktop app**: Windows 10 and 11 (x64). The screens are web pages shown in the system WebView2, so they follow the Windows settings for text size, contrast themes and reduced motion that WebView2 passes on.
- **Hub in a browser** (macOS and Linux, or `cairn hub --browser` on Windows): a current browser. Chromium-based browsers are the ones checked; Firefox and Safari are expected to work but are checked less.
- **Command line**: any terminal with Node 22 or later, on Windows, Linux and macOS.
- **Documentation**: the site inside the app and the Markdown files in this repository.

## Known limitations

This is an honest list, not a compliance certificate. Cairn has had no external accessibility audit.

- **Screen readers are not tested systematically.** The screens use semantic HTML, labels and live regions, but they have not been checked release by release with NVDA, Narrator, JAWS, VoiceOver or Orca. Expect rough edges, and please report them.
- **No automated accessibility test in CI yet.** Contrast, keyboard use and reduced motion are checked by review against the design rules, not by a tool on every pull request.
- **The brain Map** (an early feature) is a drawn graph. Notes stay reachable through search and the brain's lists, but the picture itself has no full text equivalent.
- **Live session traces in the Workspace** update often; announcements for assistive technology may be too many or too few.
- **Windows contrast themes** (forced colours) are only partly covered: some screens adapt, others have not been checked.
- **The Windows installer** uses the standard NSIS screens; Cairn does not control their accessibility.
- **English only**: the interface and the documentation are not translated.
- The AI tools Cairn installs into (Claude Code, GitHub Copilot, VS Code, Kiro) have their own accessibility, which Cairn cannot change.

## Report a barrier

If something stops you or slows you down, that is a bug. [Open an accessibility issue](https://github.com/Nathan2BLK/C.A.I.R.N/issues/new?template=accessibility.yml) and say what you were trying to do, the screen or command, your assistive technology and settings, and the Cairn version (`cairn --version`). Issues with the `accessibility` label are sorted with bugs, and a barrier that blocks a main task (install, setup, reading the brain, starting a session) is fixed before new features.

If you prefer not to write in public, use the repository's private report form (the **Security** tab, **Report a vulnerability**) and start the title with "Accessibility".

## For contributors

A pull request that changes a screen is checked in both themes, with the keyboard only and with reduced motion (see the [hub UI guide](hub/ui/CONTRIBUTING-UI.md)). New colours go through the design tokens so the contrast rules keep holding, and a new chart or status needs its text equivalent.
