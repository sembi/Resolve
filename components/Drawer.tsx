"use client";
import { useEffect, useState, type ReactNode } from "react";
import Icon from "./Icon";

/** A button that opens a right-side panel. Content is rendered on the server and shown on demand. */
export default function Drawer({ label, title, icon, children }: { label: string; title: ReactNode; icon?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", k);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = ""; };
  }, [open]);
  return (
    <>
      <button type="button" className="secondary block" onClick={() => setOpen(true)}>{icon && <Icon name={icon} size={14} />}{label}</button>
      <div className={`drawer-scrim${open ? " open" : ""}`} onClick={() => setOpen(false)} aria-hidden={!open} />
      <aside className={`drawer${open ? " open" : ""}`} aria-hidden={!open} role="dialog" aria-label={typeof title === "string" ? title : label}>
        <div className="drawer-h"><h2>{title}</h2><button type="button" className="ghost" onClick={() => setOpen(false)} aria-label="Close"><Icon name="x" size={16} /></button></div>
        <div className="drawer-b">{open ? children : null}</div>
      </aside>
    </>
  );
}
