import Trace from "./Trace";
import { decisionTrace } from "@/lib/trace";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import ReplyBox from "./ReplyBox";
import RowsTable from "./RowsTable";
import Icon from "./Icon";
import Thread from "./Thread";
import Drawer from "./Drawer";
import DecisionCard, { basisRows, customerLine } from "./DecisionCard";
import { Disclosure, IdentityChain, Pill, chainLinks, toneFor } from "./ui";
import { approvalsFor, caseEvents, getCase, latestResult, messagesFor, paymentsFor } from "@/lib/cases";
import { turnsFor } from "@/lib/assistant/turn";
import { current, type CaseResult } from "@/lib/engine/types";
import { day, nodeLabel, rel, sourceLabel, threadStatus, usd, when } from "@/lib/view";
import { q } from "@/lib/db/pool";

const dash = (id?: string | null) => {
  if (!id) return "#";
  const kind = id.startsWith("cn_") ? "credit_notes" : id.startsWith("in_") ? "invoices" : id.startsWith("pi_") ? "payments" : null;
  return kind ? `https://dashboard.stripe.com/test/${kind}/${id}` : `https://dashboard.stripe.com/test/search?query=${id}`;
};

function SourceRecords({ r }: { r: CaseResult }) {
  const chain = chainLinks(r.identity);
  const chained = new Set(chain.map((l) => l.key));
  const links = [...chain, ...r.identity.links.filter((l) => !chained.has(l.key))];
  const line = customerLine(r);
  const noun = r.invoice.meter_name === "ticket_outcome" ? "ticket" : "delivery";
  return (
    <>
      {line && <p className="lead">{line}</p>}
      <div className="tablewrap"><table className="src-table">
        <thead><tr><th>Source</th><th>Native record</th><th>What it establishes</th></tr></thead>
        <tbody>{links.map((l) => { const v = current(l); return (
          <tr key={l.key} className={v.status !== "verified" ? "weak" : ""}>
            <td>{sourceLabel(v.source)}</td>
            <td><span className="mono">{v.sourceRecord}</span><div className="tiny faint mono">v{l.versions.length} · {v.sourceVersion}</div>{v.effectiveFrom && <div className="tiny muted">effective {v.effectiveFrom}{v.effectiveThrough ? ` – ${v.effectiveThrough}` : ""}</div>}</td>
            <td>{nodeLabel(l.from.type)} <b>{l.from.label && l.from.label !== "fixture bill" ? l.from.label : l.from.id}</b> {rel(l.rel)} {nodeLabel(l.to.type)} <b>{l.to.label ?? l.to.id}</b> <Pill tone={toneFor(v.status)}>{v.status}</Pill>{v.confirmedBy && <div className="tiny muted">confirmed by {v.confirmedBy}</div>}</td>
          </tr>); })}</tbody>
      </table></div>

      {r.usage && <>
        <h3>From billed events to billable {noun}s</h3>
        <div className="basis wide">{basisRows(r).map((b) => <div key={b.label} className={`b-row ${b.kind}`}><span>{b.label}{r.usage!.funnel.find((f) => f.label === b.raw)?.note ? <span className="tiny faint"> · {r.usage!.funnel.find((f) => f.label === b.raw)!.note}</span> : null}</span><span className="b-num">{b.value < 0 ? "−" : ""}{Math.abs(b.value).toLocaleString()}</span><span className="b-amt">{b.amount ?? ""}</span></div>)}</div>
        {r.usage.rule.clauses.map((c) => <div className="quote" key={c.clause}><div className="qh"><b>{c.doc_id} {c.clause}</b><Pill tone="ok">signed text, verbatim</Pill></div><div className="qt">{c.quote}</div></div>)}
        <h3>One {noun}, normalized</h3>
        <p className="small muted">Several source rows describe one {noun}. They are counted once, and only if the agreement allows it.</p>
        {r.usage.examples.map((ex) => <Disclosure key={ex.title} summary={ex.title} hint={`${ex.rows.length} rows`} open={/outbox|scans/i.test(ex.title)}><RowsTable rows={ex.rows} />{ex.caption && <p className="small muted" style={{ marginTop: 6 }}>{ex.caption}</p>}</Disclosure>)}
        {r.usage.outside_scope && Object.keys(r.usage.outside_scope).length > 0 && <p className="small"><Icon name="shield" size={13} /> Rows belonging to other accounts were counted but never read: {Object.entries(r.usage.outside_scope).map(([k, v]) => `${k} (${v})`).join(", ")}.</p>}
      </>}

      <h3>How we matched this customer</h3>
      <IdentityChain identity={r.identity} />
      {!!r.identity.candidates.length && <>
        <h3>Similar names we checked</h3>
        {r.identity.candidates.map((k) => <div key={k.id} className="cand"><b>{k.label}</b> <span className="mono tiny">{k.id}</span> <Pill tone={k.verdict === "included" ? "ok" : k.verdict === "excluded" ? "neutral" : "bad"}>{k.verdict === "included" ? "covered" : k.verdict}</Pill><ul className="small muted">{k.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul></div>)}
      </>}
      {r.usage?.mechanism && <Disclosure summary={<><Icon name="code" size={14} /> Why the meter over-counted (deployed code snapshot)</>} hint="read-only">
        <p className="small">{r.usage.mechanism.note}</p><RowsTable rows={[r.usage.mechanism.deployment]} />
        <p className="tiny muted mono">{r.usage.mechanism.snapshot_path}</p><pre>{r.usage.mechanism.snapshot}</pre>
      </Disclosure>}
    </>
  );
}

/** One case: conversation, decision card and evidence drawers. Shared by the operator analyst page and a judge's AR step. */
export default async function CaseView({ id, back, extra, after, decisionFirst }: { id: string; back: { href: string; label: string }; extra?: ReactNode; after?: ReactNode; decisionFirst?: boolean }) {
  const c = await getCase(id);
  if (!c) notFound();
  const [latest, events, approvals, messages, turns] = await Promise.all([latestResult(id), caseEvents(id), approvalsFor(id), messagesFor(id), turnsFor(id)]);
  const r = latest?.result;
  const inv = r?.invoice;
  const payments = inv?.stripe ? await paymentsFor(inv.stripe.invoice_id) : [];
  const token = (await q<{ token: string }>("SELECT token FROM buyer_links WHERE case_id=$1 LIMIT 1", [id]))[0]?.token;
  const revisions = await q<{ revision: number; computed_at: string; outcome: string; memory: string | null }>("SELECT revision, computed_at, result->'decision'->>'outcome' outcome, result->'memory'->>'outcome' memory FROM case_results WHERE case_id=$1 ORDER BY revision DESC", [id]);
  const auditRows = await q<{ at: string; actor: string; action: string; detail: unknown }>("SELECT at, actor, action, detail FROM audit_log WHERE case_id=$1 ORDER BY id DESC LIMIT 60", [id]);
  const memorySaved = r?.identity.scope ? !!(await q("SELECT 1 FROM reviewed_facts WHERE kind='customer_match' AND workspace_id IS NOT DISTINCT FROM $4 AND seller=$1 AND debtor_id=$2 AND scope_value=$3 AND status='active'", [c.seller, inv!.erp_debtor_id, r.identity.scope.value, c.workspace_id])).length : false;
  const customer = inv?.customer_label ?? c.invoice_ref;
  const live = c.mode === "live";
  const st = threadStatus(c.status, r?.decision.outcome);

  const history = r && (
    <>
      <h3 style={{ marginTop: 0 }}>What Resolve did</h3>
      <Trace steps={decisionTrace(r, approvals, payments)} />
      <h3>Revisions</h3>
      <ul className="timeline">{revisions.map((v) => <li key={v.revision} className={v.outcome === "identity_hold" ? "t-bad" : "t-ok"}><div className="tt">Revision {v.revision} · {v.outcome.replace(/_/g, " ")}{v.memory && v.memory !== "none" ? ` · memory ${v.memory}` : ""}</div><div className="tm">{when(v.computed_at)}</div></li>)}</ul>
      <h3>Approvals and payments</h3>
      {approvals.length || payments.length ? <ul className="timeline">
        {approvals.map((a) => <li key={a.revision} className={a.status.includes("applied") ? "t-ok" : a.status === "failed" ? "t-bad" : ""}><div className="tt">Revision {a.revision} · {a.status.replace(/_/g, " ")} · {usd(Number(a.amount_minor))}</div><div className="tm">{a.approved_by} · {when(a.approved_at)}{a.credit_note_id && <> · <a className="mono" href={dash(a.credit_note_id)} target="_blank" rel="noreferrer">{a.credit_note_id}</a></>}</div><div className="tm mono">{a.idempotency_key}</div>{a.status === "failed" && <div className="tm err">{String((a.detail as { error?: string } | null)?.error ?? "")}</div>}</li>)}
        {payments.map((p, i) => <li key={`p${i}`} className={p.status === "succeeded" ? "t-ok" : "t-bad"}><div className="tt">Payment {p.status} {p.amount_minor ? usd(Number(p.amount_minor)) : ""}</div><div className="tm">{when(p.created_at)} · via {p.via}{p.payment_ref && <> · <a className="mono" href={dash(p.payment_ref)} target="_blank" rel="noreferrer">{p.payment_ref}</a></>}</div></li>)}
      </ul> : <p className="small muted">None yet.</p>}
      <h3>Inputs delivered</h3>
      <ul className="timeline">{events.map((e) => <li key={e.event_id}><div className="tt">{e.type.replace(/_/g, " ")}</div><div className="tm"><span className="mono">{e.event_id}</span> · {e.source} · by {e.delivered_by} · {when(e.delivered_at)}</div></li>)}</ul>
      {inv?.stripe && <><h3>Stripe objects</h3><div className="kv small">
        <div>Invoice</div><div><a className="mono" href={dash(inv.stripe.invoice_id)} target="_blank" rel="noreferrer">{inv.stripe.invoice_id}</a> · {inv.stripe.number} · {inv.status} · livemode={String(inv.stripe.livemode)}</div>
        <div>Metered line</div><div className="mono">{inv.stripe.line_item_id}</div>
        <div>Remaining</div><div>{usd(inv.amount_remaining_minor)} of {usd(inv.total_minor)}</div>
      </div></>}
      <h3>Audit log</h3>
      <div className="tablewrap"><table><tbody>{auditRows.map((a, i) => <tr key={i}><td className="nowrap tiny">{when(a.at)}</td><td className="small">{a.actor}</td><td className="small"><b>{a.action.replace(/_/g, " ")}</b></td><td className="tiny mono" style={{ wordBreak: "break-all" }}>{JSON.stringify(a.detail).slice(0, 160)}</td></tr>)}</tbody></table></div>
      <Disclosure summary="Sources accessed on this revision" hint={`${r.access_log.length} reads`}><RowsTable rows={r.access_log.map((a) => ({ source: a.source, filter: JSON.stringify(a.filter), rows: a.rows, scoped: a.scoped }))} /></Disclosure>
    </>
  );

  return (
    <>
      <div className="crumbs"><a href={back.href}>{back.label}</a><span>›</span><span>{customer}</span></div>
      <div className="page-head">
        <div>
          <h1>{c.kind === "whatif" ? <>What-if run · {customer}</> : customer}</h1>
          <div className="sub row" style={{ gap: 8 }}>{c.seller} · <span className="mono">{inv?.stripe?.number ?? c.invoice_ref}</span>{inv && <> · {usd(inv.total_minor)}</>} <Pill tone={st.tone} dot>{st.label}</Pill>{!live && <Pill tone="sim">simulated</Pill>}{c.archived_at && <Pill tone="neutral">archived</Pill>}</div>
        </div>
        {token && c.kind === "thread" && <a className="btn secondary" href={`/buyer/${token}`} target="_blank" rel="noreferrer"><Icon name="user" size={14} />Open customer view</a>}
      </div>
      {c.kind === "whatif" && <div className="status-line"><Pill tone="sim" dot>Isolated</Pill> What-if copy of the real thread · memory: {c.memory_mode ?? "use"} · no Stripe writes · not counted in the inbox.</div>}

      {decisionFirst ? (() => {
        const lastQ = [...messages].reverse().find((m) => m.role === "buyer");
        // Only what the buyer actually received; a held model draft is internal and labelled in the full thread.
        const lastA = lastQ ? messages.find((m) => m.id > lastQ.id && m.role === "assistant" && m.visibility === "buyer") : undefined;
        return (
          <div className="stack">
            {extra}
            {r && <section className="card trace-card"><Trace steps={decisionTrace(r, approvals, payments)} /></section>}
            <div className="case-grid">
              <div className="stack">
                {r && latest ? (
                  <DecisionCard caseId={id} r={r} revision={latest.revision} approvals={approvals} payments={payments} live={live} kind={c.kind} memorySaved={memorySaved} compact
                    drawers={<>
                      <Drawer label="See source records" icon="file" title="Which customer records belong to this bill?"><SourceRecords r={r} /></Drawer>
                      <Drawer label="View decision history" icon="clock" title="Decision history">{history}</Drawer>
                    </>} />
                ) : <section className="card"><div className="card-b empty"><Icon name="chat" size={22} /><h2>Nothing to decide yet</h2><p className="small muted">The investigation starts when the customer asks a question.</p>{token && <a className="btn secondary" href={`/buyer/${token}`}>Open customer view</a>}</div></section>}
              </div>
              <aside className="stack">
                <section className="card">
                  <div className="card-h"><div><h2>Conversation</h2><p>{messages.filter((m) => m.visibility === "buyer").length} messages with {customer}</p></div></div>
                  <div className="card-b stack">
                    {lastQ ? <>
                      <div className="msg-mini buyer"><span className="avatar sm">{customer[0]}</span><div><div className="tiny muted">{customer} · latest question</div><p>{lastQ.body}</p></div></div>
                      {lastA && <div className="msg-mini"><span className="avatar sm alt">{c.seller[0]}</span><div><div className="tiny muted">Billing assistant · delivered to the buyer</div><p>{lastA.body}</p></div></div>}
                    </> : <p className="small muted">No messages yet.</p>}
                    <Disclosure summary="Full conversation">
                      <Thread messages={messages} turns={turns} seller={c.seller} customer={customer} view="analyst" />
                      <Disclosure summary={<span className="small"><Icon name="chat" size={13} /> Reply as the billing team</span>}>
                        <ReplyBox caseId={id} subject="" body="" />
                      </Disclosure>
                    </Disclosure>
                  </div>
                </section>
                {r && <p className="tiny faint" style={{ padding: "0 4px" }}>Revision {latest!.revision} · computed {when(r.computed_at)}{inv && <> · service period {day(inv.period_start)}</>}</p>}
              </aside>
            </div>
            {after}
          </div>
        );
      })() : <div className="ws-grid">
        <section className="card">
          <div className="card-h"><div><h2>Conversation</h2><p>Exactly what {customer} sees, plus how each answer was produced.</p></div></div>
          <div className="card-b">
            <Thread messages={messages} turns={turns} seller={c.seller} customer={customer} view="analyst" />
            <Disclosure summary={<span className="small"><Icon name="chat" size={13} /> Reply as the billing team</span>}>
              <ReplyBox caseId={id} subject="" body="" />
            </Disclosure>
          </div>
        </section>
        <div className="ws-side">
          {extra}
          {r && latest ? (
            <DecisionCard caseId={id} r={r} revision={latest.revision} approvals={approvals} payments={payments} live={live} kind={c.kind} memorySaved={memorySaved}
              drawers={<>
                <Drawer label="See source records" icon="file" title="Which customer records belong to this bill?"><SourceRecords r={r} /></Drawer>
                <Drawer label="View decision history" icon="clock" title="Decision history">{history}</Drawer>
              </>} />
          ) : <section className="card"><div className="card-b"><p className="muted">Nothing to decide yet. The investigation starts when the customer asks a question.</p></div></section>}
          {r && <p className="tiny faint" style={{ padding: "0 4px" }}>Revision {latest!.revision} · computed {when(r.computed_at)}{inv && <> · service period {day(inv.period_start)}</>}</p>}
        </div>
      </div>}
    </>
  );
}
