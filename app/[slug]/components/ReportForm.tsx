"use client";
// app/[slug]/components/ReportForm.tsx: the visitor's report about a site (app/[slug]/report/page.tsx). Claudia's own look, like the
// preview bar: plum on cream, inline styles, the same over every design.
import { useState, type CSSProperties, type FormEvent } from "react";
import { useLang } from "@/src/i18n";
import { REPORT_NOTE_MAX, REPORT_REASONS, type ReportReason } from "@/src/ops/report";

const PLUM = "#684479";
const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const page: CSSProperties = { minHeight: "100vh", display: "flex", justifyContent: "center", padding: "48px 20px", background: "#faf7f2", color: "#1d1a22", fontFamily: FONT };
const card: CSSProperties = { width: "100%", maxWidth: 520, display: "flex", flexDirection: "column", gap: 16 };
const button: CSSProperties = { alignSelf: "flex-start", padding: "10px 20px", border: 0, borderRadius: 999, background: PLUM, color: "#fff", fontSize: 15, fontWeight: 700, cursor: "pointer" };

type Phase = "form" | "sending" | "sent" | "error";

export function ReportForm({ slug, name }: { slug: string; name: string }) {
  const { t } = useLang();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState("");
  const [phase, setPhase] = useState<Phase>("form");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!reason || phase === "sending") return;
    setPhase("sending");
    try {
      const r = await fetch("/api/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, reason, note }) });
      setPhase(r.ok ? "sent" : "error");
    } catch {
      setPhase("error");
    }
  }

  const back = (
    <a href={`/${encodeURIComponent(slug)}`} style={{ color: PLUM, fontWeight: 600 }}>
      {t("report.back")}
    </a>
  );
  return (
    <main style={page}>
      <div style={card}>
        <h1 style={{ margin: 0, fontSize: 26, lineHeight: 1.2 }}>{t("report.title", { name })}</h1>
        {phase === "sent" ? (
          <>
            <p role="status" style={{ margin: 0, fontSize: 16, lineHeight: 1.5 }}>
              {t("report.thanks")}
            </p>
            {back}
          </>
        ) : (
          <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <p style={{ margin: 0, fontSize: 16, lineHeight: 1.5 }}>{t("report.intro")}</p>
            <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 10 }}>
              <legend style={{ fontWeight: 700, marginBottom: 8 }}>{t("report.reason")}</legend>
              {REPORT_REASONS.map((r) => (
                <label key={r} style={{ display: "flex", gap: 10, alignItems: "flex-start", lineHeight: 1.4, cursor: "pointer" }}>
                  <input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} style={{ marginTop: 3 }} />
                  {t(`report.${r}`)}
                </label>
              ))}
            </fieldset>
            <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span style={{ fontWeight: 700 }}>{t("report.note")}</span>
              <textarea value={note} maxLength={REPORT_NOTE_MAX} rows={4} onChange={(e) => setNote(e.target.value)} style={{ font: "inherit", padding: 10, borderRadius: 8, border: "1px solid #cfc6d6" }} />
            </label>
            {phase === "error" && (
              <p role="alert" style={{ margin: 0, color: "#a3261c" }}>
                {t("report.error")}
              </p>
            )}
            <button type="submit" disabled={!reason || phase === "sending"} style={{ ...button, opacity: !reason || phase === "sending" ? 0.55 : 1 }}>
              {phase === "sending" ? t("report.sending") : t("report.send")}
            </button>
            {back}
          </form>
        )}
      </div>
    </main>
  );
}
