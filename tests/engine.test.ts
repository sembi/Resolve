import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FileStore, type RawStore } from "../lib/sources/store";
import { fixtureInvoice, runCase } from "../lib/engine/run";
import { loadPlayable } from "../lib/events";
import type { CaseEvent } from "../lib/engine/types";
import { current } from "../lib/engine/types";

// QA answers are read ONLY by tests (reviewer expectations), never by the app or the model.
const qa = JSON.parse(readFileSync("fixtures/qa/expected.json", "utf8"));
const variants = JSON.parse(readFileSync("fixtures/qa/variant-checks.json", "utf8"));
const raw = new FileStore();
const ev = (file: string): CaseEvent => loadPlayable(file, 1);
const NQ_Q = ev("fixtures/inputs/NQ.jsonl");
const GAP = ev("fixtures/variants/NQ-identity-gap.jsonl");
const RESTORE = ev("fixtures/variants/NQ-identity-restored.jsonl");
const LATE = ev("fixtures/variants/NQ-late-actor.jsonl");
const GP_Q = ev("fixtures/inputs/GP.jsonl");

function spy(r: RawStore) {
  const reads: string[] = [];
  const s: RawStore = { kind: r.kind, rows: (src, w) => { reads.push(`${src} ${JSON.stringify(w ?? {})}`); return r.rows(src, w); }, countByScope: (src) => { reads.push(`${src} count`); return r.countByScope(src); } };
  return { s, reads };
}

describe("Relaydesk INV-NQ-11", () => {
  it("matches the customer through independent records and reaches the expected numbers", async () => {
    const r = await runCase({ raw, invoice: await fixtureInvoice(raw, "INV-NQ-11"), events: [NQ_Q] });
    const e = qa.NQ;
    expect(r.identity.status).toBe("verified");
    expect(r.identity.scope?.value).toBe("wk_7f31");
    expect(r.identity.path).toContain("activation:ACT-801");
    const f = Object.fromEntries(r.usage!.funnel.map((x) => [x.label, x.value]));
    expect(f["Outbox emissions in period"]).toBe(e.emissions);
    expect(f["Distinct tickets"]).toBe(e.unique_tickets);
    expect(-f["Extra emissions for the same ticket"]).toBe(e.duplicate_emissions);
    expect(-f["Final resolution by customer employee (handoff)"]).toBe(e.excluded_unique_handoffs);
    expect(r.usage!.billable_units).toBe(e.eligible);
    expect(r.decision.outcome).toBe("propose_credit_note");
    expect(r.decision.original_minor).toBe(e.original_invoice_minor);
    expect(r.decision.corrected_minor).toBe(e.corrected_minor);
    expect(r.decision.adjustment_minor).toBe(e.adjustment_minor);
    expect(r.decision.remaining_after_minor).toBe(e.remaining_minor);
    expect(r.decision.simulated).toBe(true);
  });

  it("excludes the sister entity's workspace and never reads its data", async () => {
    const { s, reads } = spy(raw);
    const r = await runCase({ raw: s, invoice: await fixtureInvoice(raw, "INV-NQ-11"), events: [NQ_Q] });
    const ie = r.identity.candidates.find((c) => c.id === "wk_7f32")!;
    expect(ie.verdict).toBe("excluded");
    expect(ie.reasons.join(" ")).toMatch(/OF-IR-701/);
    expect(reads.filter((x) => x.startsWith("product.")).every((x) => x.includes('"wk_7f31"'))).toBe(true);
  });

  it("shows the NQ-04801 trace and the code mechanism", async () => {
    const r = await runCase({ raw, invoice: await fixtureInvoice(raw, "INV-NQ-11"), events: [NQ_Q] });
    const titles = r.usage!.examples.map((x) => x.title).join("|");
    expect(titles).toMatch(/NQ-04801/);
    expect(r.usage!.mechanism?.deployment.commit).toBe("demo-a17");
    expect(r.usage!.mechanism?.snapshot).toMatch(/def on_ticket_closed/);
  });

  it("identity gap: retracting ACT-801 holds identity, blocks tenant reads and proposes no money", async () => {
    const { s, reads } = spy(raw);
    const r = await runCase({ raw: s, invoice: await fixtureInvoice(raw, "INV-NQ-11"), events: [NQ_Q, GAP] });
    expect(r.identity.status).toBe("hold");
    expect(r.identity.required_action).toBe("Confirm which workspace this agreement covers");
    expect(r.identity.candidates.map((c) => c.label).sort()).toEqual(["quay-live", "quay-live-ie"]);
    expect(r.decision.outcome).toBe("identity_hold");
    expect(r.decision.adjustment_minor).toBeNull();
    expect(r.usage).toBeUndefined();
    expect(reads.some((x) => x.startsWith("product."))).toBe(false);
    expect(variants["NQ-identity-gap"].next).toMatch(/do not read tenant usage/);
  });

  it("identity restored: a confirmed link version restores the defensible result and names the link", async () => {
    const r = await runCase({ raw, invoice: await fixtureInvoice(raw, "INV-NQ-11"), events: [NQ_Q, GAP, RESTORE] });
    expect(r.identity.status).toBe("verified");
    const link = r.identity.links.find((l) => l.key === "activation:ACT-801")!;
    expect(link.versions.map((v) => v.status).slice(-2)).toEqual(["retracted", "verified"]);
    expect(current(link).confirmedBy).toBe("Provisioning administrator");
    expect(r.decision.corrected_minor).toBe(qa.NQ.corrected_minor);
  });

  it("late actor correction before approval changes the balance to $9,598; replay causes no further change", async () => {
    const v = variants["NQ-late-actor"];
    const r = await runCase({ raw, invoice: await fixtureInvoice(raw, "INV-NQ-11"), events: [NQ_Q, LATE] });
    expect(r.usage!.billable_units).toBe(v.eligible);
    expect(r.decision.corrected_minor).toBe(v.corrected_minor);
    expect(r.decision.adjustment_minor).toBe(v.adjustment_minor);
    const again = await runCase({ raw, invoice: await fixtureInvoice(raw, "INV-NQ-11"), events: [NQ_Q, LATE, LATE] });
    expect(again.decision.corrected_minor).toBe(v.corrected_minor);
  });

  it("recomputes from a live invoice with a prior credit without double-crediting", async () => {
    const inv = { ...(await fixtureInvoice(raw, "INV-NQ-11")), origin: "stripe_live" as const, prior_credit_minor: 240000, amount_remaining_minor: 960000 };
    const r = await runCase({ raw, invoice: inv, events: [NQ_Q] });
    expect(r.decision.outcome).toBe("explain_no_change");
    expect(r.decision.simulated).toBe(false);
  });
});

