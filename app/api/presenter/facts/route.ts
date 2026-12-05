import { operator } from "@/lib/http";
import { q } from "@/lib/db/pool";
import { recompute } from "@/lib/cases";
import { listFacts, setFactStatus } from "@/lib/memory";
export const maxDuration = 60;
export const GET = operator(async () => ({ facts: await listFacts() }));
/** Revoke or restore a reviewed match, then recompute the open threads that could use it (memory is checked before usage). */
export const POST = operator(async (req: Request) => {
  const b = (await req.json()) as { id: number; status: "active" | "revoked"; reason?: string };
  if (b.status !== "active" && b.status !== "revoked") throw new Error("status must be active or revoked");
  const f = await setFactStatus(Number(b.id), b.status, "operator", b.reason?.slice(0, 200));
  const threads = await q<{ id: string }>("SELECT c.id FROM cases c WHERE c.kind='thread' AND c.archived_at IS NULL AND c.workspace_id IS NULL AND c.seller=$1 AND EXISTS (SELECT 1 FROM case_events e WHERE e.case_id=c.id AND e.type='customer_message')", [f.seller]);
  const out = [];
  for (const t of threads) { const r = await recompute(t.id, "operator"); out.push({ case: t.id, revision: r.revision, outcome: r.result.decision.outcome, memory: r.result.memory?.outcome }); }
  return { fact: f, recomputed: out };
});
