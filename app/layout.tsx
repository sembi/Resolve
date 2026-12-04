import "./globals.css";
import type { ReactNode } from "react";
import Nav from "@/components/Nav";
import Icon from "@/components/Icon";

export const metadata = { title: "Stripe Resolve", description: "Resolve more usage-billing disputes with the same AR team." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="testmode">TEST MODE <span>· Synthetic hackathon data · Stripe sandbox only — no real money moves</span></div>
        <div className="shell">
          <aside className="side">
            <a href="/" className="brand"><span className="brand-mark"><Icon name="shield" size={16} /></span><span>Resolve<small>for Stripe Billing</small></span></a>
            <Nav />
            <div className="side-foot">Built for the Make It Count hackathon. Every figure is traceable to a source record.</div>
          </aside>
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
}
