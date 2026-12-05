# Deploy and verify Resolve

## Standalone collections demo

Apply schema v6 on the protected setup screen once. Existing source imports and judge workspaces are reused. Set `RESOLVE_PUBLIC_URL` to the judge-facing origin and `CRON_SECRET` to a private random value in Vercel. The daily watch runs at 09:00 UTC. The per-workspace demo clock runs immediately without cron. Register `checkout.session.completed` for Resolve pack fulfillment plus `invoice.sent`, `invoice.finalized`, `invoice.updated`, `invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`, `invoice.voided`, `invoice_payment.paid`, `customer_cash_balance_transaction.created` and `credit_note.created/updated/voided` (three separate events) for vendor collection watches. Use the same signature-verified endpoint. Checkout requires card payments enabled and test permissions to create/retrieve Checkout Sessions. Ledger reads use Customer, Customer cash balance, Invoice Payments, Subscription, Price, Meter and Credit Note permissions. Unavailable reads are labelled.

Open the [judge walkthrough](HACKATHON-SCOPE.md). After buying the pack, verify the test Checkout Session and five credits in the same workspace. After a buyer dispute, check four credits; refreshing or asking again must leave four. Seller software purchases and buyer invoice settlement are separate actions inside the assigned test account.


Everything happens in the browser. Secrets go only into Vercel and Stripe settings, never into git or chat.

## Demonstrating the Usage-Based Billing track

1. Migrate to v6 on the assigned test deployment. In a fresh judge workspace connect the sources and open Collections. Enable the monthly $1-per-investigation test plan before submitting a dispute. This provisions a separate Resolve subscriber, sum meter, recurring price and subscription. Earlier free samples stay free.
   - The subscriber gets the workspace's billing email, which is the email the judge signed in with. `send_invoice` subscriptions need one.
   - A workspace that failed on Dec 5 with *"The customer needs a valid email"* can retry from the same button. The existing subscriber gets the email added, and no second subscriber or subscription is created.
2. Deliver the sample Slack dispute. Refresh the Stripe usage and invoice preview in the Resolve plan. Check the acknowledged unit, independent meter summary and matching $1 invoice line. Aggregation is asynchronous. Show pending if either read is still processing. Follow-ups and the Irish-account hold add no usage.
3. For a card payment, use the approved buyer credit and hosted invoice payment flow, or buy prepaid units in a different workspace. The buyer invoice and Resolve software invoice have different payers.
4. For optional native bank transfer proof set RESOLVE_US_BANK_TRANSFER_DEMO=true only if the assigned sandbox supports USD US bank transfers and grants test-helper permissions. Prepare the isolated $85 invoice, simulate incoming funding, and refresh until its Invoice Payment and customer cash application agree. Webhooks also refresh the result. Otherwise leave the switch off and use the Fern Coast simulation.

## Release test for a new judge (Dec 5 audit)
Run this on the deployed app.
1. From a fresh signup, buy the $5 test pack. The test card `4242 4242 4242 4242` is shown before Checkout.
2. Choose **Connect demo sources**. Stripe is the first card. Then choose **Open Collections**.
3. The header shows *Relaydesk's Resolve plan* (five prepaid investigations) separately from North Quay's invoice. Once the sandbox invoice is bound, it also shows the checkpoint *Your private Stripe test invoice is ready*.
4. Ask a free-text question about a ticket. Then ask *If I ask about NQ-05532 twice, do I get another $2?* The answer says the $2 is already in the proposed $2,400 credit. The buyer and AR show the same delivered reply, and the plan still shows one used investigation.
5. Inspect the UK match: the worklist's *Customer context graph* card opens the graph.
6. Approve the credit. Stripe must show one $2,400.00 credit note on the metered line, with the text in the memo, and $9,600.00 remaining. Approve again: there is still one credit note.
   - If Stripe rejects the write, AR shows *Credit failed · $12,000.00 still open* with Stripe's message and a **Retry** button. The buyer sees that $12,000.00 is still open.
7. Pay exactly $9,600.00 by test card and confirm **Paid** (verified webhook) on the buyer and AR views.
8. On **Disputes**, scroll to **Stripe activity**. It should read Invoiced $12,000.00 − Credit note $2,400.00 − Paid $9,600.00 = Remaining $0.00. Each step shows its object ID: meter, subscription, test clock, invoice, metered line, credit note, payment and `invoice.paid` event. It also shows the replayed approval and any ignored webhook redelivery. **Stripe-hosted invoice** opens Stripe's public page, which shows the same balance.
9. Optional failed-payment check: on a second judge's invoice, pay with `4000 0000 0000 0341` (attaches, then declines). Stripe activity shows **Payment failed** and $9,600.00 still remaining.

