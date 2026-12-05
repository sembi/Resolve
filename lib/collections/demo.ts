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
import type { Workspace } from "../workspaces";

const START = "2026-12-05";
const END = "2026-12-08";
const BANK = "fixtures/inputs/FC.jsonl";
type Signal = "promise" | "advance" | "bank" | "apply";
const SIGNALS: Signal[] = ["promise", "advance", "bank", "apply"];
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
function snapshot(events: Event[], f: Fern) {
  const has = (key: string) => events.some((e) => e.key === key);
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
    promised: has("promise"),
    advanced: has("advance"),
    funded: has("bank"),
    applied: has("apply"),
    advice: f.advice,
  };
}

// All scheduled suggestions are a vendor-private simulated outbox. The unique
// observation key and workspace lock keep concurrent scans and event replay safe.
export async function scan(ws: Workspace, signal?: Signal) {
  if (
    ws.vendor !== "relaydesk" ||
    !ws.connections.stripe ||
    !ws.connections.erp ||
    !ws.connections.inbox
  )
    throw new Error(
      "Connect billing, ERP and inbox sources to start collection watches.",
    );
  const f = await fernEvidence();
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
    const before = snapshot(await events(), f);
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
          ". Funds await allocation.",
      );
    if (signal === "apply" && !before.applied) {
      if (!before.funded || !validateAllocation(f.advice, f.bank, f.open))
        throw new Error(
          "The transfer, remittance and open balances must agree before applying cash.",
        );
      await log(
        signal,
        "AR approved the sample remittance allocation. Both invoice balances were updated in this simulation.",
      );
    }
    const state = snapshot(await events(), f);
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
    return snapshot(await events(), f);
  });
}
