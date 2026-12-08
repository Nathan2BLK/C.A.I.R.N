// Build-time Mermaid: ```mermaid fences become inline SVG (beautiful-mermaid, no browser, no network).
// The SVG is made CSP-clean: its <style> (which @imports a remote font) and root style attribute are
// removed; the colour variables live in src/styles/theme.css (.diagram), so diagrams follow the theme.
// Authoring conventions, enforced at build time (a diagram that breaks them fails the build):
//   %% alt: <one sentence>       required text alternative (DESIGN.md: every chart has one)
//   click <NodeId> "<url>"       optional drill-down link; the node becomes a real <a>
import { createHash } from 'node:crypto';
import { renderMermaidSVG } from 'beautiful-mermaid';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ESC[c]);

export function parseDiagram(source) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  let alt = null;
  const links = new Map();
  const kept = [];
  for (const line of lines) {
    const altMatch = /^\s*%%\s*alt:\s*(.+?)\s*$/.exec(line);
    if (altMatch) { alt = altMatch[1]; continue; }
    const click = /^\s*click\s+([A-Za-z0-9_-]+)\s+(?:href\s+)?"([^"]+)"(?:\s+"[^"]*")?\s*$/.exec(line);
    if (click) { links.set(click[1], click[2]); continue; }
    kept.push(line);
  }
  return { alt, links, code: kept.join('\n').trim() };
}

export function renderDiagram(source) {
  const { alt, links, code } = parseDiagram(source);
  if (!alt) throw new Error(`Mermaid diagram without "%% alt: ..." text alternative:\n${code.slice(0, 200)}`);
  const id = `d${createHash('sha256').update(code).digest('hex').slice(0, 8)}`;
  let svg = renderMermaidSVG(code, { bg: 'var(--d-bg)', fg: 'var(--d-fg)', transparent: true, padding: 16, nodeSpacing: 22, layerSpacing: 36 });
  svg = svg
    .replace(/<style>[\s\S]*?<\/style>\s*/g, '')
    .replace(/^<svg([^>]*?)\sstyle="[^"]*"/, '<svg$1')
    .replace(/\sid="([^"]+)"/g, ` id="${id}-$1"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${id}-$1)`);
  if (/\sstyle="|<style|@import|https?:\/\/(?!www\.w3\.org)/.test(svg)) throw new Error(`Diagram ${id} still carries inline style or a remote URL`);
  for (const [node, href] of links) {
    const group = new RegExp(`<g class="node"([^>]*?) data-id="${node}"([^>]*)>([\\s\\S]*?)</g>`);
    const match = group.exec(svg);
    if (!match) throw new Error(`Diagram ${id}: click target "${node}" is not a node`);
    const label = /data-label="([^"]*)"/.exec(match[0])?.[1] ?? node;
    svg = svg.replace(match[0], `<a href="${escape(href)}" class="diagram-link" aria-label="${label}: open the details">${match[0].replace('<g class="node"', '<g class="node is-link"')}</a>`);
  }
  const interactive = links.size > 0;
  svg = svg.replace(/^<svg/, `<svg class="diagram-svg" focusable="false" ${interactive ? `aria-labelledby="${id}-t"` : `role="img" aria-labelledby="${id}-t"`}`)
    .replace(/^(<svg[^>]*>)/, `$1<title id="${id}-t">${escape(alt)}</title>`);
  const hint = interactive ? `<figcaption class="diagram-hint"><span class="sr-only">${escape(alt)} </span>Select a box to open its page.</figcaption>` : '';
  return `<figure class="diagram${interactive ? ' is-interactive' : ''}">${svg}${hint}</figure>`;
}

/** Sätteri mdast plugin: replaces ```mermaid code blocks with the rendered figure. */
export const mermaidPlugin = {
  name: 'cairn-mermaid',
  code(node) {
    if (node.lang !== 'mermaid') return undefined;
    return { type: 'html', value: renderDiagram(node.value) };
  },
};