`e2e/first-run.cjs` covers the steps that need no Stripe keys.

## 1. Merge and import into Vercel
1. On GitHub, open the pull request for the buyer AP and usage-billing demo and choose **Merge**.
2. In Vercel, choose **Add New → Project**, then **Import** the repository. Leave **Root Directory** as the repository root. Vercel detects Next.js. Choose **Deploy**.
   The first deploy succeeds without any credentials; pages tell you what is missing.
3. Under **Storage**, choose **Create Database → Neon (Postgres)** and connect it to the project for **Production**. This sets `DATABASE_URL`. `POSTGRES_URL` is also accepted as a fallback.

## 2. Environment variables (Production)
Go to **Project → Settings → Environment Variables** and add these for **Production**:

| Name | Value |
|---|---|
| `DEMO_ADMIN_SECRET` | Your own random string, 12+ characters. You use it to sign in as the operator (the AR analyst). |
| `STRIPE_SECRET_KEY` | A `sk_test_…` key, or a `rk_test_…` key, from the **organizer-assigned** Stripe test environment. A restricted key needs read access to the account identity and write access to Billing meters, meter events, products, prices, customers, subscriptions, invoices, credit notes and test clocks. |
| `STRIPE_EXPECTED_ACCOUNT_ID` | The `acct_…` ID of that same environment. To find it in Stripe, open **Settings → Business → Account details**. |
| `OPENAI_API_KEY` | Your OpenAI key. Optional: without it, the app falls back to a deterministic citation scan and template replies, and labels them. |
| `OPENAI_MODEL` | A model that supports structured outputs, for example `gpt-4.1-mini`. |

Then go to **Deployments**, open **⋯** on the latest deployment and choose **Redeploy**.

If **Deployment Protection** (Vercel Authentication) is enabled, either turn it off for Production, or keep it and make sure the stable Production domain (`<project>.vercel.app`) is reachable by Stripe. The webhook must be publicly reachable; signature validation protects it.

## 3. Register the webhook
1. Copy the stable Production URL from the Vercel project page, for example `https://resolve-puce.vercel.app`.
2. In the assigned Stripe test environment, go to **Developers → Webhooks → Add destination**. Choose **Your account** and select these events:
   - `invoice.payment_succeeded`
   - `invoice.paid`
   - `invoice.payment_failed`
3. Choose **Webhook endpoint** and enter `https://<stable-domain>/api/stripe/webhook`. Create it.
4. Reveal the destination's **Signing secret** (`whsec_…`). Add it as `STRIPE_WEBHOOK_SECRET` in Vercel Production.
5. **Redeploy** again so the server picks up the new secret.

## 4. Presenter tools (`/presenter`; `/setup` redirects there)
Open `https://<stable-domain>/presenter` and sign in with `DEMO_ADMIN_SECRET`. The top half holds the demo controls (threads, remembered matches, what-if runs). The **Setup** steps are below them. Each step is explicit and safe to re-run, and progress is stored in Postgres.

1. **Configuration.** This is read-only. Every row should be green.
2. **Migrate database.** Expect **schema v6**. An older database shows *schema vN, this build needs v6*. Choose **Re-run migration**. It keeps all data. (v3 adds judge accounts, workspaces and the sandbox invoice pool. v4 adds learning-experiment runs. v5 adds collection watches and packs. v6 adds metered subscriptions, usage reporting and bank reconciliation proof.)
3. **Load simulation data.** The import runs once per dataset version; loading again reports the version and skips it. Expect `product.billing_outbox` 14,871 and `dispatch.billing_scans` 124. This build adds the small closure-sync extract (`closure.events` 4, `closure.helpdesk_audit` 2, `closure.connectors` 2). On a database imported by an earlier build, the step shows a new packaged version; choose **Import new dataset version** once.
4. **Verify Stripe account.** This is read-only. It must show **verified** and **matches STRIPE_EXPECTED_ACCOUNT_ID** before any write is enabled.
5. **Prepare demo invoice.** This step is unchanged from v1: the test clock, 6,000 metered units, and an OPEN $12,000 invoice. When it finishes, the invoice is bound to the North Quay thread. **Start a fresh run** later archives the old thread (its history, credit and payment are kept) and opens a new thread with a new customer link. The `/` page always opens the newest one.
6. **Webhook.** Signed events appear here as they arrive.

