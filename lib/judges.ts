import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { q } from "./db/pool";
import { AuthError, currentOperator } from "./auth";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number }) => Promise<Buffer>;
export const JUDGE_COOKIE = "resolve_judge";
export const JUDGE_TTL_SECONDS = 12 * 60 * 60;
const SCRYPT = { N: 16384, r: 8, p: 1 };

export type Vendor = "relaydesk" | "tideway";
export const VENDORS: Record<Vendor, { seller: string; invoice_ref: string; title: string; blurb: string; buyer: string }> = {
  relaydesk: { seller: "Relaydesk", invoice_ref: "INV-NQ-11", title: "Relaydesk", blurb: "$2 per AI-resolved support ticket", buyer: "North Quay" },
  tideway: { seller: "Tideway Linen", invoice_ref: "LIN-884", title: "Tideway Linen", blurb: "$25 per signed clean delivery", buyer: "Harborlight" },
};
export const isVendor = (v: unknown): v is Vendor => v === "relaydesk" || v === "tideway";
export const vendorForSeller = (seller: string): Vendor | undefined => (Object.keys(VENDORS) as Vendor[]).find((v) => VENDORS[v].seller === seller);

export interface Judge { id: string; email: string; last_vendor: Vendor | null }

export function normalizeEmail(e: string) { return e.trim().toLowerCase(); }
export function validEmail(e: string) { return /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e); }

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(pw, salt, 32, SCRYPT);
  return `scrypt$${salt.toString("base64url")}$${h.toString("base64url")}`;
}
export async function checkPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, s, h] = stored.split("$");
  if (alg !== "scrypt" || !s || !h) return false;
  const want = Buffer.from(h, "base64url");
  const got = await scrypt(pw, Buffer.from(s, "base64url"), want.length, SCRYPT);
  return got.length === want.length && timingSafeEqual(got, want);
}

const tokenHash = (t: string) => createHash("sha256").update(t).digest("hex");

export class SignupError extends Error {}

export async function createJudge(email: string, password: string, code?: string): Promise<Judge> {
  const need = (process.env.JUDGE_SIGNUP_CODE ?? "").trim();
  if (need && (code ?? "").trim() !== need) throw new SignupError("This demo needs an access code from the organizer.");
  const e = normalizeEmail(email);
  if (!validEmail(e)) throw new SignupError("Enter a valid email address.");
  if (password.length < 8 || password.length > 200) throw new SignupError("Use a password of at least 8 characters.");
  const id = `j_${randomBytes(8).toString("hex")}`;
  const rows = await q<Judge>("INSERT INTO judges(id,email,pw_hash) VALUES($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING id,email,last_vendor", [id, e, await hashPassword(password)]);
  if (!rows[0]) throw new SignupError("An account with this email already exists. Sign in instead.");
  return rows[0];
}

export async function authenticate(email: string, password: string): Promise<Judge | null> {
  const r = (await q<Judge & { pw_hash: string }>("SELECT id,email,last_vendor,pw_hash FROM judges WHERE email=$1", [normalizeEmail(email)]))[0];
  // Hash even when the account is missing so timing does not reveal which emails exist.
  const ok = await checkPassword(password, r?.pw_hash ?? "scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  return r && ok ? { id: r.id, email: r.email, last_vendor: r.last_vendor } : null;
}

/** Server-side session: random token in an httpOnly cookie; only its hash is stored, with an expiry. */
export async function issueJudgeSession(judgeId: string) {
  const token = randomBytes(32).toString("base64url");
  await q("INSERT INTO judge_sessions(token_sha256,judge_id,expires_at) VALUES($1,$2,now() + make_interval(secs => $3))", [tokenHash(token), judgeId, JUDGE_TTL_SECONDS]);
  await q("DELETE FROM judge_sessions WHERE expires_at < now()");
  return { value: token, maxAge: JUDGE_TTL_SECONDS };
}
export async function endJudgeSession(token: string | undefined) {
  if (token) await q("DELETE FROM judge_sessions WHERE token_sha256=$1", [tokenHash(token)]);
}
export async function judgeFromToken(token: string | undefined): Promise<Judge | null> {
  if (!token || token.length > 100) return null;
  const r = await q<Judge>("SELECT j.id,j.email,j.last_vendor FROM judge_sessions s JOIN judges j ON j.id=s.judge_id WHERE s.token_sha256=$1 AND s.expires_at > now()", [tokenHash(token)]);
  return r[0] ?? null;
}
export async function currentJudge(): Promise<Judge | null> {
  const c = await cookies();
  return judgeFromToken(c.get(JUDGE_COOKIE)?.value);
}
export async function requireJudge(): Promise<Judge> {
  const j = await currentJudge();
  if (!j) throw new AuthError("Sign in required");
  return j;
}

/** Who may act on a case: the operator (any case) or the judge whose workspace owns it. Buyer links are checked separately by token. */
export async function requireCaseAccess(caseId: string): Promise<{ actor: string; judge: Judge | null; workspace_id: string | null }> {
  const owner = (await q<{ workspace_id: string | null; judge_id: string | null }>(
    "SELECT c.workspace_id, w.judge_id FROM cases c LEFT JOIN workspaces w ON w.id=c.workspace_id WHERE c.id=$1", [caseId]))[0];
  if (!owner) throw new AuthError("Unknown case");
  const j = await currentJudge();
  if (j && owner.judge_id === j.id) return { actor: `judge:${j.id}`, judge: j, workspace_id: owner.workspace_id };
  if (await currentOperator()) return { actor: "operator", judge: null, workspace_id: owner.workspace_id };
  throw new AuthError(j ? "This case belongs to another workspace" : "Sign in required");
}
