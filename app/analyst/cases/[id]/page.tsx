import { notFound } from "next/navigation";
import Login from "@/components/Login";
import Action from "@/components/Action";
import ReplyBox from "@/components/ReplyBox";
import RowsTable from "@/components/RowsTable";
import Tabs from "@/components/Tabs";
import Icon from "@/components/Icon";
import { Bubble, Callout, Card, chainLinks, Disclosure, FunnelBars, IdentityChain, MoneySummary, Pill, Stepper, toneFor, type StepState } from "@/components/ui";
import { currentOperator } from "@/lib/auth";
import { approvalsFor, caseEvents, getCase, latestResult, messagesFor, paymentsFor } from "@/lib/cases";
import { PLAYABLE } from "@/lib/events";
import { current } from "@/lib/engine/types";
import { caseStatusLabel, day, intent, nodeIcon, nodeLabel, outcome, rel, sourceLabel, usd, when } from "@/lib/view";
import { q } from "@/lib/db/pool";

export const dynamic = "force-dynamic";
const dash = (id?: string | null) => {
  if (!id) return "#";
  const kind = id.startsWith("cn_") ? "credit_notes" : id.startsWith("in_") ? "invoices" : id.startsWith("pi_") ? "payments" : id.startsWith("cus_") ? "customers" : null;
  return kind ? `https://dashboard.stripe.com/test/${kind}/${id}` : `https://dashboard.stripe.com/test/search?query=${id}`;
};
const TIME_KEYS = ["occurred_at", "completed_at", "service_date", "scanned_at", "signed_at", "at"];
const TITLE_KEYS = ["action", "outcome", "movement", "status", "meter_name"];

