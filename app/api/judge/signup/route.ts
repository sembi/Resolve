import { createJudge, issueJudgeSession, JUDGE_COOKIE, SignupError } from "@/lib/judges";
import { json } from "@/lib/http";

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { email?: string; password?: string; code?: string };
  try {
    const j = await createJudge(String(b.email ?? ""), String(b.password ?? ""), b.code);
    const s = await issueJudgeSession(j.id);
    const res = json({ ok: true });
    res.cookies.set(JUDGE_COOKIE, s.value, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: s.maxAge });
    return res;
  } catch (e) {
    if (e instanceof SignupError) return json({ error: e.message }, 400);
    return json({ error: "Sign-up is unavailable. Ask the organizer to check the database setup." }, 503);
  }
}