describe("Tideway Linen LIN-884", () => {
  it("reaches $2,700 via the correct hotel's signed receipts", async () => {
    const r = await runCase({ raw, invoice: await fixtureInvoice(raw, "LIN-884"), events: [GP_Q] });
    const e = qa.GP;
    expect(r.identity.status).toBe("verified");
    expect(r.identity.scope?.value).toBe("D-038");
    const f = Object.fromEntries(r.usage!.funnel.map((x) => [x.label, x.value]));
    expect(f["Billing scans at D-038"]).toBe(e.scans_in_scope);
    expect(-f["Rescans of the same delivery"]).toBe(e.duplicate_scans);
    expect(-f["Empty-cart pickups (included, no charge)"]).toBe(e.pickups);
    expect(r.usage!.billable_units).toBe(e.signed_distinct_clean_deliveries);
    expect(r.usage!.outside_scope).toEqual({ "D-039": e.other_site_distinct_deliveries });
    expect(r.decision.outcome).toBe("propose_draft_reduction");
    expect(r.decision.original_minor).toBe(e.original_minor);
    expect(r.decision.adjustment_minor).toBe(e.adjustment_minor);
    expect(r.decision.corrected_minor).toBe(e.corrected_minor);
    expect(r.decision.simulated).toBe(true);
    expect(r.identity.candidates.find((c) => c.id === "D-039")?.verdict).toBe("excluded");
  });

  it("never touches code or software-tenant data", async () => {
    const { s, reads } = spy(raw);
    await runCase({ raw: s, invoice: await fixtureInvoice(raw, "LIN-884"), events: [GP_Q] });
    expect(reads.some((x) => /^(product|engineering|provisioning)\./.test(x))).toBe(false);
    expect(reads.filter((x) => x.startsWith("dispatch.") && !x.includes("count") && !x.startsWith("dispatch.site_directory")).every((x) => x.includes('"D-038"'))).toBe(true);
  });
});

describe("source scoping", () => {
  it("rejects unregistered sources and ungranted tenants", async () => {
    const { ScopedStore } = await import("../lib/sources/store");
    const st = new ScopedStore(raw, "Tideway Linen");
    await expect(st.rows("product.billing_outbox", { tenant_id: "wk_7f31" })).rejects.toThrow(/not registered/);
    const st2 = new ScopedStore(raw, "Relaydesk");
    await expect(st2.rows("product.billing_outbox", { tenant_id: "wk_7f31" })).rejects.toThrow(/requires a verified/);
  });
  it("exported product payload matches the SQLite manifest", () => {
    const m = JSON.parse(readFileSync("data/import/product/manifest.json", "utf8"));
    for (const [t, n] of Object.entries(m.tables)) {
      const lines = readFileSync(`data/import/product/${t}.jsonl`, "utf8").trim().split("\n").length;
      expect(lines).toBe(n);
    }
  });
});

describe("runtime isolation", () => {
  it("app code never reads QA answers, scenario inventory, legacy seed map or the build brief", async () => {
    const { execSync } = await import("node:child_process");
    const hits = execSync("grep -rlE \"qa/|expected\\.json|variant-checks|scenarios\\.json|accounts\\.csv|HACKATHON-SCOPE|CLAUDE\\.md\" lib app 2>/dev/null || true").toString().trim();
    expect(hits).toBe("");
  });
});
