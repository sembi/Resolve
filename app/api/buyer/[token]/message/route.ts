import { json } from "@/lib/http";
import { q } from "@/lib/db/pool";
import { caseByToken } from "@/lib/cases";
import { postBuyerMessage } from "@/lib/assistant/turn";
import { loadPlayable, PLAYABLE } from "@/lib/events";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * Public buyer endpoint: may only ask about its own bill. No financial actions.
 * The same client_msg_id always maps to the same single turn.
 */
export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const c = await caseByToken(token);
  if (!c) return json({ error: "Not found" }, 404);
  if (c.archived_at) return json({ error: "This conversation was closed when a newer invoice was issued." }, 409);
  const b = (await req.json().catch(() => ({}))) as { client_msg_id?: string; body?: string; useFixture?: boolean };
  if (c.workspace_id) {
    // Per-judge allowance on model-backed turns (operator-configurable). A replayed message id is not a new turn.
    const limit = Number(process.env.JUDGE_TURN_LIMIT || 60);
    const used = Number((await q<{ n: string }>("SELECT count(*) n FROM assistant_turns t JOIN cases k ON k.id=t.case_id JOIN workspaces w ON w.id=k.workspace_id WHERE w.judge_id=(SELECT judge_id FROM workspaces WHERE id=$1)", [c.workspace_id]))[0]?.n ?? 0);
    const replay = b.client_msg_id ? (await q("SELECT 1 FROM messages WHERE case_id=$1 AND client_msg_id=$2", [c.id, b.client_msg_id])).length > 0 : false;
    if (used >= limit && !replay) return json({ error: `This demo account has used its ${limit} assistant turns. Ask the organizer to raise JUDGE_TURN_LIMIT.` }, 429);
  }
  try {
    let body = b.body ?? "";
    let id = b.client_msg_id ?? "";
    if (b.useFixture) {
      const p = (PLAYABLE[c.invoice_ref] ?? [])[0];
      const ev = loadPlayable(p.file, p.step);
      body = String((ev.payload as { body?: string }).body ?? "");
      id = `fx-${ev.event_id}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
    }
    const r = await postBuyerMessage(c.id, id, body);
    return json({ ok: true, duplicate: r.duplicate, turn: { id: r.turn.id, status: r.turn.status, by: r.turn.by, reply:r.turn.reply } });
  } catch (e) {
    return json({ error: (e as Error).message.slice(0, 200) }, 400);
  }
}
