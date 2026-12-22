// src/legal/company.ts
// Client-safe. The company that runs Claudia and takes the payments: shown on /privacy (data controller), /terms (provider) and the
// landing footer. Name and ЕИК are as in the Commercial Register (registered 05.12.2026). The street address comes from
// COMPANY_ADDRESS (src/server/legal.ts) so it can be set without a code change.
import type { Lang } from "../domain/types";

export const COMPANY = {
  name: { bg: "„Халфмун Солюшънс“ ЕООД", en: "HALFMOON SOLUTIONS EOOD" },
  eik: "209052922",
  city: { bg: "София, България", en: "Sofia, Bulgaria" },
} as const;

/** "„Халфмун Солюшънс“ ЕООД, ЕИК 209052922" / "HALFMOON SOLUTIONS EOOD, UIC 209052922". */
export function companyLine(lang: Lang): string {
  return `${COMPANY.name[lang]}, ${lang === "bg" ? "ЕИК" : "UIC"} ${COMPANY.eik}`;
}
