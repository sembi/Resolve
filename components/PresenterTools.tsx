"use client";
import { useCallback, useEffect, useState } from "react";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
async function call(url: string, body?: unknown, method = "POST") {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
}
const outcomeLabel = (o?: string | null) => ({ propose_credit_note: "credit proposed", propose_draft_reduction: "reduction proposed", explain_no_change: "no change", identity_hold: "on hold", evidence_hold: "evidence hold" } as Record<string, string>)[o ?? ""] ?? "no question yet";

/** Presenter-only controls: extra threads, remembered matches, isolated what-if runs. */
export default function PresenterTools() {
  const [data, setData] = useState<Any | null>(null);
  const [facts, setFacts] = useState<Any[]>([]);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ t: string; bad?: boolean } | null>(null);
  const [mode, setMode] = useState("use");
  const load = useCallback(async () => {
    try {
      const [t, f] = await Promise.all([call("/api/presenter/threads", undefined, "GET"), call("/api/presenter/facts", undefined, "GET")]);
      setData(t); setFacts(f.facts);
      setMsg((m) => (m?.bad && m.t.startsWith("Presenter tools:") ? null : m));
    } catch (e) { setMsg({ t: `Presenter tools: ${(e as Error).message}`, bad: true }); }
  }, []);
  useEffect(() => {
    load();
    // Setup steps below (migrate, import, seed) can make these reads possible; reload after each one.
    const again = () => load();
    window.addEventListener("resolve:setup-changed", again);
    return () => window.removeEventListener("resolve:setup-changed", again);
  }, [load]);
  const run = async (label: string, fn: () => Promise<Any>, done?: (j: Any) => string) => {
    setBusy(label); setMsg(null);
    try { const j = await fn(); setMsg({ t: done ? done(j) : `${label}: done` }); } catch (e) { setMsg({ t: `${label}: ${(e as Error).message}`, bad: true }); }
    await load(); setBusy("");
  };
  const cases: Any[] = data?.cases ?? [];
  const threads = cases.filter((c) => c.kind === "thread");
  const whatifs = cases.filter((c) => c.kind === "whatif");
  const primary = threads.find((c) => c.seller === "Relaydesk" && c.thread_role === "primary" && !c.archived_at);
  const B = ({ label, onClick, kind = "secondary" }: { label: string; onClick: () => void; kind?: string }) =>
    <button className={kind} disabled={!!busy} onClick={onClick}>{busy === label && <span className="spin" />}{label}</button>;

  if (!data) return <div className="status-line">{msg ? <span className="err">{msg.t}</span> : <><span className="spin" /> Loading…</>}</div>;
  return (
    <div className="stack" style={{ gap: 18 }}>
      {msg && <div className={`status-line${msg.bad ? " bad" : ""}`}>{msg.t}</div>}

      <section className="card">
        <div className="card-h"><div><h2>Conversations</h2><p>Open a customer link in a private window to play the buyer. Archived threads keep their history.</p></div>
          <B label="Create case B (new North Quay thread)" onClick={() => run("Create case B (new North Quay thread)", () => call("/api/presenter/case-b"), (j) => `Case B created: ${j.id}`)} /></div>
        <div className="card-b"><div className="tablewrap"><table className="table-hover">
          <thead><tr><th>Thread</th><th>Status</th><th>Memory</th><th></th></tr></thead>
          <tbody>{threads.map((c) => (
            <tr key={c.id}>
              <td><b>{c.seller}</b> · <span className="mono small">{c.invoice_ref}</span> <span className="small muted">{c.thread_role === "secondary" ? "case B / follow-up" : c.thread_role}{c.mode === "simulation" ? " · simulated" : c.invoice_id ? " · Stripe sandbox" : " · not bound to Stripe"}</span>{c.archived_at && <span className="pill p-neutral" style={{ marginLeft: 6 }}>archived</span>}<div className="tiny faint mono">{c.id}</div></td>
              <td className="small">{outcomeLabel(c.outcome)}</td>
              <td className="small">{c.memory ?? "—"}</td>
              <td className="right nowrap">
                <a className="btn ghost" href={`/analyst/cases/${c.id}`}>Analyst view</a>
                {c.token && <a className="btn secondary" href={`/buyer/${c.token}`} target="_blank" rel="noreferrer">Customer link ↗</a>}
              </td>
            </tr>))}</tbody>
        </table></div></div>
      </section>

      <section className="card">
        <div className="card-h"><div><h2>Remembered customer matches</h2><p>Saved by an analyst from a verified thread. Every reuse is rechecked against current records; revoking one puts open threads on hold before usage is read.</p></div></div>
        <div className="card-b">
          {facts.length ? facts.map((f) => (
            <div key={f.id} className="fact-row">
              <div className="grow">
                <div><b>{f.seller}</b> · {f.agreement_id} covers <b>{f.scope_label ?? f.scope_value}</b> <span className={`pill ${f.status === "active" ? "p-ok" : "p-bad"}`}>{f.status}</span></div>
                <div className="tiny muted">Authority {f.source_record} <span className="mono">{f.source_version}</span> · agreement <span className="mono">{f.agreement_version}</span> · effective {f.effective_from ?? "?"} – {f.effective_through ?? "open"} · reviewed by {f.reviewer} in <a href={`/analyst/cases/${f.origin_case}`}>{f.origin_case}</a>{f.revoke_reason ? ` · revoked: ${f.revoke_reason}` : ""}</div>
                {!!f.uses?.length && <div className="tiny muted">Used by: {f.uses.map((u: Any) => `${u.case_id} rev ${u.revision} (${u.outcome})`).join(" · ")}</div>}
              </div>
              {f.status === "active"
                ? <B label={`Revoke #${f.id}`} kind="danger" onClick={() => run(`Revoke #${f.id}`, () => call("/api/presenter/facts", { id: f.id, status: "revoked", reason: "Provisioning asked to reconfirm the activation" }), (j) => `Revoked. Recomputed ${j.recomputed.length} thread(s).`)} />
                : <B label={`Restore #${f.id}`} onClick={() => run(`Restore #${f.id}`, () => call("/api/presenter/facts", { id: f.id, status: "active" }), (j) => `Restored. Recomputed ${j.recomputed.length} thread(s).`)} />}
            </div>)) : <p className="small muted">None yet. In case A, the analyst clicks “Save this customer match for future cases”.</p>}
        </div>
      </section>

      <section className="card">
        <div className="card-h"><div><h2>What-if runs</h2><p>Isolated copies for trying recorded events (retract or confirm ACT-801, late audit corrections). No Stripe writes, no memory writes, not shown in the inbox.</p></div>
          <div className="row">
            <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Memory in the run">
              <option value="use">Memory: use</option><option value="ignore">Memory: ignore</option><option value="revoked">Memory: revoked</option>
            </select>
            {primary && <B label="Start what-if run" kind="" onClick={() => run("Start what-if run", () => call(`/api/cases/${primary.id}/simulate`, { memory_mode: mode }), (j) => `What-if run ${j.id} created`)} />}
          </div></div>
        <div className="card-b stack">
          {whatifs.slice(0, 6).map((w) => (
            <div key={w.id} className="card flat" style={{ margin: 0 }}><div className="card-b">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <div><b>{w.invoice_ref}</b> <span className="mono tiny">{w.id}</span> <span className="pill p-sim">memory: {w.memory_mode ?? "use"}</span> <span className="small muted">{outcomeLabel(w.outcome)}</span></div>
                <a className="btn ghost" href={`/analyst/cases/${w.id}`}>Open run</a>
              </div>
              <div className="chips" style={{ marginTop: 10 }}>
                {(data.playable[w.invoice_ref] ?? []).map((p: Any) => (
                  <button key={p.file} className="chip-btn" disabled={!!busy} title={p.description}
                    onClick={() => run(p.label, () => call(`/api/cases/${w.id}/deliver`, { file: p.file }), (j) => j.duplicate ? "Already delivered. Nothing changed." : `${p.label}: delivered → ${outcomeLabel(j.outcome)}`)}>
                    {busy === p.label && <span className="spin" />}{p.label}</button>))}
              </div>
            </div></div>
          ))}
          {!whatifs.length && <p className="small muted">No what-if runs yet.</p>}
        </div>
      </section>
    </div>
  );
}