## 5. Smoke test
1. **Customer.** In `/presenter`, open the North Quay customer link (`/` is now the judge landing page). Above the fold: Relaydesk, *billed to North Quay UK Billing*, **$12,000.00 due**, `6,000 resolved tickets × $2.00`, and **Ask about this bill**.
2. Click the suggested question, then **Send**. Within about 10 seconds the reply arrives, labelled **Relaydesk Billing Assistant · powered by Resolve**. Chips show the reads it made, for example *Recounted INV-NQ-11 usage* and *Checked agreement OF-NQ §3*. The reply gives 300 extra events ($600), 900 employee-closed tickets ($1,800), 4,800 billable ($9,600) and a $2,400 credit waiting for approval.
3. Ask *Can you show me one of those tickets?*. The answer covers NQ-04801: billed twice ($4.00), closed by your employee, $0 allowed, already included in the $2,400. Then ask *How many times can one ticket count?*. It answers from §2 and proposes no new credit.
4. **Analyst.** In another window, open `/inbox` and sign in. Open **North Quay UK Billing**. The conversation is on the left. The card on the right reads **Needs your approval · $2,400.00 credit**, with the basis rows and the customer line (*… covers quay-live. quay-live-ie has its own contract (OF-IR-701). Only quay-live tickets were counted.*).
   - **Inspect this answer** under any reply shows the model, the question, the evidence requested, the source records and the checks.
   - **See source records** opens *Which customer records belong to this bill?*.
   - **View decision history** shows revisions, approvals, payments, the audit log and the sources accessed.
5. Choose **Approve $2,400.00 credit**. The card turns to **Credit posted · $2,400.00**, with the `cn_…` number and **Balance · $9,600.00 due**. The customer's conversation shows *Credit note posted · $2,400.00 · balance now $9,600.00*. Approving again for the same revision adds nothing.
6. Choose **Save this customer match for future cases**.
7. **Optional failed payment.** On the hosted invoice page, pay with `4000 0000 0000 0341`. The conversation shows *Payment failed · $9,600.00 still due*, and the invoice stays open.
8. **Customer:** choose **Pay $9,600.00** and pay with `4242 4242 4242 4242`. The webhook verifies the payment. *Payment received* appears in the conversation, and the card lists **Payment confirmed**. If the webhook is not configured, call `POST /api/cases/<id>/payment` while signed in to run a re-check.
9. **Case B.** In `/presenter`, choose **Create case B (new North Quay thread)** and open its customer link. Ask *Did you include our Irish team's tickets?*. The answer says only the workspace under OF-NQ was counted. Case B's card shows *Used the quay-live workspace confirmed in case-relaydesk-live. Current agreement and activation checked.* After case A's credit, case B proposes no further credit.
10. **Revoke.** In **Remembered customer matches**, choose **Revoke**. Open threads recompute. Case B shows **On hold · customer match not confirmed**: no usage was read and there is no approve button. Choose **Restore** to return to the result.
11. **Tideway** (*simulated*). Switch the inbox to **Tideway Linen** and open the customer link from the case. Send the suggested question. The answer covers 108 signed deliveries = $2,700, with a $300 reduction proposed. Approve it; the result is labelled simulated.

## 6. Three-minute demo script
- **0:00. The customer asks.** Open `/`. The North Quay invoice shows $12,000 due. Click the suggested question and send it. Narrate while it works: *the model plans which records to read; code checks the request, reads only this customer's workspace, and hands back facts; the model writes the answer; code checks every number before it posts.*
- **0:35. Follow-ups.** Ask *Can you show me one of those tickets?* and get NQ-04801, billed twice and closed by an employee, at $0 allowed. Ask *How many times can one ticket count?* and get §2. Point out the chips showing what was read, and the open **Evidence** panel.
- **1:05. The analyst.** Open `/inbox`, then North Quay. It is the same conversation, plus one card: **Needs your approval · $2,400 credit**, with the basis $600 + $1,800. Open **Inspect this answer** to show the model, the requests, the source records and the checks. Open **See source records**: ERP AR-1844 → OF-NQ → §5 ENT-914 → ACT-801 → quay-live. The Irish workspace is excluded under OF-IR-701, and the code snapshot is shown only as a mechanism.
- **1:45. Approve and pay.** Approve the $2,400 credit. The customer sees *Credit note posted · balance now $9,600*. Pay with 4242. *Payment received* appears, verified through the signed webhook.
- **2:15. Memory.** Save the match. In presenter tools, create case B and ask about the Irish team. The card says *Used the quay-live workspace confirmed in case A. Current agreement and activation checked.* Revoke the match: case B goes on hold before any usage is read. Restore it.
- **2:45. Second seller.** Switch the inbox to Tideway Linen (simulated): 108 signed deliveries, $2,700, using no code or software-tenant data.

