import {hasConnector} from "@/lib/collections/connections";
import { notFound, redirect } from "next/navigation";
import Worklist from "@/components/collections/Worklist";
import { fulfillPack } from "@/lib/collections/billing";
import TopBar from "@/components/judge/TopBar";
import Connect, { type ConnectorView } from "@/components/judge/Connect";
import WhyThisAnswer from "@/components/judge/WhyThisAnswer";
import SandboxPanel from "@/components/judge/SandboxPanel";
import LearnStep from "@/components/judge/LearnStep";
import CompareStep from "@/components/judge/CompareStep";
import CaseView from "@/components/CaseView";
import { currentJudge, isVendor, VENDORS } from "@/lib/judges";
import { CONNECTORS, ensureWorkspace, isStep, linkedNames, workspaceHome, primaryCase, setStep, STEPS, type Step } from "@/lib/workspaces";
import { turnsFor } from "@/lib/assistant/turn";
import { getCase, latestResult } from "@/lib/cases";
import { sandboxAvailable } from "@/lib/stripe/pool";
import { q } from "@/lib/db/pool";
import { findings } from "@/lib/experiment";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const STEP_LABEL: Record<Step, string> = { connect: "Connections", graph:"Customer graph", collect: "Collections", buyer: "Buyer invoice", ar: "Review as AR", learn: "Reviewed context", compare: "Compare models" };

