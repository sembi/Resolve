import { judgeRoute } from "@/lib/http";
import { isVendor } from "@/lib/judges";
import { ensureWorkspace } from "@/lib/workspaces";
import { startPack } from "@/lib/collections/billing";
export const POST = judgeRoute(
  async (req, judge, ctx: { params: Promise<{ vendor: string }> }) => {
    const { vendor } = await ctx.params;
    if (!isVendor(vendor)) throw new Error("Unknown vendor.");
    const { ws } = await ensureWorkspace(judge, vendor);
    const body = await req.json();
    const site =
      process.env.RESOLVE_PUBLIC_URL ||
      (process.env.VERCEL_URL
        ? "https://" + process.env.VERCEL_URL
        : new URL(req.url).origin);
    return startPack(ws.id, vendor, String(body.key), new URL(site).origin);
  },
);
