import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Toaster } from "sonner";
import AppLockGuard from "@/components/AppLockGuard";
import ZoomGuard from "@/components/ZoomGuard";
import { TOAST_MOBILE_OFFSET, TOAST_OFFSET } from "@/lib/toast-offset";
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
