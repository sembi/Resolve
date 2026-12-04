"use client";
import { useState } from "react";
import Icon from "./Icon";

export default function BuyerAsk({ token, scripted }: { token: string; scripted: string }) {
  const [subject, setSubject] = useState(""); const [body, setBody] = useState(""); const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  const send = async (payload: unknown) => {
    setBusy(true); setMsg("");
    const r = await fetch(`/api/buyer/${token}/question`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const j = await r.json(); setBusy(false);
    if (!r.ok) setMsg(j.error); else { setMsg(j.duplicate ? "Already received." : "Sent. The AR team is reviewing your bill."); setTimeout(() => location.reload(), 800); }
  };
  return (
    <div className="stack">
      {scripted && <div className="callout">
        <span className="ci"><Icon name="sparkle" size={18} /></span>
        <div><p style={{ marginBottom: 6 }}><b>Demo shortcut</b> — send the customer&apos;s recorded question:</p>
          <p className="small" style={{ fontStyle: "italic" }}>“{scripted}”</p>
          <button disabled={busy} onClick={() => send({ useFixture: true })}>{busy && <span className="spin" />}Send this question</button></div>
      </div>}
      <input placeholder="Subject (optional)" value={subject} onChange={(e) => setSubject(e.target.value)} />
      <textarea rows={3} placeholder="Or write your own question about this bill…" value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="row">
        <button className="secondary" disabled={busy || !body.trim()} onClick={() => send({ subject, body })}><Icon name="chat" size={14} />Ask about this bill</button>
        {msg && <span className="toast">{msg}</span>}
      </div>
    </div>
  );
}
