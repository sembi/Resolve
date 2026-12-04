import { json } from "@/lib/http";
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
    return json({ ok: true, duplicate: r.duplicate, turn: { id: r.turn.id, status: r.turn.status, by: r.turn.by } });
  } catch (e) {
    return json({ error: (e as Error).message.slice(0, 200) }, 400);
  }
}
