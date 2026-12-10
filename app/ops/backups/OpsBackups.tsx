"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { OpsVenueRow } from "@/src/server/ops-backups";
import { formatDateTime } from "@/src/time";

/** Bulgarian only: an internal page for Claudia's team. Restores ask once more inline, never with a browser dialog. */
export function OpsBackups({ rows, enabled, keep, hour }: { rows: OpsVenueRow[]; enabled: boolean; keep: number; hour: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [msg, setMsg] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [filter, setFilter] = useState("");

  async function act(venueId: string, body: Record<string, unknown>, done: string) {
    setBusy(venueId);
    let ok = false;
    let text = "Не се получи.";
    try {
      const res = await fetch("/api/ops/backups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ venue_id: venueId, ...body }) });
      const data = (await res.json().catch(() => null)) as { error?: string; change_set_id?: string | null } | null;
      ok = res.ok;
      text = ok ? (data?.change_set_id === null ? "Сайтът вече съвпада с това копие." : done) : `Не се получи: ${data?.error ?? res.status}`;
    } catch {
      // network error: the message above stays
    }
    setMsg((m) => ({ ...m, [venueId]: { ok, text } }));
    setBusy(null);
    setAsking(null);
    router.refresh();
  }

  const shown = rows.filter((r) => !filter || `${r.name} ${r.slug}`.toLowerCase().includes(filter.toLowerCase()));
  const stale = rows.filter((r) => r.stale).length;

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6">
      <h1 className="text-3xl font-semibold">Резервни копия</h1>
      {!enabled ? (
        <p className="mt-4 rounded-2xl bg-amber-soft px-4 py-3 text-ink">Копията са изключени. Задайте BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID и BACKUP_S3_SECRET_ACCESS_KEY във Vercel.</p>
      ) : (
        <>
          <p className="mt-2 text-ink-soft">Всяка нощ от {String(hour).padStart(2, "0")}:00 (часът на заведението), пазят се последните {keep}. {rows.length} сайта, {stale ? `${stale} без скорошно копие` : "всички имат скорошно копие"}.</p>
          <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Търси заведение" aria-label="Търси заведение"
            className="mt-4 min-h-11 w-full rounded-2xl bg-card px-4 ring-1 ring-ink/15" />
          <ul className="mt-6 grid gap-4">
            {shown.map((r) => (
              <li key={r.id} className="rounded-3xl bg-card p-4 ring-1 ring-ink/10">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold">{r.name} <span className="text-sm font-normal text-ink-soft">/{r.slug}</span></p>
                    {r.stale && <p className="text-sm font-semibold text-amber">Няма копие от днес или вчера</p>}
                  </div>
                  <button type="button" disabled={busy !== null} onClick={() => void act(r.id, { action: "backup_now" }, "Копието е направено.")}
                    className="min-h-11 rounded-full px-5 text-sm font-semibold ring-1 ring-ink/25 hover:bg-ink/5 disabled:opacity-60">
                    {busy === r.id && asking === null ? "Изпълнява се…" : "Направи копие сега"}
                  </button>
                </div>
                {r.backups.length === 0 ? <p className="mt-2 text-sm text-ink-soft">Още няма копия.</p> : (
                  <ul className="mt-3 divide-y divide-ink/10">
                    {r.backups.map((b) => {
                      const when = formatDateTime(b.taken_at, "bg", r.tz);
                      const key = `${r.id}:${b.id}`;
                      return (
                        <li key={b.id} className="py-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm">{when} · {b.counts.items} ястия · {b.counts.photos} снимки · {Math.ceil(b.size_bytes / 1024)} KB</span>
                            {asking !== key && (
                              <button type="button" disabled={busy !== null} onClick={() => setAsking(key)} className="min-h-11 rounded-full px-4 text-sm font-semibold ring-1 ring-ink/25 hover:bg-ink/5 disabled:opacity-60">Върни</button>
                            )}
                          </div>
                          {asking === key && (
                            <div className="mt-2 rounded-2xl bg-amber-soft p-3">
                              <p className="text-sm">Да върна ли {r.name} към {when}? Собствениците ще получат съобщение и могат да го отменят с /undo.</p>
                              <div className="mt-2 flex flex-wrap gap-2">
                                <button type="button" disabled={busy !== null} onClick={() => void act(r.id, { action: "restore", backup_id: b.id }, `Върнато към ${when}.`)}
                                  className="min-h-11 rounded-full bg-accent px-5 text-sm font-semibold text-white disabled:opacity-60">{busy === r.id ? "Изпълнява се…" : "Да, върни"}</button>
                                <button type="button" disabled={busy !== null} onClick={() => setAsking(null)} className="min-h-11 rounded-full px-5 text-sm font-semibold ring-1 ring-ink/25">Откажи</button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {msg[r.id] && <p role="status" className={`mt-2 text-sm ${msg[r.id].ok ? "text-ink" : "text-amber"}`}>{msg[r.id].text}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
