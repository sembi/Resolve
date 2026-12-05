import { notFound } from "next/navigation";
import Composer from "@/components/Composer";
import Thread from "@/components/Thread";
import Icon from "@/components/Icon";
import { Pill } from "@/components/ui";
import { caseByToken, messagesFor, approvalsFor, paymentsFor } from "@/lib/cases";
import { turnsFor } from "@/lib/assistant/turn";
import { PgStore } from "@/lib/db/pgStore";
import { fixtureInvoice } from "@/lib/engine/run";
import { liveInvoiceSnapshot } from "@/lib/stripe/live";
import { q } from "@/lib/db/pool";
import { currentJudge } from "@/lib/judges";
import { day, usd } from "@/lib/view";
import { loadPlayable, PLAYABLE } from "@/lib/events";
import type { InvoiceSnapshot } from "@/lib/engine/types";

export const dynamic = "force-dynamic";

/** One optional prompt at a time. It only fills the editable composer; the edited text is what gets sent. */
const SEQUENCE: Record<string, string[]> = {
  Relaydesk: ["Why did you charge us for tickets our staff closed?", "Show me one.", "Does that mean another $4 credit?", "I heard we only owe $7,000. What should I pay?"],
  "Tideway Linen": ["", "Show me one delivery.", "Are empty-cart pickups charged?", "What will the corrected bill be?"],
};

/** Public buyer portal: only this buyer's own bill and conversation. */
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const c = await caseByToken(token).catch(() => undefined);
  if (!c) notFound();
  const raw = new PgStore();
  let inv: InvoiceSnapshot;
  let live = false;
  let stripeDown = false;
  try { if (c.mode === "live" && c.stripe_binding) { inv = await liveInvoiceSnapshot(raw, c.id); live = true; } else inv = await fixtureInvoice(raw, c.invoice_ref); }
  catch { inv = await fixtureInvoice(raw, c.invoice_ref); stripeDown = true; }
  await q("UPDATE cases SET buyer_seen_at=COALESCE(buyer_seen_at, now()), buyer_seen_state=COALESCE(buyer_seen_state, $2) WHERE id=$1", [c.id, inv.status]);
  const [messages, turns, approvals] = await Promise.all([messagesFor(c.id), turnsFor(c.id), approvalsFor(c.id)]);
  const payments = inv.stripe ? await paymentsFor(inv.stripe.invoice_id) : [];

  const simAdj = live ? 0 : approvals.filter((a) => a.status === "simulated_applied").reduce((x, a) => x + Number(a.amount_minor), 0);
  const isDraft = inv.kind === "reviewable_usage_draft";
  const credit = inv.prior_credit_minor || simAdj;
  const due = isDraft ? inv.total_minor - simAdj : inv.amount_remaining_minor - simAdj;
  const isPaid = inv.status === "paid" || payments.some((p) => p.status === "succeeded" && p.verified);
  const seller = c.seller;
  const unit = inv.meter_name === "ticket_outcome" ? "recorded ticket events" : inv.meter_name.replace(/_/g, " ");
  const scripted = (() => { try { const p = PLAYABLE[c.invoice_ref]?.[0]; return p ? String((loadPlayable(p.file, p.step).payload as { body?: string }).body ?? "") : ""; } catch { return ""; } })();
  const askedCount = messages.filter((m) => m.role === "buyer").length;
  const seq = SEQUENCE[seller] ?? [];
  const next = askedCount < seq.length ? (seq[askedCount] || scripted) : "";
  const suggestions = [next].filter(Boolean);
  const judge = c.workspace_id ? await currentJudge().catch(() => null) : null;
  const owner = judge ? (await q<{ judge_id: string; vendor: string }>("SELECT judge_id, vendor FROM workspaces WHERE id=$1", [c.workspace_id]))[0] : undefined;
  const preview = owner && judge && owner.judge_id === judge.id ? owner.vendor : null;

  return (
    <>
      {preview && <div className="preview-bar"><span>You&rsquo;re <b>{inv.customer_label.replace(/ (UK )?Billing$/, "").replace(/ Ltd$/, "")}</b>, the buyer. Ask {seller} about this bill below.</span>
        <span className="row"><a href={`/w/${preview}?step=ar`} className="btn secondary">Review as {seller} AR →</a></span></div>}
      <header className="portal-h">
        <div className="portal-brand"><span className="seller-mark">{seller.slice(0, 1)}</span><b>{seller}</b></div>
        <span className="small muted">Billing</span>
      </header>
      <div className="portal-main">
        {!live && <div className="status-line"><Pill tone="sim" dot>Simulated</Pill> {isDraft ? "Preview of an upcoming bill built from synthetic demo records. It has not been issued and cannot be paid." : stripeDown ? "The Stripe sandbox invoice could not be loaded right now, so this shows the synthetic copy of the bill." : "Synthetic demo bill. No Stripe invoice is attached to this conversation."}</div>}
        <section className="card inv-card">
          <div className="inv-grid">
            <div>
              <div className="small muted">{isDraft ? "Upcoming bill" : "Invoice"} <span className="mono">{inv.stripe?.number ?? inv.invoice_ref}</span> · billed to <b style={{ color: "var(--ink)" }}>{inv.customer_label}</b></div>
              <div className="inv-amt">{usd(isPaid ? inv.total_minor - credit : due)} <span className="small muted" style={{ fontWeight: 500 }}>{isPaid ? "paid" : isDraft ? (simAdj ? "corrected" : "to be billed") : "due"}</span></div>
              <div className="inv-line">{inv.quantity.toLocaleString()} {unit} × {usd(inv.unit_amount_minor)} = {usd(inv.line_amount_minor)} · {day(inv.period_start)} – {day(new Date(Date.parse(inv.period_end_exclusive) - 1).toISOString())}</div>
              {credit > 0 && (isDraft
                ? <div className="inv-line ok">Draft corrected from {usd(inv.total_minor)} to {usd(inv.total_minor - credit)} (simulated) · not issued yet</div>
                : <div className="inv-line ok">Credit {usd(credit)}{simAdj ? " (simulated)" : ""} applied · original {usd(inv.total_minor)} stays on record</div>)}
            </div>
            <div className="inv-actions">
              {isPaid ? <Pill tone="ok" dot>Paid</Pill> : isDraft ? <Pill tone="sim" dot>Not issued yet</Pill> : <Pill tone="info" dot>Open</Pill>}
              {live && inv.stripe?.hosted_invoice_url && inv.status === "open" && !isPaid && <a className="btn" href={inv.stripe.hosted_invoice_url} target="_blank" rel="noreferrer"><Icon name="card" size={15} />Pay {usd(due)}</a>}
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card-h"><div><h2>Ask about this bill</h2><p>Answers come from your signed agreement and your recorded usage. A billing specialist approves any change to what you owe.</p></div></div>
          <div className="card-b">
            <Thread messages={messages} turns={turns} seller={seller} customer={inv.customer_label} view="buyer" />
            <Composer token={token} seller={seller} suggestions={suggestions} disabled={c.archived_at ? "This conversation was closed when a newer invoice was issued." : undefined} />
          </div>
        </section>
        {live && !isPaid && inv.status === "open" && <p className="tiny faint" style={{ textAlign: "center" }}>Stripe test mode · pay with card 4242 4242 4242 4242, any future date, any CVC. No real money moves.</p>}
      </div>
    </>
  );
}
