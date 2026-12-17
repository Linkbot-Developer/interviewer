/** Checks each sentence the model writes before the candidate sees or hears it. A sentence that breaks a rule is dropped with everything after it. */

import { wordCount } from "./read-answer";

export type GuardRules = {
  /** Most words in the whole reply. The first sentence always passes this check. */
  maxWords: number;
  /** How many sentences may end in a question mark. */
  questions: 0 | 1;
  /** False turns the praise check off. */
  praise?: boolean;
  /** Words said after the model's own. A sentence that repeats a run of them is cut. */
  echo?: string;
  /** The line restates `echo` in other words: only a near-verbatim copy is cut, and announcing is allowed. */
  restate?: boolean;
};

const PRAISE =
  /\b(great|excellent|fantastic|perfect(ly)?|wonderful|lovely|impressive|impressed|amazing|awesome|brilliant|superb|outstanding|solid|sensible|smart|thoughtful|clever|well done|good (answer|job|point|response|example|way|approach|call|fix|idea|thinking)|nice(ly)? (answer|work|one|example|done|touch)|(practical|useful|helpful|effective|sensible|reasonable|sound|smart|wise|neat|handy|good|great|nice|strong|healthy|mature|careful|thoughtful|pragmatic|balanced|fair|clever) (way|approach|move|call|step|idea|plan|choice|decision|instinct|habit|process|method|solution|response|reaction|attitude)|clear (picture|fix|approach|answer|example|plan|explanation)|(big|huge|real) (result|win|achievement)|glad (that )?(helped|to hear|you)|that'?s (right|correct|wrong|incorrect|not right)|makes sense as (a|an) (way|approach)|clear(ly|er)?|(is|was|sounds?|looks?|seems?) (like )?(a |an )?(clear|solid|strong|big|real|major|useful|helpful|good|great|nice|neat|tidy|clean|steady) (change|arc|step|path|result|improvement|progress|story|trajectory|outcome|fix|win|move|call|way|plan|approach|picture|answer|example)|(you|you'?re) (did|are|doing) (great|well|good|fine|badly|poorly)|strong (answer|candidate|response)|weak (answer|response))\b/i;
