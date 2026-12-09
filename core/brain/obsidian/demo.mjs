// Demo content for the Obsidian preview: ~70 generic, invented notes of every type with dense
// cross-links, so the graph shows clusters and the Bases views have rows. Nothing here is real data
// (people, systems and teams are fictional; sources point at example.invalid).
//
//   node scripts/obsidian-demo.mjs <new-folder>     # cairn init + these notes
//
// `buildDemoNotes()` is pure: it returns Map<vault-relative path, file text>. A test writes it into a
// fresh `cairn init` vault and runs `cairn brain lint` and the secret scan on the result.
import { isUuidv7 } from '../id.mjs';

const SOURCE_URL = 'https://example.invalid/demo';
const BASE_DATE = Date.UTC(2026, 10, 2); // 2026-11-02

// ---- Content --------------------------------------------------------------------------------
// Fields: t type, n title, s summary (40-200 chars), x body text, topic, sys (systems), rel (related),
// plus type-specific fields. Every link is a note title; buildDemoNotes() fails on an unknown one.

const TOPICS = [
  ['Build platform', 'Hub for CI runners, caches, registries and the tooling that turns commits into artifacts.'],
  ['Release practice', 'Hub for how changes reach production: cadence, flags, rollbacks and who signs off.'],
  ['Observability', 'Hub for metrics, logs, alerts and the habits that keep on-call quiet and useful.'],
  ['Data pipeline', 'Hub for ingestion, the warehouse and the jobs that must be safe to run twice.'],
  ['Developer experience', 'Hub for the everyday friction of building, testing and shipping, and how to reduce it.'],
];

const SYSTEMS = [
  ['Artifact cache', 'service', 'Build platform', 'Shared build cache for CI runners: where it lives, eviction rules and how one key is purged.', ['Cache key hygiene', 'Single artifact cache per region']],
  ['CI runners', 'platform', 'Build platform', 'Fleet of ephemeral build runners in three sizes, rebuilt from an immutable image every week.', ['CI runner sizes', 'Immutable build images']],
  ['Package registry', 'service', 'Developer experience', 'Internal registry that stores released packages and the signed manifests of every build.', ['Clock skew breaks token validation']],
  ['Release pipeline', 'pipeline', 'Release practice', 'Pipeline that builds, tests, signs and promotes a release candidate through staging to production.', ['Trunk-based releases', 'Release calendar']],
  ['Feature flag service', 'service', 'Release practice', 'Central service that stores flag rules and serves them to applications with a local cache.', ['Feature flags over long-lived branches']],
  ['Metrics store', 'service', 'Observability', 'Time-series store for service metrics with ninety days of full resolution and a year downsampled.', ['Structured logs only', 'Dashboards hide sampled data']],
  ['Alert router', 'service', 'Observability', 'Routes alerts to the right on-call rotation by severity and silences duplicates inside a window.', ['Alert severity levels', 'Alert on symptoms not causes']],
  ['Data warehouse', 'platform', 'Data pipeline', 'Columnar warehouse that holds curated event tables and serves analysts and scheduled reports.', ['Warehouse table naming']],
  ['Ingestion jobs', 'pipeline', 'Data pipeline', 'Scheduled jobs that load raw events into the warehouse in hourly partitions.', ['Idempotent job design', 'Backpressure']],
];

const TEAMS = [
  ['Platform team', 'platform', 'Build platform', 'Owns CI runners, the artifact cache and the package registry; reach it through the team channel.', 'Alex Martin', ['Alex Martin', 'Sam Okafor'], ['Artifact cache', 'CI runners', 'Package registry']],
  ['Release engineering', 'platform', 'Release practice', 'Owns the release pipeline and the feature flag service and runs the weekly release train.', 'Jordan Lee', ['Jordan Lee', 'Mei Tanaka'], ['Release pipeline', 'Feature flag service']],
  ['Observability team', 'platform', 'Observability', 'Owns the metrics store and the alert router and coaches teams on useful alerts.', 'Luca Romano', ['Luca Romano', 'Nadia Haddad'], ['Metrics store', 'Alert router']],
  ['Data engineering', 'product', 'Data pipeline', 'Owns the warehouse and the ingestion jobs and the naming rules for curated tables.', 'Priya Nair', ['Priya Nair', 'Tom Becker'], ['Data warehouse', 'Ingestion jobs']],
];

