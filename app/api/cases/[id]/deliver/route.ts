import { operator } from "@/lib/http";
import { deliverEvent, getCase } from "@/lib/cases";
import { loadPlayable, PLAYABLE } from "@/lib/events";
export const maxDuration = 60;
export const POST = operator(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const c = await getCase(id);
  if (!c) throw new Error("Unknown case");
  const { file } = (await req.json()) as { file: string };
  const p = (PLAYABLE[c.invoice_ref] ?? []).find((x) => x.file === file);
  if (!p) throw new Error("This event does not apply to this case");
  if (c.mode === "live" && !p.liveAllowed) throw new Error("Deliver this counterfactual in an isolated simulation run");
  const r = await deliverEvent(id, loadPlayable(p.file, p.step), "operator");
  return r.duplicate ? { duplicate: true, message: "Event already delivered — no further change" } : { duplicate: false, revision: r.revision, outcome: r.result.decision.outcome };
});
