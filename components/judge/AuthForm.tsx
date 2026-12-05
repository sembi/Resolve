"use client";
import { useState } from "react";

/** Create account / Sign in for a private judge workspace. */
export default function AuthForm({ needsCode, loginOnly=false, initialEmail="", enrollment=false }: { needsCode:boolean; loginOnly?:boolean; initialEmail?:string; enrollment?:boolean }) {
  const [mode, setMode] = useState<"signup" | "login">(loginOnly?"login":"signup");
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await fetch(`/api/judge/${mode}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, code }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      if (enrollment) {
        const response=await fetch("/api/enroll/claim",{method:"POST"}); const claim=await response.json();
        if(!response.ok)throw Error(claim.error);
        const entered=await fetch("/api/w/"+claim.vendor+"/enter",{method:"POST"}); if(!entered.ok) throw Error("Could not open the workspace. Sign in to retry.");
        location.href="/w/"+claim.vendor+"?step=connect"; return;
      }
      location.href = j.last_vendor ? `/w/${j.last_vendor}` : "/start";
    } catch (e2) { setErr((e2 as Error).message); setBusy(false); }
  };
  return (
    <form className="card auth" onSubmit={submit}>
      <div className="tabs-inline" role="tablist">
        {!loginOnly && <button type="button" role="tab" aria-selected={mode === "signup"} className={mode === "signup" ? "on" : ""} onClick={() => setMode("signup")}>Create account</button>}
        <button type="button" role="tab" aria-selected={mode === "login"} className={mode === "login" ? "on" : ""} onClick={() => setMode("login")}>Sign in</button>
      </div>
      <div className="card-b stack">
        <label className="field"><span>Email</span><input readOnly={enrollment} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="field"><span>Password</span><input type="password" autoComplete={mode === "signup" ? "new-password" : "current-password"} required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />{mode === "signup" && <small className="muted">At least 8 characters. Used only for this demo.</small>}</label>
        {mode === "signup" && needsCode && <label className="field"><span>Access code</span><input value={code} onChange={(e) => setCode(e.target.value)} required /><small className="muted">From the organizer.</small></label>}
        {err && <p className="err small">{err}</p>}
        <button type="submit" className="btn-lg" disabled={busy}>{busy ? <span className="spin" /> : null}{mode === "signup" ? "Create my demo workspace" : "Sign in"}</button>
        <p className="tiny muted">Your workspace is private: your conversations, approvals and saved findings are visible only to you.</p>
      </div>
    </form>
  );
}
