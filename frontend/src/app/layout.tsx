import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "DataLoom — Data Science Agent Workbench",
  description:
    "Stateful Jupyter Kernel + Plug-and-Play Skills Data Science Agent built on Pi Coding Agent SDK & Vercel AI Elements",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className="dark" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} font-sans overflow-hidden`}
      >
        <TooltipProvider delay={200}>{children}</TooltipProvider>
      </body>
    </html>
  );
}