export default async function Workspace({ params, searchParams }: { params: Promise<{ vendor: string }>; searchParams: Promise<{ step?: string; purchase?: string }> }) {
  const { vendor } = await params;
  if (!isVendor(vendor)) notFound();
  const judge = await currentJudge().catch(() => null);
  if (!judge) redirect("/");
  const { ws } = await ensureWorkspace(judge, vendor);
  const sp = await searchParams;
  if (!isStep(sp.step)) redirect(`/w/${vendor}?step=${workspaceHome(ws)}`);
  const step: Step = sp.step;
  if (step !== ws.last_step) await setStep(ws.id, step);
  const v = VENDORS[vendor];
  const pc = (await primaryCase(ws.id))!;
  const steps = STEPS.filter((s) => vendor === "relaydesk" || (s !== "learn" && s !== "compare"));

  let body: React.ReactNode = null;
  if (step === "connect" || step === "graph") {
    const avail = vendor === "relaydesk" ? await sandboxAvailable().catch(() => ({ ok: false })) : null;
    const identityReady=(vendor==="relaydesk"?["stripe","erp","contract"]:["stripe","customer","contract","dispatch"]).every(key=>ws.connections[key]);
    const match=identityReady?await linkedNames(vendor,pc.id,ws):null;
    const views: ConnectorView[] = await Promise.all(CONNECTORS[vendor].map(async (c) => {
      const connected = hasConnector(ws.connections,c.key);
      const scoped=["product","dispatch","scans","receipts"].includes(c.key);
      const mayPreview=connected && (!scoped || !!match?.covers);
      const note = c.key === "stripe" && vendor === "relaydesk"
        ? (pc.stripe_binding ? "Stripe sandbox: your own test-mode invoice is attached to this conversation." : pc.mode !== "live" ? "Sample data for this run: card payment is unavailable." : avail?.ok ? "Stripe sandbox: your private test invoice is reserved or being prepared; it is attached when you review as AR. The records below are the fixture copy." : "Practice the correction with sample data. Card payment is unavailable for this run.")
        : undefined;
      return { key: c.key, label: c.label, system: c.system, description: c.description, connected, note, counts: step==="connect" && mayPreview && c.counts ? await c.counts() : [], examples: step==="connect" && mayPreview ? await c.examples() : [] };
    }));
    // "UK workspace counted · Irish workspace excluded under a separate agreement", from the case's own identity check.
    const idr = step === "graph" ? (await latestResult(pc.id))?.result.identity : undefined;
    const scope = idr?.status === "verified" && idr.scope ? { counted: idr.scope.label, excluded: idr.candidates.filter((x) => x.verdict === "excluded").map((x) => x.label) } : null;
    body = <Connect vendor={vendor} connectors={views} graph={step==="graph"} linked={step==="graph"?match:null} scope={scope} nextHref={`/w/${vendor}?step=collect`} />;
  } else if (step === "collect") {
    let message: string | undefined;
    if (sp.purchase) {
      try { await fulfillPack(sp.purchase, ws.id); message = "Stripe verified the pack purchase. Your credits are available."; }
      catch { message = "Purchase could not yet be verified. Refresh to check again."; }
    }
    body = <Worklist ws={ws} caseId={pc.id} token={pc.token} purchaseMessage={message} />;
  } else if (step === "buyer") {
    const turns = await turnsFor(pc.id);
    const rep = await q<{ turn: string; n: string }>("SELECT detail->>'turn' turn, count(*) n FROM audit_log WHERE case_id=$1 AND action='assistant_replay' GROUP BY 1", [pc.id]);
    body = (
      <div className="stack">
        <section className="card"><div className="card-b stack">
          <h2>You&rsquo;re {v.buyer}&rsquo;s accounts-payable team</h2>
          <p className="small muted">{vendor === "relaydesk" ? "North Quay sees an issued November bill of $12,000 from Relaydesk." : "Harborlight sees an upcoming $3,000 linen bill from Tideway before it is issued."} Ask anything. The vendor&rsquo;s billing assistant replies automatically to your first question and to follow-ups. One suggested prompt at a time fills the box; you can edit it before sending.</p>
          <p className="tiny muted">Questions can also arrive by Slack or email; this demo uses the buyer portal.</p>
          <div className="row"><a className="btn btn-lg" href={`/buyer/${pc.token}`}>Open buyer invoice →</a><a className="btn secondary" href={`/w/${vendor}?step=ar`}>Review as {v.title} AR</a></div>
        </div></section>
        <section className="card"><div className="card-h"><div><h2>Why this answer?</h2><p>Private to you. The buyer sees only the reply and buyer-safe evidence.</p></div></div>
          <div className="card-b"><WhyThisAnswer turns={turns} replays={Object.fromEntries(rep.map((r) => [Number(r.turn), Number(r.n)]))} /></div></section>
      </div>
    );
  } else if (step === "ar") {
    const c = await getCase(pc.id);
    const latest = await latestResult(pc.id);
    body = <CaseView id={pc.id} decisionFirst back={{ href: `/w/${vendor}?step=collect`, label: "Collections worklist" }}
      extra={<>
        <SandboxPanel caseId={pc.id} bound={!!c?.stripe_binding} mode={c?.mode ?? "simulation"} invoiceNumber={latest?.result.invoice.stripe?.number} />
        {vendor === "relaydesk" && (await findings(ws.id)).slice(0, 1).map((f) => (
          <section key={f.id} className="card"><div className="card-b small">
            <div className="tiny muted">Reviewed context in this workspace (Learn step) · {f.status}</div>
            <div className="fedge"><span className="fnode">{f.connector} {f.version}</span><span className="farrow">→</span><span className="fnode">final closer comes from the original help-desk audit</span></div>
            <div className="tiny muted">Reviewer {f.reviewer} · source <span className="mono">closure.connectors:{f.connector}@{f.version}</span> · origin {f.origin} · <a href={`/w/${vendor}?step=learn`}>open</a></div>
          </div></section>
        ))}
      </>} />;
  } else if (step === "learn") {
    body = <LearnStep wsId={ws.id} vendor={vendor} />;
  } else {
    body = <CompareStep wsId={ws.id} caseId={pc.id} vendor={vendor} />;
  }

  return (
    <div className="judge">
      <TopBar vendor={vendor} email={judge.email} vendors={[{ key: "relaydesk", label: "Relaydesk" }, { key: "tideway", label: "Tideway Linen · preview a service bill" }]} />
      <nav className="jsteps" aria-label="Demo steps">
        {steps.map((s, i) => <a key={s} href={`/w/${vendor}?step=${s}`} className={s === step ? "on" : ""} aria-current={s === step ? "step" : undefined}><span>{i + 1}</span>{STEP_LABEL[s]}</a>)}
      </nav>
      <main className="jmain">{body}</main>
    </div>
  );
}
