"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Pool = { ready: number; preparing: number; claimed: number; failed: number; stripe_configured: boolean };

/** Claims this judge's own sandbox invoice when AR opens (atomic, idempotent). Shows the real status otherwise. */
export default function SandboxPanel({ caseId, bound, mode, invoiceNumber }: { caseId: string; bound: boolean; mode: string; invoiceNumber?: string | null }) {
  const router = useRouter();
  const [state, setState] = useState<{ busy: boolean; reason?: string; pool?: Pool; err?: string }>({ busy: !bound && mode === "live" });
  const tried = useRef(false);
  useEffect(() => {
    if (bound || mode !== "live" || tried.current) return;
    tried.current = true;
    (async () => {
      const r = await fetch(`/api/cases/${caseId}/claim`, { method: "POST" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setState({ busy: false, err: j.error ?? `HTTP ${r.status}` }); return; }
      if (j.binding) { router.refresh(); return; }
      setState({ busy: false, reason: j.reason, pool: j.pool });
    })();
  }, [bound, mode, caseId, router]);
  if (mode !== "live") return <div className="status-line"><span className="pill p-sim dot">Simulated</span> This bill is simulated. Approval records a simulated credit; nothing is written to Stripe.</div>;
  if (bound) return <div className="status-line"><span className="pill p-live dot">Stripe sandbox</span> Your own test-mode invoice{invoiceNumber ? <> <span className="mono">{invoiceNumber}</span></> : null} is bound to this conversation. Approval writes one credit note to it.</div>;
  if (state.busy) return <div className="status-line"><span className="spin" /> Reserving your own Stripe sandbox invoice…</div>;
  return (
    <div className="callout warn"><span className="ci">!</span><div>
      <b>No Stripe sandbox invoice is available for your workspace right now</b>
      <p className="small">{state.err ?? state.reason}{state.pool ? ` · pool: ${state.pool.ready} ready, ${state.pool.preparing} preparing, ${state.pool.claimed} in use${state.pool.stripe_configured ? "" : " · Stripe test keys are not configured on this deployment"}` : ""}.</p>
      <div className="row">
        <button className="secondary" onClick={() => { tried.current = false; setState({ busy: true }); router.refresh(); location.reload(); }}>Check again</button>
        <button onClick={async () => { const r = await fetch(`/api/cases/${caseId}/simulated`, { method: "POST" }); if (r.ok) router.refresh(); else setState({ ...state, err: (await r.json().catch(() => ({}))).error }); }}>Continue simulated</button>
      </div>
      <p className="tiny muted">Continuing simulated marks every amount in this conversation as simulated. No Stripe objects are created.</p>
    </div></div>
  );
}
