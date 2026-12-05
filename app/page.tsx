import { redirect } from "next/navigation";
import AuthForm from "@/components/judge/AuthForm";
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
        <p className="lead">Resolve watches open invoices, follows up when payment is due, and investigates when a buyer questions a charge. Your team approves credits and cash allocations.</p>
        <ul className="ticks small">
          <li>See which accounts need action today</li>
          <li>Trace each charge to its agreement and work records</li>
          <li>Buy investigations through Stripe test Checkout</li>
        </ul>
      </div>
      <AuthForm needsCode={!!(process.env.JUDGE_SIGNUP_CODE ?? "").trim()} />
    </div>
  );
}
