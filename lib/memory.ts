import { audit, q } from "./db/pool";
import { current, type ReviewedFact } from "./engine/types";
import { getCase, latestResult } from "./cases";

/** Reviewed customer matches for one seller and debtor within one workspace (null = operator showcase). Active and revoked; the engine decides. */
export async function memoryFor(workspaceId: string | null, seller: string, debtor: string) {
  return q<ReviewedFact>("SELECT * FROM reviewed_facts WHERE kind='customer_match' AND workspace_id IS NOT DISTINCT FROM $1 AND seller=$2 AND debtor_id=$3 ORDER BY id", [workspaceId, seller, debtor]);
}
export async function listFacts(workspaceId: string | null = null) {
  return q<ReviewedFact & { uses: { case_id: string; revision: number; outcome: string; at: string }[] }>(
    `SELECT f.*, COALESCE((SELECT json_agg(json_build_object('case_id',u.case_id,'revision',u.revision,'outcome',u.outcome,'at',u.at) ORDER BY u.at) FROM fact_uses u WHERE u.fact_id=f.id),'[]') uses
     FROM reviewed_facts f WHERE f.workspace_id IS NOT DISTINCT FROM $1 ORDER BY f.id DESC`, [workspaceId]);
}

/**
 * Analyst records the verified customer match of this case for future cases. Only from a real thread (never a what-if),
 * only when the match is verified. Approving money never records it.
 */
export async function saveMatch(caseId: string, reviewer: string) {
  const c = await getCase(caseId);
  if (!c || c.kind !== "thread") throw new Error("Only a real conversation thread can record a reviewed match");
  const latest = await latestResult(caseId);
  const r = latest?.result;
  if (!r || r.identity.status !== "verified" || !r.identity.scope || !r.identity.agreement) throw new Error("The customer match is not verified on the current revision");
  const auth = r.identity.links.find((l) => l.key === r.identity.scope!.via);
  const agr = r.identity.links.find((l) => l.key.startsWith("agreement:"));
  if (!auth || !agr) throw new Error("Authorizing records not found on this revision");
  const v = current(auth);
  const row = (await q<ReviewedFact>(`INSERT INTO reviewed_facts(workspace_id,kind,seller,debtor_id,agreement_id,agreement_version,scope_field,scope_value,scope_label,effective_from,effective_through,source_record,source_version,link_key,origin_case,reviewer)
      VALUES($15,'customer_match',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING RETURNING *`,
    [r.invoice.seller, r.invoice.erp_debtor_id, r.identity.agreement.document_id, current(agr).sourceVersion, r.identity.scope.field, r.identity.scope.value, r.identity.scope.label,
      v.effectiveFrom ?? null, v.effectiveThrough ?? null, v.sourceRecord, v.sourceVersion, auth.key, caseId, reviewer, c.workspace_id]))[0];
  if (row) await audit(caseId, reviewer, "save_match", { fact_id: row.id, scope: row.scope_value, source_record: row.source_record });
  return row ?? (await q<ReviewedFact>("SELECT * FROM reviewed_facts WHERE kind='customer_match' AND workspace_id IS NOT DISTINCT FROM $5 AND seller=$1 AND debtor_id=$2 AND agreement_id=$3 AND scope_value=$4 ORDER BY id DESC LIMIT 1",
    [r.invoice.seller, r.invoice.erp_debtor_id, r.identity.agreement.document_id, r.identity.scope.value, c.workspace_id]))[0];
}

export async function setFactStatus(id: number, status: "active" | "revoked", by: string, reason?: string, workspaceId: string | null = null) {
  const f = (await q<ReviewedFact>(status === "revoked"
    ? "UPDATE reviewed_facts SET status='revoked', revoked_by=$2, revoked_at=now(), revoke_reason=$3 WHERE id=$1 AND workspace_id IS NOT DISTINCT FROM $4 RETURNING *"
    : "UPDATE reviewed_facts SET status='active', revoked_by=NULL, revoked_at=NULL, revoke_reason=NULL WHERE id=$1 AND workspace_id IS NOT DISTINCT FROM $2 RETURNING *", status === "revoked" ? [id, by, reason ?? "revoked by operator", workspaceId] : [id, workspaceId]))[0];
  if (!f) throw new Error("Unknown reviewed match");
  await audit(f.origin_case, by, status === "revoked" ? "revoke_match" : "restore_match", { fact_id: id, reason });
  return f;
}
