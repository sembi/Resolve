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
        <div className="brand big"><span className="brand-mark"><Icon name="shield" size={18} /></span><span>Resolve<small>for Stripe Billing</small></span></div>
        <h1>Let your billing agent investigate the dispute. Your AR team approves the correction.</h1>
        <p className="lead">You play both sides of one conversation. A buyer questions a usage bill; the vendor&rsquo;s billing assistant answers from the signed contract and the recorded usage; you approve the correction as AR and watch Stripe respond.</p>
        <ul className="ticks small">
          <li>Simulated source connections with sample records</li>
          <li>A real Stripe sandbox invoice, credit note and test payment where available</li>
          <li>Answers grounded in records you can open</li>
        </ul>
      </div>
      <AuthForm needsCode={!!(process.env.JUDGE_SIGNUP_CODE ?? "").trim()} />
    </div>
  );
}
