import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { q, tx } from "../lib/db/pool";
import { createJudge } from "../lib/judges";
import { ensureWorkspace } from "../lib/workspaces";
import {
  recordInvestigation,
  fulfillPack,
  wallet,
} from "../lib/collections/billing";
import { reportUsage, readUsageProof, getPlan } from "../lib/collections/meter";
import { scan } from "../lib/collections/demo";

const { retrieve, event, summary, preview, sub } = vi.hoisted(() => ({
  retrieve: vi.fn(),
  event: vi.fn(),
  summary: vi.fn(),
  preview: vi.fn(),
  sub: vi.fn(),
}));
vi.mock("../lib/stripe/client", async (original) => ({
  ...(await original<typeof import("../lib/stripe/client")>()),
  requireVerifiedAccount: async () => "acct_test",
  stripe: () => ({
    checkout: { sessions: { retrieve } },
    billing: {
      meterEvents: { create: event },
      meters: { listEventSummaries: summary },
    },
    invoices: { createPreview: preview },
    subscriptions: { retrieve: sub },
  }),
}));

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "private collections workspace",
  () => {
    async function user() {
      process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
      const judge = await createJudge(
        randomUUID() + "@example.test",
        "demo-pass-123",
      );
      const { ws, caseId } = await ensureWorkspace(judge, "relaydesk");
      ws.connections = { stripe: "yes", erp: "yes", inbox: "yes" };
      return { ws, caseId };
    }
    it("fulfills one paid order once and records one investigation across concurrent repeats", async () => {
      const { ws, caseId } = await user();
      const other = await user();
      const order = ws.id + ":order";
      await q(
        "INSERT INTO resolve_pack_orders(id,workspace_id) VALUES($1,$2)",
        [order, ws.id],
      );
      const id = "cs_test_" + randomUUID().replaceAll("-", "");
      retrieve.mockResolvedValue({
        id,
        mode: "payment",
        livemode: false,
        payment_status: "paid",
        currency: "usd",
        amount_total: 500,
        metadata: { resolve_product: "investigations_v1", order },
        client_reference_id: ws.id,
      });
      await expect(fulfillPack(id, other.ws.id)).rejects.toThrow(
        "another workspace",
      );
      await Promise.all([fulfillPack(id, ws.id), fulfillPack(id)]);
      expect((await wallet(ws.id)).remaining).toBe(5);
      await Promise.all(
        [1, 2].map((rev) =>
          tx((cl) => recordInvestigation(cl, ws.id, caseId, rev)),
        ),
      );
      expect(await wallet(ws.id)).toMatchObject({
        remaining: 4,
        used: 1,
        demo: 0,
      });
      expect((await wallet(other.ws.id)).remaining).toBe(0);
    });
    it("reports one billable event and independently reads its scoped preview and sum meter", async () => {
      const { ws, caseId } = await user();
      await q(
        "INSERT INTO resolve_meter_plans(workspace_id,account_id,customer_id,subscription_id,price_id,meter_id) VALUES($1,'acct_test',$2,$3,'price_test','meter_test')",
        [ws.id, "cus_" + ws.id, "sub_" + ws.id],
      );
      await tx((cl) => recordInvestigation(cl, ws.id, caseId, 1));
      await tx((cl) => recordInvestigation(cl, ws.id, caseId, 2));
      event.mockImplementation(async (p) => ({
        livemode: false,
        identifier: p.identifier,
      }));
      sub.mockResolvedValue({
        livemode: false,
        customer: "cus_" + ws.id,
        id: "sub_" + ws.id,
        items: {
          data: [
            {
              id: "si",
              price: { id: "price_test" },
              current_period_start: 1000000000,
              current_period_end: 1000500000,
            },
          ],
        },
      });
      summary.mockReturnValue([{ aggregated_value: 1 }]);
      preview.mockResolvedValue({
        livemode: false,
        customer: "cus_" + ws.id,
        id: "upcoming_x",
        lines: {
          data: [
            {
              pricing: { price_details: { price: "price_test" } },
              parent: {
                subscription_item_details: { subscription_item: "si" },
              },
              quantity: 1,
              amount: 100,
            },
          ],
        },
      });
      await reportUsage(ws.id);
      await readUsageProof(ws.id);
      expect(event).toHaveBeenCalledTimes(1);
      expect(event.mock.calls[0][0].payload).toEqual({
        stripe_customer_id: "cus_" + ws.id,
        value: "1",
      });
      expect((await getPlan(ws.id)).evidence).toMatchObject({
        usage: 1,
        quantity: 1,
        amount: 100,
      });
    });
    it("keeps a reviewed resend preference scoped to this workspace and reuses it on a second invoice", async () => {
      const { ws } = await user(),
        other = (await user()).ws;
      ws.connections.portal = "connected";
      other.connections.portal = "connected";
      await scan(ws, "teach_wait", "AR-13");
      let state = await scan(ws, "next_bill");
      expect(state.lookupRows[1].title).toBe("Wait for the AP team");
      expect(state.events.some((e) => e.detail.includes("AR-13"))).toBe(true);
      expect((await scan(other, "next_bill")).lookupRows[1].title).toMatch(
        /Ask AR/,
      );
      state = await scan(ws, "forget");
      expect(state.lookupRows[1].title).toMatch(/Ask AR/);
    });
    it("replays scans, promise, receipt and allocation without sending or applying twice", async () => {
      const { ws } = await user();
      const other = await user();
      // This case uses the two imported Fern Coast ERP balances.
      for (const [ref, cents] of [
        ["INV-FC-11", 90000],
        ["INV-FC-11B", 60000],
      ] as const)
        await q(
          "INSERT INTO src_rows(source,row_key,data,record_version) VALUES('erp.invoices',$1,$2,'t') ON CONFLICT DO NOTHING",
          [
            ref,
            JSON.stringify({
              invoice_ref: ref,
              erp_account: "NS-FC",
              currency: "USD",
              posted_open_balance_minor: cents,
            }),
          ],
        );
      await Promise.all([scan(ws), scan(ws)]);
      const promised = await scan(ws, "promise");
      expect(promised.watches[0].decision.title).toBe("Honor the promise");
      expect(
        promised.events.filter((e) => e.key.startsWith("draft:")),
      ).toHaveLength(1);
      await expect(scan(ws, "apply")).rejects.toThrow("transfer");
      expect(
        (await scan(ws, "bank")).watches.filter(
          (w) => w.decision.action === "closed",
        ),
      ).toHaveLength(2);
      await Promise.all([scan(ws, "apply"), scan(ws, "apply")]);
      const finished = await scan(ws, "advance");
      expect(
        finished.watches.filter((w) => w.decision.action === "closed"),
      ).toHaveLength(2);
      expect(finished.events.filter((e) => e.key === "apply")).toHaveLength(1);
      expect((await scan(other.ws)).funded).toBe(false);
    });
  },
);
