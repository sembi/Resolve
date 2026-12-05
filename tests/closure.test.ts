import { describe, expect, it } from "vitest";
import { FileStore, ScopedStore, recordVersion } from "../lib/sources/store";
import { decideClosure, type ClosureFinding } from "../lib/engine/closure";

const raw = new FileStore();
const store = () => { const s = new ScopedStore(raw, "Relaydesk"); s.grant("wk_7f31", "activation:ACT-801"); return s; };
async function finding(over: Partial<ClosureFinding> = {}): Promise<ClosureFinding> {
  const row = (await raw.rows("closure.connectors")).find((r) => r.connector === "closure-sync" && r.version === "v1")!;
  return { id: 1, status: "active", connector: "closure-sync", version: "v1", source_version: recordVersion(row), rule: "final_closer_from_original_helpdesk_audit", effective_from: "2026-12-01", effective_through: null, reviewer: "ops", origin: "case A", ...over };
}

describe("closure-sync authority", () => {
  it("case A without a finding needs Operations and computes no amount", async () => {
    const d = await decideClosure(store(), "wk_7f31", "NQ-09101", undefined);
    expect(d.outcome.kind).toBe("needs_operations");
    expect(d.reads.some((r) => r.source === "closure.helpdesk_audit")).toBe(false);
  });
  it("case A with the reviewed finding reads the audit: employee closed → $0", async () => {
    const d = await decideClosure(store(), "wk_7f31", "NQ-09101", await finding());
    expect(d.outcome).toMatchObject({ kind: "decided", allowed_minor: 0, billed_minor: 200, final_closer: "customer_staff", via: "reviewed_finding" });
  });
  it("case B: off arm needs Operations; on arm → agent closed → $2", async () => {
    expect((await decideClosure(store(), "wk_7f31", "NQ-09102", undefined)).outcome.kind).toBe("needs_operations");
    expect((await decideClosure(store(), "wk_7f31", "NQ-09102", await finding())).outcome).toMatchObject({ kind: "decided", allowed_minor: 200, final_closer: "support_ai" });
  });
  it("a connector upgrade or a revoke makes the finding stale and holds", async () => {
    const up = await decideClosure(store(), "wk_7f31", "NQ-09102", await finding(), "v2");
    expect(up.outcome.kind).toBe("needs_operations");
    expect(up.checks.find((c) => !c.ok)?.label).toMatch(/still on v1/);
    expect((await decideClosure(store(), "wk_7f31", "NQ-09102", await finding({ status: "revoked" }))).outcome.kind).toBe("needs_operations");
    expect((await decideClosure(store(), "wk_7f31", "NQ-09102", await finding({ source_version: "sha256:changed" }))).outcome.kind).toBe("needs_operations");
  });
  it("closure records cannot be read without a verified workspace", async () => {
    await expect(decideClosure(new ScopedStore(raw, "Relaydesk"), "wk_7f31", "NQ-09102", await finding())).rejects.toThrow(/requires a verified/);
  });
  it("the linen seller has no closure adapter", async () => {
    await expect(new ScopedStore(raw, "Tideway Linen").rows("closure.connectors")).rejects.toThrow(/not registered/);
  });
});
