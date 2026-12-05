import { turnsFor } from "@/lib/assistant/turn";
import { compareAllowance, compareModels, listComparisons, usedComparisons } from "@/lib/compare";
import { q } from "@/lib/db/pool";
import recorded from "@/evals/resolve/recorded/b2529aab.json";
import Compare from "./Compare";

/** Server shell: stored comparisons and the recorded evaluation. Loading this page never calls a model. */
export default async function CompareStep({ wsId, caseId, vendor }: { wsId: string; caseId: string; vendor: string }) {
  if (vendor !== "relaydesk") return <p className="muted">Model comparison uses the Relaydesk conversation. Switch to Relaydesk at the top left.</p>;
  const judge = (await q<{ judge_id: string }>("SELECT judge_id FROM workspaces WHERE id=$1", [wsId]))[0];
  const turns = (await turnsFor(caseId)).filter((t) => t.revision!=null && t.status !== "held_identity" && !!t.reply);
  const comps = (await listComparisons(caseId)).filter(c=>c.kind!=="context");
  return <Compare caseId={caseId} turns={JSON.parse(JSON.stringify(turns.map((t) => ({ id: t.id, question: t.question, by: t.by, model: t.model, status: t.status, reply: t.reply }))))}
    comparisons={JSON.parse(JSON.stringify(comps))} models={compareModels()} used={await usedComparisons(judge.judge_id)} allowance={compareAllowance()} recorded={recorded} />;
}
