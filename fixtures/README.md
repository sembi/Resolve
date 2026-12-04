# Stripe Resolve simulation kit
Start with HACKATHON-SCOPE.md. The fixtures include a US AI-agent vendor, a US linen-service vendor and a shared AR investigation workflow. Financial amounts with a _minor suffix are in cents. Periods use UTC. Dates, records, names, source code and invoices here are synthetic. The kit makes no network calls.

## Run a demo input
Use Python 3 with no external packages. Extract the ZIP first. Run each from its root:
- `python3 replay.py NQ` delivers the AI buyer's question after it opens issued invoice INV-NQ-11.
- `python3 replay.py NQ --variant NQ-identity-gap` retracts a November provisioning relationship. Re-run from an isolated pre-approval case and show the identity hold.
- `python3 replay.py NQ --variant NQ-identity-restored` confirms the scoped relationship again. Recompute before approving.
- `python3 replay.py NQ --variant NQ-late-actor` delivers a different counterfactual: the final actor on one previously eligible ticket was an employee. Use a fresh run.
- `python3 replay.py GP` delivers the linen buyer's objection after reviewing the upcoming bill in the app.
- `python3 replay.py LM 1` and `python3 replay.py LM 2` demonstrate an objection followed by the missing signed schedule.

The player prints one incoming envelope. The application consumes it, revises state and computes the decision. Replaying prints the same event ID. Keep run state separate from the immutable baseline. Before any financial action, bind the invoice reference to the correct seller's Stripe test object, check status and available credit, then use an idempotency key. Only the flagship flow targets a live Stripe sandbox during the build.

## Source directory
| Files | What to use them for |
|---|---|
| stripe/baseline.jsonl | Logical fixture bills, collection state and meter/price. Runtime IDs must come from Stripe. |
| erp/customer_master.csv, erp/invoices.csv | Posted balance, bill-to debtor and agreement. A draft service workpaper is identified explicitly. |
| crm/opportunities.csv, contracts/ | Commercial alias, executed agreement, schedules, entitlement and site. |
| provisioning/activations.csv | Dated assignments of entitlements and schedules to production workspaces. |
| product/product.sqlite | Separate tables for agent_runs, tickets, lifecycle and billing_outbox. Bind a verified tenant before retrieving rows. |
| engineering/deployments.jsonl, engineering/repo/ | Producer version → deployed commit → read-only source snapshot explaining closure and replay behavior. |
| procurement/service_orders.csv, dispatch/ | PO, customer site designation, dispatch site, movements, billing scans and signed receipts. |
| inputs/, variants/ | Incoming questions and optionally delivered evidence. Expose only delivered events. |
| qa/ | Expected outcomes for reviewers. Keep these, the scope, and this guide out of the model's context. |
| scenarios.json, accounts.csv | Presenter inventory and legacy seed mappings for secondary scenarios. The two showcase buyers have no master identity map. |

## Inspect a case
After resolving the UK workspace from the executed agreement and provisioning record, a developer can inspect the evidence with SQLite:
```sql
SELECT run_id, outcome FROM agent_runs WHERE tenant_id='wk_7f31' AND ticket_id='NQ-04801';
SELECT occurred_at, action, actor_kind FROM lifecycle WHERE tenant_id='wk_7f31' AND ticket_id='NQ-04801' ORDER BY occurred_at;
SELECT emission_id, producer_version FROM billing_outbox WHERE tenant_id='wk_7f31' AND ticket_id='NQ-04801';
```
For the linen example, follow PO HL-802 into the service agreement, look up its token in the dispatch directory and filter manifests to that site. BOL-7001 has a signed clean delivery and two scans. BOL-7109 is an empty pickup. BOL-7117 belongs to the neighboring property. The hotel receives only its own rows in a buyer-facing response.

The remaining cases cover two contracts treating assisted outcomes differently, reopened tickets correctly billed once, a new signed rate effective midmonth, a missing schedule, an invalid PO, and a remittance requiring settlement evidence. Payment confirmation, ERP posting and case resolution are distinct states.
