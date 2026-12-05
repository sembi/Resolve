import Login from "@/components/Login";
import Icon from "@/components/Icon";
import { Pill, Stat } from "@/components/ui";
import { currentOperator } from "@/lib/auth";
import { latestResult, metrics } from "@/lib/cases";
import { q } from "@/lib/db/pool";
import { threadStatus, usd, when } from "@/lib/view";

export const dynamic = "force-dynamic";
const SELLERS = ["Relaydesk", "Tideway Linen"];

type Row = { id: string; invoice_ref: string; seller: string; mode: string; status: string; updated_at: string; thread_role: string | null; last_body: string | null; last_role: string | null; last_at: string | null };

export default async function Page({ searchParams }: { searchParams: Promise<{ seller?: string }> }) {
  if (!(await currentOperator())) return <Login next="/inbox" />;
  const { seller: sp } = await searchParams;
  const seller = SELLERS.includes(sp ?? "") ? sp! : "Relaydesk";
  let rows: Row[] = [];
  let m: Awaited<ReturnType<typeof metrics>> | undefined;
  try {
    rows = await q<Row>(`SELECT c.id, c.invoice_ref, c.seller, c.mode, c.status, c.updated_at, c.thread_role,
        lm.body last_body, lm.role last_role, lm.created_at last_at
      FROM cases c LEFT JOIN LATERAL (SELECT body, role, created_at FROM messages WHERE case_id=c.id AND visibility='buyer' ORDER BY id DESC LIMIT 1) lm ON true
      WHERE c.kind='thread' AND c.archived_at IS NULL AND c.workspace_id IS NULL AND c.seller=$1 ORDER BY COALESCE(lm.created_at, c.updated_at) DESC`, [seller]);
    m = await metrics();
  } catch {
    return <><h1>Inbox</h1><div className="status-line"><Pill tone="warn" dot>Not ready</Pill> The database is not set up yet. <a href="/presenter">Open presenter tools</a></div></>;
  }
  const withResults = await Promise.all(rows.map(async (r) => ({ r, res: (await latestResult(r.id))?.result })));
  const sim = seller !== "Relaydesk";
  return (
    <>
      <div className="page-head">
        <div><h1>Inbox</h1><div className="sub">Billing conversations with your customers. The assistant answers from the agreement and the usage records; you approve anything that changes what a customer owes.</div></div>
        <div className="seg">{SELLERS.map((s) => <a key={s} href={`/inbox?seller=${encodeURIComponent(s)}`} className={s === seller ? "on" : ""}>{s}{s !== "Relaydesk" && <span className="tiny"> · simulated</span>}</a>)}</div>
      </div>
      <div className="grid4" style={{ marginBottom: 20 }}>
        <Stat icon="inbox" label="Open conversations" value={withResults.filter(({ r }) => !["resolved"].includes(r.status)).length} />
        <Stat icon="user" label="Analyst actions" value={m?.touches ?? 0} hint="Approvals, replies, reviews" />
        <Stat icon="users" label="Handed to other teams" value={m?.handoffs ?? 0} />
        <Stat icon="check" label="Resolved" value={m?.closed ?? 0} />
      </div>
      <div className="card">
        {withResults.map(({ r, res }) => {
          const st = threadStatus(r.status, res?.decision.outcome);
          const stake = res?.decision.adjustment_minor ? Math.abs(res.decision.adjustment_minor) : 0;
          return (
            <a key={r.id} className="inbox-row" href={`/analyst/cases/${r.id}`}>
              <span className="seller-mark sm">{(res?.invoice.customer_label ?? r.seller).slice(0, 1)}</span>
              <div className="ir-main">
                <div className="ir-top"><b>{res?.invoice.customer_label ?? r.invoice_ref}</b><span className="muted small">{r.invoice_ref}{r.thread_role === "secondary" ? " · follow-up thread" : ""}</span>{sim && <Pill tone="sim">simulated</Pill>}</div>
                <div className="ir-preview">{r.last_body ? <>{r.last_role === "buyer" ? "" : r.last_role === "assistant" ? "Assistant: " : ""}{r.last_body.replace(/\s+/g, " ").slice(0, 140)}</> : <span className="faint">No messages yet</span>}</div>
              </div>
              <div className="ir-side">
                <Pill tone={st.tone} dot>{st.label}</Pill>
                <div className="small">{stake ? <b style={{ color: "var(--ink)" }}>{usd(stake)}</b> : <span className="faint">—</span>}<span className="faint"> at stake</span></div>
                <div className="tiny faint">{when(r.last_at ?? r.updated_at)}</div>
              </div>
            </a>
          );
        })}
        {!withResults.length && <div style={{ padding: 36, textAlign: "center" }} className="muted"><Icon name="inbox" size={28} /><p>No conversations for {seller} yet.</p></div>}
      </div>
    </>
  );
}
