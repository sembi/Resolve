import {hasConnector} from "@/lib/collections/connections";
import { notFound, redirect } from "next/navigation";
import Worklist from "@/components/collections/Worklist";
import { fulfillPack } from "@/lib/collections/billing";
import AppShell, { type NavItem } from "@/components/shell/AppShell";
import Connect, { type ConnectorView } from "@/components/judge/Connect";
import WhyThisAnswer from "@/components/judge/WhyThisAnswer";
import SandboxPanel from "@/components/judge/SandboxPanel";
import LearnStep from "@/components/judge/LearnStep";
import CompareStep from "@/components/judge/CompareStep";
import CaseView from "@/components/CaseView";
import Icon from "@/components/Icon";
import StripeActivity from "@/components/StripeActivity";
import { stripeActivity } from "@/lib/stripe/activity";
import { currentJudge, isVendor, VENDORS } from "@/lib/judges";
import { CONNECTORS, ensureWorkspace, isStep, linkedNames, workspaceHome, primaryCase, setStep, STEPS, type Step } from "@/lib/workspaces";
import { turnsFor } from "@/lib/assistant/turn";
import { approvalsFor, getCase, latestResult } from "@/lib/cases";
import { sandboxAvailable } from "@/lib/stripe/pool";
import { q } from "@/lib/db/pool";
import { findings } from "@/lib/experiment";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const STEP_LABEL: Record<Step, string> = { connect: "Integrations", graph: "Customers", collect: "Collections", buyer: "Customer portal", ar: "Disputes", learn: "Learned context", compare: "Model evaluation" };
const STEP_ICON: Record<Step, string> = { connect: "link", graph: "users", collect: "inbox", buyer: "external", ar: "alert", learn: "sparkle", compare: "flask" };
const STEP_SECTION: Record<Step, string> = { collect: "", ar: "", graph: "", buyer: "", learn: "Intelligence", compare: "Intelligence", connect: "Workspace" };
const NAV_ORDER: Step[] = ["collect", "ar", "graph", "buyer", "learn", "compare", "connect"];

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
  const steps = NAV_ORDER.filter((s) => STEPS.includes(s) && (vendor === "relaydesk" || (s !== "learn" && s !== "compare")));
  const [pcLatest, pcApprovals] = await Promise.all([latestResult(pc.id), approvalsFor(pc.id)]);
  const applied = pcApprovals.some((a) => ["applied", "simulated_applied"].includes(a.status));
  const awaiting = !!pcLatest?.result.question && !applied && pc.status !== "resolved";
  const nav: NavItem[] = steps.map((s) => ({ step: s, label: STEP_LABEL[s], icon: STEP_ICON[s], section: STEP_SECTION[s], badge: s === "ar" && awaiting ? "1" : undefined }));
  const allConnected = CONNECTORS[vendor].every((c) => ws.connections[c.key]);
  const guide = [
    { label: "Connect your sources", done: allConnected, href: `/w/${vendor}?step=connect` },
    { label: `Ask as ${v.buyer}`, done: !!pcLatest?.result.question, href: `/buyer/${pc.token}` },
    { label: vendor === "relaydesk" ? "Approve the credit" : "Approve the correction", done: applied, href: `/w/${vendor}?step=ar` },
    ...(vendor === "relaydesk" ? [{ label: "Collect the payment", done: pc.status === "resolved", href: `/buyer/${pc.token}` }] : []),
  ];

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
        <div className="page-head">
          <div><h1>Customer portal</h1><p>Each customer gets a private link to their bill. Questions are answered by the billing assistant from your verified records.</p></div>
        </div>
        <section className="card portal-preview">
          <div className="pp-main">
            <span className="acct-mark lg">{v.buyer[0]}</span>
            <div>
              <div className="tiny muted">{vendor === "relaydesk" ? "Issued invoice" : "Upcoming bill · preview"}</div>
              <h2>{v.buyer}</h2>
              <div className="small muted"><span className="mono">{v.invoice_ref}</span> · {vendor === "relaydesk" ? "November usage · $12,000.00" : "Linen service · $3,000.00 estimated"}</div>
            </div>
          </div>
          <div className="pp-side">
            <a className="btn" href={`/buyer/${pc.token}`}><Icon name="external" size={14} />Open as {v.buyer}</a>
            <a className="btn secondary" href={`/w/${vendor}?step=ar`}>Review as {v.title} AR</a>
          </div>
          <p className="pp-foot tiny muted">You act as {v.buyer}&rsquo;s accounts-payable team. Questions can also arrive by Slack or email; this workspace uses the portal.</p>
        </section>
        <section className="card"><div className="card-h"><div><h2>Conversation log</h2><p>Internal. The buyer sees only the reply and buyer-safe evidence.</p></div></div>
          <div className="card-b"><WhyThisAnswer turns={turns} replays={Object.fromEntries(rep.map((r) => [Number(r.turn), Number(r.n)]))} /></div></section>
      </div>
    );
  } else if (step === "ar") {
    const c = await getCase(pc.id);
    const latest = await latestResult(pc.id);
    const activity = vendor === "relaydesk" ? <StripeActivity a={await stripeActivity(pc.id)} /> : null;
    body = <CaseView id={pc.id} decisionFirst back={{ href: `/w/${vendor}?step=collect`, label: "Collections worklist" }} after={activity}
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
    <AppShell vendor={vendor} email={judge.email} step={step} nav={nav} crumb={STEP_LABEL[step]} guide={guide}
      vendors={[{ key: "relaydesk", label: "Relaydesk", detail: "Usage billing · issued invoices" }, { key: "tideway", label: "Tideway Linen", detail: "Preview a service bill" }]}>
      {body}
    </AppShell>
  );
}
