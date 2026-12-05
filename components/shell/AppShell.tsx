"use client";
import { useState, type ReactNode } from "react";
import Icon from "../Icon";

export type NavItem = { step: string; label: string; icon: string; section: string; badge?: string };
export type GuideItem = { label: string; done: boolean; href: string };

/**
 * Workspace frame: a left sidebar (account switcher, sections, setup guide, profile) and a top bar with
 * breadcrumbs and the test-data marker. Pages render their own content inside.
 */
export default function AppShell({ vendor, vendors, email, step, nav, crumb, guide, children }: {
  vendor: string; vendors: { key: string; label: string; detail: string }[]; email: string; step: string;
  nav: NavItem[]; crumb: string; guide: GuideItem[]; children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [acct, setAcct] = useState(false);
  const current = vendors.find((v) => v.key === vendor)!;
  const go = async (v: string) => {
    setAcct(false);
    if (v === vendor) return;
    setBusy(true);
    const r = await fetch(`/api/w/${v}/enter`, { method: "POST" });
    if (r.ok) location.href = `/w/${v}`; else setBusy(false);
  };
  const sections = [...new Set(nav.map((n) => n.section))];
  const done = guide.filter((g) => g.done).length;
  const nextGuide = guide.find((g) => !g.done);
  return (
    <div className={`app ${menu ? "menu-open" : ""}`}>
      <aside className="side">
        <div className="side-brand">
          <span className="logo" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5 10 17 19 7" /></svg></span>
          <span>Resolve</span>
          <button className="side-close ghost" aria-label="Close menu" onClick={() => setMenu(false)}><Icon name="x" /></button>
        </div>
        <div className="acct">
          <button className="acct-btn" aria-haspopup="listbox" aria-expanded={acct} disabled={busy} onClick={() => setAcct(!acct)}>
            <span className="acct-mark">{current.label[0]}</span>
            <span className="acct-name"><b>{current.label}</b><small>{current.detail}</small></span>
            {busy ? <span className="spin" /> : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m7 15 5 5 5-5M7 9l5-5 5 5" /></svg>}
          </button>
          {acct && <ul className="acct-menu" role="listbox" aria-label="Vendor account">
            {vendors.map((v) => <li key={v.key}><button role="option" aria-selected={v.key === vendor} onClick={() => go(v.key)}>
              <span className="acct-mark">{v.label[0]}</span><span className="acct-name"><b>{v.label}</b><small>{v.detail}</small></span>{v.key === vendor && <Icon name="check" size={14} />}
            </button></li>)}
          </ul>}
        </div>
        <nav className="side-nav" aria-label="Workspace">
          {sections.map((s) => (
            <div key={s} className="side-sec">
              {s && <div className="side-h">{s}</div>}
              {nav.filter((n) => n.section === s).map((n) => (
                <a key={n.step} href={`/w/${vendor}?step=${n.step}`} className={n.step === step ? "on" : ""} aria-current={n.step === step ? "page" : undefined}>
                  <Icon name={n.icon} size={16} /><span>{n.label}</span>{n.badge && <em>{n.badge}</em>}
                </a>
              ))}
            </div>
          ))}
        </nav>
        {guide.length > 0 && done < guide.length && (
          <div className="guide">
            <div className="guide-h"><b>Setup guide</b><span>{done}/{guide.length}</span></div>
            <div className="meter"><span style={{ width: `${(done / guide.length) * 100}%` }} /></div>
            <ul>{guide.map((g) => <li key={g.label} className={g.done ? "done" : g === nextGuide ? "next" : ""}>
              <a href={g.href}><i>{g.done ? <Icon name="check" size={11} stroke={3} /> : null}</i>{g.label}</a>
            </li>)}</ul>
          </div>
        )}
        <div className="side-user">
          <span className="avatar">{email[0]?.toUpperCase()}</span>
          <span className="side-email" title={email}>{email}</span>
          <button className="ghost" title="Sign out" onClick={async () => { await fetch("/api/judge/logout", { method: "POST" }); location.href = "/"; }}>Sign out</button>
        </div>
      </aside>
      <div className="app-body">
        <header className="topbar">
          <button className="menu-btn ghost" aria-label="Open menu" onClick={() => setMenu(true)}><Icon name="list" /></button>
          <div className="crumbs"><span>{current.label}</span><span className="sep">/</span><b>{crumb}</b></div>
          <span className="testmode" title="Sample records and Stripe test mode. No real money moves.">Test data</span>
        </header>
        <main className="app-main">{children}</main>
      </div>
      {menu && <div className="scrim" onClick={() => setMenu(false)} />}
    </div>
  );
}
