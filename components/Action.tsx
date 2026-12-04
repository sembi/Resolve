"use client";
import { useState } from "react";

export default function Action({ url, body, label, confirm: confirmText, secondary, variant, size, redirectKey, block }: {
  url: string; body?: unknown; label: string; confirm?: string; secondary?: boolean; variant?: "primary" | "secondary" | "danger" | "ghost"; size?: "lg"; redirectKey?: string; block?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const v = variant ?? (secondary ? "secondary" : "primary");
  return (
    <span className="row" style={{ display: block ? "flex" : "inline-flex", gap: 8 }}>
      <button className={`${v === "primary" ? "" : v} ${size ?? ""} ${block ? "block" : ""}`} disabled={busy} onClick={async () => {
        if (confirmText && !confirm(confirmText)) return;
        setBusy(true); setMsg(null);
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
        const j = await r.json().catch(() => ({}));
        setBusy(false);
        if (!r.ok) { setMsg({ text: j.error ?? `HTTP ${r.status}`, bad: true }); return; }
        if (redirectKey && j[redirectKey]) { location.href = `/analyst/cases/${j[redirectKey]}`; return; }
        if (j.duplicate) setMsg({ text: j.message ?? "Already delivered — nothing changed" });
        else if (j.replay) setMsg({ text: "Already approved for this revision — no new action taken" });
        else setMsg({ text: "Done" });
        setTimeout(() => location.reload(), j.duplicate || j.replay ? 1800 : 300);
      }}>{busy && <span className="spin" />}{busy ? "Working…" : label}</button>
      {msg && <span className={`toast${msg.bad ? " bad" : ""}`}>{msg.text}</span>}
    </span>
  );
}
