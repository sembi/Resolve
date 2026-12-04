import Login from "@/components/Login";
import SetupClient from "@/components/SetupClient";
import PresenterTools from "@/components/PresenterTools";
import { currentOperator } from "@/lib/auth";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export default async function Page() {
  const secretLen = env.adminSecret().length;
  if (secretLen < 12) {
    const where = process.env.VERCEL_ENV ?? "local";
    return <div className="card"><div className="card-b"><h1>Presenter tools</h1>
      <p className="err">{secretLen === 0 ? "DEMO_ADMIN_SECRET is not visible to this deployment." : `DEMO_ADMIN_SECRET is set but only ${secretLen} characters; at least 12 are required.`}</p>
      <p>This deployment&apos;s Vercel environment is <code>{where}</code>. Add <code>DEMO_ADMIN_SECRET</code> under Vercel → Settings → Environment Variables with <b>{where === "preview" ? "Preview" : "Production"}</b> ticked, save, then <b>Redeploy</b> (variables only apply to new deployments).</p></div></div>;
  }
  const op = await currentOperator();
  if (!op) return <Login next="/presenter" title="Sign in to presenter tools" />;
  return <>
    <div className="page-head"><div><h1>Presenter tools</h1><div className="sub">Setup, extra threads, remembered matches and isolated what-if runs. Customers and analysts never see this page.</div></div></div>
    <PresenterTools />
    <h2 style={{ margin: "28px 0 12px" }}>Setup</h2>
    <SetupClient />
  </>;
}
