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
// People type fast: accents go missing, so rules and messages are compared without them.
const bare = (text) => text.normalize('NFD').replace(/\p{M}/gu, '');
const word = (source) => new RegExp(`${L}(?:${bare(source)})${R}`, 'iu');
const start = (source) => new RegExp(`^(?:(?:ok|okay|so|and|but|also|please|yes|hey|ah|oh|bon|donc|et|mais|aussi|oui|alors|stp|du coup|well)[\\s,:]+)*(?:${bare(source)})${R}`, 'iu');

// The person themselves, and those they answer to: what these want holds for more than one message.
const WHO = 'boss|manager|client|customer|teacher|professor|supervisor|editor|legal|board|team|audience|readers?|students?|clients|customers|journal|bank|school|vendor|supplier|publisher|landlord|accountant';
const QUI = 'client|chef|cheffe|patronne?|prof|fac|école|boîte|équipe|directeur|directrice|direction|compta|public|lecteurs|élèves|clients|juridique|éditeur|éditrice|revue|journal|banque|fournisseur|mairie|asso|association|assurance|comptable';
const DOING = 'edit|change|write|fix|review|refactor|touch|add|generate|translate|send|summari[sz]e|answer|reply|explain|code|rename|delete|commit|push|proofread|correct|draft|format';
const FAIS = 'modif|écri|corrig|répond|expliqu|utilis|ajout|chang|cré|génèr|tradui|résum|touch|propos|cod|refactor|supprim|renomm|relis|rédig|commit|lanc|effac|livr|envo|pouss|cherch';

