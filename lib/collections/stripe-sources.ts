import type { Binding } from "../stripe/live";
import { requireVerifiedAccount, stripe } from "../stripe/client";
import { q, tx } from "../db/pool";
import { decide, type Facts } from "./watch";
import { money } from "./format";

export interface SourceRead {
  title: string;
  value: string;
  id?: string;
  state: "read" | "unavailable";
}
export interface Ledger {
  asOf: string;
  reads: SourceRead[];
  facts: Facts;
  decision: ReturnType<typeof decide>;
}
export async function readLedger(
  b: Binding,
  disputed: boolean,
): Promise<Ledger> {
  const asOf = new Date().toISOString();
  const account = await requireVerifiedAccount();
  if (account !== b.account_id)
    throw new Error("Invoice belongs to a different account.");
  const st = stripe();
  const inv = await st.invoices.retrieve(b.invoice_id);
  if (inv.livemode || inv.customer !== b.customer_id || inv.id !== b.invoice_id)
    throw new Error("Invoice scope mismatch.");
  const amount = (v: number) => money(v, inv.currency);
  const date = (ts: number | null) =>
    ts ? new Date(ts * 1000).toISOString().slice(0, 10) : undefined;
  const item = inv.lines.data.find((l) => l.id === b.line_item_id);
  if (!item) throw new Error("The bound line is missing.");
  const facts: Facts = {
    invoice: inv.number ?? inv.id,
    customer: inv.customer_name ?? b.customer_id,
    balance: inv.amount_remaining,
    state:
      inv.status === "paid"
        ? "paid"
        : inv.status === "open"
          ? "open"
          : inv.status === "void" || inv.status === "uncollectible"
            ? "void"
            : "draft",
    due: date(inv.due_date),
    retry: date(inv.next_payment_attempt),
    disputed,
  };
  const reads: SourceRead[] = [];
  const add = (title: string, value: string, id?: string) =>
    reads.push({ title, value, id, state: "read" });
  const optional = async (title: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch {
      reads.push({
        title,
        value: "Source unavailable for this account or permission.",
        state: "unavailable",
      });
    }
  };
  add(
    "Invoice",
    amount(inv.amount_remaining) + " open · " + inv.status,
    inv.id,
  );
  add(
    "Metered invoice line",
    String(item.quantity) + " billed units · " + amount(item.amount),
    item.id,
  );
  add(
    "Collection and retries",
    [
      inv.collection_method,
      inv.attempt_count + " attempts",
      facts.retry ? "next " + facts.retry : "no retry date",
    ].join(" · "),
  );
  await optional("Customer mapping", async () => {
    const c = await st.customers.retrieve(b.customer_id);
    if (c.deleted) throw new Error("Deleted customer");
    add(
      "Customer mapping",
      (c.name ?? "Customer") +
        " · ERP " +
        (c.metadata.erp_debtor_id ?? "unlinked"),
      c.id,
    );
  });
  await optional("Subscription and price", async () => {
    if (!b.subscription_id || !b.price_id)
      throw new Error("Missing subscription");
    const sub = await st.subscriptions.retrieve(b.subscription_id);
    if (sub.customer !== b.customer_id) throw new Error("Scope mismatch");
    if (!sub.items.data.some((i) => i.price.id === b.price_id))
      throw new Error("Price is not on the bound subscription");
    const price = await st.prices.retrieve(b.price_id);
    add(
      "Subscription and price",
      (price.unit_amount == null
        ? "Tiered price"
        : amount(price.unit_amount) + " per unit") +
        " · " +
        sub.status,
      price.id,
    );
    const meter = price.recurring?.meter;
    if (!meter) throw new Error("No meter");
    let units = 0;
    for await (const summary of st.billing.meters.listEventSummaries(meter, {
      customer: b.customer_id,
      start_time: Math.floor(item.period.start / 60) * 60,
      end_time: Math.ceil(item.period.end / 60) * 60,
    }))
      units += summary.aggregated_value;
    add(
      "Meter summary",
      units + " recorded units in the invoice line’s period",
      meter,
    );
  });
  await optional("Credit notes", async () => {
    let count = 0,
      credit = 0;
    for await (const note of st.creditNotes.list({ invoice: inv.id }))
      if (note.status === "issued") {
        count++;
        credit += note.amount;
      }
    add("Credit notes", count + " issued · " + amount(credit));
  });
  await optional("Invoice Payments", async () => {
    let applied = 0;
    for await (const payment of st.invoicePayments.list({ invoice: inv.id })) {
      if (payment.status === "paid") applied += payment.amount_paid ?? 0;
    }
    facts.paidFromStripe = applied > 0 && facts.balance === 0;
    add("Invoice Payments", amount(applied) + " applied to this invoice");
  });
  await optional("Customer cash balance", async () => {
    const cash = await st.customers.retrieveCashBalance(b.customer_id);
    facts.unapplied = cash.available?.[inv.currency] ?? 0;
    add(
      "Customer cash balance",
      amount(facts.unapplied) + " of customer funds available for matching",
    );
  });
  const decision =
    reads.some((r) => r.state === "unavailable") &&
    facts.state === "open" &&
    facts.balance > 0
      ? {
          action: "review" as const,
          title: "Check missing evidence",
          why: "Some Stripe sources could not be read. Verify the open amount before outreach.",
        }
      : decide(facts, asOf.slice(0, 10));
  return { asOf, reads, facts, decision };
}
export async function storedLedger(caseId: string) {
  return (
    await q<{ snapshot: Ledger }>(
      "SELECT snapshot FROM collection_ledgers WHERE case_id=$1",
      [caseId],
    )
  )[0]?.snapshot;
}

