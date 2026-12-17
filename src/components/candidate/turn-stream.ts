import type { PublicState } from "@/lib/interview/state";

export type TurnEvent =
  | { t: "d"; v: string }
  | { t: "s"; v: string; n: number; q: number; sig?: string }
  | { t: "end"; state: PublicState; demo: boolean; seq?: number }
  | { t: "error"; message: string };

/** Reads a newline-delimited stream and yields the non-blank complete lines of each chunk read, one array per chunk. */
export async function* lineChunks(body: ReadableStream<Uint8Array>): AsyncGenerator<string[]> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    yield lines.filter((line) => line.trim());
  }
}