const PEOPLE = [
  ['Alex Martin', 'Platform team', 'Platform engineer', 'Platform engineer who owns the artifact cache and the runner image refresh.', 'Build platform', ['Artifact cache', 'Immutable build images']],
  ['Sam Okafor', 'Platform team', 'Site reliability engineer', 'Site reliability engineer on the platform team, first call for runner and registry incidents.', 'Build platform', ['CI runners', 'Runner disk fills with layer cache']],
  ['Jordan Lee', 'Release engineering', 'Release manager', 'Release manager who runs the weekly train and signs the cut-off checklist.', 'Release practice', ['Release train cut-off', 'Trunk-based releases']],
  ['Mei Tanaka', 'Release engineering', 'Release engineer', 'Release engineer who maintains the pipeline stages and the feature flag service.', 'Release practice', ['Release pipeline', 'Canary analysis']],
  ['Luca Romano', 'Observability team', 'Observability lead', 'Leads observability and sets the alert severity levels the whole company uses.', 'Observability', ['Alert severity levels', 'Error budget']],
  ['Nadia Haddad', 'Observability team', 'Site reliability engineer', 'Site reliability engineer who tunes alert rules and writes the on-call handbook.', 'Observability', ['Add an alert', 'Alert noise reduction']],
  ['Priya Nair', 'Data engineering', 'Data engineering lead', 'Leads data engineering and decides how curated tables are named and partitioned.', 'Data pipeline', ['Warehouse table naming', 'Data warehouse']],
  ['Tom Becker', 'Data engineering', 'Data engineer', 'Data engineer who owns the hourly ingestion jobs and their retry behaviour.', 'Data pipeline', ['Ingestion jobs', 'Idempotent job design']],
];

// [title, topic, status, confidence, systems, related, summary, text]
const DECISIONS = [
  ['Feature flags over long-lived branches', 'Release practice', 'active', 'high', ['Feature flag service'], ['Trunk-based releases', 'Canary analysis', 'Blast radius'], 'Unfinished work merges behind a flag instead of living on a long branch, so main always releases.', 'Branches older than two weeks hide integration risk. Work merges early behind a flag and is turned on gradually.'],
  ['Trunk-based releases', 'Release practice', 'active', 'high', ['Release pipeline'], ['Release train cut-off', 'Release calendar', 'Roll back a release', 'Quarterly release retrospective'], 'Every release is cut from main on a fixed weekday; hotfixes are cherry-picks, never a second line of development.', 'One line of development keeps the release pipeline simple and makes rollbacks a matter of redeploying the previous tag.'],
  ['Single artifact cache per region', 'Build platform', 'active', 'medium', ['Artifact cache'], ['Cache key hygiene', 'Cache poisoning after force push', 'Purge one cache key', 'Cache outage post-incident review'], 'Each region runs exactly one artifact cache so cache keys stay consistent and purges are a single action.', 'Two caches in one region drifted apart and produced builds that only passed on one of them.'],
  ['Structured logs only', 'Observability', 'active', 'high', ['Metrics store'], ['Dashboards hide sampled data', 'Add an alert'], 'Services emit JSON logs with a fixed set of fields so alerts and dashboards can query them without parsing text.', 'Free-text logs forced every alert to carry its own regular expression. Fixed fields make queries portable.'],
  ['Alert on symptoms not causes', 'Observability', 'active', 'high', ['Alert router'], ['Error budget', 'Alert severity levels', 'Alert noise reduction', 'Add an alert'], 'Page on what users feel, such as errors and latency; keep cause-level signals as dashboards and tickets.', 'Cause-level pages woke people for problems nobody felt. Symptom alerts page less and mean more.'],
  ['Immutable build images', 'Build platform', 'active', 'medium', ['CI runners'], ['Rotate runner images', 'Runner disk fills with layer cache', 'Runner image refresh', 'Platform design review notes'], 'Runner images are rebuilt weekly and never patched in place, so any runner can be replaced without ceremony.', 'Patched-in-place runners drifted. A weekly rebuild makes the fleet uniform and rollbacks trivial.'],
];

