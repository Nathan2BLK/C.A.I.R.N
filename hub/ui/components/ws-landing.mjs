// What was brought from a separate copy into the person's folder, and the way back: Undo takes exactly those
// changes out again, Put back returns them. Used by the bar of a session on a copy and by a comparison.
import { html, useState } from '../vendor/preact-htm.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { folderName } from '../lib/model-workspace.mjs';
import { plural, relTime } from '../lib/format.mjs';
import { useNow } from '../lib/hooks.mjs';
import { Button } from './controls.mjs';
import { Icon } from './icons.mjs';
import { toast } from './toast.mjs';

/** Undo a landing (or put it back). Resolves to its new state, or null when it did not work (said in a toast). */
export async function moveLanding(landing, step) {
  try {
    const { data } = await workspaceRequest(`/api/workspace/landings/${encodeURIComponent(landing.id)}/${step}`, {});
    const folder = folderName(landing.source) || 'your folder';
    toast(step === 'undo'
      ? { tone: 'ok', title: `Taken out of ${folder}`, body: `${plural(landing.count, 'file')} ${landing.count === 1 ? 'is' : 'are'} as before. Cairn keeps the change: Put it back returns it.` }
      : { tone: 'ok', title: `Back in ${folder}`, body: `${plural(landing.count, 'changed file')} returned, as changes you can review and save.` });
    return data.landing;
  } catch (error) {
    toast({ tone: 'error', title: step === 'undo' ? 'Not undone' : 'Not put back', body: error.message, timeout: 15000 });
    return null;
  }
}

/** <LandingLine landing onChanged />: one line, "Brought 3 files 2 min ago. Undo". Nothing when there is no way back. */
export function LandingLine({ landing, onChanged }) {
  const [busy, setBusy] = useState(false);
  const now = useNow(30000);
  if (!landing || !(landing.canUndo || landing.canPutBack)) return null;
  const step = landing.canUndo ? 'undo' : 'redo';
  const go = async () => {
    setBusy(true);
    const next = await moveLanding(landing, step);
    setBusy(false);
    onChanged && onChanged(next);
  };
  return html`<p class="ws-landing"><${Icon} name=${landing.canUndo ? 'check' : 'undo'} size=${13} />
    <span>${landing.canUndo ? `Brought ${plural(landing.count, 'file')} to your folder ${relTime(landing.at, now)}.` : `You undid it ${relTime(landing.undoneAt, now)}. Cairn still keeps ${landing.count === 1 ? 'that change' : `those ${landing.count} changes`}.`}</span>
    <${Button} type="button" size="sm" variant="ghost" icon=${landing.canUndo ? 'undo' : null} busy=${busy} onClick=${go}
      title=${landing.canUndo ? 'Take exactly these changes out of your folder again. What you changed elsewhere stays. If you edited the same lines since, nothing is touched.' : 'Return exactly these changes to your folder.'}>${landing.canUndo ? 'Undo' : 'Put it back'}</${Button}></p>`;
}
