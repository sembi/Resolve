import Login from "@/components/Login";
import SetupClient from "@/components/SetupClient";
import { currentOperator } from "@/lib/auth";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export default async function Page() {
  const secretLen = env.adminSecret().length;
  if (secretLen < 12) {
    const where = process.env.VERCEL_ENV ?? "local";
    return <div className="card"><div className="card-b"><h1>Setup</h1>
      <p className="err">{secretLen === 0 ? "DEMO_ADMIN_SECRET is not visible to this deployment." : `DEMO_ADMIN_SECRET is set but only ${secretLen} characters; at least 12 are required.`}</p>
      <p>This deployment&apos;s Vercel environment is <code>{where}</code>. Add <code>DEMO_ADMIN_SECRET</code> under Vercel → Settings → Environment Variables with <b>{where === "preview" ? "Preview" : "Production"}</b> ticked, save, then <b>Redeploy</b> (variables only apply to new deployments).</p></div></div>;
  }
  const op = await currentOperator();
  if (!op) return <Login next="/setup" title="Sign in to set up the demo" />;
  return <><div className="page-head"><div><h1>Setup</h1><div className="sub">Operator-only. Work through the steps in order. Each one is explicit and safe to re-run, and progress is saved in Postgres.</div></div></div><SetupClient /></>;
}
