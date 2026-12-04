import Stripe from "stripe";
import { env, stripeKeyKind } from "../env";
import { q, setState } from "../db/pool";

let client: Stripe | undefined;
export function stripe(): Stripe {
  const kind = stripeKeyKind();
  if (kind !== "secret_test" && kind !== "restricted_test") throw new Error(`Stripe key rejected: ${kind}. Only sk_test_ / rk_test_ keys are permitted.`);
  if (!client) client = new Stripe(env.stripeKey(), { maxNetworkRetries: 1, timeout: 25_000, appInfo: { name: "stripe-resolve" } });
  return client;
}

export interface AccountCheck {
  ok: boolean;
  checked_at: string;
  key_kind: string;
  expected_set: boolean;
  account_id?: string;
  expected_account_id?: string;
  matches?: boolean;
  reason?: string;
  permission_issue?: boolean;
}

/** Read-only identity check. Never guesses: if identity cannot be read, the check fails closed. */
export async function checkAccount(): Promise<AccountCheck> {
  const base = { checked_at: new Date().toISOString(), key_kind: stripeKeyKind(), expected_set: /^acct_/.test(env.expectedAccount()), expected_account_id: env.expectedAccount() || undefined };
  if (base.key_kind !== "secret_test" && base.key_kind !== "restricted_test") return { ...base, ok: false, reason: `Key prefix not permitted (${base.key_kind}). Use sk_test_ or rk_test_.` };
  if (!base.expected_set) return { ...base, ok: false, reason: "STRIPE_EXPECTED_ACCOUNT_ID is not set to an acct_ ID" };
  try {
    const acct = await stripe().accounts.retrieve(null);
    const matches = acct.id === env.expectedAccount();
    return { ...base, ok: matches, account_id: acct.id, matches, reason: matches ? undefined : "The key belongs to a different Stripe account than STRIPE_EXPECTED_ACCOUNT_ID. Writes are disabled. Use a key and an acct_ ID from the same assigned test environment (sandbox), then redeploy." };
  } catch (e) {
    const err = e as { type?: string; statusCode?: number; message?: string };
    const perm = err.type === "StripePermissionError" || err.statusCode === 403;
    return { ...base, ok: false, permission_issue: perm, reason: perm ? "This restricted key cannot read account identity. Grant read access to Account (Connect → Accounts: read) or use a test secret key. The account will not be guessed." : `Account check failed: ${err.message}` };
  }
}

/** Every write path calls this first. Throws unless the live key maps to the expected acct_ ID. */
export async function requireVerifiedAccount(): Promise<string> {
  const c = await checkAccount();
  await setState("stripe_account_check", c).catch(() => undefined);
  if (!c.ok || !c.account_id) throw new Error(`Stripe writes blocked: ${c.reason ?? "account not verified"}`);
  return c.account_id;
}

export async function saveObject(logicalKey: string, type: string, id: string, account: string, livemode: boolean, data?: unknown) {
  if (livemode) throw new Error(`Refusing to persist livemode object ${type}`);
  await q(`INSERT INTO stripe_objects(logical_key,object_type,stripe_id,account_id,livemode,data,updated_at) VALUES($1,$2,$3,$4,$5,$6,now())
    ON CONFLICT (logical_key) DO UPDATE SET object_type=$2, stripe_id=$3, account_id=$4, livemode=$5, data=$6, updated_at=now()`, [logicalKey, type, id, account, livemode, data ? JSON.stringify(data) : null]);
}
export async function getObject(logicalKey: string) {
  return (await q<{ stripe_id: string; account_id: string; data: Record<string, unknown> | null; updated_at: string }>("SELECT stripe_id, account_id, data, updated_at FROM stripe_objects WHERE logical_key=$1", [logicalKey]))[0];
}

export function dashboardUrl(path: string) {
  return `https://dashboard.stripe.com/test/${path}`;
}