/** Signed provider events carry an object ID. Only a bound invoice can update
 * this snapshot. Older deliveries always re-read today's source objects. */
export async function refreshBoundLedger(invoiceId: string) {
  const rows = await q<{ id: string; stripe_binding: Binding; status: string }>(
    `SELECT id,stripe_binding,status FROM cases
    WHERE workspace_id IN (SELECT id FROM workspaces WHERE connections ? 'stripe') AND mode='live' AND kind='thread' AND archived_at IS NULL
    AND stripe_binding->>'invoice_id'=$1`,
    [invoiceId],
  );
  for (const c of rows) {
    const disputed = ![
      "awaiting_question",
      "credit_issued",
      "adjusted",
      "resolved",
    ].includes(c.status);
    const snapshot = await readLedger(c.stripe_binding, disputed);
    await storeLedger(c.id, snapshot);
  }
  return rows.length;
}

export async function storeLedger(caseId: string, snapshot: Ledger) {
  await tx(async (cl) => {
    const changed = await cl.query(
      `INSERT INTO collection_ledgers(case_id,snapshot) VALUES($1,$2)
      ON CONFLICT (case_id) DO UPDATE SET snapshot=EXCLUDED.snapshot
      WHERE collection_ledgers.snapshot->>'asOf' <= EXCLUDED.snapshot->>'asOf' RETURNING case_id`,
      [caseId, JSON.stringify(snapshot)],
    );
    if (!changed.rowCount || snapshot.decision.action !== "remind") return;
    const key = "sandbox-draft:" + caseId + ":" + snapshot.asOf.slice(0, 10);
    const detail =
      "Reminder drafted for " +
      snapshot.facts.customer +
      " on " +
      snapshot.facts.invoice +
      ". Open balance " +
      money(snapshot.facts.balance) +
      ". Awaiting AR review.";
    await cl.query(
      `INSERT INTO collection_events(workspace_id,key,detail)
      SELECT workspace_id,$2,$3 FROM cases WHERE id=$1 AND workspace_id IS NOT NULL ON CONFLICT DO NOTHING`,
      [caseId, key, detail],
    );
  });
}
