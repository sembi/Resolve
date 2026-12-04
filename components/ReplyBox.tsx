"use client";
import { useState } from "react";
export default function ReplyBox({ caseId, subject, body }: { caseId: string; subject: string; body: string }) {
  const [s, setS] = useState(subject); const [b, setB] = useState(body); const [msg, setMsg] = useState("");
  return (
    <div>
      <input value={s} onChange={(e) => setS(e.target.value)} />
      <textarea rows={9} value={b} onChange={(e) => setB(e.target.value)} style={{ marginTop: 6 }} />
      <div className="row" style={{ marginTop: 6 }}>
        <button onClick={async () => {
          const r = await fetch(`/api/cases/${caseId}/reply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subject: s, body: b }) });
          const j = await r.json(); setMsg(r.ok ? "Sent to buyer thread" : j.error); if (r.ok) setTimeout(() => location.reload(), 600);
        }}>Send to buyer</button>
        {msg && <span className="small muted">{msg}</span>}
      </div>
    </div>
  );
}
