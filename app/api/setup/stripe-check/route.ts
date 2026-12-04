import { operator } from "@/lib/http";
import { checkAccount } from "@/lib/stripe/client";
import { setState } from "@/lib/db/pool";
export const POST = operator(async () => { const c = await checkAccount(); await setState("stripe_account_check", c).catch(() => undefined); return c; });