## 7. Judge demo (self-guided)
### Before judging (operator, once)
1. Optional: in Vercel Production, set `JUDGE_SIGNUP_CODE` and give the code to judges. Leave it empty for open sign-up. Set the other limits only if you want different values (see `.env.example`), then **Redeploy**.
2. In `/presenter`, complete steps 1–4 (configuration, migration to v7, data, Stripe account check).
3. Recommended: in step **5b Prepare judge invoices**, choose a count (one per expected judge, max 20 per click) and choose **Prepare N judge invoices**. Keep the page open; it advances each slot in bounded steps (test clock, 6,000 metered units, finalized OPEN invoice). Every slot must end **ready**. Use **Retry** on a failed slot.
   - **Automatic supply.** If the pool runs dry, it refills on demand. A judge choosing Relaydesk, or waiting on the AR step, reserves a ready invoice. If none is ready, the app keeps up to `JUDGE_POOL_TARGET` (default 2) invoices preparing. The judge's AR panel advances them one bounded step per request, under a per-slot lease, so two judges never advance the same slot. A judge waits about 2–5 minutes for a fresh invoice, and the page shows progress meanwhile.
   - **Preconditions.** Supply needs `sk_test_`/`rk_test_` keys and a verified `STRIPE_EXPECTED_ACCOUNT_ID`. The read-only account check reruns when stale.
   - **Failures.** Three failed slots within an hour stop automatic supply until you look at `/presenter`.
   - **Turning it off.** Set `JUDGE_POOL_TARGET=0`.
   - **What never triggers it.** Nothing is prepared on page load for anyone else, or on deploy.
   - **Operator-only diagnostics.** Pool numbers appear only in `/presenter`. Judges see either their own invoice, a progress message, or *Practice the correction with sample data. Card payment is unavailable for this run.*

### What a judge does
1. Open the public URL. Choose the vendor and the member email. Buy the $5 starter pack in Stripe test Checkout or choose **Try a simulated purchase**. The simulated option creates no purchase credits. Register or sign in with the assigned email. The checkout return also offers a private link for the teammate to enroll in a different browser.
2. Connect sources individually or choose **Connect all demo sources**. Stripe alone shows the sample invoice. ERP and messaging unlock the collection watches. Each workspace keeps its selections.
3. Open **Collections worklist**. Type your own question under **Ask as North Quay**, or draw five scoped ticket IDs and edit a question. Compare **Invoice alone** and **With linked records**. Follow the invoice link to inspect the customer graph, or open **Teach Resolve from a decision** to compare one reviewed rule off and on. Results identify live model output and fallback. The context comparison and model comparison share the per-judge allowance.
4. **Buyer invoice.** **Open buyer invoice →** opens the bill itself, marked *You're North Quay, the buyer*, with one **Review as Relaydesk AR →** handoff. The line reads *6,000 recorded ticket events*. One suggested prompt at a time fills the box; it can be edited, and **Send** uses the normal assistant. Back in the workspace, **Why this answer?** shows the exact text sent, the returned model, the reads and the cited facts. Each answer is labelled live model, template fallback, model unavailable, or replayed.
5. **Review as AR.** The page leads with **Approve a $2,400.00 credit?**: original $12,000.00, $9,600.00 after posting, and the two reasons (extra events, employee-closed tickets). The latest question sits under the decision; the full conversation is expandable. The panel above shows this judge's own sandbox invoice, or *Preparing your private Stripe test invoice… step n of 9*. If Stripe is not configured or supply is off, the panel says *Practice the correction with sample data. Card payment is unavailable for this run.*; after **Practice with sample data**, every amount is labelled simulated. Choose **Approve $2,400.00 credit**. Payment is a separate buyer action: back on the buyer invoice, choose **Pay**, pay with `4242 4242 4242 4242`, and the signed webhook verifies it.
6. **Learning** (optional). Title: *Can Resolve answer the next dispute without calling Operations again?* Choose **Investigate case A**. The answer attributes the buyer's claim (*You've told us your staff closed it. The synced record doesn't identify the closer, so we've asked Operations to verify the $2.00 charge*). It needs Operations, because the closure was mirrored by `closure-sync`. As Operations, confirm *For Relaydesk's closure-sync v1, use the original help-desk audit's final closer*. Case A becomes $0. Then **Compare reviewed context off vs on** for case B. The headline puts *Needs Operations* next to *Verified $2.00 charge*. Versions, hashes and raw records are behind **Show proof** (finding used: `reviewed_fact:<id>`). **Simulate closure-sync upgrade to v2**, **Revoke**, or **Provisioning retracts ACT-801** each hold the next run; the retraction holds before any ticket is read.
7. **Compare models** (optional). Pick an answer and a mode, then **Compare this answer** (three live comparisons per judge by default). By default both models get the facts as they were when that answer was given: a pre-approval turn is replayed with $12,000.00 due and a $2,400.00 proposal, even after approval. Each answer is labelled *Credit pending* or *Credit posted*, and the result says whether the evidence matches the original answer fact for fact. **Ask both models with today's balance** is a separate choice. Refreshing shows the stored result. **Recorded evaluation** is a secondary disclosure: run b2529aab, 8 labelled turns per model, one repeat, one reviewer, with its limits stated.
8. **Tideway Linen** (simulated). Switch vendor at the top left. Ask *Do empty-cart pickups count under our Grand Pier agreement? How much should Harborlight pay for the signed clean-cart deliveries?* The answer gives the reconciliation: *The draft shows $3,000.00. Your agreement covers 108 signed deliveries at $25.00 each, or $2,700.00. The proposed $300.00 reduction is awaiting review.* After approval the status reads **Draft corrected** and the answer says the draft has been corrected to $2,700.00.

