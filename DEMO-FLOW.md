# Presenter flow (from a live judge walkthrough, Dec 5)

This flow comes from signing up as a new judge on the deployed app (`resolve-puce.vercel.app`) and walking the whole journey. All timings were measured on the deployed app.

| Step | Measured |
|---|---|
| Sign up (simulated purchase) | 5 s |
| Connect all 11 sources | 1 s |
| Private Stripe test invoice attached | about 3 min after signup |
| First buyer answer | 14 s |
| Follow-up answers | 3–5 s |
| Approve the credit (real Stripe credit note) | 2.4 s |
| Workspace pages load | under 2 s |

**Verified on the deployed app**
- Real metered invoice: 6,000 units × $2.00 = $12,000, test clock, `livemode=false`.
- Approving creates one real credit note, `…-CN-01`, for $2,400 on the metered line. Stripe then shows $9,600 remaining.
- A replayed approval returns the same credit note, and the Stripe activity card shows "Approval replayed 1×".

**Not verified from the cloud workspace:** paying $9,600 on Stripe's hosted page, and the webhook that follows. The workspace's network proxy blocks the browser's calls to Stripe. Rehearse this step yourself.

## Before you present (10–15 minutes ahead)
1. Open the app in a normal browser. Choose **Try a simulated purchase**, enter an email, then **Create my demo workspace**.
2. On Integrations, choose **Connect demo sources**.
3. Open **Disputes** and leave it open until the blue "Preparing your private Stripe test invoice" banner turns into the green **Stripe sandbox** banner, about 3 minutes. The Stripe activity card fills in with the meter, subscription, test clock and invoice IDs.
4. **Don't ask any buyer questions yet.** The first question starts the investigation and should happen on stage.
5. Open a second tab on **Customer portal → Open as North Quay**. That is the buyer view.
6. Prepare a **backup workspace** with a different email, taken through approval and payment, in case anything is slow live.
7. Optional: open the Stripe Dashboard (test mode), logged in to the assigned account, on the invoice. Its ID is shown on the Stripe activity card.

## On stage (about 4 minutes)

**1. The problem (Collections, 20 s)**
"Relaydesk bills North Quay $12,000 a month for AI-resolved support tickets. North Quay disputes it, so the invoice stalls." Point at the **Stripe test invoice · Ready** tile: "This is a real usage-billed invoice in Stripe's test mode."

**2. The buyer asks (buyer tab, 60 s)**
- Type: *Why did you charge us for tickets our staff closed?* It takes about 14 s; fill the pause by explaining that Resolve reads the contract, usage and help-desk records.
- Read out the funnel: 6,000 events, minus 300 duplicates (§2), minus 900 closed by North Quay's own staff (§3), leaves 4,800 billable. A $2,400 credit is proposed and waiting for approval; the bill is still $12,000 until then.
- Type: *Show me one of those tickets.* The answer names a real ticket and says its charge is included in the proposed credit.
- Click the suggested question, *If we ask about NQ-… again, do we get another credit for it?* The answer is no, it's already covered. Say: "It can't be talked into giving money away."

**3. AR reviews (Review as Relaydesk AR, 60 s)**
- Walk the trace: Buyer disputed → Matched quay-live (excluded quay-live-ie) → Checked OF-NQ and closing events → Proposed $2,400 → Waiting for AR approval.
- Optional, 15 s: open **See source records** to show the signed clause word for word and the Irish sister entity excluded. Or open **Customers** for the Stripe → ERP → CRM → agreement graph.
- Say: "AI reads and explains. Code computes the amount. A person approves."
- Click **Approve $2,400.00 credit** and confirm the browser dialog. It finishes in about 2 s and shows **Credit posted · CN-01**.

**4. Stripe proves it (Disputes → Stripe activity, 45 s)**
- Scroll to **Stripe activity**: Invoiced $12,000 − Credit note $2,400 − Paid $0 = **$9,600 remaining**.
- Point at the real objects: meter, test clock, invoice, metered line and credit note IDs, all `livemode=false`.
- Optional: click Approve again. Nothing new is created, and the card reads "Approval replayed 1× · same idempotency key, no second credit note".

**5. The buyer pays (buyer tab → Pay $9,600.00, 45 s)**
- The buyer page now shows **$9,600.00 due · Credit $2,400.00 applied**. Click **Pay $9,600.00** to open Stripe's hosted invoice.
- Pay with card `4242 4242 4242 4242`, any future expiry date, any CVC.
- Return to Disputes: Stripe activity shows **Payment succeeded**, **Webhook received · invoice.paid**, and **Remaining $0.00**.

**6. Close (Collections, 20 s)**
"One AR person cleared a disputed $12,000 invoice in minutes, with evidence the buyer accepted. Resolve charges Relaydesk per investigation through Stripe's usage meter, so Stripe sits on both sides of the business."

## Keep for questions
- **Model evaluation:** recorded scores, plus a live side-by-side run of the same question on two models.
- **Learned context:** closure-sync case A → case B, where a reviewed finding saves a call to Operations.
- **Tideway Linen:** a pre-issue check on a linen bill, 108 signed deliveries → $2,700, simulated.
- **Follow-ups table** on Collections: simulated reminders, retries and remittances.

## Avoid on stage
- The **Ask as North Quay** box on Collections. It duplicates the buyer portal; use the buyer tab.
- Asking questions before the show. The trace and conversation should build live.
- Free-form questions you haven't rehearsed.
