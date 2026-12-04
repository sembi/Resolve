"use client";
import { usePathname } from "next/navigation";
import Icon from "./Icon";

const items = [
  { href: "/inbox", label: "Inbox", icon: "inbox", match: (p: string) => p.startsWith("/inbox") || p.startsWith("/analyst") },
  { href: "/presenter", label: "Presenter tools", icon: "settings", match: (p: string) => p.startsWith("/presenter") },
];
export default function Nav() {
  const p = usePathname() ?? "/";
  return (
    <>
      <div className="side-label">Billing team</div>
      {items.map((i) => <a key={i.href} href={i.href} className={`navlink${i.match(p) ? " active" : ""}`}><Icon name={i.icon} />{i.label}</a>)}
    </>
  );
}