// [title, topic, status, confidence, systems, related, summary, text]
const GOTCHAS = [
  ['Retry budget for flaky pipeline steps', 'Developer experience', 'active', 'medium', ['CI runners', 'Release pipeline'], ['Idempotent job design', 'Backpressure'], 'Unbounded retries on flaky steps hide real failures and starve the runner queue; cap them per pipeline.', 'Symptom: a red build turns green after five silent retries and the queue grows. Fix: two retries per step, then fail loudly.'],
  ['Cache poisoning after force push', 'Build platform', 'active', 'high', ['Artifact cache'], ['Cache key hygiene', 'Purge one cache key', 'Cache outage post-incident review'], 'A force push can reuse a cache key for different content; purge the key before rebuilding the branch.', 'Symptom: a build passes locally and fails in CI with stale files. Cause: the key is the branch name. Fix: key on the commit hash.'],
  ['Clock skew breaks token validation', 'Developer experience', 'active', 'medium', ['Package registry'], ['CI runners', 'Platform design review notes'], 'Tokens issued a few seconds in the future are rejected; keep runner clocks synced before debugging credentials.', 'Symptom: sporadic 401 from the registry on fresh runners. Cause: a drifting clock. Fix: sync time at boot.'],
  ['Dashboards hide sampled data', 'Observability', 'stale', 'low', ['Metrics store'], ['Structured logs only', 'Error budget'], 'Downsampled series flatten short spikes, so an incident can leave no visible trace on a long-range dashboard.', 'Symptom: users report an outage the graph does not show. Cause: ninety day views are downsampled. Fix: check raw data first.'],
  ['Warehouse jobs double-run on retry', 'Data pipeline', 'active', 'low', ['Ingestion jobs', 'Data warehouse'], ['Idempotent job design', 'Make ingestion retries idempotent', 'Backpressure'], 'A retried ingestion job appends the same partition twice unless the write is keyed and replaces on conflict.', 'Symptom: doubled counts after an incident. Cause: append-only load. Fix: load into a temp table, then swap the partition.'],
  ['Runner disk fills with layer cache', 'Build platform', 'active', 'medium', ['CI runners'], ['Immutable build images', 'Rotate runner images', 'Add disk alert to runners'], 'Container layer caches grow until the runner disk is full and builds fail with confusing write errors.', 'Symptom: builds fail midway with no space left. Fix: prune layers after each job and alert at eighty percent.'],
];

// [title, topic, status, confidence, systems, related, summary, text]
const CONCEPTS = [
  ['Idempotent job design', 'Data pipeline', 'active', 'high', [], ['Warehouse jobs double-run on retry', 'Retry budget for flaky pipeline steps', 'Ingestion jobs'], 'A job is idempotent when running it twice leaves the same state as running it once; design every retryable job this way.', 'Key writes by a natural identifier, replace instead of append, and record completion separately from the work.'],
  ['Error budget', 'Observability', 'active', 'high', [], ['Alert on symptoms not causes', 'Alert severity levels', 'Dashboards hide sampled data'], 'The error budget is the amount of unreliability a service may spend before feature work yields to reliability work.', 'Agree a target, measure it over a window and spend the remainder deliberately on releases and experiments.'],
  ['Blast radius', 'Release practice', 'active', 'high', ['Feature flag service'], ['Canary analysis', 'Feature flags over long-lived branches'], 'Blast radius is how much a single change can break; shrink it with flags, staged rollouts and small releases.', 'Ask of every change: if this is wrong, who notices first and how many are affected?'],
  ['Cache key hygiene', 'Developer experience', 'active', 'medium', ['Artifact cache'], ['Cache poisoning after force push', 'Single artifact cache per region', 'Purge one cache key'], 'A cache key must change whenever any input changes and never otherwise; hash the inputs, not the branch.', 'Include the lockfile, the tool version and the platform in the key. Avoid names that people reuse.'],
  ['Backpressure', 'Data pipeline', 'active', 'medium', ['Ingestion jobs'], ['Retry budget for flaky pipeline steps', 'Idempotent job design'], 'Backpressure lets a slow consumer tell producers to slow down instead of letting queues grow without limit.', 'Bound every queue and decide in advance what happens when it is full: wait, drop or fail.'],
  ['Canary analysis', 'Release practice', 'active', 'medium', ['Release pipeline', 'Feature flag service'], ['Blast radius', 'Roll back a release'], 'A canary sends a small share of traffic to a new version and compares its error rate with the baseline.', 'Promote only when the canary matches the baseline for a full window. Automate the comparison.'],
];

