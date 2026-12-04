import { notFound } from "next/navigation";
import BuyerAsk from "@/components/BuyerAsk";
import RowsTable from "@/components/RowsTable";
import { caseByToken, latestResult, messagesFor, approvalsFor, paymentsFor } from "@/lib/cases";
import { PgStore } from "@/lib/db/pgStore";
import { fixtureInvoice } from "@/lib/engine/run";
import { liveInvoiceSnapshot } from "@/lib/stripe/live";
import { q } from "@/lib/db/pool";
import { usd } from "@/lib/view";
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
  try { if (c.mode === "live") { inv = await liveInvoiceSnapshot(raw); live = true; } else inv = await fixtureInvoice(raw, c.invoice_ref); }
  catch { inv = await fixtureInvoice(raw, c.invoice_ref); }
  const approvals = await approvalsFor(c.id);
  const simAdj = approvals.filter((a) => a.status === "simulated_applied").reduce((x, a) => x + Number(a.amount_minor), 0);
  // Track that the buyer has seen the bill — separately from Stripe state and case state.
  await q("UPDATE cases SET buyer_seen_at=COALESCE(buyer_seen_at, now()), buyer_seen_state=COALESCE(buyer_seen_state, $2) WHERE id=$1", [c.id, inv.status]);
  const [latest, messages] = await Promise.all([latestResult(c.id), messagesFor(c.id)]);
  const payments = inv.stripe ? await paymentsFor(inv.stripe.invoice_id) : [];
  const replied = messages.some((m) => m.role === "analyst");
  const r = latest?.result;
  const scripted = (() => { try { const p = PLAYABLE[c.invoice_ref]?.[0]; return p ? String((loadPlayable(p.file, p.step).payload as { body?: string }).body ?? "") : ""; } catch { return ""; } })();
  const isDraft = inv.kind === "reviewable_usage_draft";

  return (
    <>
      <h1>{isDraft ? "Your upcoming bill" : "Your invoice"} · {inv.invoice_ref}</h1>
      {!live && <div className="banner b-sim">{isDraft ? "Upcoming bill preview (SIMULATED for this demo). It is not issued and cannot be paid here." : "SIMULATED bill — the sandbox invoice has not been prepared yet."}</div>}
      <div className="panel">
        <table><tbody>
          <tr><td>Bill to</td><td>{inv.customer_label}</td></tr>
          <tr><td>Service period</td><td>{inv.period_start.slice(0, 10)} – {new Date(Date.parse(inv.period_end_exclusive) - 1).toISOString().slice(0, 10)} (UTC)</td></tr>
          <tr><td>Line</td><td>{inv.quantity.toLocaleString()} × {usd(inv.unit_amount_minor)} ({inv.meter_name.replace(/_/g, " ")}) = {usd(inv.line_amount_minor)}</td></tr>
          <tr><td>Original total</td><td>{usd(inv.total_minor)}</td></tr>
          {(inv.prior_credit_minor > 0 || simAdj > 0) && <tr><td>{isDraft ? "Approved correction (simulated draft)" : "Credit note"}</td><td>−{usd(inv.prior_credit_minor || simAdj)}</td></tr>}
          <tr><td>{isDraft ? "Corrected draft" : "Amount due"}</td><td><b>{usd(isDraft ? inv.total_minor - simAdj : inv.amount_remaining_minor)}</b></td></tr>
          <tr><td>Status</td><td>{inv.status}{payments.some((p) => p.status === "succeeded" && p.verified) ? " · payment received" : ""}</td></tr>
        </tbody></table>
        {live && inv.stripe?.hosted_invoice_url && inv.status === "open" && <p><a className="btn" href={inv.stripe.hosted_invoice_url} target="_blank">Pay invoice (Stripe test mode)</a> <span className="muted small">Test card 4242 4242 4242 4242, any future date, any CVC.</span></p>}
      </div>

      <div className="panel">
        <h2>Conversation with Accounts Receivable</h2>
        {messages.map((m) => <div key={m.id} style={{ marginBottom: 10 }}><span className={`badge ${m.role === "buyer" ? "b-neutral" : "b-ok"}`}>{m.role === "buyer" ? "You" : "AR team"}</span> <b>{m.subject}</b><pre>{m.body}</pre></div>)}
        <BuyerAsk token={token} scripted={scripted} />
      </div>

      {replied && r?.usage && <div className="panel">
        <h2>Evidence shared with you</h2>
        {r.usage.rule.clauses.map((cl) => <blockquote key={cl.clause}><b>Your agreement {cl.doc_id} {cl.clause}</b> — {cl.quote}</blockquote>)}
        <table className="funnel"><tbody>{r.usage.funnel.map((f) => <tr key={f.label}><td>{f.label}</td><td className="v">{f.value < 0 ? "−" : ""}{Math.abs(f.value).toLocaleString()}</td></tr>)}</tbody></table>
        {r.usage.examples.filter((e) => !/Agent run/.test(e.title)).map((ex) => <div key={ex.title}><h3>{ex.title}</h3><RowsTable rows={ex.rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => !["tenant_id", "producer_version", "dispatch_site"].includes(k))))} /></div>)}
        {r.usage.excluded_items && <details><summary>Excluded movements ({r.usage.excluded_items.length})</summary><RowsTable rows={r.usage.excluded_items} /></details>}
      </div>}
    </>
  );
}
