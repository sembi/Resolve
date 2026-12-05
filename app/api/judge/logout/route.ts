import { cookies } from "next/headers";
import { endJudgeSession, JUDGE_COOKIE } from "@/lib/judges";
import { json } from "@/lib/http";

export async function POST() {
  const c = await cookies();
  await endJudgeSession(c.get(JUDGE_COOKIE)?.value).catch(() => null);
  const res = json({ ok: true });
  res.cookies.set(JUDGE_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}
