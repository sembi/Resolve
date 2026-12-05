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
});
