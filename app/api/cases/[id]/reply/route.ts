import { operator } from "@/lib/http";
import { getCase } from "@/lib/cases";
import { audit, q } from "@/lib/db/pool";
export const POST = operator(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  if (!(await getCase(id))) throw new Error("Unknown case");
  const { subject, body } = (await req.json()) as { subject?: string; body?: string };
  if (!body?.trim()) throw new Error("Reply body required");
  await q("INSERT INTO messages(case_id,role,subject,body) VALUES($1,'analyst',$2,$3)", [id, subject ?? null, body.slice(0, 8000)]);
  await audit(id, "operator", "send_reply", { subject });
  return { ok: true };
});
