import { redirect } from "next/navigation";
import VendorCards from "@/components/judge/VendorCards";
import { currentJudge } from "@/lib/judges";

export const dynamic = "force-dynamic";

export default async function Start() {
  const j = await currentJudge().catch(() => null);
  if (!j) redirect("/");
  return (
    <div className="start">
      <h1>Choose a vendor account</h1>
      <p className="lead">Each vendor runs Resolve inside its own billing team. You can switch later; both conversations and their progress are kept.</p>
      <VendorCards />
    </div>
  );
}
