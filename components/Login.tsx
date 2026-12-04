"use client";
import { useState } from "react";
import Icon from "./Icon";

export default function Login({ next, title = "Sign in as the AR analyst" }: { next?: string; title?: string }) {
  const [secret, setSecret] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="card login">
      <div className="card-b" style={{ padding: 28 }}>
        <div className="brand-mark" style={{ width: 40, height: 40, borderRadius: 10, marginBottom: 14 }}><Icon name="shield" size={20} /></div>
        <h2 style={{ fontSize: 20 }}>{title}</h2>
        <p className="muted small">Use the operator secret (<code>DEMO_ADMIN_SECRET</code>) configured in Vercel. Your session expires after 8 hours.</p>
        <form onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setErr("");
          const r = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secret }) });
          const j = await r.json(); setBusy(false);
          if (!r.ok) setErr(j.error ?? "Login failed"); else location.href = next ?? location.pathname;
        }}>
          <label className="field">Operator secret<input type="password" autoComplete="current-password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="••••••••••••" /></label>
          <button className="lg block" style={{ marginTop: 14 }} disabled={busy || !secret}>{busy && <span className="spin" />}Sign in</button>
          {err && <p className="err small" style={{ marginTop: 10 }}>{err}</p>}
        </form>
      </div>
    </div>
  );
}
