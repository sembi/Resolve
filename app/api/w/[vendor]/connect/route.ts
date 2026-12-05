import {hasMessaging} from "@/lib/collections/connections";
import { scan } from "@/lib/collections/demo";
import { judgeRoute } from "@/lib/http";
import { isVendor } from "@/lib/judges";
import { connect, CONNECTORS, ensureWorkspace } from "@/lib/workspaces";

type Ctx = { params: Promise<{ vendor: string }> };
export const POST = judgeRoute(async (req, j, ctx: Ctx) => {
  const { vendor } = await ctx.params;
  if (!isVendor(vendor)) throw new Error("Unknown vendor");
  const b = (await req.json().catch(() => ({}))) as { key?: string; all?: boolean };
  const { ws } = await ensureWorkspace(j, vendor);
  const keys = b.all ? CONNECTORS[vendor].map((c) => c.key) : [String(b.key ?? "")];
  const connections = await connect(ws, keys, `judge:${j.id}`);
  if (vendor === "relaydesk" && connections.stripe && connections.erp && hasMessaging(connections)) await scan({...ws, connections});
  return { connections };
});
