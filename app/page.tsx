import Icon from "@/components/Icon";
import { Pill } from "@/components/ui";
import { currentOperator } from "@/lib/auth";
import { listCases } from "@/lib/cases";

export const dynamic = "force-dynamic";

const scenarios = [
  { ref: "INV-NQ-11", seller: "Relaydesk", what: "AI support agent, billed per ticket it resolves", buyer: "North Quay UK Billing", icon: "bolt", live: true,
    q: "“We pay for tickets your AI agent resolves. Why do I see tickets our employees closed?”",
    shows: ["Match the bill to the right workspace (not the Irish sister company)", "Read the signed clauses and count only eligible tickets", "Issue a real Stripe credit note, then collect by test card"] },
  { ref: "LIN-884", seller: "Tideway Linen", what: "Linen delivery service, billed per signed delivery", buyer: "Harborlight AP", icon: "truck", live: false,
    q: "“Some of these visits were just to pick up empties. Can you check before you issue the bill?”",
    shows: ["Same product, a physical service: no code or software data involved", "Match the PO to the right hotel dock (not the Marina Annex)", "Correct the upcoming bill before it is issued"] },
];

export default async function Home() {
  const op = await currentOperator();
  const cases = op ? await listCases().catch(() => []) : [];
  const byRef = new Map(cases.map((c) => [c.invoice_ref, c]));
  return (
    <>
      <section className="hero">
        <div className="eyebrow">Stripe Resolve</div>
        <h1>Resolve more usage-billing disputes with the same AR team.</h1>
        <p>When a customer questions a usage-based bill, Resolve finds the right customer, reads the signed contract, recounts the usage and proposes the correction. The AR analyst reviews one screen and approves. Stripe issues the credit and collects the rest.</p>
        <div className="row" style={{ marginTop: 18 }}>
          <a className="btn lg" href="/analyst">Open the disputes queue <Icon name="arrow" size={15} /></a>
          {!op && <a className="btn lg secondary" href="/setup">Operator setup</a>}
        </div>
      </section>

      <h2 style={{ marginBottom: 12 }}>How it works</h2>
      <div className="grid3 how" style={{ marginBottom: 26 }}>
        {[
          ["chat", "1 · The buyer asks", "The customer opens their bill from a private link and asks a question in plain English. No ticket forms or email chains."],
          ["sparkle", "2 · Resolve investigates", "OpenAI reads the question and the signed contract and cites the exact clauses. Deterministic code then checks identity, eligibility and every cent."],
          ["shield", "3 · The analyst approves", "One screen shows the evidence, the customer match and the money. One click issues the Stripe credit note. The buyer then pays the corrected amount."],
        ].map(([ic, t, d]) => <div className="card" key={t}><div className="card-b"><div className="n"><Icon name={ic} size={16} /></div><h3 style={{ marginTop: 0 }}>{t}</h3><p className="muted small">{d}</p></div></div>)}
      </div>

      <h2 style={{ marginBottom: 12 }}>Two disputes to try</h2>
      <div className="grid2" style={{ marginBottom: 26 }}>
        {scenarios.map((s) => {
          const c = byRef.get(s.ref);
          return (
            <div className="card" key={s.ref}>
              <div className="card-h">
                <div className="row" style={{ gap: 12 }}><span className="brand-mark" style={{ width: 36, height: 36 }}><Icon name={s.icon} size={18} /></span><div><h2>{s.seller}</h2><p>{s.what}</p></div></div>
                {s.live ? <Pill tone="live" dot>Live Stripe sandbox</Pill> : <Pill tone="sim" dot>Simulated</Pill>}
              </div>
              <div className="card-b">
                <p className="small muted" style={{ marginBottom: 4 }}>{s.buyer} asks about {s.ref}:</p>
                <p style={{ fontStyle: "italic", color: "var(--ink)" }}>{s.q}</p>
                <ul className="small" style={{ paddingLeft: 18, margin: "0 0 14px", color: "var(--muted)" }}>{s.shows.map((x) => <li key={x}>{x}</li>)}</ul>
                <div className="row">
                  {c ? <>
                    <a className="btn" href={`/buyer/${c.buyer_token}`} target="_blank"><Icon name="user" size={14} />Open as buyer</a>
                    <a className="btn secondary" href={`/analyst/cases/${c.id}`}><Icon name="inbox" size={14} />Open as analyst</a>
                  </> : <span className="small muted">{op ? "Load the simulation data on Setup to create this case." : "Sign in as the operator to get the private buyer link and the analyst view."}</span>}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid2">
        <div className="card">
          <div className="card-h"><div><h2>Judge walkthrough · about 3 minutes</h2><p>Use two browser tabs: one as the buyer, one as the analyst.</p></div></div>
          <div className="card-b">
            <ol className="checklist">
              <li><span className="tm">0:00</span><b>Buyer tab:</b> open the Relaydesk bill and send the recorded question.</li>
              <li><span className="tm">0:30</span><b>Analyst tab:</b> open the dispute. The summary at the top shows what was billed, what the contract supports and the proposed credit.</li>
              <li><span className="tm">1:00</span><b>How we matched this customer:</b> follow the chain from the Stripe invoice to the signed contract to the one workspace it covers. The look-alike Irish workspace is excluded.</li>
              <li><span className="tm">1:30</span><b>Evidence:</b> the cited clauses, the usage funnel, and one ticket&apos;s raw history showing why it is not billable.</li>
              <li><span className="tm">2:00</span><b>What-if:</b> retract the workspace activation in an isolated run. Resolve refuses to credit. Confirm it and the result comes back.</li>
              <li><span className="tm">2:30</span><b>Approve</b> the credit note, then pay the corrected invoice in the buyer tab with card 4242 4242 4242 4242. Payment is verified by a signed webhook.</li>
            </ol>
          </div>
        </div>
        <div className="card">
          <div className="card-h"><div><h2>What is real and what is simulated</h2></div></div>
          <div className="card-b stack small">
            <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}><Pill tone="live" dot>Live</Pill><span>The Relaydesk invoice, meter, usage events, credit note and payment are real objects in a Stripe <b>test-mode</b> sandbox. The app checks the account ID and <code>livemode=false</code> before every write.</span></div>
            <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}><Pill tone="sim" dot>Simulated</Pill><span>The Tideway bill and the what-if runs use synthetic records only and never touch Stripe. Every figure from them is labelled.</span></div>
            <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}><Pill tone="info">AI</Pill><span>OpenAI interprets the question, cites clauses and drafts the reply. Code verifies every quote and does all identity checks and arithmetic. A human approves every financial action.</span></div>
          </div>
        </div>
      </div>
    </>
  );
}
