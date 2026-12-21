// app/[slug]/report/page.tsx: "Report this site", linked from the bar of a preview site (app/[slug]/components/PreviewBar.tsx).
// Anyone can build a preview without an account, so a visitor who finds a scam, a fake or anything nasty on one can tell us here.
// The form posts to /api/report (app/api/report/route.ts), which tells the operator. Hidden from search engines.
import type { Metadata } from "next";
import { after } from "next/server";
import { notFound } from "next/navigation";
import { LangProvider } from "@/src/i18n";
import { getServerDeps } from "@/src/server/deps";
import { ReportForm } from "../components/ReportForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function ReportPage(props: PageProps<"/[slug]/report">) {
  const { slug } = await props.params;
  const deps = await getServerDeps((fn) => after(fn));
  const venue = await deps.store.getVenueBySlug(slug).catch(() => null);
  if (!venue || venue.status !== "live") notFound();
  return (
    <LangProvider defaultLang={venue.default_lang}>
      <ReportForm slug={venue.slug} name={venue.name} />
    </LangProvider>
  );
}
