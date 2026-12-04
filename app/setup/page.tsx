import Login from "@/components/Login";
import SetupClient from "@/components/SetupClient";
import { currentOperator } from "@/lib/auth";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export default async function Page() {
  if (env.adminSecret().length < 12)
    return <div className="panel"><h1>Setup</h1><p className="err">DEMO_ADMIN_SECRET is not configured. Add it (12+ random characters) under Vercel → Settings → Environment Variables → Production, then redeploy.</p></div>;
  const op = await currentOperator();
  if (!op) return <><h1>Setup</h1><Login next="/setup" /></>;
  return <><h1>Setup</h1><p className="muted">Protected operator page. Follow the steps in order; each is explicit and safe to re-run.</p><SetupClient /></>;
}
