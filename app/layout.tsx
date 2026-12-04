import "./globals.css";
import type { ReactNode } from "react";

export const metadata = { title: "Stripe Resolve", description: "Resolve more usage-billing disputes with the same AR team." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
