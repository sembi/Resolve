"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Arm, Frozen } from "@/lib/compare";

type Turn = { id: number; question: string; by: string; model: string | null; status: string; reply: string | null };
type Comp = { id: number; kind: "answer" | "agent"; frozen: Frozen; arms: Arm[] | null; status: string; created_at: string };
type RecRow = { model_requested: string; model_returned: string; reviewed_context: string; question: string; context: string; reply: string; reply_source: string; latency_ms: number; label: { correct: boolean; critical_failure: boolean; reviewer_note: string } };
type Recorded = { notice: string; run_id: string; commit: string; models: string[]; repeats: number; labels_sha256: string; labelled_by: string; totals: Record<string, { scored: string; template_fallbacks: number }>; headline: { question: string; rows: RecRow[] } };

const key = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const STATE: Record<Arm["state"], [string, string]> = { live: ["Live model", "p-ok"], fallback: ["Template fallback (guard)", "p-warn"], unavailable: ["Model unavailable", "p-warn"] };

function ArmCard({ a }: { a: Arm }) {
  const cited = new Set(a.cited);
  return (
    <section className="card arm"><div className="card-b stack">
      <div className="row" style={{ justifyContent: "space-between" }}><h3 className="mono" style={{ fontSize: 15 }}>{a.model_requested}</h3><span className={`pill dot ${STATE[a.state][1]}`}>{STATE[a.state][0]}</span></div>
      <div className="tiny muted">returned: <span className="mono">{a.composer_model ?? "—"}</span>{a.planner_model ? <> · planner <span className="mono">{a.planner_model}</span></> : null} · {(a.ms / 1000).toFixed(1)}s</div>
      <blockquote className="lquote">{a.reply}</blockquote>
      {a.error && <p className="tiny err">{a.error}</p>}
      {!a.guard.passed && <p className="tiny err">Guard: {a.guard.problems.join("; ")}</p>}
      <div className="tiny"><b>Tool plan</b> · {a.requests.map((r, i) => <code key={i} style={{ marginRight: 4 }}>{r.kind}{"ticket_id" in r && r.ticket_id ? `:${r.ticket_id}` : ""}{"clause" in r ? ` ${r.clause}` : ""}</code>)}{a.refused.length ? <span className="err"> · refused: {a.refused.join("; ")}</span> : null}</div>
      <details className="tiny"><summary>Facts available ({a.facts.length}) · cited {a.cited.length}</summary><ul>{a.facts.map((f) => <li key={f.id} className={cited.has(f.id) ? "" : "muted"}><b>{f.id}</b>{cited.has(f.id) ? " ✓" : ""} {f.text} <span className="mono faint">{f.source}</span></li>)}</ul></details>
    </div></section>
  );
}

