import { caseRoute } from "@/lib/http";
import { audit, q } from "@/lib/db/pool";
export const POST = caseRoute(async (req, a) => {
  const { subject, body } = (await req.json()) as { subject?: string; body?: string };
  if (!body?.trim()) throw new Error("Reply body required");
  await q("INSERT INTO messages(case_id,role,subject,body) VALUES($1,'analyst',$2,$3)", [a.id, subject ?? null, body.slice(0, 8000)]);
  await audit(a.id, a.actor, "send_reply", { subject });
  return { ok: true };
});
