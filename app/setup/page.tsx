import Login from "@/components/Login";
import SetupClient from "@/components/SetupClient";
import { currentOperator } from "@/lib/auth";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export default async function Page() {
  const secretLen = env.adminSecret().length;
  if (secretLen < 12) {
    const where = process.env.VERCEL_ENV ?? "local";
    return <div className="panel"><h1>Setup</h1>
      <p className="err">{secretLen === 0 ? "DEMO_ADMIN_SECRET is not visible to this deployment." : `DEMO_ADMIN_SECRET is set but only ${secretLen} characters; at least 12 are required.`}</p>
      <p>This deployment&apos;s Vercel environment is <code>{where}</code>. Add <code>DEMO_ADMIN_SECRET</code> under Vercel → Settings → Environment Variables with <b>{where === "preview" ? "Preview" : "Production"}</b> ticked, save, then <b>Redeploy</b> (variables only apply to new deployments).</p></div>;
  }
  const op = await currentOperator();
  if (!op) return <><h1>Setup</h1><Login next="/setup" /></>;
  return <><h1>Setup</h1><p className="muted">Protected operator page. Follow the steps in order; each is explicit and safe to re-run.</p><SetupClient /></>;
}
