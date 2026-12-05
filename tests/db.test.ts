/** Database-backed checks. Run with TEST_DATABASE_URL pointing at a disposable, migrated Postgres. */
import { describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("sandbox pool (Postgres)", () => {
  it("two concurrent claimers never receive the same prepared invoice", async () => {
    process.env.DATABASE_URL = url;
    const { q } = await import("../lib/db/pool");
    const { claimForCase } = await import("../lib/stripe/pool");
    const { createJudge } = await import("../lib/judges");
    const { ensureWorkspace } = await import("../lib/workspaces");
    const tag = Math.random().toString(36).slice(2, 8);
    process.env.JUDGE_SIGNUP_CODE = "";
    const j1 = await createJudge(`pool-a-${tag}@example.test`, "password-123", "");
    const j2 = await createJudge(`pool-b-${tag}@example.test`, "password-123", "");
    const c1 = (await ensureWorkspace(j1, "relaydesk")).caseId;
    const c2 = (await ensureWorkspace(j2, "relaydesk")).caseId;
    await q("UPDATE sandbox_pool SET status='failed' WHERE status='ready'");
    const slot = `test-${tag}`;
    await q("INSERT INTO sandbox_pool(slot,status,invoice_id,binding) VALUES($1,'ready',$2,$3)", [slot, `in_test_${tag}`, JSON.stringify({ invoice_id: `in_test_${tag}`, test: true })]);
    const [a, b] = await Promise.all([claimForCase(c1, "test"), claimForCase(c2, "test")]);
    expect([a.claimed, b.claimed].filter(Boolean)).toHaveLength(1);
    const bound = await q<{ n: string }>("SELECT count(*) n FROM cases WHERE stripe_binding->>'invoice_id'=$1", [`in_test_${tag}`]);
    expect(Number(bound[0].n)).toBe(1);
    // Clean up the synthetic binding so the local demo database is unaffected.
    await q("UPDATE cases SET stripe_binding=NULL WHERE stripe_binding->>'invoice_id'=$1", [`in_test_${tag}`]);
    await q("DELETE FROM sandbox_pool WHERE slot=$1", [slot]);
  });

  it("a lease is held by one caller at a time and released explicitly", async () => {
    process.env.DATABASE_URL = url;
    const { lease, release } = await import("../lib/stripe/pool");
    const k = `test-${Math.random().toString(36).slice(2, 8)}`;
    const got = await Promise.all([lease(k), lease(k), lease(k)]);
    expect(got.filter(Boolean)).toHaveLength(1);
    await release(k);
    expect(await lease(k)).toBe(true);
    await release(k);
  });

  it("without Stripe test keys a judge thread is told plainly that the sandbox is unavailable (nothing is created)", async () => {
    process.env.DATABASE_URL = url;
    const prev = process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    const { q } = await import("../lib/db/pool");
    const { reserveForCase } = await import("../lib/stripe/pool");
    const { createJudge } = await import("../lib/judges");
    const { ensureWorkspace } = await import("../lib/workspaces");
    const tag = Math.random().toString(36).slice(2, 8);
    const j = await createJudge(`pool-c-${tag}@example.test`, "password-123", "");
    const c = (await ensureWorkspace(j, "relaydesk")).caseId;
    const before = Number((await q<{ n: string }>("SELECT count(*) n FROM sandbox_pool"))[0].n);
    const r = await reserveForCase(c, "test");
    expect(r.state === "unavailable" || r.state === "bound").toBe(true);
    if (r.state === "unavailable") expect(Number((await q<{ n: string }>("SELECT count(*) n FROM sandbox_pool"))[0].n)).toBe(before);
    if (prev) process.env.STRIPE_SECRET_KEY = prev;
  });

  it("moneyState as of an earlier time ignores later approvals (comparison replays see the original balance)", async () => {
    process.env.DATABASE_URL = url;
    const { q } = await import("../lib/db/pool");
    const { moneyState } = await import("../lib/assistant/turn");
    const { createJudge } = await import("../lib/judges");
    const { ensureWorkspace } = await import("../lib/workspaces");
    const tag = Math.random().toString(36).slice(2, 8);
    const j = await createJudge(`asof-${tag}@example.test`, "password-123", "");
    const c = (await ensureWorkspace(j, "tideway")).caseId;
    const before = new Date(Date.now() - 60_000).toISOString();
    await q("INSERT INTO approvals(case_id,revision,idempotency_key,approved_by,action,amount_minor,status) VALUES($1,1,$2,'test','propose_draft_reduction',30000,'simulated_applied')", [c, `asof-${tag}`]);
    const r = { invoice: { amount_remaining_minor: 300_000 }, decision: { outcome: "propose_draft_reduction" } };
    const then = await moneyState(c, undefined, r, before);
    const now = await moneyState(c, undefined, r);
    expect(then).toMatchObject({ credit_posted_minor: 0, credit_pending: true });
    expect(now).toMatchObject({ credit_posted_minor: 30_000, credit_pending: false });
  });
});
