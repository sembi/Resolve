import { judgeRoute } from "@/lib/http";
import { isVendor } from "@/lib/judges";
import { ensureWorkspace, primaryCase } from "@/lib/workspaces";
import { isSignal, scan } from "@/lib/collections/demo";
import { readLedger, storeLedger } from "@/lib/collections/stripe-sources";
import { getCase } from "@/lib/cases";

export const maxDuration = 60;
export const POST = judgeRoute(
  async (req, judge, ctx: { params: Promise<{ vendor: string }> }) => {
    const { vendor } = await ctx.params;
    if (!isVendor(vendor)) throw new Error("Unknown vendor.");
    const { ws } = await ensureWorkspace(judge, vendor);
    const { signal } = await req.json();
    if (signal === "stripe") {
      const pc = await primaryCase(ws.id);
      const c = pc && (await getCase(pc.id));
      if (!ws.connections.stripe || !c?.stripe_binding || c.mode !== "live")
        throw new Error("Connect and reserve the vendor’s test invoice first.");
      const disputed = ![
        "awaiting_question",
        "credit_issued",
        "adjusted",
        "resolved",
      ].includes(c.status);
      const snapshot = await readLedger(c.stripe_binding, disputed);
      await storeLedger(c.id, snapshot);
    } else {
      if (!isSignal(signal)) throw new Error("Unknown collection signal.");
      await scan(ws, signal);
    }
    return { ok: true };
  },
);
