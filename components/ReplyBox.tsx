"use client";
import { useState } from "react";
import Icon from "./Icon";
export default function ReplyBox({ caseId, subject, body }: { caseId: string; subject: string; body: string }) {
  const [s, setS] = useState(subject); const [b, setB] = useState(body); const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  return (
    <div className="stack">
      <label className="field">Subject<input value={s} onChange={(e) => setS(e.target.value)} /></label>
      <label className="field">Message<textarea rows={10} value={b} onChange={(e) => setB(e.target.value)} /></label>
      <div className="row">
        <button disabled={busy} onClick={async () => {
          setBusy(true);
          const r = await fetch(`/api/cases/${caseId}/reply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subject: s, body: b }) });
          const j = await r.json(); setBusy(false); setMsg(r.ok ? "Sent to the buyer's thread" : j.error); if (r.ok) setTimeout(() => location.reload(), 600);
        }}>{busy ? <span className="spin" /> : <Icon name="chat" size={14} />}Send to buyer</button>
        {msg && <span className="toast">{msg}</span>}
      </div>
    </div>
  );
}
