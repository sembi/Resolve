"use client";
import { useState } from "react";

const CARDS = [
  { vendor: "relaydesk", name: "Relaydesk", line: "$2 per AI-resolved support ticket", body: "Review overdue accounts, reconcile a transfer and investigate North Quay’s $12,000 usage bill.", recommended: true },
  { vendor: "tideway", name: "Tideway Linen", line: "$25 per signed clean delivery", body: "A hotel questions an upcoming $3,000 bill before it is issued. Simulated end to end.", recommended: false },
];

export default function VendorCards({ sandbox }: { sandbox: boolean }) {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const enter = async (v: string) => {
    setBusy(v); setErr("");
    const r = await fetch(`/api/w/${v}/enter`, { method: "POST" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(j.error ?? `HTTP ${r.status}`); setBusy(""); return; }
    location.href = `/w/${v}`;
  };
  return (
    <>
      <div className="vendor-cards">
        {CARDS.map((c) => (
          <button key={c.vendor} className={`card vendor-card${c.recommended ? " rec" : ""}`} onClick={() => enter(c.vendor)} disabled={!!busy}>
            {c.recommended && <span className="pill p-info">Recommended</span>}
            <span className="seller-mark">{c.name[0]}</span>
            <b>{c.name} — {c.line}</b>
            <span className="small muted">{c.body}{c.vendor === "relaydesk" ? (sandbox ? " Ends with a credit note on your own Stripe test invoice and a test-card payment." : " Practice the correction with sample data. Card payment is unavailable for this run.") : ""}</span>
            <span className="vendor-go">{busy === c.vendor ? <span className="spin" /> : "Enter →"}</span>
          </button>
        ))}
      </div>
      {err && <p className="err small">{err}</p>}
    </>
  );
}
