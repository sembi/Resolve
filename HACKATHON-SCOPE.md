# Stripe Resolve | December 5 solo hackathon
**Resolve more usage-billing disputes with the same AR team.**

When a buyer questions a bill, Resolve connects the charge to the right customer, the signed agreement and the work actually delivered. An AR analyst reviews one investigation, approves any correction and gives the buyer an explanation they can verify.

## Two invoices, two moments
A buyer can raise a question as soon as they see a bill. In the main demo they have received a finalized, unpaid Stripe invoice. In the second demo they see an upcoming bill in the app before finalization, matching page 4 of the event brief. Track whether the buyer has seen the bill separately from the Stripe state and the case state.

| Moment | What the analyst can approve | Evidence of completion |
|---|---|---|
| Upcoming bill or draft shown in the app | Explain or propose a correction. Apply an approved change to the actual draft when available. A preview alone cannot be edited or paid. | Fetch the adjusted draft, then finalize if ready. |
| Finalized and unpaid | Explain the charge or issue a credit note against the affected original invoice line. | Keep the original total and the credit visible. Re-fetch remaining payable amount. Claim collection only after a successful payment. |
| Already paid (future scope) | Route any credit or refund through the seller’s approval and payment policies. | Track the refund or balance transaction separately. |

## Showcase 1 · AI-agent usage
Relaydesk Inc. sells support-agent outcomes. Its customer pays $2 per distinct ticket resolved autonomously. There may be multiple agent runs on a single ticket. A diagnostic, a retry or a handoff by itself does not earn $2 under this agreement.

**Buyer question**: “I opened your November invoice. We pay for tickets your AI agent resolves. Why do I see tickets our employees closed?”

| Investigation | What Resolve can show an analyst |
|---|---|
| Read the charge | Issued, unpaid invoice INV-NQ-11 shows 6,000 outcomes at $2. Stripe’s debtor reference AR-1844 finds a posted $12,000 open item in ERP. Check current remaining balance and any prior credits before approval. |
| Identify the agreement | ERP identifies North Quay Retail Ltd. The CRM account is called Quayside Stores. Both reference executed order form OF-NQ. §3 defines eligibility. §5 and schedule SL-44 tie the agreement to entitlement ENT-914. |
| Identify the operational account | Provisioning record ACT-801 assigns ENT-914 to workspace quay-live / wk_7f31 for November. The similar workspace quay-live-ie belongs to a separately contracted Irish entity. Resolve can show why each candidate was included or excluded. |
| Inspect agent and human work | In product.sqlite trace agent run → ticket NQ-04801 → accepted handoff → employee close. The billing outbox issued two different emission IDs for this one ticket. Distinct-ticket counting prevents double deductions. |
| Inspect source code | The outbox records producer version outcomes-1.8.0; the deployment log points to commit demo-a17. Its synthetic read-only source snapshot emits a unit on ticket closure and gives a replay a fresh emission ID. The code explains a possible mechanism; lifecycle evidence and the signed unit establish which charges qualify. |
| Decide and verify | 6,000 emissions less 300 extra emissions give 5,700 distinct tickets. Exclude 900 employee-resolved tickets. 4,800 × $2 gives $9,600 due. Approve one $2,400 line-item credit note, keep the $12,000 invoice, show $9,600 remaining and let the buyer pay by test card. Reconcile the signed webhook to the same invoice and successful card payment. |

**Counterfactual the judge controls:** retract ACT-801. Two similarly named workspaces remain. Show “Confirm which workspace this agreement covers” and withhold the calculation and credit. Deliver the provisioning confirmation, re-run and show which link allowed the investigation to proceed. A second optional event corrects one ticket’s final actor, changing the proposed balance to $9,598 if delivered before credit approval.

## Showcase 2 · Metered physical service
Tideway Linen Services charges a hotel $25 per distinct clean-linen cart delivery supported by a signed receipt. Empty-cart collections are included. The hotel opens its $3,000 November bill in the buyer review view and questions charges for empty-cart pickups.

