// Loopback stand-in for the Claude Messages API, used only to give the interviewer realistic latency and failure modes
// (no real key exists in this mission). Streaming requests get an SSE reply; non-streaming requests (report scoring)
// get the behaviour selected with /__mode.
// Usage: node ops/loadtest/llm-stub.js [port=3315]
//   curl 'localhost:3315/__mode?first=1200&chunk=150&chunks=8&report=fail'
//     first   ms before the first token          chunk   ms between tokens          chunks  tokens per reply
//     report  fail | slow | hang | ok-text   (slow = wait reportMs then 500; hang = never answer)
//     reply   ok | hang | error500   (what a streaming interview turn does)
//   curl localhost:3315/__stats
import http from "node:http";

const cfg = { first: 1200, chunk: 150, chunks: 8, report: "fail", reportMs: 5000, reply: "ok" };
const stats = { stream: 0, nonStream: 0, open: 0, maxOpen: 0 };
const sse = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const WORDS = ["Thanks", "for", "that", "context.", "Could", "you", "tell", "me", "more", "about", "how", "you", "measured", "the", "result", "and", "what", "you", "would", "change?"];

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/__mode") {
      for (const [k, v] of url.searchParams) cfg[k] = Number.isNaN(Number(v)) ? v : Number(v);
      return res.end(JSON.stringify(cfg));
    }
    if (url.pathname === "/__stats") return res.end(JSON.stringify(stats));
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let parsed = {};
      try { parsed = JSON.parse(body); } catch { /* ignore */ }
      if (parsed.stream) return stream(res);
      stats.nonStream++;
      if (cfg.report === "hang") return; // never answer
      if (cfg.report === "valid") {
        // Wave 2: a schema-valid assessment (after reportMs), built from the competency ids and a candidate quote found in the prompt.
        const prompt = JSON.stringify(parsed.messages ?? "");
        const text = (parsed.messages?.[0]?.content ?? "").toString();
        const ids = [...text.matchAll(/competencyId: (\S+)/g)].map((m) => m[1]);
        const quote = (text.match(/"speaker":"candidate","text":"([^"]{12,60})/) || [])[1] || "stub quote";
        const draft = { summary: "Stub assessment covering the interview content in neutral terms.", strengths: ["Gave concrete examples"], gaps: ["Could quantify more"],
          competencies: ids.map((id) => ({ competencyId: id, score: 3, rationale: "Stub rationale linking the quote to the rubric.", evidence: [{ quote }] })) };
        void prompt;
        return void setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "msg_stub_report", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify(draft) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }));
        }, cfg.reportMs || 0);
      }
      if (cfg.report === "slow") return void setTimeout(() => { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "stub failure" } })); }, cfg.reportMs);
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "stub failure" } }));
    });
  })
  .listen(Number(process.argv[2] || 3315), "127.0.0.1", () => console.log("llm stub listening"));

function stream(res) {
  stats.stream++;
  stats.open++;
  stats.maxOpen = Math.max(stats.maxOpen, stats.open);
  res.on("close", () => stats.open--);
  if (cfg.reply === "error500") { res.writeHead(500, { "content-type": "application/json" }); return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "stub failure" } })); }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  if (cfg.reply === "hang") return; // headers sent, then silence
  sse(res, "message_start", { type: "message_start", message: { id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  sse(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  let i = 0;
  const tick = () => {
    if (res.destroyed) return;
    const text = (i === 0 ? "[[stay]] " : " ") + WORDS[i % WORDS.length];
    sse(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    if (++i < cfg.chunks) return void setTimeout(tick, cfg.chunk);
    sse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    sse(res, "message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: i } });
    sse(res, "message_stop", { type: "message_stop" });
    res.end();
  };
  setTimeout(tick, cfg.first);
}
