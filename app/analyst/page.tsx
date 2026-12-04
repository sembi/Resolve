import Login from "@/components/Login";
import { currentOperator } from "@/lib/auth";
import { listCases, latestResult, metrics } from "@/lib/cases";
import { caseStatusLabel, statusClass, usd } from "@/lib/view";

export const dynamic = "force-dynamic";
export default async function Page() {
  if (!(await currentOperator())) return <><h1>AR queue</h1><Login next="/analyst" /></>;
  let cases: Awaited<ReturnType<typeof listCases>> = [];
  let m: Awaited<ReturnType<typeof metrics>> | undefined;
  try { cases = await listCases(); m = await metrics(); } catch (e) {
    return <div className="panel"><h1>AR queue</h1><p className="err">Database not ready: {(e as Error).message}. Complete <a href="/setup">/setup</a> first.</p></div>;
  }
  const rows = await Promise.all(cases.map(async (c) => ({ c, r: await latestResult(c.id) })));
  return (
    <>
      <h1>AR queue</h1>
      <div className="grid3">
        <div className="panel"><div className="kpi">{m?.cases}</div><div className="kpi-label">Cases</div></div>
        <div className="panel"><div className="kpi">{m?.touches}</div><div className="kpi-label">Analyst touches (deliveries, reviews, approvals, replies)</div></div>
        <div className="panel"><div className="kpi">{m?.handoffs}</div><div className="kpi-label">Handoffs to another team (identity / evidence holds)</div></div>
        <div className="panel"><div className="kpi">{m?.closed}</div><div className="kpi-label">Closed or adjusted cases</div></div>
      </div>
      <div className="panel tablewrap">
        <table>
          <thead><tr><th>Case</th><th>Bill</th><th>Status</th><th>Proposal</th><th>Buyer saw bill</th><th>Rev</th></tr></thead>
          <tbody>
            {rows.map(({ c, r }) => (
              <tr key={c.id}>
                <td><a href={`/analyst/cases/${c.id}`}>{c.label}</a><br /><span className={`badge ${c.mode === "live" ? "b-ok" : "b-sim"}`}>{c.mode === "live" ? "LIVE SANDBOX" : "SIMULATED"}</span></td>
                <td>{c.invoice_ref}<br /><span className="muted small">{c.seller}</span></td>
                <td><span className={`badge ${statusClass(c.status)}`}>{caseStatusLabel[c.status] ?? c.status}</span></td>
                <td>{r ? <>{r.result.decision.outcome.replace(/_/g, " ")}{r.result.decision.adjustment_minor ? <> · {usd(r.result.decision.adjustment_minor)}</> : null}</> : <span className="muted">—</span>}</td>
                <td>{c.buyer_seen_at ? <>{new Date(c.buyer_seen_at).toISOString().slice(0, 16).replace("T", " ")} <span className="muted small">({c.buyer_seen_state})</span></> : <span className="muted">not yet</span>}</td>
                <td>{c.revision}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="muted">No cases. Load simulation data on <a href="/setup">/setup</a>.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
