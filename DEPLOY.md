# Deploy and verify Stripe Resolve

Everything happens in the browser. Secrets go only into Vercel and Stripe settings, never into git or chat.

## 1. Merge and import into Vercel
1. On GitHub, open the pull request from `claude/dazzling-hopper-h3yqnv` and choose **Merge**.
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
1. Copy the stable Production URL from the Vercel project page, for example `https://stripe-resolve.vercel.app`.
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
2. **Migrate database.** Expect **schema v2**. An existing v1 database shows *schema v1, this build needs v2*. Choose **Re-run migration**. It keeps all data and binds your existing sandbox invoice to the North Quay thread.
3. **Load simulation data.** The import runs once per dataset version; loading again reports the version and skips it. Expect `product.billing_outbox` 14,871 and `dispatch.billing_scans` 124.
4. **Verify Stripe account.** This is read-only. It must show **verified** and **matches STRIPE_EXPECTED_ACCOUNT_ID** before any write is enabled.
5. **Prepare demo invoice.** This step is unchanged from v1: the test clock, 6,000 metered units, and an OPEN $12,000 invoice. When it finishes, the invoice is bound to the North Quay thread. **Start a fresh run** later archives the old thread (its history, credit and payment are kept) and opens a new thread with a new customer link. The `/` page always opens the newest one.
6. **Webhook.** Signed events appear here as they arrive.

## 5. Smoke test
1. **Customer.** Open `https://<stable-domain>/` (it redirects to the North Quay invoice). Above the fold: Relaydesk, *billed to North Quay UK Billing*, **$12,000.00 due**, `6,000 resolved tickets × $2.00`, and **Ask about this bill**.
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

## Notes
- The assistant needs `OPENAI_API_KEY`; `OPENAI_MODEL` must support structured outputs (default `gpt-4.1-mini`). Without a key, replies are labelled *automated answer · template (AI unavailable)* and are built from the same verified facts.
- One customer message produces exactly one assistant turn: the composer sends a `client_msg_id`, and a repeat returns the existing turn. Follow-up questions never recompute the case, so a question alone can never create a credit.
- An earlier credit never authorizes another: approvals compare against the current Stripe credit notes and remaining amount, across every thread on the same invoice.
- Every write first re-verifies that the key prefix is `sk_test_` or `rk_test_`, and that the key's account matches `STRIPE_EXPECTED_ACCOUNT_ID`. Created objects are checked for `livemode=false`.
- The credit note uses the idempotency key `resolve-<case>-rev<revision>`. Before retrying, the app lists the invoice's credit notes to detect an earlier success, and it rejects stale Stripe state.
- Case status, credit-note status, payment status and *buyer saw bill* are tracked separately.
- To regenerate the product payloads from SQLite, run `npm run fixtures:export`. It needs Python 3 and no packages.
