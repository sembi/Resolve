import { q } from "@/lib/db/pool";
import { CASES, findings, listRuns } from "@/lib/experiment";
import Learn from "./Learn";

/** Server shell: loads stored runs and findings only. Nothing is run on page load or refresh. */
export default async function LearnStep({ wsId, vendor }: { wsId: string; vendor: string }) {
  if (vendor !== "relaydesk") return <p className="muted">The learning experiment uses Relaydesk records. Switch to Relaydesk at the top left.</p>;
  const ws = (await q<{ experiment: Record<string, unknown>; connections: Record<string, string> }>("SELECT experiment, connections FROM workspaces WHERE id=$1", [wsId]))[0];
  const runs = await listRuns(wsId);
  const fs = await findings(wsId);
  const missing = ["stripe","erp","product", "helpdesk", "contract"].filter((k) => !ws?.connections?.[k]);
  return <Learn vendor={vendor} cases={CASES} runs={JSON.parse(JSON.stringify(runs))} findings={JSON.parse(JSON.stringify(fs))} controls={ws?.experiment ?? {}} missing={missing} />;
}
