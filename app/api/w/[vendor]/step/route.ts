import { judgeRoute } from "@/lib/http";
import { isVendor } from "@/lib/judges";
import { ensureWorkspace, isStep, setStep } from "@/lib/workspaces";

type Ctx = { params: Promise<{ vendor: string }> };
export const POST = judgeRoute(async (req, j, ctx: Ctx) => {
  const { vendor } = await ctx.params;
  if (!isVendor(vendor)) throw new Error("Unknown vendor");
  const { step } = (await req.json().catch(() => ({}))) as { step?: string };
  if (!isStep(step)) throw new Error("Unknown step");
  const { ws } = await ensureWorkspace(j, vendor);
  await setStep(ws.id, step);
  return { step };
});
