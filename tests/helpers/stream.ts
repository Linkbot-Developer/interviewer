/** Reads a turn stream to the end and returns it decoded as text. */
export async function drain(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let all = "";
  for (let r = await reader.read(); !r.done; r = await reader.read()) all += decoder.decode(r.value);
  return all;
}
