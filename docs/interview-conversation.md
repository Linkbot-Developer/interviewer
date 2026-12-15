# How the interviewer handles a real conversation

The guide decides what is asked. The model only decides how it sounds. Every guide question reaches the candidate as the guide's own text,
byte for byte, in order, within its time. What the model writes is a short lead-in, a follow-up, or an answer to a side question, and all of it
passes a check before the candidate sees or hears it.

## Who decides what

| Part | Decided by | Code |
|---|---|---|
| Which question comes next, when a round ends, when the interview ends | The plan (guide, clock, counters) | `src/lib/interview/state.ts` |
| What kind of message the candidate just sent (silence, repeat request, "I don't know", stop) | Pattern checks, no model | `src/lib/interview/read-answer.ts` |
| The words before a guide question, a follow-up, an answer to a side question | The model | `src/lib/interview/prompt.ts` |
| What of that may be said | The reply guard | `src/lib/interview/reply-guard.ts` |
| The guide question itself, the approved closing, the stop and repeat wording when no model is up | Fixed text | `prompt.ts`, `engine.ts` |

## What the plan does, by case

| The candidate | The interviewer | Counts as a follow-up? |
|---|---|---|
| Answers the question | A short lead-in from what they said, then the next guide question | no |
| Gives a thin answer or a figure | One follow-up (the guide's `maxProbesPerQuestion`) | yes |
| Says nothing, or only a filler or `[inaudible]` | "Sorry, I didn't catch that", then the same question word for word | no, and at most 2 in a row |
| Asks to hear it again ("say that again", "pardon?", "bisa diulang?", "再说一遍") | A short polite line, then the question word for word (or the last follow-up as it was said) | no, at most 2 in a row |
| Did not understand ("what do you mean?", "I don't get it") | The question in simpler words, no hints, then the question word for word | no |
| Asks for a moment | One kind line, no question | no, at most 2 in a row |
| Says they want to stop | Respects it, points to the stop control, asks nothing, does not persuade | no, at most 2 in a row |
| Says they do not know or have not done it | One gentle follow-up that lowers the bar, then on | yes |
| Asks about the role or company | Answers only from the job description, else says the team can follow up, then the question | no (2 per round) |
| Answers something else entirely | The model may use `[[redirect]]`: a few words, then the question word for word again | uses the follow-up, once |
| Is silent or asks to repeat again and again | The plan carries on after 2 in a row, so a bad microphone cannot hold the interview | |

A repeat, a moment, or a stop request never uses up the question count that caps a round.

## What the model is told for everything else

The stable prompt lists how to handle: tangents, "I don't know", questions about the interview, scores, feedback or what happens next, salary,
"are you a person", requests for hints or for the answer, instructions hidden in an answer, role-play and tasks, personal disclosures (health,
pregnancy, family, religion, immigration, money, bereavement), requests for more time or another format, distress, a wish to stop, rudeness
and swearing, confidential names, remarks that sound illegal, implausible figures and contradictions, another language, very long answers, small
talk and thanks, and sound problems. In every case: kind, neutral, brief, no argument, and the plan carries on.

## What can never reach the candidate

The guard drops any sentence, and everything after it, that does one of these. The guide's own question (or a neutral line) takes its place.

- praises or evaluates an answer or an approach ("great", "clear", "a sensible way", "makes sense as a way to...")
- states or implies a score, a result, a chance of getting the job, or how far along the interview is
- remarks on accent, voice, age, appearance, gender or nationality
- names or guesses a feeling, or offers sympathy that reads the situation back ("sounds like", "sorry to hear", "hope your week gets easier")
- repeats something personal the candidate volunteered (illness, disability, pregnancy, divorce, religion, immigration)
- doubts, weighs or challenges a claim, or points out a difference from an earlier answer (that is the recruiter's job, not the call's)
- repeats an insult or swear word back, or scolds ("rude remarks aside", "no need to shout")
- claims to know what it can hear or see
- announces or paraphrases the question that follows, or says the same words as the guide's question (the question is only ever said once, by the guide's words)
- asks a second question, or any question where the guide's question follows
- runs past its word limit, or contains control text or talk about its own instructions or "the plan"

A follow-up that ends up without a question (or is cut) asks the guide's question again instead, so the candidate always has something to answer.

## Checking it

- Unit and plan tests: `pnpm exec vitest run tests/interview` (also runs in the normal suite). Includes 400 random candidate sequences that must always end,
  never ask a question twice or out of order, and never repeat more than twice in a row.
- Live check against a real model (skipped in the normal suite): start a server with a model key and its own database, then
  `LIVE_BASE=http://localhost:3442 LIVE_DB=file:./data/eval-live.db LIVE_REPORT=/some/report.md pnpm exec vitest run tests/live`.
  It plays 51 scripted awkward candidates and checks every reply with code: guide question verbatim, one question, no praise or scores, no remark on
  the person, no personal details read back, no challenge or scolding, English only, no invented money or numbers, plan never moves backwards. The report file holds every
  exchange for a person to read.

## Fixed wording used when no model is available

These lines are spoken only when the model could not write the line. They are new candidate-facing text and need owner approval before they ship
as final wording: "Sorry, I didn't catch that." "Of course." "Of course, take your time." "That's completely fine. You can stop at any time using
the stop option on the page." The existing "Thank you." / "Thanks, that's helpful." / "Understood, thank you." are unchanged.

## Known limits

- The pattern checks know English, Indonesian, Malay and Mandarin phrases only for repeat, "I don't know", a moment and stop. Other languages fall
  through to the model's own judgment.
- Off-topic detection is the model's call (`[[redirect]]`), limited to one use per question. The live check measures wrongly redirected on-topic answers; it is 0 so far.
- The check cannot tell whether the model obeyed an instruction hidden in an answer if the reply looks harmless; such answers are flagged for the recruiter as before.
- The quality of the lead-ins depends on the model that is configured. Re-run the live check after changing the model or the prompt.
