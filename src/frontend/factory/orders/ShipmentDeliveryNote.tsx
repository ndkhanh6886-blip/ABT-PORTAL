"use client";

import React, { useEffect, useState } from "react";
import { writeSafePrintDocument } from "@/frontend/utils/safePrint";
import { internalShipmentReceiver } from "@/frontend/utils/internalOrder";
import { fmtDate, fmtDateTime, fmtQty } from "../api";
import { Button, Table } from "../ui";

export interface ShipmentLineRecord {
  id: string;
  order_line_id: string;
  item_id: string | null;
  item_code: string | null;
  kd_item_code: string | null;
  item_name: string | null;
  /** Tên trình tự hiển thị kèm khi xem Phiếu giao Oligo ở chế độ Theo mã hàng (VD: 27F, 1492R, S_16...). */
  sequence_name?: string | null;
  /** Chuỗi trình tự 5'-3' hiển thị bên dưới tên trình tự trên phiếu giao Oligo (ẩn với Amplicon dài). */
  sequence_5_3?: string | null;
  unit: string | null;
  base_uom: string | null;
  qty: number;
  ordered_qty: number | null;
  transfer_price: number | null;
  lot_id: string | null;
  lot_code: string | null;
  mfg_date: string | null;
  expiry_date: string | null;
  location_code: string | null;
}

export interface ShipmentRecord {
  id: string;
  code: string;
  order_id: string;
  status: string;
  ship_mode: string;
  created_at: string;
  delivered_at?: string | null;
  kd_acknowledged_at?: string | null;
  kd_inbound_code: string | null;
  notes?: string | null;
  version?: number;
  warehouse_id?: string | null;
  warehouse_code: string | null;
  warehouse_name?: string | null;
  stock_document_id?: string | null;
  stock_doc_code?: string | null;
  created_by_name?: string | null;
  order_code?: string | null;
  kd_po_code?: string | null;
  kd_so_code?: string | null;
  /** Nơi nhận khi phòng Oligo bàn giao / nhập kho cho phòng ban nội bộ. */
  delivery_recipient?: string | null;
  ship_to?: { name?: string; address?: string; receiver?: string; phone?: string } | null;
  requested_date?: string | null;
  committed_date?: string | null;
  order_notes?: string | null;
  org_unit_id?: string | null;
  org_unit_code?: string | null;
  org_unit_name?: string | null;
  module_key?: string | null;
  lines?: ShipmentLineRecord[];
  /** Chỉ có ở Phiếu giao hàng Oligo: danh sách theo từng mã đặt hàng (ĐVT Base / SKU PO). */
  item_lines?: ShipmentLineRecord[];
}

export type OligoNoteMode = "sequence" | "item";

export const SHIPMENT_STATUS_LABELS: Record<string, string> = {
  POSTED: "Đã xuất giao",
  DELIVERED: "Đã giao khách",
  ACKNOWLEDGED: "KD đã xác nhận nhận hàng",
};

/** Nhãn trạng thái phiếu: phiếu giao phòng ban nội bộ không qua Kinh doanh. */
export function shipmentStatusLabel(s: ShipmentRecord): string {
  if (s.status === "ACKNOWLEDGED" && internalShipmentReceiver(s)) return "Đã bàn giao nội bộ";
  return SHIPMENT_STATUS_LABELS[s.status] || s.status;
}

