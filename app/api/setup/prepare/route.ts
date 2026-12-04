import { operator } from "@/lib/http";
import { advancePrep, retryPrep, startPrep, type Strategy } from "@/lib/stripe/prepare";
import { audit } from "@/lib/db/pool";
export const maxDuration = 60;
export const POST = operator(async (req: Request) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; strategy?: Strategy; force?: boolean };
  if (b.action === "start") {
    await audit(null, "operator", "prepare_start", { strategy: b.strategy, force: !!b.force });
    return startPrep(b.strategy === "cycle_reset" ? "cycle_reset" : "test_clock", !!b.force);
  }
  if (b.action === "retry") return retryPrep();
  return advancePrep();
});
