// What a session taught, found in the words the person typed: a lasting preference, a correction, a decision,
// a trap. Fixed rules in English and French, no model: every proposal names the rule that made it, costs no
// token, and the same messages always give the same list. Nothing here reads a file or writes one
// (core/learn/learn.mjs does); a person decides on each proposal.
import { instructionSignals } from './injection.mjs';
import { findSecretCategory } from './secrets.mjs';
import { fold, isStopword, stem } from './text.mjs';

export const LESSON_KINDS = Object.freeze(['correction', 'preference', 'decision', 'gotcha']);
export const MAX_LESSON = 400;
/** Above either, a message was probably pasted: its words may be someone else's, so none is proposed. */
export const MAX_TYPED = { characters: 1_200, lines: 15 };
const MIN_WORDS = 4;

// `\b` knows ASCII letters only: these two know accents.
const L = '(?<![\\p{L}\\p{N}_])';
const R = '(?![\\p{L}\\p{N}_])';
const word = (source) => new RegExp(`${L}(?:${source})${R}`, 'iu');
const start = (source) => new RegExp(`^(?:(?:ok|okay|so|and|but|also|please|yes|hey|ah|oh|bon|donc|et|mais|aussi|oui|alors|stp|du coup|well)[\\s,:]+)*(?:${source})${R}`, 'iu');

