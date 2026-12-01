"use client";

import React, { useState } from "react";
import { fmtDate } from "../api";
import { barcode128SvgMarkup } from "../barcodeSvg";
import { renderHtmlToPrintWindow } from "../coa";
import { Button, DetailModal, inputClass } from "../ui";

export type LotLabelSizeKey = "35x22" | "50x25";

export interface PrintableLotInfo {
  lot_code: string;
  mfr_lot_no?: string | null;
  item_code: string;
  item_name: string;
  status?: string | null;
  mfg_date?: string | null;
  expiry_date?: string | null;
  warehouse_code?: string | null;
  location_code?: string | null;
  qc_code?: string | null;
  qc_date?: string | null;
}

const SIZE_PRESETS: Record<LotLabelSizeKey, { wMm: number; hMm: number; label: string; desc: string }> = {
  "35x22": {
    wMm: 35,
    hMm: 22,
    label: "35 × 22 mm",
    desc: "Tem nhỏ dán ống / lọ hóa chất",
  },
  "50x25": {
    wMm: 50,
    hMm: 25,
    label: "50 × 25 mm",
    desc: "Tem chuẩn dán chai / hộp / thùng",
  },
};

const STORAGE_KEY = "abt_lot_label_size_preset";

function escHtml(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function statusBadgeText(status?: string | null): { text: string; pass: boolean } {
  const s = String(status || "RELEASED").toUpperCase();
  if (s === "RELEASED" || s === "PASS") return { text: "QC PASS", pass: true };
  if (s === "QUARANTINE") return { text: "BIỆT TRỮ", pass: false };
  if (s === "ON_HOLD") return { text: "TẠM GIỮ", pass: false };
  if (s === "REJECTED" || s === "FAIL") return { text: "KHÔNG ĐẠT", pass: false };
  if (s === "EXPIRED") return { text: "HẾT HẠN", pass: false };
  return { text: s, pass: false };
}

export function buildLotLabelPrintHtml(
  lot: PrintableLotInfo,
  opts: { size: LotLabelSizeKey; copies: number; showBarcode: boolean }
): string {
  const preset = SIZE_PRESETS[opts.size];
  const copies = Math.min(200, Math.max(1, Math.floor(opts.copies || 1)));
  const isSmall = opts.size === "35x22";
  const st = statusBadgeText(lot.status);
  const expText = lot.expiry_date ? fmtDate(lot.expiry_date) : "—";
  const mfgText = lot.mfg_date ? fmtDate(lot.mfg_date) : "";
  const mfrDifferent =
    lot.mfr_lot_no && lot.mfr_lot_no.trim() && lot.mfr_lot_no.trim().toUpperCase() !== lot.lot_code.trim().toUpperCase();
  const locText = [lot.warehouse_code, lot.location_code].filter(Boolean).join("·");

  const rawBarcodeSvg = opts.showBarcode
    ? barcode128SvgMarkup(lot.lot_code, isSmall ? 14 : 18)
        .replace(/border:1px solid #cbd5e1;?/g, "")
        .replace(/padding:2px 4px;?/g, "padding:0;")
        .replace(/width="[^"]*"/, 'width="100%"')
        .replace(/height="[^"]*"/, `height="${isSmall ? "5.2mm" : "6.4mm"}"`)
    : "";

  const singleLabelHtml = `
    <div class="label-page">
      <div class="top-row">
        <span class="item-code">${escHtml(lot.item_code)}</span>
        <span class="qc-badge ${st.pass ? "qc-pass" : "qc-other"}">${escHtml(st.text)}</span>
      </div>
      <div class="item-name">${escHtml(lot.item_name)}</div>
      <div class="meta-line">
        <span><b>LOT:</b> ${escHtml(lot.lot_code)}</span>
        ${!isSmall && mfrDifferent ? `<span class="mfr">NSX: ${escHtml(lot.mfr_lot_no)}</span>` : ""}
      </div>
      <div class="date-line">
        ${mfgText ? `<span>NSX: ${escHtml(mfgText)}</span>` : ""}
        <span><b>HSD: ${escHtml(expText)}</b></span>
        ${!isSmall && locText ? `<span class="loc">${escHtml(locText)}</span>` : ""}
      </div>
      ${
        opts.showBarcode
          ? `<div class="barcode-wrap">${rawBarcodeSvg}</div>`
          : lot.qc_code
            ? `<div class="qc-foot">QC: ${escHtml(lot.qc_code)}${lot.qc_date ? ` · ${escHtml(fmtDate(lot.qc_date))}` : ""}</div>`
            : ""
      }
    </div>
  `;

  const allLabels = Array.from({ length: copies }, () => singleLabelHtml).join("\n");

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>In Tem Lô ${escHtml(lot.lot_code)} (${preset.label})</title>
  <style>
    @page {
      size: ${preset.wMm}mm ${preset.hMm}mm;
      margin: 0;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #f1f5f9;
      font-family: Arial, Helvetica, sans-serif;
      color: #000;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .toolbar {
      position: sticky;
      top: 0;
      z-index: 10;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 16px;
      background: #0f172a;
      color: #fff;
      font-size: 13px;
    }
    .toolbar button {
      background: #0284c7;
      color: #fff;
      border: 0;
      border-radius: 8px;
      padding: 7px 14px;
      font-weight: 700;
      font-size: 13px;
      cursor: pointer;
    }
    .toolbar button:hover { background: #0369a1; }
    .preview-wrap {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      padding: 16px;
      justify-content: center;
    }
    .label-page {
      width: ${preset.wMm}mm;
      height: ${preset.hMm}mm;
      padding: ${isSmall ? "1.1mm 1.4mm" : "1.4mm 1.8mm"};
      background: #fff;
      border: 0.2mm dashed #cbd5e1;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      overflow: hidden;
      page-break-after: always;
      break-after: page;
    }
    .label-page:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .top-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1mm;
      line-height: 1.05;
    }
    .item-code {
      font-weight: 800;
      font-size: ${isSmall ? "6.8pt" : "8.2pt"};
      font-family: "Consolas", "Courier New", monospace;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .qc-badge {
      font-weight: 800;
      font-size: ${isSmall ? "5.4pt" : "6.4pt"};
      padding: ${isSmall ? "0.25mm 1mm" : "0.35mm 1.3mm"};
      border-radius: 0.8mm;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .qc-pass {
      background: #000;
      color: #fff;
    }
    .qc-other {
      border: 0.3mm solid #000;
      color: #000;
    }
    .item-name {
      font-size: ${isSmall ? "5.6pt" : "6.8pt"};
      font-weight: 600;
      line-height: 1.1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .meta-line {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 1mm;
      font-size: ${isSmall ? "6.2pt" : "7.4pt"};
      font-family: "Consolas", "Courier New", monospace;
      line-height: 1.05;
      white-space: nowrap;
      overflow: hidden;
    }
    .meta-line .mfr {
      font-size: 5.8pt;
      color: #222;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .date-line {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 1mm;
      font-size: ${isSmall ? "5.5pt" : "6.5pt"};
      line-height: 1.05;
      white-space: nowrap;
      overflow: hidden;
    }
    .date-line .loc {
      font-family: "Consolas", "Courier New", monospace;
      font-size: 5.8pt;
    }
    .barcode-wrap {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-top: 0.3mm;
    }
    .barcode-wrap svg {
      display: block;
      max-width: 100%;
    }
    .qc-foot {
      font-size: ${isSmall ? "5.2pt" : "6pt"};
      font-family: "Consolas", "Courier New", monospace;
      color: #222;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    @media print {
      html, body { background: #fff; }
      .toolbar { display: none !important; }
      .preview-wrap { display: block; padding: 0; gap: 0; }
      .label-page { border: none; margin: 0; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div>
      <b>Tem dán Lô ${escHtml(lot.lot_code)}</b> · ${escHtml(lot.item_code)} · Khổ <b>${preset.label}</b> · Số lượng: <b>${copies} tem</b>
    </div>
    <button onclick="window.print()">🖨️ In ${copies} Tem (${preset.label})</button>
  </div>
  <div class="preview-wrap">
    ${allLabels}
  </div>
</body>
</html>`;
}

export function LotLabelPrintModal({ lot, onClose }: { lot: PrintableLotInfo; onClose: () => void }) {
  const [size, setSize] = useState<LotLabelSizeKey>(() => {
    if (typeof window !== "undefined") {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "35x22" || saved === "50x25") return saved;
    }
    return "50x25";
  });
  const [copies, setCopies] = useState("1");
  const [showBarcode, setShowBarcode] = useState(true);

  const preset = SIZE_PRESETS[size];
  const copiesNum = Math.min(200, Math.max(1, Math.floor(Number(copies) || 1)));
  const st = statusBadgeText(lot.status);
  const expText = lot.expiry_date ? fmtDate(lot.expiry_date) : "—";
  const mfgText = lot.mfg_date ? fmtDate(lot.mfg_date) : "";
  const isSmall = size === "35x22";

  const handleSizeChange = (next: LotLabelSizeKey) => {
    setSize(next);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, next);
    }
  };

  const handlePrint = () => {
    const html = buildLotLabelPrintHtml(lot, { size, copies: copiesNum, showBarcode });
    renderHtmlToPrintWindow(html);
  };

  return (
    <DetailModal onClose={onClose}>
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4 max-w-xl mx-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
              🏷️ In Tem Dán Lô (QC Pass / Kho)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Lô <b className="font-mono text-sky-700 dark:text-sky-400">{lot.lot_code}</b> — {lot.item_code} ({lot.item_name})
            </p>
          </div>
          <Button variant="ghost" onClick={onClose}>
            Đóng
          </Button>
        </div>

        {/* Chọn khổ tem */}
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(SIZE_PRESETS) as LotLabelSizeKey[]).map((k) => {
            const p = SIZE_PRESETS[k];
            const active = size === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() => handleSizeChange(k)}
                className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
                  active
                    ? "border-sky-500 bg-sky-50 dark:bg-sky-950/50 ring-2 ring-sky-200 dark:ring-sky-900"
                    : "border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                }`}
              >
                <div className="text-xs font-extrabold text-slate-900 dark:text-white">📐 Khổ {p.label}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">{p.desc}</div>
              </button>
            );
          })}
        </div>

        {/* Số lượng tem & tùy chọn mã vạch */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Số lượng tem cần in
            </label>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={200}
                className={`${inputClass} !w-24 font-mono font-bold text-center`}
                value={copies}
                onChange={(e) => setCopies(e.target.value)}
              />
              {[1, 2, 5, 10].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setCopies(String(n))}
                  className={`px-2 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                    copiesNum === n
                      ? "bg-sky-600 text-white border-sky-600"
                      : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100"
                  }`}
                >
                  ×{n}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer pb-2">
            <input
              type="checkbox"
              checked={showBarcode}
              onChange={(e) => setShowBarcode(e.target.checked)}
              className="w-4 h-4 rounded"
            />
            <span>In kèm mã vạch Code-128 của Số Lô</span>
          </label>
        </div>

        {/* Xem trước trực quan tỷ lệ phóng đại 3x */}
        <div className="rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 flex flex-col items-center gap-2">
          <div className="text-[11px] font-semibold text-slate-500">
            Xem trước phôi tem ({preset.label} · phóng to để dễ kiểm tra)
          </div>
          <div
            className="bg-white text-black border border-dashed border-slate-400 shadow-xs flex flex-col justify-between overflow-hidden"
            style={{
              width: `${preset.wMm * 5.2}px`,
              height: `${preset.hMm * 5.2}px`,
              padding: isSmall ? "6px 7px" : "8px 10px",
              fontFamily: "Arial, Helvetica, sans-serif",
            }}
          >
            <div className="flex items-center justify-between gap-1 leading-none">
              <span className={`font-mono font-extrabold truncate ${isSmall ? "text-[11px]" : "text-[13px]"}`}>
                {lot.item_code}
              </span>
              <span
                className={`font-extrabold rounded px-1.5 py-0.5 shrink-0 ${
                  isSmall ? "text-[8px]" : "text-[10px]"
                } ${st.pass ? "bg-black text-white" : "border border-black text-black"}`}
              >
                {st.text}
              </span>
            </div>
            <div className={`font-semibold truncate leading-tight ${isSmall ? "text-[9.5px]" : "text-[11px]"}`}>
              {lot.item_name}
            </div>
            <div className={`font-mono flex items-center justify-between gap-1 leading-none ${isSmall ? "text-[10px]" : "text-[12px]"}`}>
              <span className="truncate">
                <b>LOT:</b> {lot.lot_code}
              </span>
              {!isSmall && lot.mfr_lot_no && lot.mfr_lot_no !== lot.lot_code && (
                <span className="text-[9.5px] text-slate-700 truncate">NSX: {lot.mfr_lot_no}</span>
              )}
            </div>
            <div className={`flex items-center justify-between gap-1 leading-none ${isSmall ? "text-[9px]" : "text-[10.5px]"}`}>
              {mfgText ? <span>NSX: {mfgText}</span> : <span />}
              <span className="font-bold">HSD: {expText}</span>
              {!isSmall && (lot.warehouse_code || lot.location_code) && (
                <span className="font-mono text-[9.5px]">
                  {[lot.warehouse_code, lot.location_code].filter(Boolean).join("·")}
                </span>
              )}
            </div>
            {showBarcode && (
              <div
                className="w-full flex justify-center overflow-hidden pt-0.5"
                dangerouslySetInnerHTML={{
                  __html: barcode128SvgMarkup(lot.lot_code, isSmall ? 18 : 22)
                    .replace(/border:1px solid #cbd5e1;?/g, "")
                    .replace(/padding:2px 4px;?/g, "padding:0;"),
                }}
              />
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Hủy
          </Button>
          <Button onClick={handlePrint}>
            🖨️ In {copiesNum} Tem ({preset.label})
          </Button>
        </div>
      </div>
    </DetailModal>
  );
}
