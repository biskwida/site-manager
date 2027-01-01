"use client";
import { useState } from "react";
import { usePlaceLookup } from "@/app/components/usePlaceLookup";
import { instagramName } from "@/src/wizard/address";
import { BUSINESS_TYPES } from "@/src/domain/types";
import { slugify } from "@/src/wizard/edit";
import { fieldError } from "../errors";
import { Fieldset, TextField } from "../Field";
import type { StepProps } from "../types";
import { useT } from "../useWizardText";
import { venuePublicUrl } from "@/src/server/host";

const CHIP = "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full bg-panel px-4 text-sm font-semibold text-fg ring-1 ring-line-strong transition-[background-color,color,box-shadow] duration-150 ease-out hover:bg-sunken has-[:checked]:bg-fg has-[:checked]:text-canvas has-[:checked]:ring-fg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-canvas";

export function Basics({ draft, update, baseUrl, sitesDomain = null, fieldErrors, slugLocked = false }: StepProps) {
  const { t, lang } = useT();
  const [slugTouched, setSlugTouched] = useState(draft.slug !== "");
  const place = usePlaceLookup({ lang, city: draft.city ?? "", onFound: (p) => update({ ...(p.address ? { address: p.address } : {}), ...(p.city ? { city: p.city } : {}) }), onLink: (maps_url) => update({ maps_url }) });
  const host = baseUrl.replace(/^https?:\/\//, "");
  const err = (path: string) => fieldError(fieldErrors, path, lang);
  return (
    <div className="grid gap-6">
      <TextField label={t("basics.name")} value={draft.name} error={err("name")} required maxLength={80} autoComplete="organization" onChange={(name) => update(slugTouched || slugLocked ? { name } : { name, slug: slugify(name) })} />
      <TextField label={t("basics.slug")} value={draft.slug} required {...(sitesDomain ? { suffix: `.${sitesDomain}` } : { prefix: `${host}/` })} inputMode="url" autoCapitalize="none" spellCheck={false} maxLength={39}
        readOnly={slugLocked} hint={slugLocked ? t("basics.slugLocked", { url: venuePublicUrl(baseUrl, draft.slug, sitesDomain) }) : t("basics.slugHint", { url: venuePublicUrl(baseUrl, draft.slug || "…", sitesDomain) })} error={err("slug")}
        onChange={(v) => { if (slugLocked) return; setSlugTouched(true); update({ slug: v.toLowerCase().replace(/[^a-z0-9-]/g, "") }); }} />
      <Fieldset legend={t("basics.lang")}>
        <div className="grid gap-1">
          {(["bg", "en"] as const).map((l) => (
            <label key={l} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-1 text-base">
              <input type="radio" name="default_lang" value={l} checked={draft.default_lang === l} onChange={() => update({ default_lang: l })} className="size-5 accent-brand" />
              <span>{t(l === "bg" ? "basics.lang.bg" : "basics.lang.en")}</span>
            </label>
          ))}
        </div>
      </Fieldset>
      <Fieldset legend={t("basics.type")}>
        <div className="flex flex-wrap gap-2">
          {BUSINESS_TYPES.map((b) => (
            <label key={b} className={CHIP}>
              <input type="radio" name="business_type" value={b} checked={draft.business_type === b} onChange={() => update({ business_type: b })} className="sr-only" />
              {t(`basics.type.${b}` as "basics.type.cafe")}
            </label>
          ))}
        </div>
      </Fieldset>
      <div className="grid gap-6 border-t border-line pt-6">
        <TextField label={t("basics.address")} value={draft.address} error={err("address")} maxLength={200} autoComplete="street-address" hint={place.state === "looking" ? t("basics.cityLooking") : place.state === "unread" ? t("basics.linkUnread") : t("basics.addressHint")} onBlur={() => place.fromAddress(draft.address)} onPaste={place.onPaste} onChange={(address) => update({ address })} />
        <TextField label={t("basics.city")} value={draft.city ?? ""} error={err("city")} maxLength={60} autoComplete="address-level2" onChange={(city) => update({ city })} />
        <TextField label={t("basics.phone")} value={draft.phone} error={err("phone")} maxLength={40} type="tel" autoComplete="tel" onChange={(phone) => update({ phone })} />
        <TextField label={t("basics.instagram")} value={draft.instagram} error={err("instagram")} maxLength={60} autoCapitalize="none" spellCheck={false} onChange={(v) => update({ instagram: instagramName(v) })} />
        <TextField label={t("basics.mapsUrl")} value={draft.maps_url} error={err("maps_url")} maxLength={500} type="url" inputMode="url" hint={t("basics.mapsHint")} onBlur={() => { if (!draft.address.trim()) place.fromLink(draft.maps_url); }} onChange={(maps_url) => update({ maps_url })} />
      </div>
    </div>
  );
}
