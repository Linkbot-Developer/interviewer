import { fakeLlm } from "../helpers/fake-llm";

type PromptCall = { stable: string; volatile: string; messages: { role: string; content: string }[] };

export const captured: PromptCall[] = [];

/** A fake @/lib/llm whose replies record every prompt in `captured` and answer "[[stay]] Thank you.". */
export const capturingLlm = () =>
  fakeLlm(async function* ({ stable, volatile, messages }: PromptCall) {
    captured.push({ stable, volatile, messages });
    yield "[[stay]] Thank you.";
  });
