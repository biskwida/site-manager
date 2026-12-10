// Public terms of service (Stripe account activation and Checkout link here). BG by default, EN with ?lang=en.
import type { Metadata } from "next";
import { TermsOfService } from "@/app/components/Legal";
import { LangProvider } from "@/src/i18n";
import { DICTS } from "@/src/i18n/dicts";
import { resolveAppHost } from "@/src/server/host";
import { companyAddress, pageLang, privacyContactEmail } from "@/src/server/legal";

export const metadata: Metadata = {
  metadataBase: new URL(`https://${resolveAppHost(process.env)}`),
  title: `${DICTS.bg["terms.title"]} · ${DICTS.en["terms.title"]} · Claudia`,
  description: "Terms of service for Claudia: plans, prices, payment, cancellation. Общи условия на Клаудия: планове, цени, плащане, отказ.",
  alternates: { canonical: "/terms" },
};

export default async function Page(props: PageProps<"/terms">) {
  const sp = await props.searchParams;
  return (
    <LangProvider defaultLang={pageLang(sp.lang)}>
      <TermsOfService contactEmail={privacyContactEmail()} address={companyAddress()} />
    </LangProvider>
  );
}
