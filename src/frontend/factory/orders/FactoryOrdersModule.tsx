"use client";

import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Cpu, Dna, FlaskConical, Plus, Rocket, Truck } from "lucide-react";
import { ActionBar, type AllowedAction } from "../actions";
import { api, fmtDate, fmtDateTime, fmtQty, useFactoryMe, vnToday } from "../api";
import { printKitCoaCertificate, printOrderCoa, printTestCoa } from "../coa";
import { DEFAULT_QC_FORMS_CONFIG, normalizeQcFormsConfig } from "../qcSignatures";
import {
  downloadOligoSequenceExcelTemplate,
  inferRowRoleFromSeqAndName,
  OligoOrderPanel,
  OligoSequenceRowsEditor,
  parseOligoSequenceExcelFile,
  serializeOligoSequenceRows,
  type OligoSequenceRowDraft,
} from "../oligo/OligoOrderPanel";
import { Button, Card, Empty, ErrorNote, Field, inputClass, StatusBadge, SubTabBar, Table } from "../ui";
import { ShipmentForm, type OrderLine } from "./ShipmentForm";
import { CustomerIncidentsBridgeView } from "../qa/CustomerIncidentsBridgeView";
import {
  ForecastLineQuarterCompare,
  ForecastQuarterBadge,
  ForecastQuarterStatsView,
  forecastYearOptions,
  nextQuarter,
} from "./ForecastQuarterStatsView";
import {
  printShipmentDeliveryNote,
  ShipmentDetailModal,
  shipmentStatusLabel,
  type ShipmentRecord,
} from "./ShipmentDeliveryNote";
import { internalShipmentReceiver, isDeptInternalOrder } from "@/frontend/utils/internalOrder";
import { DepartmentWorkTasksBar } from "@/frontend/components/DepartmentWorkTasksBar";
import {
  accessorySetLabel,
  accessorySetsForProduct,
  findAccessorySet,
  isExtractionAccessoryProduct,
  parseProductCodeWithAccessory,
} from "@/frontend/utils/extractionAccessories";

function isForecastOrder(r: { kd_po_code?: string | null; notes?: string | null }): boolean {
  return (
    String(r.kd_po_code || "").toUpperCase().startsWith("FC-") ||
    String(r.notes || "").toUpperCase().includes("FORECAST")
  );
}

const STATUS: Record<string, [string, string]> = {
  RECEIVED: ["QUARANTINE", "Chờ nhận đơn"],
  ACCEPTED: ["PENDING_QC", "Đã nhận đơn"],
  IN_PRODUCTION: ["PENDING_QC", "Đang sản xuất"],
  READY: ["RELEASED", "Sẵn sàng giao"],
  PARTIALLY_DELIVERED: ["ON_HOLD", "Giao một phần"],
  DELIVERED: ["RELEASED", "Đã giao đủ"],
  CLOSED: ["EXPIRED", "Đã đóng"],
  REJECTED: ["REJECTED", "Từ chối"],
  CANCELLED: ["EXPIRED", "KD đã hủy"],
};
const SHIP_STATUS: Record<string, string> = {
  POSTED: "Đã xuất",
  DELIVERED: "Đã giao khách",
  ACKNOWLEDGED: "KD đã xác nhận",
};
const ACTIONS = {
  reject: "Từ chối đơn",
  start_production: "Bắt đầu sản xuất",
  mark_ready: "Sẵn sàng giao",
};

const MODULE_META: Record<
  string,
  { badge: string; color: string; actionLabel: string; targetTab: string; desc: string }
> = {
  KIT: {
    badge: "🧪 Phòng Sản xuất Kit",
    color: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300",
    actionLabel: "🚀 Phát Lệnh Sản Xuất Kit (EBR)",
    targetTab: "factory-kit",
    desc: "Nổ BOM Kit ➔ Pha chế MasterMix ➔ Chiết rót ➔ Đóng gói ➔ FQC ➔ Nhập KHO-KIT",
  },
  OLIGO: {
    badge: "🧬 Phòng Tổng hợp Oligo",
    color: "bg-purple-100 text-purple-800 dark:bg-purple-950/70 dark:text-purple-300",
    actionLabel: "🧬 Phát Đơn Tổng Hợp Oligo",
    targetTab: "factory-oligo",
    desc: "Tiếp nhận trình tự (5'➔3') ➔ Ghép mẻ máy tổng hợp ➔ Tinh sạch OPC/HPLC ➔ Đo OD260 ➔ QC",
  },
  DEVICE: {
    badge: "⚙️ Phòng Kỹ thuật – Thiết bị",
    color: "bg-sky-100 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300",
    actionLabel: "📋 Đồng Bộ PO Sản Xuất & Nổ BOM (MRP)",
    targetTab: "factory-device",
    desc: "Đồng bộ PO Sản xuất (Tab 3) ➔ Nổ BOM & Tách PR mua hàng / Gia công ngoài ➔ Phát Lệnh lắp ráp WO & DHR",
  },
};

interface OrderDetail {
  id: string;
  code: string;
  kd_po_code: string;
  kd_so_code: string | null;
  org_unit_id: string;
  org_unit_code?: string;
  org_unit_name: string;
  module_key?: string;
  forecast_year?: number | null;
  forecast_quarter?: number | null;
  ship_mode: string;
  ship_to: { name?: string; address?: string; receiver?: string; phone?: string } | null;
  requested_date: string | null;
  committed_date: string | null;
  initial_committed_date?: string | null;
  due_date_change_count: number;
  status: string;
  version: number;
  notes: string | null;
  linked_oligo_orders?: {
    id: string;
    code: string;
    status: string;
    due_date: string | null;
    notes: string | null;
    sequence_count: number;
  }[];
  issued_kit_coas?: any[];
  device_fqc_coas?: {
    test_id: string;
    test_code: string;
    overall_result: string;
    serial_no: string;
    model_code: string;
    model_name: string;
    revision_code?: string | null;
    order_code?: string | null;
    trial_nas_path?: string | null;
    trial_attachment_name?: string | null;
    trial_attachment_data?: string | null;
  }[];
  device_po_summary?: {
    po_code: string;
    pr_codes: string[];
    subcontract_codes: string[];
    wo_codes: string[];
  } | null;
  lines: (OrderLine & {
    item_name: string | null;
    transfer_price: string;
    available_fg_qty?: number;
    kit_order_lots?: string[];
    oligo_order_codes?: string[];
    device_order_serials?: string[];
    device_po_sync_badges?: string[];
    device_model_id?: string | null;
    device_model_code?: string | null;
    device_model_revision?: string | null;
    device_bom_count?: number;
  })[];
  shipments: ShipmentRecord[];
  actions: AllowedAction[];
}

function AcceptForm({ order, onDone }: { order: OrderDetail; onDone: () => void }) {
  const [date, setDate] = useState(order.requested_date?.slice(0, 10) ?? vnToday());
  const [method, setMethod] = useState<"PIN" | "PASSWORD">("PIN");
  const [pin, setPin] = useState("");
  const accept = useMutation({
    mutationFn: () =>
      api(`/api/factory/intake/orders/${order.id}/actions`, {
        method: "POST",
        json: {
          action: "accept",
          expectedVersion: order.version,
          payload: { committed_date: date },
          credential: { method, secret: pin },
        },
      }),
    onSuccess: onDone,
  });
  return (
    <form
      className="grid gap-2 sm:grid-cols-4 items-end p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50"
      onSubmit={(e) => {
        e.preventDefault();
        accept.mutate();
      }}
    >
      <Field label="Ngày giao cam kết *">
        <input className={inputClass} type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
      </Field>
      <Field label="Xác thực chữ ký điện tử (PIN / Mật khẩu) *">
        <div className="flex gap-1">
          <select
            className={`${inputClass} w-28`}
            value={method}
            onChange={(e) => {
              const m = e.target.value as "PIN" | "PASSWORD";
              setMethod(m);
              setPin("");
            }}
          >
            <option value="PIN">PIN</option>
            <option value="PASSWORD">Mật khẩu</option>
          </select>
          <input
            className={inputClass}
            type="password"
            placeholder={method === "PIN" ? "Nhập mã PIN ký số..." : "Nhập mật khẩu..."}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            required
          />
        </div>
      </Field>
      <Button type="submit" disabled={accept.isPending}>
        Ký Nhận Đơn & Cam Kết SLA ✍
      </Button>
      <div className="sm:col-span-4">
        <ErrorNote error={accept.error} />
      </div>
    </form>
  );
}