// [title, topic, status, confidence, systems, related, summary, text]
const REFERENCES = [
  ['CI runner sizes', 'Developer experience', 'active', 'high', ['CI runners'], ['Immutable build images', 'Retry budget for flaky pipeline steps'], 'Table of runner sizes with CPU, memory and the jobs each one is meant for.', 'Small: lint and unit tests. Medium: integration builds. Large: image builds and end-to-end suites.'],
  ['Release calendar', 'Release practice', 'active', 'high', ['Release pipeline'], ['Trunk-based releases', 'Release train cut-off', 'Publish release calendar feed'], 'The weekly release calendar: cut-off day, freeze window, deploy window and holiday exceptions.', 'Cut-off Thursday noon, freeze until Monday, deploy Tuesday morning. Holiday weeks shift by one day.'],
  ['Alert severity levels', 'Observability', 'active', 'medium', ['Alert router'], ['Alert on symptoms not causes', 'Error budget', 'Add an alert'], 'The four alert severity levels, who is paged at each and the response time expected from on-call.', 'Sev 1 pages immediately, Sev 2 pages in hours, Sev 3 opens a ticket, Sev 4 is a dashboard only.'],
  ['Warehouse table naming', 'Data pipeline', 'active', 'high', ['Data warehouse'], ['Partition the events table', 'Ingestion jobs'], 'Naming rules for raw, staged and curated warehouse tables, including partition and version suffixes.', 'Prefix by layer, then domain, then entity. Partitions are suffixed by hour. Never reuse a table name for new content.'],
];

// [title, topic, systems, related, summary, steps]
const PROCEDURES = [
  ['Release train cut-off', 'Release practice', ['Release pipeline'], ['Release calendar', 'Trunk-based releases', 'Roll back a release'], 'How to freeze a release branch on Thursday, who signs off, and how to reopen it for a hotfix.', ['Confirm the pipeline is green on main.', 'Tag the release candidate and post it in the release channel.', 'Collect sign-off from the release manager.', 'Freeze merges to the release branch.']],
  ['Purge one cache key', 'Developer experience', ['Artifact cache'], ['Cache poisoning after force push', 'Cache key hygiene', 'Single artifact cache per region'], 'How to purge a single poisoned key from the artifact cache without emptying the whole cache.', ['Find the key in the failing build log.', 'Run the purge command for that key and region.', 'Rebuild and check the key is recreated from the new content.']],
  ['Rotate runner images', 'Build platform', ['CI runners'], ['Immutable build images', 'Runner disk fills with layer cache', 'Runner image refresh'], 'Weekly steps to build a fresh runner image, canary it on one runner and roll it across the fleet.', ['Build the image from the pinned base.', 'Canary it on one small runner for a day.', 'Drain and replace the remaining runners in batches.']],
  ['Roll back a release', 'Release practice', ['Release pipeline', 'Feature flag service'], ['Trunk-based releases', 'Canary analysis', 'Blast radius'], 'How to roll production back to the previous tag and when a flag switch is the faster, safer option.', ['Decide: flag off or redeploy previous tag.', 'Redeploy the previous tag through the pipeline.', 'Confirm error rates recover and note the cause.']],
  ['Add an alert', 'Observability', ['Alert router', 'Metrics store'], ['Alert on symptoms not causes', 'Alert severity levels', 'Structured logs only'], 'Checklist for adding an alert: what users feel, the severity, the runbook link and a test of the page.', ['Write the symptom in one sentence.', 'Pick a severity level from the reference.', 'Add the rule and a runbook link.', 'Trigger it once in staging.']],
];

// [title, topic, status, summary, related]
const SOURCES = [
  ['Platform design review notes', 'Developer experience', 'distilled', 'Notes from the platform design review that led to immutable images and a single cache per region.', ['Immutable build images', 'Single artifact cache per region', 'Clock skew breaks token validation']],
  ['Cache outage post-incident review', 'Build platform', 'changed', 'Post-incident review of the cache outage: timeline, contributing factors and follow-up actions, not yet distilled.', ['Cache poisoning after force push', 'Single artifact cache per region', 'Evict stale cache keys nightly']],
  ['Quarterly release retrospective', 'Release practice', 'distilled', 'Retrospective on a quarter of weekly releases: what slowed them down and what to automate next.', ['Trunk-based releases', 'Release train automation', 'Release calendar']],
];

