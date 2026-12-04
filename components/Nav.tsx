"use client";
import { usePathname } from "next/navigation";
import Icon from "./Icon";

const items = [
  { href: "/", label: "Overview", icon: "home", match: (p: string) => p === "/" },
  { href: "/analyst", label: "Disputes", icon: "inbox", match: (p: string) => p.startsWith("/analyst") },
  { href: "/setup", label: "Setup", icon: "settings", match: (p: string) => p.startsWith("/setup") },
];
export default function Nav() {
  const p = usePathname() ?? "/";
  const buyer = p.startsWith("/buyer");
  return (
    <>
      <div className="side-label">{buyer ? "Customer portal" : "Accounts receivable"}</div>
      {buyer
        ? <span className="navlink active"><Icon name="invoice" />Your bill</span>
        : items.map((i) => <a key={i.href} href={i.href} className={`navlink${i.match(p) ? " active" : ""}`}><Icon name={i.icon} />{i.label}</a>)}
    </>
  );
}
