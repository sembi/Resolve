import { audit, q } from "./db/pool";
import { current, type ReviewedFact } from "./engine/types";
import { getCase, latestResult } from "./cases";

/** Reviewed customer matches for one seller and debtor (active and revoked; the engine decides). */
export async function memoryFor(seller: string, debtor: string) {
  return q<ReviewedFact>("SELECT * FROM reviewed_facts WHERE seller=$1 AND debtor_id=$2 ORDER BY id", [seller, debtor]);
}
export async function listFacts() {
  return q<ReviewedFact & { uses: { case_id: string; revision: number; outcome: string; at: string }[] }>(
    `SELECT f.*, COALESCE((SELECT json_agg(json_build_object('case_id',u.case_id,'revision',u.revision,'outcome',u.outcome,'at',u.at) ORDER BY u.at) FROM fact_uses u WHERE u.fact_id=f.id),'[]') uses
     FROM reviewed_facts f ORDER BY f.id DESC`);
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
  const row = (await q<ReviewedFact>(`INSERT INTO reviewed_facts(seller,debtor_id,agreement_id,agreement_version,scope_field,scope_value,scope_label,effective_from,effective_through,source_record,source_version,link_key,origin_case,reviewer)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING RETURNING *`,
    [r.invoice.seller, r.invoice.erp_debtor_id, r.identity.agreement.document_id, current(agr).sourceVersion, r.identity.scope.field, r.identity.scope.value, r.identity.scope.label,
      v.effectiveFrom ?? null, v.effectiveThrough ?? null, v.sourceRecord, v.sourceVersion, auth.key, caseId, reviewer]))[0];
  if (row) await audit(caseId, reviewer, "save_match", { fact_id: row.id, scope: row.scope_value, source_record: row.source_record });
  return row ?? (await q<ReviewedFact>("SELECT * FROM reviewed_facts WHERE seller=$1 AND debtor_id=$2 AND agreement_id=$3 AND scope_value=$4 ORDER BY id DESC LIMIT 1",
    [r.invoice.seller, r.invoice.erp_debtor_id, r.identity.agreement.document_id, r.identity.scope.value]))[0];
}

export async function setFactStatus(id: number, status: "active" | "revoked", by: string, reason?: string) {
  const f = (await q<ReviewedFact>(status === "revoked"
    ? "UPDATE reviewed_facts SET status='revoked', revoked_by=$2, revoked_at=now(), revoke_reason=$3 WHERE id=$1 RETURNING *"
    : "UPDATE reviewed_facts SET status='active', revoked_by=NULL, revoked_at=NULL, revoke_reason=NULL WHERE id=$1 RETURNING *", status === "revoked" ? [id, by, reason ?? "revoked by operator"] : [id]))[0];
  if (!f) throw new Error("Unknown reviewed match");
  await audit(f.origin_case, by, status === "revoked" ? "revoke_match" : "restore_match", { fact_id: id, reason });
  return f;
}
