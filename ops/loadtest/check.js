// Post-run correctness checks against the SQLite file (opened read-only by the sqlite3 CLI).
// Usage: node ops/loadtest/check.js <jobId> [serverLogByteOffset]
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { LOG_FILE, ROOT, sqlRows } from "./lib.js";

export function checkJob(jobId, logOffset = 0, expected = null) {
  const q = (s) => sqlRows(s);
  const cand = q(`select status, count(*) n from candidates where job_id='${jobId}' group by status`);
  const total = cand.reduce((a, r) => a + r.n, 0);
  const completed = cand.find((r) => r.status === "completed")?.n ?? 0;

  // turns: seq must be exactly 1..k per candidate (no gaps, no duplicates) and roles must alternate starting with interviewer
  const perCand = q(`select t.candidate_id id, count(*) n, min(seq) lo, max(seq) hi, count(distinct seq) d from turns t join candidates c on c.id=t.candidate_id where c.job_id='${jobId}' group by t.candidate_id`);
  const seqBad = perCand.filter((r) => r.lo !== 1 || r.hi !== r.n || r.d !== r.n);
  const noTurns = total - perCand.length;
  const roleRows = q(`select t.candidate_id id, t.seq, t.role from turns t join candidates c on c.id=t.candidate_id where c.job_id='${jobId}' order by t.candidate_id, t.seq`);
  const roleBad = new Set();
  let prev = null;
  for (const r of roleRows) {
    if (prev && prev.id === r.id && prev.role === r.role) roleBad.add(r.id);
    if (!prev || prev.id !== r.id) if (r.role !== "interviewer") roleBad.add(r.id);
    prev = r;
  }

  const reports = q(`select count(*) n from reports r join candidates c on c.id=r.candidate_id where c.job_id='${jobId}'`)[0].n;
  const candsWithoutReport = q(`select count(*) n from candidates c where c.job_id='${jobId}' and c.status='completed' and not exists (select 1 from reports r where r.candidate_id=c.id)`)[0].n;
  // report_generated audit rows per candidate: >1 means the report was generated more than once
  const dupReports = q(`select candidate_id id, count(*) n from audit_log where action='report_generated' and job_id='${jobId}' group by candidate_id having n>1`);
  const dupFinalize = q(`select candidate_id id, count(*) n from audit_log where action='interview_completed' and job_id='${jobId}' group by candidate_id having n>1`);
  const dupStart = q(`select candidate_id id, count(*) n from audit_log where action='interview_started' and job_id='${jobId}' group by candidate_id having n>1`);
  const lag = q(`select (r.created_at - c.completed_at) ms from reports r join candidates c on c.id=r.candidate_id where c.job_id='${jobId}' and r.created_at is not null order by 1`).map((r) => r.ms);
  const pct = (p) => (lag.length ? lag[Math.min(lag.length - 1, Math.ceil((p / 100) * lag.length) - 1)] : null);

  // server output since the run started
  let busy = 0, errors = [];
  try {
    const f = LOG_FILE;
    let text = readFileSync(f, "utf8").slice(logOffset);
    for (const extra of (process.env.LOAD_EXTRA_LOGS || "").split(",").filter(Boolean)) text += "\n" + readFileSync(path.join(ROOT, extra), "utf8");
    busy = (text.match(/SQLITE_BUSY|database is locked/gi) || []).length;
    errors = text.split("\n").filter((l) => /error|failed|SQLITE|exception/i.test(l)).slice(0, 20);
  } catch { /* no log */ }

  const result = {
    candidates: total, byStatus: Object.fromEntries(cand.map((r) => [r.status, r.n])),
    allCompleted: total > 0 && completed === total && (expected === null || total === expected),
    candidatesWithNoTurns: noTurns,
    seqViolations: seqBad.map((r) => ({ id: r.id, rows: r.n, min: r.lo, max: r.hi, distinct: r.d })),
    roleOrderViolations: [...roleBad],
    reports, completedWithoutReport: candsWithoutReport,
    duplicateReportGenerations: dupReports, duplicateCompletions: dupFinalize, duplicateStarts: dupStart,
    reportLagMs: { n: lag.length, p50: pct(50), p95: pct(95), max: lag[lag.length - 1] ?? null },
    sqliteBusyInServerLog: busy,
    serverLogErrorLines: errors,
  };
  result.pass = result.allCompleted && !result.candidatesWithNoTurns && !result.seqViolations.length && !result.roleOrderViolations.length &&
    result.reports === total && !result.completedWithoutReport && !dupReports.length && !dupFinalize.length && !dupStart.length && busy === 0;
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(checkJob(process.argv[2], Number(process.argv[3] || 0)), null, 2));
}
