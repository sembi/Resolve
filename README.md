# Stripe Resolve

**Resolve more usage-billing disputes with the same AR team.** When a buyer questions a bill, Resolve connects the charge to the right legal customer, the signed agreement and the work actually delivered. An AR analyst reviews one investigation, approves any correction and gives the buyer an explanation they can verify.

- **Showcase 1 — Relaydesk (live Stripe sandbox):** issued, unpaid metered invoice INV-NQ-11 for 6,000 outcomes × $2. Resolve traces Stripe → ERP AR-1844 → executed OF-NQ (§5 ENT-914/SL-44) → provisioning ACT-801 → workspace `wk_7f31`, excludes the Irish sister workspace, and counts 6,000 emissions → 5,700 distinct tickets → 4,800 autonomous resolutions. One approved $2,400 line-item credit note; buyer pays $9,600 by test card; signed webhook verifies payment.
- **Showcase 2 — Tideway Linen (simulated draft):** LIN-884 → PO HL-802 → MSA-208 Schedule 4 → site P-17 → dispatch D-038. 120 scans → 116 movements → 108 signed clean deliveries → $2,700 (−$300). No product or code adapters exist for this seller.

- **Self-guided judge demo:** each judge creates an account and gets a private workspace per vendor. The steps are: connect simulated sources; ask as the buyer; approve as AR against their own sandbox invoice (or a labelled simulated path); a learning experiment (case A → Operations finding → case B with reviewed context off vs on); and *Compare this answer* across two models, next to a human-labelled recorded evaluation.

See **[DEPLOY.md](DEPLOY.md)** for Vercel setup, the `/presenter` walkthrough, the smoke test and a three-minute demo script.

## Architecture
| Layer | Where |
|---|---|
| Raw source records (immutable) | `fixtures/` (starter kit, unchanged) and `data/import/product/*.jsonl` (exported from `product.sqlite` by `npm run fixtures:export`) |
| Vendor-scoped, read-only adapters | `lib/sources/` — `ScopedStore` only allows the seller's registered sources, and tenant/site tables only for a value granted by a verified identity link |
| Context graph (typed, versioned links) | `lib/engine/identity.ts` — proposed / verified / retracted / superseded, each with source record + hash, dates, confirmer |
| Deterministic rules (integer cents) | `lib/engine/relaydesk.ts`, `lib/engine/tideway.ts`, `lib/engine/run.ts` |
| OpenAI (structured output, validated) | `lib/ai.ts` — interprets the question, extracts IDs/terms with verbatim citations, drafts the buyer reply. Fallback is a deterministic citation scan. |
| Postgres persistence | `lib/db/` — source rows, cases, events, revisions, relationships, AI runs, approvals, Stripe ID map, meter reports, webhook dedupe, payments, audit |
| Stripe | `lib/stripe/` — account check, invoice preparation state machine, live invoice binding, payment verification; credit approval in `lib/cases.ts` |
| Webhook | `app/api/stripe/webhook` — raw bytes, signature, event dedupe, re-fetch from Stripe |
| Judge accounts and workspaces | `lib/judges.ts` (scrypt passwords, 12-hour server sessions), `lib/workspaces.ts` (per-judge, per-vendor workspaces, simulated connectors), `lib/http.ts` (`caseRoute`: operator or owning judge only) |
| Sandbox invoice pool | `lib/stripe/pool.ts` — operator-prepared invoices, claimed atomically (`FOR UPDATE SKIP LOCKED`), one per judge |
| Learning experiment | `fixtures/experiments/closure-sync/`, `lib/engine/closure.ts`, `lib/experiment.ts` |
| Model comparison | `lib/compare.ts`; recorded evaluation `evals/resolve/recorded/b2529aab.json` (display only) |

Reviewer answer keys (`fixtures/qa/`), the presenter inventory, legacy seed map and build brief are never read by app code or sent to the model (a test enforces this, and they are excluded from the deployed bundle).

## Local commands
```bash
npm ci
```
```bash
npm test
```
```bash
npm run build
```
Browser walkthrough of the judge flow against a running server (uses real OpenAI calls when the server has a key):
```bash
BASE=http://localhost:3100 node e2e/judge-flow.cjs
```
Database-backed tests (disposable, migrated Postgres):
```bash
TEST_DATABASE_URL=postgres://… npm test
```
