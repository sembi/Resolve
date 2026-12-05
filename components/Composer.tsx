"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "./Icon";

const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9]/g, "").slice(0, 32);

/** Buyer composer: always available; suggestions fill the box, never send on their own. */
export default function Composer({ token, suggestions, seller, disabled }: { token: string; suggestions: string[]; seller: string; disabled?: string }) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sent, setSent] = useState("");
  const idRef = useRef<string>("");
  const ta = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();
  const send = async () => {
    const text = body.trim();
    if (!text || busy) return;
    if (!idRef.current) idRef.current = newId(); // reused on retry: the server keeps one turn per id
    setBusy(true); setErr(""); setSent(text);
    try {
      const r = await fetch(`/api/buyer/${token}/message`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_msg_id: idRef.current, body: text }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      idRef.current = ""; setBody(""); setSent("");
      router.refresh();
    } catch (e) {
      setErr(`${(e as Error).message}. Your message was kept; press Send to retry.`);
      setSent("");
    } finally { setBusy(false); }
  };
  if (disabled) return <div className="status-line">{disabled}</div>;
  return (
    <div className="composer-wrap">
      {/* The thread above is server-rendered; hide its empty state as soon as a message is on its way. */}
      {(busy || sent) && <style>{".thread-empty{display:none}"}</style>}
      {busy && sent && <div className="chat" style={{ marginBottom: 12 }}>
        <div className="msg mine"><div className="msg-meta"><b>You</b></div><div className="msg-body">{sent}</div></div>
        <div className="msg theirs assistant"><div className="msg-meta"><span className="avatar"><Icon name="sparkle" size={12} /></span><b>{seller} Billing Assistant</b></div>
          <div className="msg-body typing"><span className="spin" />Checking your agreement and usage records…</div></div>
      </div>}
      {!!suggestions.length && <div className="suggest">
        {suggestions.map((s) => <button key={s} type="button" className="chip-btn" disabled={busy} onClick={() => { setBody(s); ta.current?.focus(); }}>{s}</button>)}
      </div>}
      <div className="composer">
        <textarea ref={ta} rows={2} value={body} disabled={busy} placeholder="Ask about this bill…" aria-label="Ask about this bill"
          onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button onClick={send} disabled={busy || !body.trim()} aria-label="Send">{busy ? <span className="spin" /> : <Icon name="arrow" size={15} />}Send</button>
      </div>
      {err && <div className="small err" style={{ marginTop: 6 }}>{err}</div>}
    </div>
  );
}
