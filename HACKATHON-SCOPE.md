# Resolve · collect more invoices with the same AR team

Resolve is standalone software for a lean accounts receivable team. The vendor authorizes its billing records, ERP debtor master, inbox, sales CRM, contracts and operating systems. The team sees which invoices need outreach, investigation or cash application. An analyst approves credits and allocation. The hackathon uses private judge workspaces, simulated outreach and source extracts, and one organizer-assigned Stripe sandbox. It does not provision external merchant accounts.

## Two financial relationships

Relaydesk buys five investigations from Resolve for an illustrative $5 in Stripe Checkout. The app verifies a paid Checkout Session and adds five credits to that workspace once. One successful investigation of a primary dispute consumes one credit; repeated questions, model comparisons, source checks and identity holds are free. When no credits are available, demo investigations are labelled as free samples. North Quay separately pays Relaydesk on its Hosted Invoice Page. A buyer invoice, payout or credit note never funds Resolve’s plan.

## What drives collection

| Source | Decision and demonstration |
| --- | --- |
| Invoice status, due date, collection method and sent/updated events | Monitor an issued open bill, draft a reminder when due, stop after settlement. A draft stays outside collection. |
| Payment failure and next retry | Wait when Stripe already has another attempt scheduled. Bay Audio illustrates this with sample records. |
| Customer metadata, ERP, CRM, agreement and provisioning | Link North Quay’s billing alias, legal debtor and sales account to the authorized UK workspace. Exclude the Irish sister workspace. |
| Subscription, price, invoice lines, meter summary | Compare recorded units and the billed price to the signed terms and original ticket audit. A metered closure alone cannot identify its final actor. |
| Credit notes | Distinguish the proposed correction from an issued credit. Refresh the open balance after posting. |
| Invoice Payments and customer cash balance | Check how much was allocated to this particular bill. An available cash balance calls for reconciliation. |
| Remittance advice, bank receipt and ERP open items | Fern Coast’s sample $1,500 transfer references two open invoices. Release the $900 and $600 allocations only after funds settle and the remittance matches. |
| Evidence from prior cases | Save an Operations-reviewed source relationship scoped to the vendor, account and connector version. Verify the next ticket from its own original record. |

## Three-minute judge route

1. Sign up, choose Relaydesk, and connect sample sources once. Inspect the clickable customer graph and open Collections. The initial scan prepares a reminder and holds an automatic retry. Receive a promise to pay and advance the sample clock to observe follow-up after the missed date.
2. Buy the $5 investigation pack in test Checkout before running the North Quay investigation. Return to the same workspace and verify the five prepaid credits.
3. Open North Quay’s invoice. Edit a suggested question or type a new one. Open the AR decision. Six thousand recorded events include 300 duplicates and 900 employee-closed tickets. The eligible total is 4,800 × $2. A verified investigation consumes one credit. Ask a follow-up and check that it still shows four. With a prepared sandbox invoice, approve the $2,400 credit, pay the $9,600 balance using the hosted test page and verify the payment. The simulated path is labelled when sandbox capacity is unavailable.
4. In Collections, inspect vendor Stripe evidence. The reader shows timestamps, source values, IDs and unavailable reads. Signed invoice and credit events refresh the case. A daily Vercel cron checks up to five bound open threads per invocation. Reminders are drafts; no customer email is sent. Receive the Fern Coast sample settlement and approve its allocation. Both invoice balances close together.
5. In Reviewed context, teach the authoritative closer source on case A. Run case B with the same model and records, with the reviewed finding off and on. Change its connector version to demonstrate revalidation. In Compare models, use the same turn and frozen evidence or inspect the earlier human-reviewed, single-repeat comparison. Report the result observed, including ties and model errors.
6. Switch to Tideway Linen to check signed service deliveries against its draft bill. This second workspace uses a simulation, with independent history and credits.

## Production boundaries

The demo does not send real outreach, post a cash application to a bank or ERP, or connect to live vendor systems. Direct Stripe reads and writes require the assigned test account. A production rollout would need merchant-authorized per-account connections, vendor collection policies and communication delivery tracking. Sample source records are preloaded once. Reconnecting or revisiting a case does not regenerate them.
