import "./globals.css";
import type { ReactNode } from "react";

export const metadata = { title: "Resolve | Collections", description: "Proactive collections for lean accounts receivable teams." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