// [title, topic, state, summary, text, related, sys]
const WORKSTREAMS = [
  ['Runner image refresh', 'Developer experience', 'open', 'Move the runner fleet to weekly immutable images and retire in-place patching.', 'Purpose: every runner is replaceable. Status: canary image is running on one runner.', ['Immutable build images', 'Rotate runner images', 'Bump runner base image', 'Evict stale cache keys nightly'], ['CI runners']],
  ['Alert noise reduction', 'Observability', 'open', 'Cut paging noise by moving cause-level alerts to dashboards and merging duplicate rules.', 'Purpose: fewer, better pages. Status: forty percent of duplicate rules merged.', ['Alert on symptoms not causes', 'Drop duplicate paging rules', 'Add disk alert to runners', 'Alert severity levels'], ['Alert router']],
  ['Release train automation', 'Release practice', 'open', 'Automate the Thursday cut-off checklist so the release manager only approves.', 'Purpose: remove manual steps from the train. Status: freeze automation in review.', ['Release train cut-off', 'Automate release branch freeze', 'Publish release calendar feed', 'Quarterly release retrospective'], ['Release pipeline']],
  ['Warehouse cost review', 'Data pipeline', 'done', 'Review of warehouse spend that partitioned the events table and made ingestion retries safe.', 'Purpose: lower storage and scan cost. Status: finished; savings tracked in the quarterly report.', ['Partition the events table', 'Make ingestion retries idempotent', 'Warehouse table naming', 'Warehouse jobs double-run on retry'], ['Data warehouse', 'Ingestion jobs']],
];

// [title, workstream, state, summary, text, related, sys]
const TICKETS = [
  ['PLAT-101 Bump runner base image', 'Runner image refresh', 'open', 'Move the runner image to the newest base release and run the canary on one runner for a day.', 'Objective: current base image. Next: canary results on Friday.', ['Rotate runner images', 'Immutable build images'], ['CI runners']],
  ['PLAT-102 Evict stale cache keys nightly', 'Runner image refresh', 'done', 'Nightly job that removes cache keys not read for thirty days, keeping the cache within quota.', 'Outcome: cache stays under quota; no manual purges for a month.', ['Cache key hygiene', 'Purge one cache key', 'Cache outage post-incident review'], ['Artifact cache']],
  ['PLAT-103 Add disk alert to runners', 'Alert noise reduction', 'open', 'Alert at eighty percent runner disk usage so layer-cache growth is caught before builds fail.', 'Objective: warn before the disk is full. Next: pick the severity.', ['Runner disk fills with layer cache', 'Add an alert'], ['CI runners', 'Alert router']],
  ['REL-201 Automate release branch freeze', 'Release train automation', 'open', 'Replace the manual Thursday freeze with a scheduled pipeline step that locks the release branch.', 'Objective: no manual freeze. Next: review the lock permissions.', ['Release train cut-off', 'Trunk-based releases'], ['Release pipeline']],
  ['REL-202 Publish release calendar feed', 'Release train automation', 'done', 'Publish the release calendar as a subscribable feed so teams see cut-off and freeze days.', 'Outcome: feed live and linked from the calendar reference.', ['Release calendar'], ['Release pipeline']],
  ['OBS-301 Drop duplicate paging rules', 'Alert noise reduction', 'open', 'Merge alert rules that page for the same symptom through two routes and keep the highest severity.', 'Objective: one page per symptom. Next: list the duplicates.', ['Alert on symptoms not causes', 'Alert severity levels'], ['Alert router']],
  ['DATA-401 Partition the events table', 'Warehouse cost review', 'open', 'Partition the raw events table by hour so scans read only the hours a query needs.', 'Objective: cheaper scans. Next: migrate last week as a trial.', ['Warehouse table naming', 'Ingestion jobs'], ['Data warehouse']],
  ['DATA-402 Make ingestion retries idempotent', 'Warehouse cost review', 'done', 'Load each partition into a temp table and swap it in, so a retried ingestion job cannot double count.', 'Outcome: retries are safe; the double-run gotcha is documented.', ['Idempotent job design', 'Warehouse jobs double-run on retry'], ['Ingestion jobs']],
];

