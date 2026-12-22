"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { shopifyErrorText } from "@/src/destinations/shopify-errors";
import { useLang } from "@/src/i18n";
import type { MessageKey } from "@/src/i18n/dicts";
import type { ShopifyOverview } from "@/src/server/admin";
import { formatDateTime } from "@/src/time";
import { Chip, Section } from "./bits";
import { adminApiUrl } from "./useAdminOverview";

const RESULTS = ["shopify_connected", "shopify_address", "shopify_scope", "shopify_taken", "shopify_error"] as const;
type Result = (typeof RESULTS)[number];

// The callback returns with ?social_result=shopify_<code>#shopify; read once per page load, like GoogleCard.
let captured: Result | null | undefined;
function readResult(): Result | null {
  if (captured === undefined) {
    const r = new URLSearchParams(window.location.search).get("social_result");
    captured = r && (RESULTS as readonly string[]).includes(r) ? (r as Result) : null;
  }
  return captured;
}
const noSubscribe = () => () => {};

/** Connect the venue's Shopify store by its address: status, the store, Connect/Reconnect/Disconnect. */
export function ShopifyCard({ overview: o, slug, adminKey, tz }: { overview: ShopifyOverview; slug: string; adminKey?: string; tz: string }) {
  const { lang, t } = useLang();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const result = useSyncExternalStore(noSubscribe, readResult, () => null);
  const acc = o.account;

  useEffect(() => {
    if (!result) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("social_result");
    window.history.replaceState(null, "", url.toString());
  }, [result]);

  async function disconnect() {
    if (!window.confirm(t("admin.shopify.disconnectConfirm"))) return;
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch(adminApiUrl(slug, adminKey, "/social"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "disconnect", kind: "shopify" }) });
      setFailed(!res.ok);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  const label = acc?.status === "connected" ? t("admin.social.connected") : acc?.status === "error" ? t("admin.social.error") : t("admin.social.notConnected");
  const primary = "inline-flex min-h-11 items-center rounded-full bg-accent px-5 text-sm font-semibold text-white transition hover:brightness-110";

  return (
    <Section id="shopify" title={t("admin.shopify.title")}>
      <div className="rounded-3xl bg-card p-5 ring-1 ring-ink/10">
        {result && (
          <p role="status" className={`mb-4 rounded-2xl px-4 py-3 text-sm font-semibold text-ink ${result === "shopify_connected" ? "bg-accent-soft" : "bg-amber-soft"}`}>
            {t(`admin.social.result.${result}` as MessageKey)}
          </p>
        )}
        <p className="max-w-prose text-ink-soft">{t("admin.shopify.intro")}</p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="font-semibold">Shopify</span>
          <Chip tone={acc?.status === "connected" ? "good" : acc ? "warn" : "plain"}>{label}</Chip>
          {acc && (
            <span className="[overflow-wrap:anywhere] text-sm text-ink-soft">
              {acc.name || acc.shop}
              {acc.connected_at && <span suppressHydrationWarning>{` · ${t("admin.social.since", { when: formatDateTime(acc.connected_at, lang, tz) })}`}</span>}
            </span>
          )}
        </div>
        {acc?.last_error && <p role="alert" className="mt-2 text-sm font-semibold text-clay">{shopifyErrorText(acc.last_error, lang)}</p>}
        {o.available && acc?.status !== "connected" && (
          <form action={adminApiUrl(slug, undefined, "/social/shopify/start")} method="get" className="mt-4">
            {adminKey && <input type="hidden" name="key" value={adminKey} />}
            <label htmlFor="shopify-shop" className="block text-sm font-semibold">{t("admin.shopify.address")}</label>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <input id="shopify-shop" name="shop" required defaultValue={acc?.shop} placeholder="my-store.myshopify.com" autoCapitalize="none" autoCorrect="off" spellCheck={false} className="min-h-11 w-full max-w-xs rounded-2xl bg-paper px-4 text-base ring-1 ring-ink/25" />
              <button type="submit" className={primary}>{acc ? t("admin.social.reconnect") : t("admin.shopify.connect")}</button>
            </div>
          </form>
        )}
        {acc && (
          <button type="button" disabled={busy} onClick={() => void disconnect()} aria-busy={busy} className="mt-4 min-h-11 rounded-full px-5 text-sm font-semibold text-ink ring-1 ring-ink/25 transition hover:bg-ink/5 disabled:opacity-60">
            {busy ? t("admin.busy") : t("admin.social.disconnect")}
          </button>
        )}
        {failed && <p role="alert" className="mt-3 text-sm font-semibold text-clay">{t("admin.failed")}</p>}
      </div>
    </Section>
  );
}