// In order: the first rule that matches names the kind.
const RULES = [
  // What the person had to say again, or put right, with the right way in the same sentence.
  ['correction', 'said-again', word("i (?:already |just )?(?:told|said|asked) (?:you|that|not)|as i said|how many times|je (?:t'|te |vous )(?:l'|le )?ai (?:déjà |deja )?(?:dit|demandé|demande)|je l'ai (?:déjà |deja )?dit|combien de fois|comme je (?:te |t')?(?:l')?ai dit|je répète|je repete")],
  ['correction', 'instead', word("instead of|rather than|not .{2,60}?, (?:but|use|it'?s)|au lieu d[e'u]|plutôt que|plutot que|et (?:pas|non)|pas .{2,50}? mais|(?:is|are|it's|returns?|comes?|lives?|give me|use) .{2,60}?,? not (?!sure|working|yet|the case|good|bad|really|enough|only|just|that|found|loading)\\p{L}+|you keep \\p{L}+ing|tu (?:continues à|n'arrêtes pas de|oublies (?:toujours|encore))")],
  ['correction', 'wrong', start("n[oa]h?|no+|nope|wrong|wait|(?:euh )?non|nan|faux|that'?s (?:wrong|incorrect|not (?:right|how|what|it))|c'?est (?:faux|pas \\S+)|you (?:keep|always)|tu (?:continues|oublies|persistes))[\\s,.:!]+(?=.{0,120}(?<![\\p{L}])(?:always|never|use|we|our|should|must|only|project|repo|everywhere|every|all|toujours(?! pas)|jamais|utilise|on|notre|faut|doit|seulement|projet|partout|tous|toutes)")],
  ['correction', 'name', word("(?:it'?s|is|are) (?:called|spelled|named|written)|when i say|quand je dis|when i (?:mention|talk about)|quand je parle (?:de|du|d')|(?:ça|il|elle|on) (?:s'appelle|s'écrit|l'appelle)")],
  // A choice made for more than this task.
  ['decision', 'decided', word("(?:we|i)(?:'ve| have)? (?:decided|agreed|settled|chose|chosen|picked)|decision|we(?:'re| are) (?:not |no longer )?(?:going with|dropping|moving to|sticking with|keeping|staying|freezing|supporting|using|shipping)|(?:no longer|not .{2,40}? any ?more|gets? (?:deleted|removed|dropped)|is getting (?:deleted|removed|dropped)|deprecated|frozen)|we (?:went with|dropped|ditched|switched to|moved to|standardi[sz]ed)|for good|pour de bon|on l'a (?:viré|remplacé|abandonné)e?|(?:let'?s|we'?ll|we will) (?:go with|stick (?:with|to)|standardi[sz]e|drop|keep|stay)|we (?:no longer|don'?t .{2,60}? any ?more)|on (?:a|avait) (?:décidé|decide|choisi|acté|convenu|tranché|validé)|on (?:part|reste|passe) (?:sur|avec|à|en)|on (?:garde|retient|abandonne|laisse tomber|arrête|arrete)|j'ai (?:décidé|decide|choisi|tranché)|je décide|finalement .{4,60}? (?:sera|seront|est|sont|passe|reste)|devien(?:t|nent) (?:obligatoire|optionnel|interdit|le|la)\\S*|(?:validé|décidé|vu) avec|c'est (?:décidé|acté|validé|tranché)|décision|(?:on|nous) (?:ne |n')\\S+ plus")],
  // A lasting way of working.
  ['preference', 'from-now-on', word("from now on|going forward|from here on|in (?:the )?future|every time|each time|whenever|by default|as a rule|désormais|desormais|dorénavant|dorenavant|à partir de maintenant|a partir de maintenant|à l'avenir|a l'avenir|(?:à )?chaque fois|par défaut|par defaut|en règle générale")],
  ['preference', 'always-never', start("(?:(?:you|we|i) (?:should |must |have to |need to |want you to )?|make sure (?:you |to )?|do |be sure to )?(?:always|never|only ever)|don'?t ever|never ever|toujours(?! (?:pas|rien|aucun|le même|la même|les mêmes|en |au |un |une |ce ))|jamais(?! (?:vu|eu|lu|entendu|deux|su|fait|réussi|compris|content))|ne .{2,40}? jamais|n'.{2,40}? jamais")],
  ['preference', 'always-never', word("(?:you|we|i|to) (?:should |must |want you to )?(?:always|never)|(?:tu|on|vous|je|il faut|faut|doit|dois|veux|que tu) .{0,40}?(?:toujours(?! pas)|jamais|systématiquement|systematiquement)|(?:is|are) always (?:the|in|at|on|under|a)|c'est toujours (?:hors|sur|dans|le|la|les|au)(?! (?:même|panne|cas|bazar))"), new RegExp(`(?:^|[,:.]\\s*)\\p{L}{3,}(?:e|es|ez|s)(?:-\\p{L}+)* (?:toujours(?! (?:pas|le |la |les |en |au |un ))|jamais|systématiquement)${R}`, 'iu')],
  ['preference', 'prefer', word("i(?:'d)? (?:really |much )?(?:prefer|rather|hate|dislike)|i (?:don'?t|do not|never) (?:want|like|need) (?:you|any|to|the|it|when|emojis?|comments?)|i like (?:it|my|when|to)|i'?m (?:a )?(?:new to|beginner|colou?r ?blind|not (?:a|an|very))|(?:in|for) (?:any|all|every|my) .{2,40}?:|keep (?:your|my|the) (?:answers?|repl(?:y|ies)|messages?|summar(?:y|ies)|explanations?|code|comments?)|explain (?:things|it all|everything)|moi j'?\\s?aime|(?:dans|pour) (?:mes|tous mes|toutes mes|tes|la doc)|(?:garde|fais|écris) (?:tes|des) (?:réponses|messages|résumés|explications)|j'?e? ?suis (?:débutant|nul|daltonien|pas (?:un|très))|quand on parle de|je préfère|je prefere|je préférerais|j'aime (?:pas|mieux|bien (?:quand|que))|je n'aime pas|je (?:ne )?veux (?:pas|plus|jamais)|je déteste|je supporte pas|ça m'énerve")],
  ['preference', 'stop', start("(?:please )?(?:stop|quit|avoid) \\p{L}+|(?:arrête|évite|cesse)(?:z)? (?:de|d'|les|le|la)|(?:don't|do not) (?:use|push|add|commit|edit|rewrite|write|put|send|create|invent|assume|suggest|propose|install|run|make up) (?!(?:it|that|this|anything (?:else|yet))(?![\\p{L}]))\\p{L}+|no (?:more )?\\p{L}+(?: \\p{L}+)? (?:longer|without|in|on|before|unless)|no more \\p{L}+s|(?:ne |n')?(?:me |m')?\\p{L}{3,}(?:e|es|ez|s) (?:pas|plus|jamais) (?:(?:de |d')(?!ce)\\p{L}+|directement)|pas (?:de |d')(?!ce|souci|problème|bol|chance|nouvelle|réponse|panique)\\p{L}+ .{3,}|ne \\p{L}+ (?:plus|pas) (?:de |d')\\p{L}+|(?:please )?(?:leave|keep) my \\p{L}+")],
  ['preference', 'remember', word("remember (?:that|to|:)|keep (?:(?:that|this|it) )?in mind|don'?t forget (?:that|to)|make it a rule|rule|n'oublie (?:pas|jamais) qu[e']|oublie pas qu[e']|retiens|souviens-toi|garde en tête|(?:c'est|une|la) règle|règle (?:d'or|numéro|:)|note (?:bien )?que")],
  // How to work with this person, said without "always": their style, the moment it applies to, who it is for.
  ['preference', 'style', word("(?:short|brief|concise|plain|simple) (?:sentences|answers|replies|words|explanations)|(?:be|stay) (?:brief|concise|blunt|direct)|(?:fais|réponds|répondez|écris) (?:court|simple)|sois (?:bref|concis|direct)|réponses? courtes?|phrases? courtes?|(?:answer|reply|respond|write)(?: to)?(?: me)? in (?:english|french|spanish|german)|réponds(?:-moi)? en (?:français|anglais)|je (?:vouvoie|tutoie)|(?:camel|snake|kebab|pascal)[ _-]?case|(?:british|american) (?:english|spelling)|\\d+ (?:lines?|words?|sentences?|bullets?|lignes|mots|phrases) (?:max|maximum|at most|tops)|(?:unless|until) i (?:ask|say|tell)|sauf si je (?:te |le )?(?:demande|dis)|(?:one|1) (?:step|thing|question|change) at a time|une? (?:étape|chose|question|truc) (?:à|par) (?:la fois|coup)|je signe")],
  ['preference', 'about-me', word("my (?:voice|style|tone|english|level|writing|native language) (?:is|are|isn't)|je débute|i(?:'m| am) (?:just |still )?(?:learning|starting (?:out|with))|i use (?:them|it|those|these|this) (?:as|for|to)|i read .{2,30}? on my (?:phone|tablet)|je (?:lis|bosse|travaille) (?:sur|en|avec|à)")],
  ['preference', 'who-wants', word(`(?:my|our|the|this) (?:${WHO}) (?:always |really )?(?:hates?|likes?|prefers?|insists?|requires?|refuses?|can'?t|won'?t|only|wants? (?:every|all|each|no|only))|(?:he|she|they) (?:always )?(?:hates?|insists?|wants? (?:every|all|each|no|only))|(?:mon|ma|mes|le|la|les|notre|nos|ce|cette) (?:${QUI})s? .{0,25}?(?:déteste|aime|impose|exige|refuse|préfère|veu(?:t|lent) (?:que|tous|toutes|chaque|pas|plus))\\p{L}*`)],
  ['preference', 'each-time', word(`(?:when|if|before|after) (?:you|u) (?:${DOING})(?: .{2,80})?|when i (?:ask|say|paste|send|give|write|tell)|before (?:telling|saying|pushing|committing|merging|running|touching|changing|suggesting|proposing|deleting|editing|you (?:say|tell))|you (?:don't|do not) need to ask|just ask (?:me )?(?:before|if)|(?:quand|si|dès que|lorsque|avant que) (?:tu|vous) (?:me |m'|l'|les? |la )?(?:${FAIS})\\p{L}*|quand je (?:te |t')?(?:demande|dis|donne|colle|envoie|écris)|avant (?:de |d')(?:me |m')?(?:dire|merger|${FAIS}\\p{L}*)|(?:sans que je|tant que je n'ai pas) \\p{L}+|tu (?:demandes?|attends?) (?:seulement|que|toujours|avant)`)],
  ['preference', 'for-all', word("(?:for|in) (?:anything|everything|all|any|every|each) .{2,60}?(?:i want|use|keep|make|put|add|no )|for (?:emails?|reports?|slides|docs|commits?|tests|invoices) .{2,40}?(?:keep|use|make|i want|no )|(?:pour|dans|sur) (?:tous|toutes|chaque|les) .{2,50}?(?:je veux|mets|utilise|prends|garde|fais|il faut|faut|pas de)|pour moi .{2,40}? c'est")],
  // How things work here, and what bites.
  ['gotcha', 'warning', word("careful|watch out|beware|gotcha|heads[- ]up|the (?:trick|catch|trap|problem|reason) (?:is|was|here)|turns out|learned (?:that |it )?the hard way|spent (?:the |all |hours|days|my |\\d).{0,60}?|found out (?:why|that)|j'ai (?:compris|trouvé) pourquoi|j'ai passé .{2,40}? (?:à|dessus|sur)|attention|fais gaffe|fais attention|méfie-toi|mefie-toi|piège|piege|l'astuce|le (?:truc|problème|souci) c'est|en fait c'(?:est|était)|(?:not|pas) (?:a|un) bug|(?:is|are) normal|c'est (?:normal|voulu|fait exprès)|by design|on purpose|don'?t trust|(?:fais|faites) pas confiance|te fie pas|inutile de|no point (?:in )?\\p{L}+ing|lesson learn(?:ed|t)|leçon retenue|off[- ]limits|already included|déjà (?:inclus|compris)\\p{L}*")],
  ['gotcha', 'overwritten', word("(?:gets?|is|are|be) (?:just )?(?:wiped|overwritten|regenerated|auto-?generated|generated|reset|purged) (?:by|every|each|at|on)|(?:est|sont|sera|seront) (?:écrasé|généré|régénéré|effacé|vidé|purgé|réinitialisé)\\p{L}* (?:par|chaque|tous|toutes|à)|(?:don'?t|do not|never) touch|(?:y |n'y )?touch(?:e|es|ez) (?:pas|jamais|plus)|hands off")],
  ['gotcha', 'so-dont', word("so (?:please )?(?:don'?t|do not|never|always|keep|use|avoid|stick|give me .{3,40}? not|anything|nothing|you (?:have|need) to)|if you .{3,70}? (?:you|we|i) (?:will |'ll )?lose|(?:donc|du coup) pas de|(?:donc|du coup) (?:il )?(?:ne |n')?(?:faut|touche|utilise|évite|mets|lance|faites|fais|planifie)|(?:is|are|est|sont) (?:dead|obsolete|deprecated|mort\\p{L}*|obsolète\\p{L}*),? .{0,15}?(?:use|faut|utilise|prends|passe)|going away|(?:faut|il faut) (?:rien|jamais|surtout pas)")],
  ['gotcha', 'only-when', word("only (?:rebuilds?|runs?|accepts?|reads?|opens?|supports?|takes?|syncs?) (?:on|in|at|from|if|when|\\p{L}+)|(?:rebuilds?|runs?|opens?|syncs?|closes?|updates?) only (?:on|in|at|from|if|when)|only here|n'(?:accepte|ouvre) (?:que|qu')|ne (?:prend|lit|supporte|comprend|gère) (?:que|qu')|only works? (?:if|when|with|on|from)|(?:doesn'?t|does not|won'?t|will not|can'?t|cannot) (?:work|run|build|start|load|handle|support) .{0,30}?(?:on|with|if|when|unless|without|because|from)|(?:breaks?|fails?|crash(?:es)?|times? out|hangs?) (?:if|when|on|with|unless|because|every)|works? .{2,40}? but not|(?:passe|passent|marche|marchent|tourne|tournent) .{2,40}? mais (?:pas|jamais)|(?:ça|ca|il|elle|ne) (?:ne )?(?:marche|fonctionne|passe|tourne) (?:que|pas) (?:si|quand|avec|sur|sans|en|dans|depuis)|(?:plante|casse|échoue|echoue|foire|bloque)(?:nt)? (?:si|quand|dès|des|sur|avec|sans|en)")],
  ['gotcha', 'or-else', word("otherwise|or (?:else|it (?:will|breaks|fails|won'?t))|sinon|sans quoi|(?:every|all) .{2,60}? (?:must|needs?|have|has|should) (?:to )?(?:be|stay|go|use)|(?:doit|doivent) (?:rester|être|passer|toujours)|(?:tout|toute|tous|toutes|chaque) .{3,60}? (?:doit|doivent|passe(?:nt)? par|va(?:is)? dans|vont dans)|doi(?:t|vent) .{2,60}? chaque|on doit (?:supporter|garder|rester)|faut que (?:les|tous|toutes|tout|chaque) .{4,}|(?:must|has to|needs?(?: to)?|have to) .{2,80}? (?:before|after|first|or (?:the|it|you|we|i|they|else))|(?:il faut|faut|doit|doivent) .{2,80}? (?:avant|après|d'abord)")],
  ['decision', 'we-use', word("we (?:use|only use|deploy|write|keep|store|target|support|run) .{3,}|our .{2,40}? (?:is|are|\\p{L}+s)|(?:this|the) (?:project|repo|codebase|app|service|site) (?:uses|runs on|runs in|is (?:written |built )?(?:in|on|with)|is (?:pnpm|npm|yarn|bun|node|python|typescript|rust|go|php|java|ruby|django|rails)) ?|(?:le|ce) (?:projet|repo|dépôt|code) (?:est|tourne|utilise|vit) (?:en|sur|avec|dans)?|partout dans|everywhere in|on (?:utilise|écrit|déploie|stocke|garde|n'utilise|met) .{3,}|on fait (?!comme|ça|le point|une pause|un essai).{3,}|(?:notre|nos) .{2,40}? (?:est|sont|utilise|passe|vit|va)|(?:nobody|everyone|no one|we all) here|ici,? on|we're an? (?!bit|little|week|day|few)|(?:are|is|sont|est|returns?|en|in) (?:utc|gmt|cents|centimes|metric|utf-?8|latin1)|(?:tests?|files?|docs?|configs?|scripts?|assets?) lives? (?:in|next|under|at|with)|(?:vivent|se trouvent|sont rangée?s) (?:dans|à côté|sous)|(?:closed|open|off) (?:on )?\\p{L}+days|(?:fermée?s?|ouverte?s?) (?:le|les) \\p{L}+|je (?:ne )?(?:travaille|bosse) pas (?:le|les)|chez (?:nous|moi|eux|ce \\p{L}+|cette \\p{L}+)|(?:c'est comme ça|voilà comment) qu?'?on|that'?s how (?:we|i)|on \\p{L}+ d'abord|(?:titres?|noms?|branches?|messages?|fichiers?|titles?|names?|branches|files?) .{0,30}?(?:commence|finit|finissent|starts?|begins?|ends?)(?:nt)? (?:par|with|by|in)|n'(?:a|ont) pas (?:le )?droit|(?:not|aren't|isn't) allowed to|(?:that's|it's) the call we|(?:est|sont) interdite?s?")],
];

