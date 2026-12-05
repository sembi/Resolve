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
import { scan } from "../lib/collections/demo";

const retrieve = vi.hoisted(() => vi.fn());
vi.mock("../lib/stripe/client", async (original) => ({
  ...(await original<typeof import("../lib/stripe/client")>()),
  requireVerifiedAccount: async () => "acct_test",
  stripe: () => ({ checkout: { sessions: { retrieve } } }),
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
      await scan(ws, "bank");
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
