"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ArmResult, Controls } from "@/lib/experiment";

type Run = { id: number; case_key: "A" | "B"; arm: "single" | "off" | "on"; pair_key: string | null; question: string; controls: Controls; result: (ArmResult & { error?: string }) | null; status: string; created_at: string };
type Finding = { id: number; status: "active" | "revoked"; connector: string; version: string; statement: string; reviewer: string; origin: string; source_version: string; revoke_reason?: string | null; created_at: string };
type Cases = { A: { ticket: string; question: string }; B: { ticket: string; question: string } };

const usd = (m: number) => `$${(m / 100).toFixed(2)}`;
const key = () => `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

function Outcome({ r }: { r: ArmResult }) {
  const o = r.outcome;
  if (o.kind === "identity_hold") return <div><div className="amount-big">Held</div><span className="pill p-warn dot">Identity not verified · no ticket records read</span></div>;
  if (o.kind === "needs_operations") return <div><div className="amount-big">No amount</div><span className="pill p-warn dot">Needs Operations</span> <span className="small muted">billed {usd(o.billed_minor)}, unchanged</span></div>;
  if (o.kind === "decided") return <div><div className="amount-big">{usd(o.allowed_minor)}</div><span className={`pill dot ${o.allowed_minor === 0 ? "p-warn" : "p-ok"}`}>{o.allowed_minor === 0 ? `${usd(o.billed_minor)} to credit after approval` : "Charge correct"}</span> <span className="small muted">allowed charge, computed by code · final closer: {o.final_closer === "customer_staff" ? "customer employee" : o.final_closer === "support_ai" ? "Relaydesk agent" : "unknown"}</span></div>;
  return <div className="muted">{o.reason}</div>;
}

/** Headline result of the latest case B pair, side by side: "Needs Operations" vs "Verified $2 charge". */
function pairOutcome(pair: Run[]) {
  if (pair.length !== 2) return null;
  const label = (r?: Run) => {
    const o = r?.result?.outcome;
    if (!o) return "Not run";
    if (o.kind === "needs_operations") return "Needs Operations";
    if (o.kind === "identity_hold") return "On hold · customer match";
    if (o.kind === "decided") return o.allowed_minor === 0 ? `Credit ${usd(o.billed_minor)} after approval` : `Verified ${usd(o.allowed_minor)} charge`;
    return o.kind;
  };
  const off = pair.find((p) => p.arm === "off"), on = pair.find((p) => p.arm === "on");
  return (
    <div className="side-by-side">
      <div className="card flat" style={{ margin: 0 }}><div className="card-b"><div className="tiny muted">Without the finding</div><b>{label(off)}</b></div></div>
      <div className="card flat" style={{ margin: 0 }}><div className="card-b"><div className="tiny muted">With the finding</div><b>{label(on)}</b></div></div>
    </div>
  );
}

function ArmView({ run, title }: { run: Run; title: string }) {
  const [open, setOpen] = useState<unknown>(null);
  const r = run.result;
  if (!r) return <section className="card arm"><div className="card-b"><h3>{title}</h3><p className="muted">{run.status === "running" ? "Running…" : "No result"}</p></div></section>;
  if (r.error) return <section className="card arm"><div className="card-b"><h3>{title}</h3><p className="err small">{r.error}</p></div></section>;
  return (
    <section className="card arm">
      <div className="card-b stack">
        <div className="row" style={{ justifyContent: "space-between" }}><h3>{title}</h3><span className="pill p-sim">simulated · sample records</span></div>
        <Outcome r={r} />
        <div>
          <div className="tiny muted">Answer to the buyer · {r.answer.by === "openai" ? <>live model · returned <span className="mono">{r.answer.model_returned}</span></> : <>template from the same facts{r.answer.error ? ` · ${r.answer.error}` : r.answer.model_requested ? "" : " · OpenAI not configured"}</>} · {(r.answer.ms / 1000).toFixed(1)}s</div>
          <blockquote className="lquote">{r.answer.text}</blockquote>
          {!r.answer.guard.passed && <p className="tiny err">Guard: {r.answer.guard.problems.join("; ")}</p>}
        </div>
        {r.outcome.kind === "needs_operations" && <div className="small"><b>Request to Operations:</b> {r.outcome.question}<div className="tiny muted">{r.outcome.reason}</div></div>}
        <details className="disc"><summary>Show proof <span className="muted small">finding, versions, raw records</span></summary><div className="db stack">
        <div className="small"><b>Reviewed finding used:</b> {r.finding_used ? <>yes · <span className="mono">reviewed_fact:{r.finding_used.id}</span> (cited: {r.answer.cited.includes("R1") ? "yes" : "no"})</> : "none"}</div>
        {r.checks.length > 0 && <ul className="tiny checks">{r.checks.map((c) => <li key={c.label} className={c.ok ? "ok" : "bad"}>{c.ok ? "✓" : "✗"} {c.label}</li>)}</ul>}
        <div className="tiny"><b>Reads</b> ({r.identity.status === "verified" ? `workspace verified via ${r.identity.via}` : "identity hold: no scoped reads"})
          <ul>{r.reads.map((x) => <li key={x.source + x.key}><button className="ghost tiny" onClick={() => setOpen(open === x ? null : x)}>{x.source} · {x.key}</button> <span className="muted">{x.summary}</span>{open === x && <pre className="mono tiny">{JSON.stringify(x.record, null, 2)}</pre>}</li>)}</ul>
        </div>
        <details className="tiny"><summary>Facts given to the model ({r.facts.length})</summary><ul>{r.facts.map((f) => <li key={f.id}><b>{f.id}</b> {f.text} <span className="mono faint">{f.source}</span></li>)}</ul></details>
        </div></details>
      </div>
    </section>
  );
}

export default function Learn({ vendor, cases, runs, findings, controls, missing }: { vendor: string; cases: Cases; runs: Run[]; findings: Finding[]; controls: Controls; missing: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [qB, setQB] = useState(cases.B.question);
  const post = async (body: Record<string, unknown>, label: string) => {
    setBusy(label); setErr("");
    const r = await fetch(`/api/w/${vendor}/experiment`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) setErr(j.error ?? `HTTP ${r.status}`);
    setBusy(""); router.refresh();
  };
  const lastA = [...runs].reverse().find((r) => r.case_key === "A");
  const lastPair = [...runs].reverse().find((r) => r.case_key === "B")?.pair_key;
  const pair = runs.filter((r) => r.pair_key && r.pair_key === lastPair);
  const finding = findings[0];
  const askedOps = runs.some((r) => r.case_key === "A" && r.result?.outcome.kind === "needs_operations");
  const btn = (label: string, body: Record<string, unknown>, text: string, cls = "") => <button className={cls} disabled={!!busy || missing.length > 0} onClick={() => post(body, label)}>{busy === label ? <span className="spin" /> : null}{text}</button>;

  return (
    <div className="stack">
      <section className="card"><div className="card-b stack">
        <h2>Can Resolve answer the next dispute without calling Operations again?</h2>
        <p className="small">{finding?.status === "active"
          ? <><b>Earlier case:</b> Operations showed Resolve where to find the final closer. Now the same kind of question arrives for another ticket.</>
          : <><b>Earlier case:</b> Resolve could not tell who closed a ticket and asked Operations. Run case A, then answer as Operations.</>}</p>
        {pairOutcome(pair)}
      </div></section>
      <div className="status-line"><span className="pill p-sim dot">Simulated · sample records</span> Two December tickets whose closures were copied into Relaydesk by the <b>closure-sync</b> connector. The product record says <code>sync_service</code>, not who really closed them.</div>
      {missing.length > 0 && <p className="err small">Connect these demo sources first (Connect step): {missing.join(", ")}.</p>}
      {err && <p className="err small">{err}</p>}

      <section className="card"><div className="card-h"><div><h2>Case A · {cases.A.ticket}</h2><p>Buyer: “{cases.A.question}”</p></div>
        {btn("A", { action: "run", case: "A", client_key: key() }, lastA ? "Investigate again" : "Investigate case A")}</div>
        <div className="card-b stack">
          {lastA ? <ArmView run={lastA} title={`Run #${lastA.id}`} /> : <p className="muted small">Not run yet.</p>}
          {askedOps && (
            <div className="ops-box">
              <div className="tiny muted">You are now acting as <b>Operations</b>. Only this role can record a finding; buyer messages and approvals never do.</div>
              {finding?.status === "active"
                ? <p className="small"><span className="pill p-ok dot">Recorded</span> {finding.statement}</p>
                : btn("confirm", { action: "confirm" }, "Confirm: For Relaydesk's closure-sync v1, use the original help-desk audit's final closer", "secondary")}
            </div>
          )}
        </div>
      </section>

      {finding && (
        <section className="card"><div className="card-h"><div><h2>Reviewed finding</h2><p>How we matched the closer for mirrored closures</p></div>
          {finding.status === "active" ? btn("revoke", { action: "revoke", id: finding.id, reason: "Revoked by reviewer in the Learn step" }, "Revoke", "secondary") : <span className="pill p-warn dot">Revoked</span>}</div>
          <div className="card-b">
            <div className="fedge"><span className="fnode">{finding.connector} {finding.version}</span><span className="farrow">→</span><span className="fnode">final closer comes from the original help-desk audit</span></div>
            <ul className="small">
              <li><b>Statement</b> · {finding.statement}</li>
              <li><b>Reviewer</b> · {finding.reviewer}</li>
              <li><b>Source</b> · <span className="mono">closure.connectors:{finding.connector}@{finding.version}</span> · version <span className="mono">{finding.source_version}</span></li>
              <li><b>Origin decision</b> · {finding.origin}</li>
              <li><b>Status</b> · {finding.status}{finding.revoke_reason ? ` (${finding.revoke_reason})` : ""} · <span className="mono">reviewed_fact:{finding.id}</span></li>
            </ul>
          </div>
        </section>
      )}

      <section className="card"><div className="card-h"><div><h2>Case B · {cases.B.ticket}</h2><p>Same question, same model, same code. The only difference: whether the reviewed finding is retrieved.</p></div></div>
        <div className="card-b stack">
          <div className="row"><input className="field" style={{ flex: 1 }} value={qB} maxLength={500} onChange={(e) => setQB(e.target.value)} />
            {btn("B", { action: "run", case: "B", client_key: key(), question: qB }, "Compare reviewed context off vs on")}</div>
          <div className="row small chk">
            <label><input type="checkbox" checked={controls.connector_upgraded_to === "v2"} disabled={!!busy} onChange={(e) => post({ action: "controls", connector_upgraded_to: e.target.checked ? "v2" : null }, "ctl")} /> Simulate closure-sync upgrade to v2</label>
            <label><input type="checkbox" checked={!!controls.retract_act801} disabled={!!busy} onChange={(e) => post({ action: "controls", retract_act801: e.target.checked }, "ctl")} /> Provisioning retracts ACT-801</label>
            <span className="tiny muted">Controls apply to the next run.</span>
          </div>
          {pair.length === 2 && <div className="tiny muted">Run pair {pair[0].pair_key} · controls: {pair[0].controls.connector_upgraded_to ? `connector ${pair[0].controls.connector_upgraded_to}` : "connector v1"}{pair[0].controls.retract_act801 ? " · ACT-801 retracted" : ""}</div>}
          <div className="side-by-side">
            {pair.filter((p) => p.arm === "off").map((p) => <ArmView key={p.id} run={p} title="Without the reviewed finding" />)}
            {pair.filter((p) => p.arm === "on").map((p) => <ArmView key={p.id} run={p} title="With the reviewed finding" />)}
          </div>
          {!pair.length && <p className="muted small">Not run yet. Confirm the finding in case A first to see a difference.</p>}
        </div>
      </section>

      {runs.length > 0 && <details className="small"><summary>All runs ({runs.length})</summary><ul>{runs.map((r) => <li key={r.id}>#{r.id} · case {r.case_key} · {r.arm} · {r.result?.outcome?.kind ?? r.status}{r.result?.outcome?.kind === "decided" ? ` · ${usd((r.result.outcome as { allowed_minor: number }).allowed_minor)}` : ""} · {new Date(r.created_at).toLocaleString()}</li>)}</ul></details>}
    </div>
  );
}
