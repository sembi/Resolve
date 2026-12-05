import { redirect } from "next/navigation";
import VendorCards from "@/components/judge/VendorCards";
import { currentJudge } from "@/lib/judges";
import { poolTarget, sandboxAvailable } from "@/lib/stripe/pool";
import { q } from "@/lib/db/pool";

export const dynamic = "force-dynamic";

export default async function Start() {
  const j = await currentJudge().catch(() => null);
  if (!j) redirect("/");
  // Truthful card copy: a payment is promised only if this deployment can bind or prepare a sandbox invoice.
  const avail = await sandboxAvailable().catch(() => ({ ok: false }));
  const ready = avail.ok ? Number((await q<{ n: string }>("SELECT count(*) n FROM sandbox_pool WHERE status IN ('ready','preparing')"))[0].n) : 0;
  const sandbox = avail.ok && (ready > 0 || poolTarget() > 0);
  return (
    <div className="start">
      <h1>Choose a collections workspace</h1>
      <p className="lead">Each vendor runs Resolve inside its own billing team. You can switch later; both conversations and their progress are kept.</p>
      <VendorCards sandbox={sandbox} />
    </div>
  );
}
