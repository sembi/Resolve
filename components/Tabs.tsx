"use client";
import { Children, useEffect, useState, type ReactNode } from "react";

/** Lightweight tabs: all panels render on the server; the client only toggles visibility. Deep-linkable via #tab-id. */
export default function Tabs({ tabs, children }: { tabs: { id: string; label: string; count?: number | string }[]; children: ReactNode }) {
  const [active, setActive] = useState(tabs[0]?.id);
  useEffect(() => {
    const h = location.hash.slice(1);
    if (tabs.some((t) => t.id === h)) setActive(h);
  }, [tabs]);
  const panels = Children.toArray(children);
  return (
    <>
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={active === t.id} onClick={() => { setActive(t.id); history.replaceState(null, "", `#${t.id}`); }}>
            {t.label}{t.count != null && t.count !== "" && <span className="count">{t.count}</span>}
          </button>
        ))}
      </div>
      {panels.map((p, i) => <div key={tabs[i]?.id ?? i} role="tabpanel" hidden={tabs[i]?.id !== active}>{p}</div>)}
    </>
  );
}
