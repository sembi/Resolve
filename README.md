# Resolve

Collect more invoices with the same AR team. Resolve is an independent collections agent. It watches invoices, honors buyer promises, investigates charges and follows cash until it is allocated.

Relaydesk can enable monthly Stripe billing at $1 per completed investigation or buy five prepaid investigations for $5 in test Checkout. The worklist includes buyer AP portal checks and cash matching. North Quay pays its separate invoice to Relaydesk. Judges can inspect the context graph, reuse an Operations-reviewed finding on a new case, and compare model replies against the same evidence.

New judges choose a vendor and purchase or simulate a starter pack before creating a login. Connect any relevant sample tools, then open Collections. From an invoice, type a buyer question or select a ticket drawn from its verified workspace. Compare invoice-only and linked answers, inspect the source graph, and reuse a reviewed finding on a new case.

See [Hackathon scope and judge route](HACKATHON-SCOPE.md) and [Deployment](DEPLOY.md).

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