// About this task, this file, this moment: true today, noise tomorrow.
const PASSING = word("(?:just )?(?:this|for) (?:time|once|now|one)|for the moment|right now|at the moment|today|tonight|tomorrow|this (?:morning|afternoon|week)|temporar(?:y|ily)|for this (?:\\p{L}+ ?){1,2}|in this (?:file|pr|branch|commit|case|function|test|page|message|session)|(?:the|that|this) (?:last|previous|next) (?:one|commit|message|step|change)|cette fois|pour (?:l'instant|le moment|cette)|ce coup[- ]ci|aujourd'hui|ce (?:soir|matin)|demain|temporaire(?:ment)?|provisoire(?:ment)?|en ce moment|là maintenant|tout de suite|(?:ce|cet|cette|ces) (?:fichier|fonction|pr|branche|bouton|page|commit|ligne|message|test|section|fois|cas|écran|session|erreur)s?|(?:by|on|until|before|this|next) (?:mon|tues|wednes|thurs|fri|satur|sun)day(?!s)|(?:à|a|d'ici|pour|jusqu'à|avant|ce|de) (?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?! soirs)|(?:la )?ligne \\d+|line \\d+|(?:avant|before|by|à|at) \\d{1,2} ?(?:h|pm|am|heures)\\d*|dans (?:une|deux|\\d+) (?:heures?|minutes?|min)|in (?:an|\\d+) (?:hours?|minutes?|min)|(?:first|second|third|\\d+(?:th|nd|rd|e|ème)) time|(?:deux|trois|quatre|\\d+) fois que|(?:pas|plus) dispo\\p{L}*|(?:this|that|these|those) (?:file|function|pr|branch|button|page|commit|line|message|test|section|screen|error|warning|thing)s?");
// What someone did or saw once, or another person's words.
const TOLD = word("never ?mind|i (?:always|keep|never) (?:forget|remember|know|manage)|j'oublie toujours|careful,? (?:you're|i'm|it's)|attention,? (?:je|j'|gros|grosse|c'est (?:chaud|long|gros|urgent))|(?:que je|i'm) (?:t'envoie|sending)|je préfère attendre|i'd rather wait|pas de (?:ce|cet|cette|ces)|(?:sur|on) (?:mon|my) \\p{L}+ (?:mais|but) (?:pas|not)|stack ?trace|(?:logs?|erreur|error|trace) (?:below|ci-dessous|attached)|(?:collègue|pote|colleague|friend|prof|teacher) (?:me )?(?:dit|says|told|said)|t'en penses? quoi|what do you think|(?:sure|think) we (?:decided|agreed)|(?:i|we) prefer (?:the|this|that|your) .{0,25}?(?:one|draft|version|option|colou?r)|je préfère (?:la|le|cette|ce|celle|celui) .{0,25}?(?:version|option|couleur|première?|deuxième|seconde?)|(?:plus jamais|jamais plus) je|décidé[ ,]+(?:de |d'|qu'?on |on )?(?:report|annul|command|part|prend|pren|décal|achet|all|sort|rentr)\\p{L}*|decided to (?:postpone|cancel|order|buy|skip|wait|take|go|leave|stop)|toujours (?:le|la|les) mêmes?|i (?:never|always) (?:got|get|saw|had|received|\\p{L}+ed)|(?:wrote|says|said|écrit|dit) ['\"«“]|on vacation|en vacances");
const UNSURE = word("maybe|perhaps|i (?:think|guess|wonder|suppose)|not sure|might|what if|peut[- ]être|je (?:crois|pense|me demande|suppose|sais pas)|j'imagine|et si|pas sûr|on dirait");
// "When I say X" and "quand tu corriges" open a rule as often as a question: those need their question mark.
const ASKING = /\?\s*$|^(?:can|could|would|will|do|does|did|is|are|what|why|how|where|which|who|should)\s(?:you|we|i|it|the|that|this|there)\b|^(?:est-ce|peux-tu|tu peux|pourrais-tu|pourquoi|comment|quand est|quel(?:le)?s?|c'est quoi|qu'est-ce)\b/i;
// A change asked for once ("put the title in blue, not red") reads like a correction and is not one.
const ONE_OFF = /^(?:please |stp )?(?:mets?|change|remplace|déplace|deplace|renomme|ajoute|enlève|enleve|put|replace|move|rename|add|remove|make the|set the)\b/i;
const FOLLOWS = /^(?:because|otherwise|or else|since|it (?:breaks|fails)|car|parce qu|sinon|sans quoi|(?:every|all) .{2,60}? (?:must|needs?|have|has|should) (?:to )?(?:be|stay|go|use)|(?:doit|doivent) (?:rester|être|passer|toujours)|ça (?:casse|plante))/i;

