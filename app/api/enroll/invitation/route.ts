import {
  enrollmentCookie,
  enrollmentForToken,
} from "@/lib/collections/enrollment";
import { json } from "@/lib/http";
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const token = body?.token;
  if (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token))
    return json({ error: "Invalid invitation." }, 400);
  const order = await enrollmentForToken(token);
  if (!order || order.claimed_by || (!order.simulated && !order.paid))
    return json({ error: "Invitation unavailable." }, 404);
  const res = json({ ok: true });
  res.cookies.set(enrollmentCookie, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: new URL(req.url).protocol === "https:",
    maxAge: 7 * 86400,
    path: "/",
  });
  return res;
}
