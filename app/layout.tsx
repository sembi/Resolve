import "./globals.css";
import type { ReactNode } from "react";

export const metadata = { title: "Stripe Resolve", description: "Resolve more usage-billing disputes with the same AR team." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <span className="brand">Stripe Resolve</span>
          <nav>
            <a href="/analyst">AR queue</a>
            <a href="/setup">Setup</a>
          </nav>
          <span className="muted small" style={{ marginLeft: "auto" }}>Synthetic hackathon data · Stripe test mode only</span>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
