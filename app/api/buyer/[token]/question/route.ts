import { randomBytes } from "node:crypto";
import { json } from "@/lib/http";
import { caseByToken, deliverEvent } from "@/lib/cases";
import { loadPlayable, PLAYABLE } from "@/lib/events";

export const maxDuration = 60;
/** Public buyer endpoint: may only add a question to its own bill. No financial actions. */
export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const c = await caseByToken(token);
  if (!c) return json({ error: "Not found" }, 404);
  const b = (await req.json().catch(() => ({}))) as { subject?: string; body?: string; useFixture?: boolean };
  try {
    let ev;
    if (b.useFixture) {
      const p = (PLAYABLE[c.invoice_ref] ?? [])[0];
      ev = loadPlayable(p.file, p.step);
    } else {
      if (!b.body?.trim()) return json({ error: "Question required" }, 400);
      ev = { event_id: `evt-buyer-${randomBytes(6).toString("hex")}`, at: new Date().toISOString(), source: "buyer_invoice_view", type: "customer_message",
        payload: { invoice_ref: c.invoice_ref, subject: (b.subject ?? "Question about my bill").slice(0, 200), body: b.body.slice(0, 4000), observed_invoice_state: c.buyer_seen_state ?? "unknown" } };
    }
    const r = await deliverEvent(c.id, ev, "buyer");
    return json({ ok: true, duplicate: r.duplicate });
  } catch (e) {
    return json({ error: (e as Error).message.slice(0, 200) }, 400);
  }
}
