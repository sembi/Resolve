"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type S = { state: "checking" | "preparing" | "unavailable" | "error"; progress?: { step: number; of: number } | null; err?: string };
export const SAMPLE_COPY = "Practice the correction with sample data. Card payment is unavailable for this run.";

/**
 * Reserves this judge's own sandbox invoice. If none is ready, the claim route prepares one in bounded steps; this
 * panel polls it (every 5 s, up to ~8 minutes) and refreshes once the invoice is bound. No pool diagnostics here.
 */
export default function SandboxPanel({ caseId, bound, mode, invoiceNumber }: { caseId: string; bound: boolean; mode: string; invoiceNumber?: string | null }) {
  const router = useRouter();
  const [s, setS] = useState<S>({ state: "checking" });
  const polls = useRef(0);
  useEffect(() => {
    if (bound || mode !== "live") return;
    let stop = false; let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      polls.current += 1;
      try {
        const r = await fetch(`/api/cases/${caseId}/claim`, { method: "POST" });
        const j = await r.json().catch(() => ({}));
        if (stop) return;
        if (!r.ok) { setS({ state: "error", err: j.error ?? `HTTP ${r.status}` }); return; }
        if (j.bound) { router.refresh(); return; }
        if (j.state === "preparing" && polls.current < 100) { setS({ state: "preparing", progress: j.progress }); timer = setTimeout(tick, 5000); return; }
        setS({ state: "unavailable" });
      } catch (e) { if (!stop) { setS({ state: "preparing" }); timer = setTimeout(tick, 8000); void e; } }
    };
    tick();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [bound, mode, caseId, router]);

  const simulated = async () => {
    const r = await fetch(`/api/cases/${caseId}/simulated`, { method: "POST" });
    if (r.ok) router.refresh(); else setS({ state: "error", err: (await r.json().catch(() => ({}))).error });
  };
  if (mode !== "live") return <div className="status-line"><span className="pill p-sim dot">Simulated</span> Sample data: approval records a simulated credit and card payment is unavailable for this run. Nothing is written to Stripe.</div>;
  if (bound) return <div className="status-line"><span className="pill p-live dot">Stripe sandbox</span> Your own test-mode invoice{invoiceNumber ? <> <span className="mono">{invoiceNumber}</span></> : null} is attached to this conversation. Approval writes one credit note to it; the buyer can then pay the rest by test card.</div>;
  if (s.state === "checking") return <div className="status-line"><span className="spin" /> Reserving your private Stripe test invoice…</div>;
  if (s.state === "preparing") return (
    <div className="callout"><span className="ci">i</span><div>
      <b><span className="spin" /> Preparing your private Stripe test invoice{ s.progress ? ` · step ${s.progress.step} of ${s.progress.of}` : ""}</b>
      <p className="small">Stripe is metering 6,000 ticket events and closing the billing period on a test clock. This usually takes 2–5 minutes; you can keep reading the case meanwhile.</p>
      <div className="row"><button className="secondary" onClick={simulated}>Use sample data instead</button></div>
      <p className="tiny muted">{SAMPLE_COPY}</p>
    </div></div>
  );
  return (
    <div className="callout warn"><span className="ci">!</span><div>
      <b>A private Stripe test invoice isn&rsquo;t available for this run</b>
      <p className="small">{s.err ? `${s.err}. ` : ""}{SAMPLE_COPY}</p>
      <div className="row">
        <button onClick={simulated}>Practice with sample data</button>
        <button className="secondary" onClick={() => location.reload()}>Check again</button>
      </div>
    </div></div>
  );
}
