// Create: everything a person can make in Cairn, on its own screen (was Team › Create). The
// coach and the guided forms come from components/team-create.mjs (agents, skills, modes, rules, packs, brain
// templates); a new brain opens the Brain screen's add dialog here, so every "make my own" starts in one place.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { invalidate } from '../lib/hooks.mjs';
import { PageHeader } from '../components/page.mjs';
import { toast } from '../components/toast.mjs';
import { CreateView } from '../components/team-create.mjs';
import { BrainAddDialog } from '../components/brain-add-dialog.mjs';


export function CreateScreen({ route }) {
  const [addingBrain, setAddingBrain] = useState(false);
  const query = (route && route.query) || {};
  useEffect(() => { document.title = 'Create · Cairn'; }, []);
  return html`<div class="page page-create">
    <${PageHeader} title="Create"
      lede="Say what you need and the coach builds it with you, or pick what to make and fill a guided form. Everything you make is checked against Cairn’s rules before it is saved, and lands in your own packs: an update never overwrites it." />
    <${CreateView} key=${query.kind || 'home'} query=${query} extraKinds=${[{ id: 'brain', icon: 'brain', label: 'Brain',
      what: 'A new place for notes your agents read and write, made from a brain template.', pick: 'You start a new project, a team space or a topic you want kept apart.',
      onPick: () => setAddingBrain(true) }]} />
    <${BrainAddDialog} open=${addingBrain} mode="create" onClose=${() => setAddingBrain(false)} onAdded=${(result) => {
      setAddingBrain(false);
      invalidate('/api/brain/');
      toast({ tone: 'ok', title: `${result && result.created ? 'Created and added' : 'Added'} ${result ? result.id : 'the brain'}`, body: 'Open it in Brain to set it up.' });
    }} />
  </div>`;
}
