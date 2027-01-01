// app/api/start/city/route.ts — the city (and street) of an address or a Google Maps link, for the sign-up forms.
import { after } from "next/server";
import { getServerDeps } from "@/src/server/deps";
import { handleFindCity } from "@/src/server/find-city";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const deps = await getServerDeps((fn) => after(fn));
  return handleFindCity(req, { store: deps.store, config: deps.config, now: () => new Date() });
}
