/** Reads what kind of message the candidate just sent, with plain pattern checks in English, Indonesian, Malay and Mandarin. */

export type AnswerKind =
  /** Silence, a filler, a lone sound, or a note such as [inaudible]. */
  | "empty"
  | "repeat"
  /** Did not understand the question, or asked what it means. */
  | "unclear"
  | "pause"
  | "stop"
  | "dont_know"
  | "answer";

export const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);
export const wordCount = (s: string) => words(s).length;

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

const SOUNDS = new Set(["um", "umm", "uh", "uhh", "er", "erm", "hmm", "hm", "mm", "mmm", "ah", "aah", "eh", "emm", "ehm", "anu"]);
const NOTE = /^\s*[\[(<][^\])>]{0,30}(inaudible|silence|noise|unclear|unintelligible|no (speech|audio)|crosstalk|music|background)[^\])>]{0,30}[\])>]\s*$/i;

function isEmptyAnswer(text: string): boolean {
  if (NOTE.test(text)) return true;
  const t = letters(text);
  if (t.length === 0) return true;
  const parts = t.split(" ");
  if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u.test(t)) return t.length < 2;
  if (parts.length > 3) return false;
  if (parts.every((p) => SOUNDS.has(p))) return true;
  return parts.length === 1 && t.length < 2;
}

const UNCLEAR =
  /\b(what do you mean|what does (that|this|it) mean|(i )?(don'?t|do not|didn'?t|did not|still don'?t|still didn'?t) (quite |really |fully |actually )?(understand|get (it|that|the question|what you)|follow)|not (sure )?what you('re| are) asking|doesn'?t make sense|confus(ed|ing)|unclear|could you (rephrase|reword|explain|clarify|simplify)|can you (rephrase|reword|explain|clarify|simplify)|in other words|put it differently|ask (it|that) differently|simpler (words|terms)|apa maksud(nya)?|maksudnya apa|tidak (mengerti|paham)|nggak (ngerti|paham)|gak (ngerti|paham)|tak (faham|paham)|什么意思|不明白|不理解|没懂)\b|什么意思|不明白|不理解|没懂/i;
const REPEAT =
  /\b(repeat|once more|again,? please|say (it|that) again|come again|(say|ask) (that|it|the question) (again|once more)|pardon( me)?|(i )?(didn'?t|did not|couldn'?t|could not|can'?t|cannot) (quite )?(catch|hear|get|understand) (that|it|you|the question|what you said)|one more time|what was (the|that) question|what did you (just )?say|sorry,? what|could you (please )?(repeat|say)|can you (please )?(repeat|say)|bisa (tolong )?(diulang|diulangi|ulang)|boleh (tolong )?(diulang|ulang)|tolong (diulang|ulangi)|(tidak|gak|nggak|tak) (dengar|jelas|dengar jelas)|apa tadi|sila ulang|(再说|再讲|重复)一?[遍次下]|没(听清|听到|听懂))\b|再说一遍|重复一下|没听清|没听到|^\s*(what|huh|sorry|pardon|eh)\W*$/i;
const DONT_KNOW =
  /\b(i (do not|don'?t|dont|really don'?t|honestly don'?t) (know|have an answer)|no idea|i have no (idea|clue|experience)|not sure( about that| what)?|i('| a)?m not sure|i can'?t (think of|recall|remember)|nothing (comes|came) to mind|i('ve| have) never (done|had|worked|used|managed|led|faced)|i (haven'?t|have not) (done|had|worked|used|managed|led|faced)|can'?t answer( that)?|(saya |aku )?(tidak|gak|nggak|ga|tak|belum) (tahu|pernah|ingat)|tidak ada pengalaman|belum ada pengalaman)\b|不知道|没有(这方面的)?经验|不记得|没做过/i;
const PAUSE =
  /\b(give me (a )?(moment|second|minute|sec)|(just |wait |hold on )?(a |one )(moment|second|sec|minute)|hold on|hang on|let me think|bear with me|need (a |some )?(moment|second|minute|time) (to think)?|let me (gather|collect|organi[sz]e)|sebentar|tunggu (sebentar|sebentar ya)|tunggu sekejap|beri saya (waktu|masa)|biar (saya|aku) (berfikir|berpikir|mikir))\b|等一下|稍等|让我想想/i;
const STOP =
  /\b(i (want|would like|wanna|need|have) to (stop|end|quit|leave|withdraw|exit|cancel) (the |this )(interview|call|session|conversation)|i('d| would) like to (stop|end|quit|leave|withdraw|exit|cancel) (the |this )(interview|call|session|conversation)|(please )?(stop|end|cancel|quit|exit) (the |this )(interview|call|session|conversation)|i do(n'?t| not) want to (continue|go on|do this)( any ?more)?|can we (stop|end) (here|now)|saya (mau|ingin) (berhenti|selesai|keluar)|saya (tidak|nggak|gak) (mau|ingin) (lanjut|melanjutkan))\b|我(想|要|不想)(停止|退出|结束|继续)|不想继续了|^\s*i (withdraw|quit|give up)\W*$/i;

/** Classifies a message. Only a short one (at most 14 words, or 24 characters with Han script) can be anything but "empty" or "answer". */
export function readAnswer(text: string): AnswerKind {
  if (isEmptyAnswer(text)) return "empty";
  const cjk = /[\p{Script=Han}]/u.test(text);
  const short = wordCount(text) <= 14 || (cjk && text.length <= 24);
  if (!short) return "answer";
  if (UNCLEAR.test(text)) return "unclear";
  if (REPEAT.test(text)) return "repeat";
  if (STOP.test(text)) return "stop";
  if (PAUSE.test(text)) return "pause";
  if (DONT_KNOW.test(text)) return "dont_know";
  return "answer";
}
