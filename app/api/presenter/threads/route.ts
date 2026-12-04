import { operator } from "@/lib/http";
import { q } from "@/lib/db/pool";
import { PLAYABLE } from "@/lib/events";
export const dynamic = "force-dynamic";
/** Every thread and what-if run, including archived ones, with the recorded events each can receive. */
export const GET = operator(async () => {
  const cases = await q<{ id: string; invoice_ref: string; seller: string; mode: string; kind: string; status: string; thread_role: string | null; archived_at: string | null; memory_mode: string | null; parent_case_id: string | null; created_at: string; token: string | null; outcome: string | null; memory: string | null; invoice_id: string | null }>(
    `SELECT c.id, c.invoice_ref, c.seller, c.mode, c.kind, c.status, c.thread_role, c.archived_at, c.memory_mode, c.parent_case_id, c.created_at,
       (SELECT token FROM buyer_links b WHERE b.case_id=c.id LIMIT 1) token,
       (SELECT result->'decision'->>'outcome' FROM case_results r WHERE r.case_id=c.id ORDER BY revision DESC LIMIT 1) outcome,
       (SELECT result->'memory'->>'outcome' FROM case_results r WHERE r.case_id=c.id ORDER BY revision DESC LIMIT 1) memory,
       c.stripe_binding->>'invoice_id' invoice_id
     FROM cases c ORDER BY c.kind, c.created_at DESC`);
  const playable = Object.fromEntries(Object.entries(PLAYABLE).map(([k, v]) => [k, v.map((p) => ({ file: p.file, label: p.label, description: p.description, liveAllowed: p.liveAllowed }))]));
  return { cases, playable };
});
