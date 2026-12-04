import { notFound } from "next/navigation";
import BuyerAsk from "@/components/BuyerAsk";
import RowsTable from "@/components/RowsTable";
import { caseByToken, latestResult, messagesFor, approvalsFor, paymentsFor } from "@/lib/cases";
import { PgStore } from "@/lib/db/pgStore";
import { fixtureInvoice } from "@/lib/engine/run";
import { liveInvoiceSnapshot } from "@/lib/stripe/live";
import { q } from "@/lib/db/pool";
import { day, usd, when } from "@/lib/view";
import Icon from "@/components/Icon";
import { Bubble, Callout, Card, Disclosure, FunnelBars, Pill } from "@/components/ui";
import { loadPlayable, PLAYABLE } from "@/lib/events";
import type { InvoiceSnapshot } from "@/lib/engine/types";

export const dynamic = "force-dynamic";
/** Public buyer view: only this buyer's own bill, contract clauses and usage evidence. */
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const c = await caseByToken(token).catch(() => undefined);
  if (!c) notFound();
  const raw = new PgStore();
  let inv: InvoiceSnapshot;
  let live = false;
  try { if (c.mode === "live") { inv = await liveInvoiceSnapshot(raw, c.id); live = true; } else inv = await fixtureInvoice(raw, c.invoice_ref); }
  catch { inv = await fixtureInvoice(raw, c.invoice_ref); }
  const approvals = await approvalsFor(c.id);
  const simAdj = approvals.filter((a) => a.status === "simulated_applied").reduce((x, a) => x + Number(a.amount_minor), 0);
  // Track that the buyer has seen the bill — separately from Stripe state and case state.
  await q("UPDATE cases SET buyer_seen_at=COALESCE(buyer_seen_at, now()), buyer_seen_state=COALESCE(buyer_seen_state, $2) WHERE id=$1", [c.id, inv.status]);
  const [latest, messages] = await Promise.all([latestResult(c.id), messagesFor(c.id)]);
  const payments = inv.stripe ? await paymentsFor(inv.stripe.invoice_id) : [];
  const replied = messages.some((m) => m.role === "analyst");
  const r = latest?.result;
  const d = r?.decision;
  const scripted = (() => { try { const p = PLAYABLE[c.invoice_ref]?.[0]; return p ? String((loadPlayable(p.file, p.step).payload as { body?: string }).body ?? "") : ""; } catch { return ""; } })();
  const isDraft = inv.kind === "reviewable_usage_draft";

  const due = isDraft ? inv.total_minor - simAdj : inv.amount_remaining_minor;
  const credit = inv.prior_credit_minor || simAdj;
  const isPaid = inv.status === "paid" || payments.some((p) => p.status === "succeeded" && p.verified);
  const [seller] = c.label.split(" · ");

  return (
    <div className="buyer-wrap">
      {!live && <Callout tone="sim" title={isDraft ? "Upcoming bill preview · SIMULATED" : "SIMULATED bill"}>{isDraft ? "This bill has not been issued yet and cannot be paid here. It uses synthetic demo data." : "The sandbox invoice has not been prepared yet."}</Callout>}
      <div className="card">
        <div className="invoice-top">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <div className="row"><span className="brand-mark" style={{ width: 34, height: 34 }}><Icon name="invoice" size={17} /></span><div><b style={{ color: "var(--ink)" }}>{seller}</b><div className="small muted">{isDraft ? "Upcoming bill" : "Invoice"} <span className="mono">{inv.invoice_ref}</span>{inv.stripe?.number ? <> · {inv.stripe.number}</> : null}</div></div></div>
            {isPaid ? <Pill tone="ok" dot>Paid</Pill> : isDraft ? <Pill tone="sim" dot>Draft</Pill> : <Pill tone="info" dot>{inv.status === "open" ? "Open" : inv.status}</Pill>}
          </div>
          <div style={{ marginTop: 18 }} className="muted small">{isPaid ? "Amount paid" : isDraft ? (simAdj ? "Corrected amount" : "Amount to be billed") : "Amount due"}</div>
          <div className="invoice-amt">{usd(isPaid ? inv.total_minor - credit : due)}</div>
          <div className="small muted">Billed to {inv.customer_label} · service period {day(inv.period_start)} – {day(new Date(Date.parse(inv.period_end_exclusive) - 1).toISOString())}</div>
          {live && inv.stripe?.hosted_invoice_url && inv.status === "open" && !isPaid && <div style={{ marginTop: 18 }}>
            <a className="btn lg" href={inv.stripe.hosted_invoice_url} target="_blank"><Icon name="card" size={16} />Pay {usd(due)}</a>
            <div className="tiny muted" style={{ marginTop: 8 }}>Stripe test mode: card 4242 4242 4242 4242, any future date, any CVC. No real money moves.</div>
          </div>}
        </div>
        <div className="invoice-lines">
          <div className="inv-row"><div><div style={{ color: "var(--ink)", fontWeight: 600 }}>{inv.meter_name.replace(/_/g, " ").replace(/^\w/, (x) => x.toUpperCase())}</div><div className="small muted">{inv.quantity.toLocaleString()} × {usd(inv.unit_amount_minor)}</div></div><div>{usd(inv.line_amount_minor)}</div></div>
          <div className="inv-row"><span className="muted">Original total</span><span>{usd(inv.total_minor)}</span></div>
          {credit > 0 && <div className="inv-row"><span>{isDraft ? "Approved correction" : "Credit note"} {d?.simulated && <Pill tone="sim">simulated</Pill>}</span><span className="credit">−{usd(credit)}</span></div>}
          <div className="inv-row total"><span>{isPaid ? "Paid" : isDraft ? "Corrected total" : "Amount due"}</span><span>{usd(isPaid ? inv.total_minor - credit : due)}</span></div>
        </div>
      </div>

      <Card title="Questions about this bill" sub="Messages go straight to the accounts receivable team.">
        {!!messages.length && <div className="thread" style={{ marginBottom: 18 }}>
          {messages.map((m) => <Bubble key={m.id} me={m.role === "buyer"} who={m.role === "buyer" ? "You" : `${seller} AR team`} at={when(m.created_at)} subject={m.subject}>{m.body}</Bubble>)}
        </div>}
        {messages.some((m) => m.role === "buyer") && !replied
          ? <Callout title="Your question is with the AR team">They are reviewing it against your signed agreement and the recorded usage. The reply will appear here.</Callout>
          : <BuyerAsk token={token} scripted={messages.length ? "" : scripted} />}
      </Card>

      {replied && r?.usage && <Card title="Evidence shared with you" sub="The clauses from your agreement and how your usage was counted.">
        {r.usage.rule.clauses.map((cl) => <div className="quote" key={cl.clause}><div className="qh"><b>Your agreement {cl.doc_id} {cl.clause}</b></div><div className="qt">{cl.quote}</div></div>)}
        <h3>How your usage was counted</h3>
        <FunnelBars funnel={r.usage.funnel} />
        <h3>Example records</h3>
        {r.usage.examples.filter((e) => !/Agent run/.test(e.title)).map((ex) => <Disclosure key={ex.title} summary={ex.title} hint={`${ex.rows.length} rows`}><RowsTable rows={ex.rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => !["tenant_id", "producer_version", "dispatch_site"].includes(k))))} />{ex.caption && <p className="small muted" style={{ marginTop: 8 }}>{ex.caption}</p>}</Disclosure>)}
        {r.usage.excluded_items && <Disclosure summary="Excluded movements" hint={`${r.usage.excluded_items.length}`}><RowsTable rows={r.usage.excluded_items} /></Disclosure>}
      </Card>}
      <p className="tiny faint" style={{ textAlign: "center" }}>This private link shows only your own bill. Powered by Stripe test mode.</p>
    </div>
  );
}
