"use client";

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionBar, type AllowedAction } from "../actions";
import { api, fmtDate, fmtDateTime, fmtQty, useFactoryMe, vnToday } from "../api";
import { Button, Card, DetailModal, Empty, ErrorNote, inputClass, Pager, StatusBadge, Table, usePagination } from "../ui";
import {
  getPoTrackingMeta,
  PO_TRACKING_STAGES,
  type PoTrackingHistoryEntry,
  type PoTrackingStage,
} from "./poTracking";

const PO_STATUS: Record<string, [string, string]> = {
  DRAFT: ["PENDING_QC", "Nháp"],
  ISSUED: ["QUARANTINE", "Đã phát hành"],
  PARTIALLY_RECEIVED: ["ON_HOLD", "Nhận một phần"],
  RECEIVED: ["RELEASED", "Đã nhận đủ"],
  CLOSED: ["EXPIRED", "Đã đóng"],
  CANCELLED: ["EXPIRED", "Đã hủy"],
};
const INTERNAL_PO_STATUS: Record<string, [string, string]> = {
  RECEIVED: ["QUARANTINE", "Chờ nhận đơn"],
  ACCEPTED: ["PENDING_QC", "Đã nhận đơn"],
  IN_PRODUCTION: ["PENDING_QC", "Đang sản xuất"],
  READY: ["RELEASED", "Sẵn sàng giao"],
  PARTIALLY_DELIVERED: ["ON_HOLD", "Giao một phần"],
  DELIVERED: ["RELEASED", "Đã giao đủ"],
  CLOSED: ["EXPIRED", "Đã đóng"],
  REJECTED: ["REJECTED", "Từ chối"],
  CANCELLED: ["EXPIRED", "Đã hủy"],
};
const INTERNAL_MODULE_LABEL: Record<string, string> = {
  KIT: "🧪 Phòng Sản xuất Kit",
  OLIGO: "🧬 Phòng Tổng hợp Oligo",
  DEVICE: "⚙️ Phòng Kỹ thuật – Thiết bị",
};
const ACTION_LABEL = { issue: "Phát hành đơn", cancel: "Hủy đơn", close: "Đóng đơn", short_close: "Đóng đơn (thiếu hàng)" };

const DOC_TYPE_LABELS: Record<string, string> = {
  RECEIPT: "📥 Nhập kho (NK)",
  TRANSFER: "🔄 Điều chuyển / Cấp phát",
  ISSUE: "⚙️ Xuất kho sử dụng (XK)",
  RETURN: "↩️ Nhập hoàn kho",
  ADJUSTMENT: "⚖️ Điều chỉnh tồn",
  COUNT_ADJUST: "📋 Kiểm kê",
};

const REASON_LABELS: Record<string, string> = {
  PURCHASE: "Nhập mua từ Nhà cung cấp",
  PUTAWAY: "Đưa từ Biệt trữ lên Kệ chính (Sau giải phóng IQC)",
  RELOCATE: "Chuyển vị trí kệ trong kho",
  DEPT_SUPPLY: "Cấp phát từ Kho Tổng sang Kho Phòng",
  INTER_WAREHOUSE: "Điều chuyển liên kho",
  REPLENISHMENT: "Bổ sung định mức kho nhánh",
  PRODUCTION: "Xuất vào Lệnh sản xuất / Lắp ráp",
  RND: "Xuất nghiên cứu R&D",
  QC_SAMPLE: "Xuất lấy mẫu kiểm định QC",
  SCRAP: "Xuất hủy",
  RETURN_TO_SUPPLIER: "Xuất trả Nhà cung cấp",
};

interface PoLine {
  id: string;
  line_no: number;
  item_code: string;
  item_name: string;
  item_type?: string | null;
  tracking: string;
  storage_condition?: string | null;
  item_notes?: string | null;
  supplier_item_code?: string | null;
  uom: string;
  qty_ordered: string;
  qty_received: string;
  unit_price: string;
  vat_rate: string;
  warehouse_code: string;
  warehouse_name?: string;
  pr_code: string;
  pr_line_notes?: string | null;
  oligo_raw_sequence?: string | null;
  oligo_normalized_sequence?: string | null;
  oligo_base_count?: number | null;
  oligo_product_type?: string | null;
  oligo_scale_code?: string | null;
  oligo_purification?: string | null;
  oligo_format?: string | null;
  oligo_modifications?: string[] | null;
}

interface ParsedPoOligoInfo {
  isOligo: boolean;
  name: string;
  sequence: string;
  role: string;
  scale: string;
  purification: string;
  format: string;
  modifications: string;
  mfrCode: string;
  mfrName: string;
  mfrBrand: string;
  cleanNotes: string;
}

function parsePoLineOligoInfo(l: PoLine): ParsedPoOligoInfo {
  const rawPrNotes = String(l.pr_line_notes || "").trim();
  const rawItemNotes = String(l.item_notes || "").trim();
  const combinedNotes = rawPrNotes || rawItemNotes;
  const tagMatch = combinedNotes.match(/\[OLIGO_SEQ:\s*([^\]]+)\]/i);
  const kv: Record<string, string> = {};
  if (tagMatch?.[1]) {
    for (const part of tagMatch[1].split("|")) {
      const idx = part.indexOf("=");
      if (idx > 0) {
        kv[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
      }
    }
  }
  const mfrMatch = `${rawPrNotes} ${rawItemNotes}`.match(/\[MFR_INFO:\s*([^\]]+)\]/i);
  const mfrKv: Record<string, string> = {};
  if (mfrMatch?.[1]) {
    for (const part of mfrMatch[1].split("|")) {
      const idx = part.indexOf("=");
      if (idx > 0) {
        mfrKv[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
      }
    }
  }
  const seqFromNotes = kv.seq || "";
  const seqFromDb = l.oligo_raw_sequence || l.oligo_normalized_sequence || "";
  const sequence = seqFromNotes || seqFromDb;
  const nameLooksOligo = /primer|probe|oligo|amplicon|\bmgb\b|\bfam\b|\bhex\b|\bcy5\b|\bbhq/i.test(
    `${l.item_code} ${l.item_name} ${l.item_type || ""}`
  );
  const isOligo = Boolean(
    tagMatch || sequence || l.item_type === "OLIGO_SERVICE" || nameLooksOligo
  );
  const cleanNotes = combinedNotes
    .replace(/\[OLIGO_SEQ:\s*[^\]]+\]\s*/gi, "")
    .replace(/\[MFR_INFO:\s*[^\]]+\]\s*/gi, "")
    .trim();
  return {
    isOligo,
    name: kv.name || l.item_name || l.item_code,
    sequence,
    role: kv.role || l.oligo_product_type || (isOligo ? (/probe/i.test(`${l.item_name} ${sequence}`) ? "PROBE" : "PRIMER") : ""),
    scale: kv.scale || l.oligo_scale_code || "",
    purification: kv.purif || l.oligo_purification || "",
    format: kv.format || l.oligo_format || "",
    modifications: Array.isArray(l.oligo_modifications) && l.oligo_modifications.length > 0 ? l.oligo_modifications.join(", ") : "",
    mfrCode: mfrKv.code || "",
    mfrName: mfrKv.name || "",
    mfrBrand: mfrKv.brand || "",
    cleanNotes,
  };
}

interface PoReceiptLine {
  id: string;
  gr_code: string;
  received_at: string;
  delivery_note_no: string | null;
  received_by_name: string | null;
  stock_doc_id: string | null;
  stock_doc_code: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  intake_location_code: string | null;
  intake_location_name: string | null;
  intake_is_quarantine: boolean | null;
  item_code: string;
  item_name: string;
  qty: number;
  uom: string;
  lot_id: string | null;
  lot_code: string | null;
  lot_status: string | null;
  mfr_lot_no: string | null;
  mfg_date: string | null;
  expiry_date: string | null;
}

interface PoLotBalance {
  lot_id: string;
  lot_code: string;
  lot_status: string;
  item_code: string;
  item_name: string;
  uom: string;
  warehouse_code: string;
  warehouse_name: string;
  location_code: string;
  location_name: string;
  is_quarantine: boolean;
  qty_on_hand: number;
  qty_reserved: number;
  available: number;
}

