// Readable diff for previews: file header with operation, then lines marked +, −, or context.
import { html } from '../vendor/preact-htm.mjs';
import { Icon } from './icons.mjs';

const OP = {
  append: ['Adds to', 'plus'], create: ['Creates', 'plus'], 'remove-block': ['Removes from', 'minus'], delete: ['Deletes', 'minus'],
  modify: ['Changes', 'edit'], restore: ['Restores', 'undo'], move: ['Moves aside', 'arrowRight'],
};

/** <DiffView changes={[{path, op, lines:[{type:'add'|'del'|'ctx', text}]}]} /> */
export function DiffView({ changes = [], empty = 'Nothing is written to disk.' }) {
  if (!changes.length) return html`<p class="diff-empty"><${Icon} name="check" size=${14} /> ${empty}</p>`;
  return html`<div class="diff">
    ${changes.map((c) => {
      const [verb, icon] = OP[c.op] || ['Changes', 'edit'];
      const added = c.lines.filter((l) => l.type === 'add').length;
      const removed = c.lines.filter((l) => l.type === 'del').length;
      // A file listed without its lines (a push, a copy) is one row: no empty line box under it.
      return html`<div class=${`diff-file ${c.lines.length ? '' : 'is-bare'}`}>
        <div class="diff-file-head">
          <${Icon} name=${icon} size=${14} />
          <span class="diff-verb">${verb}</span>
          <code class="diff-path truncate" title=${c.path}>${c.path}</code>
          <span class="diff-stat num">${added ? html`<span class="diff-stat-add">+${added}</span>` : null}${removed ? html`<span class="diff-stat-del">−${removed}</span>` : null}</span>
        </div>
        ${c.lines.length ? html`<ol class="diff-lines">
          ${c.lines.map((l) => html`<li class=${`diff-line is-${l.type}`}><span class="diff-mark" aria-hidden="true">${l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span><span class="sr-only">${l.type === 'add' ? 'added: ' : l.type === 'del' ? 'removed: ' : ''}</span><code>${l.text || '\u00a0'}</code></li>`)}
        </ol>` : null}
      </div>`;
    })}
  </div>`;
}
