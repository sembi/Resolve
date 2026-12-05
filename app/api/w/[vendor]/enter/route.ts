import { judgeRoute } from "@/lib/http";
import { isVendor } from "@/lib/judges";
import { ensureWorkspace } from "@/lib/workspaces";

type Ctx = { params: Promise<{ vendor: string }> };
export const POST = judgeRoute(async (_req, j, ctx: Ctx) => {
  const { vendor } = await ctx.params;
  if (!isVendor(vendor)) throw new Error("Unknown vendor");
  const { ws } = await ensureWorkspace(j, vendor);
  return { workspace: ws.id, step: ws.last_step };
});
