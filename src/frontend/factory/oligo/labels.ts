"use client";

import { api, ApiError } from "../api";
import { openPrintWindowSync, renderHtmlToPrintWindow } from "../coa";

export interface TubeLabel {
  code: string; name: string; order_code: string | null; customer: string | null; sequence: string; bases: number; mw: number; tm: number;
  scale: string; purification: string; format: string; modifications: string[]; tube: string;
  volume_ul: number | null; conc_um: number | null; released: boolean; date: string;
  sequence_id: string; od: number | null; nmol: number | null; gc?: number | null; preview?: boolean; printable?: boolean; printed?: boolean;
}

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** "TGCTGTGT...ACTTATYT": sequences longer than 20 nt keep their first and last 8 bases, as on the former OligoX label. */
function shortSequence(seq: string) {
  const s = String(seq || "").replace(/\s+/g, "");
  return s.length > 20 ? `${s.slice(0, 8)}...${s.slice(-8)}` : s;
}
const num = (v: number | null | undefined, digits = 2) => (v == null || !Number.isFinite(Number(v)) ? "—" : String(Math.round(Number(v) * 10 ** digits) / 10 ** digits));

/**
 * One 35 × 22 mm label per page (thermal label printer), laid out like the former OligoX tube label:
 * logo + code, name, short sequence, Len/GC/MW, OD/nmol/storage, Tm/scale, then the MFG date and the volume: to reach 100 µM (lyophilised) or in the tube (liquid).
 * A tube not yet released by QC (or a preview) is marked as such.
 */