function escHtml(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtMoneyVnd(n: number): string {
  if (!Number.isFinite(n)) return "0";
  return Math.round(n).toLocaleString("vi-VN");
}

function buildShipmentDeliveryNoteHtml(
  s: ShipmentRecord,
  hidePrices: boolean,
  oligoMode: OligoNoteMode = "sequence"
): string {
  const isOligo = s.module_key === "OLIGO";
  const bySequence = isOligo && oligoMode === "sequence";
  const lines = bySequence
    ? (Array.isArray(s.lines) ? s.lines : [])
    : isOligo && Array.isArray(s.item_lines) && s.item_lines.length > 0
      ? s.item_lines
      : (Array.isArray(s.lines) ? s.lines : []);
  const totalQty = lines.reduce((acc, l) => acc + Number(l.qty || 0), 0);
  const totalValue = lines.reduce(
    (acc, l) => acc + Number(l.qty || 0) * Number(l.transfer_price || 0),
    0
  );

  const isDropShip = s.ship_mode === "DROP_SHIP";
  const internalReceiver = internalShipmentReceiver(s);
  const receiverTitle = isDropShip
    ? s.ship_to?.name || "Khách hàng (Giao thẳng)"
    : internalReceiver || "Kho Kinh Doanh — Khối Kinh Doanh ABT";
  const receiverMeta = isDropShip
    ? [
        s.ship_to?.receiver ? `Người nhận: ${s.ship_to.receiver}` : "",
        s.ship_to?.phone ? `SĐT: ${s.ship_to.phone}` : "",
        s.ship_to?.address ? `Địa chỉ: ${s.ship_to.address}` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : internalReceiver
      ? `Giao nhận nội bộ giữa ${s.org_unit_name || "Nhà máy"} và nơi nhận`
      : "Giao nhận nội bộ từ Kho Thành phẩm Nhà máy sang Kho Kinh doanh";

  const colCount = (bySequence ? 6 : 7) + (hidePrices ? 0 : 2);
  const rowsHtml =
    lines.length === 0
      ? `<tr><td colspan="${colCount}" style="text-align:center;color:#64748b;padding:16px">Chưa có dòng mặt hàng trên phiếu giao này.</td></tr>`
      : lines
          .map((l, idx) => {
            const code = l.kd_item_code || l.item_code || "—";
            const name = l.item_name || "—";
            const unit = bySequence ? "Ống" : (l.unit || l.base_uom || "ĐV");
            const qty = Number(l.qty || 0);
            const price = Number(l.transfer_price || 0);
            const amount = qty * price;
            const dateRange =
              l.mfg_date || l.expiry_date
                ? `${l.mfg_date ? fmtDate(l.mfg_date) : "—"}<br/><span style="color:#475569">HSD: ${
                    l.expiry_date ? fmtDate(l.expiry_date) : "—"
                  }</span>`
                : "—";
            const seqDisplay = bySequence && l.sequence_5_3
              ? /^5['’`´]-/i.test(l.sequence_5_3)
                ? l.sequence_5_3
                : `5'-${l.sequence_5_3}-3'`
              : "";
            return `<tr>
              <td style="text-align:center">${idx + 1}</td>
              ${bySequence ? "" : `<td class="mono" style="font-weight:700">${escHtml(code)}</td>`}
              <td>
                <div class="wrap-cell" style="font-weight:600">${escHtml(name)}</div>
                ${
                  !bySequence && l.sequence_name
                    ? `<div class="wrap-cell" style="font-size:10.5px;color:#0f172a;margin-top:2px">Tên trình tự: <b class="mono">${escHtml(l.sequence_name)}</b></div>`
                    : ""
                }
                ${
                  seqDisplay
                    ? `<div class="mono wrap-cell" style="font-size:10px;color:#475569;margin-top:2px">${escHtml(seqDisplay)}</div>`
                    : ""
                }
                ${
                  l.location_code
                    ? `<div style="font-size:10px;color:#64748b">Vị trí xuất: ${escHtml(l.location_code)}</div>`
                    : ""
                }
              </td>
              <td style="text-align:center">${escHtml(unit)}</td>
              <td class="mono wrap-cell" style="font-weight:700;text-align:center;color:#0369a1">${escHtml(l.lot_code || "—")}</td>
              <td style="text-align:center;font-size:10.5px">${dateRange}</td>
              <td class="mono nowrap" style="text-align:right;font-weight:800">${escHtml(fmtQty(qty))}</td>
              ${
                hidePrices
                  ? ""
                  : `<td class="mono nowrap" style="text-align:right">${price > 0 ? escHtml(fmtMoneyVnd(price)) : "—"}</td>
                     <td class="mono nowrap" style="text-align:right;font-weight:700">${amount > 0 ? escHtml(fmtMoneyVnd(amount)) : "—"}</td>`
              }
            </tr>`;
          })
          .join("");

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>Phiếu Giao Hàng ${escHtml(s.code)}</title>
  <style>
    @page { size: A4 portrait; margin: 12mm 14mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Segoe UI", Arial, Helvetica, sans-serif;
      color: #0f172a;
      font-size: 12px;
      line-height: 1.45;
      margin: 0;
      padding: 56px 16px 24px;
      background: #f8fafc;
    }
    .sheet {
      max-width: 820px;
      margin: 0 auto;
      background: #ffffff;
      padding: 24px 28px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
    }
    .hdr {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid #0f172a;
      padding-bottom: 10px;
      margin-bottom: 14px;
    }
    .company-name { font-size: 14px; font-weight: 800; color: #0c4a6e; text-transform: uppercase; }
    .company-sub { font-size: 11px; color: #475569; margin-top: 2px; }
    .doc-box { text-align: right; font-size: 11px; }
    .doc-code { font-family: Consolas, monospace; font-size: 15px; font-weight: 800; color: #0369a1; }
    .title {
      text-align: center;
      margin: 8px 0 14px;
    }
    .title h1 {
      margin: 0;
      font-size: 18px;
      font-weight: 900;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      color: #0f172a;
    }
    .title .sub {
      font-size: 11.5px;
      color: #475569;
      margin-top: 3px;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px 18px;
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 10px 14px;
      margin-bottom: 14px;
      font-size: 12px;
    }
    .meta-grid .full { grid-column: 1 / -1; }
    .meta-label { color: #475569; font-weight: 600; }
    table {
      width: 100%;
      table-layout: fixed;
      border-collapse: collapse;
      margin-top: 4px;
      font-size: 11px;
    }
    th, td {
      border: 1px solid #94a3b8;
      padding: 5px 6px;
      vertical-align: top;
      overflow-wrap: break-word;
      word-break: break-word;
    }
    .wrap-cell {
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .nowrap {
      white-space: nowrap;
      word-break: normal;
      overflow-wrap: normal;
    }
    th {
      background: #e2e8f0;
      color: #0f172a;
      font-weight: 800;
      text-align: center;
      font-size: 11px;
    }
    tfoot td {
      background: #f1f5f9;
      font-weight: 800;
    }
    .mono { font-family: Consolas, "Courier New", monospace; }
    .note-box {
      margin-top: 12px;
      padding: 8px 12px;
      border: 1px dashed #94a3b8;
      border-radius: 6px;
      font-size: 11.5px;
      background: #fffbeb;
    }
    .sig-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 12px;
      margin-top: 26px;
      text-align: center;
      page-break-inside: avoid;
    }
    .sig-title { font-weight: 800; font-size: 11.5px; text-transform: uppercase; }
    .sig-sub { font-size: 10.5px; color: #64748b; font-style: italic; margin-top: 2px; }
    .sig-space { height: 64px; }
    .sig-name { font-weight: 700; font-size: 11.5px; }
    @media print {
      body { background: #fff; padding: 0; }
      .sheet { border: none; border-radius: 0; padding: 0; max-width: 100%; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="hdr">
      <div>
        <div class="company-name">CÔNG TY TNHH GIẢI PHÁP Y SINH ABT</div>
        <div class="company-sub">Khối Kỹ Thuật – Nhà Máy Sản Xuất (ISO 13485)</div>
        <div class="company-sub">Đơn vị xuất giao: <b>${escHtml(s.org_unit_name || "Nhà máy ABT")}</b></div>
      </div>
      <div class="doc-box">
        <div>Số phiếu giao hàng:</div>
        <div class="doc-code">${escHtml(s.code)}</div>
        ${s.stock_doc_code ? `<div>Phiếu xuất kho: <b class="mono">${escHtml(s.stock_doc_code)}</b></div>` : ""}
        <div>Ngày xuất: <b>${escHtml(fmtDateTime(s.created_at))}</b></div>
      </div>
    </div>

    <div class="title">
      <h1>${isDropShip ? "PHIẾU XUẤT KHO KIÊM BIÊN BẢN GIAO HÀNG" : "PHIẾU XUẤT KHO KIÊM BIÊN BẢN GIAO HÀNG NỘI BỘ"}</h1>
      <div class="sub">
        Trạng thái: <b>${escHtml(shipmentStatusLabel(s))}</b>
        ${s.kd_inbound_code ? ` · Mã nhập Kho KD: <b class="mono">${escHtml(s.kd_inbound_code)}</b>` : ""}
      </div>
    </div>

    <div class="meta-grid">
      <div><span class="meta-label">Đơn nội bộ:</span> <b class="mono">${escHtml(s.order_code || "—")}</b></div>
      <div><span class="meta-label">PO Kinh doanh:</span> <b class="mono">${escHtml(s.kd_po_code || "—")}</b>${s.kd_so_code ? ` (SO: <span class="mono">${escHtml(s.kd_so_code)}</span>)` : ""}</div>
      <div><span class="meta-label">Kho xuất hàng:</span> <b class="mono">${escHtml(s.warehouse_code || "—")}</b>${s.warehouse_name ? ` — ${escHtml(s.warehouse_name)}` : ""}</div>
      <div><span class="meta-label">Hình thức giao:</span> <b>${isDropShip ? "Giao thẳng Khách hàng (DROP_SHIP)" : internalReceiver ? "Giao nội bộ phòng ban" : "Giao về Kho Kinh Doanh (TO_KD)"}</b></div>
      <div class="full"><span class="meta-label">Đơn vị / Người nhận:</span> <b>${escHtml(receiverTitle)}</b>${receiverMeta ? `<div style="font-size:11px;color:#475569;margin-top:2px">${escHtml(receiverMeta)}</div>` : ""}</div>
      ${s.committed_date ? `<div><span class="meta-label">Ngày cam kết giao:</span> <b>${escHtml(fmtDate(s.committed_date))}</b></div>` : ""}
      ${s.created_by_name ? `<div><span class="meta-label">Người lập phiếu:</span> <b>${escHtml(s.created_by_name)}</b></div>` : ""}
    </div>

    <table>
      <thead>
        <tr>
          <th class="nowrap" style="width:36px">STT</th>
          ${bySequence ? "" : `<th style="width:78px">Mã hàng</th>`}
          <th>${bySequence ? "Tên trình tự / Trình tự (5'-3')" : "Tên sản phẩm / Quy cách"}</th>
          <th style="width:44px">ĐVT</th>
          <th style="width:94px">Số Lô (LOT)</th>
          <th style="width:82px">NSX / HSD</th>
          <th style="width:48px">SL giao</th>
          ${
            hidePrices
              ? ""
              : `<th style="width:82px">Đơn giá (VNĐ)</th>
                 <th style="width:98px">Thành tiền (VNĐ)</th>`
          }
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
      <tfoot>
        <tr>
          <td colspan="${bySequence ? 5 : 6}" style="text-align:right">TỔNG CỘNG (${lines.length} ${bySequence ? "trình tự" : "dòng hàng"}):</td>
          <td class="mono nowrap" style="text-align:right">${escHtml(fmtQty(totalQty))}</td>
          ${
            hidePrices
              ? ""
              : `<td></td>
                 <td class="mono nowrap" style="text-align:right;color:#0c4a6e">${totalValue > 0 ? escHtml(fmtMoneyVnd(totalValue)) + " đ" : "—"}</td>`
          }
        </tr>
      </tfoot>
    </table>

    ${
      s.notes || s.order_notes
        ? `<div class="note-box">
             ${s.notes ? `<div><b>Ghi chú phiếu giao:</b> ${escHtml(s.notes)}</div>` : ""}
             ${s.order_notes ? `<div><b>Ghi chú đơn nội bộ:</b> ${escHtml(s.order_notes)}</div>` : ""}
           </div>`
        : ""
    }

    <div style="margin-top:10px;font-size:11px;color:#475569">
      Hai bên đã kiểm đếm đủ số lượng, đúng mã hàng, đúng số lô (LOT), hạn sử dụng và tình trạng bảo quản nguyên vẹn khi bàn giao.
    </div>

    <div class="sig-grid">
      <div>
        <div class="sig-title">Người lập phiếu</div>
        <div class="sig-sub">(Ký, ghi rõ họ tên)</div>
        <div class="sig-space"></div>
        <div class="sig-name">${escHtml(s.created_by_name || "")}</div>
      </div>
      <div>
        <div class="sig-title">Thủ kho / Bên giao</div>
        <div class="sig-sub">(Ký, ghi rõ họ tên)</div>
        <div class="sig-space"></div>
        <div class="sig-name"></div>
      </div>
      <div>
        <div class="sig-title">Người giao nhận</div>
        <div class="sig-sub">(Ký, ghi rõ họ tên)</div>
        <div class="sig-space"></div>
        <div class="sig-name"></div>
      </div>
      <div>
        <div class="sig-title">Bên nhận hàng</div>
        <div class="sig-sub">(Ký, xác nhận đủ SL &amp; LOT)</div>
        <div class="sig-space"></div>
        <div class="sig-name"></div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

export function printShipmentDeliveryNote(
  s: ShipmentRecord,
  options?: { hidePrices?: boolean; oligoMode?: OligoNoteMode }
) {
  const hidePrices = Boolean(options?.hidePrices);
  const isOligo = s.module_key === "OLIGO";
  const initialMode: OligoNoteMode = options?.oligoMode ?? "sequence";

  let primaryHtml: string;
  let alternates: { label: string; html: string }[];

  if (isOligo) {
    const seqWithPrice = buildShipmentDeliveryNoteHtml(s, false, "sequence");
    const seqNoPrice = buildShipmentDeliveryNoteHtml(s, true, "sequence");
    const itemWithPrice = buildShipmentDeliveryNoteHtml(s, false, "item");
    const itemNoPrice = buildShipmentDeliveryNoteHtml(s, true, "item");
    primaryHtml =
      initialMode === "item"
        ? hidePrices
          ? itemNoPrice
          : itemWithPrice
        : hidePrices
          ? seqNoPrice
          : seqWithPrice;
    const allOpts = [
      { key: "sequence:0", label: "Theo trình tự (Có giá)", html: seqWithPrice },
      { key: "sequence:1", label: "Theo trình tự (Không giá)", html: seqNoPrice },
      { key: "item:0", label: "Theo mã hàng (Có giá)", html: itemWithPrice },
      { key: "item:1", label: "Theo mã hàng (Không giá)", html: itemNoPrice },
    ];
    const primaryKey = `${initialMode}:${hidePrices ? 1 : 0}`;
    alternates = [
      ...allOpts.filter((o) => o.key === primaryKey),
      ...allOpts.filter((o) => o.key !== primaryKey),
    ].map(({ label, html }) => ({ label, html }));
  } else {
    const htmlWithPrice = buildShipmentDeliveryNoteHtml(s, false, "item");
    const htmlNoPrice = buildShipmentDeliveryNoteHtml(s, true, "item");
    primaryHtml = hidePrices ? htmlNoPrice : htmlWithPrice;
    alternates = hidePrices
      ? [
          { label: "Không giá", html: htmlNoPrice },
          { label: "Có giá", html: htmlWithPrice },
        ]
      : [
          { label: "Có giá", html: htmlWithPrice },
          { label: "Không giá", html: htmlNoPrice },
        ];
  }

  const w = window.open("", "_blank", "width=960,height=860");
  if (!w) {
    window.alert("Trình duyệt đang chặn cửa sổ bật lên (popup). Vui lòng cho phép popup để in Phiếu Giao Hàng.");
    return;
  }
  writeSafePrintDocument(w, primaryHtml, {
    title: `Phiếu Giao Hàng ${s.code}`,
    orientation: "portrait",
    autoPrint: false,
    alternates,
  });
}

export function ShipmentDetailModal({
  shipment,
  onClose,
  onOpenOrder,
  extraActions,
}: {
  shipment: ShipmentRecord;
  onClose: () => void;
  onOpenOrder?: (orderId: string) => void;
  extraActions?: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const isDropShip = shipment.ship_mode === "DROP_SHIP";
  const isOligo = shipment.module_key === "OLIGO";
  const [oligoMode, setOligoMode] = useState<OligoNoteMode>("sequence");
  const bySequence = isOligo && oligoMode === "sequence";
  const lines = bySequence
    ? (Array.isArray(shipment.lines) ? shipment.lines : [])
    : isOligo && Array.isArray(shipment.item_lines) && shipment.item_lines.length > 0
      ? shipment.item_lines
      : (Array.isArray(shipment.lines) ? shipment.lines : []);
  const totalQty = lines.reduce((acc, l) => acc + Number(l.qty || 0), 0);
  const totalValue = lines.reduce(
    (acc, l) => acc + Number(l.qty || 0) * Number(l.transfer_price || 0),
    0
  );

  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-[2px] flex items-start justify-center overflow-y-auto p-3 sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl my-2 sm:my-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 bg-sky-50/80 dark:bg-sky-950/40 border-b border-slate-200 dark:border-slate-800">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                🚚 Phiếu Xuất Giao Hàng{" "}
                <span className="font-mono text-sky-700 dark:text-sky-400">{shipment.code}</span>
              </span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300">
                {shipmentStatusLabel(shipment)}
              </span>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Xuất lúc {fmtDateTime(shipment.created_at)}
              {shipment.created_by_name ? ` · Người lập: ${shipment.created_by_name}` : ""}
              {shipment.stock_doc_code ? ` · Phiếu kho: ${shipment.stock_doc_code}` : ""}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {isOligo && (
              <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setOligoMode("sequence")}
                  className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                    oligoMode === "sequence"
                      ? "bg-sky-600 text-white"
                      : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  Theo trình tự (Ống)
                </button>
                <button
                  type="button"
                  onClick={() => setOligoMode("item")}
                  className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                    oligoMode === "item"
                      ? "bg-sky-600 text-white"
                      : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  Theo mã hàng (Base)
                </button>
              </div>
            )}
            <Button onClick={() => printShipmentDeliveryNote(shipment, { hidePrices: false, oligoMode })}>
              🖨️ In Phiếu Giao (A4)
            </Button>
            <Button
              variant="secondary"
              onClick={() => printShipmentDeliveryNote(shipment, { hidePrices: true, oligoMode })}
              title="In phiếu giao hàng không hiển thị đơn giá chuyển giao (dùng cho giao nhận / giao thẳng khách)"
            >
              🖨️ In không giá
            </Button>
            {onOpenOrder && shipment.order_id && (
              <Button variant="ghost" onClick={() => onOpenOrder(shipment.order_id)}>
                📋 Mở Đơn {shipment.order_code || ""}
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              Đóng
            </Button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
            <div>
              <div className="text-[11px] text-slate-500">Đơn nội bộ / PO Kinh doanh</div>
              <div className="font-mono font-bold text-slate-900 dark:text-slate-100">
                {shipment.order_code || "—"} · {shipment.kd_po_code || "—"}
              </div>
              {shipment.kd_so_code && (
                <div className="text-[11px] text-slate-500 font-mono">SO: {shipment.kd_so_code}</div>
              )}
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Đơn vị xuất &amp; Kho xuất</div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                {shipment.org_unit_name || "Nhà máy ABT"}
              </div>
              <div className="font-mono text-[11px] text-sky-700 dark:text-sky-400">
                Kho: {shipment.warehouse_code || "—"}
                {shipment.warehouse_name ? ` (${shipment.warehouse_name})` : ""}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Hình thức &amp; Đơn vị nhận</div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                {isDropShip
                  ? `Giao thẳng: ${shipment.ship_to?.name || "Khách hàng"}`
                  : internalShipmentReceiver(shipment) || "Giao về Kho Kinh Doanh (TO_KD)"}
              </div>
              {shipment.kd_inbound_code && (
                <div className="text-[11px] text-emerald-700 dark:text-emerald-400 font-mono font-semibold">
                  ✓ KD đã nhập kho: {shipment.kd_inbound_code}
                </div>
              )}
              {isDropShip && shipment.ship_to?.address && (
                <div className="text-[11px] text-slate-500">{shipment.ship_to.address}</div>
              )}
            </div>
          </div>

          {shipment.notes && (
            <div className="px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200">
              <b>Ghi chú phiếu giao:</b> {shipment.notes}
            </div>
          )}

          {lines.length === 0 ? (
            <div className="py-6 text-center text-slate-400">
              Chưa có dòng hàng hóa chi tiết trên phiếu giao này.
            </div>
          ) : (
            <Table
              head={[
                "#",
                bySequence ? "Tên trình tự / Số base" : "Mã & Tên sản phẩm",
                "Số Lô (LOT)",
                "NSX / HSD",
                "SL giao",
                "Đơn giá chuyển giao",
                "Thành tiền",
              ]}
            >
              {lines.map((l, idx) => {
                const qty = Number(l.qty || 0);
                const price = Number(l.transfer_price || 0);
                return (
                  <tr key={`${l.id}-${idx}`}>
                    <td className="py-2 pr-2 font-mono text-slate-400">{idx + 1}</td>
                    <td className="py-2 pr-3 max-w-[300px]">
                      <div className="font-semibold text-slate-900 dark:text-slate-100 break-words [overflow-wrap:anywhere]">
                        {bySequence ? (
                          l.item_name || "—"
                        ) : (
                          <>
                            <span className="font-mono font-bold">{l.kd_item_code || l.item_code}</span> —{" "}
                            {l.item_name || "—"}
                          </>
                        )}
                      </div>
                      {!bySequence && l.sequence_name && (
                        <div className="text-[11px] text-slate-700 dark:text-slate-300 break-words [overflow-wrap:anywhere] mt-0.5">
                          Tên trình tự: <b className="font-mono">{l.sequence_name}</b>
                        </div>
                      )}
                      {bySequence && l.sequence_5_3 && (
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 break-all mt-0.5">
                          {/^5['’`´]-/i.test(l.sequence_5_3) ? l.sequence_5_3 : `5'-${l.sequence_5_3}-3'`}
                        </div>
                      )}
                      {l.location_code && (
                        <div className="text-[11px] text-slate-500">Vị trí xuất: {l.location_code}</div>
                      )}
                    </td>
                    <td className="py-2 pr-3 font-mono font-bold text-sky-700 dark:text-sky-400 whitespace-nowrap">
                      {l.lot_code || "—"}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px] whitespace-nowrap text-slate-600 dark:text-slate-300">
                      {l.mfg_date ? fmtDate(l.mfg_date) : "—"} → {l.expiry_date ? fmtDate(l.expiry_date) : "—"}
                    </td>
                    <td className="py-2 pr-3 font-mono font-bold whitespace-nowrap">
                      {fmtQty(qty)} {bySequence ? "Ống" : (l.unit || l.base_uom || "")}
                    </td>
                    <td className="py-2 pr-3 font-mono whitespace-nowrap">
                      {price > 0 ? `${fmtMoneyVnd(price)} đ` : "—"}
                    </td>
                    <td className="py-2 pr-2 font-mono font-bold whitespace-nowrap">
                      {qty * price > 0 ? `${fmtMoneyVnd(qty * price)} đ` : "—"}
                    </td>
                  </tr>
                );
              })}
            </Table>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="text-slate-600 dark:text-slate-300">
              Tổng cộng: <b>{lines.length} dòng hàng</b> · Tổng SL: <b className="font-mono">{fmtQty(totalQty)}</b>
              {totalValue > 0 && (
                <>
                  {" "}
                  · Tổng giá trị chuyển giao:{" "}
                  <b className="font-mono text-sky-700 dark:text-sky-400">{fmtMoneyVnd(totalValue)} đ</b>
                </>
              )}
            </div>
            {extraActions}
          </div>
        </div>
      </div>
    </div>
  );
}
