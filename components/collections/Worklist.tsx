import {q} from "@/lib/db/pool";
import { hasMessaging,channelConnected,missingEvidence } from "@/lib/collections/connections";
import { listComparisons } from "@/lib/compare";
import { turnsFor } from "@/lib/assistant/turn";
import QuestionLab from "./QuestionLab";
import Action from "../Action";
import Purchase from "./Purchase";
import { getPlan, usageCounts } from "@/lib/collections/meter";
import { cashEnabled, cashState } from "@/lib/collections/cash";
import { portalSamples } from "@/lib/collections/portal";
import { scan } from "@/lib/collections/demo";
import { wallet } from "@/lib/collections/billing";
import { money } from "@/lib/collections/format";
import { storedLedger } from "@/lib/collections/stripe-sources";
import { stripeKeyKind, env } from "@/lib/env";
import { approvalsFor, latestResult, getCase, paymentsFor } from "@/lib/cases";
import { decisionTrace } from "@/lib/trace";
import { sandboxAvailable } from "@/lib/stripe/pool";
import Trace from "../Trace";
import { fixtureInvoice } from "@/lib/engine/run";
import { PgStore } from "@/lib/db/pgStore";
import { VENDORS } from "@/lib/judges";
import type { Workspace } from "@/lib/workspaces";

