import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Toaster } from "sonner";
import AppLockGuard from "@/components/AppLockGuard";
import ZoomGuard from "@/components/ZoomGuard";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // No pinch / double-tap / input-focus zoom (2026-12-19, user request). iOS Safari
  // ignores userScalable for pinch, so ZoomGuard also blocks the gesture events.
  maximumScale: 1,
  minimumScale: 1,
  userScalable: false,
  // Draw under the notch / home indicator; screens pad with env(safe-area-inset-*) (6-6)
  viewportFit: "cover",
  themeColor: "#ffffff",
};

// sonner places the toasts 24px (16px at <=600px wide, mobileOffset) from the
// viewport edge. With viewportFit "cover" that is under the status bar, so the
// "追加しました" toast was hidden behind the clock (2026-12-30). Only top is set;
// the other sides keep sonner's defaults.
const TOAST_OFFSET = { top: "calc(24px + env(safe-area-inset-top))" };
const TOAST_MOBILE_OFFSET = { top: "calc(16px + env(safe-area-inset-top))" };

export const metadata: Metadata = {
  title: "Kakeibo",
  description: "Personal Expense Tracker",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Kakeibo",
  },
  formatDetection: {
    telephone: false,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
        <AppLockGuard />
        <ZoomGuard />
        <Toaster richColors position="top-center" offset={TOAST_OFFSET} mobileOffset={TOAST_MOBILE_OFFSET} />
      </body>
    </html>
  );
}
