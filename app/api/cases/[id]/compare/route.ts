import { caseRoute } from "@/lib/http";
import { compareTurn, listComparisons } from "@/lib/compare";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/** Stored comparisons only; reading never re-runs. */
export const GET = caseRoute(async (_req, a) => ({ comparisons: await listComparisons(a.id) }));

export const POST = caseRoute(async (req, a) => {
  if (!a.judge || !a.workspace_id) throw new Error("Comparisons run in a judge workspace");
  const b = (await req.json().catch(() => ({}))) as { turn_id?: number; kind?: string; client_key?: string; as_of?: string };
  if (b.kind !== "answer" && b.kind !== "agent" && b.kind !== "context") throw new Error("Unknown mode");
  return compareTurn({ caseId: a.id, workspaceId: a.workspace_id, judgeId: a.judge.id, turnId: Number(b.turn_id), kind: b.kind, clientKey: String(b.client_key ?? ""), actor: a.actor, asOf: b.as_of === "now" ? "now" : "turn" });
});