function ExampleView({ ex }: { ex: { title: string; rows: Record<string, unknown>[]; caption?: string } }) {
  const tk = TIME_KEYS.find((k) => ex.rows.every((r) => r[k] != null));
  const ttl = TITLE_KEYS.find((k) => ex.rows.every((r) => r[k] != null));
  return (
    <div style={{ marginBottom: 18 }}>
      <h3 style={{ marginTop: 0 }}>{ex.title}</h3>
      {tk && ttl ? (
        <ul className="timeline">
          {[...ex.rows].sort((a, b) => String(a[tk]).localeCompare(String(b[tk]))).map((r, i) => {
            const s = JSON.stringify(r);
            const tone = /employee|staff|handoff|handed_to/.test(s) ? "t-bad" : /autonomous|resolved_by_agent|signed|delivered/.test(s) ? "t-ok" : "";
            const who = (r.actor_kind ?? r.agent_name ?? r.signed_by ?? "") as string;
            const idv = (r.activity_id ?? r.emission_id ?? r.run_id ?? r.scan_id ?? r.receipt_id ?? r.delivery_ref ?? "") as string;
            return <li key={i} className={tone}><div className="tt">{String(r[ttl]).replace(/_/g, " ")}{who ? <span className="muted" style={{ fontWeight: 400 }}> · {String(who).replace(/_/g, " ")}</span> : null}</div><div className="tm">{String(r[tk])}{idv ? <> · <span className="mono">{idv}</span></> : null}</div></li>;
          })}
        </ul>
      ) : <RowsTable rows={ex.rows} />}
      {ex.caption && <Callout tone="warn">{ex.caption}</Callout>}
      {tk && ttl && <Disclosure summary="Raw source rows" hint={`${ex.rows.length}`}><RowsTable rows={ex.rows} /></Disclosure>}
    </div>
  );
}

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
  const live = c.mode === "live";
  const applied = approvals.find((a) => a.revision === latest?.revision && (a.status === "applied" || a.status === "simulated_applied"));
  const anyApplied = approvals.find((a) => a.status === "applied" || a.status === "simulated_applied");
  const creditNote = approvals.find((a) => a.credit_note_id)?.credit_note_id;
  const paid = payments.find((p) => p.status === "succeeded" && p.verified);
  const failedPay = payments.some((p) => p.status === "failed");
  const replied = messages.some((m) => m.role === "analyst");
  const hold = r?.identity.status === "hold";
  const isProposal = d && (d.outcome === "propose_credit_note" || d.outcome === "propose_draft_reduction");
  const unboundLive = live && inv?.origin !== "stripe_live";
  const seller = c.seller;
  const customer = inv?.customer_label ?? c.label.split(" · ")[1] ?? c.label;
  const isCredit = d?.outcome === "propose_credit_note";

  const st = (done: boolean, cur: boolean, blocked = false): StepState => (blocked ? "blocked" : done ? "done" : cur ? "current" : "todo");
  const qDone = !!r?.question;
  const invDone = qDone && !hold && !!d;
  const apprDone = !!anyApplied || (invDone && !isProposal);
  const steps = [
    { label: "Buyer asked", state: st(qDone, !qDone), hint: qDone ? "question received" : "waiting" },
    { label: "Investigated", state: st(invDone, qDone && !hold, qDone && hold), hint: hold ? "identity not confirmed" : invDone ? outcome(d!.outcome) : undefined },
    { label: "Analyst approved", state: st(apprDone, invDone && !apprDone), hint: anyApplied ? `rev ${anyApplied.revision}` : undefined },
    { label: live ? "Credit note issued" : "Bill corrected", state: st(!!anyApplied || (apprDone && !isProposal), false), hint: creditNote ? creditNote.slice(0, 14) + "…" : anyApplied && !live ? "simulated" : undefined },
    { label: "Reply sent", state: st(replied, apprDone && !replied) },
    ...(live ? [{ label: "Paid", state: st(!!paid, !!anyApplied && !paid), hint: paid ? "verified by Stripe" : failedPay ? "last attempt failed" : undefined }] : []),
  ];

  const byKey = new Map((r?.identity.links ?? []).map((l) => [l.key, l]));
  const chained = new Set(r ? chainLinks(r.identity).map((l) => l.key) : []);
  const supporting = (r?.identity.links ?? []).filter((l) => !chained.has(l.key));
  const playable = PLAYABLE[c.invoice_ref] ?? [];

  return (
    <>
      <div className="crumbs"><a href="/analyst">Disputes</a><span>›</span><span>{c.invoice_ref}</span></div>
      <div className="page-head">
        <div>
          <div className="row" style={{ marginBottom: 6 }}>
            {live ? <Pill tone="live" dot>Live Stripe sandbox</Pill> : <Pill tone="sim" dot>Simulated · fixture data only</Pill>}
            <Pill tone={c.status === "awaiting_approval" ? "info" : toneFor(c.status)}>{caseStatusLabel[c.status] ?? c.status}</Pill>
          </div>
          <h1>{c.parent_case_id ? <>What-if run · {customer}</> : customer}</h1>
          <div className="sub">{seller} · bill <span className="mono">{c.invoice_ref}</span>{inv && <> · {inv.quantity.toLocaleString()} {inv.meter_name.replace(/_/g, " ")}s at {usd(inv.unit_amount_minor)}</>}</div>
        </div>
        <div className="row">
          {token && <a className="btn secondary" href={`/buyer/${token}`} target="_blank"><Icon name="user" size={14} />Open buyer view</a>}
        </div>
      </div>

      <div className="card"><div className="card-b"><Stepper steps={steps} /></div></div>

      {r?.invoice_source_note && <Callout tone="warn">{r.invoice_source_note}</Callout>}
      {c.parent_case_id && <Callout tone="sim" title="Isolated what-if run">A copy of <a href={`/analyst/cases/${c.parent_case_id}`}>the live case</a> for trying counterfactuals. Nothing here writes to Stripe.</Callout>}

      {r && d && (
        <Card className="accent" title="Resolution" sub={hold ? "Resolve stopped before reading any usage." : "What was billed, what the signed contract supports, and the fix."}>
          {!qDone && <Callout title="Waiting for the buyer's question">Open the buyer view and send the question, or deliver it from the <b>What-if</b> tab. The numbers below are computed from the sources already.</Callout>}
          {hold ? (
            <Callout tone="bad" title={r.identity.required_action ?? "Identity not confirmed"}>
              <p>{r.identity.hold_reason}</p>
              <p className="small">Resolve did not read account-level usage, calculated nothing and will not issue a credit until a source system confirms which workspace this agreement covers. See <b>How we matched this customer</b>.</p>
            </Callout>
          ) : (
            <>
              <MoneySummary cells={[
                { label: "Billed", value: usd(d.original_minor), hint: `${d.billed_units.toLocaleString()} units`, kind: anyApplied ? "strike" : undefined },
                { label: "Supported by contract", value: d.corrected_minor != null ? usd(d.corrected_minor) : "—", hint: d.billable_units != null ? `${d.billable_units.toLocaleString()} eligible units` : undefined },
                { label: isCredit ? "Credit note" : d.outcome === "propose_draft_reduction" ? "Reduction" : "Change", value: d.adjustment_minor ? usd(d.adjustment_minor) : usd(0), kind: "neg", hint: d.simulated ? "simulated" : live ? "Stripe credit note" : undefined },
                { label: isCredit ? "Customer pays" : "Corrected bill", value: d.remaining_after_minor != null ? usd(d.remaining_after_minor) : "—", kind: "key", hint: paid ? "paid ✓" : undefined },
              ]} />
              <p className="verdict">{d.rationale} {d.simulated && <Pill tone="sim">SIMULATED</Pill>}</p>
              <hr className="divider" />
              {applied || anyApplied ? (
                <Callout tone="ok" title={live ? "Credit note issued in Stripe" : "Correction approved (simulated)"}>
                  {creditNote && <p>Credit note <a href={dash(creditNote)} target="_blank" className="mono">{creditNote}</a> · original {usd(d.original_minor)} stays visible on the invoice; {usd(inv?.amount_remaining_minor ?? 0)} remaining.</p>}
                  <p className="small muted">Approved by {anyApplied!.approved_by} · {when(anyApplied!.approved_at)}. Approving the same revision again takes no new action (idempotency key <span className="mono">{anyApplied!.idempotency_key}</span>).</p>
                  {live && <p className="small">Payment: {paid ? <Pill tone="ok" dot>Paid · verified with Stripe</Pill> : failedPay ? <Pill tone="bad" dot>Last attempt failed · amount still open</Pill> : <Pill tone="warn" dot>Waiting for the buyer to pay</Pill>}</p>}
                </Callout>
              ) : isProposal && unboundLive ? (
                <Callout tone="warn" title="Prepare the sandbox invoice first">This live case is not yet bound to a real Stripe invoice. Run <b>Prepare demo invoice</b> on <a href="/setup">Setup</a>.</Callout>
              ) : isProposal ? (
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <div className="small muted" style={{ maxWidth: 520 }}>{d.simulated ? "Simulated: records the approval and updates the simulated bill. Nothing is sent to Stripe." : "Creates one credit note on the metered line of the Stripe sandbox invoice. Safe to click twice: the same revision never creates a second credit."}</div>
                  <Action url={`/api/cases/${id}/approve`} body={{ revision: latest!.revision }} size="lg" label={`Approve ${isCredit ? "credit note" : "reduction"} of ${usd(Math.abs(d.adjustment_minor!))}`}
                    confirm={`${d.simulated ? "SIMULATED: " : "This writes to the Stripe sandbox: "}approve ${usd(Math.abs(d.adjustment_minor!))} for revision ${latest!.revision}?`} />
                </div>
              ) : <p className="muted small">No financial action is proposed for this revision.</p>}
            </>
          )}
        </Card>
      )}

      {r && (
        <Tabs tabs={[
          { id: "evidence", label: "Evidence" },
          { id: "match", label: "How we matched this customer" },
          { id: "bill", label: live ? "Invoice & payment" : "Bill" },
          { id: "reply", label: "Buyer conversation", count: messages.length || undefined },
          { id: "whatif", label: "What-if simulator" },
          { id: "audit", label: "Audit trail" },
        ]}>
          {/* ---------- Evidence ---------- */}
          <div>
            <div className="grid2">
              <Card title="What the buyer asked" sub={r.extraction ? <>Interpreted by {r.extraction.by === "openai" ? <>OpenAI <span className="mono">{r.extraction.model}</span></> : "the deterministic fallback"}</> : undefined}>
                {r.question ? <Bubble who={customer ?? "Buyer"}>{r.question}</Bubble> : <p className="muted">No question yet.</p>}
                {r.extraction && <>
                  <h3>Resolve read this as</h3>
                  <p style={{ color: "var(--ink)", fontWeight: 600 }}><Icon name="sparkle" size={14} /> {intent(r.extraction.intent)}</p>
                  {!!r.extraction.ids.length && <div className="chips">{r.extraction.ids.map((x, i) => <span className="chip" key={i}><b>{x.id}</b>{x.kind.replace(/_/g, " ")}</span>)}</div>}
                  <Disclosure summary="AI citations" hint={`${r.extraction.ids.length} IDs · each checked word-for-word against the signed text`}>
                    <ul className="small" style={{ paddingLeft: 18, margin: 0 }}>{r.extraction.ids.map((i, n) => <li key={n} style={{ marginBottom: 6 }}><span className="mono">{i.id}</span> — {i.citation.doc_id} {i.citation.clause}: “{i.citation.quote}” <span className="muted">({i.provenance})</span></li>)}</ul>
                    {!!r.extraction.rejected.length && <p className="small err">Rejected: {r.extraction.rejected.map((x) => `${x.item} (${x.reason})`).join("; ")}</p>}
                    {r.extraction.notes.map((n, i) => <p key={i} className="small muted">{n}</p>)}
                  </Disclosure>
                </>}
              </Card>
              {r.usage ? (
                <Card title="What the signed contract says" sub={<>{r.identity.agreement ? <>Agreement <span className="mono">{r.identity.agreement.document_id}</span>, signed {day(r.identity.agreement.signed_on)}</> : null}</>}>
                  {r.usage.rule.clauses.map((cl) => (
                    <div className="quote" key={cl.clause}><div className="qh"><b>{cl.doc_id} {cl.clause}</b><Pill tone="ok"><Icon name="check" size={11} stroke={3} />Quoted verbatim</Pill></div><div className="qt">{cl.quote}</div></div>
                  ))}
                  <p className="small muted" style={{ marginTop: 8 }}>{r.usage.rule.statement}</p>
                </Card>
              ) : <Card title="What the signed contract says"><p className="muted">Withheld until the customer match is confirmed.</p></Card>}
            </div>

            {r.usage && <>
              <Card title="Recounting the usage" sub="Every step is computed in code from the raw source rows, within the verified customer scope only.">
                <FunnelBars funnel={r.usage.funnel} />
                {r.usage.overlays_applied.map((o) => <Callout key={o.event_id} tone="warn" title="New evidence applied"><span className="mono small">{o.event_id}</span> — {o.description}</Callout>)}
                {r.usage.outside_scope && Object.keys(r.usage.outside_scope).length > 0 && (
                  <Callout tone="info" icon="shield" title="Other accounts' data stayed out">Rows outside the verified scope were counted but never read or shown: {Object.entries(r.usage.outside_scope).map(([k, v]) => `${k} ${v}`).join(", ")}.</Callout>
                )}
              </Card>
              <Card title="Show me one example" sub="Raw activity from the source systems for one disputed item.">
                {r.usage.examples.map((ex) => <ExampleView key={ex.title} ex={ex} />)}
                {r.usage.mechanism && <Disclosure summary={<><Icon name="code" size={14} />Why the meter over-counted: deployed code snapshot</>} hint="read-only">
                  <p className="small">{r.usage.mechanism.note}</p><RowsTable rows={[r.usage.mechanism.deployment]} />
                  <p className="tiny muted mono" style={{ marginTop: 8 }}>{r.usage.mechanism.snapshot_path}</p><pre>{r.usage.mechanism.snapshot}</pre>
                  <p className="small muted">This explains the mechanism. The contract decides what is billable.</p></Disclosure>}
                {r.usage.excluded_items && <Disclosure summary="Excluded items" hint={`${r.usage.excluded_items.length}`}><RowsTable rows={r.usage.excluded_items} /></Disclosure>}
              </Card>
            </>}
          </div>

          {/* ---------- Identity ---------- */}
          <div>
            {hold
              ? <Callout tone="bad" title={r.identity.required_action ?? "Identity not confirmed"}>{r.identity.hold_reason} No usage was read and no credit can be issued.</Callout>
              : <Callout tone="ok" icon="shield" title={<>Matched to {r.identity.scope?.label} <span className="mono">({r.identity.scope?.value})</span></>}>Every hop below comes from a separate source record. Only this verified workspace was used to read usage, via <span className="mono">{r.identity.scope?.via}</span> v{current(byKey.get(r.identity.scope?.via ?? "")!)?.version}.</Callout>}
            <div className="grid2">
              <Card title="The chain of records" sub="From the bill to the account whose usage we're allowed to read.">
                <IdentityChain identity={r.identity} />
              </Card>
              <div>
                {!!r.identity.candidates.length && <Card title="Look-alikes we checked" sub="Similar names are only a hint. Only the signed contract decides.">
                  <div className="stack">
                    {r.identity.candidates.map((k) => (
                      <div key={k.id} className={`node ${k.verdict === "included" ? "goal" : k.verdict === "excluded" ? "excluded" : "held"}`} style={{ alignItems: "start" }}>
                        <span className="ico"><Icon name={k.kind === "workspace" ? "cube" : "truck"} size={18} /></span>
                        <div style={{ minWidth: 0 }}><div className="nn">{k.label} <span className="nid">{k.id}</span></div>
                          <ul className="small muted" style={{ margin: "4px 0 0", paddingLeft: 16 }}>{k.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
                        <Pill tone={k.verdict === "included" ? "ok" : k.verdict === "excluded" ? "neutral" : "bad"}>{k.verdict === "included" ? "Covered" : k.verdict === "excluded" ? "Excluded" : "Unresolved"}</Pill>
                      </div>
                    ))}
                  </div>
                </Card>}
                {!!supporting.length && <Card title="Supporting records" sub="Corroborating links that are not needed to authorize the scope.">
                  {supporting.map((l) => { const v = current(l); return (
                    <div key={l.key} className="row" style={{ padding: "8px 0", borderBottom: "1px solid var(--line-2)", alignItems: "flex-start", flexWrap: "nowrap" }}>
                      <span className="ico" style={{ color: "var(--accent)" }}><Icon name={nodeIcon(l.from.type)} size={16} /></span>
                      <div className="small grow"><b>{nodeLabel(l.from.type)} {l.from.label ?? l.from.id}</b> {rel(l.rel)} <b>{nodeLabel(l.to.type)} {l.to.label ?? l.to.id}</b><div className="muted tiny">{sourceLabel(v.source)} · {v.note}</div></div>
                      <Pill tone={toneFor(v.status)}>{v.status}</Pill>
                    </div>); })}
                </Card>}
              </div>
            </div>
          </div>

          {/* ---------- Bill & payment ---------- */}
          <div>
            <div className="grid2">
              <Card title="Bill" actions={inv?.stripe ? <a className="btn secondary" href={dash(inv.stripe.invoice_id)} target="_blank"><Icon name="external" size={13} />Stripe Dashboard</a> : <Pill tone="sim">Simulated</Pill>}>
                {inv && <div className="kv">
                  <div>Reference</div><div><span className="mono">{inv.invoice_ref}</span>{inv.stripe?.number && <> · Stripe <span className="mono">{inv.stripe.number}</span></>}</div>
                  <div>Status</div><div><Pill tone={inv.status === "paid" ? "ok" : inv.status === "open" ? "info" : "neutral"}>{inv.status}</Pill></div>
                  <div>Line</div><div>{inv.quantity.toLocaleString()} × {usd(inv.unit_amount_minor)} <span className="muted small">({inv.meter_name})</span> = <b>{usd(inv.line_amount_minor)}</b></div>
                  <div>Original total</div><div>{usd(inv.total_minor)}</div>
                  <div>Credits applied</div><div style={{ color: inv.prior_credit_minor ? "var(--ok-solid)" : undefined }}>{inv.prior_credit_minor ? `−${usd(inv.prior_credit_minor)}` : usd(0)}</div>
                  <div>Amount remaining</div><div><b>{usd(inv.amount_remaining_minor)}</b></div>
                  <div>Service period</div><div>{day(inv.period_start)} – {day(new Date(Date.parse(inv.period_end_exclusive) - 1).toISOString())}{inv.stripe?.sandbox_period_start && <div className="tiny muted">Sandbox clock period {inv.stripe.sandbox_period_start} → {inv.stripe.sandbox_period_end}</div>}</div>
                  {inv.stripe?.hosted_invoice_url && <><div>Hosted invoice</div><div><a href={inv.stripe.hosted_invoice_url} target="_blank">Open the page the buyer pays on <Icon name="external" size={12} /></a></div></>}
                </div>}
              </Card>
              <Card title={live ? "Payment" : "Approvals"} actions={inv?.stripe ? <Action url={`/api/cases/${id}/payment`} label="Re-check with Stripe" variant="secondary" /> : undefined}>
                {inv?.stripe && <>
                  {payments.length ? <ul className="timeline">{payments.map((p, i) => <li key={i} className={p.status === "succeeded" ? "t-ok" : p.status === "failed" ? "t-bad" : ""}><div className="tt">{p.status === "succeeded" ? "Payment succeeded" : p.status === "failed" ? "Payment failed" : p.status} {p.amount_minor ? usd(Number(p.amount_minor)) : ""} {p.verified && <Pill tone="ok">verified</Pill>}</div><div className="tm">{when(p.created_at)} · via {p.via === "webhook" ? "signed webhook" : p.via}{p.payment_ref && <> · <a className="mono" href={dash(p.payment_ref)} target="_blank">{p.payment_ref}</a></>}</div></li>)}</ul>
                    : <p className="muted small">No payment yet. A payment counts only after Stripe confirms it, via a signed webhook or a re-check.</p>}
                  <hr className="divider" />
                </>}
                <h4>Approvals</h4>
                {approvals.length ? <ul className="timeline">{approvals.map((a) => <li key={a.revision} className={a.status.includes("applied") ? "t-ok" : a.status === "failed" ? "t-bad" : ""}><div className="tt">Revision {a.revision} · {a.status.replace(/_/g, " ")} · {usd(Number(a.amount_minor))}</div><div className="tm">{a.approved_by} · {when(a.approved_at)}{a.credit_note_id && <> · <a className="mono" href={dash(a.credit_note_id)} target="_blank">{a.credit_note_id}</a></>}</div><div className="tm mono">{a.idempotency_key}</div></li>)}</ul> : <p className="muted small">None yet.</p>}
              </Card>
            </div>
          </div>

          {/* ---------- Conversation ---------- */}
          <div className="grid2">
            <Card title="Conversation" sub="What the buyer sees in their portal.">
              <div className="thread">
                {messages.map((m) => <Bubble key={m.id} me={m.role !== "buyer"} who={m.role === "buyer" ? customer ?? "Buyer" : "AR team"} at={when(m.created_at)} subject={m.subject}>{m.body}</Bubble>)}
                {!messages.length && <p className="muted">No messages yet.</p>}
              </div>
            </Card>
            {r.draft ? <Card title="Draft reply" sub={<>Written by {r.draft.by === "openai" ? <>OpenAI <span className="mono">{r.draft.model}</span></> : "template"}. Numbers and quotes are checked against the result before you can send.</>}>
              {r.draft.warnings.map((w, i) => <Callout key={i} tone="warn">{w}</Callout>)}
              <ReplyBox caseId={id} subject={r.draft.subject} body={r.draft.body} />
            </Card> : <Card title="Draft reply"><p className="muted">A draft appears after the buyer asks.</p></Card>}
          </div>

          {/* ---------- What-if ---------- */}
          <div>
            <Callout tone="sim" title="Try to break it">Deliver recorded events from the source systems and watch Resolve react. The same event delivered twice changes nothing. Events that change money only run in an isolated what-if copy, never against the live Stripe invoice.</Callout>
            <div className="row" style={{ marginBottom: 16 }}>
              {c.invoice_ref === "INV-NQ-11" && !c.parent_case_id && <Action url={`/api/cases/${id}/simulate`} label="Start an isolated what-if run" redirectKey="id" />}
              <Action url={`/api/cases/${id}/recompute`} label="Recompute from sources" variant="secondary" />
            </div>
            <div className="stack">
              {playable.map((p) => (
                <div className="card" key={p.file} style={{ margin: 0 }}><div className="card-b row" style={{ justifyContent: "space-between", flexWrap: "nowrap", alignItems: "flex-start" }}>
                  <div className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}><span className="brand-mark" style={{ width: 32, height: 32, flex: "none", background: "var(--accent-bg)", color: "var(--accent)" }}><Icon name="play" size={14} /></span>
                    <div><h4>{p.label}</h4><div className="small muted">{p.description}</div><div className="tiny faint mono">{p.file.replace("fixtures/", "")}</div></div></div>
                  <div style={{ flex: "none" }}>{live && !p.liveAllowed ? <span className="small muted">Use a what-if run</span> : <Action url={`/api/cases/${id}/deliver`} body={{ file: p.file }} label="Deliver" variant="secondary" />}</div>
                </div></div>
              ))}
            </div>
          </div>

          {/* ---------- Audit ---------- */}
          <div>
            <Card title="Decision trace" sub="The internal record of how this result was produced.">
              <div className="kv">
                <div>Revision</div><div>{latest!.revision} · computed {when(r.computed_at)}</div>
                <div>Bill source</div><div>{inv?.origin === "stripe_live" ? <>Stripe sandbox <span className="mono">{inv.stripe?.invoice_id}</span> / line <span className="mono">{inv.stripe?.line_item_id}</span> · livemode={String(inv.stripe?.livemode)}</> : "Fixture bill (simulated)"}</div>
                <div>Customer match</div><div>{r.identity.status} · {r.identity.path.join(" → ") || "—"}</div>
                <div>Contract rule</div><div>{r.usage?.rule.clauses.map((x) => `${x.doc_id} ${x.clause}`).join(", ") ?? "—"}</div>
                <div>Counts</div><div>{r.usage?.funnel.map((f) => `${f.label}: ${f.value.toLocaleString()}`).join(" · ") ?? "withheld"}</div>
                <div>Arithmetic</div><div className="mono">{d?.billable_units ?? "—"} × {d?.unit_amount_minor}¢ = {d?.corrected_minor ?? "—"}¢ · adjustment {d?.adjustment_minor ?? "—"}¢</div>
                <div>Human approval</div><div>{approvals.map((a) => `rev ${a.revision} ${a.status} by ${a.approved_by} at ${when(a.approved_at)}`).join("; ") || "none"}</div>
                <div>Stripe objects</div><div className="mono small">{[inv?.stripe?.invoice_id, inv?.stripe?.line_item_id, inv?.stripe?.customer_id, ...approvals.map((a) => a.credit_note_id), ...payments.map((p) => p.payment_ref)].filter(Boolean).join(", ") || "—"}</div>
              </div>
            </Card>
            <Card title="Inputs delivered" sub="Every event this case has seen, in order.">
              <ul className="timeline">{events.map((e) => <li key={e.event_id}><div className="tt">{e.type.replace(/_/g, " ")}</div><div className="tm"><span className="mono">{e.event_id}</span> · {e.source} · by {e.delivered_by} · {when(e.delivered_at)}</div></li>)}</ul>
              {!events.length && <p className="muted small">None.</p>}
            </Card>
            <Disclosure summary="Sources accessed" hint={`${r.access_log.length} reads — proves which systems were and weren't touched`}>
              <RowsTable rows={r.access_log.map((a) => ({ source: a.source, filter: JSON.stringify(a.filter), rows: a.rows, scoped: a.scoped }))} />
            </Disclosure>
          </div>
        </Tabs>
      )}
    </>
  );
}