| Investigation | Available evidence and result |
|---|---|
| Identify the operator and property | The CRM account is Harborlight Hospitality; the payer in ERP is Pierfront Lodging LLC. Invoice LIN-884 identifies PO HL-802. The PO and Schedule 4 of agreement MSA-208 cover Grand Pier Hotel at site P-17. Dispatch calls it Pier Dock West, stop D-038. An adjacent hotel under the group uses a different PO, schedule and dock. |
| Inspect delivery evidence | For D-038, 120 scans correspond to 116 distinct movements. Four are rescans, eight are empty-cart pickups, and 108 distinct clean-cart deliveries have signed receipts. Four additional deliveries in the feed belong to the other site. |
| Decide and verify | 108 × $25 gives $2,700. Propose a $300 reduction to the draft. Show the buyer which movements were excluded and an example signed receipt. Show corrected-draft state; payment is a separate step. |
| What the product reuses | Same invoice question, identity check, agreement lookup, evidence review, approval and trace. The evidence is dispatch manifests and signed delivery receipts. No software repository or production application database is necessary. |

## What the context graph does
One customer's records can describe a brand, a legal debtor, a site, a tenant or an entitlement. Store them as distinct typed records. Normalize identifiers, dates, currency and display aliases by seller and source; retain each original value. Names, domains and fuzzy matches may suggest candidates. Use stable source records to verify the specific relationship, applicable seller, effective period and service scope. A shared inbox or parent company is insufficient.

Each relationship stores both local IDs, the relationship type, source record and version, applicable dates, verification status and any human confirmation. A link can be proposed, verified, retracted or superseded. Only verified paths authorize account-scoped operational queries. For the prototype, tables of nodes and links in SQL are sufficient. Build links from independent source records; do not feed a pre-joined identity map or QA keys into either showcase.

On the case screen, use **How we matched this customer**, **Why this usage counts** and **Action and result**. The internal decision trace is an audit record of inputs, rule, counts, human approval and Stripe IDs. Buyer-facing replies expose only the buyer's own relevant contract and usage evidence. Show sponsor value through analyst touches, handoffs and closed cases. Pricing and headcount estimates are deferred.

## Build boundary
- One shared buyer intake, AR queue and case screen. Use vendor-scoped, read-only source adapters and a fixture event player.
- Use OpenAI to interpret a buyer's question, extract candidate terms/IDs and draft the response. Use deterministic joins, source authority, integer arithmetic and an analyst approval for any money movement. If required evidence is missing, ask for it.
- Use the assigned Stripe sandbox for the Relaydesk meter, recurring price, monthly subscription, issued open invoice, credit note and payment. Use send-invoice collection so the original remains unpaid until the buyer pays. Poll until usage has aggregated before issuing the invoice. Check stale state before approval and use an idempotency key for the credit. Bind mock aliases to real sandbox IDs at runtime.
- Replay the Tideway example with source-backed inputs and a clearly labeled simulated draft. Preserve Harbour Cloud's contrasting handoff rule and Linden's missing amendment as optional cases from the first kit.
- Source directories contain synthetic exports. Live GitHub, NetSuite, CRM and dispatch authentication are outside the six-hour deliverable. The vendor's source code is a read-only fixture. No training on customer records is required.

## Six-hour order (10 AM–4 PM IST)
1. 10–11: get a real sandbox metered invoice into open state and prove a line credit and test payment on a disposable run.
2. 11–12: load both vendors' source records and evidence-scoped identity joins. Test the sister subsidiary and hotel.
3. 12–1: build the buyer question and AR case view; show source labels alongside stable IDs.
4. 1–2: add OpenAI interpretation and the two deterministic quantity checks; implement the missing-link hold.
5. 2–3: finish credit approval, payment verification and source-backed service replay.
6. 3–4: deploy to Vercel; rehearse identity-link retraction/restoration, failed payment and duplicate delivery. Prioritize the complete software-agent path and the physical-service evidence over extra connectors.

**Done** means a judge can follow the original charge to the correct legal entity and operational records; challenge a link; see a different decision when evidence changes; and verify one approved credit and card payment in Stripe. The service case must reach its own answer without software-related inputs.

References: [Stripe credit notes](https://docs.stripe.com/invoicing/dashboard/credit-notes), [invoice lifecycle](https://docs.stripe.com/invoicing/overview), [payment event handling](https://docs.stripe.com/invoicing/integration).
