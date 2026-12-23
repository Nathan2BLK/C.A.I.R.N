// Cairn documentation site. Dev-only build tool: the built site (dist/) is committed and served by `cairn hub` at /docs.
// Rebuild after changing docs-site/src or the generated pages: npm run docs:build (from the repository root).
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { satteri } from '@astrojs/markdown-satteri';
import { mermaidPlugin } from './src/plugins/mermaid.mjs';

export default defineConfig({
  // Served by the hub under /docs (offline). For another host (for example GitHub Pages) change base and site.
  base: '/docs',
  trailingSlash: 'always',
  build: { format: 'directory', inlineStylesheets: 'never' },
  // No inlined assets: scripts stay external files and images stay files (strict CSP, see core/hub/docs.mjs).
  vite: { build: { assetsInlineLimit: 0 } },
  markdown: { processor: satteri({ mdastPlugins: [mermaidPlugin] }) },
  integrations: [
    starlight({
      title: 'Cairn',
      description: 'Cairn: one AI team and one local brain for GitHub Copilot, VS Code and Kiro, with checks that keep it honest.',
      // The hub's wordmark; "Docs" follows it where the hub's top bar says "Hub" (theme.css).
      logo: { dark: './src/assets/cairn-wordmark-dark.svg', light: './src/assets/cairn-wordmark-light.svg', alt: 'Cairn', replacesTitle: true },
      // In the hub, the page takes the accent chosen in Settings (an external file: the CSP allows no new inline script).
      head: [{ tag: 'script', attrs: { src: '/docs/cairn-look.js' } }],
      favicon: '/favicon.svg',
      // Ready for a French locale later: add `fr: { label: 'Français', lang: 'fr' }` and src/content/docs/fr/.
      defaultLocale: 'root',
      locales: { root: { label: 'English', lang: 'en' } },
      customCss: ['./src/styles/theme.css'],
      components: { Hero: './src/components/Hero.astro', Footer: './src/components/Footer.astro' },
      lastUpdated: false,
      pagination: true,
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
      expressiveCode: {
        themes: ['night-owl', 'github-light'],
        // Frames and code ground take the site's slate and paper (Starlight's greys are mapped in theme.css).
        useStarlightUiThemeColors: true,
        styleOverrides: { borderRadius: '6px', codeFontFamily: '"IBM Plex Mono", "Cascadia Mono", Consolas, ui-monospace, monospace', codeBackground: 'var(--c-surface-sunk)' },
      },
      sidebar: [
        {
          label: 'Use Cairn',
          items: [
            { label: 'What Cairn is', slug: 'use' },
            { label: 'What it enables', slug: 'use/what-it-enables' },
            { label: 'Quick start', slug: 'use/quick-start' },
            { label: 'Tour of the hub', slug: 'use/hub-tour' },
            { label: 'Model tiers and mappings', slug: 'use/model-tiers' },
            { label: 'Which tool do I use?', slug: 'use/choose-your-tool' },
            {
              label: 'In your tool',
              items: [
                { label: 'GitHub Copilot app', slug: 'use/tools/copilot-app' },
                { label: 'VS Code', slug: 'use/tools/vscode' },
                { label: 'Kiro', slug: 'use/tools/kiro' },
                { label: 'Claude Code', slug: 'use/tools/claude-code' },
                { label: 'Codex', slug: 'use/tools/codex' },
                { label: 'Cairn in a browser (hub)', slug: 'use/tools/hub' },
                { label: 'Desktop app (Windows)', slug: 'use/tools/desktop' },
                { label: 'Workspace', slug: 'use/tools/workspace' },
                { label: 'Run Cairn on a schedule', slug: 'use/tools/schedule' },
              ],
            },
            { label: 'FAQ', slug: 'use/faq' },
            { label: 'Glossary', slug: 'use/glossary' },
          ],
        },
        {
          label: 'Build with Cairn',
          items: [
            { label: 'Overview', slug: 'build' },
            { label: 'Architecture', slug: 'build/architecture' },
            { label: 'The brain', slug: 'build/brain' },
            { label: 'Packs and adapters', slug: 'build/packs-and-adapters' },
            { label: 'Agent team and workflows', slug: 'build/agent-team' },
            { label: 'Guardrails', slug: 'build/guardrails' },
            { label: 'Usage and cost', slug: 'build/usage-and-cost' },
            { label: 'The hub', slug: 'build/hub' },
            { label: 'Contributing', slug: 'build/contributing' },
            { label: 'Decisions', slug: 'build/decisions' },
          ],
        },
        {
          label: 'Reference',
          collapsed: true,
          items: [
            { label: 'CLI', slug: 'reference/cli' },
            { label: 'Pack and agent catalog', slug: 'reference/packs' },
            { label: 'Hub API', slug: 'reference/hub-api' },
            {
              label: 'Guides',
              items: [
                { label: 'Getting started (terminal)', slug: 'reference/getting-started' },
                { label: 'User guide', slug: 'reference/user-guide' },
                { label: 'Troubleshooting', slug: 'reference/troubleshooting' },
                { label: 'Provider notes', slug: 'reference/provider-notes' },
                { label: 'Kiro checklist', slug: 'reference/kiro-checklist' },
              ],
            },
            {
              label: 'Quality',
              items: [
                { label: 'Definition lint', slug: 'reference/definition-lint' },
                { label: 'Extension spec', slug: 'reference/extension-spec' },
                { label: 'What 1.0 keeps stable', slug: 'reference/stability' },
                { label: 'Checks and budgets', slug: 'reference/checks' },
                { label: 'Transcript replay', slug: 'reference/replay' },
                { label: 'Retrieval evaluation', slug: 'reference/retrieval-eval' },
                { label: 'Big-brain benchmark', slug: 'reference/brain-benchmark' },
                { label: 'Hub performance', slug: 'reference/hub-performance' },
                { label: 'Audit and proposals', slug: 'reference/audit' },
              ],
            },
            {
              label: 'Usage',
              items: [
                { label: 'Usage sources', slug: 'reference/usage-sources' },
                { label: 'Usage test protocol', slug: 'reference/usage-test-protocol' },
              ],
            },
            {
              label: 'Project',
              items: [
                { label: 'Architecture notes', slug: 'reference/architecture' },
                { label: 'What Cairn guarantees', slug: 'reference/guarantees' },
                { label: 'Threat model', slug: 'reference/threat-model' },
                { label: 'Security policy', slug: 'reference/security' },
                { label: 'Security standards', slug: 'reference/security-standards' },
                { label: 'Security audit 2026-12', slug: 'reference/security-audit-2026-12' },
                { label: 'Code signing policy', slug: 'reference/code-signing' },
                { label: 'Hub UI guide', slug: 'reference/hub-ui-guide' },
                { label: 'Contributing guide', slug: 'reference/contributing' },
                { label: 'Changelog', slug: 'reference/changelog' },
              ],
            },
          ],
        },
      ],
    }),
  ],
});
