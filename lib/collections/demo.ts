import {hasMessaging} from "./connections";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseJsonl } from "../sources/csv";
import { repoRoot } from "../sources/fileLoader";
import { q, tx } from "../db/pool";
import { money } from "./format";
import {
  decide,
  validateAllocation,
  type Allocation,
  type Facts,
} from "./watch";
import {
  missingReceiptDecision,
  portalSamples,
  type ReceiptPreference,
} from "./portal";
import type { Workspace } from "../workspaces";

const START = "2026-12-05";
const END = "2026-12-08";
const BANK = "fixtures/inputs/FC.jsonl";
const PORTAL_STEPS = [
  "received",
  "approved",
  "payment_initiated",
  "paid",
] as const;
type PortalStep = (typeof PORTAL_STEPS)[number];
type Signal =
  | "promise"
  | "advance"
  | "bank"
  | "apply"
  | "teach_draft"
  | "teach_wait"
  | "forget"
  | "next_bill"
  | PortalStep;
const SIGNALS: Signal[] = [
  "promise",
  "advance",
  "bank",
  "apply",
  "teach_draft",
  "teach_wait",
  "forget",
  "next_bill",
  ...PORTAL_STEPS,
];
export const isSignal = (s: string): s is Signal =>
  SIGNALS.includes(s as Signal);
type Fern = {
  advice: {
    transfer_reference: string;
    currency: string;
    allocations: Allocation[];
    buyer_key: string;
  };
  bank: {
    transfer_reference: string;
    currency: string;
    settled_minor: number;
    status: string;
    payer: string;
    beneficiary: string;
  };
  open: Record<string, number>;
};

async function fernEvidence(): Promise<Fern> {
  const records = parseJsonl(
    readFileSync(path.join(/*turbopackIgnore: true*/ repoRoot(), BANK), "utf8"),
  );
  const advice = records.find((r) => r.type === "remittance_received")
    ?.payload as Fern["advice"];
  const bank = records.find((r) => r.type === "transfer_settled")
    ?.payload as Fern["bank"];
  if (!advice || !bank)
    throw new Error("Missing the sample remittance or bank record.");
  if (
    advice.buyer_key !== "FC" ||
    bank.payer !== "Fern Coast Inc." ||
    bank.beneficiary !== "Relaydesk Inc."
  )
    throw new Error(
      "The transfer parties do not match this customer and vendor.",
    );
  const rows = await q<{ ref: string; balance: string }>(
    "SELECT data->>'invoice_ref' ref, data->>'posted_open_balance_minor' balance FROM src_rows WHERE source='erp.invoices' AND data->>'erp_account'='NS-FC' AND data->>'currency'='USD'",
  );
  return {
    advice,
    bank,
    open: Object.fromEntries(rows.map((r) => [r.ref, Number(r.balance)])),
  };
}

type Event = { key: string; detail: string };
const policyScope =
  "policy:" +
  portalSamples.portal.debtor +
  ":" +
  portalSamples.portal.key +
  ":";
