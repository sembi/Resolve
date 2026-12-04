"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "./Icon";
export default function ReplyBox({ caseId, body = "" }: { caseId: string; subject?: string; body?: string }) {
  const [b, setB] = useState(body); const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  const router = useRouter();
  return (
    <div className="stack">
      <textarea rows={4} value={b} placeholder="Write to the customer. This posts in their conversation as the billing team." onChange={(e) => setB(e.target.value)} />
      <div className="row">
        <button className="secondary" disabled={busy || !b.trim()} onClick={async () => {
          setBusy(true);
          const r = await fetch(`/api/cases/${caseId}/reply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: b }) });
          const j = await r.json(); setBusy(false); setMsg(r.ok ? "Posted" : j.error); if (r.ok) { setB(""); router.refresh(); }
        }}>{busy ? <span className="spin" /> : <Icon name="chat" size={14} />}Post reply</button>
        {msg && <span className="toast">{msg}</span>}
      </div>
    </div>
  );
}