interface PoLotMovement {
  line_id: string;
  line_no: number;
  document_id: string;
  document_code: string;
  doc_type: string;
  reason_code: string;
  notes: string | null;
  occurred_at: string;
  doc_warehouse_code: string;
  performed_by_name: string | null;
  item_code: string;
  item_name: string;
  lot_code: string | null;
  lot_status: string | null;
  from_wh_code: string | null;
  from_loc_code: string | null;
  to_wh_code: string | null;
  to_loc_code: string | null;
  qty: number;
  uom: string;
}

interface PoDetail {
  id: string;
  code: string;
  status: string;
  version: number;
  supplier_code: string;
  supplier_name: string;
  order_date: string;
  expected_date: string | null;
  total_amount: string;
  payment_terms: string | null;
  tracking_stage?: PoTrackingStage | null;
  mfr_po_sent_date?: string | null;
  mfr_po_code?: string | null;
  tracking_note?: string | null;
  tracking_updated_at?: string | null;
  tracking_history?: PoTrackingHistoryEntry[];
  lines: PoLine[];
  receipts: {
    id: string;
    code: string;
    received_at: string;
    delivery_note_no: string | null;
    received_by_name: string | null;
    stock_doc_codes?: string[];
  }[];
  receipt_lines?: PoReceiptLine[];
  current_balances?: PoLotBalance[];
  lot_movements?: PoLotMovement[];
  actions: AllowedAction[];
}

interface PoListRow {
  id: string;
  code: string;
  status: string;
  order_date: string;
  expected_date: string | null;
  total_amount: string;
  tracking_stage?: PoTrackingStage | null;
  mfr_po_sent_date?: string | null;
  mfr_po_code?: string | null;
  tracking_note?: string | null;
  tracking_updated_at?: string | null;
  supplier_name: string;
  line_count: number;
  warehouse_codes?: string[];
  items_summary?: {
    item_code: string;
    item_name: string;
    qty_ordered: number;
    qty_received: number;
    uom: string;
    warehouse_code: string;
    pr_code: string;
  }[];
  receipt_docs?: {
    gr_code: string;
    stock_doc_code: string | null;
    warehouse_code: string | null;
    location_code: string | null;
    lot_id: string | null;
    lot_code: string | null;
    lot_status: string | null;
    qty: number;
    uom: string;
    received_at: string;
  }[];
  downstream_moves?: {
    doc_code: string;
    doc_type: string;
    reason_code: string;
    from_wh_code: string | null;
    from_loc_code: string | null;
    to_wh_code: string | null;
    to_loc_code: string | null;
    qty: number;
    uom: string;
    occurred_at: string;
  }[];
  current_stock_places?: {
    warehouse_code: string;
    location_code: string;
    is_quarantine: boolean;
    lot_code: string;
    lot_status: string;
    qty_on_hand: number;
    qty_reserved: number;
    uom: string;
  }[];
}

interface RecvLine {
  qty: string;
  mfr_lot_no: string;
  mfg_date: string;
  expiry_date: string;
  serials: string;
}

