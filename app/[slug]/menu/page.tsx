import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { LangProvider } from "@/src/i18n";
import { getTemplate } from "@/src/templates";
import { templatePageProps } from "../props";
import { DraftBanner } from "../components/DraftBanner";
import { loadPage, pageMetadata, previewMark } from "../load";
import { ownSiteLink, ownSiteRedirect } from "@/src/server/site";
import { OwnSiteLink } from "../components/OwnSiteLink";
import { PreviewBar, PreviewOver } from "../components/PreviewBar";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: PageProps<"/[slug]/menu">): Promise<Metadata> {
  return pageMetadata((await props.params).slug, await props.searchParams);
}

export default async function Page(props: PageProps<"/[slug]/menu">) {
  const { slug } = await props.params;
  const site = await loadPage(slug, await props.searchParams);
  if (!site) notFound();
  // An own-site venue (site_mode "own") lives elsewhere: send visitors there, so the hosted template is not a second public site.
  const own = ownSiteRedirect(site);
  if (own) redirect(own);
  // A self-serve own site never redirects (open-redirect risk); the hosted page links to it.
  const visit = ownSiteLink(site);
  const { Component } = getTemplate(site.state.venue.template);
  // eslint-disable-next-line react-hooks/purity -- a server component renders once per request; this is the request time templates tick from
  const now = Date.now();
  // A site its owner has not paid for yet (built in the chat): a "Preview" bar on every page, and a short notice once it has run out.
  const preview = await previewMark(site.state.venue, now);
  if (preview?.over) {
    return (
      <LangProvider defaultLang={site.state.venue.default_lang}>
        <PreviewOver name={site.state.venue.name} />
      </LangProvider>
    );
  }
  return (
    <LangProvider defaultLang={site.state.venue.default_lang}>
      {visit && <OwnSiteLink href={visit} />}
      {site.draft && <DraftBanner draft={site.draft} slug={slug} />}
      {/* keyed so leaving a draft preview (Apply/Reject → router.replace) remounts with the live state instead of keeping the draft */}
      <Component key={site.draft?.id ?? "live"} {...templatePageProps(site, slug, "menu", now)} />
      {preview && <PreviewBar daysLeft={preview.daysLeft} goLiveHref={preview.goLiveHref} reportHref={preview.reportHref} />}
    </LangProvider>
  );
}
