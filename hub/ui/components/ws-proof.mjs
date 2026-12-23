// Proof of done in a Workspace conversation: under the agent's last words of a turn, what it said set against
// what the session shows (lib/proof.mjs). One line, in words: Proved, Not verified or Contradicted, with the
// reason; open, every claim with the agent's own sentence. A verdict is never a colour alone.
import { html, useMemo, useState } from '../vendor/preact-htm.mjs';
import { PROOF_LIMITS, VERDICT_WORDS, turnProof } from '../lib/proof.mjs';
import { plural } from '../lib/format.mjs';
import { Icon, Waymark } from './icons.mjs';

const WAYMARK = { proved: 'ok', unverified: 'check', contradicted: 'problem' };
const ORDER = { contradicted: 0, unverified: 1, proved: 2 };

/** The proofs of the finished turns of a session: Map(turn -> proof). Worked out again only when a turn ends. */
export function useProofs(state) {
  const turn = state?.turn ?? 0;
  const open = Boolean(state?.turnOpen);
  return useMemo(() => {
    const proofs = new Map();
    if (!state || !Array.isArray(state.items)) return proofs;
    for (let n = 1; n <= turn; n += 1) { const proof = turnProof(state, n); if (proof) proofs.set(n, proof); }
    return proofs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.id, turn, open, open ? 0 : state?.lastSeq]);
}

const turnOf = (block) => block.item?.turn ?? block.items?.at(-1)?.turn ?? null;

/** The conversation's blocks with a `{ type: 'proof', proof }` block after the last block of each proved turn. */
export function withProofs(blocks, proofs) {
  if (!proofs.size) return blocks;
  const last = new Map();
  blocks.forEach((block, at) => { const turn = turnOf(block); if (turn !== null) last.set(turn, at); });
  const out = [];
  blocks.forEach((block, at) => {
    out.push(block);
    const turn = turnOf(block);
    if (turn !== null && last.get(turn) === at && proofs.has(turn)) out.push({ type: 'proof', id: `proof-${turn}`, proof: proofs.get(turn) });
  });
  return out;
}

/** A reason as text, its commands in code type. */
function Told({ text }) {
  return String(text ?? '').split('`').map((part, at) => (at % 2 ? html`<code key=${at}>${part}</code>` : part));
}

/** What a proof says in one line: the claim that decides the verdict, and why. */
function gist(proof) {
  const worst = [...proof.claims].sort((a, b) => ORDER[a.verdict] - ORDER[b.verdict])[0];
  return { label: worst.label, reason: worst.reason };
}

/** <ProofCard proof /> one finished turn. Closed: the verdict and its reason; a contradiction opens by itself. */
export function ProofCard({ proof, openAll = false }) {
  const [byHand, setByHand] = useState(null);
  const open = byHand ?? (openAll || proof.verdict === 'contradicted');
  const { label, reason } = gist(proof);
  const claims = [...proof.claims].sort((a, b) => ORDER[a.verdict] - ORDER[b.verdict]);
  const id = `wsp-${proof.turn}`;
  return html`<li class="wsp" data-verdict=${proof.verdict} aria-label=${`What the agent said, checked: ${VERDICT_WORDS[proof.verdict]}`}>
    <button type="button" class="wsp-head" aria-expanded=${String(open)} aria-controls=${id} onClick=${() => setByHand(!open)}>
      <${Waymark} kind=${WAYMARK[proof.verdict]} size=${14} />
      <span class="wsp-verdict">${VERDICT_WORDS[proof.verdict]}</span>
      ${open
        ? html`<span class="wsp-gist">What the agent said at the end of this turn, set against what this session shows.</span>`
        : html`<span class="wsp-gist"><span class="wsp-gist-label">${label}.</span> <${Told} text=${reason} /></span>`}
      ${proof.claims.length > 1 ? html`<span class="wsp-count">${plural(proof.claims.length, 'claim')}</span>` : null}
      <${Icon} name=${open ? 'chevronDown' : 'chevronRight'} size=${14} />
    </button>
    ${open ? html`<div class="wsp-body" id=${id}>
      <ul class="wsp-claims">
        ${claims.map((claim) => html`<li key=${claim.kind} class="wsp-claim" data-verdict=${claim.verdict}>
          <p class="wsp-claim-head"><${Waymark} kind=${WAYMARK[claim.verdict]} size=${12} /><strong>${claim.label}</strong><span class="wsp-tag">${VERDICT_WORDS[claim.verdict]}</span></p>
          <p class="wsp-quote"><span class="sr-only">The agent wrote: </span>“${claim.quote}”</p>
          <p class="wsp-reason"><${Told} text=${claim.reason} /></p>
        </li>`)}
      </ul>
      <details class="wsp-limits">
        <summary>What Cairn can and cannot see</summary>
        <ul>${PROOF_LIMITS.map((line, at) => html`<li key=${at}>${line}</li>`)}</ul>
      </details>
    </div>` : null}
  </li>`;
}

/** <ProofMark proof /> on a session row: the verdict of its last finished turn, shown only when it is not proved. */
export function ProofMark({ proof }) {
  if (!proof || proof.verdict === 'proved' || !VERDICT_WORDS[proof.verdict]) return null;
  return html`<span class="ws-row-proof" data-verdict=${proof.verdict} title=${proof.text}><${Waymark} kind=${WAYMARK[proof.verdict]} size=${12} />Last answer ${VERDICT_WORDS[proof.verdict].toLowerCase()}</span>`;
}