function ReceiveForm({ po, onDone }: { po: PoDetail; onDone: () => void }) {
  const [rows, setRows] = useState<Record<string, RecvLine>>({});
  const [noteNo, setNoteNo] = useState("");
  const recv = useMutation({
    mutationFn: () =>
      api<{ code: string; lots: { code: string; qc_required: boolean }[] }>("/api/factory/purchase/receipts", {
        method: "POST",
        idempotent: true,
        json: {
          po_id: po.id,
          delivery_note_no: noteNo || null,
          lines: Object.entries(rows)
            .filter(([, r]) => r.qty)
            .map(([po_line_id, r]) => ({
              po_line_id,
              qty: Number(r.qty.replace(",", ".")),
              mfr_lot_no: r.mfr_lot_no || null,
              mfg_date: r.mfg_date || null,
              expiry_date: r.expiry_date || null,
              serials: r.serials ? r.serials.split(/[\s,;]+/).filter(Boolean) : undefined,
            })),
        },
      }),
    onSuccess: () => {
      setRows({});
      onDone();
    },
  });
  const set = (id: string, p: Partial<RecvLine>) =>
    setRows({ ...rows, [id]: { ...{ qty: "", mfr_lot_no: "", mfg_date: "", expiry_date: "", serials: "" }, ...rows[id], ...p } });
  const open = po.lines.filter((l) => Number(l.qty_received) < Number(l.qty_ordered));
  const fillAllQuick = () => {
    const today = vnToday();
    const next: Record<string, RecvLine> = {};
    for (const l of open) {
      const rem = Math.max(0, Number(l.qty_ordered) - Number(l.qty_received));
      const existing = rows[l.id];
      next[l.id] = {
        qty: String(rem),
        mfr_lot_no: existing?.mfr_lot_no ?? "",
        mfg_date: existing?.mfg_date || today,
        expiry_date: existing?.expiry_date ?? "",
        serials: existing?.serials ?? "",
      };
    }
    setRows(next);
  };

  return (
    <form
      className="flex flex-col gap-2 p-3 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/60 dark:bg-sky-950/30"
      onSubmit={(e) => {
        e.preventDefault();
        recv.mutate();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-bold">
          Nhận hàng vào kho (vị trí biệt trữ BT). Lô mới ở trạng thái Biệt trữ (QUARANTINE), tự động đẩy sang Hàng đợi Một Cửa của QA/QC.
        </div>
        <Button
          type="button"
          variant="ghost"
          title="Điền nhanh số lượng còn chờ nhận từ PO; vui lòng đối chiếu và nhập Số Lô / Serial thực tế trên bao bì của Nhà cung cấp"
          onClick={fillAllQuick}
        >
          ⚡ Điền nhanh SL còn chờ nhận
        </Button>
      </div>
      <input
        className={`${inputClass} sm:w-72`}
        placeholder="Số phiếu giao hàng của NCC"
        value={noteNo}
        onChange={(e) => setNoteNo(e.target.value)}
      />
      <Table head={["Vật tư", "Kho nhận", "Còn chờ", "SL nhận", "Lô NSX", "Ngày SX", "Hạn dùng", "Serial (cách nhau dấu phẩy)"]}>
        {open.map((l) => {
          const r = rows[l.id];
          return (
            <tr key={l.id}>
              <td className="py-2 pr-3">
                {l.item_code} — {l.item_name}
              </td>
              <td className="py-2 pr-3 font-mono font-bold text-sky-700 dark:text-sky-400">{l.warehouse_code}</td>
              <td className="py-2 pr-3 whitespace-nowrap">
                {fmtQty(Number(l.qty_ordered) - Number(l.qty_received))} {l.uom}
              </td>
              <td className="py-2 pr-3 w-24">
                <input className={inputClass} inputMode="decimal" value={r?.qty ?? ""} onChange={(e) => set(l.id, { qty: e.target.value })} />
              </td>
              <td className="py-2 pr-3 w-32">
                <input
                  className={inputClass}
                  disabled={l.tracking !== "LOT"}
                  value={r?.mfr_lot_no ?? ""}
                  onChange={(e) => set(l.id, { mfr_lot_no: e.target.value })}
                />
              </td>
              <td className="py-2 pr-3 w-36">
                <input
                  className={inputClass}
                  type="date"
                  value={r?.mfg_date ?? ""}
                  onChange={(e) => set(l.id, { mfg_date: e.target.value })}
                />
              </td>
              <td className="py-2 pr-3 w-36">
                <input
                  className={inputClass}
                  type="date"
                  value={r?.expiry_date ?? ""}
                  onChange={(e) => set(l.id, { expiry_date: e.target.value })}
                />
              </td>
              <td className="py-2 pr-3 min-w-40">
                <input
                  className={inputClass}
                  disabled={l.tracking !== "SERIAL"}
                  value={r?.serials ?? ""}
                  onChange={(e) => set(l.id, { serials: e.target.value })}
                />
              </td>
            </tr>
          );
        })}
      </Table>
      <ErrorNote error={recv.error} />
      {recv.data && (
        <p className="text-xs text-emerald-700 dark:text-emerald-400">
          Đã nhận {recv.data.code}: lô {recv.data.lots.map((l) => l.code).join(", ")}.
        </p>
      )}
      <div>
        <Button type="submit" disabled={recv.isPending || !Object.values(rows).some((r) => r.qty)}>
          {recv.isPending ? "Đang ghi…" : "Ghi nhận hàng"}
        </Button>
      </div>
    </form>
  );
}

export function OrderDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useFactoryMe();
  const [receiving, setReceiving] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [copiedMailNotice, setCopiedMailNotice] = useState(false);
  const [trkStage, setTrkStage] = useState<PoTrackingStage>("SENT_TO_AGENT");
  const [trkMfrDate, setTrkMfrDate] = useState("");
  const [trkMfrCode, setTrkMfrCode] = useState("");
  const [trkExpected, setTrkExpected] = useState("");
  const [trkNote, setTrkNote] = useState("");
  const [trkInitedFor, setTrkInitedFor] = useState<string>("");
  const po = useQuery({ queryKey: ["factory", "po", id], queryFn: () => api<PoDetail>(`/api/factory/purchase/orders/${id}`) });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["factory", "po", id] });
    qc.invalidateQueries({ queryKey: ["factory", "pos"] });
    qc.invalidateQueries({ queryKey: ["factory", "dept-prs"] });
    qc.invalidateQueries({ queryKey: ["factory", "prs"] });
    qc.invalidateQueries({ queryKey: ["factory", "stock"] });
  };
  const p = po.data;
  React.useEffect(() => {
    if (!p) return;
    const key = `${p.id}:${p.tracking_updated_at ?? ""}:${p.expected_date ?? ""}`;
    if (key === trkInitedFor) return;
    setTrkInitedFor(key);
    setTrkStage((p.tracking_stage as PoTrackingStage) || "SENT_TO_AGENT");
    setTrkMfrDate(p.mfr_po_sent_date ? String(p.mfr_po_sent_date).slice(0, 10) : "");
    setTrkMfrCode(p.mfr_po_code ?? "");
    setTrkExpected(p.expected_date ? String(p.expected_date).slice(0, 10) : "");
    setTrkNote(p.tracking_note ?? "");
  }, [p, trkInitedFor]);

  const updateTrk = useMutation({
    mutationFn: () =>
      api<PoDetail>(`/api/factory/purchase/orders/${id}`, {
        method: "PATCH",
        json: {
          tracking_stage: trkStage,
          mfr_po_sent_date: trkMfrDate || null,
          mfr_po_code: trkMfrCode.trim() || null,
          expected_date: trkExpected || null,
          tracking_note: trkNote.trim() || null,
        },
      }),
    onSuccess: () => {
      refresh();
    },
  });

  const canManagePo = me.data?.permissions.includes("purchase.po.manage") && p && p.status !== "CANCELLED";
  const canReceive = me.data?.permissions.includes("purchase.receipt.post") && p && ["ISSUED", "PARTIALLY_RECEIVED"].includes(p.status);
  const receiptLines = p?.receipt_lines ?? [];
  const currentBalances = p?.current_balances ?? [];
  const lotMovements = p?.lot_movements ?? [];
  const trackingMeta = p ? getPoTrackingMeta(p.tracking_stage, p.status) : null;
  const trackingHistory = Array.isArray(p?.tracking_history) ? p!.tracking_history! : [];

  const handleExportSupplierExcel = async () => {
    if (!p) return;
    setExportingExcel(true);
    try {
      const XLSX = await import("xlsx");
      const parsedLines = p.lines.map((l) => ({ line: l, oligo: parsePoLineOligoInfo(l) }));
      const hasAnyOligo = parsedLines.some((x) => x.oligo.isOligo || Boolean(x.oligo.sequence));

      const headerRows: (string | number)[][] = [
        ["DANH MỤC ĐẶT HÀNG GỬI NHÀ CUNG CẤP (PURCHASE ORDER)"],
        ["Mã đơn đặt hàng (PO):", p.code, "", "Nhà cung cấp:", p.supplier_name],
        ["Ngày đặt hàng:", fmtDate(p.order_date), "", "Ngày giao dự kiến:", fmtDate(p.expected_date)],
        ["Ghi chú:", p.tracking_note || p.payment_terms || "", "", "Tổng giá trị (gồm VAT):", Number(p.total_amount || 0)],
        [],
      ];

      const colHeaders = [
        "STT",
        "Mã nhập kho ABT",
        "Mã NSX / Catalog gốc",
        "Tên nhập kho ABT",
        "Tên gốc Nhà sản xuất",
        "Hãng gốc / NSX",
        "Số lượng đặt",
        "ĐVT",
        "Đơn giá (VND)",
        "VAT (%)",
        "Thành tiền (VND)",
        "Điều kiện bảo quản",
        "Mã PR",
        ...(hasAnyOligo
          ? [
              "Loại (Primer/Probe)",
              "Trình tự 5'→3' (Sequence)",
              "Thang tổng hợp (Scale)",
              "Tinh sạch (Purification)",
              "Định dạng (Format)",
              "Biến đổi (Modifications)",
            ]
          : []),
        "Ghi chú / Quy cách",
      ];

      const dataRows = parsedLines.map(({ line: l, oligo }) => {
        const qty = Number(l.qty_ordered) || 0;
        const price = Number(l.unit_price) || 0;
        const vat = Number(l.vat_rate) || 0;
        const amount = Math.round(qty * price * (1 + vat / 100));
        return [
          l.line_no,
          l.item_code,
          oligo.mfrCode || l.supplier_item_code || "",
          l.item_name,
          oligo.mfrName || "",
          oligo.mfrBrand || "",
          qty,
          l.uom,
          price,
          vat,
          amount,
          l.storage_condition || "",
          l.pr_code || "",
          ...(hasAnyOligo
            ? [
                oligo.role,
                oligo.sequence,
                oligo.scale,
                oligo.purification,
                oligo.format,
                oligo.modifications,
              ]
            : []),
          oligo.cleanNotes,
        ];
      });

      const wb = XLSX.utils.book_new();
      const ws1 = XLSX.utils.aoa_to_sheet([...headerRows, colHeaders, ...dataRows]);
      ws1["!cols"] = [
        { wch: 5 },
        { wch: 16 },
        { wch: 20 },
        { wch: 34 },
        { wch: 34 },
        { wch: 18 },
        { wch: 13 },
        { wch: 10 },
        { wch: 14 },
        { wch: 8 },
        { wch: 16 },
        { wch: 14 },
        { wch: 14 },
        ...(hasAnyOligo ? [{ wch: 14 }, { wch: 46 }, { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 22 }] : []),
        { wch: 28 },
      ];
      XLSX.utils.book_append_sheet(wb, ws1, "Danh_muc_dat_hang");

      if (hasAnyOligo) {
        const oligoRows = parsedLines.filter((x) => x.oligo.isOligo || Boolean(x.oligo.sequence));
        const oligoSheetData = [
          ["OLIGO / PRIMER / PROBE ORDER SHEET — " + p.code],
          ["Supplier:", p.supplier_name, "", "Order Date:", fmtDate(p.order_date)],
          [],
          [
            "No.",
            "Oligo Name",
            "Type",
            "Sequence (5' -> 3')",
            "Scale",
            "Purification",
            "Format",
            "Modifications",
            "Qty",
            "Unit",
            "Notes",
          ],
          ...oligoRows.map(({ line: l, oligo }, idx) => [
            idx + 1,
            oligo.name,
            oligo.role || "PRIMER",
            oligo.sequence,
            oligo.scale,
            oligo.purification,
            oligo.format,
            oligo.modifications,
            Number(l.qty_ordered) || 0,
            l.uom,
            oligo.cleanNotes,
          ]),
        ];
        const ws2 = XLSX.utils.aoa_to_sheet(oligoSheetData);
        ws2["!cols"] = [
          { wch: 5 },
          { wch: 26 },
          { wch: 14 },
          { wch: 52 },
          { wch: 14 },
          { wch: 14 },
          { wch: 16 },
          { wch: 22 },
          { wch: 8 },
          { wch: 10 },
          { wch: 28 },
        ];
        XLSX.utils.book_append_sheet(wb, ws2, "Primer_Probe_Oligo");
      }

      const safeSupplier = String(p.supplier_name || "NCC")
        .replace(/[\\/:*?"<>|]+/g, "")
        .trim()
        .slice(0, 32);
      XLSX.writeFile(wb, `PO_${p.code}_${safeSupplier}.xlsx`);
    } finally {
      setExportingExcel(false);
    }
  };

  const handleCopySupplierEmail = async () => {
    if (!p) return;
    const linesText = p.lines
      .map((l) => {
        const oligo = parsePoLineOligoInfo(l);
        const catNo = oligo.mfrCode || l.supplier_item_code || "";
        const base = `${l.line_no}. [${l.item_code}${catNo ? ` / Cat#: ${catNo}` : ""}] ${l.item_name} — SL: ${fmtQty(l.qty_ordered)} ${l.uom}`;
        const extra: string[] = [];
        if (oligo.mfrBrand || oligo.mfrName || oligo.mfrCode) {
          const mfrParts = [
            oligo.mfrBrand ? `Hãng: ${oligo.mfrBrand}` : "",
            oligo.mfrCode ? `Mã NSX: ${oligo.mfrCode}` : "",
            oligo.mfrName ? `Tên gốc: ${oligo.mfrName}` : "",
          ].filter(Boolean);
          extra.push(`   • Thông tin NSX gốc: ${mfrParts.join(" | ")}`);
        }
        if (oligo.sequence) {
          extra.push(`   • Trình tự (5'→3'): ${oligo.sequence}`);
        }
        const oligoSpecs = [
          oligo.role ? `Loại: ${oligo.role}` : "",
          oligo.scale ? `Scale: ${oligo.scale}` : "",
          oligo.purification ? `Tinh sạch: ${oligo.purification}` : "",
          oligo.format ? `Định dạng: ${oligo.format}` : "",
          oligo.modifications ? `Mod: ${oligo.modifications}` : "",
        ].filter(Boolean);
        if (oligoSpecs.length > 0) extra.push(`   • Thông số Oligo: ${oligoSpecs.join(" | ")}`);
        if (oligo.cleanNotes) extra.push(`   • Ghi chú: ${oligo.cleanNotes}`);
        return [base, ...extra].join("\n");
      })
      .join("\n");

    const mailBody = [
      `Kính gửi ${p.supplier_name},`,
      ``,
      `Công ty TNHH Giải Pháp Y Sinh ABT xin gửi đơn đặt hàng ${p.code} (Ngày đặt: ${fmtDate(p.order_date)}${p.expected_date ? ` · Yêu cầu giao dự kiến: ${fmtDate(p.expected_date)}` : ""}) với danh mục nguyên vật liệu chi tiết như sau:`,
      ``,
      linesText,
      ``,
      `Vui lòng xác nhận đơn hàng, ngày gửi PO cho hãng (nếu đặt hãng) và thời gian giao hàng dự kiến (ETA).`,
      `Trân trọng cảm ơn!`,
    ].join("\n");

    try {
      await navigator.clipboard.writeText(mailBody);
      setCopiedMailNotice(true);
      setTimeout(() => setCopiedMailNotice(false), 3000);
    } catch {
      window.prompt("Copy nội dung đặt hàng gửi Nhà cung cấp:", mailBody);
    }
  };

  return (
    <Card
      title={p ? `Chi tiết Đơn mua ${p.code} — ${p.supplier_name}` : "Đơn mua"}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          {p && p.lines.length > 0 && (
            <>
              <Button type="button" onClick={handleExportSupplierExcel} disabled={exportingExcel}>
                {exportingExcel ? "⏳ Đang xuất..." : "📊 Xuất Excel gửi NCC"}
              </Button>
              <Button type="button" variant="ghost" onClick={handleCopySupplierEmail}>
                {copiedMailNotice ? "✅ Đã copy nội dung Mail" : "📋 Copy nội dung Mail NCC"}
              </Button>
            </>
          )}
          <Button variant="ghost" onClick={onClose}>Đóng</Button>
        </div>
      }
    >
      <ErrorNote error={po.error} />
      {p && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge status={PO_STATUS[p.status][0]} label={PO_STATUS[p.status][1]} />
              {trackingMeta && (
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${trackingMeta.badgeClass}`}>
                  <span>{trackingMeta.icon}</span>
                  <span>{trackingMeta.label}</span>
                </span>
              )}
              <span>
                · Ngày đặt <b>{fmtDate(p.order_date)}</b> · Giao dự kiến <b>{fmtDate(p.expected_date)}</b> · Tổng{" "}
                <b>{fmtQty(p.total_amount)} đ</b> (gồm VAT)
                {p.payment_terms && <> · {p.payment_terms}</>}
              </span>
            </div>
          </div>

          {/* 0. Theo dõi tiến độ đặt hãng & vận chuyển (đặc biệt khi đặt qua công ty trung gian gom đơn) */}
          <div className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/40 dark:bg-amber-950/20 p-3 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-extrabold text-amber-950 dark:text-amber-200">
                📍 Tiến Độ Đặt Hàng Hãng &amp; Vận Chuyển (Theo sát NCC / Công ty trung gian)
              </div>
              {p.tracking_updated_at && (
                <span className="text-[11px] text-slate-500">
                  Cập nhật gần nhất: <b>{fmtDateTime(p.tracking_updated_at)}</b>
                </span>
              )}
            </div>

            {(p.mfr_po_sent_date || p.mfr_po_code || p.tracking_note) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] bg-white/80 dark:bg-slate-900/70 px-2.5 py-1.5 rounded-lg border border-amber-200/70 dark:border-slate-700">
                {p.mfr_po_sent_date && (
                  <span>
                    📅 Ngày NCC gửi PO cho hãng: <b className="text-sky-700 dark:text-sky-300">{fmtDate(p.mfr_po_sent_date)}</b>
                  </span>
                )}
                {p.mfr_po_code && (
                  <span>
                    🔖 Mã PO hãng / Vận đơn: <b className="font-mono text-indigo-700 dark:text-indigo-300">{p.mfr_po_code}</b>
                  </span>
                )}
                {p.tracking_note && (
                  <span>
                    📝 Ghi chú: <b>{p.tracking_note}</b>
                  </span>
                )}
              </div>
            )}

            {canManagePo && (
              <form
                className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  updateTrk.mutate();
                }}
              >
                <div className="sm:col-span-4">
                  <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-300 mb-0.5">
                    Giai đoạn xử lý chi tiết *
                  </label>
                  <select
                    className={inputClass}
                    value={trkStage}
                    onChange={(e) => setTrkStage(e.target.value as PoTrackingStage)}
                  >
                    {PO_TRACKING_STAGES.map((st) => (
                      <option key={st.key} value={st.key}>
                        {st.icon} {st.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-300 mb-0.5">
                    Ngày gửi PO hãng
                  </label>
                  <input
                    type="date"
                    className={inputClass}
                    value={trkMfrDate}
                    onChange={(e) => setTrkMfrDate(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-300 mb-0.5">
                    Mã PO hãng / Vận đơn (AWB)
                  </label>
                  <input
                    className={inputClass}
                    placeholder="VD: SO-IDT-9821 / DHL 1234..."
                    value={trkMfrCode}
                    onChange={(e) => setTrkMfrCode(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-300 mb-0.5">
                    Ngày dự kiến giao (ETA)
                  </label>
                  <input
                    type="date"
                    className={inputClass}
                    value={trkExpected}
                    onChange={(e) => setTrkExpected(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-9">
                  <input
                    className={inputClass}
                    placeholder="Ghi chú từ NCC / hãng (VD: NCC báo chờ gom đơn đến thứ 5, hoặc Hãng xác nhận giao ngày 20/12...)"
                    value={trkNote}
                    onChange={(e) => setTrkNote(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-3 flex items-center justify-end">
                  <Button type="submit" disabled={updateTrk.isPending} className="w-full">
                    {updateTrk.isPending ? "Đang lưu…" : "💾 Lưu tiến độ PO"}
                  </Button>
                </div>
                <div className="sm:col-span-12">
                  <ErrorNote error={updateTrk.error} />
                </div>
              </form>
            )}

            {trackingHistory.length > 0 && (
              <div className="pt-1 border-t border-amber-200/70 dark:border-amber-800/50 space-y-1 max-h-32 overflow-y-auto">
                <div className="text-[10px] font-bold uppercase text-slate-500">
                  Lịch sử cập nhật tiến độ ({trackingHistory.length}):
                </div>
                {trackingHistory.map((h, i) => {
                  const hm = getPoTrackingMeta(h.stage);
                  return (
                    <div key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-700 dark:text-slate-300">
                      <span className="font-mono text-[10px] text-slate-400">{fmtDateTime(h.at)}</span>
                      <span className="font-semibold">{h.by}:</span>
                      {hm && (
                        <span className={`px-1.5 py-0.2 rounded text-[10px] font-bold border ${hm.badgeClass}`}>
                          {hm.icon} {hm.shortLabel}
                        </span>
                      )}
                      {h.mfr_po_sent_date && <span>(Gửi hãng: {fmtDate(h.mfr_po_sent_date)})</span>}
                      {h.mfr_po_code && <span className="font-mono text-indigo-700 dark:text-indigo-300">#{h.mfr_po_code}</span>}
                      {h.expected_date && <span>· ETA {fmtDate(h.expected_date)}</span>}
                      {h.note && <span className="italic text-slate-600 dark:text-slate-400">— {h.note}</span>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 1. Danh mục vật tư đặt mua & Kho nhận */}
          <div>
            <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100 mb-1.5">
              1. Danh mục Vật tư Đặt mua &amp; Kho Nhận Đích
            </div>
            <Table head={["#", "Vật tư", "Đề nghị (PR)", "Kho nhận đích", "SL Đặt", "SL Đã nhận", "Đơn giá", "VAT"]}>
              {p.lines.map((l) => {
                const oligo = parsePoLineOligoInfo(l);
                return (
                  <tr key={l.id}>
                    <td className="py-2 pr-3">{l.line_no}</td>
                    <td className="py-2 pr-3">
                      <div>
                        <span className="font-mono font-bold">{l.item_code}</span> — {l.item_name}
                        {l.supplier_item_code && (
                          <span className="ml-1.5 px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-300">
                            Cat#: {l.supplier_item_code}
                          </span>
                        )}
                      </div>
                      {(oligo.mfrCode || oligo.mfrName || oligo.mfrBrand) && (
                        <div className="mt-1 px-2 py-1 rounded-md bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-[11px] text-sky-900 dark:text-sky-200 flex flex-wrap gap-x-2 gap-y-0.5">
                          <span className="font-bold">🏭 NSX gốc:</span>
                          {oligo.mfrBrand && <span>Hãng: <b>{oligo.mfrBrand}</b></span>}
                          {oligo.mfrCode && <span className="font-mono">Mã: <b>{oligo.mfrCode}</b></span>}
                          {oligo.mfrName && <span>Tên gốc: <b>{oligo.mfrName}</b></span>}
                        </div>
                      )}
                      {oligo.sequence && (
                        <div className="mt-1 p-1.5 rounded-lg bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800 text-[11px] space-y-0.5">
                          <div className="font-mono font-bold text-violet-900 dark:text-violet-200 break-all">
                            🧬 5&apos;→3&apos;: {oligo.sequence}
                          </div>
                          <div className="text-[10px] text-violet-700 dark:text-violet-300 flex flex-wrap gap-x-2">
                            {oligo.role && <span>Loại: <b>{oligo.role}</b></span>}
                            {oligo.scale && <span>Scale: <b>{oligo.scale}</b></span>}
                            {oligo.purification && <span>Tinh sạch: <b>{oligo.purification}</b></span>}
                            {oligo.format && <span>Định dạng: <b>{oligo.format}</b></span>}
                          </div>
                        </div>
                      )}
                      {oligo.cleanNotes && (
                        <div className="text-[11px] text-slate-500 mt-0.5">📝 {oligo.cleanNotes}</div>
                      )}
                    </td>
                    <td className="py-2 pr-3 font-mono font-semibold text-indigo-700 dark:text-indigo-300">{l.pr_code}</td>
                    <td className="py-2 pr-3">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 font-mono font-bold text-[11px]">
                        🏢 {l.warehouse_code}
                      </span>
                      {l.warehouse_name && <span className="ml-1 text-[11px] text-slate-500">({l.warehouse_name})</span>}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {fmtQty(l.qty_ordered)} {l.uom}
                    </td>
                    <td className="py-2 pr-3 font-bold text-emerald-700 dark:text-emerald-400">
                      {fmtQty(l.qty_received)} {l.uom}
                    </td>
                    <td className="py-2 pr-3 text-right">{fmtQty(l.unit_price)} đ</td>
                    <td className="py-2 pr-3">{Number(l.vat_rate)}%</td>
                  </tr>
                );
              })}
            </Table>
          </div>

          <ActionBar endpoint={`/api/factory/purchase/orders/${p.id}/actions`} version={p.version} actions={p.actions} labels={ACTION_LABEL} onDone={refresh} />
          {canReceive &&
            (receiving ? (
              <ReceiveForm
                po={p}
                onDone={() => {
                  setReceiving(false);
                  refresh();
                }}
              />
            ) : (
              <div>
                <Button onClick={() => setReceiving(true)}>📥 Nhận hàng vào kho</Button>
              </div>
            ))}

          {/* 2. Chi tiết Phiếu Nhập Kho, Mã Lô & Vị trí Tồn Kho Hiện Tại */}
          {receiptLines.length > 0 && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/40 dark:bg-emerald-950/20 p-3 space-y-2.5">
              <div className="text-xs font-extrabold text-emerald-900 dark:text-emerald-200">
                📥 2. Chứng Từ Nhập Kho, Mã Lô Đã Nhận &amp; Vị Trí Tồn Kho Hiện Tại
              </div>
              <Table
                head={[
                  "Số Phiếu Nhập Kho (NK)",
                  "Phiếu nhận (GR)",
                  "Kho & Vị trí lúc nhập",
                  "Vật tư & SL nhập",
                  "Mã Lô & Trạng thái IQC",
                  "📍 Vị trí đang tồn hiện tại",
                ]}
              >
                {receiptLines.map((rl) => {
                  const lotBals = currentBalances.filter((b) => b.lot_id === rl.lot_id);
                  return (
                    <tr key={rl.id}>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {rl.stock_doc_code ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-emerald-600 text-white font-mono font-bold text-[11px]">
                            📥 {rl.stock_doc_code}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="py-2 pr-3 text-xs whitespace-nowrap">
                        <div className="font-mono font-bold text-slate-800 dark:text-slate-100">{rl.gr_code}</div>
                        <div className="text-[11px] text-slate-500">
                          {fmtDateTime(rl.received_at)}
                          {rl.received_by_name ? ` · ${rl.received_by_name}` : ""}
                        </div>
                      </td>
                      <td className="py-2 pr-3 text-xs whitespace-nowrap">
                        <span className="font-mono font-bold text-sky-700 dark:text-sky-300">🏢 {rl.warehouse_code}</span>
                        {rl.intake_location_code && (
                          <span className="ml-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px]">
                            [{rl.intake_location_code}]
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-xs">
                        <div className="font-semibold">
                          <span className="font-mono">{rl.item_code}</span> — {rl.item_name}
                        </div>
                        <div className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                          +{fmtQty(rl.qty)} {rl.uom}
                        </div>
                      </td>
                      <td className="py-2 pr-3 text-xs whitespace-nowrap">
                        {rl.lot_code ? (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-bold text-slate-900 dark:text-slate-100">{rl.lot_code}</span>
                              {rl.lot_status && <StatusBadge status={rl.lot_status} />}
                            </div>
                            {rl.mfr_lot_no && <div className="text-[11px] text-slate-500">Lô NSX: {rl.mfr_lot_no}</div>}
                            {rl.expiry_date && <div className="text-[11px] text-slate-500">HSD: {fmtDate(rl.expiry_date)}</div>}
                          </div>
                        ) : (
                          "Không quản lý lô"
                        )}
                      </td>
                      <td className="py-2 pr-3 text-xs">
                        {lotBals.length === 0 ? (
                          <span className="text-[11px] text-slate-500 italic">Đã xuất dùng hết (Tồn = 0)</span>
                        ) : (
                          <div className="space-y-1">
                            {lotBals.map((b, idx) => (
                              <div
                                key={`${b.warehouse_code}-${b.location_code}-${idx}`}
                                className="inline-flex flex-wrap items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] mr-1"
                              >
                                <b className="font-mono text-sky-700 dark:text-sky-300">🏢 {b.warehouse_code}</b>
                                <span className="font-mono text-slate-600 dark:text-slate-300">[{b.location_code}]</span>
                                <span>:</span>
                                <b className="font-mono text-emerald-700 dark:text-emerald-400">
                                  {fmtQty(b.qty_on_hand)} {b.uom}
                                </b>
                                {b.is_quarantine && (
                                  <span className="px-1 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">Biệt trữ</span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </Table>
            </div>
          )}

          {/* 3. Sổ cái Hành trình Luân chuyển & Cấp phát sau khi Nhập kho */}
          {lotMovements.length > 0 && (
            <div className="rounded-xl border border-sky-200 dark:border-sky-900/70 bg-sky-50/40 dark:bg-sky-950/20 p-3 space-y-2.5">
              <div className="text-xs font-extrabold text-sky-900 dark:text-sky-200">
                🔄 3. Hành Trình Luân Chuyển &amp; Cấp Phát Sau Khi Nhập Kho ({lotMovements.length} bước giao dịch kho)
              </div>
              <Table
                head={[
                  "Thời gian",
                  "Số Phiếu Kho",
                  "Loại nghiệp vụ & Lý do",
                  "Vật tư & Mã Lô",
                  "Từ Kho / Vị trí ➔ Đến Kho / Vị trí",
                  "Số lượng",
                  "Người thực hiện",
                ]}
              >
                {lotMovements.map((m) => (
                  <tr key={m.line_id}>
                    <td className="py-2 pr-3 text-[11px] whitespace-nowrap">{fmtDateTime(m.occurred_at)}</td>
                    <td className="py-2 pr-3 font-mono font-bold text-sky-700 dark:text-sky-400 whitespace-nowrap">
                      {m.document_code}
                    </td>
                    <td className="py-2 pr-3 text-xs">
                      <div className="font-bold">{DOC_TYPE_LABELS[m.doc_type] ?? m.doc_type}</div>
                      <div className="text-[11px] text-slate-500">
                        {REASON_LABELS[m.reason_code] ?? m.reason_code}
                        {m.notes ? ` — ${m.notes}` : ""}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-xs">
                      <div className="font-semibold">{m.item_code}</div>
                      {m.lot_code && <div className="font-mono text-[11px] text-slate-500">Lô: {m.lot_code}</div>}
                    </td>
                    <td className="py-2 pr-3 text-xs whitespace-nowrap">
                      {m.from_wh_code ? (
                        <span className="font-mono">
                          <b>{m.from_wh_code}</b> [{m.from_loc_code}]
                        </span>
                      ) : (
                        <span className="text-slate-400">Nhà cung cấp</span>
                      )}
                      <span className="mx-1.5 font-bold text-sky-600">➔</span>
                      {m.to_wh_code ? (
                        <span className="font-mono text-emerald-700 dark:text-emerald-400">
                          <b>{m.to_wh_code}</b> [{m.to_loc_code}]
                        </span>
                      ) : (
                        <span className="font-semibold text-amber-700 dark:text-amber-300">Xuất tiêu hao / Sản xuất</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 font-mono font-bold whitespace-nowrap">
                      {fmtQty(m.qty)} {m.uom}
                    </td>
                    <td className="py-2 pr-3 text-xs">{m.performed_by_name ?? "—"}</td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

interface InternalPoListRow {
  id: string;
  code: string;
  kd_po_code: string;
  kd_so_code?: string | null;
  ship_mode: string;
  requested_date: string | null;
  committed_date: string | null;
  due_date_change_count?: number;
  notes?: string | null;
  status: string;
  created_at: string;
  org_unit_code: string;
  org_unit_name: string;
  module_key: string;
  line_count: number;
  items_summary?: string | null;
  linked_oligo_orders?: { id: string; code: string; status: string }[];
  linked_kit_orders?: { id: string; code: string; status: string }[];
  linked_device_orders?: { id: string; code: string; status: string }[];
}

interface InternalPoDetail {
  id: string;
  code: string;
  kd_po_code: string;
  kd_so_code?: string | null;
  ship_mode: string;
  requested_date: string | null;
  committed_date: string | null;
  due_date_change_count?: number;
  notes?: string | null;
  status: string;
  org_unit_name: string;
  module_key: string;
  lines: {
    id: string;
    line_no: number;
    kd_item_code: string;
    kd_item_name: string | null;
    kd_unit: string | null;
    item_code: string | null;
    base_uom: string | null;
    qty: string;
    qty_delivered: string;
    transfer_price: string;
    accessory_set?: string | null;
    kit_order_lots?: string[];
    oligo_order_codes?: string[];
    device_order_serials?: string[];
  }[];
  shipments?: {
    id: string;
    code: string;
    status: string;
    shipped_at: string;
    stock_doc_code?: string | null;
  }[];
}

function InternalPoDetailPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["factory", "internal-order-po-view", id],
    queryFn: () => api<InternalPoDetail>(`/api/factory/intake/orders/${id}`),
  });
  const o = q.data;
  const st = o ? (INTERNAL_PO_STATUS[o.status] ?? ["PENDING_QC", o.status]) : null;
  return (
    <Card
      title={o ? `🏭 PO Đặt Sản Xuất Nội Bộ: ${o.kd_po_code} (${o.code})` : "Đang tải chi tiết PO nội bộ…"}
      actions={
        <div className="flex items-center gap-2">
          {st && <StatusBadge status={st[0]} label={st[1]} />}
          {o && (
            <Button
              variant="secondary"
              onClick={() => {
                window.sessionStorage.setItem("factory_open_internal_order_id", o.id);
                window.dispatchEvent(new CustomEvent("factory-switch-tab", { detail: { tab: "factory-orders" } }));
                onClose();
              }}
            >
              Mở ở tab Đơn Nội Bộ ↗
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Đóng
          </Button>
        </div>
      }
    >
      <ErrorNote error={q.error} />
      {o && (
        <div className="flex flex-col gap-3 text-xs">
          <div className="rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-3 py-2 flex flex-wrap gap-x-4 gap-y-1 text-slate-600 dark:text-slate-300">
            <span>
              Phòng sản xuất: <b>{INTERNAL_MODULE_LABEL[o.module_key] ?? o.org_unit_name}</b>
            </span>
            {o.kd_so_code && (
              <span>
                {/^PR\d{4}-\d+/i.test(o.kd_so_code) ? "PR gốc:" : "SO liên kết:"}{" "}
                <b className="font-mono">{o.kd_so_code}</b>
              </span>
            )}
            <span>
              Ngày yêu cầu giao: <b>{fmtDate(o.requested_date)}</b>
            </span>
            <span>
              Ngày cam kết giao: <b>{fmtDate(o.committed_date)}</b>
              {(o.due_date_change_count ?? 0) > 0 && (
                <span className="ml-1 text-amber-700 dark:text-amber-300 font-semibold">
                  (đã dời {o.due_date_change_count} lần)
                </span>
              )}
            </span>
            <span>
              Hình thức:{" "}
              <b>
                {/^PR\d{4}-\d+/i.test(String(o.kd_so_code || "")) || String(o.kd_po_code || "").toUpperCase().startsWith("PO-PR")
                  ? "🏭 Cấp nội bộ Kỹ thuật"
                  : o.ship_mode === "DROP_SHIP"
                    ? "🚚 Giao thẳng khách"
                    : "🏢 Về kho KD"}
              </b>
            </span>
          </div>

          {o.notes && (
            <div className="text-[11px] text-slate-600 dark:text-slate-300 px-1">
              <span className="font-semibold">Ghi chú:</span> {o.notes}
            </div>
          )}

          <div>
            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1.5">
              1. Danh mục mã hàng đặt sản xuất ({o.lines.length} dòng)
            </div>
            <Table head={["#", "Mã hàng", "Tên hàng hóa", "Đặt / Đã giao", "Lệnh SX liên kết"]}>
              {o.lines.map((l) => {
                const tracked = [
                  ...(l.kit_order_lots ?? []),
                  ...(l.oligo_order_codes ?? []),
                  ...(l.device_order_serials ?? []),
                ];
                return (
                  <tr key={l.id}>
                    <td className="py-1.5 pr-3 font-mono text-slate-400">{l.line_no}</td>
                    <td className="py-1.5 pr-3 font-mono font-bold text-sky-700 dark:text-sky-400 whitespace-nowrap">
                      {l.kd_item_code}
                      {l.accessory_set ? (
                        <span className="ml-1 text-[10px] text-indigo-600 dark:text-indigo-300">
                          [{l.accessory_set.split(":")[1] || l.accessory_set}]
                        </span>
                      ) : null}
                    </td>
                    <td className="py-1.5 pr-3">{l.kd_item_name || l.item_code || "—"}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap font-mono">
                      <b>{fmtQty(l.qty_delivered)}</b> / {fmtQty(l.qty)} {l.kd_unit || l.base_uom || ""}
                    </td>
                    <td className="py-1.5 pr-3 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                      {tracked.length > 0 ? tracked.join(", ") : "Chưa phát lệnh SX"}
                    </td>
                  </tr>
                );
              })}
            </Table>
          </div>

          {(o.shipments?.length ?? 0) > 0 && (
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1.5">
                2. Phiếu giao hàng đã xuất ({o.shipments!.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {o.shipments!.map((s) => (
                  <span
                    key={s.id}
                    className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 font-mono text-[11px]"
                  >
                    🚚 {s.code} {s.stock_doc_code ? `(${s.stock_doc_code})` : ""} · {fmtDate(s.shipped_at)}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function matchesInternalStatusFilter(internalStatus: string, poFilter: string): boolean {
  if (!poFilter) return true;
  if (poFilter === "DRAFT") return false;
  if (poFilter === "ISSUED") return ["RECEIVED", "ACCEPTED", "IN_PRODUCTION", "READY"].includes(internalStatus);
  if (poFilter === "PARTIALLY_RECEIVED") return internalStatus === "PARTIALLY_DELIVERED";
  if (poFilter === "RECEIVED") return internalStatus === "DELIVERED";
  if (poFilter === "CLOSED") return internalStatus === "CLOSED";
  if (poFilter === "CANCELLED") return ["CANCELLED", "REJECTED"].includes(internalStatus);
  return true;
}

export function OrdersView({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const [status, setStatus] = useState("");
  const [trackingFilter, setTrackingFilter] = useState("");
  const [poScope, setPoScope] = useState<"ALL" | "EXTERNAL" | "INTERNAL">("ALL");
  const [openInternalId, setOpenInternalId] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ["factory", "pos", status],
    queryFn: () => api<PoListRow[]>(`/api/factory/purchase/orders${status ? `?status=${status}` : ""}`),
  });
  const internalList = useQuery({
    queryKey: ["factory", "internal-orders-for-po-view"],
    queryFn: () => api<InternalPoListRow[]>("/api/factory/intake/orders"),
  });

  const externalRows = (list.data ?? []).filter((r) => {
    if (!trackingFilter) return true;
    const effStage = r.tracking_stage || (["ISSUED", "PARTIALLY_RECEIVED"].includes(r.status) ? "SENT_TO_AGENT" : "");
    return effStage === trackingFilter;
  });
  const internalRows = (internalList.data ?? []).filter((r) => {
    const poCode = String(r.kd_po_code || "").toUpperCase();
    const soCode = String(r.kd_so_code || "").toUpperCase();
    const isForecast = poCode.startsWith("FC-") || String(r.notes || "").toUpperCase().includes("FORECAST");
    if (isForecast) return false;
    // Chỉ hiển thị PO đặt SX nội bộ phát sinh từ Yêu cầu cấp/mua (PR) của Khối Kỹ thuật,
    // không hiển thị các đơn PO/SO thương mại từ Phòng Kinh doanh (PO26-TB-..., SO26-...)
    const isTechPrInternalPo = poCode.startsWith("PO-PR") || /^PR\d{4}-\d+/i.test(soCode);
    if (!isTechPrInternalPo) return false;
    return matchesInternalStatusFilter(r.status, status);
  });

  type UnifiedPoRow =
    | { kind: "EXTERNAL"; sortKey: string; data: PoListRow }
    | { kind: "INTERNAL"; sortKey: string; data: InternalPoListRow };

  const unifiedRows: UnifiedPoRow[] = [
    ...(poScope === "INTERNAL"
      ? []
      : externalRows.map((d): UnifiedPoRow => ({ kind: "EXTERNAL", sortKey: d.order_date || "", data: d }))),
    ...(poScope === "EXTERNAL"
      ? []
      : internalRows.map((d): UnifiedPoRow => ({ kind: "INTERNAL", sortKey: d.created_at || d.requested_date || "", data: d }))),
  ].sort((a, b) => b.sortKey.localeCompare(a.sortKey));
  const poPg = usePagination(unifiedRows, 15, [poScope, status, trackingFilter]);

  return (
    <div className="flex flex-col gap-3">
      {openId && (
        <DetailModal onClose={() => onOpen(null)}>
          <OrderDetail key={openId} id={openId} onClose={() => onOpen(null)} />
        </DetailModal>
      )}
      {openInternalId && (
        <DetailModal onClose={() => setOpenInternalId(null)}>
          <InternalPoDetailPanel key={openInternalId} id={openInternalId} onClose={() => setOpenInternalId(null)} />
        </DetailModal>
      )}
      <Card
        title="Quản Lý Đơn Đặt Hàng (PO Mua Ngoài NCC & PO Đặt Sản Xuất Nội Bộ)"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-0.5 text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setPoScope("ALL")}
                className={`px-2.5 py-1 rounded-lg cursor-pointer transition ${
                  poScope === "ALL" ? "bg-sky-700 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                Tất cả ({externalRows.length + internalRows.length})
              </button>
              <button
                type="button"
                onClick={() => setPoScope("EXTERNAL")}
                className={`px-2.5 py-1 rounded-lg cursor-pointer transition ${
                  poScope === "EXTERNAL" ? "bg-sky-700 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                🛒 Mua ngoài ({externalRows.length})
              </button>
              <button
                type="button"
                onClick={() => setPoScope("INTERNAL")}
                className={`px-2.5 py-1 rounded-lg cursor-pointer transition ${
                  poScope === "INTERNAL" ? "bg-indigo-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                🏭 Đặt SX nội bộ ({internalRows.length})
              </button>
            </div>
            <select className={`${inputClass} w-44`} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Trạng thái">
              <option value="">Mọi trạng thái</option>
              {Object.entries(PO_STATUS).map(([k, [, v]]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            {poScope !== "INTERNAL" && (
              <select
                className={`${inputClass} w-52`}
                value={trackingFilter}
                onChange={(e) => setTrackingFilter(e.target.value)}
                aria-label="Tiến độ đặt hãng"
              >
                <option value="">Mọi tiến độ đặt hãng</option>
                {PO_TRACKING_STAGES.map((st) => (
                  <option key={st.key} value={st.key}>
                    {st.icon} {st.shortLabel}
                  </option>
                ))}
              </select>
            )}
          </div>
        }
      >
        <ErrorNote error={list.error ?? internalList.error} />
        {unifiedRows.length === 0 && <Empty>Chưa có đơn đặt hàng (PO) nào trong mục này.</Empty>}
        {unifiedRows.length > 0 && (
          <>
          <Table
            head={[
              "Mã đơn",
              "Nhà cung cấp / Phòng SX & Vật tư",
              "Kho nhận / Đích giao",
              "Phiếu Nhập Kho / Lệnh SX",
              "Luân chuyển & Theo dõi",
              "Ngày đặt / Giao",
              "Tổng (VND)",
              "Trạng thái & Chi tiết",
            ]}
          >
            {poPg.paged.map((entry) => {
              if (entry.kind === "INTERNAL") {
                const r = entry.data;
                const st = INTERNAL_PO_STATUS[r.status] ?? ["PENDING_QC", r.status];
                const linkedCodes = [
                  ...(r.linked_kit_orders ?? []).map((x) => `Kit: ${x.code}`),
                  ...(r.linked_oligo_orders ?? []).map((x) => `Oligo: ${x.code}`),
                  ...(r.linked_device_orders ?? []).map((x) => `TB: ${x.code}`),
                ];
                return (
                  <tr
                    key={`int-${r.id}`}
                    className="cursor-pointer hover:bg-indigo-50/40 dark:hover:bg-indigo-950/20 align-top"
                    onClick={() => setOpenInternalId(r.id)}
                  >
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <div className="font-mono font-bold text-indigo-700 dark:text-indigo-400">{r.kd_po_code}</div>
                      <div className="flex items-center gap-1 mt-0.5">
                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                          🏭 SX nội bộ
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">{r.code}</span>
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {INTERNAL_MODULE_LABEL[r.module_key] ?? r.org_unit_name}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-semibold text-slate-600 dark:text-slate-300">{r.line_count} mã hàng</span>
                        {r.kd_so_code && (
                          <span>
                            · {/^PR\d{4}-\d+/i.test(r.kd_so_code) ? "PR:" : "SO:"}{" "}
                            <span className="font-mono">{r.kd_so_code}</span>
                          </span>
                        )}
                        <span className="text-indigo-600 dark:text-indigo-400">· Bấm xem chi tiết</span>
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold">
                        🏭 Cấp nội bộ Kỹ thuật
                      </span>
                    </td>
                    <td className="py-2.5 pr-3">
                      {linkedCodes.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {linkedCodes.map((lc, i) => (
                            <span
                              key={i}
                              className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 font-mono text-[10px] font-bold text-sky-700 dark:text-sky-300"
                            >
                              🔗 {lc}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400">Chưa phát lệnh SX</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 text-[11px] text-slate-500 max-w-xs">
                      <div className="truncate" title={r.notes || undefined}>
                        {r.notes || "Đặt sản xuất nội bộ"}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap text-[11px]">
                      <div>YC giao: {fmtDate(r.requested_date)}</div>
                      <div className="text-slate-500">
                        Cam kết: <b>{fmtDate(r.committed_date)}</b>
                        {(r.due_date_change_count ?? 0) > 0 && (
                          <span className="ml-1 text-amber-700 dark:text-amber-300 font-semibold">
                            (dời {r.due_date_change_count}×)
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono whitespace-nowrap text-slate-400">—</td>
                    <td className="py-2.5 pr-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1.5">
                        <StatusBadge status={st[0]} label={st[1]} />
                        <Button
                          variant="ghost"
                          className="!px-2 !py-0.5 !text-[11px]"
                          onClick={() => setOpenInternalId(openInternalId === r.id ? null : r.id)}
                        >
                          {openInternalId === r.id ? "Đóng" : "🔎 Chi tiết"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              }

              const r = entry.data;
              const whCodes = r.warehouse_codes ?? [];
              const receiptDocs = r.receipt_docs ?? [];
              const stockDocCodes = Array.from(new Set(receiptDocs.map((d) => d.stock_doc_code).filter(Boolean)));
              const grCodes = Array.from(new Set(receiptDocs.map((d) => d.gr_code).filter(Boolean)));
              const lotCodes = Array.from(new Set(receiptDocs.map((d) => d.lot_code).filter(Boolean)));
              const moves = r.downstream_moves ?? [];
              const stockPlaces = r.current_stock_places ?? [];
              const itemsSummary = r.items_summary ?? [];

              return (
                <tr key={r.id} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 align-top" onClick={() => onOpen(r.id)}>
                  <td className="py-2.5 pr-3 whitespace-nowrap">
                    <div className="font-mono font-bold text-sky-700 dark:text-sky-400">{r.code}</div>
                    <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300 text-[10px] font-bold">
                      🛒 Mua ngoài
                    </span>
                  </td>
                  <td className="py-2.5 pr-3">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">{r.supplier_name}</div>
                    {(() => {
                      const count = itemsSummary.length || r.line_count || 0;
                      if (count === 0) return null;
                      const prCodes = Array.from(new Set(itemsSummary.map((it) => it.pr_code).filter(Boolean)));
                      return (
                        <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="font-semibold text-slate-600 dark:text-slate-300">
                            {count} mã hàng
                          </span>
                          {prCodes.length > 0 && (
                            <span>
                              · PR: <span className="font-mono">{prCodes.join(", ")}</span>
                            </span>
                          )}
                          <span className="text-sky-600 dark:text-sky-400">· Bấm xem chi tiết</span>
                        </div>
                      );
                    })()}
                  </td>
                  <td className="py-2.5 pr-3 whitespace-nowrap">
                    {whCodes.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {whCodes.map((wh) => (
                          <span
                            key={wh}
                            className="inline-flex items-center px-2 py-0.5 rounded-md bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 font-mono font-bold text-[11px]"
                          >
                            🏢 {wh}
                          </span>
                        ))}
                      </div>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-2.5 pr-3">
                    {receiptDocs.length === 0 ? (
                      <span className="text-[11px] text-slate-400">Chưa nhập kho</span>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1">
                          {stockDocCodes.map((sc) => (
                            <span
                              key={sc}
                              title="Số Phiếu Nhập Kho (bấm vào dòng để xem chi tiết hoặc tra cứu tại Phân hệ Kho -> 3. Phiếu Nhập / Xuất / Chuyển)"
                              className="inline-flex items-center px-2 py-0.5 rounded-md bg-emerald-600 text-white font-mono font-bold text-[11px]"
                            >
                              📥 {sc}
                            </span>
                          ))}
                          {grCodes.map((gc) => (
                            <span
                              key={gc}
                              className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono text-[10px]"
                            >
                              GR: {gc}
                            </span>
                          ))}
                        </div>
                        {lotCodes.length > 0 && (
                          <div className="text-[11px] text-slate-600 dark:text-slate-300">
                            Lô: <b className="font-mono">{lotCodes.join(", ")}</b>
                          </div>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 pr-3">
                    {receiptDocs.length === 0 ? (
                      <span className="text-[11px] text-slate-400">—</span>
                    ) : (
                      <div className="space-y-1 text-[11px]">
                        {moves.length > 0 ? (
                          <div className="space-y-0.5">
                            {moves.map((mv, idx) => (
                              <div key={idx} className="text-sky-800 dark:text-sky-300">
                                <span className="font-mono font-bold">{mv.doc_code}</span>:{" "}
                                {mv.from_wh_code ? `${mv.from_wh_code}[${mv.from_loc_code}]` : ""} ➔{" "}
                                <b>{mv.to_wh_code ? `${mv.to_wh_code}[${mv.to_loc_code}]` : "Xuất sử dụng"}</b> ({fmtQty(mv.qty)} {mv.uom})
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="text-slate-500">Chưa điều chuyển đi kho khác</div>
                        )}
                        {stockPlaces.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {stockPlaces.map((sp, idx) => (
                              <span
                                key={idx}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 font-mono text-[10px]"
                              >
                                📍 Đang tồn: <b>{sp.warehouse_code}</b> [{sp.location_code}] ({fmtQty(sp.qty_on_hand)} {sp.uom}
                                {sp.is_quarantine ? " · Biệt trữ" : ""})
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 pr-3 whitespace-nowrap text-[11px]">
                    <div>Đặt: {fmtDate(r.order_date)}</div>
                    <div className="text-slate-500">Giao: {fmtDate(r.expected_date)}</div>
                  </td>
                  <td className="py-2.5 pr-3 text-right font-mono whitespace-nowrap">{fmtQty(r.total_amount)}</td>
                  <td className="py-2.5 pr-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                    <div className="flex flex-col items-start gap-1">
                      <div className="inline-flex items-center gap-1.5">
                        <StatusBadge status={PO_STATUS[r.status][0]} label={PO_STATUS[r.status][1]} />
                        <Button
                          variant="ghost"
                          className="!px-2 !py-0.5 !text-[11px]"
                          onClick={() => onOpen(openId === r.id ? null : r.id)}
                        >
                          {openId === r.id ? "Đóng" : "🔎 Hành trình"}
                        </Button>
                      </div>
                      {(() => {
                        const tm = getPoTrackingMeta(r.tracking_stage, r.status);
                        const isOpenPo = ["ISSUED", "PARTIALLY_RECEIVED"].includes(r.status);
                        const isOverdue = Boolean(isOpenPo && r.expected_date && String(r.expected_date).slice(0, 10) < vnToday());
                        return (
                          <div className="flex flex-wrap items-center gap-1">
                            {tm && isOpenPo && (
                              <span
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold border ${tm.badgeClass}`}
                                title={r.tracking_note || tm.description}
                              >
                                {tm.icon} {tm.shortLabel}
                                {r.mfr_po_sent_date ? ` (${fmtDate(r.mfr_po_sent_date)})` : ""}
                              </span>
                            )}
                            {isOverdue && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-rose-600 text-white">
                                ⚠️ Quá hạn giao
                              </span>
                            )}
                          </div>
                        );
                      })()}
                      {r.tracking_note && (
                        <div className="text-[10px] text-slate-500 max-w-[220px] truncate" title={r.tracking_note}>
                          📝 {r.tracking_note}
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </Table>
          <Pager page={poPg.page} pageSize={poPg.pageSize} total={poPg.total} onPage={poPg.setPage} />
          </>
        )}
      </Card>
    </div>
  );
}
