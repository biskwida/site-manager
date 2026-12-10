"use client";
import { useState } from "react";
import { useLang } from "@/src/i18n";
import type { BackupOverview } from "@/src/server/admin";
import { formatDateTime } from "@/src/time";
import { Section } from "./bits";
import type { Post } from "./useAdminOverview";

/**
 * Daily backups (2026-12-10): the venue's last nights, each with "Put this one back". The restore asks once more inline (never a
 * browser dialog), then runs as one change set that lands in the history, where Undo reverts it.
 */
export function BackupsCard({ backups, post, tz, keep = 3 }: { backups: BackupOverview[]; post: Post; tz: string; keep?: number }) {
  const { t, lang } = useLang();
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ id: string; text: string; ok: boolean } | null>(null);
  const when = (b: BackupOverview) => formatDateTime(b.taken_at, lang, tz);

  async function restore(b: BackupOverview) {
    setBusy(true);
    const r = await post({ action: "restore_backup", backup_id: b.id });
    const data = r.data as { change_set_id?: string | null } | null;
    setResult({ id: b.id, ok: r.ok, text: !r.ok ? t("admin.failed") : data?.change_set_id === null ? t("admin.backups.same") : t("admin.backups.done", { when: when(b) }) });
    setBusy(false);
    setAsking(null);
  }

  return (
    <Section id="backups" title={t("admin.backups.title")}>
      <p className="mb-3 text-sm text-ink-soft">{t("admin.backups.note", { keep: String(keep) })}</p>
      {backups.length === 0 ? (
        <p className="rounded-2xl bg-card px-4 py-3 text-ink-soft ring-1 ring-ink/10">{t("admin.backups.none")}</p>
      ) : (
        <ul className="divide-y divide-ink/10 rounded-3xl bg-card ring-1 ring-ink/10">
          {backups.map((b) => (
            <li key={b.id} className="px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold">{when(b)}</p>
                  <p className="text-sm text-ink-soft">{t("admin.backups.row", { items: String(b.counts.items), photos: String(b.counts.photos) })}</p>
                </div>
                {asking !== b.id && (
                  <button type="button" disabled={busy} onClick={() => { setAsking(b.id); setResult(null); }}
                    className="min-h-11 rounded-full px-5 text-sm font-semibold text-ink ring-1 ring-ink/25 transition hover:bg-ink/5 disabled:opacity-60">
                    {t("admin.backups.restore")}
                  </button>
                )}
              </div>
              {asking === b.id && (
                <div className="mt-3 rounded-2xl bg-amber-soft p-3" role="group" aria-label={t("admin.backups.restore")}>
                  <p className="text-sm text-ink">{t("admin.backups.confirm", { when: when(b) })}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" disabled={busy} aria-busy={busy} onClick={() => void restore(b)}
                      className="min-h-11 rounded-full bg-accent px-5 text-sm font-semibold text-white transition hover:brightness-110 disabled:opacity-60">
                      {busy ? t("admin.busy") : t("admin.backups.yes")}
                    </button>
                    <button type="button" disabled={busy} onClick={() => setAsking(null)}
                      className="min-h-11 rounded-full px-5 text-sm font-semibold text-ink ring-1 ring-ink/25 transition hover:bg-ink/5 disabled:opacity-60">
                      {t("admin.backups.cancel")}
                    </button>
                  </div>
                </div>
              )}
              {result?.id === b.id && <p role="status" className={`mt-2 text-sm ${result.ok ? "text-ink" : "text-amber"}`}>{result.text}</p>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