// In order: the first rule that matches names the kind.
const RULES = [
  // What the person had to say again, or put right, with the right way in the same sentence.
  ['correction', 'said-again', word("i (?:already |just )?(?:told|said|asked) (?:you|that|not)|as i said|how many times|je (?:t'|te |vous )(?:l'|le )?ai (?:déjà |deja )?(?:dit|demandé|demande)|je l'ai (?:déjà |deja )?dit|combien de fois|comme je (?:te |t')?(?:l')?ai dit|je répète|je repete")],
  ['correction', 'instead', word("instead of|rather than|not .{2,60}?, (?:but|use|it'?s)|au lieu d[e'u]|plutôt que|plutot que|et (?:pas|non)|pas .{2,50}? mais")],
  ['correction', 'wrong', start("n[oa]h?|no+|nope|wrong|wait|(?:euh )?non|nan|faux|that'?s (?:wrong|incorrect|not (?:right|how|what|it))|c'?est (?:faux|pas \\S+)|you (?:keep|always)|tu (?:continues|oublies|persistes))[\\s,.:!]+(?=.{0,120}(?<![\\p{L}])(?:always|never|use|we|our|should|must|only|project|repo|everywhere|every|all|toujours(?! pas)|jamais|utilise|on|notre|faut|doit|seulement|projet|partout|tous|toutes)")],
  ['correction', 'name', word("(?:it'?s|is|are) (?:called|spelled|named|written)|when i say|quand je dis|(?:ça|ca|il|elle|on) (?:s'appelle|s'écrit|s'ecrit|l'appelle)")],
  // A choice made for more than this task.
  ['decision', 'decided', word("(?:we|i)(?:'ve| have)? (?:decided|agreed|settled|chose|chosen|picked)|decision|we(?:'re| are) (?:not |no longer )?(?:going with|dropping|moving to|sticking with|keeping|staying|freezing|supporting|using|shipping)|(?:no longer|not .{2,40}? any ?more|gets? (?:deleted|removed|dropped)|is getting (?:deleted|removed|dropped)|deprecated|frozen)|(?:let'?s|we'?ll|we will) (?:go with|stick (?:with|to)|standardi[sz]e|drop|keep|stay)|we (?:no longer|don'?t .{2,60}? any ?more)|on (?:a|avait) (?:décidé|decide|choisi|acté|convenu|tranché|validé)|on (?:part|reste|passe) (?:sur|avec|à|en)|on (?:garde|retient|abandonne|laisse tomber|arrête|arrete)|j'ai (?:décidé|decide|choisi|tranché)|je décide|finalement .{4,60}? (?:sera|seront|est|sont|passe|reste)|devien(?:t|nent) (?:obligatoire|optionnel|interdit|le|la)\\S*|(?:validé|décidé|vu) avec|c'est (?:décidé|acté|validé|tranché)|décision|(?:on|nous) (?:ne |n')\\S+ plus")],
  // A lasting way of working.
  ['preference', 'from-now-on', word("from now on|going forward|from here on|in (?:the )?future|every time|each time|whenever|by default|as a rule|désormais|desormais|dorénavant|dorenavant|à partir de maintenant|a partir de maintenant|à l'avenir|a l'avenir|(?:à )?chaque fois|par défaut|par defaut|en règle générale")],
  ['preference', 'always-never', start("(?:(?:you|we|i) (?:should |must |have to |need to |want you to )?|make sure (?:you |to )?|do |be sure to )?(?:always|never|only ever)|don'?t ever|never ever|toujours|jamais|ne .{2,40}? jamais|n'.{2,40}? jamais")],
  ['preference', 'always-never', word("(?:you|we|i|to) (?:should |must |want you to )?(?:always|never)|(?:tu|on|vous|je|il faut|faut|doit|dois|veux|que tu) .{0,40}?(?:toujours(?! pas)|jamais|systématiquement|systematiquement)|plus jamais"), new RegExp(`(?:^|[,:.]\\s*)\\p{L}{3,}(?:e|es|ez|s)(?:-\\p{L}+)* (?:toujours(?! pas)|jamais|systématiquement)${R}`, 'iu')],
  ['preference', 'prefer', word("i(?:'d)? (?:really |much )?(?:prefer|rather|hate|dislike)|i (?:don'?t|do not|never) (?:want|like|need) (?:you|any|to|the|it|when|emojis?|comments?)|i like (?:it|my|when|to)|i'?m (?:a )?(?:new to|beginner|colou?r ?blind|not (?:a|an|very))|(?:in|for) (?:any|all|every|my) .{2,40}?:|keep (?:your|my|the) (?:answers?|repl(?:y|ies)|messages?|summar(?:y|ies)|explanations?|code|comments?)|explain (?:things|it all|everything)|moi j'?\\s?aime|(?:dans|pour) (?:mes|tous mes|toutes mes|tes|la doc)|(?:garde|fais|écris) (?:tes|des) (?:réponses|messages|résumés|explications)|j'?e? ?suis (?:débutant|nul|daltonien|pas (?:un|très))|quand on parle de|je préfère|je prefere|je préférerais|j'aime (?:pas|mieux|bien)|je n'aime pas|je (?:ne )?veux (?:pas|plus|jamais)|je déteste|je supporte pas|ça m'énerve")],
  ['preference', 'stop', start("(?:please )?(?:stop|quit|avoid) \\p{L}+|(?:arrête|arrete|évite|evite|cesse)(?:z)? (?:de|d'|les|le|la)")],
  ['preference', 'remember', word("remember (?:that|to|:)|keep (?:(?:that|this|it) )?in mind|don'?t forget (?:that|to)|make it a rule|rule|n'oublie (?:pas|jamais)|oublie pas|retiens|souviens-toi|garde en tête|pense (?:bien )?à|règle|note (?:bien )?que")],
  // How things work here, and what bites.
  ['gotcha', 'warning', word("careful|watch out|beware|gotcha|heads[- ]up|the (?:trick|catch|trap|problem|reason) (?:is|was|here)|turns out|learned (?:that |it )?the hard way|spent (?:the |all |hours|days|my |\\d).{0,60}?|found out (?:why|that)|j'ai (?:compris|trouvé) pourquoi|j'ai passé .{2,40}? (?:à|dessus|sur)|attention|fais gaffe|fais attention|méfie-toi|mefie-toi|piège|piege|l'astuce|le (?:truc|problème|souci) c'est|en fait c'(?:est|était)")],
  ['gotcha', 'only-when', word("only works? (?:if|when|with|on|from)|(?:doesn'?t|does not|won'?t|will not|can'?t|cannot) (?:work|run|build|start|load|handle|support) .{0,30}?(?:on|with|if|when|unless|without|because|from)|(?:breaks?|fails?|crash(?:es)?|times? out|hangs?) (?:if|when|on|with|unless|because|every)|works? .{2,40}? but not|(?:passe|passent|marche|marchent|tourne|tournent) .{2,40}? mais (?:pas|jamais)|(?:ça|ca|il|elle|ne) (?:ne )?(?:marche|fonctionne|passe|tourne) (?:que|pas) (?:si|quand|avec|sur|sans|en|dans|depuis)|(?:plante|casse|échoue|echoue|foire|bloque)(?:nt)? (?:si|quand|dès|des|sur|avec|sans|en)")],
  ['gotcha', 'or-else', word("otherwise|or (?:else|it (?:will|breaks|fails|won'?t))|sinon|sans quoi|(?:every|all) .{2,60}? (?:must|needs?|have|has|should) (?:to )?(?:be|stay|go|use)|(?:doit|doivent) (?:rester|être|passer|toujours)|(?:must|has to|needs? to|have to) .{2,80}? (?:before|after|first)|(?:il faut|faut|doit|doivent) .{2,80}? (?:avant|après|d'abord)")],
  ['decision', 'we-use', word("we (?:use|only use|deploy|write|keep|store|target|support|run) .{3,}|our .{2,40}? (?:is|are|\\p{L}+s)|(?:this|the) (?:project|repo|codebase|app|service) (?:is|runs|uses) (?:on |in |with )?|(?:le|ce) (?:projet|repo|dépôt|code) (?:est|tourne|utilise|vit) (?:en|sur|avec|dans)?|partout dans|everywhere in|on (?:utilise|écrit|deploie|déploie|stocke|garde|n'utilise|fait|met) .{3,}|(?:notre|nos) .{2,40}? (?:est|sont|utilise|passe|vit|va)")],
];

