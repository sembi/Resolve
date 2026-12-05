import { caseRoute } from "@/lib/http";
import { saveMatch } from "@/lib/memory";
export const POST = caseRoute(async (_req, a) => ({ fact: await saveMatch(a.id, a.judge ? a.judge.email : "operator") }));
