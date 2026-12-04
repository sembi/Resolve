"use client";
import { useState } from "react";

export default function Action({ url, body, label, confirm: confirmText, secondary, redirectKey }: { url: string; body?: unknown; label: string; confirm?: string; secondary?: boolean; redirectKey?: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  return (
    <span className="row" style={{ display: "inline-flex" }}>
      <button className={secondary ? "secondary" : ""} disabled={busy} onClick={async () => {
        if (confirmText && !confirm(confirmText)) return;
        setBusy(true); setMsg("");
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
        const j = await r.json().catch(() => ({}));
        setBusy(false);
        if (!r.ok) { setMsg(j.error ?? `HTTP ${r.status}`); return; }
        if (redirectKey && j[redirectKey]) { location.href = `/analyst/cases/${j[redirectKey]}`; return; }
        if (j.duplicate) setMsg(j.message ?? "Already delivered — no change");
        else if (j.replay) setMsg("Already approved for this revision — no new action taken");
        setTimeout(() => location.reload(), j.duplicate || j.replay ? 1500 : 0);
      }}>{busy ? "Working…" : label}</button>
      {msg && <span className="small muted">{msg}</span>}
    </span>
  );
}
