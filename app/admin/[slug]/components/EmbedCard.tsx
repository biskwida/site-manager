"use client";
import { useState } from "react";
import { useLang } from "@/src/i18n";
import { Section } from "./bits";

/** Any-other-website card: the one-line embed (public/embed.js) with the venue code filled in, and a Copy button. */
export function EmbedCard({ slug, baseUrl }: { slug: string; baseUrl: string }) {
  const { t } = useLang();
  const [copied, setCopied] = useState(false);
  const snippet = `<div data-claudia="menu"></div>\n<script src="${baseUrl}/embed.js" data-venue="${slug}" async></script>`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard blocked: the code is visible and selectable anyway
    }
  }

  return (
    <Section id="embed" title={t("admin.embed.title")}>
      <div className="rounded-3xl bg-card p-5 ring-1 ring-ink/10">
        <p className="max-w-prose text-ink-soft">{t("admin.embed.intro")}</p>
        <div className="mt-4 flex flex-wrap items-start justify-between gap-2 rounded-2xl bg-paper-deep px-3 py-3">
          <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap font-mono text-sm [overflow-wrap:anywhere]">{snippet}</pre>
          <button type="button" onClick={() => void copy()} className="min-h-11 rounded-full px-4 text-sm font-semibold ring-1 ring-ink/25 hover:bg-ink/5">
            {copied ? t("admin.wp.copied") : t("admin.wp.copy")}
          </button>
        </div>
        <p className="mt-3 max-w-prose text-sm text-ink-soft">{t("admin.embed.where")}</p>
        <p className="mt-2 max-w-prose text-sm text-ink-soft">{t("admin.embed.other")}</p>
      </div>
    </Section>
  );
}