function snapshot(
  events: Event[],
  f: Fern,
  portal: boolean,
  sp: { invoice: string; balance: number; rejection: string } | undefined,
) {
  const has = (key: string) => events.some((e) => e.key === key);
  const rule = [...events].reverse().find((e) => e.key.startsWith(policyScope));
  const preference: ReceiptPreference | undefined = rule?.key.endsWith(":draft")
    ? "draft"
    : rule?.key.endsWith(":wait")
      ? "wait"
      : undefined;
  const lookupRows = portal
    ? portalSamples.invoices
        .slice(0, has("next_bill") ? 2 : 1)
        .map((invoice, i) => ({
          invoice,
          check: portalSamples.checks[i],
          title: missingReceiptDecision(
            invoice,
            portalSamples.checks[i],
            preference,
          ),
        }))
    : [];
  const portalStage: PortalStep | "rejected" =
    [...PORTAL_STEPS].reverse().find((s) => has("ap:" + s)) ?? "rejected";
  const today = has("advance") ? END : START;
  const watches: Facts[] = [
    {
      invoice: "DM-104",
      customer: "Linden Studio",
      balance: 85000,
      state: "open",
      due: "2026-12-04",
      promised: has("promise") ? "2026-12-07" : undefined,
    },
    {
      invoice: "DM-209",
      customer: "Bay Audio",
      balance: 42000,
      state: "open",
      due: "2026-12-04",
      retry: "2026-12-09",
    },
    ...(portal && sp
      ? [
          {
            invoice: sp.invoice,
            customer: "South Pier Services",
            balance: sp.balance,
            state: "open" as const,
            portalStatus: portalStage,
          },
        ]
      : []),
    ...Object.entries(f.open).map(([invoice, amount]) => {
      const allocated = has("apply")
        ? (f.advice.allocations.find((a) => a.invoice_ref === invoice)
            ?.amount_minor ?? 0)
        : 0;
      return {
        invoice,
        customer: "Fern Coast",
        balance: amount - allocated,
        state: "open" as const,
        paymentReported: true,
        unapplied: has("bank") && !has("apply") ? f.bank.settled_minor : 0,
        due: undefined,
      };
    }),
  ];
  return {
    today,
    watches: watches.map((fact) => ({ fact, decision: decide(fact, today) })),
    events,
    lookupRows,
    preference,
    portalStage,
    nextStage:
      PORTAL_STEPS[PORTAL_STEPS.indexOf(portalStage as PortalStep) + 1],
    portalReason: sp?.rejection,
    promised: has("promise"),
    advanced: has("advance"),
    funded: has("bank"),
    applied: has("apply"),
    advice: f.advice,
  };
}

