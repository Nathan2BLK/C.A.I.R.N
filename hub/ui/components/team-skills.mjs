// Skills deck: one tile per skill with what it does, how often it loaded, its pack, and a copy of its slash command.
// The hub cannot start a Copilot or Kiro session, so the action copies the command to paste in chat.
import { html } from '../vendor/preact-htm.mjs';
import { fmtInt } from '../lib/format.mjs';
import { harnessLabel } from '../lib/model-team.mjs';
import { Badge } from './badge.mjs';
import { Button } from './controls.mjs';
import { toast } from './toast.mjs';

async function copyCommand(cmd) {
  try {
    await navigator.clipboard.writeText(cmd);
    toast({ tone: 'ok', title: `Copied ${cmd}`, body: 'Paste it in Copilot or Kiro chat to use the skill.', timeout: 4000 });
  } catch {
    toast({ tone: 'warn', title: 'The browser blocked the clipboard', body: `Type ${cmd} in Copilot or Kiro chat.`, timeout: 8000 });
  }
}

function Use({ s, days, harness }) {
  if (!s.installed) return html`<span class="tm-skill-use faint">Not installed: another pack has a skill with the same name</span>`;
  if (!s.usage.measured) return html`<span class="tm-skill-use faint">Not measured${harness !== 'all' ? ` for ${harnessLabel(harness)}` : ''}</span>`;
  if (s.unused) return html`<${Badge} tone="neutral" icon="info" title=${`No session loaded it in the last ${days} days`}>Not used in ${fmtInt(days)} days</${Badge}>`;
  return html`<span class="tm-skill-use">Loaded in <span class="num">${fmtInt(s.usage.sessions || s.usage.loads)}</span> ${(s.usage.sessions || s.usage.loads) === 1 ? 'session' : 'sessions'}</span>`;
}

/** <SkillsDeck skills={teamModel().skills} days={30} harness="all" /> */
export function SkillsDeck({ skills, days = 30, harness = 'all' }) {
  return html`<ul class="tm-skills">
    ${skills.map((s) => html`<li class=${`tm-skill ${s.installed ? '' : 'is-off'}`}>
      <div class="tm-skill-top">
        <code class="tm-skill-cmd">${s.command}</code>
        <span class="kind-tag" title="Pack that adds this skill">${s.pack || 'core'}</span>
      </div>
      <p class="tm-skill-desc" title=${s.description}>${s.description || 'No description.'}</p>
      <div class="tm-skill-foot">
        <${Use} s=${s} days=${days} harness=${harness} />
        ${s.installed ? html`<${Button} size="sm" variant="ghost" icon="copy" aria-label=${`Copy ${s.command}`} title=${`Copy ${s.command} to paste in chat`} onClick=${() => copyCommand(s.command)}>Copy</${Button}>` : null}
      </div>
    </li>`)}
  </ul>`;
}