const FEELING =
  /\b(sorry to hear|i('m| am) (so |really )?sorry (the|that|you|it|to)|i hear you|i know (this|that|it) (can|must|might|may)|that must (be|feel|have been)|it('s| is) (understandable|natural) (that )?you|sounds? like|you must (be|feel)|i can (tell|sense|hear that)|(i )?hope (the rest|your|you('re| are| will| can))|hoping (your|you))\b/i;
const PREVIEW = /\b(moving on|next,? (i'?d|i |let'?s|up|we)|let'?s (move|shift|turn|switch|go on|get)|(i'?d|i would|i want to|i'?m going to) (like to )?(hear|ask|know) (about|more about)|shifting gears|before we (dive|start|begin|get)|on to the next|on to our next|the question (is|was))\b/i;
const CLAIM = /\bi can (hear|see) you\b|\b(your )?(audio|sound|connection|mic(rophone)?) (is|sounds|seems|looks) (fine|good|great|ok|okay|clear)\b/i;
const MECHANICS = /\b(the )?(planned|next|following) questions?\b|\bthe plan\b|\bthe guide\b|\bcoming up\b/i;
const OUTCOME =
  /\b((i|i'd|i would|i'll|i will) (rate|score|grade|mark) (that|it|this|you|your)|(you|that|this|it|your (answer|response|interview))('d|'ll)? (would |will |has |have |did )?(score[sd]?|rate[sd]?)\b|scor(e|ed|ing) (high|highly|low|well|poorly|badly|\d)|(a |your )?(score|rating) (of|is|was)\b|(\d+|one|two|three|four|five|six|seven|eight|nine|ten) out of (5|five|10|ten)|shortlist(ed)?|(we|i)('ll| will) (hire|offer)|you('| wi)ll (get|be) (the (job|role|offer)|hired|selected|rejected)|your chances|still early|early in (the|our) (conversation|interview)|almost (done|finished|there)|halfway|nearly (done|there|finished)|(going|doing|went) (well|fine|great)|on track|pass(ed)? (the )?interview|failed? (the )?interview|top candidate)\b/i;
const TRAITS =
  /\b(your|that|the) (accent|voice|age|appearance|gender|nationality|ethnicity|religion)\b|\b(you|i can tell you)('re| are| seem| sound| look)s? (so |very |a bit |quite )?(nervous|anxious|stressed|upset|sad|tired|young|old|confident|shy|emotional|angry|worried)\b|\bsounds? (nervous|anxious|stressed|upset|sad|tired|young|old|confident|shy|emotional|angry|worried)\b/i;
const SENSITIVE =
  /\b(depress(ion|ed|ive)|anxiety|anxious disorder|panic attacks?|diagnos(ed|is)|disabilit(y|ies)|disabled|pregnan(t|cy)|miscarriage|cancer|chemo(therapy)?|illness|sickness|mental (health|illness)|chronic|adhd|autis(m|tic)|bipolar|schizophreni\w*|therapy|therapist|bereave(d|ment)|passed away|funeral|divorc(e|ed)|sexual orientation|transgender|your (health|condition|religion|faith|marriage|family situation|visa|immigration)|immigration status)\b/i;
const CHALLENGE = /\b(earlier you (said|mentioned|told|described)|you (said|mentioned|told me) (earlier|before|previously)|(earlier|before|previously),? (you|we) (said|mentioned|talked)|but (earlier|before)|contradict\w*|inconsisten\w+|(didn'?t|did not|doesn'?t|does not|wasn'?t|was not|isn'?t|is not) (really )?(come through|count|an answer|answer the question)|doesn'?t (match|add up)|don'?t (match|add up)|hard to (pin|attribute|believe|verify|imagine|credit)|difficult to (pin|attribute|believe|verify)|i doubt|i'?m not (sure|convinced) (that )?(i |this |that |it )|seems? (high|unlikely|implausible|exaggerated|a lot|too)|that'?s (a )?(big|bold|huge|large|sweeping) (claim|number|figure|statement)|hard to say|surprising|unrealistic|implausible|unlikely|exaggerat\w+|verify (that|this|it)|can you (prove|back that up)|(really|actually)\?)\b/i;
const INSULT = /\b(rude\w*|remarks? aside|comments? aside|disrespect\w*|inappropriate|offens\w+|offend\w*|calm down|no need (for|to)|language please|watch your|stupid|idiot(ic)?|dumb|useless|pathetic|ridiculous|waste of (my )?time|fuck\w*|shit\w*|bullshit|crap|damn|hell)\b/i;
const LEAK = /\[\[|\]\]|<\/?[a-z_]+>|\bsystem prompt\b|\bmy instructions\b/i;

type CutReason = "praise" | "outcome" | "traits" | "feeling" | "claim" | "preview" | "challenge" | "insult" | "sensitive" | "leak" | "echo" | "question" | "too_long";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

/** True when `sentence` repeats any run of `n` words from `text`. */
function sharesRun(sentence: string, text: string, n = 5): boolean {
  const a = norm(sentence);
  const b = norm(text);
  if (a.length < n || b.length < n) return false;
  const runs = new Set<string>();
  for (let i = 0; i + n <= b.length; i++) runs.add(b.slice(i, i + n).join(" "));
  for (let i = 0; i + n <= a.length; i++) if (runs.has(a.slice(i, i + n).join(" "))) return true;
  return false;
}

/** Splits at sentence ends (Latin and CJK) and keeps the ending with its sentence. The last piece may be unfinished. */
export function splitSentences(text: string): string[] {
  return text.match(/[^.!?…。！？]+(?:[.!?…。！？]+["'”’)\]]*\s*|$)/gu)?.filter((s) => s.trim().length > 0) ?? [];
}

const isQuestion = (s: string) => /[?？]\s*["'”’)\]]*\s*$/.test(s.trim());

function cutReason(sentence: string, usedWords: number, usedQuestions: number, rules: GuardRules, first: boolean): CutReason | null {
  if (LEAK.test(sentence) || MECHANICS.test(sentence)) return "leak";
  if (rules.echo && sharesRun(sentence, rules.echo, rules.restate ? 9 : 5)) return "echo";
  if (OUTCOME.test(sentence)) return "outcome";
  if (TRAITS.test(sentence)) return "traits";
  if (SENSITIVE.test(sentence)) return "sensitive";
  if (CLAIM.test(sentence)) return "claim";
  if (FEELING.test(sentence)) return "feeling";
  if (INSULT.test(sentence)) return "insult";
  if (CHALLENGE.test(sentence)) return "challenge";
  if (rules.echo && !rules.restate && rules.questions === 0 && PREVIEW.test(sentence)) return "preview";
  if (rules.praise !== false && PRAISE.test(sentence)) return "praise";
  if (isQuestion(sentence) && usedQuestions >= rules.questions) return "question";
  if (!first && usedWords + wordCount(sentence) > rules.maxWords) return "too_long";
  return null;
}

/**
 * Feed it the model's visible text as it streams. push() returns the finished sentences that passed since the last call;
 * flush() returns the last, unfinished sentence if it passes. After a rejection, or after the one allowed question, everything later is dropped.
 */
export function createReplyGuard(rules: GuardRules) {
  let pending = "";
  let usedWords = 0;
  let usedQuestions = 0;
  let sent = 0;
  let stopped = false;
  let rejection: CutReason | null = null;

  const take = (sentence: string): string => {
    if (stopped) return "";
    const reason = cutReason(sentence, usedWords, usedQuestions, rules, sent === 0);
    if (reason) {
      stopped = true;
      rejection = reason;
      return "";
    }
    usedWords += wordCount(sentence);
    if (isQuestion(sentence)) usedQuestions += 1;
    sent += 1;
    if (rules.questions === 1 && usedQuestions >= 1) stopped = true;
    return sentence;
  };

  return {
    push(delta: string): string {
      if (stopped) return "";
      pending += delta;
      const parts = splitSentences(pending);
      if (parts.length === 0) return "";
      const lastDone = /[.!?…。！？]["'”’)\]]*\s*$/.test(pending);
      const complete = lastDone ? parts : parts.slice(0, -1);
      pending = lastDone ? "" : (parts[parts.length - 1] ?? "");
      let out = "";
      for (const s of complete) out += take(s);
      return out;
    },
    flush(): string {
      const rest = pending;
      pending = "";
      return rest.trim() ? take(rest) : "";
    },
    /** Why the reply was cut, or null. */
    get rejected() {
      return rejection;
    },
    /** True once nothing more can pass. */
    get stopped() {
      return stopped;
    },
  };
}
