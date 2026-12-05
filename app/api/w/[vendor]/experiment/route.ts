import { judgeRoute } from "@/lib/http";
import { isVendor } from "@/lib/judges";
import { ensureWorkspace } from "@/lib/workspaces";
import { confirmFinding, findings, listRuns, revokeFinding, setControls, startRun, type CaseKey } from "@/lib/experiment";

export const maxDuration = 60;
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ vendor: string }> };

async function wsFor(j: Parameters<typeof ensureWorkspace>[0], ctx: Ctx) {
  const { vendor } = await ctx.params;
  if (!isVendor(vendor) || vendor !== "relaydesk") throw new Error("The learning experiment is available for Relaydesk only");
  return (await ensureWorkspace(j, vendor)).ws;
}

/** Stored runs and findings only; reading never runs anything. */
export const GET = judgeRoute(async (_req, j, ctx: Ctx) => {
  const ws = await wsFor(j, ctx);
  return { controls: ws.experiment ?? {}, runs: await listRuns(ws.id), findings: await findings(ws.id), connections: ws.connections };
});

export const POST = judgeRoute(async (req, j, ctx: Ctx) => {
  const ws = await wsFor(j, ctx);
  const actor = `judge:${j.id}`;
  const b = (await req.json().catch(() => ({}))) as { action?: string; case?: string; client_key?: string; question?: string; id?: number; reason?: string; retract_act801?: boolean; connector_upgraded_to?: string | null };
  switch (b.action) {
    case "run":
      if (b.case !== "A" && b.case !== "B") throw new Error("Unknown case");
      return startRun(ws, b.case as CaseKey, String(b.client_key ?? ""), actor, b.question);
    case "confirm":
      return confirmFinding(ws, actor);
    case "revoke":
      await revokeFinding(ws, Number(b.id), String(b.reason ?? ""), actor);
      return { ok: true };
    case "controls":
      return setControls(ws, { ...(b.retract_act801 !== undefined ? { retract_act801: !!b.retract_act801 } : {}), ...(b.connector_upgraded_to !== undefined ? { connector_upgraded_to: b.connector_upgraded_to || null } : {}) }, actor);
    default:
      throw new Error("Unknown action");
  }
});
