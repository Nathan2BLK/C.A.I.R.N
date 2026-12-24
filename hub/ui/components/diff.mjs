// Readable diff for previews: file header with operation, then lines marked +, −, or context.
import { html } from '../vendor/preact-htm.mjs';
import { fmtInt, plural } from '../lib/format.mjs';
import { visible } from '../lib/visible-text.mjs';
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
          <code class="diff-path truncate" title=${visible(c.path)}>${visible(c.path)}</code>
          <span class="diff-stat num">${added ? html`<span class="diff-stat-add">+${added}</span>` : null}${removed ? html`<span class="diff-stat-del">−${removed}</span>` : null}</span>
        </div>
        ${c.lines.length ? html`<ol class="diff-lines">
          ${c.lines.map((l) => html`<li class=${`diff-line is-${l.type}`}><span class="diff-mark" aria-hidden="true">${l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span><span class="sr-only">${l.type === 'add' ? 'added: ' : l.type === 'del' ? 'removed: ' : ''}</span><code>${l.text || '\u00a0'}${l.more ? html`<em class="diff-more"> ${fmtInt(l.more)} more characters on this line</em>` : null}</code></li>`)}
        </ol>` : null}
      </div>`;
    })}
  </div>`;
}

/** What the lines of one file's change do not show by themselves, said before them. `v`: a file from the server. */
export function ChangeNotes({ v }) {
  const notes = [
    v.binary ? 'This file cannot be shown as text. Open it on the copy to look at it.' : null,
    v.hidden ? `${plural(v.hidden, 'character')} here would show nothing or change the reading order. Each one is written as its code, such as \u2039U+202E\u203A.` : null,
    v.long ? `${plural(v.long, 'line')} ${v.long === 1 ? 'is' : 'are'} too long to show whole. Open the copy to read the end.` : null,
    v.cut ? `${plural(v.cut, 'more line')} not shown. Open the copy to read ${v.cut === 1 ? 'it' : 'them'}.` : null,
    v.endings ? 'The line endings are mixed (Windows and Unix).' : null,
    v.masked ? 'Something that looks like a secret is hidden here. It is in the file, and comes with it if you keep it.' : null,
    v.program ? 'It is marked as a program that can be run.' : null,
    !v.binary && !v.lines.length ? (v.program ? 'No line changed.' : 'No line changed: the file is empty, or only its permissions changed.') : null,
  ].filter(Boolean);
  return notes.length ? html`<ul class="diff-notes">${notes.map((note) => html`<li key=${note}>${note}</li>`)}</ul>` : null;
}
