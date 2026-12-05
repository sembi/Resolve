import { cookies } from "next/headers";
import { CopyInvitation } from "@/components/judge/Invitation";
import { enrollmentCookie } from "@/lib/collections/enrollment";
import { redirect } from "next/navigation";
import { enrollment, verifyEnrollment } from "@/lib/collections/enrollment";
import { VENDORS } from "@/lib/judges";
import AuthForm from "@/components/judge/AuthForm";
export const dynamic = "force-dynamic";
export default async function Join() {
  const o = await enrollment();
  if (!o) redirect("/");
  if (!o.simulated && !o.paid) {
    try {
      if (!o.session_id) throw Error();
      await verifyEnrollment(o.session_id);
    } catch {
      return (
        <main className="jmain">
          <h1>Waiting for Stripe to verify payment</h1>
          <a href="/join">Check again</a> · <a href="/">Return to Resolve</a>
        </main>
      );
    }
  }
  const token = (await cookies()).get(enrollmentCookie)?.value;
  return (
    <main className="landing">
      <div>
        <h1>Join {VENDORS[o.vendor].title} on Resolve</h1>
        <p>
          {o.simulated
            ? "Simulated purchase. Your team can investigate sample invoices."
            : "Stripe verified your $5 test purchase. Five investigations will be added when you join."}
        </p>
        {token && !o.claimed_by && <CopyInvitation token={token} />}
      </div>
      <AuthForm
        initialEmail={o.email}
        enrollment
        needsCode={!!process.env.JUDGE_SIGNUP_CODE?.trim()}
      />
    </main>
  );
}
