import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { env } from "./env";

export const SESSION_COOKIE = "resolve_operator";
const TTL_SECONDS = 8 * 60 * 60;

function key() {
  const s = env.adminSecret();
  if (s.length < 12) throw new Error("DEMO_ADMIN_SECRET is missing or shorter than 12 characters");
  return createHmac("sha256", "stripe-resolve-session-v1").update(s).digest();
}
const sign = (payload: string) => createHmac("sha256", key()).update(payload).digest("base64url");

export function checkSecret(candidate: string): boolean {
  const s = env.adminSecret();
  if (s.length < 12) return false;
  const a = createHmac("sha256", "cmp").update(candidate).digest();
  const b = createHmac("sha256", "cmp").update(s).digest();
  return timingSafeEqual(a, b);
}

export function issueSession(): { value: string; maxAge: number } {
  const payload = Buffer.from(JSON.stringify({ r: "operator", exp: Math.floor(Date.now() / 1000) + TTL_SECONDS, n: randomBytes(8).toString("hex") })).toString("base64url");
  return { value: `${payload}.${sign(payload)}`, maxAge: TTL_SECONDS };
}

export function verifySession(value: string | undefined): { role: "operator"; exp: number } | null {
  if (!value) return null;
  const [payload, sig] = value.split(".");
  if (!payload || !sig) return null;
  try {
    const expected = Buffer.from(sign(payload));
    const got = Buffer.from(sig);
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
    const p = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (p.r !== "operator" || typeof p.exp !== "number" || p.exp < Date.now() / 1000) return null;
    return { role: "operator", exp: p.exp };
  } catch {
    return null;
  }
}

export async function currentOperator() {
  const c = await cookies();
  return verifySession(c.get(SESSION_COOKIE)?.value);
}

export class AuthError extends Error {}
export async function requireOperator() {
  const s = await currentOperator();
  if (!s) throw new AuthError("Operator session required");
  return s;
}