/** A message as the sentences the person wrote: no code, no quoted line, no list mark. */
function sentences(text) {
  // "… fix the header, btw we never use tabs": the aside is a sentence of its own.
  const plain = text.replace(/^(```|~~~)[\s\S]*?(?:^\1\s*$|(?![\s\S]))/gm, '\n').split('\n').filter((line) => !/^\s*>/.test(line)).join('\n');
  const parts = plain.split(/\n+|(?<=[.!?…])\s+(?=\S)|[,;]?\s{1,8}(?=(?:btw|by the way|oh and|also,|au fait|d['’]ailleurs)(?![\p{L}]))|;\s/iu).map((part) => part.replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '').trim()).filter(Boolean);
  // "Never force-push. Otherwise the others lose their work." is one lesson.
  return parts.reduce((out, part) => {
    if (out.length && FOLLOWS.test(part) && out.at(-1).length + part.length < MAX_LESSON) out[out.length - 1] += ` ${part}`;
    else out.push(part);
    return out;
  }, []);
}

// "dont", "u" and "thats" as typed in a hurry; the French "dont je parle" is left alone.
const TYPED = Object.freeze({ dont: "don't", doesnt: "doesn't", didnt: "didn't", cant: "can't", wont: "won't", isnt: "isn't", arent: "aren't", thats: "that's", im: "i'm", ive: "i've", u: 'you', ur: 'your', pls: 'please', wen: 'when', whn: 'when' });
const plainWords = (sentence) => bare(sentence).replaceAll('’', "'").trim()
  .replace(/(?<![\p{L}\p{N}_'-])(dont|doesnt|didnt|cant|wont|isnt|arent|thats|im|ive|u|ur|pls|wen|whn)(?![\p{L}\p{N}_'-])(?!\s+(?:je|tu|il|elle|on|nous|vous|ils|le|la|les|l'|j')\b)/giu, (typed) => TYPED[typed.toLowerCase()]);

const pasted = (text) => text.length > MAX_TYPED.characters || text.split('\n').length > MAX_TYPED.lines;

/** The kind of lesson one sentence holds and the rule that says so, or null. */
export function lessonOf(sentence) {
  const text = plainWords(sentence);
  if (text.length > MAX_LESSON || text.split(/\s+/).length < MIN_WORDS || ASKING.test(text) || PASSING.test(text) || UNSURE.test(text) || TOLD.test(text)) return null;
  for (const [kind, rule, ...patterns] of RULES) if (patterns.some((pattern) => pattern.test(text)) && !(['instead', 'from-now-on', 'for-all', 'each-time'].includes(rule) && ONE_OFF.test(text)) && !(rule === 'instead' && /\bhere\b/i.test(text))) return { kind, rule };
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
