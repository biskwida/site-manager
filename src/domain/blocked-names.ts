// src/domain/blocked-names.ts
// Names a site may not carry: in its address (<slug>.getclaudia.app) or as the business's name. A stranger can build a site in the
// chat or in the wizard without an account, so a site named "paypal-support" or "dsk-bank-login" would be a phishing page on our own
// domain. This is the fast rule check that runs before anything is built; the model's check (src/server/moderation.ts) looks at the
// meaning of the name and the texts afterwards.
//
// Matching works on the address form of the text (slugBase: lower case, Cyrillic written in Latin letters, words joined by dashes), so
// "ПейПал", "PayPal" and "pay-pal" are all caught the same way:
//   - WHOLE words for short or common words ("nap", "sex", "gov"), so "napoli", "essex" and "govedo" stay free;
//   - ANYWHERE in the address for long, unmistakable brand names ("paypal", "revolut", "instagram"), so "paypalsupport" is caught too.
// Keep the lists short and certain: a false match stops a real café from getting its site, and the model's check covers the rest.

/** Whole words only. Brands, banks, the state, scam words, our own name, adult words and insults (BG words as slugBase spells them). */
const WORDS = [
  // brands and platforms people are phished with ("apple", "meta", "steam", "zoom", "bazar" are left out: real cafés use them)
  "icloud", "apple-id", "google", "gmail", "microsoft", "outlook", "amazon", "netflix", "spotify", "mastercard", "dhl", "fedex",
  "econt", "olx", "ebay", "airbnb", "glovo", "foodpanda", "takeaway", "wolt", "tiktok", "youtube", "twitter", "linkedin", "viber",
  "skype", "vivacom", "yettel",
  // banks and payments (BG first; the bare word "bank" is left out: "The Bank" is a bar)
  "dsk", "ubb", "fibank", "postbank", "ccb", "unicredit", "bulbank", "raiffeisen", "procredit", "easypay", "epay", "paysera", "iban",
  // the state
  "gov", "government", "nap", "nra", "mvr", "police", "politsiya", "durzhava", "durzhavna", "nzok",
  // scam words
  "login", "log-in", "signin", "sign-in", "verify", "verification", "secure", "security", "password", "wallet", "crypto",
  "bitcoin", "btc", "usdt", "binance", "coinbase", "casino", "kazino", "betting", "lottery", "loto", "giveaway", "refund", "invoice",
  "support", "helpdesk", "official", "ofitsialen", "admin", "payment", "plashtane",
  // our own name: nobody else may look like Claudia
  "claudia", "getclaudia", "klaudiya",
  // adult
  "sex", "seks", "porn", "porno", "xxx", "nude", "nudes", "escort", "eskort", "onlyfans", "camgirl", "hentai", "milf", "fetish",
  // insults and slurs, English and Bulgarian ("mangal" is left out: it is a grill, and a common restaurant name)
  "fuck", "fucking", "shit", "cunt", "bitch", "whore", "slut", "nigger", "nigga", "faggot", "retard", "nazi", "hitler",
  "kurva", "kurvi", "putka", "putki", "mamka", "mamicata", "ebal", "ebalo", "pederas", "pederast", "tsiganin", "tsigani",
];

/** Anywhere in the address: long brand names that are never part of an ordinary word. */
const ANYWHERE = [
  "paypal", "revolut", "facebook", "instagram", "whatsapp", "telegram", "microsoft", "amazon", "netflix", "unicredit", "raiffeisen",
  "postbank", "fibank", "bulbank", "binance", "coinbase", "bitcoin", "mastercard", "onlyfans", "getclaudia", "pornhub",
];

const WORD_SET = new Set(WORDS);

/**
 * The blocked word in an address (or in a name already turned into one by slugBase), or null when it is free. Words are the parts
 * between dashes; a pair joined by a dash counts too ("log-in", "apple-id").
 */
export function blockedTerm(address: string): string | null {
  const a = address.toLowerCase();
  const parts = a.split("-").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    if (WORD_SET.has(parts[i])) return parts[i];
    if (i + 1 < parts.length && WORD_SET.has(`${parts[i]}-${parts[i + 1]}`)) return `${parts[i]}-${parts[i + 1]}`;
  }
  const joined = parts.join("");
  for (const w of ANYWHERE) if (joined.includes(w)) return w;
  return null;
}
