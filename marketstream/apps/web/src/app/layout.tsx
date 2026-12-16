import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "MarketStream",
    template: "%s · MarketStream",
  },
  description:
    "Real-time market data platform — live ticks, 1s bars, and owned alerts.",
  applicationName: "MarketStream",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
