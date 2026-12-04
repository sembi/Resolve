import { operator } from "@/lib/http";
import { deliverEvent, getCase } from "@/lib/cases";
import { loadPlayable, PLAYABLE } from "@/lib/events";
import { answerPendingMessages } from "@/lib/assistant/turn";
export const maxDuration = 60;
export const POST = operator(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const c = await getCase(id);
  if (!c) throw new Error("Unknown case");
  const { file } = (await req.json()) as { file: string };
  const p = (PLAYABLE[c.invoice_ref] ?? []).find((x) => x.file === file);
  if (!p) throw new Error("This event does not apply to this case");
  if (c.mode === "live" && !p.liveAllowed) throw new Error("Deliver this counterfactual in an isolated simulation run");
  const ev = loadPlayable(p.file, p.step);
  const r = await deliverEvent(id, ev, "operator");
  if (r.duplicate) return { duplicate: true, message: "Event already delivered. Nothing changed." };
  if (ev.type === "customer_message") await answerPendingMessages(id);
  return "revision" in r ? { duplicate: false, revision: r.revision, outcome: r.result.decision.outcome } : { duplicate: false, follow_up: true };
});
