// Settings > Help and support > "Diagnostic journal": on or off, detailed mode for 24 hours, and the
// problems the journal recorded (GET /api/diagnostics; action diagnostics-set). The journal holds event
// codes, timings and versions only: never notes, paths, names or messages, and it is never sent anywhere.
import { html, useState } from '../vendor/preact-htm.mjs';
import { useResource, invalidate } from '../lib/hooks.mjs';
import { action } from '../lib/api.mjs';
import { relTime } from '../lib/format.mjs';
import { Switch, Button } from './controls.mjs';
import { toast } from './toast.mjs';

const kb = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** One line under the switch: what the journal holds now. */
export function journalStatus(data) {
  if (!data) return '';
  if (!data.enabled) return data.disabledBy === 'CAIRN_LOG' ? 'Off: the CAIRN_LOG variable turns it off on this computer.' : 'Off: nothing is recorded.';
  const size = data.files ? `${data.files} file${data.files === 1 ? '' : 's'}, ${kb(data.bytes)}` : 'empty so far';
  const detailed = data.detailed && data.detailedUntil ? ` Detailed mode ends ${relTime(data.detailedUntil)}.` : '';
  return `On: ${size}, kept ${data.retentionDays} days (at most ${Math.round(data.maxBytes / 1048576)} MB).${detailed}`;
}

/** Up to five problems, most frequent errors first: "LOG-01 · A brain sync failed (git-auth) · 2× · 3 h ago". */
export function journalFindings(summary, limit = 5) {
  return (summary?.findings || []).slice(0, limit).map((finding) => ({
    id: finding.id,
    tone: finding.level === 'error' ? 'error' : 'warn',
    text: `${finding.title}${Object.values(finding.subject || {}).length ? ` (${Object.values(finding.subject).join(' ')})` : ''}${finding.error ? `: ${finding.error}` : ''}`,
    count: finding.count,
    last: finding.last,
  }));
}

export function DiagnosticsRow() {
  const res = useResource('/api/diagnostics');
  const [busy, setBusy] = useState(null);
  const data = res.data;
  const set = async (key, body, ok) => {
    setBusy(key);
    try {
      await action('diagnostics-set', body);
      toast({ tone: 'ok', title: ok });
      invalidate('/api/diagnostics');
    } catch (error) {
      toast({ tone: 'error', title: 'Not changed', body: error.message, timeout: 9000 });
    } finally { setBusy(null); }
  };
  const findings = journalFindings(data?.summary);
  return html`<div class="setting" id="set-diagnostics">
    <div class="setting-text">
      <h3>Diagnostic journal</h3>
      <p class="muted">Records what Cairn does and what goes wrong, as event codes, timings and versions: never your notes, paths, names or messages. It stays on this computer; the support report includes it.</p>
      ${data ? html`<p class="small setting-status">${journalStatus(data)}</p>` : null}
      ${data && data.enabled ? html`<p class="small muted">${findings.length ? `Last ${data.summary.window.days} days:` : `No problem recorded in the last ${data.summary?.window?.days ?? 7} days.`}</p>` : null}
      ${findings.length ? html`<ul class="small diag-findings">${findings.map((f) => html`<li key=${f.id} class=${`diag-${f.tone}`}>
        <code>${f.id}</code> ${f.text} · ${f.count}× · ${relTime(f.last)}</li>`)}</ul>` : null}
    </div>
    <div class="setting-control setting-stack">
      ${data ? html`<${Switch} label="Diagnostic journal" checked=${!!data.enabled} disabled=${busy === 'on' || data.disabledBy === 'CAIRN_LOG'}
        onChange=${(on) => set('on', { enabled: on }, on ? 'Diagnostic journal on' : 'Diagnostic journal off')} />` : null}
      ${data && data.enabled ? (data.detailed
        ? html`<${Button} size="sm" variant="ghost" busy=${busy === 'detail'} onClick=${() => set('detail', { detailedHours: 0 }, 'Detailed mode off')}>Stop detailed mode</${Button}>`
        : html`<${Button} size="sm" variant="ghost" busy=${busy === 'detail'} onClick=${() => set('detail', { detailedHours: 24 }, 'Detailed for 24 hours')}>Detailed for 24 h</${Button}>`) : null}
    </div>
  </div>`;
}
