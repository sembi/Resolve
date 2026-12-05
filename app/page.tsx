import { redirect } from "next/navigation";
import Enrollment from "@/components/judge/Enrollment";
import { env,stripeKeyKind } from "@/lib/env";
import Icon from "@/components/Icon";
import { currentJudge } from "@/lib/judges";

export const dynamic = "force-dynamic";

/** One shared link for judges: create a private demo workspace or sign back in. */
export default async function Landing() {
  const j = await currentJudge().catch(() => null);
  if (j) redirect(j.last_vendor ? `/w/${j.last_vendor}` : "/start");
  return (
    <div className="landing">
      <div className="landing-copy">
        <div className="brand big"><span className="brand-mark"><Icon name="shield" size={18} /></span><span>Resolve<small>Accounts receivable</small></span></div>
        <h1>Collect more invoices with the same AR team.</h1>
        <p className="lead">For lean AR teams that invoice with Stripe. See what the buyer’s AP team accepted, why a charge is disputed, and which payments have landed. Your team approves credits and handles exceptions.</p>
        <ul className="ticks small">
          <li>See which accounts need action today</li>
          <li>Trace each charge to its agreement and work records</li>
          <li>See completed investigations on your own usage bill</li>
        </ul>
      </div>
      <Enrollment checkout={["secret_test","restricted_test"].includes(stripeKeyKind()) && !!env.expectedAccount()} />
    </div>
  );
}
