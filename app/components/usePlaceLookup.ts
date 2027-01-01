"use client";
// app/components/usePlaceLookup.ts — fills in the city (and, from a pasted Google Maps link, the address) on the sign-up forms. A city the
// owner typed is never changed; one that was filled in here follows the address.
import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { townIn } from "@/src/builder/town";
import { mapsLinkIn } from "@/src/geo/maps-link";

interface Found { address: string | null; city: string | null }

export function usePlaceLookup({ lang, city, onFound, onLink }: { lang: "bg" | "en"; city: string; onFound: (p: Found) => void; onLink?: (url: string) => void }) {
  const [state, setState] = useState<"idle" | "looking" | "unread">("idle");
  const filled = useRef("");
  const asked = useRef("");
  // The newest values: a slow answer must not undo what was typed while it was on its way.
  const now = useRef({ city, onFound });
  useEffect(() => {
    now.current = { city, onFound };
  });
  const free = () => now.current.city.trim() === "" || now.current.city === filled.current;

  function fill(p: Found) {
    const c = p.city && free() ? p.city : null;
    if (c) filled.current = c;
    if (c || p.address) now.current.onFound({ address: p.address, city: c });
  }

  async function ask(text: string, link: boolean) {
    asked.current = text;
    setState("looking");
    let p: Found = { address: null, city: null };
    try {
      const res = await fetch("/api/start/city", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, lang }) });
      if (res.ok) p = (await res.json()) as Found;
    } catch {
      // offline: the owner types it
    }
    if (asked.current !== text) return; // a newer question is on its way
    if (p.address) asked.current = p.address; // leaving the field we just filled asks nothing new
    fill(p);
    setState(link && !p.city && !p.address ? "unread" : "idle");
  }

  function fromLink(text: string) {
    const url = mapsLinkIn(text);
    if (url && url !== asked.current) void ask(url, true);
  }

  return {
    state,
    fromLink,
    /** When the owner leaves the address field. */
    fromAddress(address: string) {
      const text = address.trim();
      if (!text || text === asked.current || !free()) return;
      const town = townIn(text);
      if (town) fill({ address: null, city: town });
      else void ask(text, mapsLinkIn(text) !== null);
    },
    /** A pasted Maps link is looked up instead of landing in the field: it is longer than an address may be. */
    onPaste(e: ClipboardEvent<HTMLInputElement>) {
      const url = mapsLinkIn(e.clipboardData.getData("text"));
      if (!url) return;
      e.preventDefault();
      if (url.length <= 500) onLink?.(url);
      void ask(url, true);
    },
  };
}