export default async function Worklist({
  ws,
  caseId,
  token,
  purchaseMessage,
}: {
  ws: Workspace;
  caseId: string;
  token: string;
  purchaseMessage?: string;
}) {
  const url = `/api/w/${ws.vendor}/collections`;
  const link = (step: string) => `/w/${ws.vendor}?step=${step}`;
  const connected=!!ws.connections.stripe;
  const fullQueue=connected && !!ws.connections.erp && hasMessaging(ws.connections);
  const missing=missingEvidence(ws.vendor,ws.connections);
  const action = (signal: string, label: string) => (
    <Action url={url} body={{ signal }} label={label} secondary />
  );
  const [account, c, latest, approvals, ledger, plan, usage, cash] =
    await Promise.all([
      wallet(ws.id),
      getCase(caseId),
      latestResult(caseId),
      approvalsFor(caseId),
      storedLedger(caseId),
      getPlan(ws.id),
      usageCounts(ws.id),
      cashState(ws.id),
    ]);
  const live = !!c.stripe_binding && c.mode === "live";
  // Promise a sandbox invoice only when this deployment can actually prepare one.
  const sandbox = live ? { ok: true } : await sandboxAvailable().catch(() => ({ ok: false }));
  const testCheckout =
    ["secret_test", "restricted_test"].includes(stripeKeyKind()) &&
    !!env.expectedAccount();
  const vendor = VENDORS[ws.vendor];
  const base = connected
    ? await fixtureInvoice(new PgStore(), vendor.invoice_ref)
    : null;
  const erpOnly=!connected && !!(ws.connections.erp || ws.connections.customer);
  const posted=erpOnly?await q<{ref:string;customer:string;balance:number;currency:string}>(`SELECT i.row_key ref,c.data->>'bill_to_name' customer,(i.data->>'posted_open_balance_minor')::integer balance,i.data->>'currency' currency
    FROM src_rows i JOIN src_rows c ON c.source='erp.customer_master' AND c.row_key=i.data->>'erp_account'
    WHERE i.source='erp.invoices' AND c.data->>'seller'=$1 AND i.data->>'erp_status'='posted_open' ORDER BY i.row_key`,[vendor.seller]):[];
  const samples =
    fullQueue && ws.vendor === "relaydesk" ? await scan(ws) : null;
  const correction = [...approvals]
    .reverse()
    .find((a) => ["applied", "simulated_applied"].includes(a.status));
  const previousTurn = connected ? (await turnsFor(caseId)).filter(t=>t.reply).at(-1):undefined;
  const storedPair=previousTurn?(await listComparisons(caseId)).find(c=>c.kind==="context" && Number(c.buyer_message_id)===Number(previousTurn.buyer_message_id) && c.status==="done"):undefined;
  const title =
    c.status === "resolved"
      ? "Payment verified"
      : correction
        ? "Correction recorded"
        : latest?.result.question
          ? "Review buyer question"
          : ws.vendor === "tideway"
            ? "Watch until issued"
            : live && ledger
              ? ledger.decision.title
              : "Watch for a reply";
  return (
    <div className="stack collections">
      <header>
        <div className="tiny muted">{vendor.title} · Accounts receivable</div>
        <h1>Collections worklist</h1>
        <p className="lead">
          See which buyers need a follow-up and what is holding up payment.
        </p>
        <div className="plan-strip">
          {/* What this vendor pays Resolve, kept apart from the buyer invoices it collects. */}
          <a href="#resolve-plan" className="plan-chip">
            <small>{vendor.title}&rsquo;s Resolve plan</small>
            <b>{plan?.subscription_id ? "Monthly usage billing" : account.packs ? `${Math.max(0, account.remaining)} of ${account.packs * 5} prepaid investigations left` : "Free sample investigations"}</b>
            <span>{account.used} used{account.demo ? ` · ${account.demo} free samples` : ""}</span>
          </a>
          {ws.vendor === "relaydesk" && (live
            ? <div className="plan-chip ok"><small>Checkpoint</small><b>Your private Stripe test invoice is ready</b><span>{c.stripe_binding?.invoice_id ? <span className="mono">{c.stripe_binding.invoice_id}</span> : null} · {vendor.buyer}&rsquo;s bill, paid by the buyer</span></div>
            : c.mode === "live" && sandbox.ok && <div className="plan-chip"><small>Stripe sandbox</small><b>Preparing {vendor.buyer}&rsquo;s test invoice…</b><span>Opens on the AR review; about 2–5 minutes</span></div>)}
        </div>
        {connected && (
          <div className="row">
            <a href="#buyer-question">Ask about {vendor.buyer}’s invoice</a>
            <a href="#resolve-plan">View Resolve usage billing</a>
          </div>
        )}
      </header>
      {erpOnly && <section className="card"><div className="card-b stack"><h2>Open items from NetSuite</h2>
      {posted.length?posted.map(i=><div className="watch-row" key={i.ref}><b>{i.customer}</b><span>{i.ref} · {new Intl.NumberFormat("en-US",{style:"currency",currency:i.currency}).format(i.balance/100)}</span><span>Awaiting billing status</span></div>):<p>No posted open items for this organization in the sample ledger.</p>}</div></section>}
      {!connected && (
        <section className="card">
          <div className="card-b">
            <h2>Start watching invoices</h2>
            <p>Connect Stripe to watch issued invoices. Your sample data is already prepared.</p>
            <a className="btn" href={link("connect")}>
              Connect sample sources
            </a>
          </div>
        </section>
      )}
      {connected && ws.vendor==="relaydesk" && !fullQueue && <p className="small">Monitoring the Stripe invoice below. <a href={link("connect")}>Add NetSuite and a messaging source</a> to see collection follow-ups across customers.</p>}
      {samples && (
        <section className="card">
          <div className="card-b stack">
            <div className="row">
              <h2>Today’s collection decisions</h2>
              <span className="pill p-sim">
                Private simulation · {samples.today}
              </span>
            </div>
            <p className="small muted">
              The agent checks buyer AP status, payment promises, scheduled
              retries and incoming funds. Reminder drafts stay in this
              workspace.
            </p>
            {samples.watches.map(({ fact, decision }) => (
              <div className="watch-row" key={fact.invoice}>
                <div>
                  <b>{fact.customer}</b>
                  <div className="tiny muted">
                    {fact.invoice} · {money(fact.balance)} open
                  </div>
                </div>
                <div>
                  <b>
                    {decision.action === "remind"
                      ? "Reminder drafted"
                      : decision.title}
                  </b>
                  <div className="small muted">
                    {decision.why}{" "}
                    {decision.next && <>Next check {decision.next}.</>}
                  </div>
                </div>
              </div>
            ))}
            <div className="row">
              {!samples.promised &&
                !samples.advanced &&
                action("promise", "Receive Linden’s promise to pay")}
              {!samples.advanced && action("advance", "Advance to Dec 8")}
            </div>
            {ws.connections.portal ? (
              <>
                <details>
                  <summary>Harbor Press · no receipt in its AP portal</summary>
                  {samples.lookupRows.map(({ invoice, check, title }) => (
                    <div className="watch-row" key={invoice.id}>
                      <div>
                        <b>{invoice.id}</b>
                        <div className="tiny muted">
                          {money(invoice.balance)} · portal lookup {check.id}
                        </div>
                      </div>
                      <b>{title}</b>
                    </div>
                  ))}
                  <p className="small">
                    The portal lookup succeeded. Harbor has no receipt for this
                    invoice. How does your team handle this buyer?
                  </p>
                  <div className="row">
                    {samples.preference !== "draft" &&
                      action(
                        "teach_draft",
                        "Remember: prepare a resend for Harbor",
                      )}
                    {samples.preference !== "wait" &&
                      action("teach_wait", "Remember: wait for Harbor AP")}
                    {samples.preference &&
                      action("forget", "Withdraw instruction")}
                  </div>
                  {!samples.events.some((e) => e.key === "next_bill") &&
                    action("next_bill", "Check Harbor’s next invoice")}
                </details>
                {samples.portalReason && (
                  <details>
                    <summary>South Pier · track the buyer’s AP status</summary>
                    <p className="small">
                      Initial submission rejected: {samples.portalReason}.
                      Latest portal status:{" "}
                      <b>{samples.portalStage.replace("_", " ")}</b>. The $3,400
                      receivable stays open until cash is applied.
                    </p>
                    {samples.nextStage &&
                      action(
                        samples.nextStage,
                        "Receive AP update: " +
                          samples.nextStage.replace("_", " "),
                      )}
                  </details>
                )}
              </>
            ) : (
              <a href={link("connect")}>Connect the sample buyer AP portal</a>
            )}
            <details>
              <summary>Fern Coast says it already paid two invoices</summary>
              <p className="small">
                Remittance {samples.advice.transfer_reference} allocates{" "}
                {samples.advice.allocations
                  .map((a) => money(a.amount_minor) + " to " + a.invoice_ref)
                  .join(" and ")}
                .{" "}
                {samples.applied
                  ? "Resolve automatically applied the matching transfer. The sample ledger shows both allocations."
                  : samples.funded
                    ? "The transfer has settled. Its allocation needs AR review."
                    : "A remittance email arrived. Resolve is watching for the funds."}
              </p>
              {!samples.funded &&
                action("bank", "Receive sample bank settlement")}
            </details>
            <details>
              <summary>Decision and reminder history</summary>
              {samples.events.map((e) => (
                <p className="small" key={e.key}>
                  {e.detail}
                </p>
              ))}
            </details>
          </div>
        </section>
      )}
      {connected && base && (
        <section className="card">
          <div className="card-b stack">
            <div className="row">
              <span className="pill p-info">{title}</span>
              <span className="tiny muted">
                {live ? "Stripe sandbox invoice attached" : "Sample invoice"}
              </span>
            </div>
            <h2 id="buyer-question">{base.customer_label}</h2>
            <p className="small">
              {vendor.invoice_ref} · {money(base.total_minor)} originally{" "}
              {base.status === "draft" ? "estimated" : "billed"}
              {correction && (
                <>
                  {" "}
                  · {money(Number(correction.amount_minor))} correction{" "}
                  {correction.status === "simulated_applied"
                    ? "(simulated)"
                    : "(posted)"}
                </>
              )}
            </p>
            <p>
              {latest?.result.question ||
                (ws.vendor === "relaydesk"
                  ? "North Quay can ask whether employee-closed tickets belong on its bill. A question pauses collection while Resolve checks the evidence."
                  : "Harborlight can check which linen deliveries are billable before the draft is issued.")}
            </p>
            {latest && <Trace steps={decisionTrace(latest.result, approvals, latest.result.invoice.stripe ? await paymentsFor(latest.result.invoice.stripe.invoice_id) : [])} />}
            {<QuestionLab complete={!missing.length} caseId={caseId} token={token} vendor={ws.vendor} buyer={vendor.buyer} prior={previousTurn?{id:Number(previousTurn.id),question:previousTurn.question,reply:previousTurn.reply!,status:previousTurn.status,by:previousTurn.by}:undefined} pair={storedPair?.arms??[]}/>} {missing.length>0 && <p><a href={link("connect")}>Connect supporting records</a> to verify the work behind the invoice. Needed: {missing.join(", ")}.</p>}
            {samples && (
              <details>
                <summary>Incoming buyer messages</summary>
                <p className="small">
                  Deliver a sample message. Resolve matches the source account
                  and billing period to an open invoice, then investigates in
                  the buyer conversation.
                </p>
                <div className="row">
                  {portalSamples.incoming
                    .filter(
                      (m) =>
                        channelConnected(ws.connections,m.channel) &&
                        !samples.events.some(
                          (e) => e.key === "inbound:" + m.id,
                        ),
                    )
                    .map((m) => (
                      <span key={m.id}>
                        {action(
                          "inbound:" + m.id,
                          m.id === "slack-195"
                            ? "Try the Irish account"
                            : "Receive " + m.channel + " dispute",
                        )}
                      </span>
                    ))}
                </div>
                {samples.events
                  .filter((e) => e.key.startsWith("inbound:"))
                  .map((e) => (
                    <p className="small" key={e.key}>
                      {e.detail}
                    </p>
                  ))}
              </details>
            )}
            <div className="row">
              <a href={link("graph")}>See how the customer matched</a>
              {ws.vendor==="relaydesk" && <a href={link("learn")}>Teach Resolve from a decision</a>}
              <a className="btn secondary" href={`/buyer/${token}`}>
                Open buyer conversation
              </a>
              {latest && (
                <a className="btn secondary" href={link("ar")}>
                  Review investigation
                </a>
              )}
            </div>
            <details>
              <summary>Vendor Stripe evidence</summary>
              <p className="small muted">
                {live
                  ? "Read this workspace’s bound sandbox account. Snapshot time appears below."
                  : "The invoice is a sample. Binding a Relaydesk sandbox invoice enables direct reads."}
              </p>
              {ws.vendor === "relaydesk" && !ledger && (
                <dl className="source-list">
                  <dt>Customer and billing configuration</dt>
                  <dd>
                    Sample customer {base.customer_alias} maps to ERP debtor{" "}
                    {base.erp_debtor_id}. The fixture line is{" "}
                    {base.quantity.toLocaleString()} recorded units at{" "}
                    {money(base.unit_amount_minor)} each.
                  </dd>
                  <dt>Invoice events and retries</dt>
                  <dd>
                    The watch uses due dates and the next scheduled attempt. Bay
                    Audio demonstrates a failed attempt due for retry in the
                    sample queue.
                  </dd>
                  <dt>Credit notes</dt>
                  <dd>
                    {correction
                      ? "Recorded correction: " +
                        money(Number(correction.amount_minor)) +
                        "."
                      : "An analyst must approve a proposed adjustment before it changes the balance."}
                  </dd>
                  <dt>Invoice Payments and customer cash</dt>
                  <dd>
                    Invoice Payments identify what was applied. The customer
                    cash balance identifies funds awaiting allocation. Try Fern
                    Coast below to see the difference with sample records.
                  </dd>
                </dl>
              )}
              {live && action("stripe", "Refresh from vendor Stripe")}
              {ledger && (
                <>
                  <p className="small">
                    Last checked {ledger.asOf} · {ledger.decision.title} ·{" "}
                    {ledger.decision.why}
                  </p>
                  {ledger.reads.map((r, i) => (
                    <p className="small" key={i}>
                      <b>{r.title}</b> · {r.value} {r.id && <code>{r.id}</code>}
                    </p>
                  ))}
                </>
              )}
            </details>
          </div>
        </section>
      )}
      {ws.vendor === "relaydesk" &&
        connected &&
        cashEnabled() &&
        testCheckout && (
          <section className="card">
            <div className="card-b stack">
              <h2>Atlas Press · Stripe bank transfer</h2>
              <p className="small">
                This optional $85 test invoice uses Stripe’s automatic
                bank-transfer reconciliation.
              </p>
              {!cash?.evidence &&
                action("cash_prepare", "Prepare $85 test invoice")}
              {cash?.evidence && (
                <>
                  <p>
                    {cash.evidence.reconciled
                      ? "Cash applied · stop collection"
                      : "Watching for a matching allocation"}{" "}
                    · {money(cash.evidence.balance)} open
                  </p>
                  {!cash.funding_id &&
                    !cash.evidence.reconciled &&
                    action(
                      "cash_fund",
                      "Simulate incoming $85 transfer in Stripe",
                    )}
                  {action("cash_read", "Check Stripe allocation")}
                  <details>
                    <summary>Stripe records</summary>
                    <p className="small">
                      {[
                        cash.invoice_id,
                        cash.funding_id,
                        ...cash.evidence.allocations,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </details>
                </>
              )}
            </div>
          </section>
        )}
      {ws.vendor === "relaydesk" && connected && (
        <div className="proof-links">
          <a href={link("graph")}>
            <b>Customer context graph</b>
            <span>Inspect the source records behind the match.</span>
          </a>
          <a href={link("learn")}>
            <b>Learning across cases</b>
            <span>Review one source, then test a fresh charge.</span>
          </a>
          <a href={link("compare")}>
            <b>Model comparison</b>
            <span>Replay one question with the same evidence.</span>
          </a>
        </div>
      )}
      <section className="card">
        <div className="card-b stack">
          <h2 id="resolve-plan">{vendor.title}’s Resolve plan</h2>
          <p className="small">
            Relaydesk and Tideway pay for completed investigations. Follow-up
            questions, disputed customer identities and reminder drafts are
            free.
          </p>
          {plan?.subscription_id ? (
            <div>
              <h3>Monthly usage · $1 per investigation</h3>
              <p>
                {usage.recorded} metered here · {usage.accepted} acknowledged by
                Stripe
              </p>
              {action("read_meter", "Refresh Stripe usage and invoice preview")}
              {plan.evidence && (
                <p className="small">
                  Stripe meter: {plan.evidence.usage} units · upcoming invoice
                  line: {plan.evidence.quantity ?? "awaiting quantity"} units,{" "}
                  {plan.evidence.amount === null
                    ? "awaiting amount"
                    : money(plan.evidence.amount)}
                  . Checked {plan.evidence.checked}.
                </p>
              )}
              <details>
                <summary>Stripe Billing records</summary>
                <p className="small">
                  Customer {plan.customer_id} · subscription{" "}
                  {plan.subscription_id} · price {plan.price_id} · meter{" "}
                  {plan.meter_id}{plan.evidence?.invoice && <> · invoice preview {plan.evidence.invoice}</>}
                </p>
              </details>
            </div>
          ) : (
            testCheckout && (
              <div>
                <Action
                  url={url}
                  body={{ signal: "enable_meter" }}
                  label="Enable monthly usage billing · $1 per investigation (test)"
                />
                <p className="tiny muted">
                  Enable before the first investigation. Existing prepaid units
                  are used first. No earlier free samples are billed.
                </p>
              </div>
            )
          )}
          <details>
            <summary>Prepaid option · $5 for five investigations</summary>
            <p className="small">
              The vendor pays Resolve here. Its buyers pay the vendor on their
              own invoices. The demo uses one assigned Stripe test account for
              both flows. One credit per completed investigation. Follow-ups and
              repeated checks are included. Without a paid plan, showcase
              cases run as free samples.
            </p>
            <div className="row">
              <b>{account.remaining} prepaid credits</b>
              <span className="small muted">
                {account.used} used · {account.demo} sample investigations
              </span>
            </div>
            {purchaseMessage && <p role="status">{purchaseMessage}</p>}
            {testCheckout && !plan?.subscription_id ? (
              <Purchase vendor={ws.vendor} />
            ) : (
              <p className="small muted">
                {plan?.subscription_id
                  ? "This workspace uses monthly usage billing."
                  : "Test Checkout requires the assigned Stripe sandbox."}
              </p>
            )}
          </details>
        </div>
      </section>
    </div>
  );
}
