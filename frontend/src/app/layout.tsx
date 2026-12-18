import type { Metadata } from "next";
import { headers } from "next/headers";
import { CUTOFF_YEAR } from "@/lib/dataYear";
import { CUTOFF_RECORDS_LABEL, COLLEGE_COUNT } from "@/lib/siteStats";
import { GoogleAnalytics } from "@next/third-parties/google";
import "./globals.css";
import ErrorTrackingBridge from "@/components/ErrorTrackingBridge";
import PublicShell from "@/components/PublicShell";
import StructuredData from "@/components/StructuredData";
import { inter, dmSerif, jetbrainsMono } from "@/lib/fonts";
import { SITE_URL, SITE_NAME } from "@/lib/site";
import { BOOKINGS_ENABLED } from "@/lib/features";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  icons: {
    icon: [
      { url: "/new-logo.png", type: "image/png" },
    ],
    shortcut: "/new-logo.png",
    apple: "/new-logo.png",
  },
  title: {
    default: "CET Hub — MHT-CET College Predictor, Cutoffs & Guidance",
    template: "%s | CET Hub",
  },
  description: BOOKINGS_ENABLED
    ? `All-in-one MHT-CET guidance platform by CET Hub — predict colleges from your percentile or rank, explore ${CUTOFF_RECORDS_LABEL} ${CUTOFF_YEAR} CAP cutoff records across ${COLLEGE_COUNT} colleges, and book free expert counseling for Maharashtra engineering admissions.`
    : `All-in-one MHT-CET guidance platform by CET Hub — predict colleges from your percentile or rank and explore ${CUTOFF_RECORDS_LABEL} ${CUTOFF_YEAR} CAP cutoff records across ${COLLEGE_COUNT} colleges for Maharashtra engineering admissions.`,
  keywords: [
    "MHT-CET",
    "MHT CET",
    "MHT CET PCM",
    `MHT-CET ${CUTOFF_YEAR}`,
    "MHT CET 2026",
    "MHT CET 2027",
    "MHT-CET 2027 registration",
    "MHT CET college predictor",
    "college predictor",
    "MHT CET cutoff",
    `MHT CET cutoffs ${CUTOFF_YEAR}`,
    "MHT CET percentile predictor",
    "engineering college predictor Maharashtra",
    "CAP round cutoff",
    "Maharashtra engineering admission",
    "MHT CET counselling",
    "DTE Maharashtra",
    "CET Hub",
    "cethub",
  ],
  authors: [{ name: SITE_NAME, url: SITE_URL }],
  creator: SITE_NAME,
  publisher: SITE_NAME,
  applicationName: SITE_NAME,
  category: "education",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    url: "/",
    locale: "en_IN",
    title: "CET Hub — MHT-CET College Predictor, Cutoffs & Guidance",
    description:
      `Predict colleges, explore ${CUTOFF_RECORDS_LABEL} ${CUTOFF_YEAR} cutoff records, and get free expert guidance for MHT-CET engineering admissions in Maharashtra.`,
  },
  twitter: {
    card: "summary_large_image",
    title: "CET Hub — MHT-CET College Predictor & Cutoffs",
    description:
      `Predict colleges and explore MHT-CET ${CUTOFF_YEAR} cutoffs for Maharashtra engineering admissions.`,
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  verification: {
    // Drop your Search Console token into NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION
    // (Vercel env) to verify domain ownership — required before you can submit
    // the sitemap and track ranking in Google Search Console.
    google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION,
  },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Read the per-request nonce injected by src/proxy.ts so inline scripts
  // emitted by GoogleAnalytics carry the correct nonce attribute and are
  // allowed by the strict nonce-based CSP (no more 'unsafe-inline').
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html lang="en">
      <body
        className={`${inter.variable} ${dmSerif.variable} ${jetbrainsMono.variable} antialiased`}
      >
        <PublicShell>{children}</PublicShell>
        <ErrorTrackingBridge />
        <StructuredData />
      </body>
      {process.env.NEXT_PUBLIC_GA_ID && (
        <GoogleAnalytics gaId={process.env.NEXT_PUBLIC_GA_ID} nonce={nonce} />
      )}
    </html>
  );
}