### Deployed verification checklist
- [ ] `/presenter` configuration all green; schema v6; data imported including closure-sync rows.
- [ ] Stripe account verified; N pool slots **ready** (or `JUDGE_POOL_TARGET` > 0 and one fresh judge reaches a bound invoice after the progress message).
- [ ] Two fresh judge accounts reach two **distinct** open sandbox invoices (different `in_…` IDs in each AR step's decision history). Revisiting either AR page creates no extra invoice or credit.
- [ ] Two judges in two browsers: each sees only their own conversation. Opening the other judge's `/api/cases/<id>/…` returns 403.
- [ ] Judge AR step shows *Your own test-mode invoice … is attached*. The approval creates a `cn_…` credit note, and the invoice shows $9,600 remaining.
- [ ] A test-card payment arrives through the webhook (`/presenter` webhook list) and the buyer sees *Payment received*. A `…0341` failure leaves $9,600 open.
- [ ] Learning: A needs Operations → confirm → A $0; B off needs Operations, on $2. The v2 upgrade, revoke and ACT-801 retraction each hold.
- [ ] Compare: one comparison stored; a refresh does not re-run it; the allowance counts down.

### Three-minute judge script
- **0:00.** Choose Relaydesk, purchase or simulate the starter pack, register and connect the sample tools. Open Collections and show a reminder alongside a scheduled retry. Ask your own invoice question or draw a ticket; compare the two evidence sets and open the customer match.
- **0:30.** Open the buyer invoice, send the suggested question, then the follow-up. Change *$7,000* to *$8,000* in the last prompt and send it: the answer keeps $12,000 due, $2,400 pending, and $9,600 only if approved.
- **1:10.** Open **Why this answer?**: exact text, returned model, reads, cited facts.
- **1:30.** Review as AR: *Approve a $2,400.00 credit?* with $12,000.00 → $9,600.00 and two reasons. Approve. On the buyer invoice choose **Pay $9,600.00**, pay with 4242, and wait for **Paid** (verified webhook) on both the buyer and AR views. This is the shortest path; the rest is optional.
- **2:10.** Learning: case A needs Operations; confirm the finding; case B shows *Needs Operations* vs *Verified $2.00 charge*. Toggle the v2 upgrade and show the hold.
- **2:40.** Compare the first answer: both models replay it with the balance as it was then (*Credit pending*), not today's.

## Notes
- The assistant needs `OPENAI_API_KEY`; `OPENAI_MODEL` must support structured outputs (default `gpt-4.1-mini`). Without a key, replies are labelled *automated answer · template (AI unavailable)* and are built from the same verified facts.
- One customer message produces exactly one assistant turn: the composer sends a `client_msg_id`, and a repeat returns the existing turn. Follow-up questions never recompute the case, so a question alone can never create a credit.
- An earlier credit never authorizes another: approvals compare against the current Stripe credit notes and remaining amount, across every thread on the same invoice.
- Every write first re-verifies that the key prefix is `sk_test_` or `rk_test_`, and that the key's account matches `STRIPE_EXPECTED_ACCOUNT_ID`. Created objects are checked for `livemode=false`.
- The credit note uses the idempotency key `resolve-<case>-rev<revision>`. Before retrying, the app lists the invoice's credit notes to detect an earlier success, and it rejects stale Stripe state.
- Case status, credit-note status, payment status and *buyer saw bill* are tracked separately.
- To regenerate the product payloads from SQLite, run `npm run fixtures:export`. It needs Python 3 and no packages.
