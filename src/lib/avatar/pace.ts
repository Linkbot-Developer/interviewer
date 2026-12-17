/** How long an avatar takes over a sentence it speaks without audio. */
export const silentSpeechMs = (text: string) => Math.min(9000, Math.max(700, text.length * 55));
