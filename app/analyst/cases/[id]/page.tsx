import { notFound } from "next/navigation";
import Login from "@/components/Login";
import Action from "@/components/Action";
import ReplyBox from "@/components/ReplyBox";
import RowsTable from "@/components/RowsTable";
import { currentOperator } from "@/lib/auth";
import { approvalsFor, caseEvents, getCase, latestResult, messagesFor, paymentsFor } from "@/lib/cases";
import { PLAYABLE } from "@/lib/events";
import { current, type Link } from "@/lib/engine/types";
import { caseStatusLabel, statusClass, usd } from "@/lib/view";
import { q } from "@/lib/db/pool";

export const dynamic = "force-dynamic";
const hop = (l: Link) => `${l.from.type} ${l.from.id}${l.from.label ? ` (${l.from.label})` : ""} → ${l.to.type} ${l.to.id}${l.to.label ? ` (${l.to.label})` : ""}`;
const dash = (id?: string | null) => (id ? `https://dashboard.stripe.com/test/${id.startsWith("cn_") ? "credit_notes" : id.startsWith("in_") ? "invoices" : id.startsWith("pi_") ? "payments" : "search?query="}${id.startsWith("cn_") || id.startsWith("in_") || id.startsWith("pi_") ? "/" : ""}${id}` : "#");

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await currentOperator())) return <Login next={`/analyst/cases/${id}`} />;
  const c = await getCase(id);
  if (!c) notFound();
  const [latest, events, approvals, messages] = await Promise.all([latestResult(id), caseEvents(id), approvalsFor(id), messagesFor(id)]);
  const r = latest?.result;
  const inv = r?.invoice;
  const payments = inv?.stripe ? await paymentsFor(inv.stripe.invoice_id) : [];
  const token = (await q<{ token: string }>("SELECT token FROM buyer_links WHERE case_id=$1 LIMIT 1", [id]))[0]?.token;
  const d = r?.decision;
  const applied = approvals.find((a) => a.revision === latest?.revision && (a.status === "applied" || a.status === "simulated_applied"));
  const creditStatus = approvals.some((a) => a.status === "applied") ? "issued" : approvals.some((a) => a.status === "simulated_applied") ? "simulated" : approvals.some((a) => a.status === "failed") ? "failed" : "none";
  const paid = payments.find((p) => p.status === "succeeded" && p.verified);
  const pathLinks = r ? r.identity.path.map((k) => r.identity.links.find((l) => l.key === k)!).filter(Boolean) : [];
  const otherLinks = r ? r.identity.links.filter((l) => !r.identity.path.includes(l.key)) : [];

  return (
    <>
      <p className="small"><a href="/analyst">← AR queue</a></p>
      <h1>{c.label}</h1>
      <div className="row">
        <span className={`badge ${c.mode === "live" ? "b-ok" : "b-sim"}`}>{c.mode === "live" ? "LIVE STRIPE SANDBOX" : "SIMULATED — fixture-only financial results"}</span>
        <span>Case: <span className={`badge ${statusClass(c.status)}`}>{caseStatusLabel[c.status] ?? c.status}</span></span>
        <span>Bill: <span className="badge b-neutral">{inv?.status ?? "—"}</span></span>
        <span>Credit/adjustment: <span className={`badge ${statusClass(creditStatus === "issued" ? "applied" : creditStatus)}`}>{creditStatus}</span></span>
        <span>Payment: <span className={`badge ${paid ? "b-ok" : "b-neutral"}`}>{paid ? "succeeded (verified)" : payments.some((p) => p.status === "failed") ? "last attempt failed" : "none"}</span></span>
        <span>Buyer saw bill: <span className="badge b-neutral">{c.buyer_seen_at ? `${c.buyer_seen_state}` : "not yet"}</span></span>
        <span className="muted small">rev {c.revision}</span>
      </div>
      {r?.invoice_source_note && <div className="banner b-warn">{r.invoice_source_note}</div>}
      {c.parent_case_id && <div className="banner b-sim">Isolated simulation run of <a href={`/analyst/cases/${c.parent_case_id}`}>{c.parent_case_id}</a>. No Stripe writes.</div>}

      <div className="grid2">
        <div className="panel">
          <h2>Buyer question</h2>
          {r?.question ? <blockquote>{r.question}</blockquote> : <p className="muted">No question delivered yet. Use the simulator below or the buyer link.</p>}
          {r?.extraction && <>
            <h3>AI interpretation <span className="badge b-neutral">{r.extraction.by}{r.extraction.model ? ` · ${r.extraction.model}` : ""}</span></h3>
            <p className="small">Intent <code>{r.extraction.intent}</code>. Extracted IDs (each verified verbatim against the signed text):</p>
            <ul className="small">{r.extraction.ids.map((i, n) => <li key={n}><code>{i.id}</code> {i.kind} — {i.citation.doc_id} {i.citation.clause}: “{i.citation.quote}” <span className="muted">({i.provenance})</span></li>)}</ul>
            {!!r.extraction.rejected.length && <p className="small err">Rejected: {r.extraction.rejected.map((x) => `${x.item} (${x.reason})`).join("; ")}</p>}
            {r.extraction.notes.map((n, i) => <p key={i} className="small muted">{n}</p>)}
          </>}
        </div>
        <div className="panel">
          <h2>Bill</h2>
          {inv && <table><tbody>
            <tr><td>Reference</td><td>{inv.invoice_ref} {inv.stripe ? <> · <a href={dash(inv.stripe.invoice_id)} target="_blank">{inv.stripe.number ?? inv.stripe.invoice_id}</a></> : <span className="badge b-sim">simulated</span>}</td></tr>
            <tr><td>Billed</td><td>{inv.quantity.toLocaleString()} × {usd(inv.unit_amount_minor)} = <b>{usd(inv.line_amount_minor)}</b> <span className="muted small">({inv.meter_name})</span></td></tr>
            <tr><td>Original total</td><td>{usd(inv.total_minor)}</td></tr>
            <tr><td>Credits applied</td><td>{usd(inv.prior_credit_minor)}</td></tr>
            <tr><td>Remaining</td><td><b>{usd(inv.amount_remaining_minor)}</b></td></tr>
            <tr><td>Period (UTC)</td><td>{inv.period_start.slice(0, 10)} → {inv.period_end_exclusive.slice(0, 10)} (exclusive){inv.stripe?.sandbox_period_start && <><br /><span className="muted small">Sandbox period {inv.stripe.sandbox_period_start} → {inv.stripe.sandbox_period_end}</span></>}</td></tr>
            {inv.stripe?.hosted_invoice_url && <tr><td>Hosted invoice</td><td><a href={inv.stripe.hosted_invoice_url} target="_blank">Open (buyer pays here)</a></td></tr>}
          </tbody></table>}
        </div>
      </div>

      {r && <div className="panel">
        <h2>How we matched this customer</h2>
        {r.identity.status === "hold"
          ? <div className="banner b-bad"><b>{r.identity.required_action}</b><br />{r.identity.hold_reason}<br /><span className="small">Account-scoped usage was not read; calculation and credit are withheld.</span></div>
          : <div className="banner b-ok">Verified path to <b>{r.identity.scope?.field} {r.identity.scope?.value}</b> ({r.identity.scope?.label}) via <code>{r.identity.scope?.via}</code> v{current(r.identity.links.find((l) => l.key === r.identity.scope?.via)!).version}. Only this verified scope authorized operational queries.</div>}
        <div className="trail">
          {[...pathLinks, ...otherLinks].map((l) => (
            <div className="link" key={l.key}>
              <div className="row"><span className="hop">{hop(l)}</span><span className="badge b-neutral">{l.rel}</span><span className={`badge ${statusClass(current(l).status)}`}>{current(l).status} · v{current(l).version}</span>{r.identity.path.includes(l.key) && <span className="badge b-ok">on authorizing path</span>}{l.authorizesScope && <span className="badge b-neutral">scope link</span>}</div>
              <div className="small">{current(l).note}</div>
              <div className="small muted">source {current(l).source} · record {current(l).sourceRecord} · {current(l).sourceVersion}{current(l).effectiveFrom ? ` · effective ${current(l).effectiveFrom}${current(l).effectiveThrough ? `–${current(l).effectiveThrough}` : ""}` : ""}{current(l).confirmedBy ? ` · confirmed by ${current(l).confirmedBy}` : ""}</div>
              {l.versions.length > 1 && <details className="small"><summary>Version history ({l.versions.length})</summary><ul>{l.versions.map((v) => <li key={v.version}>v{v.version} <b>{v.status}</b> {v.at} — {v.note} {v.eventId && <code>{v.eventId}</code>}</li>)}</ul></details>}
            </div>
          ))}
        </div>
        {!!r.identity.candidates.length && <>
          <h3>Similarly named candidates</h3>
          <div className="tablewrap"><table><thead><tr><th>Candidate</th><th>Verdict</th><th>Why</th></tr></thead><tbody>
            {r.identity.candidates.map((k) => <tr key={k.id}><td><code>{k.id}</code> {k.label}</td><td><span className={`badge ${k.verdict === "included" ? "b-ok" : k.verdict === "excluded" ? "b-neutral" : "b-warn"}`}>{k.verdict}</span></td><td><ul className="small" style={{ margin: 0 }}>{k.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul></td></tr>)}
          </tbody></table></div>
        </>}
      </div>}

      {r?.usage && <div className="panel">
        <h2>Why this usage counts</h2>
        {r.usage.rule.clauses.map((cl) => <blockquote key={cl.clause}><b>{cl.doc_id} {cl.clause}</b> — {cl.quote}</blockquote>)}
        <p>{r.usage.rule.statement}</p>
        <table className="funnel"><tbody>{r.usage.funnel.map((f) => <tr key={f.label}><td>{f.label}{f.note && <div className="muted small">{f.note}</div>}</td><td className="v">{f.value < 0 ? "−" : ""}{Math.abs(f.value).toLocaleString()}</td></tr>)}</tbody></table>
        {r.usage.overlays_applied.map((o) => <div key={o.event_id} className="banner b-warn small">Delivered evidence <code>{o.event_id}</code>: {o.description}</div>)}
        {r.usage.outside_scope && Object.keys(r.usage.outside_scope).length > 0 && <p className="small muted">Outside the verified scope (counts only, rows not read): {Object.entries(r.usage.outside_scope).map(([k, v]) => `${k}: ${v}`).join(", ")}. Not shown to this buyer.</p>}
        {r.usage.examples.map((ex) => <div key={ex.title}><h3>{ex.title}</h3><RowsTable rows={ex.rows} />{ex.caption && <p className="small muted">{ex.caption}</p>}</div>)}
        {r.usage.mechanism && <details><summary>Deployed code snapshot (read-only)</summary>
          <p className="small">{r.usage.mechanism.note}</p><RowsTable rows={[r.usage.mechanism.deployment]} />
          <p className="small muted">{r.usage.mechanism.snapshot_path}</p><pre>{r.usage.mechanism.snapshot}</pre></details>}
        {r.usage.excluded_items && <details><summary>Excluded items ({r.usage.excluded_items.length})</summary><RowsTable rows={r.usage.excluded_items} /></details>}
      </div>}

      {r && d && <div className="panel">
        <h2>Action and result</h2>
        <div className="grid3">
          <div><div className="kpi">{usd(d.original_minor)}</div><div className="kpi-label">Original ({d.billed_units.toLocaleString()} units)</div></div>
          <div><div className="kpi">{d.corrected_minor != null ? usd(d.corrected_minor) : "withheld"}</div><div className="kpi-label">Supported ({d.billable_units?.toLocaleString() ?? "—"} units)</div></div>
          <div><div className="kpi">{d.adjustment_minor != null ? usd(d.adjustment_minor) : "withheld"}</div><div className="kpi-label">{d.outcome === "propose_draft_reduction" ? "Draft reduction" : "Credit note"}</div></div>
          <div><div className="kpi">{d.remaining_after_minor != null ? usd(d.remaining_after_minor) : "—"}</div><div className="kpi-label">Payable after action</div></div>
        </div>
        <p>{d.rationale} {d.simulated && <span className="badge b-sim">SIMULATED</span>}</p>
        {(d.outcome === "propose_credit_note" || d.outcome === "propose_draft_reduction") && !applied && !(c.mode === "live" && inv?.origin !== "stripe_live") && (
          <Action url={`/api/cases/${id}/approve`} body={{ revision: latest!.revision }} label={`Approve ${d.outcome === "propose_credit_note" ? "credit note" : "draft reduction"} of ${usd(Math.abs(d.adjustment_minor!))} (rev ${latest!.revision})`}
            confirm={`${d.simulated ? "SIMULATED: " : "This writes to the Stripe sandbox: "}approve ${usd(Math.abs(d.adjustment_minor!))} for revision ${latest!.revision}?`} />)}
        {!!approvals.length && <><h3>Approvals</h3><div className="tablewrap"><table><thead><tr><th>Rev</th><th>Status</th><th>Amount</th><th>Result</th><th>Idempotency key</th></tr></thead><tbody>
          {approvals.map((a) => <tr key={a.revision}><td>{a.revision}</td><td><span className={`badge ${statusClass(a.status)}`}>{a.status}</span></td><td>{usd(Number(a.amount_minor))}</td>
            <td className="small">{a.credit_note_id ? <a href={dash(a.credit_note_id)} target="_blank">{a.credit_note_id}</a> : null} {a.detail ? JSON.stringify(a.detail) : ""}</td><td className="small"><code>{a.idempotency_key}</code></td></tr>)}
        </tbody></table></div></>}
        {inv?.stripe && <><h3>Payment</h3>
          <div className="tablewrap"><table><thead><tr><th>When</th><th>Status</th><th>Amount</th><th>Reference</th><th>Verified via</th></tr></thead><tbody>
            {payments.map((p, i) => <tr key={i}><td>{p.created_at.toString()}</td><td><span className={`badge ${statusClass(p.status)}`}>{p.status}</span></td><td>{p.amount_minor ? usd(Number(p.amount_minor)) : "—"}</td><td>{p.payment_ref ? <a href={dash(p.payment_ref)} target="_blank">{p.payment_ref}</a> : "—"}</td><td>{p.via}{p.event_id ? ` (${p.event_id})` : ""}</td></tr>)}
            {!payments.length && <tr><td colSpan={5} className="muted">No payment recorded. Collection is claimed only after a verified successful payment.</td></tr>}
          </tbody></table></div>
          <Action url={`/api/cases/${id}/payment`} label="Re-fetch payment state from Stripe" secondary /></>}
        {r.draft && <><h3>Buyer reply draft <span className="badge b-neutral">{r.draft.by}{r.draft.model ? ` · ${r.draft.model}` : ""}</span></h3>
          {r.draft.warnings.map((w, i) => <p key={i} className="small muted">{w}</p>)}
          <ReplyBox caseId={id} subject={r.draft.subject} body={r.draft.body} /></>}
      </div>}

      <div className="panel">
        <h2>Simulator — fixture event player</h2>
        <p className="small muted">Delivers one recorded input. Re-delivering the same event ID changes nothing. Counterfactuals that alter money are restricted to isolated simulation runs.</p>
        <table><tbody>{(PLAYABLE[c.invoice_ref] ?? []).map((p) => <tr key={p.file}><td><b>{p.label}</b><div className="small muted">{p.description} · <code>{p.file.replace("fixtures/", "")}</code></div></td>
          <td>{c.mode === "live" && !p.liveAllowed ? <span className="small muted">Use a simulation run</span> : <Action url={`/api/cases/${id}/deliver`} body={{ file: p.file }} label="Deliver" secondary />}</td></tr>)}</tbody></table>
        <div className="row" style={{ marginTop: 10 }}>
          {c.invoice_ref === "INV-NQ-11" && <Action url={`/api/cases/${id}/simulate`} label="Start isolated simulation run" secondary redirectKey="id" />}
          <Action url={`/api/cases/${id}/recompute`} label="Recompute from sources" secondary />
          {token && <a href={`/buyer/${token}`} target="_blank">Open buyer view ↗</a>}
        </div>
      </div>

      {r && <div className="panel">
        <h2>Decision trace (internal audit record)</h2>
        <table><tbody>
          <tr><td>Revision</td><td>{latest!.revision} · computed {r.computed_at}</td></tr>
          <tr><td>Inputs delivered</td><td>{events.map((e) => <div key={e.event_id}><code>{e.event_id}</code> {e.type} <span className="muted small">by {e.delivered_by} at {String(e.delivered_at)}</span></div>)}</td></tr>
          <tr><td>Bill source</td><td>{inv?.origin === "stripe_live" ? `Stripe sandbox ${inv.stripe?.invoice_id} / line ${inv.stripe?.line_item_id} (livemode=${String(inv.stripe?.livemode)})` : "Logical fixture bill (SIMULATED)"}</td></tr>
          <tr><td>Identity</td><td>{r.identity.status} · path {r.identity.path.join(" → ") || "—"}</td></tr>
          <tr><td>Rule</td><td>{r.usage?.rule.clauses.map((x) => `${x.doc_id} ${x.clause}`).join(", ") ?? "—"}</td></tr>
          <tr><td>Counts</td><td>{r.usage?.funnel.map((f) => `${f.label}: ${f.value}`).join(" · ") ?? "withheld"}</td></tr>
          <tr><td>Arithmetic</td><td>{d?.billable_units ?? "—"} × {d ? d.unit_amount_minor : ""}¢ = {d?.corrected_minor ?? "—"}¢; adjustment {d?.adjustment_minor ?? "—"}¢ (integer minor units)</td></tr>
          <tr><td>Human approval</td><td>{approvals.map((a) => `rev ${a.revision} ${a.status} by ${a.approved_by} at ${String(a.approved_at)}`).join("; ") || "none"}</td></tr>
          <tr><td>Stripe IDs</td><td>{[inv?.stripe?.invoice_id, inv?.stripe?.line_item_id, inv?.stripe?.customer_id, ...approvals.map((a) => a.credit_note_id), ...payments.map((p) => p.payment_ref)].filter(Boolean).join(", ") || "—"}</td></tr>
        </tbody></table>
        <details><summary>Sources accessed ({r.access_log.length} reads)</summary><RowsTable rows={r.access_log.map((a) => ({ source: a.source, filter: JSON.stringify(a.filter), rows: a.rows, scoped: a.scoped }))} /></details>
      </div>}

      <div className="panel">
        <h2>Conversation</h2>
        {messages.map((m) => <div key={m.id} style={{ marginBottom: 10 }}><span className={`badge ${m.role === "buyer" ? "b-warn" : "b-ok"}`}>{m.role}</span> <b>{m.subject}</b> <span className="muted small">{String(m.created_at)}</span><pre>{m.body}</pre></div>)}
        {!messages.length && <p className="muted">No messages yet.</p>}
      </div>
    </>
  );
}
