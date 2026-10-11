"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLang } from "@/src/i18n";
import type { MessageKey } from "@/src/i18n/dicts";
import { confirmQuestion, type PriceJump } from "@/src/domain/price-guard";
import type { DraftInfo } from "@/src/domain/types";

/** Sticky "not live" bar over a draft preview; Apply/Reject call the admin API, then show the live site. */
export function DraftBanner({ draft, slug }: { draft: DraftInfo; slug: string }) {
  const { lang, t } = useLang();
  const router = useRouter();
  const key = draft.key;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  /** A price jumped: the server wants a second "yes" before applying. */
  const [jumps, setJumps] = useState<PriceJump[] | null>(null);
  const summary = lang === "bg" ? draft.summary_bg : draft.summary_en;

  async function decide(action: "apply" | "reject", confirm = false) {
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/admin/${encodeURIComponent(slug)}?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, change_set_id: draft.id, ...(confirm ? { confirm: true } : {}) }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { code?: string; jumps?: PriceJump[] } | null;
        if (data?.code === "confirm_price" && data.jumps) {
          setJumps(data.jumps);
          setBusy(false);
          return;
        }
        throw new Error(String(res.status));
      }
      router.replace(`/${slug}`);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  const pending = draft.status === "proposed";
  const statusText = draft.status === "applied" ? t("site.draftApplied") : t("site.draftStatus", { status: t(`admin.status.${draft.status}` as MessageKey) });
  return (
    <div role="region" aria-label={t("site.draft")} className="sticky top-0 z-30 bg-ink text-paper shadow-md">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <p className="min-w-0 text-sm">
          <span className="mr-2 inline-block rounded-full bg-amber-soft px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-amber">{t("site.draft")}</span>
          <span className="break-words">{pending ? summary : `${summary} · ${statusText}`}</span>
          {failed && <span role="alert" className="mt-1 block text-amber-soft">{t("site.draftFailed")}</span>}
          {jumps && <span role="alert" className="mt-2 block whitespace-pre-wrap break-words rounded-xl bg-amber-soft p-3 text-base font-semibold text-ink">{confirmQuestion(jumps, lang)}</span>}
        </p>
        {pending && jumps ? (
          <div className="flex shrink-0 gap-2">
            <button type="button" disabled={busy} onClick={() => void decide("apply", true)} className="min-h-10 rounded-full bg-paper px-4 text-sm font-semibold text-ink transition hover:bg-white disabled:opacity-60">
              {busy ? t("site.draftBusy") : t("admin.confirmYes")}
            </button>
            <button type="button" disabled={busy} onClick={() => setJumps(null)} className="min-h-10 rounded-full px-4 text-sm font-semibold text-paper ring-1 ring-paper/40 transition hover:bg-paper/10 disabled:opacity-60">
              {t("admin.confirmNo")}
            </button>
          </div>
        ) : pending ? (
          <div className="flex shrink-0 gap-2">
            <button type="button" disabled={busy} onClick={() => void decide("apply")} className="min-h-10 rounded-full bg-paper px-4 text-sm font-semibold text-ink transition hover:bg-white disabled:opacity-60">
              {busy ? t("site.draftBusy") : t("site.draftApply")}
            </button>
            <button type="button" disabled={busy} onClick={() => void decide("reject")} className="min-h-10 rounded-full px-4 text-sm font-semibold text-paper ring-1 ring-paper/40 transition hover:bg-paper/10 disabled:opacity-60">
              {t("site.draftReject")}
            </button>
          </div>
        ) : (
          <Link href={`/admin/${slug}?key=${encodeURIComponent(key)}`} className="shrink-0 text-sm font-semibold underline underline-offset-4">{t("site.draftBack")}</Link>
        )}
      </div>
    </div>
  );
}