const DAILIES = [
  ['2026-12-07', ['Platform design review notes', 'Rotate runner images', 'PLAT-101 Bump runner base image']],
  ['2026-12-08', ['Cache outage post-incident review', 'Purge one cache key', 'OBS-301 Drop duplicate paging rules', 'Release train cut-off']],
];

// ---- Rendering ------------------------------------------------------------------------------

const quote = (value) => {
  if (/["\\\n]/.test(value)) throw new Error(`Demo text must not contain quotes, backslashes or newlines: ${value}`);
  return `"${value}"`;
};
const link = (title) => `[[${title}]]`;
const yamlList = (key, values) => (values.length === 0 ? [] : [`${key}:`, ...values.map((value) => `  - ${quote(value)}`)]);
const unique = (values) => [...new Set(values)];
const dateOf = (offsetDays) => new Date(BASE_DATE + offsetDays * 86400000).toISOString().slice(0, 10);

/** @returns {Map<string, string>} vault-relative path -> note text (LF). */
export function buildDemoNotes({ owner = 'demo' } = {}) {
  const notes = [];
  const add = (note) => notes.push({ systems: [], related: [], extra: [], sections: [], ...note });

  for (const [title, summary] of TOPICS) add({ type: 'topic', folder: 'Maps', title, summary, firstSection: 'Overview', text: summary });
  for (const [title, kind, topic, summary, related] of SYSTEMS) add({ type: 'system', folder: 'Systems', title, summary, topic, related, status: 'active', confidence: 'high', firstSection: 'What it is', text: summary, extra: [`kind: ${quote(kind)}`] });
  for (const [title, kind, topic, summary, lead, members, owns] of TEAMS) {
    add({
      type: 'team', folder: 'Teams', title, summary, topic, related: owns, firstSection: 'Scope', text: summary,
      extra: [`team_kind: ${quote(kind)}`, `lead: ${quote(link(lead))}`, ...yamlList('members', members.map(link)), ...yamlList('owns', owns.map(link))],
      sections: [['Members', members.map(link)], ['Owns', owns.map(link)]],
    });
  }
  for (const [title, team, role, summary, topic, related] of PEOPLE) add({ type: 'person', folder: 'People', title, summary, topic, related: [team, ...related], firstSection: 'Role', text: `${role} on the ${team}.`, extra: [`team: ${quote(link(team))}`, `role: ${quote(role)}`] });
  const knowledge = (type, rows) => {
    for (const [title, topic, status, confidence, systems, related, summary, text] of rows) add({ type, folder: 'Knowledge', title, summary, topic, status, confidence, systems, related, firstSection: { decision: 'Decision', gotcha: 'Symptom', concept: 'Details', reference: 'Content' }[type], text });
  };
  knowledge('decision', DECISIONS);
  knowledge('gotcha', GOTCHAS);
  knowledge('concept', CONCEPTS);
  knowledge('reference', REFERENCES);
  for (const [title, topic, systems, related, summary, steps] of PROCEDURES) {
    add({ type: 'procedure', folder: 'Procedures', title, summary, topic, status: 'active', confidence: 'high', systems, related, firstSection: 'Steps', text: steps.map((step, index) => `${index + 1}. ${step}`).join('\n') });
  }
  for (const [title, topic, status, summary, related] of SOURCES) add({ type: 'source', folder: 'Sources', title, summary, topic, related, firstSection: 'Source', text: summary, extra: [`source_status: ${quote(status)}`] });
  for (const [title, topic, state, summary, text, related, systems] of WORKSTREAMS) add({ type: 'workstream', folder: 'Work', title, summary, topic, related, systems, firstSection: 'Purpose', text, extra: [`state: ${quote(state)}`] });
  for (const [title, workstream, state, summary, text, related, systems] of TICKETS) {
    const topic = WORKSTREAMS.find(([name]) => name === workstream)[1];
    add({ type: 'work-item', folder: 'Work', title, summary, topic, related: [workstream, ...related], systems, firstSection: 'Objective', text, extra: [`state: ${quote(state)}`, `parent: ${quote(link(workstream))}`] });
  }
  for (const [title, entries] of DAILIES) {
    add({ type: 'daily', folder: 'Journal', title, summary: `Daily activity log for ${title}, recording completed work and curation.`, privacy: 'red', firstSection: 'Log', text: entries.map((entry) => `- ${link(entry)}`).join('\n') });
  }

  // Back-links that make hubs and ownership readable without more data: a topic lists its members,
  // a system lists the team that owns it.
  const titles = new Set(notes.map((note) => note.title));
  if (titles.size !== notes.length) throw new Error('Duplicate demo note title');
  // Tickets are linked by their short title ("Bump runner base image") as well as the full one ("PLAT-101 ...").
  const resolve = (name) => (titles.has(name) ? name : [...titles].find((title) => title.endsWith(` ${name}`)) ?? name);
  for (const note of notes) {
    note.related = note.related.map(resolve);
    note.systems = note.systems.map(resolve);
    if (note.type === 'daily') note.text = note.text.replace(/\[\[([^\]]+)\]\]/g, (_, name) => link(resolve(name)));
    if (note.topic) note.topic = resolve(note.topic);
  }
  const byTitle = new Map(notes.map((note) => [note.title, note]));
  for (const note of notes) {
    if (note.type === 'topic') {
      const members = notes.filter((other) => other.topic === note.title).map((other) => other.title);
      const groups = [['Teams and people', ['team', 'person']], ['Systems', ['system']], ['Knowledge and procedures', ['decision', 'gotcha', 'concept', 'reference', 'procedure']], ['Work', ['workstream', 'work-item']], ['Sources', ['source']]];
      note.sections = groups.map(([name, types]) => [name, members.filter((title) => types.includes(byTitle.get(title).type))]).filter(([, list]) => list.length > 0);
      note.sections = note.sections.map(([name, list]) => [name, list.map(link)]);
    }
  }
  for (const team of notes.filter((note) => note.type === 'team')) {
    for (const owned of team.related) byTitle.get(owned).related = unique([...byTitle.get(owned).related, team.title]);
  }

  const files = new Map();
  let counter = 0x2000;
  notes.forEach((note, index) => {
    for (const target of [...note.related, ...note.systems, note.topic].filter(Boolean)) {
      if (!titles.has(target)) throw new Error(`Demo note "${note.title}" links to unknown note "${target}"`);
    }
    if (note.summary.length < 40 || note.summary.length > 200) throw new Error(`Demo summary length ${note.summary.length}: ${note.title}`);
    const id = `01900000-0000-7000-8000-${(counter += 1).toString(16).padStart(12, '0')}`;
    if (!isUuidv7(id)) throw new Error(`Bad demo id ${id}`);
    const updated = dateOf((index * 5) % 37);
    const created = dateOf(((index * 5) % 37) - 14);
    const related = unique(note.related).filter((title) => title !== note.title);
    const lines = [
      '---', `id: ${id}`, `type: ${note.type}`, `summary: ${quote(note.summary)}`, `owner: ${quote(owner)}`, 'origin: cairn-demo',
      'visibility: personal', 'classification: internal', `privacy: ${note.privacy ?? 'orange'}`,
      ...(note.status ? [`status: ${note.status}`] : []), ...(note.confidence ? [`confidence: ${note.confidence}`] : []),
      `created: ${created}`, `updated: ${updated}`,
      ...(note.confidence === 'high' || note.confidence === 'medium' ? [`verified: ${updated}`] : []),
      ...yamlList('topics', note.topic ? [link(note.topic)] : []),
      ...yamlList('systems', note.systems.map(link)),
      ...yamlList('related', related.map(link)),
      ...(note.type === 'topic' || note.type === 'daily' || note.type === 'team' || note.type === 'person' || note.type === 'workstream' || note.type === 'work-item' || note.type === 'source' ? [] : yamlList('sources', [SOURCE_URL])),
      ...note.extra, '---', '',
    ];
    const body = [`# ${note.title}`, '', `## ${note.firstSection}`, '', note.text, ''];
    for (const [name, list] of note.sections) body.push(`## ${name}`, '', ...list.map((item) => `- ${item}`), '');
    if (note.type !== 'daily' && note.type !== 'topic' && (related.length > 0 || note.systems.length > 0)) {
      body.push('## Related', '', ...unique([...note.systems, ...related]).filter((title) => title !== note.title).map((title) => `- ${link(title)}`), '');
    }
    const folder = note.folder;
    files.set(`${folder}/${note.title}.md`, `${lines.join('\n')}${body.join('\n')}`);
  });
  return files;
}
