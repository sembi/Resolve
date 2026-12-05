import { randomUUID } from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import { q } from "../lib/db/pool";
import { createJudge } from "../lib/judges";
import { ensureWorkspace } from "../lib/workspaces";
import { nativeCash, cashState } from "../lib/collections/cash";
const api = vi.hoisted(() => ({
  invoice: vi.fn(),
  fund: vi.fn(),
  payments: vi.fn(),
  transactions: vi.fn(),
}));
vi.mock("../lib/stripe/client", async (original) => ({
  ...(await original<typeof import("../lib/stripe/client")>()),
  requireVerifiedAccount: async () => "acct_test",
  stripe: () => ({
    invoices: { retrieve: api.invoice },
    customers: { listCashBalanceTransactions: api.transactions },
    testHelpers: { customers: { fundCashBalance: api.fund } },
    invoicePayments: { list: api.payments },
  }),
}));
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "native sandbox reconciliation readback",
  () => {
    it("closes only for a payment linked to the same customer's applied cash and never funds twice", async () => {
      process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
      vi.stubEnv("RESOLVE_US_BANK_TRANSFER_DEMO", "true");
      try {
        const user = await createJudge(
          randomUUID() + "@example.test",
          "test-pass-123",
        );
        const { ws } = await ensureWorkspace(user, "relaydesk"),
          customer = "cus_" + ws.id,
          invoice = "in_" + ws.id;
        await q(
          "INSERT INTO resolve_cash_demo(workspace_id,account_id,customer_id,invoice_id) VALUES($1,'acct_test',$2,$3)",
          [ws.id, customer, invoice],
        );
        const open = {
          id: invoice,
          customer,
          livemode: false,
          metadata: { resolve_workspace: ws.id, role: "bank_demo" },
          currency: "usd",
          total: 8500,
          status: "open",
          amount_remaining: 8500,
          number: "AT-01",
        };
        api.invoice.mockResolvedValue(open);
        api.fund.mockResolvedValue({
          id: "ccbt_test",
          livemode: false,
          customer,
          type: "funded",
          net_amount: 8500,
        });
        api.transactions.mockReturnValue([]);
        api.payments.mockReturnValue([]);
        await nativeCash(ws.id, "cash_fund");
        await nativeCash(ws.id, "cash_fund");
        expect(api.fund).toHaveBeenCalledTimes(1);
        api.invoice.mockResolvedValue({
          ...open,
          status: "paid",
          amount_remaining: 0,
        });
        api.payments.mockReturnValue([
          {
            id: "inpay_test",
            status: "paid",
            amount_paid: 8500,
            payment: { payment_intent: "pi_test" },
          },
        ]);
        await nativeCash(ws.id, "cash_read");
        expect((await cashState(ws.id)).evidence?.reconciled).toBe(false);
        api.transactions.mockReturnValue([
          {
            type: "applied_to_payment",
            currency: "usd",
            applied_to_payment: { payment_intent: "pi_test" },
          },
        ]);
        await nativeCash(ws.id, "cash_read");
        expect((await cashState(ws.id)).evidence).toMatchObject({
          applied: 8500,
          reconciled: true,
          allocations: ["inpay_test"],
        });
      } finally {
        vi.unstubAllEnvs();
      }
    });
  },
);
