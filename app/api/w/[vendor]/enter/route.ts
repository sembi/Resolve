import { judgeRoute } from "@/lib/http";
import { isVendor } from "@/lib/judges";
import { ensureWorkspace, workspaceHome, primaryCase } from "@/lib/workspaces";
import { reserveForCase } from "@/lib/stripe/pool";

export const maxDuration = 60;
type Ctx = { params: Promise<{ vendor: string }> };
/** Choosing Relaydesk is the request for a private sandbox invoice: reserve one, or start preparing one (bounded). */
export const POST = judgeRoute(async (_req, j, ctx: Ctx) => {
  const { vendor } = await ctx.params;
  if (!isVendor(vendor)) throw new Error("Unknown vendor");
  const { ws } = await ensureWorkspace(j, vendor);
  let sandbox: string | null = null;
  if (vendor === "relaydesk") {
    const pc = await primaryCase(ws.id);
    if (pc) sandbox = (await reserveForCase(pc.id, `judge:${j.id}`).catch(() => ({ state: "unavailable" as const }))).state;
  }
  return { workspace: ws.id, step: workspaceHome(ws), sandbox };
});
