"use client";
import { useState } from "react";

/** Account switcher (top left) and sign-out. Switching keeps both vendors' conversations and progress. */
export default function TopBar({ vendor, email, vendors }: { vendor: string; email: string; vendors: { key: string; label: string }[] }) {
  const [busy, setBusy] = useState(false);
  const go = async (v: string) => {
    if (v === vendor) return;
    setBusy(true);
    const r = await fetch(`/api/w/${v}/enter`, { method: "POST" });
    if (r.ok) location.href = `/w/${v}`; else setBusy(false);
  };
  return (
    <header className="jbar">
      <label className="switcher">
        <span className="seller-mark">{vendors.find((v) => v.key === vendor)?.label[0]}</span>
        <select aria-label="Vendor account" value={vendor} disabled={busy} onChange={(e) => go(e.target.value)}>
          {vendors.map((v) => <option key={v.key} value={v.key}>{v.label} · Resolve</option>)}
        </select>
      </label>
      <span className="row small muted">{email}
        <button className="secondary" onClick={async () => { await fetch("/api/judge/logout", { method: "POST" }); location.href = "/"; }}>Sign out</button>
      </span>
    </header>
  );
}
