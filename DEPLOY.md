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

## 4. The protected `/setup` page
Open `https://<stable-domain>/setup` and sign in with `DEMO_ADMIN_SECRET`. Work through the numbered steps. Each step is explicit and safe to re-run, and progress is stored in Postgres, so you can leave and come back.

1. **Configuration.** This is read-only. Every row should be green. `OPENAI_API_KEY` may show amber if you are skipping AI.
2. **Migrate database.** Expect *schema v1*.
3. **Load simulation data.** This imports about 82k source rows in resumable batches and then creates the two cases. The table should show:
   - `product.billing_outbox` 14,871
   - `product.lifecycle` 46,648
   - `dispatch.billing_scans` 124
   - …and *2 cases*.
4. **Verify Stripe account.** This is a read-only call. It must show **verified** and **matches STRIPE_EXPECTED_ACCOUNT_ID**. Writes stay disabled until it does. If a restricted key cannot read the account identity, the page says so and does not guess.
5. **Prepare demo invoice.** Keep **Test clock (default)** selected and choose **Prepare demo invoice**. The log shows each stage in turn:
   1. The app resolves the scoped tenant (`wk_7f31` via `activation:ACT-801`).
   2. It creates or reuses the sum meter and the metered $2 monthly price.
   3. It creates a customer on a test clock, plus a subscription with `send_invoice`.
   4. It reports 30 daily outbox batches (6,000 units).
   5. It waits until both the meter summary and the upcoming invoice show 6,000. This usually takes a few minutes; the page polls.
   6. It advances the clock past the period end.
   7. It finalizes the invoice. This step requires an **OPEN** invoice with 6,000 metered units, $12,000 total and $12,000 remaining.

   If a step fails, the run stops. Choose **Retry failed step**. If the clock path never produces usage on the period invoice, choose **Start a fresh run** with **Billing-cycle reset (fallback)**. No substitute line is ever created.
6. **Webhook.** Signed events appear here as they arrive.
7. **Roles.** Copy the buyer links.

## 5. Smoke test (sandbox payment)
1. **Buyer tab:** open the Relaydesk buyer link and confirm the bill shows $12,000 and status open. Under **Demo shortcut**, choose **Send this question**.
2. **Analyst tab:** open **Disputes → North Quay UK Billing**. Check:
   - The **How we matched this customer** tab shows the chain of records to `wk_7f31`. Under **Look-alikes we checked**, `quay-live-ie` is excluded.
   - The **Evidence** tab shows the cited clauses and the usage funnel 6,000 → 5,700 → 4,800.
   - The **Resolution** card at the top shows Billed $12,000, Supported $9,600, Credit −$2,400.
3. Choose **Approve credit note of $2,400.00**. The Resolution card should show **Credit note issued in Stripe** with a `cn_…` link. The bill should show $2,400 in credits and **$9,600 remaining**, with the $12,000 original still visible.
4. **Replay check:** choose **Approve** again for the same revision, or call the endpoint again. It reports *already approved — no new action*, and Stripe still has one credit note.
5. **Optional failed-payment check:** on the hosted invoice page, pay with card `4000 0000 0000 0341`. It attaches, then declines. The webhook records *failed*, and the invoice stays open with $9,600 remaining.
6. **Buyer tab:** choose **Pay invoice**. On Stripe's hosted page, pay with `4242 4242 4242 4242`, any future date and any CVC.
7. **Analyst tab:** within seconds, the signed webhook verifies the invoice and PaymentIntent. the progress bar reaches **Paid** and the Resolution card shows *Paid · verified with Stripe*. If the webhook was not configured, open **Invoice & payment** and choose **Re-check with Stripe**.
8. **In Stripe:** under **Invoices**, the invoice is Paid, with the $12,000 total, a $2,400 credit note and $9,600 paid. Under **Developers → Webhooks**, the deliveries returned 200.
9. **Tideway:** open the Tideway buyer link and under **Demo shortcut**, choose **Send this question**. In the analyst view, check D-038: 120 scans → 116 movements → 108 signed deliveries, a $2,700 total and a −$300 reduction. Approve it; the result is labeled *SIMULATED*. The buyer view then shows the $2,700 corrected draft.

## 6. Three-minute demo script
- **0:00. The problem.** Open the **Overview** page and then **Disputes**. Point out the sponsor-value counters: analyst touches, handoffs and closed cases.
- **0:20. The buyer.** In the buyer tab, show the open $12,000 invoice for 6,000 outcomes. Send the question *“Why do I see tickets our employees closed?”*
- **0:40. How we matched this customer.** Switch to the analyst tab and trace the path:
  - Stripe invoice → ERP AR-1844 (posted $12,000).
  - → executed OF-NQ, with CRM alias *Quayside Stores*.
  - → §5 ENT-914/SL-44, cited verbatim by OpenAI and verified by code.
  - → ACT-801 → `quay-live` / `wk_7f31`.

  `quay-live-ie` is excluded because it belongs to OF-IR-701, the separately contracted Irish entity.
- **1:10. Why this usage counts.** Show the §2 and §3 clauses and the funnel: 6,000 → 5,700 → 4,800. Open the NQ-04801 trail: agent run, then handoff, then employee close, then two emission IDs. Open the code snapshot (demo-a17 emits on closure and on replay) and say: *this explains a mechanism; the contract decides.*
- **1:40. Challenge a link.** Open the **What-if simulator** tab and choose **Start an isolated what-if run**. In the copy, choose **Deliver** next to the ACT-801 retraction. The case moves to *Confirm which workspace this agreement covers*: two similarly named workspaces, no usage read, no credit. Choose **Deliver** next to the ACT-801 confirmation. ACT-801 is now v3, verified by the Provisioning administrator, and the $9,600 result is back. Optionally deliver **Late actor**: the result becomes $9,598.
- **2:15. Action and result.** Back on the live case, approve the $2,400 credit note and show the `cn_…` ID: original $12,000, remaining $9,600. In the buyer tab, pay with 4242. The analyst tab shows payment verified via signed webhook, and the case is resolved.
- **2:45. Same product, physical service.** In Tideway, PO HL-802 leads to Schedule 4, site P-17 and dispatch D-038, while the Marina Annex site is excluded. 108 signed deliveries give $2,700 (−$300). It uses no code or product data; the trace's *Sources accessed* list proves it.

## Notes
- Every write first re-verifies that the key prefix is `sk_test_` or `rk_test_`, and that the key's account matches `STRIPE_EXPECTED_ACCOUNT_ID`. Created objects are checked for `livemode=false`.
- The credit note uses the idempotency key `resolve-<case>-rev<revision>`. Before retrying, the app lists the invoice's credit notes to detect an earlier success, and it rejects stale Stripe state.
- Case status, credit-note status, payment status and *buyer saw bill* are tracked separately.
- To regenerate the product payloads from SQLite, run `npm run fixtures:export`. It needs Python 3 and no packages.
