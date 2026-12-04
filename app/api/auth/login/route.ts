import { checkSecret, issueSession, SESSION_COOKIE } from "@/lib/auth";
import { env } from "@/lib/env";
import { json } from "@/lib/http";

export async function POST(req: Request) {
  if (env.adminSecret().length < 12) return json({ error: "DEMO_ADMIN_SECRET is not configured (min 12 characters) in Vercel." }, 503);
  const { secret } = (await req.json().catch(() => ({}))) as { secret?: string };
  if (!secret || !checkSecret(secret)) {
    await new Promise((r) => setTimeout(r, 600));
    return json({ error: "Invalid operator secret" }, 401);
  }
  const s = issueSession();
  const res = json({ ok: true, expires_in: s.maxAge });
  res.cookies.set(SESSION_COOKIE, s.value, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: s.maxAge });
  return res;
}