// All scheduled suggestions are a vendor-private simulated outbox. The unique
// observation key and workspace lock keep concurrent scans and event replay safe.
export async function scan(
  ws: Workspace,
  signal?: Signal,
  actor = "AR analyst",
) {
  if (
    ws.vendor !== "relaydesk" ||
    !ws.connections.stripe ||
    !ws.connections.erp ||
    !hasMessaging(ws.connections)
  )
    throw new Error(
      "Connect billing, ERP and inbox sources to start collection watches.",
    );
  const f = await fernEvidence();
  const portal = !!ws.connections.portal;
  if (
    signal &&
    !["advance", "bank", "promise", "apply"].includes(signal) &&
    !portal
  )
    throw new Error("Connect the sample AP portal first.");
  let sp: { invoice: string; balance: number; rejection: string } | undefined;
  if (portal) {
    const portalRow = parseJsonl(
      readFileSync(
        path.join(
          /*turbopackIgnore: true*/ repoRoot(),
          "fixtures/procurement/baseline.jsonl",
        ),
        "utf8",
      ),
    )[0];
    const item = (
      await q<{ invoice: string; balance: number }>(
        `SELECT data->>'invoice_ref' invoice,(data->>'posted_open_balance_minor')::integer balance FROM src_rows WHERE source='erp.invoices' AND data->>'erp_account'='NS-SP' AND data->>'invoice_ref'=$1 AND data->>'po_number'=$2`,
        [portalRow.invoice_ref, portalRow.submitted_po],
      )
    )[0];
    if (item) sp = { ...item, rejection: String(portalRow.reason) };
  }
  return tx(async (cl) => {
    await cl.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [ws.id]);
    const log = async (key: string, detail: string) => {
      await cl.query(
        "INSERT INTO collection_events(workspace_id,key,detail) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        [ws.id, key, detail],
      );
    };
    const events = async () =>
      (
        await cl.query<Event>(
          "SELECT key,detail FROM collection_events WHERE workspace_id=$1 ORDER BY id",
          [ws.id],
        )
      ).rows;
    const before = snapshot(await events(), f, portal, sp);
    if (signal === "next_bill")
      await log(
        signal,
        "Harbor’s second invoice HP-111 arrived with a fresh, successful portal lookup (lookup-435).",
      );
    if (signal && ["teach_draft", "teach_wait", "forget"].includes(signal)) {
      const preference =
        signal === "teach_draft"
          ? "draft"
          : signal === "teach_wait"
            ? "wait"
            : undefined;
      if (preference !== before.preference) {
        await log(
          policyScope +
            before.events.filter((e) => e.key.startsWith(policyScope)).length +
            ":" +
            (preference ?? "revoked"),
          actor +
            " reviewed HP-110 / lookup-401. Scope: AR-HP-11, Harbor AP connector v1, successful lookup with no receipt. " +
            (preference
              ? "Reuse this instruction on subsequent invoices [" +
                preference +
                "]"
              : "Instruction withdrawn [revoked]"),
        );
      }
    }
    if (
      signal &&
      PORTAL_STEPS.includes(signal as PortalStep) &&
      !before.events.some((e) => e.key === "ap:" + signal)
    ) {
      if (!sp || before.nextStage !== signal)
        throw new Error("Refresh and deliver the next AP portal update.");
      let reference = "";
      if (signal === "received") {
        const inputs = parseJsonl(
          readFileSync(
            path.join(
              /*turbopackIgnore: true*/ repoRoot(),
              "fixtures/inputs/SP.jsonl",
            ),
            "utf8",
          ),
        );
        const ack = inputs.find((e) => e.type === "submission_acknowledged")
          ?.payload as
          | {
              invoice_ref: string;
              po_number: string;
              status: string;
              submission_id: string;
              gross_minor: number;
              currency: string;
            }
          | undefined;
        if (
          !ack ||
          ack.invoice_ref !== sp.invoice ||
          ack.status !== "accepted" ||
          ack.gross_minor !== sp.balance
        )
          throw new Error("Missing a matching AP acknowledgement.");
        const po = await cl.query(
          "SELECT 1 FROM src_rows WHERE source='erp.purchase_orders' AND row_key=$1 AND data->>'erp_account'='NS-SP' AND data->>'status'='open' AND data->>'currency'=$2 AND (data->>'remaining_minor')::integer >= $3",
          [ack.po_number, ack.currency, sp.balance],
        );
        if (!po.rowCount)
          throw new Error(
            "Current purchase order could not be verified for this debtor.",
          );
        reference = " · " + ack.submission_id + " on " + ack.po_number;
      }
      await log(
        "ap:" + signal,
        "South Pier portal · " +
          sp.invoice +
          " · status " +
          signal.replace("_", " ") +
          reference +
          ". ERP balance remains open until payment allocation is confirmed.",
      );
    }
    if (signal === "promise" && !before.promised) {
      if (before.advanced)
        throw new Error("The sample promise date is already past.");
      await log(
        signal,
        "Linden AP promised payment on Dec 7. Further reminders are paused.",
      );
    }
    if (signal === "advance")
      await log(
        signal,
        "Demo clock advanced to Dec 8. Rechecked all open watches.",
      );
    if (signal === "bank")
      await log(
        signal,
        "Bank feed confirmed transfer " +
          f.bank.transfer_reference +
          ". Checking remittance against open items.",
      );
    if ((signal === "bank" || signal === "apply") && !before.applied) {
      if (signal === "apply" && !before.funded)
        throw new Error("No settled transfer yet.");
      if (!validateAllocation(f.advice, f.bank, f.open))
        await log(
          "cash-exception",
          "Funds received. AR review required because the evidence did not match.",
        );
      else
        await log(
          "apply",
          "Exact match: settled transfer, payer, remittance and both open balances agree. Resolve automatically applied the sample funds in the private ledger.",
        );
    }
    const state = snapshot(await events(), f, portal, sp);
    for (const row of state.lookupRows)
      if (state.preference)
        await log(
          "receipt:" + row.invoice.id + ":" + state.preference,
          row.invoice.id +
            " · " +
            row.check.id +
            " · " +
            row.title +
            " using AR’s reviewed Harbor-only instruction. No external message sent.",
        );
    for (const { fact, decision } of state.watches) {
      if (decision.action === "remind")
        await log(
          "draft:" + fact.invoice + ":" + state.today,
          "Reminder drafted for " +
            fact.customer +
            ": “Could you confirm the payment date for " +
            fact.invoice +
            "? The open balance is " +
            money(fact.balance) +
            ". Thank you.”",
        );
    }
    return snapshot(await events(), f, portal, sp);
  });
}
