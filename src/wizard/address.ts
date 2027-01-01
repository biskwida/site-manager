// src/wizard/address.ts
// The sign-up forms ask for the street address and the city in two fields; a venue keeps them as one line. Client-safe and pure.
import { namesTown } from "../builder/town";

/** "ул. Раковски 5" + "София" → "ул. Раковски 5, София". The city is not repeated when the address already names it as its town
 * ("ул. София 5" does not: that is the name of a street). */
export function addressLine(address: string, city: string): string {
  const a = address.trim();
  const c = city.trim();
  if (!a || !c) return a || c;
  const low = a.toLowerCase();
  const named = low.split(",").at(-1)?.trim() === c.toLowerCase() || (low.includes(c.toLowerCase()) && namesTown(a));
  return named ? a : `${a}, ${c}`;
}

/** What is typed or pasted in an Instagram field → the name alone: "@coffique" and a profile link both become "coffique". */
export function instagramName(raw: string): string {
  const link = /^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([^/?#]*)/i.exec(raw.trim());
  return (link ? link[1] : raw).trim().replace(/^@+/, "");
}
