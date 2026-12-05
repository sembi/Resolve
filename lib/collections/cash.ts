import { q } from "../db/pool";
import { stripe, requireVerifiedAccount } from "../stripe/client";

const AMOUNT = 8500;
interface CashRow {
  account_id: string;
  customer_id: string | null;
  invoice_id: string | null;
  funding_started: Date | null;
  funding_id: string | null;
  checked_at: string | null;
  evidence: {
    status: string;
    balance: number;
    applied: number;
    allocations: string[];
    reconciled: boolean;
  } | null;
}
export const cashEnabled = () =>
  process.env.RESOLVE_US_BANK_TRANSFER_DEMO === "true";
export async function cashState(ws: string) {
  return (
    await q<CashRow>("SELECT * FROM resolve_cash_demo WHERE workspace_id=$1", [
      ws,
    ])
  )[0];
}

// This one-invoice customer exists only for the voluntary Stripe sandbox exercise.
// Never change shared payment-method or reconciliation settings on the organizer's account.
export async function nativeCash(
  ws: string,
  action: "cash_prepare" | "cash_fund" | "cash_read",
) {
  if (!cashEnabled())
    throw new Error(
      "The optional US bank-transfer exercise is disabled for this environment.",
    );
  const acct = await requireVerifiedAccount(),
    st = stripe();
  const key = (part: string) => ({
    idempotencyKey: "resolve-bank-" + part + "-" + ws,
  });
  let row = await cashState(ws);
  if (row && row.account_id !== acct)
    throw new Error("Bank exercise belongs to another test account.");
  if (action === "cash_prepare") {
    await q(
      "INSERT INTO resolve_cash_demo(workspace_id,account_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [ws, acct],
    );
    row = await cashState(ws);
    if (!row.customer_id) {
      const c = await st.customers.create(
        {
          name: "Resolve demo · Atlas Press AP",
          metadata: { resolve_workspace: ws, role: "bank_demo" },
          cash_balance: { settings: { reconciliation_mode: "automatic" } },
        },
        key("customer"),
      );
      if (c.livemode) throw new Error("Expected a test customer.");
      await q(
        "UPDATE resolve_cash_demo SET customer_id=$2 WHERE workspace_id=$1",
        [ws, c.id],
      );
      row = await cashState(ws);
    }
    if (!row.invoice_id) {
      const invoice = await st.invoices.create(
        {
          customer: row.customer_id!,
          collection_method: "send_invoice",
          days_until_due: 7,
          auto_advance: false,
          metadata: { resolve_workspace: ws, role: "bank_demo" },
          payment_settings: {
            payment_method_types: ["customer_balance"],
            payment_method_options: {
              customer_balance: {
                funding_type: "bank_transfer",
                bank_transfer: { type: "us_bank_transfer" },
              },
            },
          },
        },
        key("invoice"),
      );
      if (invoice.livemode) throw new Error("Expected a test invoice.");
      await q(
        "UPDATE resolve_cash_demo SET invoice_id=$2 WHERE workspace_id=$1",
        [ws, invoice.id],
      );
      row = await cashState(ws);
    }
  }
  if (!row?.invoice_id || !row.customer_id)
    throw new Error("Prepare this workspace’s test invoice first.");
  const [{started:readStarted}] = await q<{started:string}>("SELECT clock_timestamp()::text AS started");
  let invoice = await st.invoices.retrieve(row.invoice_id);
  if (
    invoice.livemode ||
    invoice.customer !== row.customer_id ||
    invoice.metadata?.resolve_workspace !== ws ||
    invoice.metadata.role !== "bank_demo"
  )
    throw new Error("Bank invoice scope mismatch.");
  if (action === "cash_prepare" && invoice.status === "draft") {
    if (!invoice.lines.data.length)
      await st.invoiceItems.create(
        {
          invoice: invoice.id,
          customer: row.customer_id,
          amount: AMOUNT,
          currency: "usd",
          description: "Atlas Press · sample service visit",
        },
        key("line"),
      );
    const draft = await st.invoices.retrieve(invoice.id);
    if (draft.total !== AMOUNT || draft.currency !== "usd")
      throw new Error("Unexpected test invoice total.");
    invoice = await st.invoices.finalizeInvoice(
      invoice.id,
      { auto_advance: true },
      key("finalize"),
    );
  }
  if (
    invoice.total !== AMOUNT ||
    invoice.currency !== "usd" ||
    !["open", "paid"].includes(invoice.status ?? "")
  )
    throw new Error(
      "The test invoice is not ready for a bank transfer. Check the sandbox payment-method eligibility.",
    );
  if (action === "cash_fund" && invoice.status === "open" && !row.funding_id) {
    const [attempt] = await q<{ recent: boolean }>(
      `UPDATE resolve_cash_demo SET funding_started=COALESCE(funding_started,now()) WHERE workspace_id=$1 RETURNING now()-funding_started<interval '23 hours' recent`,
      [ws],
    );
    if (!attempt.recent)
      throw new Error(
        "Review the original test funding request in Stripe before another attempt.",
      );
    const funded = await st.testHelpers.customers.fundCashBalance(
      row.customer_id,
      { amount: AMOUNT, currency: "usd", reference: invoice.number! },
      key("fund"),
    );
    if (
      funded.livemode ||
      funded.customer !== row.customer_id ||
      funded.type !== "funded" ||
      funded.net_amount !== AMOUNT
    )
      throw new Error("Unexpected test funding record.");
    await q(
      "UPDATE resolve_cash_demo SET funding_id=$2 WHERE workspace_id=$1",
      [ws, funded.id],
    );
    invoice = await st.invoices.retrieve(invoice.id);
  }
  // Check that the invoice payment actually used this customer's cash balance.
  const cashPayments = new Set<string>();
  for await (const t of st.customers.listCashBalanceTransactions(
    row.customer_id,
  )) {
    const id = t.applied_to_payment?.payment_intent;
    if (
      t.type === "applied_to_payment" &&
      t.currency === "usd" &&
      typeof id === "string"
    )
      cashPayments.add(id);
  }
  let applied = 0;
  const allocations: string[] = [];
  for await (const p of st.invoicePayments.list({ invoice: invoice.id })) {
    const id = p.payment.payment_intent;
    if (p.status === "paid" && typeof id === "string" && cashPayments.has(id)) {
      applied += p.amount_paid ?? 0;
      allocations.push(p.id);
    }
  }
  const evidence = {
    status: invoice.status,
    balance: invoice.amount_remaining,
    applied,
    allocations,
    reconciled:
      invoice.status === "paid" &&
      invoice.amount_remaining === 0 &&
      applied === AMOUNT,
  };
  await q(
    "UPDATE resolve_cash_demo SET evidence=$2,checked_at=$3::timestamptz WHERE workspace_id=$1 AND (checked_at IS NULL OR checked_at <= $3::timestamptz)",
    [ws, JSON.stringify(evidence), readStarted],
  );
}

export async function refreshCashEvent(
  invoiceId?: string,
  customerId?: string,
) {
  if (!cashEnabled() || (!invoiceId && !customerId)) return;
  const rows = await q<{ workspace_id: string }>(
    "SELECT workspace_id FROM resolve_cash_demo WHERE invoice_id IS NOT NULL AND (invoice_id=$1 OR customer_id=$2)",
    [invoiceId ?? null, customerId ?? null],
  );
  for (const r of rows) {
    // Draft and event echoes during preparation have no posted allocation yet.
    const row = await cashState(r.workspace_id);
    if (row.funding_started) await nativeCash(r.workspace_id, "cash_read");
  }
}
