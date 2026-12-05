import type { ReactNode } from "react";
import Nav from "@/components/Nav";
import Icon from "@/components/Icon";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return (
    <div className="shell">
      <aside className="side">
        <a href="/inbox" className="brand"><span className="brand-mark"><Icon name="shield" size={16} /></span><span>Resolve<small>Accounts receivable</small></span></a>
        <Nav />
        <div className="side-foot"><span className="pill p-warn dot">Test mode</span></div>
      </aside>
      <main>{children}</main>
    </div>
  );
}
