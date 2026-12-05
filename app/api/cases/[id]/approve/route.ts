import { caseRoute } from "@/lib/http";
import { approve } from "@/lib/cases";
export const maxDuration = 60;
export const POST = caseRoute(async (req, a) => {
  const { revision } = (await req.json()) as { revision: number };
  return approve(a.id, Number(revision), a.judge ? `AR analyst (${a.judge.email})` : "AR analyst (operator session)");
});
