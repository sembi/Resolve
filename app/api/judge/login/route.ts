import { authenticate, issueJudgeSession, JUDGE_COOKIE } from "@/lib/judges";
import { json } from "@/lib/http";

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { email?: string; password?: string };
  try {
    const j = await authenticate(String(b.email ?? ""), String(b.password ?? ""));
    if (!j) {
      await new Promise((r) => setTimeout(r, 400));
      return json({ error: "Email or password is incorrect." }, 401);
    }
    const s = await issueJudgeSession(j.id);
    const res = json({ ok: true, last_vendor: j.last_vendor });
    res.cookies.set(JUDGE_COOKIE, s.value, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: s.maxAge });
    return res;
  } catch {
    return json({ error: "Sign-in is unavailable. Ask the organizer to check the database setup." }, 503);
  }
}
