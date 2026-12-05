import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createJudge } from "../lib/judges";
import { connect, ensureWorkspace } from "../lib/workspaces";
import { postBuyerMessage } from "../lib/assistant/turn";
import { compareTurn } from "../lib/compare";
import { q } from "../lib/db/pool";

it.skipIf(!process.env.TEST_DATABASE_URL)(
  "adds evidence to a judge-selected ticket and replays its comparison without charging a second time",
  async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    vi.stubEnv("OPENAI_API_KEY", "");
    try {
      const judge = await createJudge(
        randomUUID() + "@example.test",
        "password-123",
      );
      const { ws, caseId } = await ensureWorkspace(judge, "relaydesk");
      await connect(ws, ["stripe"], "test member");
      const question =
        "We picked NQ-00037. Who closed it and which charge is supported?";
      const limited = await postBuyerMessage(caseId, "billing-only", question);
      expect(limited.turn.revision).toBeNull();
      expect(limited.turn.reply).toContain("supporting records");
      expect(
        await q("SELECT 1 FROM investigation_usage WHERE case_id=$1", [caseId]),
      ).toHaveLength(0);
      await connect(ws, ["erp", "product", "contract"], "test member");
      const full = await postBuyerMessage(caseId, "with-records", question);
      expect(full.turn.reply).toContain("NQ-00037");
      const args = {
        caseId,
        workspaceId: ws.id,
        judgeId: judge.id,
        turnId: Number(full.turn.id),
        kind: "context" as const,
        clientKey: "same-context-turn",
        actor: "test",
      };
      const result = await compareTurn(args);
      const [alone, linked] = result.arms!;
      expect(alone.model_requested).toBe(linked.model_requested);
      expect(alone.reply).not.toContain("NQ-00037");
      expect(linked.reply).toContain("NQ-00037");
      expect(linked.reply).toContain("proposed");
      expect(alone.facts.every((f) => f.source.startsWith("stripe."))).toBe(
        true,
      );
      expect(
        linked.facts.some((f) => f.source.includes("product.lifecycle")),
      ).toBe(true);
      expect((await compareTurn(args)).id).toBe(result.id);
      expect(
        await q("SELECT 1 FROM investigation_usage WHERE case_id=$1", [caseId]),
      ).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
