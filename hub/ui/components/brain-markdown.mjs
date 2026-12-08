// Markdown renderer for brain sections and agent contracts. Builds Preact nodes from parseMarkdown() and
// parseInline() (lib/model-brain.mjs); never injects HTML. Wiki links open the note in the reader when onWiki is given.
import { html } from '../vendor/preact-htm.mjs';
import { parseMarkdown, parseInline } from '../lib/model-brain.mjs';
import { Icon } from './icons.mjs';

function Inline({ nodes, onWiki }) {
  return nodes.map((n) => {
    switch (n.t) {
      case 'code': return html`<code class="md-code">${n.text}</code>`;
      case 'strong': return html`<strong><${Inline} nodes=${n.children} onWiki=${onWiki} /></strong>`;
      case 'em': return html`<em><${Inline} nodes=${n.children} onWiki=${onWiki} /></em>`;
      case 'link': return html`<a href=${n.href} target="_blank" rel="noopener noreferrer">${n.text}</a>`;
      case 'wiki': return onWiki
        ? html`<button type="button" class="md-wiki" onClick=${() => onWiki(n.target)} title=${`Open “${n.target}” in the reader`}>${n.text}</button>`
        : html`<span class="md-wiki is-static">${n.text}</span>`;
      case 'embed': return html`<span class="md-embed" title="Embedded file: open the note in Obsidian to see it">[${n.text}]</span>`;
      default: return n.text;
    }
  });
}

const text = (s, onWiki) => html`<${Inline} nodes=${parseInline(s)} onWiki=${onWiki} />`;

function Blocks({ blocks, onWiki, shift }) {
  return blocks.map((b) => {
    switch (b.t) {
      case 'h': {
        const level = Math.min(6, Math.max(3, b.level + shift));
        const H = `h${level}`;
        return html`<${H} class=${`md-h md-h${level}`}>${text(b.text, onWiki)}</${H}>`;
      }
      case 'p': return html`<p>${text(b.text, onWiki)}</p>`;
      case 'list': {
        const L = b.ordered ? 'ol' : 'ul';
        return html`<${L} class=${`md-list ${b.ordered ? 'is-ordered' : ''}`} start=${b.ordered && b.start !== 1 ? b.start : undefined}>
          ${b.items.map((it) => {
            // the first paragraph of an item reads inline; anything after it (nested lists, more paragraphs) follows as blocks
            const [head, ...rest] = it.blocks;
            const lead = head && head.t === 'p';
            return html`<li class=${it.task ? `md-task is-${it.task}` : ''}>
              ${it.task ? html`<span class="md-check" role="img" aria-label=${it.task === 'done' ? 'Done' : 'To do'}>${it.task === 'done' ? html`<${Icon} name="check" size=${12} />` : null}</span>` : null}
              <div class="md-item">${lead ? text(head.text, onWiki) : null}<${Blocks} blocks=${lead ? rest : it.blocks} onWiki=${onWiki} shift=${shift} /></div>
            </li>`;
          })}
        </${L}>`;
      }
      case 'code': return html`<pre class="md-pre"><code>${b.text}</code></pre>`;
      case 'quote': return html`<blockquote class="md-quote"><${Blocks} blocks=${b.blocks} onWiki=${onWiki} shift=${shift} /></blockquote>`;
      case 'table': return html`<div class="md-table-wrap"><table class="md-table">
        <thead><tr>${b.head.map((c) => html`<th scope="col">${text(c, onWiki)}</th>`)}</tr></thead>
        <tbody>${b.rows.map((r) => html`<tr>${b.head.map((_, i) => html`<td>${text(r[i] || '', onWiki)}</td>`)}</tr>`)}</tbody>
      </table></div>`;
      case 'hr': return html`<hr />`;
      default: return null;
    }
  });
}

/**
 * <Markdown text="## Steps\n1. …" topLevel={3} onWiki={(target) => …} />
 * Headings are renumbered so the shallowest one becomes topLevel (default h3), keeping the page outline valid.
 */
export function Markdown({ text: src, topLevel = 3, onWiki, className = '' }) {
  const blocks = parseMarkdown(src);
  const levels = [];
  const walk = (bs) => bs.forEach((b) => { if (b.t === 'h') levels.push(b.level); if (b.t === 'list') b.items.forEach((it) => walk(it.blocks)); if (b.t === 'quote') walk(b.blocks); });
  walk(blocks);
  const shift = levels.length ? topLevel - Math.min(...levels) : 0;
  return html`<div class=${`md ${className}`}><${Blocks} blocks=${blocks} onWiki=${onWiki} shift=${shift} /></div>`;
}
