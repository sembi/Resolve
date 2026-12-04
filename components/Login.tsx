"use client";
import { useState } from "react";

export default function Login({ next }: { next?: string }) {
  const [secret, setSecret] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="panel" style={{ maxWidth: 420 }}>
      <h2>Operator sign-in</h2>
      <p className="muted small">Enter the DEMO_ADMIN_SECRET configured in Vercel. Sessions expire after 8 hours.</p>
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr("");
        const r = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secret }) });
        const j = await r.json(); setBusy(false);
        if (!r.ok) setErr(j.error ?? "Login failed"); else location.href = next ?? location.pathname;
      }}>
        <input type="password" autoComplete="current-password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Operator secret" />
        <div className="row" style={{ marginTop: 10 }}><button disabled={busy || !secret}>Sign in</button>{err && <span className="err">{err}</span>}</div>
      </form>
    </div>
  );
}
