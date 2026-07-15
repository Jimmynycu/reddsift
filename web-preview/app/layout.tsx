import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Community Relay — Local Control Panel Preview",
  description: "A safe, offline browser preview of the Community Relay control panel.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