export default function Compare({ caseId, turns, comparisons, models, used, allowance, recorded }: { caseId: string; turns: Turn[]; comparisons: Comp[]; models: string[]; used: number; allowance: number; recorded: Recorded }) {
  const router = useRouter();
  const [turn, setTurn] = useState<number | undefined>(turns.at(-1)?.id);
  const [kind, setKind] = useState<"answer" | "agent">("answer");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const left = Math.max(0, allowance - used);
  const run = async () => {
    setBusy(true); setErr("");
    const r = await fetch(`/api/cases/${caseId}/compare`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn_id: turn, kind, client_key: key() }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) setErr(j.error ?? `HTTP ${r.status}`);
    setBusy(false); router.refresh();
  };
  const latest = comparisons[0];
  return (
    <div className="stack">
      <section className="card"><div className="card-h"><div><h2>Compare this answer</h2><p>Freeze one of your buyer turns and answer it again with {models.join(" and ")}. Each model works alone on a read-only copy; nothing is written to the bill, the thread or the findings.</p></div></div>
        <div className="card-b stack">
          {!turns.length ? <p className="small muted">Ask a question on the buyer invoice first.</p> : <>
            <label className="small">Answer to compare
              <select className="field" value={turn} onChange={(e) => setTurn(Number(e.target.value))}>{turns.map((t, i) => <option key={t.id} value={t.id}>Q{i + 1}. {t.question.slice(0, 90)}</option>)}</select></label>
            <div className="row small chk">
              <label><input type="radio" checked={kind === "answer"} onChange={() => setKind("answer")} /> Answer generation: same frozen evidence for every model</label>
              <label><input type="radio" checked={kind === "agent"} onChange={() => setKind("agent")} /> Full agent: each model chooses its own reads</label>
            </div>
            <div className="row"><button className="btn-lg" disabled={busy || !left || !turn} onClick={run}>{busy ? <span className="spin" /> : null}Compare this answer</button>
              <span className="small muted">{left} of {allowance} live comparisons left. Results are stored; refreshing never re-runs.</span></div>
            {err && <p className="err small">{err}</p>}
          </>}
        </div>
      </section>

      {latest && (
        <section className="card"><div className="card-h"><div><h2>Comparison #{latest.id} · {latest.kind === "answer" ? "answer generation" : "full agent"}</h2><p>“{latest.frozen.question}”</p></div></div>
          <div className="card-b stack">
            <div className="tiny muted">Frozen {new Date(latest.frozen.frozen_at).toLocaleString()} · revision {latest.frozen.revision} · {latest.frozen.history.length} earlier messages · {latest.frozen.facts.length} evidence facts · reviewed match: {latest.frozen.memory?.outcome ?? "none"} · balance state: {latest.frozen.money.credit_posted_minor ? "credit posted" : latest.frozen.money.credit_pending ? "credit pending" : "no credit"} · prompts <span className="mono">{latest.frozen.prompt_fingerprint}</span></div>
            <div className="tiny">Original answer ({latest.frozen.original.by === "openai" ? <span className="mono">{latest.frozen.original.model}</span> : "template"}): <span className="muted">{(latest.frozen.original.reply ?? "").slice(0, 260)}</span></div>
            <div className="side-by-side">{(latest.arms ?? []).map((a) => <ArmCard key={a.model_requested} a={a} />)}</div>
            {!latest.arms && <p className="muted small">{latest.status === "running" ? "Running…" : "No result stored."}</p>}
          </div>
        </section>
      )}
      {comparisons.length > 1 && <details className="small"><summary>Earlier comparisons ({comparisons.length - 1})</summary><ul>{comparisons.slice(1).map((c) => <li key={c.id}>#{c.id} · {c.kind} · “{c.frozen.question.slice(0, 70)}” · {(c.arms ?? []).map((a) => `${a.model_requested}: ${a.state}`).join(" · ")}</li>)}</ul></details>}

      <section className="card"><div className="card-h"><div><h2>Recorded evaluation</h2><p>{recorded.notice}</p></div><span className="pill p-sim">recorded · not live</span></div>
        <div className="card-b stack">
          <div className="small">Human-labelled score per model (correct answers out of turns reviewed): {Object.entries(recorded.totals).map(([m, t]) => <span key={m} style={{ marginRight: 14 }}><span className="mono">{m}</span> <b>{t.scored}</b>{t.template_fallbacks ? ` (${t.template_fallbacks} template fallback)` : ""}</span>)}</div>
          <div className="small"><b>Follow-up:</b> “{recorded.headline.question}” <span className="muted">({recorded.headline.rows[0]?.context})</span></div>
          <div className="side-by-side">
            {recorded.headline.rows.map((r, i) => (
              <section key={i} className="card arm"><div className="card-b stack">
                <div className="row" style={{ justifyContent: "space-between" }}><span className="mono small"><b>{r.model_requested}</b> · reviewed context {r.reviewed_context === "use" ? "on" : "off"}</span><span className={`pill dot ${r.label.correct ? "p-ok" : "p-warn"}`}>{r.label.correct ? "Labelled correct" : "Labelled incorrect"}</span></div>
                <div className="tiny muted">{r.reply_source} · returned <span className="mono">{r.model_returned}</span> · {(r.latency_ms / 1000).toFixed(1)}s</div>
                <blockquote className="lquote">{r.reply.slice(0, 600)}{r.reply.length > 600 ? "…" : ""}</blockquote>
                <div className="tiny"><b>Reviewer note:</b> {r.label.reviewer_note}</div>
              </div></section>
            ))}
          </div>
          <div className="tiny muted">Provenance · run <span className="mono">{recorded.run_id.slice(0, 12)}</span> · commit <span className="mono">{recorded.commit.slice(0, 7)}</span> · {recorded.repeats} repeat · labels sha256 <span className="mono">{recorded.labels_sha256.slice(0, 16)}</span> · {recorded.labelled_by}</div>
        </div>
      </section>
    </div>
  );
}