function ProofUpload({ shipmentId, onDone }: { shipmentId: string; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      fd.append("file", file!);
      const res = await fetch(`/api/factory/intake/shipments/${shipmentId}/proof`, {
        method: "POST",
        body: fd,
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Lỗi ${res.status}`);
    },
    onSuccess: onDone,
  });
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <input
        type="file"
        accept="application/pdf,image/png,image/jpeg"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        className="text-xs"
      />
      <Button variant="ghost" disabled={!file || upload.isPending} onClick={() => upload.mutate()}>
        Tải biên bản & xác nhận đã giao
      </Button>
      {upload.error && <span className="text-rose-600">{(upload.error as Error).message}</span>}
    </span>
  );
}

function NewInternalOrderForm({ onDone }: { onDone: (createdId: string) => void }) {
  const qc = useQueryClient();
  const catalog = useQuery({
    queryKey: ["factory", "internal-order-catalog"],
    queryFn: () =>
      api<{
        departments: { id: string; code: string; name: string; module_key: string }[];
        items: { id: string; code: string; name: string; base_uom: string; domain_key: string; kd_item_code?: string | null }[];
        sales_orders?: {
          id: number;
          order_code: string;
          customer_name: string;
          order_date: string;
          delivery_address?: string;
          order_notes?: string;
          status?: string;
          items?: any;
        }[];
      }>("/api/factory/intake/ops"),
  });

  const [targetModule, setTargetModule] = useState<"KIT" | "OLIGO" | "DEVICE">("KIT");
  const [kdPoCode, setKdPoCode] = useState("");
  const [kdSoCode, setKdSoCode] = useState("");
  const [shipMode, setShipMode] = useState<"TO_KD" | "DROP_SHIP">("TO_KD");
  const [customerName, setCustomerName] = useState("Phòng Nghiên cứu & Phát triển (R&D)");
  const [requestedDate, setRequestedDate] = useState(() =>
    new Date(Date.now() + 7 * 86400 * 1000).toISOString().slice(0, 10)
  );
  const [notes, setNotes] = useState("");

  // Multi-line items state
  const [lines, setLines] = useState<{ itemId: string; qty: string; price: string }[]>([
    { itemId: "", qty: "20", price: "2500000" },
  ]);

  // Multi-SO selector state
  const [showSoPicker, setShowSoPicker] = useState(false);
  const [selectedSoCodes, setSelectedSoCodes] = useState<string[]>([]);

  // Oligo Primer/Probe Sequence Builder state
  const [oligoMode, setOligoMode] = useState<"TABLE" | "BULK">("TABLE");
  const [oligoRows, setOligoRows] = useState<
    {
      name: string;
      sequence: string;
      scale_code: "25NMOL" | "50NMOL" | "100NMOL" | "200NMOL" | "250NMOL" | "500NMOL" | "1000NMOL";
      purification: "DESALT" | "OPC" | "HPLC" | "PAGE" | "PCR_GEL" | "PLASMID_DESALT";
      format: "LYOPHILIZED" | "LIQUID_100UM" | "LIQUID_10UM";
      role?: "PRIMER" | "PROBE" | "TEMPLATE" | "AMPLICON_LINEAR" | "AMPLICON_PLASMID";
    }[]
  >([
    {
      name: "HBV-F",
      sequence: "GAGTGTGGATTCGCACTCCT",
      scale_code: "200NMOL",
      purification: "OPC",
      format: "LYOPHILIZED",
      role: "PRIMER",
    },
    {
      name: "HBV-R",
      sequence: "GAGGAGTTGGGGGAGGAGATT",
      scale_code: "200NMOL",
      purification: "OPC",
      format: "LYOPHILIZED",
      role: "PRIMER",
    },
    {
      name: "HBV-PRB",
      sequence: "[FAM]CCAYTCRTCCBGCRGGBTR[BHQ1]",
      scale_code: "200NMOL",
      purification: "HPLC",
      format: "LYOPHILIZED",
      role: "PROBE",
    },
  ]);
  const [oligoBulkText, setOligoBulkText] = useState(
    [
      "HBV-F; GAGTGTGGATTCGCACTCCT; 200NMOL; OPC; LYOPHILIZED",
      "HBV-R; GAGGAGTTGGGGGAGGAGATT; 200NMOL; OPC; LYOPHILIZED",
      "HBV-PRB; [FAM]CCAYTCRTCCBGCRGGBTR[BHQ1]; 200NMOL; HPLC; LYOPHILIZED",
    ].join("\n")
  );

  const domainItems = (catalog.data?.items ?? []).filter((i) => i.domain_key === targetModule);
  const defaultItemId = domainItems[0]?.id ?? "";

  const resolvedLines = lines
    .map((l) => ({
      item_id: l.itemId && domainItems.some((i) => i.id === l.itemId) ? l.itemId : defaultItemId,
      qty: Math.max(1, Number(String(l.qty).replace(",", ".")) || 1),
      transfer_price: Math.max(0, Number(String(l.price).replace(/\D/g, "")) || 1500000),
    }))
    .filter((l) => Boolean(l.item_id));

  const builtOligoSequencesText =
    targetModule === "OLIGO"
      ? oligoMode === "BULK"
        ? oligoBulkText.trim()
        : oligoRows
            .filter((r) => r.name.trim() && r.sequence.trim())
            .map((r) => {
              const role = inferRowRoleFromSeqAndName(r.name, r.sequence, r.role);
              const fmt = r.format.startsWith("LIQUID") ? "LIQUID" : "LYOPHILIZED";
              return `${r.name.trim()}; ${r.sequence.trim()}; ${r.scale_code}; ${r.purification}; ${fmt}; ${role}`;
            })
            .join("\n")
      : undefined;

  const handleMergeSelectedSalesOrders = () => {
    const allSos = catalog.data?.sales_orders ?? [];
    const chosen = allSos.filter((so) => selectedSoCodes.includes(so.order_code));
    if (chosen.length === 0) return;

    const mergedMap = new Map<string, { itemId: string; qty: number; price: number }>();
    const allCatalogItems = catalog.data?.items ?? [];

    for (const so of chosen) {
      let soItems = so.items;
      if (typeof soItems === "string") {
        try {
          soItems = JSON.parse(soItems);
        } catch {
          soItems = [];
        }
      }
      if (!Array.isArray(soItems)) continue;

      for (const rawIt of soItems) {
        const code = String(rawIt?.product_code || rawIt?.code || "").trim().toUpperCase();
        const qtyNum = Math.max(1, Number(rawIt?.quantity ?? rawIt?.qty) || 1);
        const priceNum = Math.max(0, Number(rawIt?.unit_price ?? rawIt?.price) || 1500000);
        const matchedItem =
          domainItems.find(
            (i) => i.code.toUpperCase() === code || (i.kd_item_code && i.kd_item_code.toUpperCase() === code)
          ) ||
          allCatalogItems.find(
            (i) => i.code.toUpperCase() === code || (i.kd_item_code && i.kd_item_code.toUpperCase() === code)
          ) ||
          domainItems[0];

        if (!matchedItem) continue;
        const prev = mergedMap.get(matchedItem.id);
        if (prev) {
          prev.qty += qtyNum;
        } else {
          mergedMap.set(matchedItem.id, { itemId: matchedItem.id, qty: qtyNum, price: priceNum });
        }
      }
    }

    if (mergedMap.size > 0) {
      setLines(
        Array.from(mergedMap.values()).map((x) => ({
          itemId: x.itemId,
          qty: String(x.qty),
          price: String(x.price),
        }))
      );
    }

    const joinedSoCodes = chosen.map((s) => s.order_code).join(", ");
    setKdSoCode(joinedSoCodes);
    if (!kdPoCode) {
      setKdPoCode(`PO-GOP-${chosen[0].order_code}`);
    }
    const custNames = Array.from(new Set(chosen.map((s) => s.customer_name).filter(Boolean))).join(" + ");
    if (custNames) {
      setCustomerName(custNames);
    }
    setNotes(`Gộp từ ${chosen.length} đơn SO Kinh doanh (${joinedSoCodes}) — ${custNames}`);
    setShowSoPicker(false);
  };

  const createMut = useMutation({
    mutationFn: () =>
      api<{ id: string; code: string }>("/api/factory/intake/ops", {
        method: "POST",
        idempotent: true,
        json: {
          op: "create_internal_order",
          target_module: targetModule,
          kd_po_code: kdPoCode || undefined,
          kd_so_code: kdSoCode || undefined,
          ship_mode: shipMode,
          customer_name: customerName,
          requested_date: requestedDate,
          notes: notes || undefined,
          oligo_sequences_text: builtOligoSequencesText || undefined,
          auto_accept: true,
          lines: resolvedLines,
        },
      }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["factory", "internal-orders"] });
      onDone(res.id);
    },
  });

  return (
    <Card title="Tạo Đơn Đặt Hàng Nội Bộ Mới (Hỗ trợ nhiều mặt hàng, gộp nhiều đơn SO & khai báo trình tự Primer/Probe)">
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          createMut.mutate();
        }}
      >
        {/* Thanh công cụ Gộp từ nhiều Đơn hàng Kinh doanh (SO) */}
        <div className="p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/70 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs">
              <span className="font-extrabold text-sky-900 dark:text-sky-200">
                📦 Tạo đơn từ 1 hoặc nhiều Đơn hàng Kinh doanh (SO):
              </span>{" "}
              <span className="text-slate-600 dark:text-slate-400">
                Chọn nhiều đơn SO để hệ thống tự động cộng dồn số lượng theo từng mã hàng hoặc thêm nhiều dòng mặt hàng bên dưới.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowSoPicker((v) => !v)}
              className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold cursor-pointer"
            >
              {showSoPicker ? "Ẩn danh sách đơn SO ▲" : "📥 Chọn & Gộp từ nhiều đơn SO Kinh doanh ▼"}
            </button>
          </div>

          {showSoPicker && (
            <div className="mt-1 p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-800 flex flex-col gap-2">
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {(catalog.data?.sales_orders ?? []).length === 0 ? (
                  <div className="py-2 text-slate-400 italic">Chưa có đơn hàng SO nào trong hệ thống Kinh doanh.</div>
                ) : (
                  (catalog.data?.sales_orders ?? []).map((so) => {
                    const checked = selectedSoCodes.includes(so.order_code);
                    return (
                      <label
                        key={so.order_code}
                        className="flex items-center justify-between gap-2 py-1.5 px-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer rounded"
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedSoCodes((prev) =>
                                e.target.checked ? [...prev, so.order_code] : prev.filter((c) => c !== so.order_code)
                              );
                            }}
                          />
                          <span className="font-mono font-bold text-sky-700 dark:text-sky-300">{so.order_code}</span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200">— {so.customer_name}</span>
                        </div>
                        <span className="text-[11px] text-slate-500">{fmtDate(so.order_date)}</span>
                      </label>
                    );
                  })
                )}
              </div>
              <div className="flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800">
                <span className="text-[11px] text-slate-500">
                  Đã chọn <b>{selectedSoCodes.length}</b> đơn SO: <b className="font-mono">{selectedSoCodes.join(", ") || "—"}</b>
                </span>
                <Button
                  type="button"
                  disabled={selectedSoCodes.length === 0}
                  onClick={handleMergeSelectedSalesOrders}
                >
                  📥 Nạp & Gộp mặt hàng từ {selectedSoCodes.length} SO đã chọn
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Thông tin chung của Đơn nội bộ */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="1. Phân luồng về Phòng Sản Xuất *">
            <select
              className={inputClass}
              value={targetModule}
              onChange={(e) => {
                const m = e.target.value as "KIT" | "OLIGO" | "DEVICE";
                setTargetModule(m);
                const nextDefaultQty = m === "DEVICE" ? "2" : m === "OLIGO" ? "10" : "25";
                const nextDefaultPrice = m === "DEVICE" ? "65000000" : m === "OLIGO" ? "850000" : "2800000";
                setLines([{ itemId: "", qty: nextDefaultQty, price: nextDefaultPrice }]);
              }}
            >
              <option value="KIT">🧪 Phòng Sản xuất Kit Chẩn đoán (P-KIT)</option>
              <option value="OLIGO">🧬 Phòng Tổng hợp Oligo (P-OLIGO)</option>
              <option value="DEVICE">⚙️ Phòng Kỹ thuật – Thiết bị (P-DEVICE)</option>
            </select>
          </Field>

          <Field label="Mã PO Kinh doanh" hint="Để trống: tự động sinh mã PO-KD-...">
            <input
              className={inputClass}
              placeholder={`VD: PO-KD-${targetModule}-2605`}
              value={kdPoCode}
              onChange={(e) => setKdPoCode(e.target.value)}
            />
          </Field>

          <Field label="Mã SO Kinh doanh liên kết (1 hoặc nhiều SO)">
            <input
              className={inputClass}
              placeholder="VD: SO26-CR-1001, SO26-BV-1002"
              value={kdSoCode}
              onChange={(e) => setKdSoCode(e.target.value)}
            />
          </Field>

          <Field label="Hình thức giao hàng">
            <select
              className={inputClass}
              value={shipMode}
              onChange={(e) => setShipMode(e.target.value as "TO_KD" | "DROP_SHIP")}
            >
              <option value="TO_KD">🏢 Giao về Kho Kinh doanh (TO_KD)</option>
              <option value="DROP_SHIP">🚚 Giao thẳng Khách hàng / Bệnh viện (DROP_SHIP)</option>
            </select>
          </Field>

          <Field label="Ngày yêu cầu giao *">
            <input
              className={inputClass}
              type="date"
              value={requestedDate}
              onChange={(e) => setRequestedDate(e.target.value)}
              required
            />
          </Field>

          <Field label="Phòng ban đặt nội bộ / Khách hàng (Hiển thị trên COA) *">
            <input
              list="internal-order-dept-or-customer-list"
              className={inputClass}
              placeholder="Chọn phòng ban nội bộ (R&D, SX Kit, QA/QC...) hoặc tên Khách hàng..."
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              required
            />
            <datalist id="internal-order-dept-or-customer-list">
              <option value="Phòng Nghiên cứu & Phát triển (R&D)" />
              <option value="Phòng Sản xuất Kit" />
              <option value="Phòng Đảm bảo & Kiểm soát Chất lượng (QA/QC)" />
              <option value="Phòng Tổng hợp Oligo" />
              <option value="Phòng Kỹ thuật – Thiết bị" />
            </datalist>
          </Field>

          <Field label="Ghi chú đơn hàng">
            <input
              className={inputClass}
              placeholder="Ghi chú yêu cầu kỹ thuật, mục đích sử dụng..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>
        </div>

        {/* Danh sách các dòng mặt hàng đặt sản xuất (Multi-line items) */}
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
              📋 2. Danh sách Mặt hàng đặt sản xuất ({lines.length} dòng sản phẩm):
            </span>
            <button
              type="button"
              onClick={() =>
                setLines((prev) => [
                  ...prev,
                  {
                    itemId: domainItems[Math.min(prev.length, Math.max(0, domainItems.length - 1))]?.id ?? "",
                    qty: targetModule === "DEVICE" ? "1" : targetModule === "OLIGO" ? "10" : "20",
                    price: targetModule === "DEVICE" ? "65000000" : targetModule === "OLIGO" ? "850000" : "2500000",
                  },
                ])
              }
              className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
            >
              + Thêm mặt hàng vào đơn
            </button>
          </div>

          <div className="flex flex-col gap-2">
            {lines.map((ln, idx) => {
              const currentItemId =
                ln.itemId && domainItems.some((i) => i.id === ln.itemId) ? ln.itemId : defaultItemId;
              return (
                <div
                  key={idx}
                  className="grid gap-2 sm:grid-cols-12 items-end p-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                >
                  <div className="sm:col-span-6">
                    <Field label={`Dòng #${idx + 1} — Sản phẩm / Thiết bị / Bộ Oligo *`}>
                      <select
                        className={inputClass}
                        value={currentItemId}
                        onChange={(e) => {
                          const v = e.target.value;
                          setLines((prev) => prev.map((r, i) => (i === idx ? { ...r, itemId: v } : r)));
                        }}
                        required
                      >
                        {domainItems.map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.code} — {it.name} ({it.base_uom})
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <div className="sm:col-span-2">
                    <Field label="Số lượng đặt *">
                      <input
                        className={inputClass}
                        inputMode="decimal"
                        value={ln.qty}
                        onChange={(e) => {
                          const v = e.target.value;
                          setLines((prev) => prev.map((r, i) => (i === idx ? { ...r, qty: v } : r)));
                        }}
                        required
                      />
                    </Field>
                  </div>
                  <div className="sm:col-span-3">
                    <Field label="Giá chuyển giao (VND)">
                      <input
                        className={inputClass}
                        inputMode="numeric"
                        value={ln.price}
                        onChange={(e) => {
                          const v = e.target.value;
                          setLines((prev) => prev.map((r, i) => (i === idx ? { ...r, price: v } : r)));
                        }}
                      />
                    </Field>
                  </div>
                  <div className="sm:col-span-1 flex justify-end pb-1">
                    {lines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                        className="px-2.5 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 text-xs font-bold cursor-pointer"
                        title="Xóa dòng mặt hàng này"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Bảng khai báo danh sách Trình tự Primer / Probe / Amplicon khi chọn P-OLIGO */}
        {targetModule === "OLIGO" && (
          <div className="p-3.5 rounded-xl bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800/80 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-extrabold text-purple-950 dark:text-purple-200">
                  🧬 3. Khai báo Danh sách Trình tự Primer / Probe / Amplicon (5&apos; → 3&apos;) cần tổng hợp:
                </div>
                <div className="text-[11px] text-purple-800/80 dark:text-purple-300/80">
                  Nhập từng dòng, dán văn bản hoặc tải lên từ file Excel (.xlsx / .csv) để hệ thống tự động tính chiều dài (nt), MW, Tm và gắn vào Đơn Tổng Hợp Oligo.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => downloadOligoSequenceExcelTemplate()}
                  className="px-2.5 py-1 rounded-lg border border-emerald-400 dark:border-emerald-700 bg-white dark:bg-slate-900 hover:bg-emerald-50 text-emerald-800 dark:text-emerald-300 text-xs font-bold cursor-pointer"
                >
                  📥 Tải file Excel mẫu (.xlsx)
                </button>
                <label className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1">
                  <span>📤 Nhập trình tự từ file Excel (.xlsx)</span>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      try {
                        const parsed = await parseOligoSequenceExcelFile(file, {
                          scale_code: "200NMOL",
                          purification: "OPC",
                          format: "LYOPHILIZED",
                        });
                        if (parsed.rows.length === 0) {
                          window.alert("Không tìm thấy trình tự hợp lệ trong file Excel.");
                          return;
                        }
                        setOligoRows(
                          parsed.rows.map((r) => ({
                            name: r.name,
                            sequence: r.sequence,
                            scale_code: (["25NMOL", "50NMOL", "100NMOL", "200NMOL", "250NMOL", "500NMOL", "1000NMOL"].includes(r.scale_code)
                              ? r.scale_code
                              : "200NMOL") as any,
                            purification: (["DESALT", "OPC", "HPLC", "PAGE", "PCR_GEL", "PLASMID_DESALT"].includes(r.purification)
                              ? r.purification
                              : "OPC") as any,
                            format: (r.format === "LIQUID" ? "LIQUID_100UM" : "LYOPHILIZED") as any,
                            role: inferRowRoleFromSeqAndName(r.name, r.sequence, r.role),
                          }))
                        );
                        setOligoBulkText(parsed.text);
                      } catch (err: any) {
                        window.alert(`Lỗi đọc file Excel: ${err?.message || "Định dạng không hợp lệ"}`);
                      }
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setOligoMode("TABLE")}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                    oligoMode === "TABLE"
                      ? "bg-purple-700 text-white"
                      : "bg-white dark:bg-slate-900 border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200"
                  }`}
                >
                  📑 Nhập từng dòng trình tự ({oligoRows.length})
                </button>
                <button
                  type="button"
                  onClick={() => setOligoMode("BULK")}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                    oligoMode === "BULK"
                      ? "bg-purple-700 text-white"
                      : "bg-white dark:bg-slate-900 border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200"
                  }`}
                >
                  📋 Dán nhanh từ Excel / Text
                </button>
              </div>
            </div>

            {oligoMode === "TABLE" ? (
              <div className="flex flex-col gap-2">
                {oligoRows.map((row, idx) => {
                  const cleanBases = row.sequence.replace(/\[[^\]]+\]/g, "").replace(/[^ACGTRYMKSWHBVDNUacgtrymkswhbvdnu]/g, "");
                  const rowRole = inferRowRoleFromSeqAndName(row.name, row.sequence, row.role);
                  return (
                    <div
                      key={idx}
                      className="grid gap-2 sm:grid-cols-12 items-end p-2 rounded-lg bg-white dark:bg-slate-900 border border-purple-200 dark:border-purple-800/70"
                    >
                      <div className="sm:col-span-2">
                        <Field label={`#${idx + 1} Tên trình tự`}>
                          <input
                            className={inputClass}
                            placeholder="VD: TARGET-F / TARGET-PRB / TARGET-Amplicon"
                            value={row.name}
                            onChange={(e) => {
                              const v = e.target.value;
                              setOligoRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, name: v, role: r.role || inferRowRoleFromSeqAndName(v, r.sequence) } : r
                                )
                              );
                            }}
                          />
                        </Field>
                      </div>
                      <div className="sm:col-span-4">
                        <Field label={`Trình tự 5' → 3' (${cleanBases.length} nt)`} hint="Hỗ trợ đánh dấu huỳnh quang [FAM]...[BHQ1], [HEX], [CY5] & Amplicon dài (>60 nt)">
                          <input
                            className={`${inputClass} font-mono`}
                            placeholder="VD: GAGTGTGGATTCGCACTCCT hoặc [FAM]...[BHQ1] hoặc chuỗi Amplicon"
                            value={row.sequence}
                            onChange={(e) => {
                              const v = e.target.value;
                              setOligoRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, sequence: v, role: inferRowRoleFromSeqAndName(r.name, v, r.role) } : r
                                )
                              );
                            }}
                          />
                        </Field>
                      </div>
                      <div className="sm:col-span-2">
                        <Field label="Phân loại">
                          <select
                            className={inputClass}
                            value={rowRole === "TEMPLATE" ? "AMPLICON_LINEAR" : rowRole}
                            onChange={(e) => {
                              const v = e.target.value as "PRIMER" | "PROBE" | "TEMPLATE" | "AMPLICON_LINEAR" | "AMPLICON_PLASMID";
                              setOligoRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        role: v,
                                        purification:
                                          v === "AMPLICON_LINEAR" || v === "TEMPLATE"
                                            ? "PCR_GEL"
                                            : v === "AMPLICON_PLASMID"
                                            ? "PLASMID_DESALT"
                                            : v === "PROBE"
                                            ? "HPLC"
                                            : "OPC",
                                      }
                                    : r
                                )
                              );
                            }}
                          >
                            <option value="PRIMER">🧬 Primer (Mồi)</option>
                            <option value="PROBE">🔬 Probe (Đầu dò)</option>
                            <option value="AMPLICON_LINEAR">🧪 Amplicon Linear (Kit PCR/Gel)</option>
                            <option value="AMPLICON_PLASMID">🧬 Amplicon Plasmid (Tách chiết + Khử muối)</option>
                          </select>
                        </Field>
                      </div>
                      <div className="sm:col-span-1">
                        <Field label="Scale">
                          <select
                            className={inputClass}
                            value={row.scale_code}
                            onChange={(e) => {
                              const v = e.target.value as any;
                              setOligoRows((prev) => prev.map((r, i) => (i === idx ? { ...r, scale_code: v } : r)));
                            }}
                          >
                            <option value="25NMOL">25 nmol</option>
                            <option value="50NMOL">50 nmol</option>
                            <option value="100NMOL">100 nmol</option>
                            <option value="200NMOL">200 nmol</option>
                            <option value="250NMOL">250 nmol</option>
                            <option value="500NMOL">500 nmol</option>
                            <option value="1000NMOL">1000 nmol</option>
                          </select>
                        </Field>
                      </div>
                      <div className="sm:col-span-2">
                        <Field label="Tinh sạch & Định dạng">
                          <div className="flex gap-1">
                            <select
                              className={inputClass}
                              value={row.purification}
                              onChange={(e) => {
                                const v = e.target.value as any;
                                setOligoRows((prev) => prev.map((r, i) => (i === idx ? { ...r, purification: v } : r)));
                              }}
                            >
                              <option value="DESALT">DESALT</option>
                              <option value="OPC">OPC</option>
                              <option value="HPLC">HPLC</option>
                              <option value="PAGE">PAGE</option>
                              <option value="PCR_GEL">Kit PCR / Gel</option>
                              <option value="PLASMID_DESALT">Tách chiết Plasmid + Khử muối</option>
                            </select>
                            <select
                              className={inputClass}
                              value={row.format}
                              onChange={(e) => {
                                const v = e.target.value as any;
                                setOligoRows((prev) => prev.map((r, i) => (i === idx ? { ...r, format: v } : r)));
                              }}
                            >
                              <option value="LYOPHILIZED">Đông khô</option>
                              <option value="LIQUID_100UM">100 µM</option>
                              <option value="LIQUID_10UM">10 µM</option>
                            </select>
                          </div>
                        </Field>
                      </div>
                      <div className="sm:col-span-1 flex justify-end pb-1">
                        {oligoRows.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setOligoRows((prev) => prev.filter((_, i) => i !== idx))}
                            className="px-2 py-1.5 rounded-lg border border-rose-300 text-rose-600 hover:bg-rose-50 text-xs font-bold cursor-pointer"
                            title="Xóa trình tự này"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      setOligoRows((prev) => [
                        ...prev,
                        {
                          name: `PRIMER-${prev.length + 1}`,
                          sequence: "",
                          scale_code: "200NMOL",
                          purification: "OPC",
                          format: "LYOPHILIZED",
                          role: "PRIMER",
                        },
                      ])
                    }
                    className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold cursor-pointer"
                  >
                    + Thêm trình tự Primer (Mồi)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setOligoRows((prev) => [
                        ...prev,
                        {
                          name: `PROBE-${prev.length + 1}`,
                          sequence: "[FAM]CCAYTCRTCCBGCRGGBTR[BHQ1]",
                          scale_code: "200NMOL",
                          purification: "HPLC",
                          format: "LYOPHILIZED",
                          role: "PROBE",
                        },
                      ])
                    }
                    className="px-3 py-1.5 rounded-lg border border-purple-400 dark:border-purple-700 bg-white dark:bg-slate-900 text-purple-800 dark:text-purple-200 text-xs font-bold hover:bg-purple-100 cursor-pointer"
                  >
                    + Thêm Probe TaqMan ([FAM]...[BHQ1])
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setOligoRows((prev) => [
                        ...prev,
                        {
                          name: `AMPLICON-LINEAR-${prev.length + 1}`,
                          sequence: "",
                          scale_code: "200NMOL",
                          purification: "PCR_GEL",
                          format: "LYOPHILIZED",
                          role: "AMPLICON_LINEAR",
                        },
                      ])
                    }
                    className="px-3 py-1.5 rounded-lg border border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 text-xs font-bold hover:bg-amber-100 cursor-pointer"
                  >
                    + Thêm Amplicon Linear (Kit PCR/Gel)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setOligoRows((prev) => [
                        ...prev,
                        {
                          name: `AMPLICON-PLASMID-${prev.length + 1}`,
                          sequence: "",
                          scale_code: "200NMOL",
                          purification: "PLASMID_DESALT",
                          format: "LYOPHILIZED",
                          role: "AMPLICON_PLASMID",
                        },
                      ])
                    }
                    className="px-3 py-1.5 rounded-lg border border-teal-400 dark:border-teal-700 bg-teal-50 dark:bg-teal-950/30 text-teal-800 dark:text-teal-300 text-xs font-bold hover:bg-teal-100 cursor-pointer"
                  >
                    + Thêm Amplicon Plasmid (Tách chiết + Khử muối)
                  </button>
                </div>
              </div>
            ) : (
              <Field
                label="Dán danh sách trình tự (Mỗi dòng 1 chuỗi: Tên; Trình tự 5'→3'; Scale; Tinh sạch; Định dạng)"
                hint="Ví dụ: DEN1-F; GAGTGTGGATTCGCACTCCT; 200NMOL; OPC; LYOPHILIZED"
              >
                <textarea
                  rows={5}
                  className={`${inputClass} font-mono text-xs`}
                  value={oligoBulkText}
                  onChange={(e) => setOligoBulkText(e.target.value)}
                />
              </Field>
            )}
          </div>
        )}

        <ErrorNote error={createMut.error ?? catalog.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onDone("")}>
            Hủy
          </Button>
          <Button type="submit" disabled={createMut.isPending || resolvedLines.length === 0}>
            {createMut.isPending
              ? "Đang phân luồng đơn…"
              : `Gửi & Phân luồng Đơn Nội Bộ (${resolvedLines.length} dòng mặt hàng)`}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function OrderPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useFactoryMe();
  const [shipping, setShipping] = useState(false);
  const [toast, setToast] = useState<{
    msg: string;
    targetTab?: string;
    oligoOrderId?: string;
    devicePoId?: string;
  } | null>(null);
  const [editingNotes, setEditingNotes] = useState(false);
  const [notesDraft, setNotesDraft] = useState("");
  const [editingDate, setEditingDate] = useState(false);
  const [newCommitDate, setNewCommitDate] = useState("");
  const [dateChangeReason, setDateChangeReason] = useState("");
  const [confirmDateWarning, setConfirmDateWarning] = useState(false);
  const [addingOligoSeq, setAddingOligoSeq] = useState(false);
  const [newSeqRows, setNewSeqRows] = useState<OligoSequenceRowDraft[]>(() => [
    { name: "Primer-F", sequence: "", scale_code: "200NMOL", purification: "OPC", format: "LYOPHILIZED" },
    { name: "Primer-R", sequence: "", scale_code: "200NMOL", purification: "OPC", format: "LYOPHILIZED" },
    { name: "Probe", sequence: "", scale_code: "200NMOL", purification: "HPLC", format: "LYOPHILIZED" },
  ]);
  const newSeqText = React.useMemo(() => serializeOligoSequenceRows(newSeqRows), [newSeqRows]);

  const [viewingShipment, setViewingShipment] = useState<ShipmentRecord | null>(null);
  const order = useQuery({
    queryKey: ["factory", "internal-order", id],
    queryFn: () => api<OrderDetail>(`/api/factory/intake/orders/${id}`),
  });

  const refresh = () => {
    setShipping(false);
    setEditingNotes(false);
    setEditingDate(false);
    setDateChangeReason("");
    setConfirmDateWarning(false);
    qc.invalidateQueries({ queryKey: ["factory", "internal-order", id] });
    qc.invalidateQueries({ queryKey: ["factory", "internal-orders"] });
    qc.invalidateQueries({ queryKey: ["factory", "intake-shipments"] });
    qc.invalidateQueries({ queryKey: ["factory", "stock"] });
    qc.invalidateQueries({ queryKey: ["factory", "kit"] });
    qc.invalidateQueries({ queryKey: ["factory", "oligo"] });
    qc.invalidateQueries({ queryKey: ["factory", "oligo-orders"] });
    qc.invalidateQueries({ queryKey: ["factory", "device"] });
  };

  const moveDate = useMutation({
    mutationFn: ({ date, reason }: { date: string; reason: string }) =>
      api(`/api/factory/intake/orders/${id}/date`, {
        method: "POST",
        json: { committed_date: date, reason, version: order.data!.version },
      }),
    onSuccess: refresh,
  });

  const saveNotesMut = useMutation({
    mutationFn: (notes: string) =>
      api(`/api/factory/intake/orders/${id}`, {
        method: "PATCH",
        json: { notes },
      }),
    onSuccess: refresh,
  });

  const addOligoSeqMut = useMutation({
    mutationFn: () =>
      api<{ oligo_order_id: string; oligo_order_code: string; added_count: number; message: string }>(
        "/api/factory/intake/ops",
        {
          method: "POST",
          json: {
            op: "add_oligo_sequences_to_order",
            order_id: id,
            sequences_text: newSeqText,
          },
        }
      ),
    onSuccess: (res) => {
      setAddingOligoSeq(false);
      setToast({
        msg: `✅ ${res.message}`,
        targetTab: "factory-oligo",
        oligoOrderId: res.oligo_order_id,
      });
      refresh();
    },
  });

  const dispatchProdMut = useMutation({
    mutationFn: ({ lineId, forceNew }: { lineId: string; forceNew?: boolean }) =>
      api<{
        domain: string;
        order_code: string;
        order_id?: string;
        target_tab: string;
        already_existed?: boolean;
        message: string;
      }>("/api/factory/intake/ops", {
        method: "POST",
        idempotent: true,
        json: { op: "dispatch_to_production", order_id: id, line_id: lineId, force_new: forceNew },
      }),
    onSuccess: (res) => {
      setToast({
        msg: `✅ ${res.message}`,
        targetTab: res.target_tab,
        oligoOrderId: res.domain === "OLIGO" ? res.order_id : undefined,
        devicePoId: res.domain === "DEVICE" ? (res.order_id || id) : undefined,
      });
      refresh();
    },
  });

  const o = order.data;
  const modMeta = MODULE_META[o?.module_key ?? "KIT"] ?? MODULE_META.KIT;
  const canShip =
    me.data?.permissions.includes("intake.shipment.post") &&
    o &&
    ["ACCEPTED", "IN_PRODUCTION", "READY", "PARTIALLY_DELIVERED"].includes(o.status);
  const canDeleteOrder = Boolean(me.data?.is_root || me.data?.permissions.includes("intake.order.manage"));

  const [mrpProductFilter, setMrpProductFilter] = useState<string | null>(null);
  const mrpSectionRef = React.useRef<HTMLDivElement | null>(null);

  const deleteOrderMut = useMutation({
    mutationFn: () =>
      api(`/api/factory/intake/orders/${id}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["factory", "internal-orders"] });
      qc.invalidateQueries({ queryKey: ["factory", "device", "workflow"] });
      qc.invalidateQueries({ queryKey: ["factory", "device", "orders"] });
      onClose();
    },
  });

  const navigateToModule = (tabKey: string, oligoOrderId?: string, devicePoId?: string) => {
    if (typeof window !== "undefined") {
      if (oligoOrderId) {
        window.sessionStorage.setItem("factory_open_oligo_order_id", oligoOrderId);
      }
      if (devicePoId) {
        window.sessionStorage.setItem("factory_open_device_po_id", devicePoId);
      }
      window.dispatchEvent(new CustomEvent("factory-switch-tab", { detail: { tab: tabKey, oligoOrderId, devicePoId } }));
      if (oligoOrderId) {
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent("factory-open-oligo-order", { detail: { oligoOrderId } }));
        }, 120);
      }
      if (devicePoId) {
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent("factory-open-device-po", { detail: { poId: devicePoId } }));
        }, 120);
      }
    }
  };

  const primaryOligoOrder = o?.module_key === "OLIGO" ? o?.linked_oligo_orders?.[0] : undefined;
  if (o && o.module_key === "OLIGO" && primaryOligoOrder?.id) {
    return (
      <OligoOrderPanel
        key={primaryOligoOrder.id}
        id={primaryOligoOrder.id}
        canDeliver={Boolean(canShip)}
        onClose={onClose}
        titleOverride={`Chi tiết Đơn Oligo ${primaryOligoOrder.code} (Đơn nội bộ: ${o.code}) — PO Kinh doanh: ${o.kd_po_code}`}
        headerBanner={
          <div className="p-2.5 rounded-xl bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${modMeta.color}`}>
                {modMeta.badge} ({o.org_unit_name})
              </span>
              <span className="text-slate-600 dark:text-slate-300">
                Trạng thái Đơn nội bộ <b>{o.code}</b>:
              </span>
              <StatusBadge status={STATUS[o.status][0]} label={STATUS[o.status][1]} />
              <span className="text-slate-600 dark:text-slate-300">
                · Hình thức: <b>{o.ship_mode === "DROP_SHIP" ? "🚚 Giao thẳng khách" : isDeptInternalOrder(o) ? "🏭 Giao nội bộ phòng ban" : "🏢 Về kho Kinh doanh"}</b>
              </span>
            </div>
            <button
              type="button"
              onClick={() => navigateToModule("factory-oligo", primaryOligoOrder.id)}
              className="px-2.5 py-1 rounded-lg bg-purple-700 hover:bg-purple-800 text-white font-bold text-[11px] cursor-pointer"
            >
              🧬 Mở tại Phòng Tổng hợp Oligo ({primaryOligoOrder.code}) ↗
            </button>
          </div>
        }
        footerSlot={
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-col gap-2">
            {o.actions.some((a) => a.action === "accept") && <AcceptForm order={o} onDone={refresh} />}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ActionBar
                endpoint={`/api/factory/intake/orders/${o.id}/actions`}
                version={o.version}
                actions={o.actions.filter((a) => a.action !== "accept")}
                labels={ACTIONS}
                onDone={refresh}
              />
              {canShip && !shipping && (
                <Button onClick={() => setShipping(true)}>🚚 Lập Phiếu Xuất Giao Hàng{isDeptInternalOrder(o) ? "" : " (Kho KD)"}</Button>
              )}
            </div>
            {canShip && shipping && (
              <ShipmentForm orderId={o.id} orgUnitId={o.org_unit_id} lines={o.lines} onDone={refresh} />
            )}
          </div>
        }
      />
    );
  }

  return (
    <Card
      title={o ? `Chi tiết Đơn nội bộ ${o.code} — PO Kinh doanh: ${o.kd_po_code}` : "Đơn nội bộ"}
      actions={
        <div className="flex items-center gap-2">
          {canDeleteOrder && o && (
            <button
              type="button"
              disabled={deleteOrderMut.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    `Bạn có chắc chắn muốn xóa Đơn Nội Bộ ${o.code} (${o.kd_po_code}) và các lệnh sản xuất nháp liên kết?`
                  )
                ) {
                  deleteOrderMut.mutate();
                }
              }}
              className="px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 text-rose-700 dark:text-rose-300 font-bold text-xs cursor-pointer"
            >
              🗑️ Xóa đơn
            </button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Đóng
          </Button>
        </div>
      }
    >
      <ErrorNote error={order.error ?? moveDate.error ?? saveNotesMut.error ?? dispatchProdMut.error ?? deleteOrderMut.error} />
      {toast && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-3.5 py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
          <span>{toast.msg}</span>
          <div className="flex items-center gap-2">
            {toast.targetTab && (
              <Button onClick={() => navigateToModule(toast.targetTab!, toast.oligoOrderId, toast.devicePoId)}>
                Mở phân hệ sản xuất tương ứng →
              </Button>
            )}
            <button type="button" className="text-emerald-600 hover:underline cursor-pointer" onClick={() => setToast(null)}>
              Đóng
            </button>
          </div>
        </div>
      )}

      {o && (
        <div className="flex flex-col gap-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={STATUS[o.status][0]} label={STATUS[o.status][1]} />
              <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${modMeta.color}`}>
                {modMeta.badge} ({o.org_unit_name})
              </span>
              <span>
                · KD yêu cầu: <b>{fmtDate(o.requested_date)}</b> · Cam kết: <b>{fmtDate(o.committed_date)}</b>
                {o.due_date_change_count > 0 && (
                  <span className="ml-1 px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-[10px] font-bold">
                    ⚠️ Đã dời lịch {o.due_date_change_count} lần
                  </span>
                )}
              </span>
              <span>
                · Hình thức: <b>{o.ship_mode === "DROP_SHIP" ? "🚚 Giao thẳng khách" : isDeptInternalOrder(o) ? "🏭 Giao nội bộ phòng ban" : "🏢 Về kho Kinh doanh"}</b>
              </span>
            </div>
            <div className="text-[11px] text-slate-500">{modMeta.desc}</div>
          </div>

          {/* Khung Ghi chú đơn hàng (Hiển thị rõ ràng & cho phép sửa) */}
          <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800/70 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-amber-900 dark:text-amber-200">
                📝 Ghi chú đối với Đơn hàng ({o.code}):
              </span>
              {!editingNotes && (
                <button
                  type="button"
                  onClick={() => {
                    setNotesDraft(o.notes || "");
                    setEditingNotes(true);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-[11px] font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-100 cursor-pointer"
                >
                  ✏️ Sửa ghi chú
                </button>
              )}
            </div>
            {editingNotes ? (
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  className={`${inputClass} flex-1`}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  placeholder="Nhập ghi chú đơn hàng, yêu cầu đóng gói, hạn dùng, COA..."
                />
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    disabled={saveNotesMut.isPending}
                    onClick={() => saveNotesMut.mutate(notesDraft)}
                  >
                    💾 Lưu ghi chú
                  </Button>
                  <Button variant="ghost" onClick={() => setEditingNotes(false)}>
                    Hủy
                  </Button>
                </div>
              </div>
            ) : (
              <div className="text-slate-800 dark:text-slate-200 whitespace-pre-line">
                {o.notes || <span className="italic text-slate-400">Chưa có ghi chú đơn hàng.</span>}
              </div>
            )}
          </div>

          {/* Liên kết trực tiếp với Đơn Oligo & Nút Xuất COA / Thêm Trình Tự Primer-Probe ngay trên Đơn Nội Bộ */}
          {o.module_key === "OLIGO" && (
            <div className="p-3 rounded-xl bg-purple-50/70 dark:bg-purple-950/25 border border-purple-200 dark:border-purple-800/70 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-extrabold text-purple-950 dark:text-purple-200">
                    🧬 Đơn Tổng Hợp Oligo Đang Liên Kết ({o.linked_oligo_orders?.length ?? 0} đơn):
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {(o.linked_oligo_orders ?? []).map((oo) => (
                      <div
                        key={oo.id}
                        className="flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 border border-purple-200 dark:border-purple-800"
                      >
                        <button
                          type="button"
                          onClick={() => navigateToModule("factory-oligo", oo.id)}
                          className="font-mono font-extrabold text-purple-700 dark:text-purple-300 hover:underline cursor-pointer"
                        >
                          🔗 {oo.code} ({oo.sequence_count} trình tự) ↗
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            printOrderCoa(oo.id, "ALL").catch((e) => window.alert(e.message))
                          }
                          className="px-2 py-0.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[10px] cursor-pointer"
                          title="Xuất đầy đủ COA Đơn hàng (gồm cả Primer/Probe và trình tự dài / Amplicon)"
                        >
                          📜 COA Đơn hàng
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            printOrderCoa(oo.id, "AMPLICONS_ONLY").catch((e) => window.alert(e.message))
                          }
                          className="px-2 py-0.5 rounded-lg border border-purple-300 dark:border-purple-700 bg-purple-50 dark:bg-purple-950/50 text-purple-800 dark:text-purple-300 font-bold text-[10px] cursor-pointer"
                          title="Xuất COA Amplicon"
                        >
                          🧬 COA Amplicon
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAddingOligoSeq((v) => !v)}
                  className="px-3 py-1.5 rounded-lg bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs cursor-pointer"
                >
                  {addingOligoSeq ? "Đóng khung thêm trình tự ▲" : "🧬 + Thêm trình tự Primer / Probe"}
                </button>
              </div>

              {addingOligoSeq && (
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-purple-200 dark:border-purple-800 flex flex-col gap-2.5">
                  <OligoSequenceRowsEditor rows={newSeqRows} onChange={setNewSeqRows} />
                  <ErrorNote error={addOligoSeqMut.error} />
                  <div className="flex justify-end gap-2 border-t border-purple-100 dark:border-purple-900/50 pt-2">
                    <Button variant="ghost" onClick={() => setAddingOligoSeq(false)}>
                      Hủy
                    </Button>
                    <Button
                      disabled={addOligoSeqMut.isPending || !newSeqText.trim()}
                      onClick={() => addOligoSeqMut.mutate()}
                    >
                      {addOligoSeqMut.isPending ? "Đang nạp trình tự…" : "💾 Lưu & Thêm Trình Tự vào Đơn Oligo"}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Khung Xuất COA Chính Thức Cho Sản Phẩm Phòng Sản Xuất Kit (KIT) */}
          {(o.module_key === "KIT" || (o.issued_kit_coas && o.issued_kit_coas.length > 0)) && (
            <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/70 flex flex-col gap-2">
              <div className="font-extrabold text-emerald-950 dark:text-emerald-200">
                📜 Giấy Chứng Nhận Phân Tích Chất Lượng (COA) Đã Cấp Cho Đơn Kit ({o.issued_kit_coas?.length ?? 0} bản COA):
              </div>
              {o.issued_kit_coas && o.issued_kit_coas.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  {o.issued_kit_coas.map((c: any) => (
                    <div
                      key={c.id}
                      className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800"
                    >
                      <span className="font-mono font-extrabold text-emerald-800 dark:text-emerald-300 text-xs">
                        📜 {c.code} · Lô {c.lot_code} ({c.product_code})
                      </span>
                      <button
                        type="button"
                        onClick={() => printKitCoaCertificate(c, DEFAULT_QC_FORMS_CONFIG, "BI")}
                        className="px-2 py-0.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[10px] cursor-pointer"
                        title="In / Tải COA Song ngữ chuẩn ABT"
                      >
                        📄 In COA (Song ngữ)
                      </button>
                      <button
                        type="button"
                        onClick={() => printKitCoaCertificate(c, DEFAULT_QC_FORMS_CONFIG, "VI")}
                        className="px-2 py-0.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 font-bold text-[10px] cursor-pointer"
                      >
                        🇻🇳 COA (VI)
                      </button>
                      <button
                        type="button"
                        onClick={() => printKitCoaCertificate(c, DEFAULT_QC_FORMS_CONFIG, "EN")}
                        className="px-2 py-0.5 rounded-lg border border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300 font-bold text-[10px] cursor-pointer"
                      >
                        🇬🇧 COA (EN)
                      </button>
                      {c.qc_test_id && (
                        <button
                          type="button"
                          onClick={() => printTestCoa(c.qc_test_id, DEFAULT_QC_FORMS_CONFIG).catch((e) => window.alert(e.message))}
                          className="px-2 py-0.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-[10px] cursor-pointer"
                        >
                          🖨️ Phiếu KQ QC
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  Lô Kit của đơn này đang trong quá trình sản xuất / kiểm nghiệm FQC tại Phòng QA/QC. Ngay khi QA/QC ký duyệt giải phóng lô &amp; cấp COA, nút tải COA sẽ tự động xuất hiện tại đây.
                </div>
              )}
            </div>
          )}

          {/* Khung Xuất Phiếu KQ FQC / COA & Phiếu Thử Nghiệm Cho Sản Phẩm Phòng Kỹ Thuật – Thiết Bị (DEVICE) */}
          {(o.module_key === "DEVICE" || (o.device_fqc_coas && o.device_fqc_coas.length > 0)) && (
            <div className="p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/25 border border-sky-200 dark:border-sky-800/70 flex flex-col gap-2">
              <div className="font-extrabold text-sky-950 dark:text-sky-200">
                🖥️ Hồ Sơ Xuất Xưởng (Phiếu KQ FQC &amp; Phiếu Thử Nghiệm Thiết Bị) Theo Từng Số Serial ({o.device_fqc_coas?.length ?? 0} máy đã duyệt FQC):
              </div>
              {o.device_fqc_coas && o.device_fqc_coas.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  {o.device_fqc_coas.map((df) => (
                    <div
                      key={df.test_id}
                      className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-800"
                    >
                      <span className="font-mono font-extrabold text-sky-800 dark:text-sky-300 text-xs">
                        🖥️ Serial {df.serial_no} · {df.model_code}
                        {df.revision_code ? ` (Rev ${df.revision_code})` : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => printTestCoa(df.test_id, DEFAULT_QC_FORMS_CONFIG).catch((e) => window.alert(e.message))}
                        className="px-2 py-0.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-bold text-[10px] cursor-pointer"
                        title="In Phiếu Trả Kết Quả Kiểm Nghiệm Xuất Xưởng (FQC / COA Thiết bị)"
                      >
                        🖨️ In Phiếu KQ FQC / COA ({df.test_code})
                      </button>
                      {df.trial_attachment_name && df.trial_attachment_data && (
                        <a
                          href={df.trial_attachment_data}
                          download={df.trial_attachment_name}
                          className="px-2 py-0.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[10px]"
                          title="Tải file scan Phiếu kiểm tra thử nghiệm đã ký của KTCN"
                        >
                          📎 Tải Phiếu thử nghiệm: {df.trial_attachment_name}
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  Thiết bị đang trong quá trình lắp ráp / kiểm tra thử nghiệm và đo kiểm FQC. Ngay khi Phòng QA/QC duyệt ĐẠT phiếu FQC cho từng mã Serial, nút in Phiếu KQ FQC / COA và tải Phiếu thử nghiệm sẽ hiển thị tại đây.
                </div>
              )}
            </div>
          )}

          {/* Cảnh báo rõ ràng nếu là phiếu Forecast Quý (chỉ dự trù NVL, không phát lệnh SX) */}
          {isForecastOrder(o) && (
            <>
              <div className="p-3 rounded-xl bg-amber-50/60 dark:bg-amber-950/25 border border-amber-300/80 dark:border-amber-800/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <div className="font-extrabold text-amber-900 dark:text-amber-200">
                    📊 Phiếu Forecast Quý — Chỉ Dùng Để Nổ BOM &amp; Dự Trù Nguyên Vật Liệu (MRP / PR)
                  </div>
                  <div className="text-[11px] text-amber-800/90 dark:text-amber-300/90">
                    Forecast không dùng để phát lệnh sản xuất hay xuất giao hàng. Bấm <b>&ldquo;📊 Nổ BOM dự trù NVL&rdquo;</b> trên từng mã bên dưới để lọc riêng mã đó, hoặc xem bảng tổng hợp toàn bộ Forecast ngay bên dưới.
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px] text-amber-900 dark:text-amber-200">
                    <span className="font-bold">Forecast thuộc quý:</span>
                    <ForecastQuarterBadge orderId={o.id} year={o.forecast_year} quarter={o.forecast_quarter} />
                    {!(o.forecast_year && o.forecast_quarter) && (
                      <span className="font-semibold text-rose-600 dark:text-rose-400">
                        Phiếu chưa gán quý — bấm để gán, cột “So sánh theo quý” bên dưới mới có số liệu.
                      </span>
                    )}
                  </div>
                </div>
                {mrpProductFilter && (
                  <Button variant="secondary" onClick={() => setMrpProductFilter(null)}>
                    📊 Xem dự trù toàn bộ Forecast
                  </Button>
                )}
              </div>
              <OrderMrpForecastSection
                orderId={o.id}
                kdPoCode={o.kd_po_code}
                isForecast={true}
                productFilter={mrpProductFilter}
                onClearProductFilter={() => setMrpProductFilter(null)}
                sectionRef={mrpSectionRef}
              />
            </>
          )}

          {/* Liên kết đồng bộ trực tiếp với Đơn PO Sản Xuất Thiết Bị & Nổ BOM (MRP) tại Phòng Kỹ thuật – Công nghệ */}
          {o.module_key === "DEVICE" && !isForecastOrder(o) && (
            <div className="p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/25 border border-sky-200 dark:border-sky-800/70 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <div className="font-extrabold text-sky-950 dark:text-sky-200">
                  ⚙️ Đơn PO Sản Xuất Thiết Bị Đang Đồng Bộ (Phòng Kỹ thuật – Công nghệ):
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-800 font-mono font-bold text-sky-700 dark:text-sky-300">
                    📋 PO Sản xuất: {o.kd_po_code} (Đơn nội bộ: {o.code})
                  </span>
                  {o.device_po_summary && o.device_po_summary.pr_codes.length > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 font-mono font-bold text-[11px]">
                      🛒 Đề nghị mua PR: {o.device_po_summary.pr_codes.join(", ")}
                    </span>
                  )}
                  {o.device_po_summary && o.device_po_summary.subcontract_codes.length > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-purple-100 dark:bg-purple-950/70 text-purple-800 dark:text-purple-300 font-mono font-bold text-[11px]">
                      🔨 Đơn gia công: {o.device_po_summary.subcontract_codes.join(", ")}
                    </span>
                  )}
                  {o.device_po_summary && o.device_po_summary.wo_codes.length > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 font-mono font-bold text-[11px]">
                      🔧 Lệnh lắp ráp WO: {o.device_po_summary.wo_codes.join(", ")}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  Luồng chuẩn Kỹ thuật – Công nghệ: <b>Đồng bộ PO Sản xuất (Tab 3)</b> ➔ <b>Nổ định mức BOM (MRP)</b> ➔{" "}
                  <b>Đề nghị mua hàng (PR) / Tách đơn gia công ngoài</b> ➔ <b>Phát Lệnh lắp ráp (WO) & Cấp Serial (Tab 4)</b>.
                </div>
              </div>
              <button
                type="button"
                onClick={() => navigateToModule("factory-device", undefined, o.id)}
                className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs cursor-pointer shadow-xs"
              >
                📋 Mở PO Sản Xuất & Nổ BOM / Tách PR / Gia công (Tab 3) ↗
              </button>
            </div>
          )}

          {o.ship_to && (
            <p className="text-slate-600 dark:text-slate-300">
              📍 Địa chỉ giao nhận: <b>{o.ship_to.name}</b> — {o.ship_to.address}{" "}
              {o.ship_to.receiver && `· Người nhận: ${o.ship_to.receiver}`} {o.ship_to.phone}
            </p>
          )}

          {dispatchProdMut.error && <ErrorNote error={dispatchProdMut.error} />}
          {toast && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-3.5 py-2.5 text-xs font-semibold text-emerald-800 dark:text-emerald-200 shadow-xs">
              <span>{toast.msg}</span>
              <div className="flex items-center gap-2">
                {toast.targetTab && (
                  <Button onClick={() => navigateToModule(toast.targetTab!, toast.oligoOrderId, toast.devicePoId)}>
                    Mở phân hệ sản xuất xử lý ngay →
                  </Button>
                )}
                <button
                  type="button"
                  className="text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  onClick={() => setToast(null)}
                >
                  Đóng
                </button>
              </div>
            </div>
          )}

          <Table
            head={[
              "#",
              "Mã & Tên Sản phẩm Đặt hàng",
              "Số lượng Đặt / Đã giao",
              "Tồn Thành phẩm Khả dụng",
              isForecastOrder(o)
                ? "Phân luồng Dự trù"
                : o.module_key === "DEVICE"
                  ? "PO Sản Xuất Thiết Bị (MRP / PR / Gia công / WO) Đã Đồng Bộ"
                  : "Lệnh Sản Xuất / Đơn Tổng Hợp Oligo Đã Gắn",
              isForecastOrder(o)
                ? `So sánh theo quý${o.forecast_year && o.forecast_quarter ? ` Q${o.forecast_quarter}/${o.forecast_year}` : ""} (Đặt PO / SX / Giao)`
                : "Chuyển tiếp Sản xuất (1-Click)",
            ]}
          >
            {o.lines.map((l) => {
              const isForecast = isForecastOrder(o);
              const isDeviceOrder = o.module_key === "DEVICE" || Boolean(l.device_model_id);
              const accSet = (l as any).accessory_set ? findAccessorySet((l as any).accessory_set) : null;
              const tracked = isDeviceOrder
                ? l.device_po_sync_badges ?? [
                    `PO SX: ${o.kd_po_code} [${o.status === "RECEIVED" ? "Chờ xác nhận PO" : "Đã đồng bộ PO & MRP"}]`,
                    ...(l.device_order_serials ?? []),
                  ]
                : [...(l.kit_order_lots ?? []), ...(l.oligo_order_codes ?? []), ...(l.device_order_serials ?? [])];
              const remainingQty = Math.max(0, Number(l.qty) - Number(l.qty_delivered));
              const availFg = Number(l.available_fg_qty ?? 0);
              const kdFactor = Math.max(1e-9, Number((l as any).kd_unit_factor || 1) || 1);
              const hasKdFactor = Math.abs(kdFactor - 1) > 1e-6;
              const availInKdUnit = hasKdFactor ? Math.floor((availFg / kdFactor) * 1000) / 1000 : availFg;
              const hasEnoughStock = availInKdUnit >= remainingQty && remainingQty > 0;
              const lineNoteText = String((l as any).line_notes ?? "")
                .replace(/\s*\r?\n\s*/g, " · ")
                .trim();
              const cellPadClass = lineNoteText ? "pt-2 pb-1 pr-3" : "py-2 pr-3";
              return (
                <React.Fragment key={l.id}>
                <tr>
                  <td className={cellPadClass}>{l.line_no}</td>
                  <td className={`${cellPadClass} min-w-[220px]`}>
                    <div className="font-mono font-bold text-slate-900 dark:text-white">
                      {l.kd_item_code}
                      {accSet ? <span className="text-indigo-700 dark:text-indigo-300">.{accSet.variant}</span> : null}
                      {l.kd_item_name && ` — ${l.kd_item_name}`}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[11px] text-slate-500">
                      {l.item_code ? (
                        <span>
                          Mã nhà máy: <b className="font-mono text-slate-700 dark:text-slate-300">{l.item_code}</b>
                          {hasKdFactor && (
                            <span className="ml-1 px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 text-sky-800 dark:text-sky-200 font-semibold text-[10px]">
                              1 {l.kd_unit || "ĐV KD"} = {fmtQty(kdFactor)} {l.base_uom}
                            </span>
                          )}
                          {" "}· Giá chuyển giao: {fmtQty(l.transfer_price)} đ/{l.kd_unit ?? l.base_uom}
                        </span>
                      ) : (
                        <span className="text-rose-600 font-semibold">Chưa gắn mã nhà máy</span>
                      )}
                      {accSet && (
                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-800 dark:text-indigo-200 font-mono text-[10px] font-bold">
                          Mã phụ {accSet.variant}: {accSet.items.map((i) => i.code).join(" + ")}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className={`${cellPadClass} whitespace-nowrap`}>
                    <div className="font-bold">
                      {fmtQty(l.qty)} {l.kd_unit}
                    </div>
                    <div className="text-[11px] text-slate-500">Đã giao: {fmtQty(l.qty_delivered)}</div>
                  </td>
                  <td className={`${cellPadClass} whitespace-nowrap`}>
                    {hasEnoughStock ? (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
                        ✅ Sẵn kho: {hasKdFactor ? `${fmtQty(availInKdUnit)} ${l.kd_unit || "ĐV KD"} (${fmtQty(availFg)} ${l.base_uom})` : `${fmtQty(availFg)} ${l.base_uom}`}
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                        ⚠️ Tồn kho: {hasKdFactor ? `${fmtQty(availInKdUnit)} ${l.kd_unit || "ĐV KD"} (${fmtQty(availFg)} ${l.base_uom})` : `${fmtQty(availFg)} ${l.base_uom}`} (Cần SX)
                      </span>
                    )}
                  </td>
                  <td className={cellPadClass}>
                    {isForecast ? (() => {
                      const sku = String(l.item_code || l.kd_item_code || "").trim().toUpperCase();
                      const filterKey = accSet ? `${sku}.${accSet.variant}` : sku;
                      const isSelectedFilter = mrpProductFilter === filterKey;
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            setMrpProductFilter(isSelectedFilter ? null : filterKey);
                            setTimeout(() => {
                              mrpSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                            }, 50);
                          }}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
                            isSelectedFilter
                              ? "bg-amber-600 text-white border-amber-600 shadow-xs"
                              : "bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/60"
                          }`}
                          title={
                            isSelectedFilter
                              ? "Đang lọc BOM cho mã này — bấm để xem lại toàn bộ Forecast"
                              : `Bấm để xem nổ định mức BOM & dự trù NVL riêng cho mã ${filterKey}`
                          }
                        >
                          <span>{isSelectedFilter ? "✅ Đang lọc BOM mã này" : "📊 Nổ BOM dự trù NVL (MRP)"}</span>
                        </button>
                      );
                    })() : tracked.length > 0 ? (
                      <div className="flex flex-col gap-1">
                        {tracked.map((t, idx) => (
                          <span
                            key={idx}
                            className="inline-block px-2 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 font-mono text-[11px] text-sky-700 dark:text-sky-300"
                          >
                            {t}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-slate-400 italic">Chưa phát lệnh sản xuất</span>
                    )}
                  </td>
                  <td className={`${cellPadClass} whitespace-nowrap`}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(() => {
                        if (isForecast) {
                          // Forecast không phát lệnh SX: thay vào đó so sánh Forecast quý vs. đã đặt PO / đã SX / đã giao trong quý
                          return (
                            <ForecastLineQuarterCompare
                              year={o.forecast_year}
                              quarter={o.forecast_quarter}
                              moduleKey={o.module_key}
                              itemCode={String(l.kd_item_code || l.item_code || "")}
                              unit={l.kd_unit}
                            />
                          );
                        }
                        if (remainingQty <= 0) {
                          return (
                            <span className="px-2.5 py-1 rounded-lg bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 font-bold text-[11px]">
                              ✅ Đã giao đủ hàng
                            </span>
                          );
                        }

                        // Luồng riêng cho Phòng Kỹ thuật – Công nghệ (DEVICE): Đồng bộ với PO Sản xuất & Nổ BOM (MRP) ở Tab 3
                        if (isDeviceOrder) {
                          const isPoSynced = o.status !== "RECEIVED" && Boolean(l.device_model_id);
                          if (isPoSynced) {
                            return (
                              <>
                                <button
                                  type="button"
                                  onClick={() => navigateToModule("factory-device", undefined, o.id)}
                                  className="px-2.5 py-1 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold text-[11px] inline-flex items-center gap-1 shadow-xs cursor-pointer"
                                  title={`Đã đồng bộ với Đơn PO Sản Xuất Thiết Bị (${o.kd_po_code}). Bấm để mở Tab 3: Đơn PO & Tách PR/Gia công (MRP).`}
                                >
                                  <span>✅ Đã đồng bộ PO SX ({o.kd_po_code}) · Mở PO & Nổ BOM (MRP) ↗</span>
                                </button>
                              </>
                            );
                          }
                          return (
                            <>
                              <Button
                                onClick={() => dispatchProdMut.mutate({ lineId: l.id, forceNew: false })}
                                disabled={dispatchProdMut.isPending}
                              >
                                {dispatchProdMut.isPending
                                  ? "Đang đồng bộ PO…"
                                  : "📋 Đồng Bộ PO Sản Xuất & Nổ BOM (MRP)"}
                              </Button>
                              <button
                                type="button"
                                onClick={() => navigateToModule("factory-device", undefined, o.id)}
                                className="px-2 py-1 rounded-xl border border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-200 font-bold text-[11px] cursor-pointer"
                              >
                                Mở PO {o.kd_po_code} ↗
                              </button>
                            </>
                          );
                        }

                        const firstTrackedCode = tracked[0]?.split(" ")[0] || "";
                        const linkedOligoId = o.linked_oligo_orders?.[0]?.id;
                        const isAlreadyDispatched =
                          tracked.length > 0 &&
                          ["IN_PRODUCTION", "READY", "PARTIALLY_DELIVERED", "DELIVERED"].includes(o.status);

                        if (isAlreadyDispatched) {
                          return (
                            <>
                              <button
                                type="button"
                                onClick={() => navigateToModule(modMeta.targetTab, linkedOligoId)}
                                className="px-2.5 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] inline-flex items-center gap-1 shadow-xs cursor-pointer"
                                title={`Đơn đã được phát lệnh (${firstTrackedCode}). Bấm để chuyển sang phân hệ sản xuất xử lý tiếp.`}
                              >
                                <span>✅ Đã phát đơn ({firstTrackedCode}) · Mở xử lý ↗</span>
                              </button>
                              <button
                                type="button"
                                disabled={dispatchProdMut.isPending}
                                onClick={() => dispatchProdMut.mutate({ lineId: l.id, forceNew: true })}
                                className="px-2 py-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-[10px] cursor-pointer"
                                title="Tạo thêm một đợt / mẻ sản xuất mới bổ sung cho dòng sản phẩm này"
                              >
                                {dispatchProdMut.isPending ? "Đang tạo…" : "+ Phát thêm đợt SX"}
                              </button>
                            </>
                          );
                        }

                        if (tracked.length > 0) {
                          // Có sẵn đơn liên kết (VD: OL2610-0002 đang PENDING) nhưng Đơn nội bộ còn ở trạng thái Chờ nhận / Đã nhận đơn
                          return (
                            <>
                              <Button
                                onClick={() => dispatchProdMut.mutate({ lineId: l.id, forceNew: false })}
                                disabled={dispatchProdMut.isPending}
                              >
                                {dispatchProdMut.isPending
                                  ? "Đang kích hoạt…"
                                  : `🚀 Kích hoạt SX & Chuyển tiếp (${firstTrackedCode})`}
                              </Button>
                              <button
                                type="button"
                                onClick={() => navigateToModule(modMeta.targetTab, linkedOligoId)}
                                className="px-2 py-1 rounded-xl border border-purple-300 dark:border-purple-700 bg-purple-50 dark:bg-purple-950/60 text-purple-800 dark:text-purple-200 font-bold text-[11px] cursor-pointer"
                              >
                                Mở {firstTrackedCode} ↗
                              </button>
                            </>
                          );
                        }

                        return (
                          <Button
                            onClick={() => dispatchProdMut.mutate({ lineId: l.id, forceNew: false })}
                            disabled={dispatchProdMut.isPending}
                          >
                            {dispatchProdMut.isPending ? "Đang phát đơn…" : modMeta.actionLabel}
                          </Button>
                        );
                      })()}
                      {!isForecast && hasEnoughStock && canShip && !shipping && (
                        <Button variant="ghost" onClick={() => setShipping(true)}>
                          🚚 Xuất giao ngay
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
                {lineNoteText && (
                  <tr className="!border-t-0">
                    <td className="py-0 pr-3" />
                    <td colSpan={5} className="pt-0 pb-2.5 pr-3">
                      <div className="flex items-start gap-1.5 px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11.5px] text-slate-700 dark:text-slate-200">
                        <span className="shrink-0 text-slate-400">📝</span>
                        <span className="font-medium break-words">{lineNoteText}</span>
                      </div>
                    </td>
                  </tr>
                )}
                </React.Fragment>
              );
            })}
          </Table>

          {o.actions.some((a) => a.action === "accept") && <AcceptForm order={o} onDone={refresh} />}

          {/* BẢNG NỔ ĐỊNH MỨC BOM & DỰ TRÙ NGUYÊN LIỆU CHO ĐƠN NỘI BỘ THƯỜNG (với Forecast đã hiển thị ngay phía trên cùng) */}
          {!isForecastOrder(o) && (
            <OrderMrpForecastSection orderId={o.id} kdPoCode={o.kd_po_code} isForecast={false} />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <ActionBar
              endpoint={`/api/factory/intake/orders/${o.id}/actions`}
              version={o.version}
              actions={o.actions.filter((a) => {
                if (a.action === "accept") return false;
                if (isForecastOrder(o) && ["start_production", "mark_ready", "deliver"].includes(a.action)) return false;
                return true;
              })}
              labels={ACTIONS}
              onDone={refresh}
            />
            <div className="flex flex-wrap items-center gap-2">
              {!isForecastOrder(o) &&
                o.committed_date &&
                ["ACCEPTED", "IN_PRODUCTION", "READY", "PARTIALLY_DELIVERED"].includes(o.status) &&
                me.data?.permissions.includes("intake.order.manage") && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setNewCommitDate(o.committed_date?.slice(0, 10) || "");
                      setDateChangeReason("");
                      setConfirmDateWarning(false);
                      setEditingDate((v) => !v);
                    }}
                  >
                    📅 Thay đổi ngày giao cam kết
                  </Button>
                )}
              {!isForecastOrder(o) && canShip && !shipping && (
                <Button onClick={() => setShipping(true)}>🚚 Lập Phiếu Xuất Giao Hàng</Button>
              )}
            </div>
          </div>

          {/* Khung Cảnh Báo Thay Đổi Ngày Giao Cam Kết */}
          {editingDate && (
            <div className="p-3.5 rounded-xl bg-rose-50/90 dark:bg-rose-950/40 border-2 border-rose-300 dark:border-rose-800 space-y-2.5">
              <div className="font-extrabold text-rose-900 dark:text-rose-200 flex items-center gap-1.5 text-xs">
                <span>🚨 CẢNH BÁO THAY ĐỔI NGÀY GIAO CAM KẾT (SLA IMPACT WARNING)</span>
              </div>
              <div className="text-[11px] text-rose-800 dark:text-rose-300 space-y-1">
                <p>
                  • Ngày KD yêu cầu: <b>{fmtDate(o.requested_date)}</b> · Ngày cam kết ban đầu:{" "}
                  <b>{fmtDate(o.initial_committed_date ?? o.committed_date)}</b> · Ngày cam kết hiện tại:{" "}
                  <b>{fmtDate(o.committed_date)}</b> (Đã dời: <b>{o.due_date_change_count} lần</b>).
                </p>
                <p>
                  • Thay đổi ngày giao sẽ phát thông báo cảnh báo tiến độ về Khối Kinh Doanh (PO <b>{o.kd_po_code}</b>) và{" "}
                  <b>tự động đồng bộ sang Đơn Sản Xuất / Đơn Oligo liên kết</b>.
                </p>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-3 items-end">
                <Field label="Ngày giao cam kết mới *">
                  <input
                    type="date"
                    className={inputClass}
                    value={newCommitDate}
                    onChange={(e) => setNewCommitDate(e.target.value)}
                    required
                  />
                </Field>
                <div className="sm:col-span-2">
                  <Field label="Lý do thay đổi ngày giao (Bắt buộc) *">
                    <input
                      type="text"
                      className={inputClass}
                      value={dateChangeReason}
                      onChange={(e) => setDateChangeReason(e.target.value)}
                      placeholder="Nhập lý do cụ thể dời lịch giao hàng..."
                      required
                    />
                  </Field>
                </div>
              </div>
              {newCommitDate && o.committed_date && newCommitDate !== o.committed_date.slice(0, 10) && (
                <label className="flex items-center gap-2 font-bold text-rose-900 dark:text-rose-200 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={confirmDateWarning}
                    onChange={(e) => setConfirmDateWarning(e.target.checked)}
                    className="w-4 h-4"
                  />
                  <span>
                    Tôi đã kiểm tra cảnh báo trễ hạn SLA và xác nhận đổi ngày giao từ{" "}
                    <u>{fmtDate(o.committed_date)}</u> sang <u>{fmtDate(newCommitDate)}</u>.
                  </span>
                </label>
              )}
              <div className="flex items-center justify-end gap-2">
                <Button variant="ghost" onClick={() => setEditingDate(false)}>
                  Hủy bỏ
                </Button>
                <Button
                  disabled={
                    moveDate.isPending ||
                    !newCommitDate ||
                    newCommitDate === o.committed_date?.slice(0, 10) ||
                    dateChangeReason.trim().length < 3 ||
                    !confirmDateWarning
                  }
                  onClick={() => moveDate.mutate({ date: newCommitDate, reason: dateChangeReason.trim() })}
                >
                  ⚠️ Xác nhận Đổi Ngày Giao &amp; Phát Cảnh Báo
                </Button>
              </div>
            </div>
          )}

          {canShip && shipping && (
            <ShipmentForm orderId={o.id} orgUnitId={o.org_unit_id} lines={o.lines} onDone={refresh} />
          )}

          {o.shipments.length > 0 && (
            <div className="flex flex-col gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <b className="text-xs text-slate-800 dark:text-slate-100">
                  🚚 Phiếu Xuất Giao Hàng đã lập ({o.shipments.length} phiếu):
                </b>
              </div>
              <div className="flex flex-col gap-2">
                {o.shipments.map((s) => {
                  const fullShipment: ShipmentRecord = {
                    ...s,
                    order_id: o.id,
                    order_code: o.code,
                    kd_po_code: o.kd_po_code,
                    kd_so_code: o.kd_so_code,
                    ship_to: o.ship_to,
                    requested_date: o.requested_date,
                    committed_date: o.committed_date,
                    order_notes: o.notes,
                    org_unit_id: o.org_unit_id,
                    org_unit_code: o.org_unit_code,
                    org_unit_name: o.org_unit_name,
                    module_key: o.module_key,
                  };
                  const sLines = Array.isArray(s.lines) ? s.lines : [];
                  return (
                    <div
                      key={s.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/50 p-2.5 flex flex-col gap-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => setViewingShipment(fullShipment)}
                            className="font-mono font-extrabold text-sky-700 dark:text-sky-400 hover:underline cursor-pointer"
                          >
                            {s.code}
                          </button>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300">
                            {shipmentStatusLabel(fullShipment)}
                          </span>
                          <span className="text-slate-600 dark:text-slate-300">
                            Kho xuất: <b className="font-mono">{s.warehouse_code}</b>
                          </span>
                          {s.stock_doc_code && (
                            <span className="text-slate-500 font-mono text-[11px]">
                              Phiếu kho: <b>{s.stock_doc_code}</b>
                            </span>
                          )}
                          <span className="text-slate-500 text-[11px]">
                            {fmtDateTime(s.created_at)}
                            {s.created_by_name ? ` · ${s.created_by_name}` : ""}
                          </span>
                          {s.kd_inbound_code && (
                            <span className="text-emerald-700 dark:text-emerald-400 font-mono text-[11px] font-semibold">
                              ✓ KD nhập {s.kd_inbound_code}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            variant="secondary"
                            className="!px-2.5 !py-1 !text-[11px]"
                            onClick={() => setViewingShipment(fullShipment)}
                          >
                            👁️ Xem phiếu
                          </Button>
                          <Button
                            className="!px-2.5 !py-1 !text-[11px]"
                            onClick={() => printShipmentDeliveryNote(fullShipment, { hidePrices: false })}
                          >
                            🖨️ In Phiếu Giao
                          </Button>
                          <Button
                            variant="ghost"
                            className="!px-2 !py-1 !text-[11px]"
                            title="In phiếu giao hàng không hiển thị đơn giá chuyển giao"
                            onClick={() => printShipmentDeliveryNote(fullShipment, { hidePrices: true })}
                          >
                            🖨️ Không giá
                          </Button>
                          {s.ship_mode === "DROP_SHIP" && s.status === "POSTED" && (
                            <ProofUpload shipmentId={s.id} onDone={refresh} />
                          )}
                        </div>
                      </div>
                      {sLines.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-200/70 dark:border-slate-800">
                          {sLines.map((l) => (
                            <span
                              key={l.id}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-700 dark:text-slate-200"
                            >
                              <b className="font-mono">{l.kd_item_code || l.item_code}</b>
                              <span>·</span>
                              <b className="font-mono text-sky-700 dark:text-sky-400">
                                {fmtQty(l.qty)} {l.unit || l.base_uom || ""}
                              </b>
                              {l.lot_code && (
                                <span className="font-mono text-[10px] text-indigo-700 dark:text-indigo-300">
                                  (LOT: {l.lot_code}{l.expiry_date ? ` · HSD ${fmtDate(l.expiry_date)}` : ""})
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              {viewingShipment && (
                <ShipmentDetailModal
                  shipment={viewingShipment}
                  onClose={() => setViewingShipment(null)}
                />
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

interface ForecastMrpResponse {
  order_id: string;
  order_code: string;
  kd_po_code: string;
  org_unit_code: string;
  org_unit_name: string;
  module_key: string;
  department_warehouse_code: string;
  shortage_count: number;
  linked_prs: {
    id: string;
    code: string;
    status: string;
    priority: string;
    needed_by: string | null;
    reason: string;
  }[];
  components: {
    component_item_id: string | null;
    component_code: string;
    component_name: string;
    uom: string;
    source_type: "BUY" | "SUBCONTRACT" | "REAGENT" | "PACKAGING";
    used_by_products: string[];
    gross_required_qty: number;
    dept_available_qty: number;
    hub_available_qty: number;
    total_available_qty: number;
    open_pr_po_qty: number;
    net_shortage_qty: number;
    est_unit_price: number;
  }[];
}

function OrderMrpForecastSection({
  orderId,
  kdPoCode,
  isForecast,
  productFilter,
  onClearProductFilter,
  sectionRef,
}: {
  orderId: string;
  kdPoCode: string;
  isForecast: boolean;
  productFilter?: string | null;
  onClearProductFilter?: () => void;
  sectionRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(isForecast);
  const [prMode, setPrMode] = useState<"SHORTAGE_ONLY" | "FULL_GROSS">("SHORTAGE_ONLY");
  const [bufferPct, setBufferPct] = useState("5");
  const [createdPrBanner, setCreatedPrBanner] = useState<{ pr_code: string; message: string } | null>(null);

  useEffect(() => {
    if (productFilter) setOpen(true);
  }, [productFilter]);

  const mrpQuery = useQuery({
    queryKey: ["factory", "order-mrp", orderId],
    queryFn: () => api<ForecastMrpResponse>(`/api/factory/intake/ops?mrp_order_id=${orderId}`),
    enabled: open,
  });

  const createPrMut = useMutation({
    mutationFn: () =>
      api<{ pr_id: string; pr_code: string; line_count: number; message: string }>("/api/factory/intake/ops", {
        method: "POST",
        idempotent: true,
        json: {
          op: "create_pr_from_order_mrp",
          order_id: orderId,
          mode: prMode,
          safety_buffer_pct: Math.max(0, Number(bufferPct) || 0),
        },
      }),
    onSuccess: (res) => {
      setCreatedPrBanner({ pr_code: res.pr_code, message: res.message });
      mrpQuery.refetch();
      qc.invalidateQueries({ queryKey: ["factory", "purchase", "requests"] });
    },
  });

  const data = mrpQuery.data;
  const visibleComponents = React.useMemo(() => {
    const all = data?.components ?? [];
    if (!productFilter) return all;
    const fUp = productFilter.trim().toUpperCase();
    return all.filter((c) =>
      (c.used_by_products ?? []).some((p) => {
        const pUp = String(p || "").trim().toUpperCase();
        return pUp === fUp || pUp.startsWith(`${fUp} `) || pUp.startsWith(`${fUp}(`) || pUp.startsWith(`${fUp}.`);
      })
    );
  }, [data?.components, productFilter]);

  return (
    <div ref={sectionRef} className="p-3.5 rounded-xl bg-amber-50/60 dark:bg-amber-950/25 border border-amber-300/80 dark:border-amber-800/70 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-extrabold text-amber-950 dark:text-amber-200 flex items-center gap-1.5">
            <span>📊 Bảng Tính Định Mức (BOM) &amp; Dự Trù Nguyên Vật Liệu — {kdPoCode}</span>
            {isForecast && (
              <span className="px-2 py-0.5 rounded-full bg-amber-600 text-white text-[10px] font-extrabold">
                FORECAST QUÝ (CHỈ DỰ TRÙ)
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-600 dark:text-slate-400">
            Hệ thống chỉ <b>tính toán nhu cầu nguyên liệu lý thuyết</b> theo công thức định mức (BOM) và đối chiếu tồn kho hiện tại để tham khảo dự trù (<b>không trừ tồn kho, không khóa hàng và không tự động đặt mua</b>). Khi nào thực sự cần mua bổ sung, Trưởng phòng mới chủ động bấm tạo PR.
          </div>
        </div>
        <Button variant={open ? "ghost" : "primary"} onClick={() => setOpen((v) => !v)}>
          {open ? "Ẩn bảng Tính định mức & Dự trù ▲" : "📊 Xem Bảng Tính Định Mức & Dự Trù Nguyên Liệu ▼"}
        </Button>
      </div>

      {open && (
        <div className="flex flex-col gap-3 pt-1">
          {mrpQuery.isLoading && <p className="text-xs text-slate-500">Đang nổ định mức BOM và đối chiếu tồn kho…</p>}
          <ErrorNote error={mrpQuery.error} />
          <ErrorNote error={createPrMut.error} />

          {createdPrBanner && (
            <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-800 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900 dark:text-emerald-200 font-bold">
              <span>✅ {createdPrBanner.message}</span>
              <button
                type="button"
                onClick={() =>
                  window.dispatchEvent(new CustomEvent("factory-switch-tab", { detail: { tab: "factory-purchase" } }))
                }
                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
              >
                Mở Cung Ứng NVL ({createdPrBanner.pr_code}) ↗
              </button>
            </div>
          )}

          {data && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/70">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span>
                    Phòng phụ trách: <b>{data.org_unit_name}</b> (Kho nhận: <b className="font-mono">{data.department_warehouse_code}</b>)
                  </span>
                  <span>·</span>
                  <span>
                    Tổng số mã NVL/Linh kiện BOM: <b>{data.components.length} mã</b>
                  </span>
                  <span>·</span>
                  <span>
                    Số mã thiếu cần mua:{" "}
                    <b className={data.shortage_count > 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600"}>
                      {data.shortage_count} mã
                    </b>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    className={`${inputClass} !w-52 !py-1 !text-xs`}
                    value={prMode}
                    onChange={(e) => setPrMode(e.target.value as "SHORTAGE_ONLY" | "FULL_GROSS")}
                  >
                    <option value="SHORTAGE_ONLY">Chỉ lập PR cho lượng THIẾU (Net Shortage)</option>
                    <option value="FULL_GROSS">Lập PR toàn bộ định mức Quý (Full Gross BOM)</option>
                  </select>
                  <div className="flex items-center gap-1 text-xs">
                    <span className="text-slate-600 dark:text-slate-400 whitespace-nowrap">+ Dự phòng (%):</span>
                    <input
                      className={`${inputClass} !w-14 !py-1 !text-xs text-center`}
                      inputMode="decimal"
                      value={bufferPct}
                      onChange={(e) => setBufferPct(e.target.value)}
                    />
                  </div>
                  <Button
                    onClick={() => createPrMut.mutate()}
                    disabled={createPrMut.isPending || data.components.length === 0}
                  >
                    {createPrMut.isPending
                      ? "Đang phát hành PR…"
                      : "🛒 Phát Hành PR Dự Trù Nguyên Liệu → Cung Ứng NVL"}
                  </Button>
                </div>
              </div>

              {data.linked_prs.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-300">
                    🔗 Phiếu Đề nghị Mua hàng (PR) đã phát hành từ Forecast/Đơn này:
                  </span>
                  {data.linked_prs.map((pr) => (
                    <button
                      key={pr.id}
                      type="button"
                      onClick={() =>
                        window.dispatchEvent(
                          new CustomEvent("factory-switch-tab", { detail: { tab: "factory-purchase" } })
                        )
                      }
                      className="px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/70 border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 font-mono text-[11px] font-bold hover:underline cursor-pointer"
                    >
                      {pr.code} [{pr.status}] ↗
                    </button>
                  ))}
                </div>
              )}

              {productFilter && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-sky-50 dark:bg-sky-950/50 border border-sky-300 dark:border-sky-800 text-xs">
                  <span className="text-sky-900 dark:text-sky-200 font-semibold">
                    🔍 Đang lọc bảng nổ BOM riêng cho mã sản phẩm: <b className="font-mono">{productFilter}</b> ({visibleComponents.length} / {data.components.length} mã NVL)
                  </span>
                  {onClearProductFilter && (
                    <button
                      type="button"
                      onClick={onClearProductFilter}
                      className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold cursor-pointer"
                    >
                      ✕ Xem toàn bộ Forecast ({data.components.length} mã NVL)
                    </button>
                  )}
                </div>
              )}

              {visibleComponents.length === 0 ? (
                <Empty>
                  {productFilter
                    ? `Mã ${productFilter} chưa có định mức BOM nguyên liệu nào được nổ trong bảng dự trù.`
                    : "Chưa có dòng định mức nguyên vật liệu nào."}
                </Empty>
              ) : (
              <Table
                head={[
                  "Mã & Tên Nguyên Vật Liệu / Hóa Chất / Linh Kiện",
                  "Nhóm",
                  "Phục vụ Mã Thành phẩm (Forecast)",
                  "Tổng Nhu Cầu BOM (Gross)",
                  "Tồn Khả Dụng (Kho Phòng + Kho Tổng)",
                  "Đang Đặt (PR/PO Mở)",
                  "SL Thiếu Cần Mua (Net Shortage)",
                ]}
              >
                {visibleComponents.map((c) => {
                  const isShort = c.net_shortage_qty > 0;
                  return (
                    <tr key={c.component_code}>
                      <td className="py-2 pr-3">
                        <div className="font-mono font-bold text-slate-900 dark:text-white">{c.component_code}</div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300">{c.component_name}</div>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold">
                          {c.source_type === "PACKAGING"
                            ? "📦 Bao bì"
                            : c.source_type === "SUBCONTRACT"
                              ? "🛠️ Gia công"
                              : c.source_type === "BUY"
                                ? "🔌 Linh kiện mua"
                                : "🧪 Hóa chất / BTP"}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-[11px] font-mono text-slate-600 dark:text-slate-300 max-w-56">
                        {c.used_by_products.join(", ")}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap font-bold">
                        {fmtQty(c.gross_required_qty)} {c.uom}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <div className="font-semibold">
                          {fmtQty(c.total_available_qty)} {c.uom}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          Kho phòng: {fmtQty(c.dept_available_qty)} · Kho Tổng: {fmtQty(c.hub_available_qty)}
                        </div>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap text-slate-600 dark:text-slate-300">
                        {fmtQty(c.open_pr_po_qty)} {c.uom}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {isShort ? (
                          <span className="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-200 font-bold text-[11px]">
                            ⚠️ Thiếu: {fmtQty(c.net_shortage_qty)} {c.uom}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-200 font-bold text-[11px]">
                            ✅ Đủ tồn kho
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </Table>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const CLIENT_DEFINITE_KIT_SKU_RE =
  /^(?:(?:SQ[A-Z]?|MQ[A-Z]?|SPS|LAK|MIC|HI|HM|HE|HK|EXS|EXM|AES|ADS|LBC|LBCR|CT|BCT|DD|MT|RC|AEP|HC|QMP|MB|PC|ACW|ATC|ADP|ART|AHQT|AMR|ASM|AVT|AMP|PIP|POP|PPP|ASFV|PEDV|KIT)[-_.]?\d|(?:DM|NLD|PLD|PL0)\d|OL-001\b)/i;

function classifyClientItemDomain(code: string, name: string, catalogDomain?: string): "KIT" | "OLIGO" | "DEVICE" {
  const c = code.trim().toUpperCase();
  // Mã thuộc danh mục Phòng Sản xuất Kit (VD: LBC-013 Centrifuge Kit, PIP-* Primer Pack, POP-* Probe Pack, OL-001 OligoX Kit, Kit tách máy...)
  // tuyệt đối không để từ khóa "Máy" / "Centrifuge" / "Primer" / "Probe" đẩy nhầm sang Thiết bị hoặc Oligo
  if (CLIENT_DEFINITE_KIT_SKU_RE.test(c)) {
    return "KIT";
  }
  if (catalogDomain === "KIT" || catalogDomain === "OLIGO" || catalogDomain === "DEVICE") {
    return catalogDomain;
  }
  const t = `${code} ${name}`.toUpperCase();
  if (
    c.startsWith("OLG-") ||
    c.startsWith("OLI-") ||
    c.startsWith("PRI-") ||
    c.startsWith("PRB-") ||
    /-(?:PRIMER|MGB|BHQ)\./i.test(c) ||
    /^(?:NH2|INOSINE|BIOTIN|PHOS|THIOL|LINEARDNA|CIRCLEDNA|PLASMID)\b/i.test(c) ||
    t.includes("OLIGO") ||
    t.includes("PRIMER") ||
    t.includes("PROBE")
  ) {
    return "OLIGO";
  }
  if (
    c.startsWith("THE-") ||
    c.startsWith("MPS-") ||
    c.startsWith("MBC-") ||
    c.startsWith("EQ-") ||
    c.startsWith("DEV-") ||
    /^(?:EZ\d|STERI|PCR[\s-]W|PCR-V|BSC-|AF-\d|RDB-|IMS-|ICP-|IPS-|DPIS|ISA2-|PGS-|LCM-|FQS-|POC-)/i.test(c) ||
    t.includes("MÁY") ||
    t.includes("THIẾT BỊ")
  ) {
    return "DEVICE";
  }
  return "KIT";
}

interface ForecastDraftRow {
  id: string;
  product_code: string;
  product_name: string;
  uom: string;
  quantity: string;
  accessory_set?: string;
  domain_key?: "KIT" | "OLIGO" | "DEVICE";
}

function createEmptyForecastRow(): ForecastDraftRow {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    product_code: "",
    product_name: "",
    uom: "",
    quantity: "",
    accessory_set: "",
  };
}

function QuarterlyForecastCreatorPanel({
  onDone,
  onCancel,
}: {
  onDone: (firstOrderId: string | null) => void;
  onCancel: () => void;
}) {
  const qc = useQueryClient();
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const catalog = useQuery({
    queryKey: ["factory", "internal-order-catalog"],
    queryFn: () =>
      api<{
        departments: { id: string; code: string; name: string; module_key: string }[];
        items: { id: string; code: string; name: string; base_uom: string; domain_key: string; kd_item_code?: string | null }[];
      }>("/api/factory/intake/ops"),
  });

  // Forecast bắt buộc thuộc một quý (năm + quý), mặc định quý kế tiếp
  const [forecastYear, setForecastYear] = useState<number | "">(() => nextQuarter().year);
  const [forecastQuarter, setForecastQuarter] = useState<number | "">(() => nextQuarter().quarter);
  const [forecastCode, setForecastCode] = useState("");
  const [requestedDate, setRequestedDate] = useState(() =>
    new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10)
  );
  const [notes, setNotes] = useState("");
  const [rows, setRows] = useState<ForecastDraftRow[]>(() => [createEmptyForecastRow()]);
  const [quickPickSearch, setQuickPickSearch] = useState("");
  const [quickPickCode, setQuickPickCode] = useState("");
  const [quickPickAccessory, setQuickPickAccessory] = useState("");
  const [quickPickQty, setQuickPickQty] = useState("1");
  const [showExcelBox, setShowExcelBox] = useState(false);
  const [excelNotice, setExcelNotice] = useState<string | null>(null);
  const [excelError, setExcelError] = useState<string | null>(null);
  const [resultOrders, setResultOrders] = useState<any[] | null>(null);

  const catalogItems = catalog.data?.items ?? [];

  const filteredCatalogItems = React.useMemo(() => {
    const q = quickPickSearch.trim().toLowerCase();
    if (!q) return catalogItems.slice(0, 150);
    return catalogItems
      .filter(
        (it) =>
          it.code.toLowerCase().includes(q) ||
          it.name.toLowerCase().includes(q) ||
          (it.kd_item_code && it.kd_item_code.toLowerCase().includes(q))
      )
      .slice(0, 150);
  }, [catalogItems, quickPickSearch]);

  const matchCatalogItem = React.useCallback(
    (codeRaw: string) => {
      const norm = codeRaw.trim().toUpperCase();
      if (!norm) return undefined;
      return catalogItems.find(
        (it) =>
          it.code.trim().toUpperCase() === norm ||
          (it.kd_item_code && it.kd_item_code.trim().toUpperCase() === norm)
      );
    },
    [catalogItems]
  );

  const handleQuickAddItem = () => {
    const codeToAdd = quickPickCode.trim() || filteredCatalogItems[0]?.code || "";
    if (!codeToAdd) return;
    const parsedAcc = parseProductCodeWithAccessory(codeToAdd, quickPickAccessory);
    const resolvedBaseCode = parsedAcc.baseCode || codeToAdd.trim().toUpperCase();
    const resolvedAccKey = parsedAcc.accessorySet?.key ?? "";
    const matched = matchCatalogItem(resolvedBaseCode);
    const qtyNum = Math.max(1, Number(String(quickPickQty).replace(",", ".")) || 1);
    const cleanCode = (matched?.code ?? resolvedBaseCode).trim().toUpperCase();
    const cleanName = matched?.name ?? cleanCode;
    const cleanUom = matched?.base_uom ?? "";
    const cleanDom = (matched?.domain_key as "KIT" | "OLIGO" | "DEVICE" | undefined) ?? undefined;

    setRows((prev) => {
      // If there's only 1 empty row, replace it
      if (prev.length === 1 && !prev[0].product_code.trim() && !prev[0].product_name.trim()) {
        return [
          {
            id: prev[0].id,
            product_code: cleanCode,
            product_name: cleanName,
            uom: cleanUom,
            quantity: String(qtyNum),
            accessory_set: resolvedAccKey,
            domain_key: cleanDom,
          },
        ];
      }
      // If same (code + accessory_set) already exists in table, add to its quantity
      const existIdx = prev.findIndex(
        (r) =>
          r.product_code.trim().toUpperCase() === cleanCode &&
          (r.accessory_set || "") === resolvedAccKey
      );
      if (existIdx >= 0) {
        return prev.map((r, i) =>
          i === existIdx
            ? {
                ...r,
                quantity: String((Number(String(r.quantity).replace(",", ".")) || 0) + qtyNum),
              }
            : r
        );
      }
      return [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          product_code: cleanCode,
          product_name: cleanName,
          uom: cleanUom,
          quantity: String(qtyNum),
          accessory_set: resolvedAccKey,
          domain_key: cleanDom,
        },
      ];
    });
    setQuickPickCode("");
    setQuickPickAccessory("");
    setQuickPickSearch("");
    setQuickPickQty("1");
  };

  const handleDownloadExcelTemplate = async () => {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();

    const templateHeaders = [["STT", "Mã hàng hóa (*)", "Mã phụ (nếu có)", "Tên hàng hóa", "Đơn vị tính", "Số lượng Forecast (*)", "Ghi chú"]];
    const ws = XLSX.utils.aoa_to_sheet(templateHeaders);
    ws["!cols"] = [{ wch: 6 }, { wch: 20 }, { wch: 18 }, { wch: 42 }, { wch: 14 }, { wch: 22 }, { wch: 30 }];
    XLSX.utils.book_append_sheet(wb, ws, "Forecast_Quy");

    if (catalogItems.length > 0) {
      const refData = [
        ["Mã hàng hóa", "Tên hàng hóa", "ĐVT", "Mã phụ hợp lệ (Kit tách chiết)", "Phân hệ Sản xuất"],
        ...catalogItems.map((it) => {
          const accSets = accessorySetsForProduct(it.code);
          return [
            it.code,
            it.name,
            it.base_uom,
            accSets.length > 0 ? accSets.map((s) => s.variant).join(", ") : "",
            it.domain_key === "DEVICE"
              ? "Phòng Kỹ thuật – Thiết bị (KTCN)"
              : it.domain_key === "OLIGO"
                ? "Phòng Tổng hợp Oligo"
                : "Phòng Sản xuất Kit",
          ];
        }),
      ];
      const wsRef = XLSX.utils.aoa_to_sheet(refData);
      wsRef["!cols"] = [{ wch: 20 }, { wch: 45 }, { wch: 12 }, { wch: 30 }, { wch: 32 }];
      XLSX.utils.book_append_sheet(wb, wsRef, "Danh_Muc_Ma_Hang_Tham_Chieu");
    }

    XLSX.writeFile(wb, "Bieu_Mau_Nhap_Forecast_Quy_ABT.xlsx");
  };

  const handleExcelFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setExcelError(null);
    setExcelNotice(null);

    try {
      const XLSX = await import("xlsx");
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: "array" });
      const firstSheetName = wb.SheetNames[0];
      if (!firstSheetName) {
        setExcelError("File Excel không có sheet dữ liệu nào.");
        return;
      }
      const ws = wb.Sheets[firstSheetName];
      const matrix = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: "" });

      let codeCol = -1;
      let accCol = -1;
      let nameCol = -1;
      let uomCol = -1;
      let qtyCol = -1;
      let headerRowIdx = -1;

      for (let rIdx = 0; rIdx < Math.min(matrix.length, 15); rIdx++) {
        const row = (matrix[rIdx] ?? []).map((cell) => String(cell ?? "").trim().toLowerCase());
        const cIdx = row.findIndex(
          (h) =>
            h === "mã" ||
            h.includes("mã hàng") ||
            h.includes("ma hang") ||
            h.includes("mã sp") ||
            h.includes("mã sản phẩm") ||
            h === "sku" ||
            h === "code"
        );
        const qIdx = row.findIndex(
          (h) =>
            h.includes("số lượng") ||
            h.includes("so luong") ||
            h === "sl" ||
            h.includes("forecast") ||
            h === "qty" ||
            h === "quantity"
        );
        if (cIdx >= 0 && qIdx >= 0) {
          headerRowIdx = rIdx;
          codeCol = cIdx;
          qtyCol = qIdx;
          accCol = row.findIndex(
            (h) => h.includes("mã phụ") || h.includes("ma phu") || h.includes("accessory") || h.includes("variant")
          );
          nameCol = row.findIndex((h) => h.includes("tên") || h.includes("ten ") || h.includes("name"));
          uomCol = row.findIndex((h) => h.includes("đơn vị") || h.includes("đvt") || h.includes("uom"));
          break;
        }
      }

      const imported: ForecastDraftRow[] = [];
      const startRow = headerRowIdx >= 0 ? headerRowIdx + 1 : 0;

      for (let rIdx = startRow; rIdx < matrix.length; rIdx++) {
        const row = matrix[rIdx] ?? [];
        if (!Array.isArray(row) || row.every((c) => String(c ?? "").trim() === "")) continue;

        let rawCode = "";
        let rawAcc = "";
        let rawName = "";
        let rawUom = "";
        let rawQty = "";

        if (codeCol >= 0 && qtyCol >= 0) {
          rawCode = String(row[codeCol] ?? "").trim();
          rawAcc = accCol >= 0 ? String(row[accCol] ?? "").trim() : "";
          rawName = nameCol >= 0 ? String(row[nameCol] ?? "").trim() : "";
          rawUom = uomCol >= 0 ? String(row[uomCol] ?? "").trim() : "";
          rawQty = String(row[qtyCol] ?? "").trim();
        } else {
          // Fallback: [Mã, Tên, Số lượng] or [STT, Mã, Tên, Số lượng]
          const nonEmpty = row.map((c) => String(c ?? "").trim());
          if (nonEmpty.length >= 3 && /^\d+$/.test(nonEmpty[0]) && /^[A-Za-z0-9._-]{3,}$/.test(nonEmpty[1])) {
            rawCode = nonEmpty[1];
            rawName = nonEmpty[2];
            rawQty = nonEmpty[3] ?? "";
          } else if (nonEmpty.length >= 2) {
            rawCode = nonEmpty[0];
            rawName = nonEmpty.length >= 3 ? nonEmpty[1] : "";
            rawQty = nonEmpty[nonEmpty.length - 1];
          }
        }

        const cleanCode = rawCode.replace(/\s+/g, "").toUpperCase();
        if (!cleanCode || /^(STT|MÃ|THỐNG)/i.test(cleanCode)) continue;

        const parseForecastQty = (val: unknown): number => {
          if (typeof val === "number") return val;
          const s = String(val ?? "").trim().replace(/\s+/g, "");
          if (!s) return NaN;
          if (/^\d{1,3}(,\d{3})+$/.test(s)) return Number(s.replace(/,/g, ""));
          if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ""));
          return Number(s.replace(/[^\d.,-]/g, "").replace(",", "."));
        };
        const qtyNum = parseForecastQty(qtyCol >= 0 ? row[qtyCol] : rawQty);
        if (!Number.isFinite(qtyNum) || qtyNum <= 0) continue;

        const parsedAcc = parseProductCodeWithAccessory(cleanCode, rawAcc);
        const baseCode = parsedAcc.baseCode || cleanCode;
        const matched = matchCatalogItem(baseCode);
        imported.push({
          id: `${Date.now()}-${rIdx}-${Math.random().toString(36).slice(2, 6)}`,
          product_code: matched?.code ?? baseCode,
          product_name: rawName || matched?.name || baseCode,
          uom: rawUom || matched?.base_uom || "",
          quantity: String(qtyNum),
          accessory_set: parsedAcc.accessorySet?.key ?? "",
          domain_key: (matched?.domain_key as "KIT" | "OLIGO" | "DEVICE" | undefined) ?? undefined,
        });
      }

      if (imported.length === 0) {
        setExcelError(
          "Không tìm thấy dòng mã hàng nào hợp lệ có Số lượng > 0 trong file Excel. Vui lòng kiểm tra cột 'Mã hàng hóa (*)' và 'Số lượng Forecast (*)'."
        );
        return;
      }

      setRows((prev) => {
        const existingValid = prev.filter((r) => r.product_code.trim() !== "");
        const merged = [...existingValid];
        for (const imp of imported) {
          const idx = merged.findIndex(
            (m) =>
              m.product_code.trim().toUpperCase() === imp.product_code.trim().toUpperCase() &&
              (m.accessory_set || "") === (imp.accessory_set || "")
          );
          if (idx >= 0) {
            const curQty = Number(String(merged[idx].quantity).replace(",", ".")) || 0;
            const addQty = Number(String(imp.quantity).replace(",", ".")) || 0;
            merged[idx] = {
              ...merged[idx],
              product_name: merged[idx].product_name || imp.product_name,
              uom: merged[idx].uom || imp.uom,
              quantity: String(curQty + addQty),
            };
          } else {
            merged.push(imp);
          }
        }
        return merged.length > 0 ? merged : [createEmptyForecastRow()];
      });

      setExcelNotice(`✅ Đã nạp thành công ${imported.length} mã hàng từ file "${file.name}" vào danh sách Forecast.`);
    } catch (err) {
      setExcelError(`Không thể đọc file Excel: ${(err as Error).message}`);
    }
  };

  const validItems = React.useMemo(() => {
    const out: {
      product_code: string;
      product_name: string;
      unit: string | undefined;
      quantity: number;
      accessory_set: string | null;
      domain_key: "KIT" | "OLIGO" | "DEVICE";
    }[] = [];
    for (const r of rows) {
      const parsedAcc = parseProductCodeWithAccessory(r.product_code, r.accessory_set);
      const code = parsedAcc.baseCode || r.product_code.trim().toUpperCase();
      const qty = Number(String(r.quantity).replace(",", "."));
      if (!code || !Number.isFinite(qty) || qty <= 0) continue;
      const matched = matchCatalogItem(code);
      const name = r.product_name.trim() || matched?.name || code;
      const dom = classifyClientItemDomain(code, name, r.domain_key ?? matched?.domain_key);
      out.push({
        product_code: code,
        product_name: name,
        unit: r.uom.trim() || undefined,
        quantity: qty,
        accessory_set: parsedAcc.accessorySet?.key ?? null,
        domain_key: dom,
      });
    }
    return out;
  }, [rows, matchCatalogItem]);

  const kitRows = validItems.filter((r) => r.domain_key === "KIT");
  const deviceRows = validItems.filter((r) => r.domain_key === "DEVICE");
  const oligoRows = validItems.filter((r) => r.domain_key === "OLIGO");

  const submitMut = useMutation({
    mutationFn: () =>
      api<{ forecast_code: string; created_orders: any[] }>("/api/factory/intake/ops", {
        method: "POST",
        idempotent: true,
        json: {
          op: "create_quarterly_forecast",
          forecast_year: forecastYear,
          forecast_quarter: forecastQuarter,
          forecast_code: forecastCode.trim() || undefined,
          requested_date: requestedDate,
          notes:
            notes.trim() ||
            "Dự trù nguyên vật liệu theo bảng Forecast Quý của Phòng Kinh doanh (chỉ dự trù NVL, không phát lệnh sản xuất)",
          items: validItems.map(({ product_code, product_name, unit, quantity, accessory_set }) => ({
            product_code,
            product_name,
            unit,
            quantity,
            accessory_set,
          })),
        },
      }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["factory", "internal-orders"] });
      setResultOrders(res.created_orders ?? []);
    },
  });

  return (
    <Card
      title="📊 Lập Bảng Forecast Quý (Kinh Doanh) → Tự Động Tách Luồng Sang 3 Phòng SX (Kit · KTCN · Oligo) Để Dự Trù Nguyên Liệu"
      actions={
        <Button variant="ghost" onClick={onCancel}>
          Đóng ✕
        </Button>
      }
    >
      <div className="flex flex-col gap-3.5">
        {/* Thông tin chung của kỳ Forecast */}
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Forecast thuộc Quý *" hint="Bắt buộc: dùng để thống kê Forecast vs. Sản xuất vs. Đã giao theo quý">
            <div className="flex gap-1.5">
              <select
                className={inputClass}
                value={forecastQuarter}
                onChange={(e) => setForecastQuarter(e.target.value ? Number(e.target.value) : "")}
                aria-label="Quý Forecast"
              >
                <option value="">— Quý —</option>
                {[1, 2, 3, 4].map((q) => (
                  <option key={q} value={q}>
                    Quý {q}
                  </option>
                ))}
              </select>
              <select
                className={inputClass}
                value={forecastYear}
                onChange={(e) => setForecastYear(e.target.value ? Number(e.target.value) : "")}
                aria-label="Năm Forecast"
              >
                <option value="">— Năm —</option>
                {forecastYearOptions().map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
          </Field>
          <Field label="Mã Bảng Forecast Quý">
            <input
              className={inputClass}
              value={forecastCode}
              onChange={(e) => setForecastCode(e.target.value)}
              placeholder="Để trống tự sinh mã (hoặc nhập mã)"
            />
          </Field>
          <Field label="Thời hạn cần hoàn tất dự trù NVL">
            <input
              className={inputClass}
              type="date"
              value={requestedDate}
              onChange={(e) => setRequestedDate(e.target.value)}
            />
          </Field>
          <Field label="Ghi chú gửi các Phòng Sản xuất">
            <input
              className={inputClass}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Nhập ghi chú gửi các phòng sản xuất..."
            />
          </Field>
        </div>

        {/* Thanh công cụ: Thêm nhanh từng mã hàng + Nút Thêm bằng Excel (có biểu mẫu nhập) */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                📋 Danh sách Mã hàng Forecast ({validItems.length} mã hợp lệ)
              </span>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
                  🧪 P-KIT: {kitRows.length} mã
                </span>
                <span className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300">
                  ⚙️ P-THIET-BI (KTCN): {deviceRows.length} mã
                </span>
                <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-800 dark:bg-purple-950/70 dark:text-purple-300">
                  🧬 P-OLIGO: {oligoRows.length} mã
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setRows((prev) => [...prev, createEmptyForecastRow()])}
                className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold cursor-pointer shadow-xs"
              >
                + Thêm dòng mã hàng
              </button>
              <button
                type="button"
                onClick={() => setShowExcelBox((v) => !v)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                  showExcelBox
                    ? "bg-emerald-700 text-white border-emerald-700"
                    : "bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border-emerald-300 dark:border-emerald-800 hover:bg-emerald-100"
                }`}
              >
                📥 Thêm bằng Excel (Kèm Biểu mẫu nhập)
              </button>
              {rows.some((r) => r.product_code.trim() !== "") && (
                <button
                  type="button"
                  onClick={() => {
                    setRows([createEmptyForecastRow()]);
                    setExcelNotice(null);
                    setExcelError(null);
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer"
                >
                  Xóa hết dòng
                </button>
              )}
            </div>
          </div>

          {/* Khung Thêm bằng Excel & Tải biểu mẫu chuẩn */}
          {showExcelBox && (
            <div className="rounded-xl border-2 border-emerald-300 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30 p-3 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-extrabold text-emerald-900 dark:text-emerald-200">
                    📥 Nhập danh sách Forecast từ File Excel (.xlsx, .xls, .csv)
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">
                    Tải biểu mẫu Excel chuẩn (có kèm sheet Danh mục mã hàng tham chiếu), điền Mã hàng hóa &amp; Số lượng Forecast rồi tải file lên hệ thống.
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadExcelTemplate}
                    className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-emerald-400 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/70 font-bold cursor-pointer"
                  >
                    📄 Tải Biểu mẫu Excel (.xlsx)
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer shadow-xs"
                  >
                    📂 Chọn file Excel để tải lên
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={handleExcelFileUpload}
                  />
                </div>
              </div>
              {excelNotice && (
                <div className="rounded-lg bg-emerald-100/80 dark:bg-emerald-900/50 px-2.5 py-1.5 font-semibold text-emerald-900 dark:text-emerald-200">
                  {excelNotice}
                </div>
              )}
              {excelError && (
                <div className="rounded-lg bg-rose-100/80 dark:bg-rose-950/60 px-2.5 py-1.5 font-semibold text-rose-700 dark:text-rose-300">
                  ⚠️ {excelError}
                </div>
              )}
            </div>
          )}

          {/* Thanh chọn nhanh mã hàng từ Danh mục để thêm vào bảng */}
          {(() => {
            const effectiveQuickCode = quickPickCode || filteredCatalogItems[0]?.code || "";
            const quickAccSets = accessorySetsForProduct(effectiveQuickCode);
            return (
              <div className="grid gap-2 sm:grid-cols-12 items-end bg-white dark:bg-slate-950 p-2.5 rounded-xl border border-slate-200 dark:border-slate-800">
                <div className="sm:col-span-3">
                  <Field label="Tìm nhanh trong Danh mục Hàng hóa">
                    <input
                      className={inputClass}
                      placeholder="🔍 Gõ mã hoặc tên..."
                      value={quickPickSearch}
                      onChange={(e) => {
                        setQuickPickSearch(e.target.value);
                        setQuickPickCode("");
                        setQuickPickAccessory("");
                      }}
                    />
                  </Field>
                </div>
                <div className={quickAccSets.length > 0 ? "sm:col-span-4" : "sm:col-span-6"}>
                  <Field label="Chọn Mã hàng hóa từ Danh mục">
                    <select
                      className={inputClass}
                      value={effectiveQuickCode}
                      onChange={(e) => {
                        setQuickPickCode(e.target.value);
                        setQuickPickAccessory("");
                      }}
                    >
                      {filteredCatalogItems.length === 0 ? (
                        <option value="">— Không tìm thấy mã phù hợp —</option>
                      ) : (
                        filteredCatalogItems.map((it) => (
                          <option key={it.id} value={it.code}>
                            {it.code} — {it.name} ({it.base_uom})
                          </option>
                        ))
                      )}
                    </select>
                  </Field>
                </div>
                {quickAccSets.length > 0 && (
                  <div className="sm:col-span-2">
                    <Field label="Mã phụ (Kit tách chiết)">
                      <select
                        className={`${inputClass} !text-xs font-mono ${
                          !quickPickAccessory ? "border-amber-400 dark:border-amber-600 bg-amber-50/40" : ""
                        }`}
                        value={quickPickAccessory}
                        onChange={(e) => setQuickPickAccessory(e.target.value)}
                      >
                        <option value="">— Chọn mã phụ —</option>
                        {quickAccSets.map((s) => (
                          <option key={s.key} value={s.key}>
                            {accessorySetLabel(s)}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                )}
                <div className="sm:col-span-2">
                  <Field label="Số lượng Forecast">
                    <input
                      type="number"
                      min="1"
                      step="any"
                      className={`${inputClass} font-mono font-bold`}
                      value={quickPickQty}
                      onChange={(e) => setQuickPickQty(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleQuickAddItem();
                        }
                      }}
                    />
                  </Field>
                </div>
                <div className="sm:col-span-1">
                  <button
                    type="button"
                    onClick={handleQuickAddItem}
                    disabled={filteredCatalogItems.length === 0 && !quickPickCode}
                    className="w-full py-2 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
                    title="Thêm mã hàng này vào bảng Forecast"
                  >
                    + Thêm
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Bảng danh sách từng dòng Mã hàng Forecast (chỉnh sửa trực tiếp) */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 overflow-hidden">
            <datalist id="forecast-catalog-codes">
              {catalogItems.map((it) => (
                <option key={it.id} value={it.code}>
                  {it.name} ({it.base_uom})
                </option>
              ))}
            </datalist>
            <Table head={["#", "Mã Hàng Hóa *", "Mã phụ (Kit tách chiết)", "Tên Hàng Hóa", "ĐVT", "Số Lượng Forecast *", "Phòng SX Nhận Dự Trù", ""]}>
              {rows.map((r, idx) => {
                const matched = matchCatalogItem(r.product_code);
                const resolvedName = r.product_name || matched?.name || "";
                const resolvedUom = r.uom || matched?.base_uom || "";
                const hasCode = r.product_code.trim().length > 0;
                const accOptions = hasCode ? accessorySetsForProduct(r.product_code) : [];
                const dom = hasCode
                  ? classifyClientItemDomain(r.product_code, resolvedName, r.domain_key ?? matched?.domain_key)
                  : null;
                const meta = dom ? MODULE_META[dom] : null;

                return (
                  <tr key={r.id}>
                    <td className="py-1.5 pr-2 text-xs text-slate-400 font-mono">{idx + 1}</td>
                    <td className="py-1.5 pr-2 min-w-[160px]">
                      <input
                        list="forecast-catalog-codes"
                        className={`${inputClass} w-full font-mono font-bold text-xs`}
                        placeholder="VD: HI-002.A hoặc HI-002.A.B32"
                        value={r.product_code}
                        onChange={(e) => {
                          const rawVal = e.target.value;
                          const parsed = parseProductCodeWithAccessory(rawVal, r.accessory_set);
                          const nextCode = parsed.accessorySet ? parsed.baseCode : rawVal;
                          const nextAcc = parsed.accessorySet
                            ? parsed.accessorySet.key
                            : isExtractionAccessoryProduct(nextCode)
                              ? (r.accessory_set || "")
                              : "";
                          const m = matchCatalogItem(nextCode);
                          setRows((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? {
                                    ...row,
                                    product_code: nextCode,
                                    accessory_set: nextAcc,
                                    product_name: m ? m.name : row.product_name,
                                    uom: m ? m.base_uom : row.uom,
                                    domain_key: (m?.domain_key as "KIT" | "OLIGO" | "DEVICE" | undefined) ?? undefined,
                                  }
                                : row
                            )
                          );
                        }}
                      />
                    </td>
                    <td className="py-1.5 pr-2 min-w-[170px]">
                      {accOptions.length > 0 ? (
                        <select
                          className={`${inputClass} w-full font-mono text-xs ${
                            !r.accessory_set
                              ? "border-amber-400 dark:border-amber-600 bg-amber-50/40 dark:bg-amber-950/20"
                              : "border-indigo-300 dark:border-indigo-700 bg-indigo-50/30 dark:bg-indigo-950/20"
                          }`}
                          value={r.accessory_set || ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            setRows((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, accessory_set: v } : row))
                            );
                          }}
                        >
                          <option value="">— Không chọn mã phụ —</option>
                          {accOptions.map((s) => (
                            <option key={s.key} value={s.key}>
                              {accessorySetLabel(s)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-[11px] text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-1.5 pr-2 min-w-[240px]">
                      <input
                        className={`${inputClass} w-full text-xs`}
                        placeholder="Tự động điền khi chọn mã hoặc nhập tên..."
                        value={resolvedName}
                        onChange={(e) => {
                          const v = e.target.value;
                          setRows((prev) => prev.map((row, i) => (i === idx ? { ...row, product_name: v } : row)));
                        }}
                      />
                    </td>
                    <td className="py-1.5 pr-2 w-24">
                      <input
                        className={`${inputClass} w-full text-xs font-mono`}
                        placeholder="ĐVT"
                        value={resolvedUom}
                        onChange={(e) => {
                          const v = e.target.value;
                          setRows((prev) => prev.map((row, i) => (i === idx ? { ...row, uom: v } : row)));
                        }}
                      />
                    </td>
                    <td className="py-1.5 pr-2 w-36">
                      <input
                        type="number"
                        min="0"
                        step="any"
                        className={`${inputClass} w-full font-mono font-bold text-xs`}
                        placeholder="Nhập SL..."
                        value={r.quantity}
                        onChange={(e) => {
                          const v = e.target.value;
                          setRows((prev) => prev.map((row, i) => (i === idx ? { ...row, quantity: v } : row)));
                        }}
                      />
                    </td>
                    <td className="py-1.5 pr-2 whitespace-nowrap">
                      {meta ? (
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${meta.color}`}>
                          {meta.badge}
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-1.5 text-right">
                      <button
                        type="button"
                        onClick={() =>
                          setRows((prev) =>
                            prev.length > 1 ? prev.filter((_, i) => i !== idx) : [createEmptyForecastRow()]
                          )
                        }
                        className="px-2 py-1 rounded-lg text-xs font-bold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                        title="Xóa dòng này"
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </Table>
          </div>
        </div>

        <ErrorNote error={submitMut.error} />

        {resultOrders && resultOrders.length > 0 && (
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-300 dark:border-emerald-800 flex flex-col gap-2">
            <div className="text-xs font-extrabold text-emerald-900 dark:text-emerald-200">
              ✅ Đã phát hành &amp; tự động tách Bảng Forecast Quý thành {resultOrders.length} Phiếu Dự Trù Nội Bộ về các Phòng Sản Xuất:
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {resultOrders.map((ord) => (
                <button
                  key={ord.id}
                  type="button"
                  onClick={() => onDone(ord.id)}
                  className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer shadow-xs"
                >
                  📊 Mở {ord.kd_po_code} ({ord.org_unit_name} · {ord.routed_items?.length ?? 0} mã) &amp; Xem Nổ BOM Dự Trù ↗
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {(!forecastYear || !forecastQuarter) && (
            <span className="text-xs font-bold text-rose-600 dark:text-rose-400">Chọn Quý và Năm của Forecast trước khi phát hành.</span>
          )}
          <Button variant="ghost" onClick={onCancel}>
            Hủy
          </Button>
          <Button
            disabled={validItems.length === 0 || !forecastYear || !forecastQuarter || submitMut.isPending}
            onClick={() => submitMut.mutate()}
          >
            {submitMut.isPending
              ? "Đang phân luồng Forecast…"
              : `🚀 Phát Hành Forecast Q${forecastQuarter || "?"}/${forecastYear || "?"} & Chuyển Sang Các Phòng Sản Xuất (${validItems.length} mã)`}
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** "Đơn nội bộ": purchase orders of Kinh doanh received by the 3 production departments (Kit, Oligo, Device). */
export function FactoryOrdersModule() {
  const qc = useQueryClient();
  const me = useFactoryMe();
  const canDeleteOrder = Boolean(me.data?.is_root || me.data?.permissions.includes("intake.order.manage"));
  const [status, setStatus] = useState("");
  const [moduleFilter, setModuleFilter] = useState<"" | "KIT" | "OLIGO" | "DEVICE">("");
  const [selected, setSelected] = useState<string | null>(() => {
    if (typeof window !== "undefined") {
      const pendingId = window.sessionStorage.getItem("factory_open_internal_order_id");
      if (pendingId) {
        window.sessionStorage.removeItem("factory_open_internal_order_id");
        return pendingId;
      }
    }
    return null;
  });
  useEffect(() => {
    if (!selected) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected]);

  const [creating, setCreating] = useState(false);
  const [creatingForecast, setCreatingForecast] = useState(false);

  const deleteRowMut = useMutation({
    mutationFn: (orderId: string) =>
      api(`/api/factory/intake/orders/${orderId}`, {
        method: "DELETE",
      }),
    onSuccess: (_res, deletedId) => {
      if (selected === deletedId) setSelected(null);
      qc.invalidateQueries({ queryKey: ["factory", "internal-orders"] });
      qc.invalidateQueries({ queryKey: ["factory", "device", "workflow"] });
      qc.invalidateQueries({ queryKey: ["factory", "device", "orders"] });
    },
  });

  useEffect(() => {
    const pendingId = window.sessionStorage.getItem("factory_open_internal_order_id");
    if (pendingId) {
      window.sessionStorage.removeItem("factory_open_internal_order_id");
      setSelected(pendingId);
    }
    const applyPayload = (payload: any) => {
      if (!payload || (payload.tab && payload.tab !== "factory-orders" && payload.tab !== "internal-orders")) return;
      const idStr = String(payload.id || payload.itemId || payload.code || "").trim();
      if (idStr) {
        setSelected(idStr);
      }
    };
    const raw = window.sessionStorage.getItem("factory_open_notification_detail");
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (!parsed.tab || parsed.tab === "factory-orders" || parsed.tab === "internal-orders") {
          window.sessionStorage.removeItem("factory_open_notification_detail");
          applyPayload(parsed);
        }
      } catch {}
    }
    const handleOpenDetail = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && (!detail.tab || detail.tab === "factory-orders" || detail.tab === "internal-orders")) {
        window.sessionStorage.removeItem("factory_open_notification_detail");
        applyPayload(detail);
      }
    };
    window.addEventListener("factory-open-notification-detail", handleOpenDetail);
    return () => window.removeEventListener("factory-open-notification-detail", handleOpenDetail);
  }, []);

  const list = useQuery({
    queryKey: ["factory", "internal-orders", status],
    queryFn: () =>
      api<
        {
          id: string;
          code: string;
          kd_po_code: string;
          kd_so_code: string | null;
          ship_mode: string;
          requested_date: string | null;
          committed_date: string | null;
          initial_committed_date?: string | null;
          due_date_change_count?: number;
          notes?: string | null;
          status: string;
          forecast_year?: number | null;
          forecast_quarter?: number | null;
          org_unit_code?: string;
          org_unit_name: string;
          module_key?: string;
          line_count: number;
          items_summary?: string;
          linked_oligo_orders?: { id: string; code: string; status: string }[];
          linked_kit_orders?: { id: string; code: string; status: string }[];
          linked_device_orders?: { id: string; code: string; status: string }[];
          issued_kit_coas?: any[];
          device_fqc_coas?: {
            test_id: string;
            test_code: string;
            overall_result: string;
            serial_no: string;
            model_code: string;
            model_name: string;
            revision_code?: string | null;
            order_code?: string | null;
            trial_nas_path?: string | null;
            trial_attachment_name?: string | null;
            trial_attachment_data?: string | null;
          }[];
        }[]
      >(`/api/factory/intake/orders${status ? `?status=${status}` : ""}`),
  });

  const coaHubQuery = useQuery({
    queryKey: ["factory", "intake-catalog-options"],
    queryFn: () =>
      api<{
        qc_forms_config?: any;
        all_issued_coas?: any[];
        all_oligo_coa_orders?: any[];
        all_device_fqc_reports?: any[];
      }>("/api/factory/intake/ops"),
  });
  const [showCoaHub, setShowCoaHub] = useState(false);
  const [coaSearch, setCoaSearch] = useState("");
  const [coaTab, setCoaTab] = useState<"ALL" | "KIT" | "OLIGO" | "DEVICE">("ALL");
  const [mainView, setMainView] = useState<"ORDERS" | "FORECAST" | "SHIPMENTS" | "INCIDENTS">("ORDERS");
  const [shipmentSearch, setShipmentSearch] = useState("");
  const [shipmentStatusFilter, setShipmentStatusFilter] = useState("");
  const [shipmentModuleFilter, setShipmentModuleFilter] = useState("");
  const [viewingShipmentModal, setViewingShipmentModal] = useState<ShipmentRecord | null>(null);
  const shipmentsQuery = useQuery({
    queryKey: ["factory", "intake-shipments"],
    queryFn: () => api<ShipmentRecord[]>("/api/factory/intake/shipments"),
  });
  const allShipments = shipmentsQuery.data ?? [];
  const filteredShipments = allShipments.filter((s) => {
    if (shipmentModuleFilter && s.module_key !== shipmentModuleFilter) return false;
    if (shipmentStatusFilter && s.status !== shipmentStatusFilter) return false;
    const q = shipmentSearch.trim().toLowerCase();
    if (q) {
      const linesText = (s.lines ?? [])
        .map((l) => `${l.kd_item_code || ""} ${l.item_code || ""} ${l.item_name || ""} ${l.lot_code || ""}`)
        .join(" ");
      const hay = `${s.code} ${s.order_code || ""} ${s.kd_po_code || ""} ${s.kd_so_code || ""} ${s.warehouse_code || ""} ${s.stock_doc_code || ""} ${s.org_unit_name || ""} ${s.created_by_name || ""} ${s.kd_inbound_code || ""} ${linesText}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const qcFormsCfg = coaHubQuery.data?.qc_forms_config
    ? normalizeQcFormsConfig(null, coaHubQuery.data.qc_forms_config, null)
    : DEFAULT_QC_FORMS_CONFIG;

  const allRows = list.data ?? [];

  useEffect(() => {
    if (!selected || allRows.length === 0) return;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(selected);
    if (!isUuid) {
      const matched = allRows.find(
        (r) =>
          String(r.code || "").toUpperCase() === selected.toUpperCase() ||
          String(r.kd_po_code || "").toUpperCase() === selected.toUpperCase()
      );
      if (matched?.id) setSelected(matched.id);
    }
  }, [selected, allRows]);
  const realOrderRows = allRows.filter((r) => !isForecastOrder(r));
  const forecastOrderRows = allRows.filter((r) => isForecastOrder(r));
  const activeViewRows = mainView === "FORECAST" ? forecastOrderRows : realOrderRows;
  const filtered = activeViewRows.filter((r) => !moduleFilter || r.module_key === moduleFilter);

  const countByMod = {
    ALL: activeViewRows.length,
    KIT: activeViewRows.filter((r) => r.module_key === "KIT").length,
    OLIGO: activeViewRows.filter((r) => r.module_key === "OLIGO").length,
    DEVICE: activeViewRows.filter((r) => r.module_key === "DEVICE").length,
  };

  return (
    <div className="flex flex-col gap-3">
      {/* THANH CHUYỂN TAB GỌN GÀNG: ĐƠN NỘI BỘ / FORECAST QUÝ / PHIẾU GIAO HÀNG */}
      <SubTabBar
        items={[
          { key: "ORDERS", label: "Đơn Nội Bộ", badge: realOrderRows.length },
          { key: "SHIPMENTS", label: "Phiếu Giao Hàng", icon: Truck, badge: allShipments.length },
          { key: "INCIDENTS", label: "🚨 Sự cố & Khiếu nại KH" },
          { key: "FORECAST", label: "Forecast Quý & Dự trù NVL", badge: forecastOrderRows.length },
        ]}
        active={mainView}
        onChange={(next) => {
          setMainView(next);
          if (next === "ORDERS") setCreatingForecast(false);
          if (next === "FORECAST") setCreating(false);
        }}
        rightSlot={
          mainView === "SHIPMENTS" ? (
            <Button variant="ghost" onClick={() => shipmentsQuery.refetch()}>
              ↻ Làm mới
            </Button>
          ) : undefined
        }
      />

      {selected && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[2px] flex items-start justify-center overflow-y-auto p-3 sm:p-6"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelected(null);
          }}
        >
          <div className="w-full max-w-6xl my-2 sm:my-4">
            <OrderPanel key={selected} id={selected} onClose={() => setSelected(null)} />
          </div>
        </div>
      )}

      {viewingShipmentModal && (
        <ShipmentDetailModal
          shipment={viewingShipmentModal}
          onClose={() => setViewingShipmentModal(null)}
          onOpenOrder={(orderId) => {
            setViewingShipmentModal(null);
            setSelected(orderId);
          }}
        />
      )}

      {mainView === "INCIDENTS" ? (
        <CustomerIncidentsBridgeView contextLabel="Đơn Nội Bộ · Quản lý Khối Kỹ thuật & QA/QC" />
      ) : mainView === "SHIPMENTS" ? (
        <Card
          title={`🚚 Quản Lý & In Phiếu Xuất Giao Hàng (${filteredShipments.length}/${allShipments.length} phiếu)`}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <select
                className={`${inputClass} !w-48 !py-1 text-xs`}
                value={shipmentModuleFilter}
                onChange={(e) => setShipmentModuleFilter(e.target.value)}
              >
                <option value="">Tất cả phòng sản xuất</option>
                <option value="KIT">🧪 Phòng Sản xuất Kit</option>
                <option value="OLIGO">🧬 Phòng Tổng hợp Oligo</option>
                <option value="DEVICE">⚙️ Phòng Kỹ thuật – Thiết bị</option>
              </select>
              <select
                className={`${inputClass} !w-44 !py-1 text-xs`}
                value={shipmentStatusFilter}
                onChange={(e) => setShipmentStatusFilter(e.target.value)}
              >
                <option value="">Tất cả trạng thái</option>
                <option value="POSTED">Đã xuất giao</option>
                <option value="DELIVERED">Đã giao khách</option>
                <option value="ACKNOWLEDGED">KD đã xác nhận</option>
              </select>
              <input
                type="text"
                value={shipmentSearch}
                onChange={(e) => setShipmentSearch(e.target.value)}
                placeholder="🔍 Tìm mã phiếu GH, PO, Đơn NB, SP, Số Lô..."
                className={`${inputClass} !w-64 !py-1 text-xs`}
              />
            </div>
          }
        >
          <ErrorNote error={shipmentsQuery.error} />
          {shipmentsQuery.isLoading ? (
            <div className="py-6 text-center text-xs text-slate-400">Đang tải danh sách Phiếu Giao Hàng…</div>
          ) : filteredShipments.length === 0 ? (
            <Empty>
              {allShipments.length === 0
                ? "Chưa có Phiếu Xuất Giao Hàng nào được lập. Mở một Đơn Nội Bộ và bấm '🚚 Lập Phiếu Xuất Giao Hàng' để tạo phiếu."
                : "Không có Phiếu Giao Hàng nào khớp với bộ lọc hiện tại."}
            </Empty>
          ) : (
            <Table
              head={[
                "Mã Phiếu Giao / Ngày xuất",
                "Đơn Nội Bộ & PO Kinh doanh",
                "Kho xuất & Đơn vị giao / Nhận",
                "Mặt hàng & Số Lô (LOT) đã giao",
                "Trạng thái",
                "Xem & In Phiếu",
              ]}
            >
              {filteredShipments.map((s) => {
                const sLines = Array.isArray(s.lines) ? s.lines : [];
                const modBadge = MODULE_META[s.module_key ?? "KIT"] ?? MODULE_META.KIT;
                return (
                  <tr key={s.id} className="align-top">
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setViewingShipmentModal(s)}
                        className="font-mono font-extrabold text-sky-700 dark:text-sky-400 hover:underline cursor-pointer text-xs"
                      >
                        {s.code}
                      </button>
                      <div className="text-[11px] text-slate-500 mt-0.5">{fmtDateTime(s.created_at)}</div>
                      {s.stock_doc_code && (
                        <div className="text-[10px] font-mono text-slate-500">Phiếu kho: {s.stock_doc_code}</div>
                      )}
                      {s.created_by_name && (
                        <div className="text-[10px] text-slate-400">Lập bởi: {s.created_by_name}</div>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setSelected(s.order_id)}
                        className="font-mono font-bold text-indigo-700 dark:text-indigo-400 hover:underline cursor-pointer text-xs"
                        title="Mở chi tiết Đơn Nội Bộ"
                      >
                        {s.order_code || "—"}
                      </button>
                      <div className="font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                        {s.kd_po_code || "—"}
                      </div>
                      {s.kd_so_code && (
                        <div className="font-mono text-[10px] text-slate-500">SO: {s.kd_so_code}</div>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 text-xs">
                      <span className={`inline-block px-2 py-0.5 rounded-lg text-[10px] font-bold ${modBadge.color}`}>
                        {modBadge.badge}
                      </span>
                      <div className="text-[11px] text-slate-700 dark:text-slate-200 mt-1">
                        Kho xuất: <b className="font-mono">{s.warehouse_code || "—"}</b>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {s.ship_mode === "DROP_SHIP"
                          ? `🚚 Giao thẳng: ${s.ship_to?.name || "Khách hàng"}`
                          : internalShipmentReceiver(s)
                            ? `🏭 ${internalShipmentReceiver(s)}`
                            : "🏢 Về Kho Kinh Doanh"}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 text-xs max-w-[320px]">
                      {sLines.length === 0 ? (
                        <span className="text-slate-400">—</span>
                      ) : (() => {
                        const first = sLines[0];
                        const shortName = String(first.item_name || "")
                          .replace(/\s*\([^()]*(?:Trình\s*tự\s*:|5['’`´]-)[^()]*\)\s*$/i, "")
                          .replace(/\s*\|\s*Trình\s*tự\s*:.*$/i, "")
                          .trim();
                        return (
                          <button
                            type="button"
                            onClick={() => setViewingShipmentModal(s)}
                            className="w-full text-left flex flex-col gap-1 group cursor-pointer"
                            title="Bấm để xem đầy đủ danh sách mặt hàng & số lô đã giao"
                          >
                            <div className="text-[11px] leading-snug text-slate-800 dark:text-slate-200 truncate">
                              <span className="font-mono font-bold text-slate-900 dark:text-white group-hover:text-sky-700">
                                {first.kd_item_code || first.item_code}
                              </span>
                              {shortName ? <span className="text-slate-600 dark:text-slate-300"> — {shortName}</span> : null}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                              <span className="font-mono font-bold text-sky-700 dark:text-sky-400">
                                {fmtQty(first.qty)} {first.unit || first.base_uom || ""}
                              </span>
                              {first.lot_code && (
                                <span className="font-mono px-1.5 py-0.2 rounded bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-semibold">
                                  LOT: {first.lot_code}
                                </span>
                              )}
                              {sLines.length > 1 && (
                                <span className="px-1.5 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300 font-bold group-hover:underline">
                                  +{sLines.length - 1} mặt hàng khác (Bấm Xem)
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })()}
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          s.status === "ACKNOWLEDGED"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : s.status === "DELIVERED"
                              ? "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300"
                              : "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                        }`}
                      >
                        {shipmentStatusLabel(s)}
                      </span>
                      {s.kd_inbound_code && (
                        <div className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400 mt-0.5 font-semibold">
                          ✓ KD nhập: {s.kd_inbound_code}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 whitespace-nowrap">
                      <div className="flex flex-wrap items-center gap-1">
                        <Button
                          variant="secondary"
                          className="!px-2 !py-1 !text-[11px]"
                          onClick={() => setViewingShipmentModal(s)}
                        >
                          👁️ Xem
                        </Button>
                        <Button
                          className="!px-2 !py-1 !text-[11px]"
                          onClick={() => printShipmentDeliveryNote(s, { hidePrices: false })}
                        >
                          🖨️ In Phiếu
                        </Button>
                        <Button
                          variant="ghost"
                          className="!px-2 !py-1 !text-[11px]"
                          title="In phiếu giao hàng không hiển thị đơn giá"
                          onClick={() => printShipmentDeliveryNote(s, { hidePrices: true })}
                        >
                          Không giá
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </Table>
          )}
        </Card>
      ) : (
      <>
      {/* SƠ ĐỒ PHÂN LUỒNG 3 PHÒNG SẢN XUẤT */}
      <div className="grid gap-3 sm:grid-cols-4">
        <button
          type="button"
          onClick={() => setModuleFilter("")}
          className={`text-left rounded-2xl border p-3.5 cursor-pointer transition-all ${
            moduleFilter === ""
              ? "border-sky-600 bg-sky-50/80 dark:bg-sky-950/40 shadow-sm"
              : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-sky-400"
          }`}
        >
          <div className="text-xs font-bold text-slate-600 dark:text-slate-300">📋 Tất cả Đơn Nội Bộ</div>
          <div className="text-2xl font-extrabold text-slate-900 dark:text-white mt-1">{countByMod.ALL} đơn</div>
          <div className="text-[11px] text-slate-500 mt-0.5">Cổng tiếp nhận chung từ Khối Kinh Doanh</div>
        </button>

        <button
          type="button"
          onClick={() => setModuleFilter("KIT")}
          className={`text-left rounded-2xl border p-3.5 cursor-pointer transition-all ${
            moduleFilter === "KIT"
              ? "border-emerald-600 bg-emerald-50/80 dark:bg-emerald-950/40 shadow-sm"
              : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-emerald-400"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-bold text-emerald-700 dark:text-emerald-300">
            <span>🧪 Phòng Sản xuất Kit (P-KIT)</span>
            <FlaskConical className="w-4 h-4" />
          </div>
          <div className="text-2xl font-extrabold text-emerald-800 dark:text-emerald-200 mt-1">
            {countByMod.KIT} đơn
          </div>
          <div className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-0.5">
            Chuyển thành Lệnh SX Kit (`kit.production_order`)
          </div>
        </button>

        <button
          type="button"
          onClick={() => setModuleFilter("OLIGO")}
          className={`text-left rounded-2xl border p-3.5 cursor-pointer transition-all ${
            moduleFilter === "OLIGO"
              ? "border-purple-600 bg-purple-50/80 dark:bg-purple-950/40 shadow-sm"
              : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-purple-400"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-bold text-purple-700 dark:text-purple-300">
            <span>🧬 Phòng Tổng hợp Oligo (P-OLIGO)</span>
            <Dna className="w-4 h-4" />
          </div>
          <div className="text-2xl font-extrabold text-purple-800 dark:text-purple-200 mt-1">
            {countByMod.OLIGO} đơn
          </div>
          <div className="text-[11px] text-purple-600 dark:text-purple-400 mt-0.5">
            Chuyển thành Đơn Oligo (`oligo.oligo_order`)
          </div>
        </button>

        <button
          type="button"
          onClick={() => setModuleFilter("DEVICE")}
          className={`text-left rounded-2xl border p-3.5 cursor-pointer transition-all ${
            moduleFilter === "DEVICE"
              ? "border-sky-600 bg-sky-50/80 dark:bg-sky-950/40 shadow-sm"
              : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-sky-400"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-bold text-sky-700 dark:text-sky-300">
            <span>⚙️ Phòng Kỹ thuật – Thiết bị</span>
            <Cpu className="w-4 h-4" />
          </div>
          <div className="text-2xl font-extrabold text-sky-800 dark:text-sky-200 mt-1">
            {countByMod.DEVICE} đơn
          </div>
          <div className="text-[11px] text-sky-600 dark:text-sky-400 mt-0.5">
            Chuyển thành Lệnh Lắp Ráp (`device.device_order`)
          </div>
        </button>
      </div>

      {mainView === "FORECAST" && (
        <div className="rounded-2xl border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/20 px-4 py-3 text-xs text-amber-950 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <b>📊 Lưu ý nghiệp vụ Forecast Quý:</b> Bảng Forecast chỉ dùng để <b>nổ định mức BOM (bao gồm vật tư cấp kèm theo Mã phụ của Kit tách chiết)</b> và lập <b>Phiếu Đề Nghị Mua Hàng (PR)</b> dự trù nguyên vật liệu — <b>không dùng để phát lệnh sản xuất</b>. Khi có nhu cầu thực tế, Phòng Kinh doanh vẫn đặt <b>Đơn Nội Bộ</b> riêng ở tab Danh sách Đơn Nội Bộ.
          </div>
        </div>
      )}

      {mainView === "FORECAST" && !creatingForecast && <ForecastQuarterStatsView defaultModule={moduleFilter} />}

      {mainView === "FORECAST" && creatingForecast && (
        <QuarterlyForecastCreatorPanel
          onCancel={() => setCreatingForecast(false)}
          onDone={(orderId) => {
            setCreatingForecast(false);
            setMainView("FORECAST");
            if (orderId) setSelected(orderId);
          }}
        />
      )}

      {mainView === "ORDERS" && creating && (
        <NewInternalOrderForm
          onDone={(newId) => {
            setCreating(false);
            if (newId) setSelected(newId);
          }}
        />
      )}

      {/* TRUNG TÂM TRA CỨU & LẤY COA THÀNH PHẨM (OLIGO · KIT · THIẾT BỊ) DÀNH CHO BỘ PHẬN KINH DOANH */}
      {mainView === "ORDERS" && (
      <Card
        title={`📜 Trung Tâm Lấy & Tra Cứu COA Thành Phẩm Dành Cho Kinh Doanh (Kit: ${coaHubQuery.data?.all_issued_coas?.length ?? 0} · Oligo: ${coaHubQuery.data?.all_oligo_coa_orders?.length ?? 0} · Thiết bị: ${coaHubQuery.data?.all_device_fqc_reports?.length ?? 0})`}
        actions={
          <Button variant={showCoaHub ? "secondary" : "primary"} onClick={() => setShowCoaHub((v) => !v)}>
            {showCoaHub ? "Thu gọn Kho COA ▲" : "📜 Mở Kho Tra Cứu & Tải COA (Oligo / Kit / Thiết bị) ▼"}
          </Button>
        }
      >
        {!showCoaHub ? (
          <div className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center justify-between gap-2">
            <span>
              💡 Bộ phận Kinh doanh có thể lấy COA trực tiếp tại cột <b>&quot;Thao tác &amp; COA&quot;</b> của từng Đơn Nội Bộ bên dưới, hoặc bấm <b>&quot;📜 Mở Kho Tra Cứu &amp; Tải COA&quot;</b> để tìm theo <b>Số Lô (Lot) Kit, Mã Đơn Oligo, hoặc Số Serial Thiết bị</b> (kể cả hàng xuất từ kho thành phẩm có sẵn).
            </span>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["ALL", "Tất cả (Oligo · Kit · Thiết bị)"],
                    ["KIT", `🧪 COA Sản phẩm Kit (${coaHubQuery.data?.all_issued_coas?.length ?? 0})`],
                    ["OLIGO", `🧬 COA Đơn hàng Oligo (${coaHubQuery.data?.all_oligo_coa_orders?.length ?? 0})`],
                    ["DEVICE", `🖥️ Phiếu KQ FQC / COA Thiết bị (${coaHubQuery.data?.all_device_fqc_reports?.length ?? 0})`],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setCoaTab(k)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer transition-all ${
                      coaTab === k
                        ? "bg-sky-700 text-white border-sky-700"
                        : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={coaSearch}
                onChange={(e) => setCoaSearch(e.target.value)}
                placeholder="🔍 Tìm theo Số Lô (Lot), Mã SP, Mã đơn Oligo, Số Serial máy, Mã PO..."
                className={`${inputClass} !w-80`}
              />
            </div>

            {/* 1. BẢNG COA KIT */}
            {(coaTab === "ALL" || coaTab === "KIT") && (
              <div className="space-y-1.5">
                <div className="text-xs font-extrabold uppercase text-emerald-800 dark:text-emerald-300">
                  🧪 1. COA Sản Phẩm Phòng Sản Xuất Kit (Do QA/QC Cấp &amp; Đồng Bộ Tự Động)
                </div>
                {(() => {
                  const q = coaSearch.trim().toLowerCase();
                  const rows = (coaHubQuery.data?.all_issued_coas ?? []).filter(
                    (c: any) =>
                      !q ||
                      String(c.code || "").toLowerCase().includes(q) ||
                      String(c.lot_code || "").toLowerCase().includes(q) ||
                      String(c.product_code || "").toLowerCase().includes(q) ||
                      String(c.product_name || "").toLowerCase().includes(q) ||
                      String(c.kd_po_code || "").toLowerCase().includes(q)
                  );
                  if (rows.length === 0) return <Empty>Chưa có bản COA Kit nào khớp từ khóa.</Empty>;
                  return (
                    <Table head={["Số COA", "Số Lô (Lot)", "Mã & Tên Sản Phẩm Kit", "NSX / HSD", "Đơn Nội Bộ / PO", "Tải / In COA"]}>
                      {rows.slice(0, 30).map((c: any) => (
                        <tr key={c.id}>
                          <td className="py-2 pr-3 font-mono font-bold text-emerald-700 dark:text-emerald-400">{c.code}</td>
                          <td className="py-2 pr-3 font-mono font-bold">{c.lot_code}</td>
                          <td className="py-2 pr-3">
                            <b>{c.product_code}</b> — {c.product_name}
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs whitespace-nowrap">
                            {fmtDate(c.mfg_date)} → {fmtDate(c.expiry_date)}
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs">
                            {c.kd_po_code || c.internal_order_code || c.order_code || "Tồn kho TP"}
                          </td>
                          <td className="py-2 pr-3 whitespace-nowrap">
                            <div className="flex flex-wrap gap-1">
                              <button
                                type="button"
                                onClick={() => printKitCoaCertificate(c, qcFormsCfg, "BI")}
                                className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] cursor-pointer"
                              >
                                📄 In COA (Song ngữ)
                              </button>
                              <button
                                type="button"
                                onClick={() => printKitCoaCertificate(c, qcFormsCfg, "VI")}
                                className="px-2 py-1 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 font-bold text-[11px] cursor-pointer"
                              >
                                🇻🇳 VI
                              </button>
                              <button
                                type="button"
                                onClick={() => printKitCoaCertificate(c, qcFormsCfg, "EN")}
                                className="px-2 py-1 rounded-lg border border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300 font-bold text-[11px] cursor-pointer"
                              >
                                🇬🇧 EN
                              </button>
                              {c.qc_test_id && (
                                <button
                                  type="button"
                                  onClick={() => printTestCoa(c.qc_test_id, qcFormsCfg).catch((e) => window.alert(e.message))}
                                  className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold text-[11px] cursor-pointer"
                                >
                                  🖨️ Phiếu KQ QC
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </Table>
                  );
                })()}
              </div>
            )}

            {/* 2. BẢNG COA ĐƠN HÀNG OLIGO */}
            {(coaTab === "ALL" || coaTab === "OLIGO") && (
              <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="text-xs font-extrabold uppercase text-purple-800 dark:text-purple-300">
                  🧬 2. COA Đơn Hàng Tổng Hợp Oligo (Primer &amp; Probe / Amplicon)
                </div>
                {(() => {
                  const q = coaSearch.trim().toLowerCase();
                  const rows = (coaHubQuery.data?.all_oligo_coa_orders ?? []).filter(
                    (o: any) =>
                      !q ||
                      String(o.code || "").toLowerCase().includes(q) ||
                      String(o.customer_label || "").toLowerCase().includes(q) ||
                      String(o.kd_po_code || "").toLowerCase().includes(q) ||
                      String(o.internal_order_code || "").toLowerCase().includes(q)
                  );
                  if (rows.length === 0) return <Empty>Chưa có Đơn Oligo nào khớp từ khóa.</Empty>;
                  return (
                    <Table head={["Mã Đơn Oligo", "PO Kinh doanh / Đơn Nội Bộ", "Khách hàng / Đơn vị", "Số trình tự", "Tải / In COA Oligo"]}>
                      {rows.slice(0, 30).map((oo: any) => (
                        <tr key={oo.id}>
                          <td className="py-2 pr-3 font-mono font-bold text-purple-700 dark:text-purple-300">{oo.code}</td>
                          <td className="py-2 pr-3 font-mono text-xs">
                            {oo.kd_po_code || "—"} {oo.internal_order_code ? `(${oo.internal_order_code})` : ""}
                          </td>
                          <td className="py-2 pr-3 font-semibold">{oo.customer_label || "—"}</td>
                          <td className="py-2 pr-3 font-mono text-xs">
                            {oo.sequence_count} chuỗi ({oo.primer_probe_count} Primer/Probe · {oo.amplicon_count} Amplicon)
                          </td>
                          <td className="py-2 pr-3 whitespace-nowrap">
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={() => printOrderCoa(oo.id, "ALL").catch((e) => window.alert(e.message))}
                                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] cursor-pointer"
                                title="Xuất đầy đủ COA Đơn hàng (gồm cả Primer/Probe và trình tự dài / Amplicon)"
                              >
                                📜 COA Đơn hàng ({oo.sequence_count} chuỗi)
                              </button>
                              {Number(oo.amplicon_count) > 0 && (
                                <button
                                  type="button"
                                  onClick={() => printOrderCoa(oo.id, "AMPLICONS_ONLY").catch((e) => window.alert(e.message))}
                                  className="px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-700 bg-purple-50 dark:bg-purple-950/50 text-purple-800 dark:text-purple-300 font-bold text-[11px] cursor-pointer"
                                >
                                  🧬 COA Amplicon
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </Table>
                  );
                })()}
              </div>
            )}

            {/* 3. BẢNG PHIẾU KQ FQC / COA & PHIẾU THỬ NGHIỆM THIẾT BỊ */}
            {(coaTab === "ALL" || coaTab === "DEVICE") && (
              <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="text-xs font-extrabold uppercase text-sky-800 dark:text-sky-300">
                  🖥️ 3. Phiếu KQ Kiểm Nghiệm Xuất Xưởng (FQC / COA) &amp; Phiếu Thử Nghiệm Thiết Bị Theo Số Serial
                </div>
                {(() => {
                  const q = coaSearch.trim().toLowerCase();
                  const rows = (coaHubQuery.data?.all_device_fqc_reports ?? []).filter(
                    (d: any) =>
                      !q ||
                      String(d.serial_no || "").toLowerCase().includes(q) ||
                      String(d.model_code || "").toLowerCase().includes(q) ||
                      String(d.model_name || "").toLowerCase().includes(q) ||
                      String(d.test_code || "").toLowerCase().includes(q) ||
                      String(d.kd_po_code || "").toLowerCase().includes(q)
                  );
                  if (rows.length === 0) return <Empty>Chưa có Thiết bị hoàn tất FQC nào khớp từ khóa.</Empty>;
                  return (
                    <Table head={["Số Serial (SN)", "Model Thiết bị", "Mã Phiếu FQC", "Lệnh SX / PO", "Tải / In COA & Phiếu Thử Nghiệm"]}>
                      {rows.slice(0, 30).map((df: any) => (
                        <tr key={df.test_id}>
                          <td className="py-2 pr-3 font-mono font-bold text-sky-700 dark:text-sky-300">{df.serial_no}</td>
                          <td className="py-2 pr-3">
                            <b>{df.model_code}</b> — {df.model_name}
                            {df.revision_code ? ` (Rev ${df.revision_code})` : ""}
                          </td>
                          <td className="py-2 pr-3 font-mono font-semibold">{df.test_code}</td>
                          <td className="py-2 pr-3 font-mono text-xs">
                            {df.order_code || "—"} {df.kd_po_code ? `(${df.kd_po_code})` : ""}
                          </td>
                          <td className="py-2 pr-3 whitespace-nowrap">
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={() => printTestCoa(df.test_id, qcFormsCfg).catch((e) => window.alert(e.message))}
                                className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-bold text-[11px] cursor-pointer"
                              >
                                🖨️ In Phiếu KQ FQC / COA Thiết bị
                              </button>
                              {df.trial_attachment_name && df.trial_attachment_data && (
                                <a
                                  href={df.trial_attachment_data}
                                  download={df.trial_attachment_name}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px]"
                                >
                                  📎 Tải Phiếu thử nghiệm KTCN
                                </a>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </Table>
                  );
                })()}
              </div>
            )}
          </div>
        )}
      </Card>
      )}

      <Card
        title={
          mainView === "FORECAST"
            ? "Danh sách Phiếu Forecast Quý & Dự Trù Nguyên Vật Liệu (MRP / PR — Không Phát Lệnh SX)"
            : "Danh sách Đơn Nội Bộ từ Khối Kinh Doanh & Điều Phối Về 3 Phòng Sản Xuất"
        }
        actions={
          <div className="flex flex-wrap md:flex-nowrap items-center justify-end gap-2">
            <select
              className={`${inputClass} !w-52 shrink-0`}
              value={moduleFilter}
              onChange={(e) => setModuleFilter(e.target.value as typeof moduleFilter)}
              aria-label="Phòng sản xuất nhận luồng"
            >
              <option value="">Mọi phòng sản xuất</option>
              <option value="KIT">Phòng Sản xuất Kit</option>
              <option value="OLIGO">Phòng Tổng hợp Oligo</option>
              <option value="DEVICE">Phòng Kỹ thuật – Thiết bị</option>
            </select>
            <select
              className={`${inputClass} !w-44 shrink-0`}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              aria-label="Trạng thái"
            >
              <option value="">Mọi trạng thái</option>
              {Object.entries(STATUS).map(([k, [, v]]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            {mainView === "FORECAST" && !creatingForecast && (
              <button
                type="button"
                onClick={() => {
                  setCreating(false);
                  setCreatingForecast(true);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
              >
                📊 Tạo Forecast Quý &amp; Dự Trù NVL
              </button>
            )}
            {mainView === "ORDERS" && !creating && (
              <Button
                className="whitespace-nowrap shrink-0"
                onClick={() => {
                  setCreatingForecast(false);
                  setCreating(true);
                }}
              >
                + Tạo Đơn Nội Bộ
              </Button>
            )}
          </div>
        }
      >
        <ErrorNote error={list.error} />
        {filtered.length === 0 && (
          <Empty>
            {mainView === "FORECAST"
              ? 'Chưa có phiếu Forecast Quý nào trong phân luồng này. Bấm "📊 Tạo Forecast Quý & Dự Trù NVL" để lập bảng dự trù nguyên liệu.'
              : 'Chưa có đơn nội bộ trong phân luồng này. Bấm "+ Tạo Đơn Nội Bộ" để khởi tạo đơn mới.'}
          </Empty>
        )}
        {filtered.length > 0 && (
          <Table
            head={[
              "Mã đơn",
              "PO Kinh doanh",
              "Phòng Sản xuất & Đơn SX Liên kết",
              "Sản phẩm & Số lượng",
              "KD yêu cầu",
              "Cam kết SLA",
              "Trạng thái",
              <span key="act" className="block text-right">Thao tác &amp; COA</span>,
            ]}
          >
            {filtered.map((r, idx) => {
              const meta = MODULE_META[r.module_key ?? "KIT"] ?? MODULE_META.KIT;
              const oligoLinks = r.module_key === "OLIGO" ? (r.linked_oligo_orders ?? []) : [];
              const kitLinks = r.linked_kit_orders ?? [];
              const deviceLinks = r.linked_device_orders ?? [];
              const isLate =
                r.committed_date &&
                r.requested_date &&
                r.committed_date.slice(0, 10) > r.requested_date.slice(0, 10);
              const isAltOrder = idx % 2 === 1;
              const isForecast =
                String(r.kd_po_code || "").toUpperCase().startsWith("FC-") ||
                String(r.notes || "").toUpperCase().includes("FORECAST");
              const orderRowBg = isAltOrder
                ? "bg-sky-50/55 dark:bg-slate-800/70"
                : "bg-white dark:bg-slate-900";
              const orderAccentBorder = isForecast
                ? "border-l-4 border-l-amber-500 dark:border-l-amber-400"
                : isAltOrder
                  ? "border-l-4 border-l-indigo-400 dark:border-l-indigo-500"
                  : "border-l-4 border-l-sky-500 dark:border-l-sky-400";

              return (
                <React.Fragment key={r.id}>
                {idx > 0 && (
                  <tr className="!border-0 bg-slate-200/80 dark:bg-slate-950/90" aria-hidden="true">
                    <td colSpan={8} className="h-2 p-0 border-y border-slate-300/90 dark:border-slate-700" />
                  </tr>
                )}
                <tr
                  className={`cursor-pointer !border-t-0 transition-colors hover:bg-sky-100/50 dark:hover:bg-sky-950/40 ${orderRowBg}`}
                  onClick={() => setSelected(r.id)}
                >
                  <td className={`pt-3 pb-2 pl-3 pr-3 font-mono font-bold text-sky-700 dark:text-sky-400 whitespace-nowrap ${orderAccentBorder}`}>
                    {r.code}
                    {isForecast && (
                      <div className="mt-1 font-sans">
                        <ForecastQuarterBadge orderId={r.id} year={r.forecast_year} quarter={r.forecast_quarter} />
                      </div>
                    )}
                  </td>
                  <td className="py-2 pr-3 font-mono font-semibold whitespace-nowrap">{r.kd_po_code}</td>
                  <td className="py-2 pr-3">
                    <div className="flex flex-col gap-1">
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold w-fit ${meta.color}`}>
                        {meta.badge}
                      </span>
                      {oligoLinks.map((oo) => (
                        <button
                          key={oo.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            window.sessionStorage.setItem("factory_open_oligo_order_id", oo.id);
                            window.dispatchEvent(
                              new CustomEvent("factory-switch-tab", {
                                detail: { tab: "factory-oligo", oligoOrderId: oo.id },
                              })
                            );
                          }}
                          title="Nhấp để chuyển sang màn hình Tổng Hợp Oligo và mở đơn Oligo này"
                          className="px-2 py-0.5 rounded-md bg-purple-50 dark:bg-purple-950/60 border border-purple-200 dark:border-purple-800 font-mono text-[11px] font-bold text-purple-700 dark:text-purple-300 hover:underline w-fit cursor-pointer"
                        >
                          🔗 Đơn Oligo: {oo.code} ↗
                        </button>
                      ))}
                      {kitLinks.map((ko) => (
                        <span
                          key={ko.id}
                          className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-300 w-fit"
                        >
                          🔗 Lệnh Kit: {ko.code}
                        </span>
                      ))}
                      {deviceLinks.map((doItem) => (
                        <span
                          key={doItem.id}
                          className="px-2 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 font-mono text-[10px] font-bold text-sky-700 dark:text-sky-300 w-fit"
                        >
                          🔗 Lệnh Thiết bị: {doItem.code}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="py-2 pr-3 text-xs font-mono text-slate-700 dark:text-slate-300 max-w-md">
                    <div className="truncate" title={r.items_summary || undefined}>{r.items_summary || `${r.line_count} dòng sản phẩm`}</div>
                    <div className="font-sans text-[10px] text-slate-500">
                      {r.ship_mode === "DROP_SHIP" ? "🚚 Giao thẳng khách" : "🏢 Về kho KD"}
                    </div>
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(r.requested_date)}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    <div className="font-semibold">{fmtDate(r.committed_date)}</div>
                    {(r.due_date_change_count ?? 0) > 0 && (
                      <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-[10px] font-bold">
                        ⚠️ Đã dời {r.due_date_change_count} lần
                      </span>
                    )}
                    {isLate && (
                      <div className="text-[10px] font-bold text-rose-600 dark:text-rose-400 mt-0.5">
                        🚨 Trễ hơn KD yêu cầu
                      </div>
                    )}
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    <StatusBadge status={STATUS[r.status][0]} label={STATUS[r.status][1]} />
                  </td>
                  <td className="py-2 pr-1 w-[1%] whitespace-nowrap align-middle" onClick={(e) => e.stopPropagation()}>
                    <div className="flex flex-col items-end gap-1">
                      <div className="inline-flex items-center justify-end gap-1.5 flex-nowrap">
                        {oligoLinks.map((oo) => (
                          <button
                            key={`coa-${oo.id}`}
                            type="button"
                            onClick={() =>
                              printOrderCoa(oo.id, "ALL").catch((err) =>
                                window.alert(err.message)
                              )
                            }
                            title="Xuất đầy đủ COA Đơn hàng Oligo (gồm cả Primer/Probe và trình tự dài / Amplicon)"
                            className="px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] cursor-pointer whitespace-nowrap"
                          >
                            📜 COA Oligo{oligoLinks.length > 1 ? ` (${oo.code})` : ""}
                          </button>
                        ))}
                        <button
                          type="button"
                          className="px-2.5 py-1 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 hover:bg-sky-100 dark:hover:bg-sky-900/60 text-sky-700 dark:text-sky-300 font-bold text-[11px] cursor-pointer whitespace-nowrap"
                          title="Mở chi tiết & điều phối Đơn Nội Bộ này"
                          onClick={() => setSelected(r.id)}
                        >
                          Chi tiết →
                        </button>
                        {canDeleteOrder && (
                          <button
                            type="button"
                            disabled={deleteRowMut.isPending}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Bạn có chắc chắn muốn xóa Đơn Nội Bộ ${r.code} (${r.kd_po_code}) và các lệnh sản xuất nháp liên kết?`
                                )
                              ) {
                                deleteRowMut.mutate(r.id);
                              }
                            }}
                            title="Xóa Đơn Nội Bộ này"
                            className="px-2 py-1 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 text-rose-700 dark:text-rose-300 font-bold text-[11px] cursor-pointer whitespace-nowrap"
                          >
                            🗑️ Xóa
                          </button>
                        )}
                      </div>
                      {((r.issued_kit_coas ?? []).length > 0 || (r.device_fqc_coas ?? []).length > 0) && (
                        <div className="flex flex-wrap justify-end gap-1">
                          {(r.issued_kit_coas ?? []).map((c: any) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => printKitCoaCertificate(c, qcFormsCfg, "BI")}
                              title={`In COA ${c.code} cho Lô Kit ${c.lot_code}`}
                              className="px-2 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[10px] cursor-pointer whitespace-nowrap"
                            >
                              📜 COA Kit ({c.lot_code})
                            </button>
                          ))}
                          {(r.device_fqc_coas ?? []).map((df) => (
                            <button
                              key={df.test_id}
                              type="button"
                              onClick={() => printTestCoa(df.test_id, qcFormsCfg).catch((err) => window.alert(err.message))}
                              title={`In Phiếu KQ FQC / COA cho Thiết bị Serial ${df.serial_no}`}
                              className="px-2 py-0.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white font-bold text-[10px] cursor-pointer whitespace-nowrap"
                            >
                              🖥️ COA Máy ({df.serial_no})
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
                {r.notes && (
                  <tr
                    className={`cursor-pointer !border-t-0 transition-colors hover:bg-sky-100/50 dark:hover:bg-sky-950/40 ${orderRowBg}`}
                    onClick={() => setSelected(r.id)}
                  >
                    <td colSpan={8} className={`pt-0 pb-3 pl-3 pr-2 ${orderAccentBorder}`}>
                      <div className="px-2 py-0.5 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed whitespace-pre-wrap break-words">
                        <span className="font-semibold text-slate-600 dark:text-slate-300">Ghi chú:</span> {r.notes}
                      </div>
                    </td>
                  </tr>
                )}
                </React.Fragment>
              );
            })}
          </Table>
        )}
      </Card>
      </>
      )}
    </div>
  );
}
