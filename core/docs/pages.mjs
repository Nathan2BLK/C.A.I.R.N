// Repository Markdown published as pages of the documentation site (scripts/gen-docs.mjs) and served by the
// hub at /docs (core/hub/docs.mjs). Slugs are the page paths under /docs/. Shipped with Cairn so the hub can
// turn a link to `docs/X.md` (in CHANGELOG.md, for example) into a link to the local page.

export const PAGES = [
  { src: 'docs/GETTING-STARTED.md', slug: 'reference/getting-started' },
  { src: 'docs/USER-GUIDE.md', slug: 'reference/user-guide' },
  { src: 'docs/OBSIDIAN.md', slug: 'reference/obsidian' },
  { src: 'docs/ARCHITECTURE.md', slug: 'reference/architecture' },
  { src: 'docs/TROUBLESHOOTING.md', slug: 'reference/troubleshooting' },
  { src: 'docs/PROVIDER-NOTES.md', slug: 'reference/provider-notes' },
  { src: 'docs/KIRO-CHECKLIST.md', slug: 'reference/kiro-checklist' },
  { src: 'docs/DEFINITION-LINT.md', slug: 'reference/definition-lint' },
  { src: 'docs/SPEC.md', slug: 'reference/extension-spec' },
  { src: 'docs/STABILITY.md', slug: 'reference/stability' },
  { src: 'docs/CHECKS.md', slug: 'reference/checks' },
  { src: 'docs/REPLAY.md', slug: 'reference/replay' },
  { src: 'docs/EVAL.md', slug: 'reference/retrieval-eval' },
  { src: 'docs/BENCHMARK.md', slug: 'reference/brain-benchmark' },
  { src: 'docs/PERFORMANCE.md', slug: 'reference/hub-performance' },
  { src: 'docs/AUDIT.md', slug: 'reference/audit' },
  { src: 'docs/GUARANTEES.md', slug: 'reference/guarantees' },
  { src: 'docs/THREAT-MODEL.md', slug: 'reference/threat-model' },
  { src: 'docs/SECURITY-STANDARDS.md', slug: 'reference/security-standards' },
  { src: 'docs/security/AUDIT-2026-12.md', slug: 'reference/security-audit-2026-12' },
  { src: 'docs/PACK-CAIRN-DECK.md', slug: 'reference/pack-cairn-deck' },
  { src: 'docs/usage/SOURCES.md', slug: 'reference/usage-sources' },
  { src: 'docs/usage/TEST-PROTOCOL.md', slug: 'reference/usage-test-protocol' },
  { src: 'docs/hub/API.md', slug: 'reference/hub-api', index: 'endpoints' },
  { src: 'docs/howto/copilot-desktop.md', slug: 'use/tools/copilot-app' },
  { src: 'docs/howto/vscode.md', slug: 'use/tools/vscode' },
  { src: 'docs/howto/kiro.md', slug: 'use/tools/kiro' },
  { src: 'docs/howto/codex.md', slug: 'use/tools/codex' },
  { src: 'docs/howto/claude-code.md', slug: 'use/tools/claude-code' },
  { src: 'docs/howto/hub.md', slug: 'use/tools/hub' },
  { src: 'docs/howto/workspace.md', slug: 'use/tools/workspace' },
  { src: 'docs/howto/schedule.md', slug: 'use/tools/schedule' },
  { src: 'docs/howto/desktop.md', slug: 'use/tools/desktop' },
  { src: 'hub/ui/CONTRIBUTING-UI.md', slug: 'reference/hub-ui-guide' },
  { src: 'CONTRIBUTING.md', slug: 'reference/contributing' },
  { src: 'SECURITY.md', slug: 'reference/security' },
  { src: 'docs/CODE-SIGNING.md', slug: 'reference/code-signing' },
  { src: 'CHANGELOG.md', slug: 'reference/changelog' },
];

/** The local documentation address of a repository file (`docs/X.md#anchor`), or null when it is not published. */
export function docsPageFor(repoPath) {
  const [path, anchor] = String(repoPath).replace(/^\.\//, '').split('#');
  const page = PAGES.find((entry) => entry.src === path);
  return page ? `/docs/${page.slug}/${anchor ? `#${anchor}` : ''}` : null;
}
