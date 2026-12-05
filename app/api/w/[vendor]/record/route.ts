import { judgeRoute } from "@/lib/http";
import { isVendor } from "@/lib/judges";
import { ensureWorkspace, sourceRecord } from "@/lib/workspaces";

type Ctx = { params: Promise<{ vendor: string }> };
export const GET = judgeRoute(async (req, j, ctx: Ctx) => {
  const { vendor } = await ctx.params;
  if (!isVendor(vendor)) throw new Error("Unknown vendor");
  const u = new URL(req.url);
  const { ws } = await ensureWorkspace(j, vendor);
  const r = await sourceRecord(ws, String(u.searchParams.get("source")), String(u.searchParams.get("key")));
  if (!r) throw new Error("Record not found");
  return r;
});
