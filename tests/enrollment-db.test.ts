import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { q } from "../lib/db/pool";
import { createJudge } from "../lib/judges";
import {
  startEnrollment,
  verifyEnrollment,
  claimEnrollment,
  enrollmentForToken,
} from "../lib/collections/enrollment";
import { wallet } from "../lib/collections/billing";
import { ensureWorkspace } from "../lib/workspaces";

const state = vi.hoisted(() => ({
  token: "",
  judge: null as {
    id: string;
    email: string;
    last_vendor: null | string;
  } | null,
  create: vi.fn(),
  retrieve: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: state.token }) }),
}));
vi.mock("../lib/judges", async (original) => ({
  ...(await original<typeof import("../lib/judges")>()),
  currentJudge: async () => state.judge,
}));
vi.mock("../lib/stripe/client", () => ({
  requireVerifiedAccount: async () => "acct_test",
  stripe: () => ({
    checkout: { sessions: { create: state.create, retrieve: state.retrieve } },
  }),
}));

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "purchase before team registration",
  () => {
    it("requires a paid matching order and the nominated login, and grants a pack exactly once", async () => {
      process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
      const email = randomUUID() + "@example.test";
      const session = "cs_test_" + randomUUID().replaceAll("-", "");
      state.create.mockResolvedValue({
        id: session,
        url: "https://example.test/test-checkout",
        livemode: false,
      });
      const started = await startEnrollment(
        "relaydesk",
        email,
        false,
        "https://example.test",
      );
      state.token = started.token;
      const order = (await enrollmentForToken(state.token))!;
      const metadata = {
        resolve_product: "resolve_enrollment_v1",
        order: order.id,
      };
      const event = {
        id: session,
        client_reference_id: order.id,
        metadata,
        mode: "payment",
        currency: "usd",
        amount_total: 500,
        livemode: false,
        payment_status: "unpaid",
      };
      state.retrieve.mockResolvedValue(event);
      await expect(verifyEnrollment(session)).rejects.toThrow(
        /not been verified/,
      );
      state.retrieve.mockResolvedValue({
        ...event,
        payment_status: "paid",
        amount_total: 499,
      });
      await expect(verifyEnrollment(session)).rejects.toThrow();
      state.retrieve.mockResolvedValue({
        ...event,
        payment_status: "paid",
        livemode: true,
      });
      await expect(verifyEnrollment(session)).rejects.toThrow();
      state.retrieve.mockResolvedValue({ ...event, payment_status: "paid" });
      await verifyEnrollment(session);
      await verifyEnrollment(session);
      state.judge = await createJudge(
        randomUUID() + "@example.test",
        "password-123",
      );
      await expect(claimEnrollment()).rejects.toThrow(/email/);
      const owner = await createJudge(email, "password-123");
      state.judge = owner;
      await claimEnrollment();
      await claimEnrollment();
      const { ws } = await ensureWorkspace(owner, "relaydesk");
      expect((await wallet(ws.id)).remaining).toBe(5);
      expect(
        await q("SELECT id FROM resolve_pack_orders WHERE workspace_id=$1", [
          ws.id,
        ]),
      ).toHaveLength(1);
    });
    it("a simulated enrollment opens its workspace without a paid pack or provider calls", async () => {
      process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
      const judge = await createJudge(
        randomUUID() + "@example.test",
        "password-123",
      );
      state.judge = judge;
      const before = state.create.mock.calls.length;
      const order = await startEnrollment(
        "tideway",
        judge.email,
        true,
        "http://localhost",
      );
      state.token = order.token;
      expect((await claimEnrollment()).vendor).toBe("tideway");
      const { ws } = await ensureWorkspace(judge, "tideway");
      expect((await wallet(ws.id)).remaining).toBe(0);
      expect(state.create.mock.calls).toHaveLength(before);
    });
  },
);
