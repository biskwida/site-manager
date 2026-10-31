// app/(landing)/page.tsx — `/`: the getclaudia.app landing page, for everyone (no redirect). The server picks the language
// (?lang=, the claudia-lang cookie, Accept-Language, then English: the landing's own fallback, unlike the app's Bulgarian) and reads the session, so the nav says "Log in" or "Dashboard" in the first HTML.
import type { Metadata, Viewport } from "next";
import { Landing } from "./components/Landing";
import { loadConfig } from "@/src/config";
import { resolveAppHost } from "@/src/server/host";
import { firstParam, readPageLang } from "@/src/server/request-lang";
import { getSessionUser } from "@/src/server/session";

// Title and Open Graph belong to `/` only (a page-level export; the root layout keeps the app's default).
export const metadata: Metadata = {
  metadataBase: new URL(`https://${resolveAppHost(process.env)}`),
  title: "Claudia",
  description: "Your website and social media, run from one chat. A voice note updates your website; a phone photo becomes a picture worth posting, with caption and hashtags, posted after you approve. No tech or social media skills needed.",
  icons: { icon: [{ url: "/landing/icon.svg", type: "image/svg+xml" }], apple: "/landing/apple-icon.png" },
  openGraph: {
    title: "Claudia",
    description: "Your website and social media, run from one chat.",
    images: [{ url: "/landing/poster.jpg", width: 1600, height: 900 }],
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fcf9fd" },
    { media: "(prefers-color-scheme: dark)", color: "#141015" },
  ],
};

const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[A-Za-z]{2,24}$/;

export default async function Page({ searchParams }: PageProps<"/">) {
  const sp = await searchParams;
  const [initialLang, user] = await Promise.all([readPageLang(firstParam(sp.lang), "en"), getSessionUser()]);
  const email = process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim();
  return <Landing initialLang={initialLang} signedIn={user !== null} contactEmail={email && EMAIL_RE.test(email) ? email : null} requiresCard={loadConfig(process.env, { lenient: true }).trialRequiresCard} />;
}
