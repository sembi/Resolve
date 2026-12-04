import Login from "@/components/Login";
import Icon from "@/components/Icon";
import { Callout, Pill, Stat, toneFor } from "@/components/ui";
import { currentOperator } from "@/lib/auth";
import { listCases, latestResult, metrics } from "@/lib/cases";
import { caseStatusLabel, outcome, usd, when } from "@/lib/view";

export const dynamic = "force-dynamic";
export default async function Page() {
  if (!(await currentOperator())) return <Login next="/analyst" />;
  let cases: Awaited<ReturnType<typeof listCases>> = [];
  let m: Awaited<ReturnType<typeof metrics>> | undefined;
  try { cases = await listCases(); m = await metrics(); } catch (e) {
    return <><h1>Disputes</h1><Callout tone="bad" title="The database is not ready">{(e as Error).message}. Finish the steps on <a href="/setup">Setup</a> first.</Callout></>;
  }
  const rows = await Promise.all(cases.map(async (c) => ({ c, r: await latestResult(c.id) })));
  const open = cases.filter((c) => !["resolved", "adjusted"].includes(c.status)).length;
  return (
    <>
      <div className="page-head">
        <div><h1>Disputes</h1><div className="sub">Billing questions from customers. Resolve investigates each one and proposes a fix; you review and approve.</div></div>
      </div>
      <div className="grid4" style={{ marginBottom: 22 }}>
        <Stat icon="inbox" label="Open disputes" value={open} hint={`${m?.cases ?? 0} total`} />
        <Stat icon="user" label="Analyst touches" value={m?.touches ?? 0} hint="Reviews, approvals and replies" />
        <Stat icon="users" label="Handoffs to other teams" value={m?.handoffs ?? 0} hint="Identity or evidence holds" />
        <Stat icon="check" label="Resolved or adjusted" value={m?.closed ?? 0} hint="Credit issued or bill corrected" />
      </div>
      <div className="card">
        <div className="tablewrap">
          <table className="table-hover">
            <thead><tr><th style={{ paddingLeft: 20 }}>Customer</th><th>Bill</th><th className="right">Billed</th><th className="right">Proposed change</th><th>Status</th><th>Last update</th></tr></thead>
            <tbody>
              {rows.map(({ c, r }) => {
                const d = r?.result.decision; const href = `/analyst/cases/${c.id}`;
                const seller = c.seller; const customer = r?.result.invoice.customer_label ?? c.label.split(" · ")[1];
                return (
                  <tr key={c.id}>
                    <td><a className="cell" href={href} style={{ paddingLeft: 20 }}><div className="cell-title">{customer ?? c.label}</div><div className="small muted">{seller}{c.parent_case_id ? " · what-if run (isolated)" : ""}</div></a></td>
                    <td><a className="cell" href={href}><div className="mono">{c.invoice_ref}</div><div className="small" style={{ marginTop: 2 }}>{c.mode === "live" ? <Pill tone="live">Live sandbox</Pill> : <Pill tone="sim">Simulated</Pill>}</div></a></td>
                    <td className="right"><a className="cell" href={href}><b className="nowrap" style={{ color: "var(--ink)" }}>{d ? usd(d.original_minor) : "—"}</b></a></td>
                    <td className="right"><a className="cell" href={href}>{d?.adjustment_minor ? <><b className="nowrap" style={{ color: "var(--ok-solid)" }}>{usd(d.adjustment_minor)}</b><div className="small muted">{outcome(d.outcome)}</div></> : d ? <span className="small muted">{outcome(d.outcome)}</span> : <span className="muted">—</span>}</a></td>
                    <td><a className="cell" href={href}><Pill tone={c.status === "awaiting_approval" ? "info" : toneFor(c.status)} dot>{caseStatusLabel[c.status] ?? c.status}</Pill></a></td>
                    <td><a className="cell small muted" href={href}>{when(c.updated_at)}<div>{c.buyer_seen_at ? "Buyer has seen the bill" : "Buyer hasn't opened it"}</div></a></td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={6}><div style={{ padding: 30, textAlign: "center" }} className="muted"><Icon name="inbox" size={28} /><p>No disputes yet. Load the simulation data on <a href="/setup">Setup</a>.</p></div></td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