// About this task, this file, this moment: true today, noise tomorrow.
const PASSING = word("(?:just )?(?:this|for) (?:time|once|now|one)|for the moment|right now|at the moment|today|tonight|tomorrow|this (?:morning|afternoon|week)|temporar(?:y|ily)|for this (?:\\p{L}+ ?){1,2}|in this (?:file|pr|branch|commit|case|function|test|page|message|session)|(?:the|that|this) (?:last|previous|next) (?:one|commit|message|step|change)|cette fois|pour (?:l'instant|le moment|cette)|ce coup[- ]ci|aujourd'hui|ce (?:soir|matin)|demain|temporaire(?:ment)?|provisoire(?:ment)?|en ce moment|là maintenant|tout de suite|(?:ce|cet|cette|ces) (?:fichier|fonction|pr|branche|bouton|page|commit|ligne|message|test|section|fois|cas|écran|session|erreur)s?|(?:this|that|these|those) (?:file|function|pr|branch|button|page|commit|line|message|test|section|screen|error|warning|thing)s?");
// What someone did or saw once, or another person's words.
const TOLD = word("i (?:never|always) (?:got|get|saw|had|received|\\p{L}+ed)|(?:wrote|says|said|écrit|dit) ['\"«“]|i(?:'ve)? decided to (?:take|go|leave|stop)|on vacation|en vacances");
const UNSURE = word("maybe|perhaps|i (?:think|guess|wonder|suppose)|not sure|might|what if|peut[- ]être|je (?:crois|pense|me demande|suppose|sais pas)|j'imagine|et si|pas sûr|on dirait");
const ASKING = /\?\s*$|^(?:can|could|would|will|do|does|did|is|are|what|why|how|when|where|which|who|should)\s(?:you|we|i|it|the|that|this|there)\b|^(?:est-ce|peux-tu|tu peux|pourrais-tu|pourquoi|comment|quand|où|quel(?:le)?s?|c'est quoi|qu'est-ce)/i;
// A change asked for once ("put the title in blue, not red") reads like a correction and is not one.
const ONE_OFF = /^(?:please |stp )?(?:mets?|change|remplace|déplace|deplace|renomme|ajoute|enlève|enleve|put|replace|move|rename|add|remove|make the|set the)\b/i;
const FOLLOWS = /^(?:because|otherwise|or else|since|it (?:breaks|fails)|car|parce qu|sinon|sans quoi|(?:every|all) .{2,60}? (?:must|needs?|have|has|should) (?:to )?(?:be|stay|go|use)|(?:doit|doivent) (?:rester|être|passer|toujours)|ça (?:casse|plante))/i;

/** A message as the sentences the person wrote: no code, no quoted line, no list mark. */
function sentences(text) {
  const plain = text.replace(/^(```|~~~)[\s\S]*?(?:^\1\s*$|(?![\s\S]))/gm, '\n').split('\n').filter((line) => !/^\s*>/.test(line)).join('\n');
  const parts = plain.split(/\n+|(?<=[.!?…])\s+(?=\S)/).map((part) => part.replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '').trim()).filter(Boolean);
  // "Never force-push. Otherwise the others lose their work." is one lesson.
  return parts.reduce((out, part) => {
    if (out.length && FOLLOWS.test(part) && out.at(-1).length + part.length < MAX_LESSON) out[out.length - 1] += ` ${part}`;
    else out.push(part);
    return out;
  }, []);
}

const pasted = (text) => text.length > MAX_TYPED.characters || text.split('\n').length > MAX_TYPED.lines;

/** The kind of lesson one sentence holds and the rule that says so, or null. */
export function lessonOf(sentence) {
  const text = sentence.replaceAll('’', "'").trim();
  if (text.length > MAX_LESSON || text.split(/\s+/).length < MIN_WORDS || ASKING.test(text) || PASSING.test(text) || UNSURE.test(text) || TOLD.test(text)) return null;
  for (const [kind, rule, ...patterns] of RULES) if (patterns.some((pattern) => pattern.test(text)) && !((rule === 'instead' || rule === 'from-now-on') && ONE_OFF.test(text))) return { kind, rule };
  return null;
}

/**
 * The lessons in one typed message.
 * @returns {{ lessons: { kind: string, rule: string, text: string }[], skipped: null|'secret'|'pasted'|'instructions' }}
 */
export function lessonsIn(message) {
  const text = String(message ?? '').trim();
  if (!text) return { lessons: [], skipped: null };
  const lessons = sentences(text).map((sentence) => ({ ...lessonOf(sentence), text: sentence })).filter(({ kind }) => kind);
  if (!lessons.length) return { lessons, skipped: null };
  if (findSecretCategory(text)) return { lessons: [], skipped: 'secret' };
  if (pasted(text)) return { lessons: [], skipped: 'pasted' };
  if (instructionSignals(text).length) return { lessons: [], skipped: 'instructions' };
  return { lessons, skipped: null };
}

/** The words that make two sentences the same lesson, however they are put. */
export function lessonWords(text) {
  return new Set((fold(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter((item) => item.length > 1 && !isStopword(item)).map(stem));
}

/** Same lesson: at least 60 % of their words in common, or the shorter one held almost whole by the other. */
export function sameLesson(left, right) {
  if (!left.size || !right.size) return false;
  let shared = 0;
  for (const item of left) if (right.has(item)) shared += 1;
  const smaller = Math.min(left.size, right.size);
  return shared / (left.size + right.size - shared) >= 0.6 || (smaller >= 3 && shared / smaller >= 0.85);
}