export function labelHtml(labels: TubeLabel[], autoPrint = true) {
  // absolute URL: the labels are rendered in a sandboxed srcdoc frame / about:blank print window
  const logoUrl = `${typeof window !== "undefined" ? window.location.origin : ""}/logo-oligox.jpg`;
  const body = labels
    .map((l) => {
      const multiTube = !/^1\/1$/.test(String(l.tube || ""));
      const vol100 = l.nmol == null ? null : Math.round(Number(l.nmol) * 10 * 10) / 10;
      const volLine =
        l.format === "LIQUID" && l.volume_ul
          ? `Vol: ${esc(num(l.volume_ul, 1))} uL${l.conc_um ? ` (${esc(num(l.conc_um, 0))} uM)` : ""}`
          : `Vol to 100 uM: ${vol100 == null ? "—" : esc(num(vol100, 1))} uL`;
      const mark = l.preview ? "XEM TRƯỚC" : l.released ? "" : "CHƯA XUẤT XƯỞNG";
      return `<section>
  <div class="head">
    <img class="logo" src="${esc(logoUrl)}" alt="OligoX">
    <div class="code">${esc(l.code)}${multiTube ? `<small> ${esc(l.tube)}</small>` : ""}</div>
  </div>
  <div class="name">${esc(l.name)}</div>
  <div class="seq">${esc(shortSequence(l.sequence))}</div>
  <div class="row"><span>Len: ${esc(l.bases)} nt | GC: ${esc(num(l.gc, 1))}%</span><span>MW: ${esc(num(l.mw, 2))}</span></div>
  <div class="row"><span>${l.od == null ? "OD: — (chưa đo)" : `OD: ${esc(num(l.od, 2))} | nmol: ${esc(num(l.nmol, 2))}`}</span><span>Store -20°C</span></div>
  <div class="row"><span>Tm: ${esc(num(l.tm, 1))}°C</span><span>Scale: ${esc(l.scale)}</span></div>
  <div class="foot"><span>${volLine}</span><span>MFG: ${esc(l.date)}</span></div>
  ${mark ? `<div class="hold">${mark}</div>` : ""}
</section>`;
    })
    .join("");
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Nhãn ống Oligo (${labels.length} tem)</title><style>
@page { size: 35mm 22mm; margin: 0 }
* { box-sizing: border-box }
body { margin: 0; font: bold 4.5pt/1.18 Arial, Helvetica, sans-serif; color: #000; background: #fff }
section { width: 35mm; height: 22mm; padding: 0.8mm 1.2mm 0.6mm; page-break-after: always; overflow: hidden; position: relative }
.head { display: flex; justify-content: space-between; align-items: center; gap: 0.8mm; border-bottom: 0.25mm solid #000; padding-bottom: 0.3mm }
.logo { height: 3.6mm; width: auto; display: block }
.code { font-size: 6.6pt; font-weight: 900; white-space: nowrap }
.code small { font-size: 4.2pt; font-weight: bold }
.name { font-size: 5.6pt; font-weight: 900; margin-top: 0.3mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.seq { font-family: "Courier New", Courier, monospace; text-align: center; font-size: 4.4pt; margin: 0.1mm 0 0.15mm }
.row { display: flex; justify-content: space-between; gap: 0.6mm; white-space: nowrap }
.foot { position: absolute; left: 1.2mm; right: 1.2mm; bottom: 0.5mm; display: flex; justify-content: space-between; border-top: 0.25mm dashed #000; padding-top: 0.25mm; white-space: nowrap; font-size: 4.3pt }
.hold { position: absolute; left: 50%; transform: translateX(-50%); bottom: 3.2mm; border: 0.25mm solid #000; padding: 0 0.6mm; font-size: 3.8pt; background: #fff; white-space: nowrap }
.no-print { display: flex; justify-content: space-between; align-items: center; background: #fff; padding: 8px 12px; border-radius: 6px; border: 1px solid #cbd5e1; margin-bottom: 10px; font: 12px Arial, sans-serif }
.no-print-btn { background: #0284c7; color: #fff; border: none; padding: 6px 12px; border-radius: 6px; font-weight: bold; cursor: pointer; font-size: 12px }
@media screen { body { background: #e2e8f0; padding: 12px } section { background: #fff; margin: 0 auto 10px; box-shadow: 0 2px 6px rgba(0,0,0,0.15); border: 1px solid #94a3b8 } }
@media print { .no-print { display: none !important } body { background: #fff; padding: 0 } section { margin: 0; box-shadow: none; border: none } }
</style></head><body>
${
  autoPrint
    ? `<div class="no-print">
  <div><b>🏷️ Bản in Nhãn Ống Oligo (${labels.length} tem · Khổ 35 × 22 mm)</b></div>
  <div style="display:flex;gap:8px">
    <button class="no-print-btn" onclick="window.print()">🖨️ In Tem Nhãn</button>
    <button class="no-print-btn" style="background:#475569" onclick="window.close()">Đóng</button>
  </div>
</div>`
    : ""
}
${body}</body></html>`;
}

/**
 * Prints the labels in ONE print window opened right on the click (a window opened later, after the server answered or after a
 * prompt, is blocked by the browser — that is why reprinting used to close the window and "kick the user out").
 * When a sequence was printed before, the reprint reason is asked in that same window and the request is sent once more.
 */
export async function printWithReprint(sequenceIds: string[], presetReason?: string) {
  const win = openPrintWindowSync("Đang chuẩn bị bản in Nhãn Ống Oligo...");
  const request = (reason?: string) =>
    api<TubeLabel[]>("/api/factory/oligo/labels", { method: "POST", json: { sequence_ids: sequenceIds, reason: reason || null } });
  try {
    let labels: TubeLabel[];
    try {
      labels = await request(presetReason);
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== "REPRINT_REASON") throw e;
      const ask = win && !win.closed ? win : window;
      ask.focus();
      const reason = ask.prompt(`${e.message}\nLý do in lại:`, "In lại nhãn");
      if (!reason || !reason.trim()) {
        win?.close();
        return 0;
      }
      labels = await request(reason.trim());
    }
    renderHtmlToPrintWindow(labelHtml(labels, true), win && !win.closed ? win : null);
    return labels.length;
  } catch (err) {
    win?.close();
    throw err;
  }
}

/** Label preview (nothing recorded): what the tubes of these sequences will carry, at any stage of production. */
export async function previewTubeLabels(sequenceIds: string[]) {
  return api<TubeLabel[]>("/api/factory/oligo/labels", { method: "POST", json: { sequence_ids: sequenceIds, preview: true } });
}
