import {channelConnected,missingEvidence} from "./connections";
import records from "../../fixtures/collections/portal.json";
import { q } from "../db/pool";
import { postBuyerMessage } from "../assistant/turn";
import { primaryCase, type Workspace } from "../workspaces";
import { getCase } from "../cases";

export const portalSamples = records;
export type ReceiptPreference = "draft" | "wait";
export function missingReceiptDecision(
  invoice: (typeof records.invoices)[number],
  check: (typeof records.checks)[number],
  preference?: ReceiptPreference,
) {
  const portal = records.portal;
  if (
    !check.querySucceeded ||
    check.invoice !== invoice.id ||
    invoice.debtor !== portal.debtor ||
    check.scope !== portal.key ||
    check.account !== portal.account ||
    check.result !== "no_receipt"
  )
    return "Verify the portal lookup";
  if (preference === "draft") return "Prepare a resend draft";
  if (preference === "wait") return "Wait for the AP team";
  return "Ask AR whether to resend";
}

export function matchInbound(
  message: (typeof records.incoming)[number],
  seller: string,
  items: { invoice: string; debtor: string; period: string }[],
) {
  const bindings = records.channelDirectory.filter(
    (r) =>
      r.seller === seller &&
      r.channel === message.channel &&
      r.sender === message.sender,
  );
  if (bindings.length !== 1) return null;
  const matches = items.filter(
    (i) =>
      i.debtor === bindings[0].debtor &&
      i.period === message.period &&
      (!message.invoice || message.invoice === i.invoice),
  );
  return matches.length === 1 ? matches[0] : null;
}

export async function receiveInquiry(ws: Workspace, sourceId: string) {
  const message = records.incoming.find((m) => m.id === sourceId);
  if (
    ws.vendor !== "relaydesk" ||
    !message ||
    !channelConnected(ws.connections,message.channel) ||
    !ws.connections.erp ||
    !ws.connections.stripe
  )
    throw new Error("Connect the invoice, ERP and incoming source first.");
  const pc = await primaryCase(ws.id);
  const c = pc && (await getCase(pc.id));
  if (!c || c.closed_at || c.archived_at)
    throw new Error("Open an active collection case first.");
  const items = await q<{ invoice: string; debtor: string; period: string }>(
    `SELECT e.data->>'invoice_ref' invoice, e.data->>'erp_account' debtor,e.data->>'period' period FROM src_rows e
    JOIN src_rows s ON s.source='stripe.baseline' AND s.row_key=e.data->>'invoice_ref' AND s.data->'metadata'->>'seller'=$1
    AND s.data->'metadata'->>'erp_debtor_id'=e.data->>'erp_account'
    WHERE e.source='erp.invoices' AND e.data->>'erp_status'='posted_open'`,
    [c.seller],
  );
  const matched = matchInbound(message, c.seller, items);
  const linked = matched?.invoice === c.invoice_ref;
  const detail = linked
    ? `${message.channel} ${message.id} → verified sender ${message.sender} → ERP ${matched.debtor} → ${matched.period} open invoice ${matched.invoice}. Buyer question routed to the invoice investigation.`
    : `${message.channel} ${message.id} held. Sender, invoice reference and billing period could not be matched to this case. No customer usage accessed.`;
  if (linked && missingEvidence(ws.vendor,ws.connections).length) throw Error("Connect the signed contract and product records to investigate this matched inquiry.");
  if (linked)
    await postBuyerMessage(
      c.id,
      message.id,
      message.body,
      "sample " + message.channel,
      message.channel,
    );
  await q(
    "INSERT INTO collection_events(workspace_id,key,detail) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
    [ws.id, "inbound:" + message.id, detail],
  );
  return { linked, detail };
}
