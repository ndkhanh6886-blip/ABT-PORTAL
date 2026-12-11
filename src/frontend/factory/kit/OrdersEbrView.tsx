"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { writeSafePrintDocument } from "@/frontend/utils/safePrint";
import { ChevronDown, ChevronUp } from "lucide-react";
import QRCode from "qrcode";
import JsBarcode from "jsbarcode";
import { ActionBar } from "../actions";
import { api, fmtDate, fmtDateTime, fmtQty, useFactoryMe, vnToday } from "../api";
import { Button, Card, Empty, ErrorNote, Field, inputClass, Pager, StatusBadge, Table } from "../ui";
import { BarcodeScanVerifier } from "../BarcodeScanVerifier";
import { barcode128SvgMarkup } from "../barcodeSvg";
import {
  ABT_KIT_SUPPLY_FORMS,
  type AbtKitSupplyFormKey,
  ABT_TUBE_STRIP_CATALOG,
  ACTION_LABELS,
  buildAbtKitLotCode,
  formatEquipmentGroupLabel,
  type KitAssetOption,
  type KitOptions,
  matchesEquipmentGroup,
  openOrPrintDataFile,
  parseAbtKitLotCode,
  resolveBomIfuFilesMap,
  ROLE_LABELS,
  STEP_CATEGORY_LABELS,
} from "./shared";
import { accessorySetsForProduct, findAccessorySet, isExtractionAccessoryProduct } from "@/frontend/utils/extractionAccessories";
import { kitSpecOf, kitSpecToFactorySupplyAndTube, kitSpecLabel, hasKitSpec, hasPackagingSpec, isNonQpcrKitCode, isRpCapableKitCode } from "@/frontend/utils/packagingForm";
import { ProductionPlanView } from "./ProductionPlanView";

import { todayVN } from "@/backend/services/dates";
const SHIFT_LABELS: Record<string, string> = {
  CA_SANG: "🌅 Ca sáng (07:30–16:30)",
  CA_CHIEU: "🌇 Ca chiều (13:30–21:30)",
  CA_TOI: "🌙 Ca tối / Tăng ca",
};

const PRESET_OPERATORS: string[] = [];

const REQUIRE_STEP_ASSET_MSG =
  "Bước công đoạn này yêu cầu chọn thiết bị thực hiện (còn hạn hiệu chuẩn).";

/** Returns whether an asset is currently in service and within its calibration window. */
function isKitAssetUsable(
  asset: { status?: string | null; next_calibration_due?: string | null } | null | undefined,
  todayStr: string
): boolean {
  if (!asset || asset.status !== "IN_SERVICE") return false;
  if (!asset.next_calibration_due) return true;
  return String(asset.next_calibration_due).slice(0, 10) >= todayStr;
}

/** Formats a readable asset option label showing availability and calibration due date. */
function formatKitAssetOptionLabel(a: KitAssetOption, todayStr: string): string {
  const usable = isKitAssetUsable(a, todayStr);
  const dueStr = a.next_calibration_due ? String(a.next_calibration_due).slice(0, 10) : "";
  const statusSuffix = usable
    ? ""
    : a.status === "OUT_OF_CALIBRATION" || (dueStr && dueStr < todayStr)
      ? " (QUÁ HẠN HC)"
      : ` (${a.status})`;
  const locPart = a.location ? ` [${a.location}]` : "";
  const duePart = dueStr ? ` · HC: ${dueStr}` : "";
  return `${usable ? "✅" : "⛔"} ${a.code} — ${a.name}${locPart}${duePart}${statusSuffix}`;
}

function isStepActivelyWaitingQc(s: any, allSteps: any[]): boolean {
  if (!s.is_qc || s.qc_gate_status !== "WAITING_QC" || s.status === "DONE" || s.status === "SKIPPED") {
    return false;
  }
  if (s.status !== "PENDING") return true;
  if (s.order_status === "DRAFT") return false;
  const hasIncompletePrev = allSteps.some(
    (p) => p.order_id === s.order_id && p.seq < s.seq && p.status !== "DONE" && p.status !== "SKIPPED"
  );
  return !hasIncompletePrev;
}

function buildScannableQrSvg(payload: string): string {
  try {
    const qr = QRCode.create(payload || "ABT-KIT", { errorCorrectionLevel: "M" });
    const size = qr.modules.size;
    const data = qr.modules.data;
    let d = "";
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (data[r * size + c]) d += `M${c + 1},${r + 1}h1v1h-1z`;
      }
    }
    return `<svg viewBox="0 0 ${size + 2} ${size + 2}" shape-rendering="crispEdges" style="width:16mm;height:16mm;border:1px solid #0f172a;display:block;background:#fff"><rect width="${size + 2}" height="${size + 2}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  } catch {
    return "";
  }
}

function buildScannableCode128Svg(payload: string): string {
  if (typeof document === "undefined") return "";
  try {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    JsBarcode(svg, payload || "ABT-KIT", {
      format: "CODE128",
      displayValue: false,
      height: 26,
      width: 1.2,
      margin: 0,
      lineColor: "#000000",
      background: "#ffffff",
    });
    svg.setAttribute("style", "height:24px;max-width:66mm;display:block");
    return svg.outerHTML;
  } catch {
    return "";
  }
}

export function OrdersEbrView({
  options,
  onRefreshOptions,
  focusOrderId,
  onClearFocusOrder,
}: {
  options: KitOptions;
  onRefreshOptions: () => void;
  focusOrderId?: string;
  onClearFocusOrder?: () => void;
}) {
  const me = useFactoryMe();
  const canDeleteOrder = Boolean(me.data?.is_root || me.data?.permissions?.includes("kit.order.delete"));
  const [viewMode, setViewMode] = useState<"EBR" | "DAILY_TRACKER" | "PLAN">(focusOrderId ? "EBR" : "PLAN");
  const [orders, setOrders] = useState<any[]>([]);
  const [dailySteps, setDailySteps] = useState<any[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string>(focusOrderId || "");
  const [detail, setDetail] = useState<any | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [showCreateOrder, setShowCreateOrder] = useState(false);
  const [deletingDraftOrder, setDeletingDraftOrder] = useState<any | null>(null);
  const [deleteDraftReason, setDeleteDraftReason] = useState("");
  const [deletingDraft, setDeletingDraft] = useState(false);
  const [deleteDraftError, setDeleteDraftError] = useState<unknown>(null);
  const [showSplitForm, setShowSplitForm] = useState(false);
  const [showReworkForm, setShowReworkForm] = useState(false);
  const [dailyShiftFilter, setDailyShiftFilter] = useState<string>("ALL");
  const [dailyStatusFilter, setDailyStatusFilter] = useState<string>("ALL");
  const [dailySearch, setDailySearch] = useState<string>("");
  const [qcGateNotes, setQcGateNotes] = useState<Record<string, string>>({});
  const [operatorEdits, setOperatorEdits] = useState<Record<string, { assigned_to_name: string; shift_code: string; planned_date: string }>>({});

  const [orderForm, setOrderForm] = useState({
    org_unit_id: options.units[0]?.id ?? "",
    internal_order_line_id: "",
    product_item_id: "",
    bom_id: "",
    warehouse_id: options.warehouses[0]?.id ?? "",
    planned_qty: "100",
    supply_form: "NO_SPLIT_NO_IC",
    tube_code: "T02",
    accessory_set: "",
    is_demo: false,
    order_mode: "STANDARD" as "STANDARD" | "ALIQUOTED" | "DEMO",
    demo_specification: "25 test",
    qc_retention_qty: "2",
    no_retention: false,
    lot_code: "",
    mfg_date: vnToday(),
    priority: "NORMAL",
    notes: "",
  });

  const [lotEditForm, setLotEditForm] = useState({
    lot_code: "",
    mfg_date: "",
  });
  const [batchQtyDraft, setBatchQtyDraft] = useState("");
  const [savingBatchQty, setSavingBatchQty] = useState(false);

  const [splitForm, setSplitForm] = useState({
    child_lot_code: "",
    split_qty: "10",
    mfg_date: "",
    reason: "Tách lô thành phẩm giao đơn hàng lẻ / mẫu đối chứng",
  });
  const [showBomExplosion, setShowBomExplosion] = useState(false);
  const [showProductionWorksheet, setShowProductionWorksheet] = useState(false);
  const [showLabelSheet, setShowLabelSheet] = useState(false);
  const didAutoSelectRef = useRef(false);

  const [stepParams, setStepParams] = useState<Record<string, Record<string, string>>>({});
  const [stepAssetEdits, setStepAssetEdits] = useState<
    Record<string, { asset_id: string; extra_asset_ids: string[] }>
  >({});
  const [openAssetPanelStepIds, setOpenAssetPanelStepIds] = useState<Record<string, boolean>>({});
  const [showAllAssetsStepIds, setShowAllAssetsStepIds] = useState<Record<string, boolean>>({});
  const [savingStepAssetId, setSavingStepAssetId] = useState<string | null>(null);
  const [stepExpandOverrides, setStepExpandOverrides] = useState<Record<string, boolean>>({});
  const [expandAllSteps, setExpandAllSteps] = useState(false);
  const [editingAssignStepId, setEditingAssignStepId] = useState<string | null>(null);
  const [lotSwapNotice, setLotSwapNotice] = useState<string | null>(null);
  const [ordersPage, setOrdersPage] = useState(1);
  const ORDERS_PAGE_SIZE = 15;
  // Tìm nhanh lệnh theo mã lệnh / mã & tên sản phẩm / số lô / mã BOM (không phân biệt hoa thường, có dấu hay không)
  const [orderSearch, setOrderSearch] = useState("");
  const foldText = (v: unknown) =>
    String(v ?? "")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .toLowerCase();
  const filteredOrders = useMemo(() => {
    const terms = foldText(orderSearch).split(/\s+/).filter(Boolean);
    if (terms.length === 0) return orders;
    return orders.filter((o) => {
      const hay = foldText(
        [o.code, o.product_code, o.product_name, o.lot_code, o.bom_variant_code].filter(Boolean).join(" ")
      );
      return terms.every((t) => hay.includes(t));
    });
  }, [orders, orderSearch]);
  const [reconciliationNote, setReconciliationNote] = useState("");
  const [qcForm, setQcForm] = useState({
    good_qty: "",
    scrap_qty: "0",
    sample_qty: "2",
    retain_qty: "2",
    qc_summary: "Đạt các chỉ tiêu QC độ nhạy & độ đặc hiệu",
  });

  const [rwForm, setRwForm] = useState({
    scope: "PARTIAL",
    box_no: "1",
    component_item_id: "",
    qty_to_rework: "10",
    uom: "",
    instructions: "Thay thế lô ống thành phần trong Hộp bị lỗi và kiểm tra lại QC.",
  });

  const loadOrders = useCallback(async () => {
    setError(null);
    try {
      const res = await api<{ orders: any[]; daily_steps?: any[] }>("/api/factory/kit/orders");
      setOrders(res.orders);
      setDailySteps(res.daily_steps ?? []);
      if (!didAutoSelectRef.current && res.orders[0]?.id) {
        didAutoSelectRef.current = true;
        setSelectedOrderId(res.orders[0].id);
      }
    } catch (e) {
      setError(e);
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    if (!id) return;
    try {
      const d = await api<any>(`/api/factory/kit/orders/${id}`);
      setDetail(d);
      setReconciliationNote(d.order.reconciliation_note ?? "");
      setLotEditForm({
        lot_code: d.order.lot_code ?? "",
        mfg_date: d.order.mfg_date ? String(d.order.mfg_date).slice(0, 10) : vnToday(),
      });
      setQcForm((p) => ({ ...p, good_qty: String(d.order.good_qty ?? d.order.planned_qty) }));
      setBatchQtyDraft(String(Number(d.order.planned_qty ?? 0) || ""));
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    if (focusOrderId) {
      didAutoSelectRef.current = true;
      setViewMode("EBR");
      const target = String(focusOrderId).trim();
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target);
      if (isUuid && orders.some((o) => o.id === target)) {
        setSelectedOrderId(target);
        onClearFocusOrder?.();
      } else if (orders.length > 0) {
        const matched = orders.find(
          (o) =>
            String(o.id) === target ||
            String(o.code || "").toUpperCase() === target.toUpperCase() ||
            String(o.lot_code || "").toUpperCase() === target.toUpperCase()
        );
        if (matched?.id) {
          setSelectedOrderId(matched.id);
        } else if (isUuid) {
          setSelectedOrderId(target);
        }
        onClearFocusOrder?.();
      } else if (isUuid) {
        setSelectedOrderId(target);
        onClearFocusOrder?.();
      }
    }
  }, [focusOrderId, orders, onClearFocusOrder]);

  useEffect(() => {
    setStepExpandOverrides({});
    setStepAssetEdits({});
    setOpenAssetPanelStepIds({});
    setShowAllAssetsStepIds({});
    setSavingStepAssetId(null);
    setEditingAssignStepId(null);
    setLotSwapNotice(null);
    if (selectedOrderId) loadDetail(selectedOrderId);
  }, [selectedOrderId, loadDetail]);

  const reworkCatalogItems = React.useMemo(() => {
    const byId = new Map<string, KitOptions["items"][number]>();
    for (const it of options.items || []) {
      if (it?.id && !byId.has(it.id)) byId.set(it.id, it);
    }
    const extraLists = [
      ...(detail?.materials || []),
      ...(detail?.exploded_bom || []),
      ...(detail?.consumptions || []),
    ];
    for (const m of extraLists) {
      const id = m?.item_id || m?.component_item_id;
      if (id && !byId.has(id)) {
        byId.set(id, {
          id,
          code: m.item_code || m.component_code || "",
          name: m.item_name || m.component_name || "",
          item_type: m.item_type || "CONSUMABLE",
          base_uom: m.base_uom || m.uom || "pcs",
          tracking: "LOT",
          shelf_life_days: null,
        });
      }
    }
    return Array.from(byId.values());
  }, [options.items, detail]);

  const kitProducts = options.items.filter((i) => ["FINISHED_KIT", "SEMI_FINISHED"].includes(i.item_type));
  const kitOnlyOperatorOptions = React.useMemo(() => {
    const list = (options.kit_staff ?? []).map((s) => s.display_name || s.label).filter(Boolean);
    return Array.from(new Set(list));
  }, [options.kit_staff]);
  const deptOperatorOptions = React.useMemo(() => {
    const kitList = (options.kit_staff ?? []).map((s) => s.label);
    const qaList = (options.qa_staff ?? []).map((s) => s.label);
    const merged = Array.from(new Set([...kitList, ...qaList]));
    return merged.length > 0 ? merged : PRESET_OPERATORS;
  }, [options.kit_staff, options.qa_staff]);

  /** Điền sẵn form Phát hành Lệnh sản xuất theo dòng PO (dùng cho chọn PO và nút "Lập kế hoạch" từ Bảng kế hoạch). */
  const prefillFromPoLine = (lineId: string) => {
    const poLine = (options.po_lines ?? []).find((p) => p.line_id === lineId);
    setOrderForm((prev) => {
      if (!poLine) return { ...prev, internal_order_line_id: "" };
      const matchedItem =
        kitProducts.find((x) => x.id === poLine.item_id) ?? kitProducts.find((x) => x.code === poLine.item_code);
      const ks = kitSpecOf({
        supply_form: poLine.supply_form,
        tube_code: poLine.tube_code,
        accessory_set: poLine.accessory_set,
        specification: `${poLine.specification ?? ""} ${poLine.description ?? ""}`,
        notes: poLine.line_notes,
      });
      const mapped = kitSpecToFactorySupplyAndTube(ks);
      const nextSupplyForm =
        mapped.supply_form ||
        poLine.supply_form ||
        (poLine.item_code?.toUpperCase().includes(".D.IC") ? "SPLIT_WITH_IC" : prev.supply_form || "NO_SPLIT_NO_IC");
      const nextTubeCode = mapped.tube_code || poLine.tube_code || prev.tube_code || "T02";
      const sfSpec = ABT_KIT_SUPPLY_FORMS[nextSupplyForm] || ABT_KIT_SUPPLY_FORMS.NO_SPLIT_NO_IC;
      const targetProdId = matchedItem?.id ?? prev.product_item_id;
      const candidateBoms = (options.effective_boms ?? []).filter((b) => b.product_item_id === targetProdId);
      const bestBom =
        candidateBoms.find((b) => (b.variant_code || "BASE") === sfSpec.variant_code) ||
        candidateBoms.find((b) => b.supply_form === nextSupplyForm) ||
        candidateBoms.find((b) => (b.variant_code || "BASE") === "BASE") ||
        candidateBoms[0];
      const remQty = Math.max(1, Number(poLine.qty_ordered || 100) - Number(poLine.qty_delivered || 0));
      const nextLotCode = buildAbtKitLotCode({
        baseLot: prev.lot_code,
        mfgDate: prev.mfg_date || vnToday(),
        seqNo: orders.length + 1,
        supplyForm: nextSupplyForm,
        tubeCode: nextTubeCode,
      });
      const specNote = hasPackagingSpec(ks) ? ` [Dạng: ${kitSpecLabel(ks)}]` : "";
      return {
        ...prev,
        internal_order_line_id: lineId,
        product_item_id: targetProdId,
        bom_id: bestBom?.id ?? prev.bom_id,
        planned_qty: String(remQty),
        qc_retention_qty:
          bestBom?.qc_retention_qty !== undefined && bestBom?.qc_retention_qty !== null
            ? String(Number(bestBom.qc_retention_qty))
            : prev.qc_retention_qty,
        supply_form: nextSupplyForm,
        tube_code: nextTubeCode,
        accessory_set: ks.accessorySet ?? "",
        order_mode: sfSpec.is_aliquoted ? "ALIQUOTED" : "STANDARD",
        lot_code: nextLotCode,
        notes: `Sản xuất theo PO ${poLine.kd_po_code} (Đơn nội bộ ${poLine.internal_order_code})${specNote}`,
      };
    });
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const sfSpec = ABT_KIT_SUPPLY_FORMS[orderForm.supply_form] || ABT_KIT_SUPPLY_FORMS.NO_SPLIT_NO_IC;
      const effectiveMode = orderForm.is_demo ? "DEMO" : sfSpec.is_aliquoted ? "ALIQUOTED" : "STANDARD";
      const res = await api<{ order: any }>("/api/factory/kit/orders", {
        method: "POST",
        idempotent: true,
        json: {
          org_unit_id: orderForm.org_unit_id || options.units[0]?.id,
          product_item_id: orderForm.product_item_id,
          bom_id: orderForm.bom_id || null,
          warehouse_id: orderForm.warehouse_id || options.warehouses[0]?.id,
          planned_qty: Number(orderForm.planned_qty),
          supply_form: orderForm.supply_form,
          tube_code: orderForm.tube_code || null,
          accessory_set: orderForm.accessory_set || null,
          order_mode: effectiveMode,
          is_aliquoted: sfSpec.is_aliquoted,
          is_demo: orderForm.is_demo,
          demo_specification: orderForm.is_demo ? orderForm.demo_specification : null,
          qc_retention_qty: orderForm.no_retention ? 0 : Number(orderForm.qc_retention_qty || 0),
          no_retention: orderForm.no_retention,
          lot_code: orderForm.lot_code.trim() || null,
          mfg_date: orderForm.mfg_date || null,
          priority: orderForm.priority,
          internal_order_line_id: orderForm.internal_order_line_id || null,
          notes: orderForm.notes || null,
        },
      });
      setOrderForm((p) => ({ ...p, lot_code: "" }));
      setShowCreateOrder(false);
      setSelectedOrderId(res.order.id);
      await loadOrders();
      await loadDetail(res.order.id);
      onRefreshOptions();
    } catch (err) {
      setError(err);
    }
  };

  const handleSplitLot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrderId) return;
    setError(null);
    try {
      await api(`/api/factory/kit/orders/${selectedOrderId}`, {
        method: "POST",
        json: {
          operation: "split_lot",
          child_lot_code: splitForm.child_lot_code.trim() || null,
          split_qty: Number(splitForm.split_qty),
          mfg_date: splitForm.mfg_date || null,
          reason: splitForm.reason || null,
        },
      });
      setSplitForm((p) => ({ ...p, child_lot_code: "" }));
      setShowSplitForm(false);
      await loadDetail(selectedOrderId);
      await loadOrders();
      onRefreshOptions();
    } catch (err) {
      setError(err);
    }
  };

  const handleIssueMaterials = async () => {
    if (!selectedOrderId) return;
    setError(null);
    try {
      await api(`/api/factory/kit/orders/${selectedOrderId}`, {
        method: "POST",
        json: { operation: "issue_materials" },
      });
      await loadDetail(selectedOrderId);
      await loadOrders();
      onRefreshOptions();
    } catch (err) {
      setError(err);
    }
  };

  const handlePrintLabel = async () => {
    if (!selectedOrderId) return;
    setError(null);
    try {
      await api(`/api/factory/kit/orders/${selectedOrderId}`, {
        method: "POST",
        json: { operation: "print_label" },
      });
      await loadDetail(selectedOrderId);
    } catch (err) {
      setError(err);
    }
  };

  /**
   * Mở cửa sổ in Phiếu Sản Xuất & Cấp Phát Nguyên Vật Liệu Theo Lô (Batch Manufacturing Worksheet - ISO 13485)
   * giúp nhân viên sản xuất theo dõi công thức định mức, lượng cần cân/pha, mã lô NVL (FEFO) và các bước công đoạn.
   */
  const printProductionWorksheet = (d: any) => {
    if (!d?.order) return;
    const o = d.order;
    const exploded: any[] = d.exploded_bom || [];
    const cons: any[] = d.consumptions || [];
    const steps: any[] = d.steps || [];
    const packs: any[] = d.packaging || [];
    const poQty = Number(o.planned_qty || 0);
    const retQty = o.no_retention ? 0 : Number(o.qc_retention_qty ?? o.retain_qty ?? 0);
    const modeLabel =
      o.order_mode === "DEMO"
        ? `Kit Demo (${o.demo_specification || "25 test"})`
        : o.order_mode === "ALIQUOTED" || o.is_aliquoted
          ? "Chia sẵn (.D.IC — 48 test)"
          : // quy cách đóng gói khai trong BOM (VD "20 mL/chai"); chỉ khi BOM để trống mới suy ra theo số test/kit
            `Quy cách chuẩn (${String(o.bom_specification || "").trim() || `${o.tests_per_kit || 50} test`})`;

    const rowsHtml = (exploded.length > 0 ? exploded : cons).map((item: any, idx: number) => {
      const matchedCons = cons.filter(
        (c: any) => c.bom_line_id === item.bom_line_id || c.item_id === (item.component_item_id ?? item.item_id)
      );
      const cands =
        d.available_lots_by_bom_line?.[item.bom_line_id] ??
        d.available_lots_by_item?.[item.component_item_id ?? item.item_id] ??
        [];
      const pref = d.preferred_lots?.[item.bom_line_id];
      const prefAllocs: any[] = Array.isArray(pref?.allocations) ? pref.allocations : [];
      const prefCand = pref?.lot_id ? cands.find((x: any) => x.lot_id === pref.lot_id) : null;
      const firstCand = cands[0] ?? null;
      const lotText =
        matchedCons.length > 0
          ? matchedCons
              .map(
                (c: any) =>
                  `<b>${c.lot_code || "Chưa gán lô"}</b> (${fmtQty(c.planned_qty)} ${c.uom || item.uom || ""})${c.expiry_date ? ` · HSD: ${fmtDate(c.expiry_date)}` : ""}${c.location_code ? ` [${c.location_code}]` : ""}${c.stock_document_code ? ` · ${c.stock_document_code}` : ""}`
              )
              .join("<br/>")
          : prefAllocs.length > 0
            ? prefAllocs
                .map((a: any) => {
                  const ca = cands.find((x: any) => x.lot_id === a.lot_id);
                  return `<b>🎯 ${a.lot_code || ca?.lot_code || "Lô"}</b>: <b>${fmtQty(a.qty)} ${a.uom || item.uom || ""}</b>${ca?.expiry_date ? ` (HSD: ${fmtDate(ca.expiry_date)})` : ""}${ca?.location_code ? ` [${ca.location_code}]` : ""}`;
                })
                .join("<br/>")
            : prefCand
              ? `<b>🎯 Chọn: ${prefCand.lot_code}</b> (HSD: ${fmtDate(prefCand.expiry_date)}) [${prefCand.location_code}]`
              : firstCand
                ? `<i>Dự kiến FEFO:</i> <b>${firstCand.lot_code}</b> (HSD: ${fmtDate(firstCand.expiry_date)}) [${firstCand.location_code}]`
                : item.lot_code
                  ? `<b>${item.lot_code}</b> (HSD: ${fmtDate(item.expiry_date)})`
                  : "<i>Theo lô FEFO tại kho</i>";
      const issuedSum = matchedCons.reduce((acc: number, c: any) => acc + Number(c.issued_qty || 0), 0);
      const reqQty = item.required_qty ?? item.planned_qty ?? 0;
      const uom = item.uom || "";
      const roleLabel = ROLE_LABELS[item.component_role] ?? item.component_role ?? "Thành phần";
      return `
        <tr>
          <td style="text-align:center">${idx + 1}</td>
          <td>Hộp ${item.box_no || 1}<br/><span style="font-size:10px;color:#475569">${roleLabel}</span></td>
          <td><b>${item.component_code ?? item.item_code}</b><br/>${item.component_name ?? item.item_name}</td>
          <td style="text-align:right;font-family:monospace">${item.unit_norm !== undefined ? `${fmtQty(item.unit_norm)} ${uom}` : "—"}</td>
          <td style="text-align:right;font-family:monospace;font-weight:700;color:#0c4a6e">${fmtQty(reqQty)} ${uom}</td>
          <td style="font-size:11px">${lotText}</td>
          <td style="text-align:right;font-family:monospace">${issuedSum > 0 ? `${fmtQty(issuedSum)} ${uom}` : o.materials_issued ? `${fmtQty(reqQty)} ${uom}` : o.status === "DRAFT" ? "Bản nháp" : "Chờ xuất"}</td>
          <td style="text-align:center">☐ Đã cân/đong</td>
          <td></td>
        </tr>`;
    }).join("");

    const stepsHtml = steps.map((s: any) => {
      const schema: any[] = Array.isArray(s.param_schema) ? s.param_schema : [];
      const vals = s.param_values || {};
      const paramStr =
        schema.length > 0
          ? schema
              .map((f: any) => {
                const v = vals[f.key];
                const range =
                  f.min !== undefined && f.min !== null && f.max !== undefined && f.max !== null
                    ? ` [${f.min}–${f.max} ${f.unit || ""}]`
                    : f.unit
                      ? ` (${f.unit})`
                      : "";
                return `• ${f.label}${range}: <b>${v !== undefined && v !== "" ? v : "................"}</b>`;
              })
              .join("<br/>")
          : "Ghi nhận hoàn thành theo SOP";
      const extraAssets: any[] = Array.isArray(s.extra_assets) ? s.extra_assets : [];
      const assetGroupLabel = s.functional_flags?.equipment_group
        ? formatEquipmentGroupLabel(s.functional_flags.equipment_group)
        : "";
      const primaryAssetHtml = s.asset_code
        ? `<b>${s.asset_code}</b> (${s.asset_name || ""})`
        : assetGroupLabel
          ? `<span style="color:#64748b">[Nhóm TB: ${assetGroupLabel}]</span>`
          : "—";
      const extraAssetHtml =
        extraAssets.length > 0
          ? `<br/><span style="font-size:10px;color:#475569">+ TB phụ: ${extraAssets
              .map((a: any) => `${a.code} (${a.name})`)
              .join(", ")}</span>`
          : "";
      return `
        <tr>
          <td style="text-align:center;font-weight:700">B${s.seq}</td>
          <td><b>${s.step_code} — ${s.step_name}</b><br/><span style="font-size:10px;color:#475569">${s.instructions || ""}</span></td>
          <td>SOP: <b>${s.sop_doc_code || "—"}</b><br/>Thiết bị: ${primaryAssetHtml}${extraAssetHtml}</td>
          <td style="font-size:11px">${paramStr}</td>
          <td>${s.assigned_to_name || s.performed_by_name || "................"}<br/><span style="font-size:10px;color:#475569">${s.status}</span></td>
          <td style="text-align:center">${s.is_qc ? `<b>IPQC GATE</b><br/>(${s.qc_gate_status || "WAITING_QC"})` : "—"}</td>
        </tr>`;
    }).join("");

    const packHtml = packs.map((pk: any, idx: number) => `
      <tr>
        <td style="text-align:center">${idx + 1}</td>
        <td>Hộp ${pk.box_no}: ${pk.box_name}</td>
        <td><b>${pk.component_name}</b> (${pk.tube_code || "Ống chuẩn"})</td>
        <td style="text-align:right;font-family:monospace"><b>${fmtQty(pk.fill_qty)} ${pk.fill_uom}</b> × ${pk.units_per_kit} ống/bộ</td>
        <td style="text-align:right;font-family:monospace;font-weight:700">${(poQty + retQty) * Number(pk.units_per_kit || 1)} ống</td>
        <td style="text-align:center">${pk.storage_temp || "-20°C"}</td>
      </tr>`).join("");

    const w = window.open("", "_blank", "width=1050,height=900");
    if (!w) {
      window.print();
      return;
    }
    writeSafePrintDocument(w, `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8"/>
  <title>Phiếu Sản Xuất ${o.code} - Lô ${o.lot_code}</title>
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    body { font-family: "Segoe UI", Arial, sans-serif; color: #0f172a; font-size: 12px; line-height: 1.4; margin: 0; padding: 16px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 12px; }
    .title { text-align: center; margin: 10px 0 14px; }
    .title h1 { font-size: 17px; margin: 0; text-transform: uppercase; letter-spacing: 0.3px; }
    .title p { font-size: 11px; color: #334155; margin: 3px 0 0; }
    .meta-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px 14px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px 12px; margin-bottom: 14px; font-size: 11.5px; }
    h2 { font-size: 13px; text-transform: uppercase; background: #e2e8f0; padding: 5px 8px; margin: 14px 0 6px; border-left: 4px solid #0284c7; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 10px; font-size: 11.5px; }
    th, td { border: 1px solid #94a3b8; padding: 5px 7px; vertical-align: top; }
    th { background: #f1f5f9; font-weight: 700; text-align: left; }
    .sign-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 22px; text-align: center; font-size: 11.5px; }
    .sign-box { border: 1px dashed #94a3b8; border-radius: 6px; padding: 8px 6px 54px; }
    .no-print { display: flex; justify-content: flex-end; gap: 8px; margin-bottom: 12px; }
    .btn { background: #0284c7; color: #fff; border: none; padding: 7px 14px; border-radius: 6px; font-weight: 700; cursor: pointer; }
    @media print { .no-print { display: none !important; } body { padding: 0; } }
  </style>
</head>
<body>
  <div class="no-print">
    <button class="btn" onclick="window.print()">🖨️ In Phiếu Sản Xuất (A4)</button>
    <button class="btn" style="background:#475569" onclick="window.close()">Đóng</button>
  </div>
  <div class="header">
    <div>
      <img src="${typeof window !== "undefined" ? window.location.origin : ""}/logo-abt.png" alt="ABT" style="height:32px;object-fit:contain;display:block;margin-bottom:3px;" />
      <div style="font-weight:800;font-size:13px;color:#0369a1">CÔNG TY TNHH GIẢI PHÁP Y SINH ABT</div>
      <div style="font-size:11px;color:#475569">Khối Kỹ Thuật & Sản Xuất Sinh Phẩm Chẩn Đoán In-Vitro (IVD) · ISO 13485:2016</div>
    </div>
    <div style="text-align:right;font-family:monospace;font-size:11px">
      <div>Mã biểu mẫu: <b>BM-SX-KIT-01 (Rev 03)</b></div>
      <div>Mã Lệnh SX: <b>${o.code}</b></div>
      <div>Ngày in: ${new Date().toLocaleString("vi-VN")}</div>
      <div style="margin-top:4px;display:flex;gap:8px;justify-content:flex-end;align-items:center;">
        ${barcode128SvgMarkup(String(o.code ?? ""), 26)}
        ${o.lot_code ? barcode128SvgMarkup(String(o.lot_code), 24) : ""}
      </div>
    </div>
  </div>
  <div class="title">
    <h1>PHIẾU SẢN XUẤT &amp; CẤP PHÁT NGUYÊN VẬT LIỆU THEO LÔ (BATCH WORKSHEET)</h1>
    <p>Tài liệu đi kèm mẻ sản xuất tại xưởng để pha chế theo định mức BOM, kiểm soát lô nguyên vật liệu FEFO và ghi nhận thông số công đoạn</p>
  </div>
  <div class="meta-grid">
    <div><b>Mã &amp; Tên sản phẩm:</b> ${o.product_code} — ${o.product_name}</div>
    <div><b>Số Lô SX (LOT):</b> <span style="font-family:monospace;font-weight:800;color:#0369a1">${o.lot_code || "—"}</span></div>
    <div><b>NSX / HSD:</b> ${fmtDate(o.mfg_date)} → <b>${fmtDate(o.expiry_date)}</b></div>
    <div><b>Quy mô mẻ (SL Kế hoạch):</b> <b>${fmtQty(poQty)} ${o.uom}</b> (+ Mẫu lưu QC: ${fmtQty(retQty)} ${o.uom})</div>
    <div><b>Chế độ sản xuất:</b> ${modeLabel}</div>
    <div><b>Đơn PO / Đơn nội bộ:</b> ${o.kd_po_code || o.internal_order_code || "Sản xuất kế hoạch"}</div>
    <div><b>Định mức BOM &amp; TCCS:</b> ${o.bom_code} (v${o.bom_version}) · ${o.tccs_code || "TCCS 01:2026/ABT"}</div>
    <div><b>Phụ trách SX / QA Giám sát:</b> ${o.team_lead_name || o.bom_responsible_person_name || "—"} / ${o.qa_assignee_name || o.bom_qc_assignee_name || "—"}</div>
    <div><b>Kho xuất NVL &amp; Trạng thái:</b> ${o.warehouse_code} (${o.materials_issued ? "ĐÃ XUẤT KHO" : o.status === "DRAFT" ? "BẢN NHÁP — CHƯA GIỮ CHỖ" : "ĐANG GIỮ CHỖ FEFO"})</div>
  </div>

  <h2>I. BẢNG CÔNG THỨC ĐỊNH MỨC (BOM) &amp; TRUY XUẤT LÔ NGUYÊN VẬT LIỆU SỬ DỤNG (FEFO)</h2>
  <table>
    <thead>
      <tr>
        <th style="width:28px;text-align:center">#</th>
        <th style="width:110px">Hộp / Vai trò</th>
        <th>Mã &amp; Tên Nguyên Vật Liệu / Bán TP</th>
        <th style="width:85px;text-align:right">Định mức/Bộ</th>
        <th style="width:105px;text-align:right">Tổng lượng cần</th>
        <th style="width:190px">Mã Lô NVL (FEFO) &amp; HSD</th>
        <th style="width:90px;text-align:right">Thực xuất</th>
        <th style="width:85px;text-align:center">Tích Cân/Pha</th>
        <th style="width:75px">Ký nháy</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml || '<tr><td colspan="9" style="text-align:center">Chưa có dòng nguyên vật liệu</td></tr>'}
    </tbody>
  </table>

  ${
    packs.length > 0
      ? `<h2>II. QUY CÁCH CHIA ỐNG THÀNH PHẦN (ALIQUOT / FILLING SPECIFICATION)</h2>
  <table>
    <thead>
      <tr>
        <th style="width:28px;text-align:center">#</th>
        <th>Hộp đóng gói</th>
        <th>Tên ống thành phần</th>
        <th style="text-align:right">Thể tích chiết × Số ống/bộ</th>
        <th style="text-align:right">Tổng số ống cần chiết</th>
        <th style="text-align:center">Bảo quản</th>
      </tr>
    </thead>
    <tbody>${packHtml}</tbody>
  </table>`
      : ""
  }

  <h2>III. LƯU ĐỒ CÔNG ĐOẠN SẢN XUẤT (ROUTING / EBR) &amp; KIỂM SOÁT CHẤT LƯỢNG XEN KẼ (IPQC)</h2>
  <table>
    <thead>
      <tr>
        <th style="width:36px;text-align:center">Bước</th>
        <th>Nội dung công đoạn &amp; Hướng dẫn</th>
        <th style="width:140px">SOP &amp; Thiết bị</th>
        <th style="width:210px">Thông số kiểm soát &amp; Kết quả</th>
        <th style="width:125px">Người thực hiện</th>
        <th style="width:95px;text-align:center">Cổng IPQC</th>
      </tr>
    </thead>
    <tbody>
      ${stepsHtml || '<tr><td colspan="6" style="text-align:center">Chưa có công đoạn</td></tr>'}
    </tbody>
  </table>

  <div class="sign-grid">
    <div class="sign-box"><b>THỦ KHO XUẤT NVL</b><br/><span style="font-size:10px;color:#475569">(Ký, ghi rõ họ tên &amp; ngày xuất)</span></div>
    <div class="sign-box"><b>TỔ TRƯỞNG / NGƯỜI PHA CHẾ</b><br/><span style="font-size:10px;color:#475569">${o.team_lead_name || o.bom_responsible_person_name || "(Ký, ghi rõ họ tên)"}</span></div>
    <div class="sign-box"><b>KIỂM SOÁT VIÊN IPQC</b><br/><span style="font-size:10px;color:#475569">${o.qa_assignee_name || o.bom_qc_assignee_name || "(Ký xác nhận thông qua)"}</span></div>
    <div class="sign-box"><b>TRƯỞNG PHÒNG SẢN XUẤT</b><br/><span style="font-size:10px;color:#475569">(Phê duyệt Hồ sơ lô BMR)</span></div>
  </div>
</body>
</html>`);
  };

  /**
   * Mở cửa sổ in Tem Nhãn Thực Tế (Nhãn Hộp Ngoài 95×65mm + Nhãn Ống Thành Phần 38×19mm)
   * với đầy đủ biểu tượng IVD / ISO 15223-1, mã vạch GS1-128 và QR DataMatrix 2D.
   */
  const printVisualStickersWindow = async (d: any) => {
    if (!d?.order) return;
    if (!d.order.label_printed_at) {
      await handlePrintLabel();
    }
    const o = d.order;
    const packs: any[] = d.packaging || [];
    const poQty = Number(o.planned_qty || 0);
    const retQty = o.no_retention ? 0 : Number(o.qc_retention_qty ?? o.retain_qty ?? 0);
    const totalKits = poQty + retQty;
    const specText =
      o.order_mode === "DEMO"
        ? `DEMO (${o.demo_specification || "25 test"})`
        : o.order_mode === "ALIQUOTED" || o.is_aliquoted
          ? "48 Tests (.D.IC Chia sẵn)"
          : String(o.bom_specification || "").trim() || `${o.tests_per_kit || 50} Tests`;
    const udiStr = `${o.udi_di ?? "(01)08936192830117"}(10)${o.lot_code}`;
    const code128Svg = buildScannableCode128Svg(udiStr);
    const qr2dSvg = buildScannableQrSvg(`UDI:${udiStr}|REF:${o.product_code}|LOT:${o.lot_code}|EXP:${o.expiry_date ?? ""}`);

    const tubeCardsHtml = packs
      .map(
        (pk: any) => `
      <div class="tube-sticker">
        <div class="tube-top">
          <span class="brand-mini">ABT® IVD</span>
          <span class="temp-badge">${pk.storage_temp || "-20°C"}</span>
        </div>
        <div class="tube-title">${pk.component_name}</div>
        <div class="tube-sub">REF: ${o.product_code} · Hộp ${pk.box_no}</div>
        <div class="tube-meta">
          <div><b>Vol:</b> ${fmtQty(pk.fill_qty)} ${pk.fill_uom}</div>
          <div><b>LOT:</b> ${o.lot_code}</div>
          <div><b>EXP:</b> ${fmtDate(o.expiry_date)}</div>
          <div><b>SL in:</b> ${totalKits * Number(pk.units_per_kit || 1)} tem</div>
        </div>
      </div>`
      )
      .join("");

    const w = window.open("", "_blank", "width=980,height=860");
    if (!w) {
      window.print();
      return;
    }
    writeSafePrintDocument(w, `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8"/>
  <title>In Tem Nhãn Lô ${o.lot_code} (${o.product_code})</title>
  <style>
    @page { margin: 10mm; }
    body { font-family: "Segoe UI", Arial, sans-serif; background: #f1f5f9; color: #0f172a; margin: 0; padding: 16px; }
    .no-print { display: flex; justify-content: space-between; align-items: center; background: #fff; padding: 10px 14px; border-radius: 8px; border: 1px solid #cbd5e1; margin-bottom: 16px; }
    .btn { background: #0284c7; color: #fff; border: none; padding: 8px 16px; border-radius: 6px; font-weight: 700; cursor: pointer; }
    .sheet-title { font-size: 13px; font-weight: 800; color: #0f172a; margin: 10px 0 8px; text-transform: uppercase; }
    .outer-sticker { width: 95mm; min-height: 65mm; background: #fff; border: 2px solid #0f172a; border-radius: 6px; padding: 3.5mm; box-sizing: border-box; box-shadow: 0 4px 12px rgba(0,0,0,0.08); margin-bottom: 14px; display: flex; flex-direction: column; justify-content: space-between; }
    .outer-hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 1.5px solid #0284c7; padding: 2px 2px 4px; color: #0f172a; font-size: 9px; font-weight: 800; }
    .outer-brand { display: flex; align-items: center; gap: 6px; }
    .outer-brand img { height: 22px; width: auto; object-fit: contain; display: block; }
    .ivd-box { border: 1.5px solid #0f172a; padding: 1px 5px; font-weight: 900; font-size: 9px; border-radius: 2px; color: #0f172a; background: #f8fafc; }
    .prod-name { font-size: 12.5px; font-weight: 800; color: #0f172a; margin: 4px 0 2px; line-height: 1.22; }
    .prod-sub { font-size: 9px; color: #334155; margin-bottom: 4px; }
    .iso-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 8px; font-size: 9.5px; border-top: 1px solid #cbd5e1; border-bottom: 1px solid #cbd5e1; padding: 4px 0; font-family: monospace; }
    .iso-sym { display: inline-block; border: 1px solid #0f172a; padding: 0 3px; font-weight: 800; font-size: 8.5px; margin-right: 4px; background: #f8fafc; }
    .barcode-row { display: flex; justify-content: space-between; align-items: center; padding-top: 4px; gap: 8px; }
    .barcode-bars { min-height: 24px; }
    .udi-txt { font-family: monospace; font-size: 8.5px; color: #0f172a; margin-top: 2px; }
    .mfr-foot { font-size: 8.5px; font-weight: 800; color: #0f172a; margin-top: 3px; padding-top: 2px; border-top: 1px solid #e2e8f0; }
    .tube-grid { display: flex; flex-wrap: wrap; gap: 10px; }
    .tube-sticker { width: 52mm; min-height: 26mm; background: #fff; border: 1.5px solid #0f172a; border-radius: 5px; padding: 2.5mm; box-sizing: border-box; font-size: 9px; }
    .tube-top { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #cbd5e1; padding-bottom: 2px; margin-bottom: 3px; }
    .brand-mini { font-weight: 800; color: #0369a1; font-size: 8.5px; }
    .temp-badge { background: #e0f2fe; color: #0369a1; border: 1px solid #7dd3fc; padding: 0 4px; border-radius: 3px; font-family: monospace; font-weight: 700; font-size: 8px; }
    .tube-title { font-weight: 800; font-size: 10.5px; color: #0f172a; }
    .tube-sub { font-size: 8px; color: #475569; margin-bottom: 3px; }
    .tube-meta { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 4px; font-family: monospace; font-size: 8.5px; }
    @media print { body { background: #fff; padding: 0; } .no-print { display: none !important; } .outer-sticker { box-shadow: none; } }
  </style>
</head>
<body>
  <div class="no-print">
    <div>
      <b>🖨️ BẢN IN TEM NHÃN THỰC TẾ — LÔ ${o.lot_code} (${o.product_code})</b>
      <div style="font-size:11px;color:#475569">Định mức in theo PO: ${totalKits} tem hộp ngoài (95×65mm) + bộ tem ống thành phần (38×19mm)</div>
    </div>
    <div style="display:flex;gap:8px">
      <button class="btn" onclick="window.print()">🖨️ Nhấn Lệnh In Tem Nhãn</button>
      <button class="btn" style="background:#475569" onclick="window.close()">Đóng</button>
    </div>
  </div>

  <div class="sheet-title">1. Mẫu Tem Nhãn Hộp Ngoài Thực Tế (Khổ chuẩn 95 × 65 mm — In ${totalKits} tem)</div>
  <div class="outer-sticker">
    <div>
      <div class="outer-hdr">
        <div class="outer-brand">
          <img src="${typeof window !== "undefined" ? window.location.origin : ""}/logo-abt.png" alt="ABT" />
          <span style="color:#0369a1;">ISO 13485:2016</span>
        </div>
        <span class="ivd-box">IVD</span>
      </div>
      <div class="prod-name">${o.product_name}</div>
      <div class="prod-sub">Tiêu chuẩn: ${o.tccs_code || "TCCS 01:2026/ABT"} · Bảo quản: ${o.bom_storage_condition || "-20°C ± 5°C"}</div>
      <div class="iso-grid">
        <div><span class="iso-sym">REF</span><b>${o.product_code}</b></div>
        <div><span class="iso-sym">LOT</span><b>${o.lot_code}</b></div>
        <div><span class="iso-sym">MFG</span>${fmtDate(o.mfg_date)}</div>
        <div><span class="iso-sym">EXP</span><b>${fmtDate(o.expiry_date)}</b></div>
        <div><span class="iso-sym">Σ</span>${specText}</div>
        <div><span class="iso-sym">🌡️</span>${o.bom_storage_condition || "-20°C"}</div>
      </div>
    </div>
    <div>
      <div class="barcode-row">
        <div style="flex:1">
          <div class="barcode-bars">${code128Svg}</div>
          <div class="udi-txt">GS1-128 UDI: ${udiStr}</div>
        </div>
        <div>
          ${qr2dSvg}
        </div>
      </div>
      <div class="mfr-foot">CÔNG TY TNHH GIẢI PHÁP Y SINH ABT</div>
    </div>
  </div>

  <div class="sheet-title">2. Bộ Tem Nhãn Từng Ống Thành Phần Thực Tế (Khổ 38 × 19 mm)</div>
  <div class="tube-grid">
    ${tubeCardsHtml || '<div style="font-size:12px;color:#475569">Chưa cấu hình danh sách ống thành phần</div>'}
  </div>
</body>
</html>`);
  };

  const handleUpdateOrderLot = async (regenerate = false) => {
    if (!selectedOrderId) return;
    setError(null);
    try {
      await api(`/api/factory/kit/orders/${selectedOrderId}`, {
        method: "POST",
        json: {
          operation: "update_lot",
          lot_code: regenerate ? null : lotEditForm.lot_code.trim() || null,
          mfg_date: lotEditForm.mfg_date || null,
          regenerate_lot_code: regenerate,
        },
      });
      await loadDetail(selectedOrderId);
      await loadOrders();
      onRefreshOptions();
    } catch (err) {
      setError(err);
    }
  };

  const handleUpdateBatchQty = async () => {
    if (!selectedOrderId || !detail?.order) return;
    const qty = Number(batchQtyDraft.trim().replace(",", "."));
    if (!Number.isFinite(qty) || qty <= 0) {
      setError(new Error("Cỡ lô (SL kế hoạch) phải là số lớn hơn 0."));
      return;
    }
    if (Math.abs(qty - Number(detail.order.planned_qty)) < 1e-9) return;
    setError(null);
    setSavingBatchQty(true);
    try {
      await api(`/api/factory/kit/orders/${selectedOrderId}`, {
        method: "POST",
        json: { operation: "update_plan", planned_qty: qty },
      });
      await loadDetail(selectedOrderId);
      await loadOrders();
    } catch (err) {
      setError(err);
    } finally {
      setSavingBatchQty(false);
    }
  };

  const handleLineClearance = async () => {
    if (!selectedOrderId) return;
    setError(null);
    try {
      await api(`/api/factory/kit/orders/${selectedOrderId}`, {
        method: "POST",
        json: {
          operation: "line_clearance",
          previous_lot_removed: true,
          previous_labels_destroyed: true,
          workstation_sanitized_uv: true,
          environmental_temp_humidity_ok: true,
          notes: "Đã kiểm tra dọn sạch dây chuyền, khử trùng UV và loại bỏ toàn bộ nhãn/ống của lô trước.",
        },
      });
      await loadDetail(selectedOrderId);
    } catch (err) {
      setError(err);
    }
  };

  const handleReconcile = async (c: any, actualQty: string, varianceReason: string) => {
    if (!selectedOrderId) return;
    setError(null);
    try {
      await api(`/api/factory/kit/orders/${selectedOrderId}`, {
        method: "POST",
        json: {
          operation: "reconcile_material",
          consumption_id: c.id,
          actual_qty: Number(actualQty),
          returned_qty: 0,
          variance_reason: varianceReason || null,
        },
      });
      await loadDetail(selectedOrderId);
    } catch (err) {
      setError(err);
    }
  };

  const [multiLotEditLineId, setMultiLotEditLineId] = useState<string | null>(null);
  const [multiLotRows, setMultiLotRows] = useState<Array<{ lot_id: string; qty: string }>>([]);
  const [savingMultiLot, setSavingMultiLot] = useState(false);

  const openMultiLotEditor = (eb: any, cands: any[]) => {
    const pref = detail?.preferred_lots?.[eb.bom_line_id];
    const existingAllocs: any[] = Array.isArray(pref?.allocations) ? pref.allocations : [];
    const reqQty = Number(eb.required_qty ?? 0);
    if (existingAllocs.length > 0) {
      setMultiLotRows(
        existingAllocs.map((a) => ({
          lot_id: String(a.lot_id || ""),
          qty: String(a.qty ?? ""),
        }))
      );
    } else if (cands.length >= 2) {
      const firstLotId = pref?.lot_id || cands[0].lot_id;
      const secondCand = cands.find((c) => c.lot_id !== firstLotId) ?? cands[1];
      const firstCand = cands.find((c) => c.lot_id === firstLotId) ?? cands[0];
      const firstAvail = Number(firstCand?.available || 0);
      const suggestFirst = firstAvail > 0 && firstAvail < reqQty ? Math.round(firstAvail * 1e4) / 1e4 : Math.round((reqQty / 2) * 1e4) / 1e4;
      const suggestSecond = Math.max(0, Math.round((reqQty - suggestFirst) * 1e4) / 1e4);
      setMultiLotRows([
        { lot_id: firstLotId, qty: suggestFirst > 0 ? String(suggestFirst) : "" },
        { lot_id: secondCand.lot_id, qty: suggestSecond > 0 ? String(suggestSecond) : "" },
      ]);
    } else if (cands.length === 1) {
      setMultiLotRows([{ lot_id: cands[0].lot_id, qty: reqQty > 0 ? String(reqQty) : "" }]);
    } else {
      setMultiLotRows([]);
    }
    setMultiLotEditLineId(eb.bom_line_id);
  };

  // Lỗi chọn / chia lô hiện ngay dưới dòng nguyên vật liệu đó: bảng dài, người dùng thường đã cuộn xa
  // khỏi vùng báo lỗi chung ở đầu bảng nên trước đây chỉ thấy ô chọn tự nhảy về "Tự động".
  const [lotLineError, setLotLineError] = useState<{ orderId: string; lineId: string; error: unknown } | null>(null);
  const lineErrorFor = (lineId: string) =>
    lotLineError && lotLineError.orderId === selectedOrderId && lotLineError.lineId === lineId ? lotLineError.error : null;

  const handleSaveMultiLotDraft = async (bomLineId: string) => {
    if (!selectedOrderId) return;
    const cleaned = multiLotRows
      .map((r) => ({
        lot_id: String(r.lot_id || "").trim(),
        qty: Number(String(r.qty || "").replace(",", ".")),
      }))
      .filter((r) => r.lot_id && Number.isFinite(r.qty) && r.qty > 0);
    if (cleaned.length === 0) {
      setLotLineError({ orderId: selectedOrderId, lineId: bomLineId, error: new Error("Vui lòng chọn ít nhất 1 lô và nhập số lượng lớn hơn 0.") });
      return;
    }
    setError(null);
    setLotLineError(null);
    setLotSwapNotice(null);
    setSavingMultiLot(true);
    try {
      const updated = await api<any>(`/api/factory/kit/orders/${selectedOrderId}`, {
        method: "POST",
        json: {
          operation: "select_draft_lot",
          bom_line_id: bomLineId,
          allocations: cleaned,
          reason: cleaned.length > 1 ? `Phân bổ thủ công ${cleaned.length} lô theo phiếu sản xuất` : "Chỉnh số lượng lô thủ công theo phiếu sản xuất",
        },
      });
      setDetail(updated);
      setMultiLotEditLineId(null);
      setMultiLotRows([]);
      setLotSwapNotice(
        `Đã lưu phân bổ ${cleaned.length} lô cho dòng nguyên vật liệu (sẽ giữ chỗ & xuất kho chính xác từng lô khi Xác nhận lệnh).`
      );
    } catch (err) {
      setLotLineError({ orderId: selectedOrderId, lineId: bomLineId, error: err });
    } finally {
      setSavingMultiLot(false);
    }
  };

  const handleSelectDraftLot = async (bomLineId: string, lotId: string, reason?: string) => {
    if (!selectedOrderId) return;
    setError(null);
    setLotLineError(null);
    setLotSwapNotice(null);
    try {
      const updated = await api<any>(`/api/factory/kit/orders/${selectedOrderId}`, {
        method: "POST",
        json: {
          operation: "select_draft_lot",
          bom_line_id: bomLineId,
          lot_id: lotId || null,
          reason: reason || null,
        },
      });
      setDetail(updated);
      setLotSwapNotice(
        lotId
          ? "Đã lưu chỉ định lô nguyên vật liệu cho bản nháp (sẽ khóa giữ chỗ đúng lô này khi Xác nhận lệnh)."
          : "Đã chuyển dòng nguyên vật liệu về chế độ Tự động phân bổ theo FEFO."
      );
    } catch (err) {
      setLotLineError({ orderId: selectedOrderId, lineId: bomLineId, error: err });
    }
  };

  const handleSwapMaterialLot = async (consumptionId: string, newLotId: string, reason: string): Promise<boolean> => {
    if (!selectedOrderId) return false;
    setError(null);
    setLotSwapNotice(null);
    try {
      const updated = await api<any>(`/api/factory/kit/orders/${selectedOrderId}`, {
        method: "POST",
        json: {
          operation: "swap_material_lot",
          consumption_id: consumptionId,
          new_lot_id: newLotId,
          reason,
        },
      });
      setDetail(updated);
      const sr = updated.swap_result;
      if (sr?.mode === "RETURN_AND_REISSUE") {
        setLotSwapNotice(
          `Đã đổi lô sau xuất kho: ${sr.old_lot_code ?? "—"} → ${sr.new_lot_code}${sr.return_document_code ? ` · Phiếu hoàn kho: ${sr.return_document_code}` : ""} · Phiếu xuất mới: ${sr.issue_document_code}`
        );
      } else if (sr) {
        setLotSwapNotice(`Đã đổi lô giữ chỗ: ${sr.old_lot_code ?? "—"} → ${sr.new_lot_code}`);
      }
      await loadOrders();
      onRefreshOptions();
      return true;
    } catch (err) {
      setError(err);
      return false;
    }
  };

  const handleCreateRework = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    try {
      const compItem = reworkCatalogItems.find((i) => i.id === rwForm.component_item_id);
      await api("/api/factory/kit/reworks", {
        method: "POST",
        idempotent: true,
        json: {
          org_unit_id: detail.order.org_unit_id,
          production_order_id: detail.order.id,
          scope: rwForm.scope,
          box_no: rwForm.scope === "PARTIAL" ? Number(rwForm.box_no) : null,
          component_item_id: rwForm.component_item_id || null,
          qty_to_rework: Number(rwForm.qty_to_rework),
          uom: rwForm.uom || compItem?.base_uom || detail.order.uom,
          warehouse_id: detail.order.warehouse_id,
          instructions: rwForm.instructions,
        },
      });
      setShowReworkForm(false);
      await loadDetail(detail.order.id);
    } catch (err) {
      setError(err);
    }
  };

  const handleAssignOperator = async (orderId: string, step: any) => {
    setError(null);
    const edit = operatorEdits[step.id] ?? {
      assigned_to_name: step.assigned_to_name ?? "",
      shift_code: step.shift_code ?? "CA_SANG",
      planned_date: step.planned_date ? String(step.planned_date).slice(0, 10) : todayVN(),
    };
    if (!edit.assigned_to_name.trim()) {
      setError(new Error("Vui lòng chọn hoặc nhập tên nhân viên phụ trách bước công đoạn trước khi lưu phân công."));
      return;
    }
    try {
      await api(`/api/factory/kit/orders/${orderId}`, {
        method: "POST",
        json: {
          operation: "assign_operator",
          step_id: step.id,
          assigned_to_name: edit.assigned_to_name,
          shift_code: edit.shift_code,
          planned_date: edit.planned_date,
        },
      });
      setEditingAssignStepId(null);
      await loadOrders();
      if (selectedOrderId === orderId) await loadDetail(orderId);
    } catch (err) {
      setError(err);
    }
  };

  const handleSaveStepAsset = async (
    orderId: string,
    stepId: string,
    assetId: string | null,
    extraAssetIds: string[]
  ) => {
    setError(null);
    setSavingStepAssetId(stepId);
    try {
      await api(`/api/factory/kit/orders/${orderId}`, {
        method: "POST",
        json: {
          operation: "select_step_asset",
          step_id: stepId,
          asset_id: assetId,
          extra_asset_ids: extraAssetIds,
        },
      });
      setStepAssetEdits((prev) => {
        if (!(stepId in prev)) return prev;
        const next = { ...prev };
        delete next[stepId];
        return next;
      });
      await loadDetail(orderId);
    } catch (err) {
      setError(err);
    } finally {
      setSavingStepAssetId((cur) => (cur === stepId ? null : cur));
    }
  };

  const handleVerifyQcGate = async (
    orderId: string,
    step: any,
    decision: "REQUEST_QC" | "PASS" | "REJECT",
    customParams?: Record<string, string>
  ) => {
    setError(null);
    const assetEdit = stepAssetEdits[step.id];
    const resolvedAssetId = assetEdit !== undefined ? assetEdit.asset_id || null : (step.asset_id ?? null);
    const resolvedExtraAssetIds =
      assetEdit !== undefined
        ? assetEdit.extra_asset_ids
        : Array.isArray(step.functional_flags?.extra_asset_ids)
          ? step.functional_flags.extra_asset_ids
          : [];
    try {
      await api(`/api/factory/kit/orders/${orderId}`, {
        method: "POST",
        json: {
          operation: "verify_qc_gate",
          step_id: step.id,
          decision,
          note: qcGateNotes[step.id] ?? step.qc_gate_note ?? "",
          param_values: customParams ?? stepParams[step.id] ?? step.param_values ?? {},
          asset_id: resolvedAssetId,
          extra_asset_ids: resolvedExtraAssetIds,
        },
      });
      setStepAssetEdits((prev) => {
        if (!(step.id in prev)) return prev;
        const next = { ...prev };
        delete next[step.id];
        return next;
      });
      await loadOrders();
      if (selectedOrderId === orderId) await loadDetail(orderId);
    } catch (err) {
      setError(err);
    }
  };

  const deletingDraftRef = useRef(false);
  const confirmDeleteDraftOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deletingDraftOrder || deletingDraftRef.current) return;
    deletingDraftRef.current = true;
    setError(null);
    setDeleteDraftError(null);
    setDeletingDraft(true);
    const targetId = deletingDraftOrder.id;
    try {
      await api(`/api/factory/kit/orders/${targetId}`, {
        method: "DELETE",
        idempotent: true,
        json: { reason: deleteDraftReason.trim() || "Xóa lệnh sản xuất bản nháp" },
      });
      setDeletingDraftOrder(null);
      setDeleteDraftError(null);
      setOrders((prev) => prev.filter((o) => o.id !== targetId));
      if (selectedOrderId === targetId) {
        setSelectedOrderId("");
        setDetail(null);
      }
      await loadOrders();
      onRefreshOptions();
    } catch (err: any) {
      // Nếu lệnh nháp đã được xóa trước đó (do nhấn đúp hoặc tab khác vừa xóa), tự động đóng modal và làm mới danh sách
      if (err?.status === 404 || err?.code === "NOT_FOUND") {
        setDeletingDraftOrder(null);
        setDeleteDraftError(null);
        setOrders((prev) => prev.filter((o) => o.id !== targetId));
        if (selectedOrderId === targetId) {
          setSelectedOrderId("");
          setDetail(null);
        }
        await loadOrders();
        onRefreshOptions();
        return;
      }
      setDeleteDraftError(err);
      setError(err);
    } finally {
      deletingDraftRef.current = false;
      setDeletingDraft(false);
    }
  };

  const activeLineSteps = dailySteps.filter((s) => !["DRAFT", "CANCELLED", "COMPLETED"].includes(s.order_status));
  const waitingQcCount = activeLineSteps.filter((s) => isStepActivelyWaitingQc(s, activeLineSteps)).length;
  const inProgressCount = activeLineSteps.filter((s) => s.status === "IN_PROGRESS" || s.status === "AWAITING_CHECK").length;

  return (
    <div className="space-y-4">
      <ErrorNote error={error} />

      {/* Thanh chuyển đổi chế độ: Điều hành Lệnh EBR vs Giám sát & Tiến độ PO Hằng ngày */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-2.5 flex flex-wrap items-center justify-between gap-2 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={viewMode === "PLAN" ? "primary" : "ghost"}
            title="Trưởng nhóm lập kế hoạch sản xuất dựa trên PO đang có, theo dõi kế hoạch, QA phụ trách và tiến độ theo từng công đoạn của quy trình"
            onClick={() => setViewMode("PLAN")}
          >
            🗓️ Kế hoạch SX theo PO &amp; Tiến độ công đoạn
          </Button>
          <Button
            variant={viewMode === "EBR" ? "primary" : "ghost"}
            title="Màn hình điều hành chi tiết từng Lệnh sản xuất, Hồ sơ lô điện tử (EBR - Electronic Batch Record), Cấp phát vật tư FEFO và In nhãn theo PO"
            onClick={() => setViewMode("EBR")}
          >
            📋 Điều hành Lệnh Sản Xuất &amp; Hồ sơ Lô (EBR) ({orders.length})
          </Button>
          <Button
            variant={viewMode === "DAILY_TRACKER" ? "primary" : "ghost"}
            title="Bảng điều độ ca sản xuất, phân công nhân viên phụ trách từng bước công đoạn và theo dõi tiến độ triển khai kế hoạch PO hằng ngày"
            onClick={() => setViewMode("DAILY_TRACKER")}
          >
            👨‍🔬 Giám sát &amp; Tiến độ PO Hằng ngày ({dailySteps.length} công đoạn)
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {waitingQcCount > 0 && (
            <span
              title="Số bước kiểm soát chất lượng bán thành phẩm xen kẽ (IPQC - In-Process Quality Control) đang chờ bộ phận QA/QC xác nhận thông qua để mở khóa bước tiếp theo"
              className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300 font-bold border border-amber-300 dark:border-amber-800"
            >
              🛡️ {waitingQcCount} bước QC xen kẽ chờ xác nhận thông qua
            </span>
          )}
          <span className="px-2.5 py-1 rounded-full bg-sky-50 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300 font-semibold border border-sky-200 dark:border-sky-800">
            ⚡ {inProgressCount} công đoạn đang chạy trên dây chuyền
          </span>
        </div>
      </div>

      {viewMode === "PLAN" && (
        <ProductionPlanView
          mode="LEAD"
          onOpenOrder={(orderId) => {
            setSelectedOrderId(orderId);
            setViewMode("EBR");
          }}
          onPlanFromPo={(lineId) => {
            prefillFromPoLine(lineId);
            setShowCreateOrder(true);
            setViewMode("EBR");
          }}
          onCreateOrder={() => {
            setShowCreateOrder(true);
            setViewMode("EBR");
          }}
          onOrderDeleted={(deletedId) => {
            if (selectedOrderId === deletedId) {
              setSelectedOrderId("");
              setDetail(null);
            }
            loadOrders();
            onRefreshOptions();
          }}
        />
      )}

      {viewMode === "DAILY_TRACKER" && (
        <DailyOperatorTrackerSection
          dailySteps={dailySteps}
          operatorOptions={deptOperatorOptions}
          kitStaffOptions={kitOnlyOperatorOptions}
          dailyShiftFilter={dailyShiftFilter}
          setDailyShiftFilter={setDailyShiftFilter}
          dailyStatusFilter={dailyStatusFilter}
          setDailyStatusFilter={setDailyStatusFilter}
          dailySearch={dailySearch}
          setDailySearch={setDailySearch}
          operatorEdits={operatorEdits}
          setOperatorEdits={setOperatorEdits}
          qcGateNotes={qcGateNotes}
          setQcGateNotes={setQcGateNotes}
          onAssignOperator={handleAssignOperator}
          onReloadOrders={loadOrders}
          onVerifyQcGate={handleVerifyQcGate}
          onOpenOrderEbr={(orderId) => {
            setSelectedOrderId(orderId);
            setViewMode("EBR");
          }}
        />
      )}

      {viewMode === "EBR" && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className={detail ? "lg:col-span-4 space-y-4" : "lg:col-span-12 space-y-4"}>
          <Card
            title={`Danh sách Lệnh sản xuất (${orders.length})`}
            actions={
              <Button onClick={() => setShowCreateOrder((v) => !v)}>
                {showCreateOrder ? "Đóng form" : "+ Phát hành Lệnh sản xuất Kit"}
              </Button>
            }
          >
            {showCreateOrder && (
              <form
                onSubmit={handleCreateOrder}
                className="mb-4 p-3.5 rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/40 dark:bg-sky-950/20 space-y-3"
              >
                <div className="flex items-center justify-between border-b border-sky-200/70 dark:border-sky-900/50 pb-2">
                  <div className="text-xs font-bold text-sky-900 dark:text-sky-300">
                    Phát hành Lệnh sản xuất Kit mới
                  </div>
                  <Button type="button" variant="ghost" onClick={() => setShowCreateOrder(false)}>
                    Hủy
                  </Button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <Field label="Phòng Sản xuất Kit">
                    <select
                      className={inputClass}
                      value={orderForm.org_unit_id}
                      onChange={(e) => setOrderForm({ ...orderForm, org_unit_id: e.target.value })}
                      required
                    >
                      <option value="">-- Chọn đơn vị --</option>
                      {options.units.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.code} — {u.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Kho xuất VT & nhập TP">
                    <select
                      className={inputClass}
                      value={orderForm.warehouse_id}
                      onChange={(e) => setOrderForm({ ...orderForm, warehouse_id: e.target.value })}
                      required
                    >
                      <option value="">-- Chọn kho --</option>
                      {options.warehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.code} — {w.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                {(() => {
                  const selProd = kitProducts.find((x) => x.id === orderForm.product_item_id);
                  if (!selProd || !isExtractionAccessoryProduct(selProd.code)) return null;
                  const accSel = orderForm.accessory_set ? findAccessorySet(orderForm.accessory_set) : null;
                  return (
                    <Field label="Mã phụ Kit tách chiết máy — quyết định vật tư cấp kèm (đĩa, tube strip, tipcomb...) sẽ tự trừ kho khi xác nhận lệnh">
                      <select
                        className={inputClass}
                        value={orderForm.accessory_set}
                        onChange={(e) => setOrderForm({ ...orderForm, accessory_set: e.target.value })}
                      >
                        <option value="">-- Chọn mã phụ (nên chọn theo SO) --</option>
                        {accessorySetsForProduct(selProd.code).map((s) => (
                          <option key={s.key} value={s.key}>
                            {`${s.variant} (${s.group}) · ${s.items.map((i) => `${i.name} (${i.code})`).join(" + ")}`}
                          </option>
                        ))}
                      </select>
                      {accSel ? null : (
                        <div className="mt-1 text-[11px] font-semibold text-rose-600">⚠ Chưa chọn mã phụ: lệnh sẽ không cấp kèm / trừ kho vật tư phụ.</div>
                      )}
                    </Field>
                  );
                })()}
                <Field label="Liên kết Đơn nội bộ (PO Kinh doanh) — Tự động nạp Mã Kit, Dạng cung cấp, Tube PCR & Số Lô">
                  <select
                    className={inputClass}
                    value={orderForm.internal_order_line_id}
                    onChange={(e) => prefillFromPoLine(e.target.value)}
                  >
                    <option value="">-- Lệnh sản xuất độc lập (Hoặc chọn PO Kinh doanh bên dưới) --</option>
                    {(options.po_lines ?? []).map((p) => {
                      const ks = kitSpecOf({
                        supply_form: p.supply_form,
                        tube_code: p.tube_code,
                        specification: `${p.specification ?? ""} ${p.description ?? ""}`,
                        notes: p.line_notes,
                      });
                      const specStr = hasPackagingSpec(ks) ? ` [${kitSpecLabel(ks)}]` : "";
                      return (
                        <option key={p.line_id} value={p.line_id}>
                          {p.kd_po_code} ({p.internal_order_code}) — {p.item_code}: Cần {p.qty_ordered} {p.uom}{specStr}
                        </option>
                      );
                    })}
                  </select>
                </Field>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <Field label="Mã Chính Thành phẩm Kit / Bán TP (Xuất kho & Giao hàng) *">
                    <select
                      className={inputClass}
                      value={orderForm.product_item_id}
                      onChange={(e) => {
                        const nextProdId = e.target.value;
                        const it = kitProducts.find((x) => x.id === nextProdId);
                        const matchingBoms = (options.effective_boms ?? []).filter((b) => b.product_item_id === nextProdId);
                        const defaultBom = matchingBoms[0];
                        const nextSupplyForm = defaultBom?.supply_form || orderForm.supply_form || "NO_SPLIT_NO_IC";
                        const sf = ABT_KIT_SUPPLY_FORMS[nextSupplyForm] || ABT_KIT_SUPPLY_FORMS.NO_SPLIT_NO_IC;
                        const isSemi = it?.item_type === "SEMI_FINISHED";
                        setOrderForm({
                          ...orderForm,
                          product_item_id: nextProdId,
                          bom_id: defaultBom?.id ?? "",
                          qc_retention_qty:
                            defaultBom?.qc_retention_qty !== undefined && defaultBom?.qc_retention_qty !== null
                              ? String(Number(defaultBom.qc_retention_qty))
                              : orderForm.qc_retention_qty,
                          supply_form: nextSupplyForm,
                          tube_code: isSemi ? "" : orderForm.tube_code || "T02",
                          order_mode: orderForm.is_demo ? "DEMO" : sf.is_aliquoted ? "ALIQUOTED" : "STANDARD",
                        });
                      }}
                      required
                    >
                      <option value="">-- Chọn Mã chính (Master SKU) --</option>
                      {kitProducts.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.code} — {i.name} ({i.base_uom})
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Công thức BOM theo mã con (Sub-Formula EFFECTIVE)">
                    <select
                      className={inputClass}
                      value={orderForm.bom_id}
                      onChange={(e) => {
                        const nextBomId = e.target.value;
                        const chosenBom = (options.effective_boms ?? []).find((b) => b.id === nextBomId);
                        const nextSf = chosenBom?.supply_form || orderForm.supply_form;
                        const sf = ABT_KIT_SUPPLY_FORMS[nextSf] || ABT_KIT_SUPPLY_FORMS.NO_SPLIT_NO_IC;
                        setOrderForm({
                          ...orderForm,
                          bom_id: nextBomId,
                          qc_retention_qty:
                            chosenBom?.qc_retention_qty !== undefined && chosenBom?.qc_retention_qty !== null
                              ? String(Number(chosenBom.qc_retention_qty))
                              : orderForm.qc_retention_qty,
                          supply_form: nextSf,
                          order_mode: orderForm.is_demo ? "DEMO" : sf.is_aliquoted ? "ALIQUOTED" : "STANDARD",
                        });
                      }}
                    >
                      <option value="">-- Tự động chọn BOM khớp Dạng cung cấp --</option>
                      {(options.effective_boms ?? [])
                        .filter((b) => !orderForm.product_item_id || b.product_item_id === orderForm.product_item_id)
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            [{b.variant_code || "BASE"}] {b.code} (v{b.bom_version}) — {b.name}
                          </option>
                        ))}
                    </select>
                  </Field>
                </div>

                {(() => {
                  const selectedProd = kitProducts.find((x) => x.id === orderForm.product_item_id);
                  const matchingBoms = (options.effective_boms ?? []).filter(
                    (b) => b.product_item_id === orderForm.product_item_id
                  );
                  const activeBom =
                    matchingBoms.find((b) => b.id === orderForm.bom_id) || matchingBoms[0];
                  const isPcrKit =
                    selectedProd?.item_type !== "SEMI_FINISHED" &&
                    activeBom?.bom_type !== "semi_finished" &&
                    (activeBom?.bom_category || "PCR Kit") === "PCR Kit" &&
                    !isNonQpcrKitCode(selectedProd?.code);

                  if (!isPcrKit) {
                    const yymm = (orderForm.mfg_date || vnToday()).replace(/\D/g, "").slice(2, 6) || "2611";
                    const accVariant = orderForm.accessory_set
                      ? findAccessorySet(orderForm.accessory_set)?.variant || null
                      : null;
                    const nonPcrSampleLot = buildAbtKitLotCode({
                      baseLot: `B${yymm}001`,
                      isPcrKit: false,
                      accessoryVariant: accVariant,
                      isDemo: orderForm.is_demo,
                      demoSpecification: orderForm.demo_specification,
                    });
                    return (
                      <div className="p-3 rounded-xl border border-teal-300 dark:border-teal-800/70 bg-teal-50/50 dark:bg-teal-950/25 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-extrabold text-teal-900 dark:text-teal-300 uppercase">
                            🧪 Nhóm Kit Tách Chiết / Bán Thành Phẩm (Nổ BOM theo công thức chuẩn — Không áp dụng hậu tố Tube PCR)
                          </span>
                          <label className="flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={orderForm.is_demo}
                              onChange={(e) => {
                                const isDemo = e.target.checked;
                                setOrderForm({
                                  ...orderForm,
                                  is_demo: isDemo,
                                  tube_code: "",
                                  order_mode: isDemo ? "DEMO" : "STANDARD",
                                });
                              }}
                            />
                            🧪 Sản xuất Kit Demo (Giảm nguyên liệu theo tỉ lệ, giữ nguyên chai chứa / vỏ hộp)
                          </label>
                        </div>
                        {(orderForm.is_demo || accVariant) && (
                          <div className="p-2 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-teal-200 dark:border-teal-900/60 text-[11px] flex flex-wrap items-center justify-between gap-2">
                            <div className="text-slate-600 dark:text-slate-300">
                              📌 Cấu trúc Số Lô tự sinh: Mã lô gốc
                              {accVariant ? <> + Mã phụ <b>.{accVariant}</b></> : null}
                              {orderForm.is_demo ? <> + Hậu tố Demo theo quy cách (<b>.{nonPcrSampleLot.split(".").pop()}</b>)</> : null}
                            </div>
                            <div className="text-right">
                              <span className="text-[10px] uppercase text-slate-500 font-bold mr-1.5">Mẫu Lot tự sinh:</span>
                              <span className="font-mono font-extrabold text-sm text-teal-700 dark:text-teal-300">{nonPcrSampleLot}</span>
                            </div>
                          </div>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {orderForm.is_demo && (
                            <Field label="Quy cách đóng gói Kit Demo (Giảm nguyên liệu theo tỉ lệ)">
                              <select
                                className={inputClass}
                                value={orderForm.demo_specification}
                                onChange={(e) => setOrderForm({ ...orderForm, demo_specification: e.target.value })}
                              >
                                <option value="25 test">25 test — Hậu tố .DM25 (1/2 bộ chuẩn 50T, giữ nguyên chai chứa)</option>
                                <option value="1/2 bộ">1/2 bộ — Hậu tố .DM (50% hóa chất, giữ nguyên 1 bộ chai chứa &amp; vỏ hộp)</option>
                                <option value="10 test">10 test — Hậu tố .DM10 (Demo nhỏ, giữ nguyên chai chứa &amp; vỏ hộp)</option>
                              </select>
                            </Field>
                          )}
                          <Field label="Mẫu lưu QC (Bộ/ĐVT)">
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                step="any"
                                disabled={orderForm.no_retention}
                                className={inputClass}
                                value={orderForm.qc_retention_qty}
                                onChange={(e) => setOrderForm({ ...orderForm, qc_retention_qty: e.target.value })}
                              />
                              <label className="flex items-center gap-1 text-[11px] whitespace-nowrap text-stone-600 dark:text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={orderForm.no_retention}
                                  onChange={(e) => setOrderForm({ ...orderForm, no_retention: e.target.checked })}
                                />
                                Không lưu
                              </label>
                            </div>
                          </Field>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div className="p-3 rounded-xl border border-indigo-300 dark:border-indigo-800/70 bg-indigo-50/60 dark:bg-indigo-950/25 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="text-[11px] font-extrabold text-indigo-900 dark:text-indigo-300 uppercase">
                          🧬 Phân Loại: KIT PCR — Quy Cách Cung Cấp &amp; Mã Nhận Diện Lô Chuẩn ABT (Chung 1 Mã Chính — Phân Biệt Qua Lot)
                        </span>
                        <label className="flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={orderForm.is_demo}
                            onChange={(e) => {
                              const isDemo = e.target.checked;
                              const sf = ABT_KIT_SUPPLY_FORMS[orderForm.supply_form] || ABT_KIT_SUPPLY_FORMS.NO_SPLIT_NO_IC;
                              setOrderForm({
                                ...orderForm,
                                is_demo: isDemo,
                                order_mode: isDemo ? "DEMO" : sf.is_aliquoted ? "ALIQUOTED" : "STANDARD",
                              });
                            }}
                          />
                          🧪 Sản xuất Kit Demo (Giảm Mix theo tỉ lệ, giữ nguyên chai/vỏ hộp)
                        </label>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <Field label="1. Dạng cung cấp Kit PCR (4 dạng chuẩn ABT)">
                          <select
                            className={inputClass}
                            value={orderForm.supply_form}
                            onChange={(e) => {
                              const sfKey = e.target.value;
                              const sf = ABT_KIT_SUPPLY_FORMS[sfKey] || ABT_KIT_SUPPLY_FORMS.NO_SPLIT_NO_IC;
                              const matchedBom = (options.effective_boms ?? []).find(
                                (b) => b.product_item_id === orderForm.product_item_id && b.supply_form === sfKey
                              );
                              setOrderForm({
                                ...orderForm,
                                supply_form: sfKey,
                                bom_id: matchedBom ? matchedBom.id : orderForm.bom_id,
                                qc_retention_qty:
                                  matchedBom?.qc_retention_qty !== undefined && matchedBom?.qc_retention_qty !== null
                                    ? String(Number(matchedBom.qc_retention_qty))
                                    : orderForm.qc_retention_qty,
                                order_mode: orderForm.is_demo ? "DEMO" : sf.is_aliquoted ? "ALIQUOTED" : "STANDARD",
                              });
                            }}
                          >
                            {Object.values(ABT_KIT_SUPPLY_FORMS)
                              .filter((sf) => !sf.is_rp || isRpCapableKitCode(selectedProd?.code) || orderForm.supply_form === sf.key)
                              .map((sf) => {
                                const bomTests = Number(activeBom?.tests_per_kit || 0);
                                const effMixTests = bomTests > 0 && bomTests < 50 ? bomTests : sf.mix_tests_per_kit;
                                const bomTube = Number(activeBom?.pcr_tube_qty || 0);
                                const bomAliqTube = Number(activeBom?.pcr_tube_qty_aliquoted || 0);
                                const bomIsSplit = ["C", "C.IC", "C.RP"].includes(
                                  String(activeBom?.variant_code || "BASE").toUpperCase()
                                );
                                const effTubes =
                                  sf.is_aliquoted && bomAliqTube > 0
                                    ? bomAliqTube
                                    : bomTube > 1
                                      ? sf.is_aliquoted === bomIsSplit
                                        ? bomTube
                                        : sf.is_aliquoted
                                          ? Math.max(8, Math.ceil(((bomTube * 64) / 80) / 8) * 8)
                                          : Math.max(8, Math.ceil(((bomTube * 80) / 64) / 8) * 8)
                                      : bomTests > 0 && bomTests < 50
                                        ? Math.max(8, Math.ceil(((sf.pcr_tubes_per_kit * bomTests) / 50) / 8) * 8)
                                        : sf.pcr_tubes_per_kit;
                                return (
                                  <option key={sf.key} value={sf.key}>
                                    {sf.label} ({effMixTests}T Mix + {effTubes} tube PCR)
                                  </option>
                                );
                              })}
                          </select>
                        </Field>
                        <Field label="2. Mã nhận diện Tube / Strip PCR cấp kèm (8 loại chuẩn)">
                          <select
                            className={`${inputClass} font-mono`}
                            value={orderForm.tube_code}
                            onChange={(e) => setOrderForm({ ...orderForm, tube_code: e.target.value })}
                          >
                            <option value="">-- Không kèm mã Tube trên Lot --</option>
                            {ABT_TUBE_STRIP_CATALOG.map((tb) => (
                              <option key={tb.code} value={tb.code}>
                                {tb.code} — {tb.name} ({tb.note})
                              </option>
                            ))}
                          </select>
                        </Field>
                      </div>

                      {(() => {
                        const sf = ABT_KIT_SUPPLY_FORMS[orderForm.supply_form] || ABT_KIT_SUPPLY_FORMS.NO_SPLIT_NO_IC;
                        const bomTests = Number(activeBom?.tests_per_kit || 0);
                        const effMixTests = bomTests > 0 && bomTests < 50 ? bomTests : sf.mix_tests_per_kit;
                        const bomTube = Number(activeBom?.pcr_tube_qty || 0);
                        const bomAliqTube = Number(activeBom?.pcr_tube_qty_aliquoted || 0);
                        const bomIsSplit = ["C", "C.IC", "C.RP"].includes(
                          String(activeBom?.variant_code || "BASE").toUpperCase()
                        );
                        const effTubes =
                          sf.is_aliquoted && bomAliqTube > 0
                            ? bomAliqTube
                            : bomTube > 1
                              ? sf.is_aliquoted === bomIsSplit
                                ? bomTube
                                : sf.is_aliquoted
                                  ? Math.max(8, Math.ceil(((bomTube * 64) / 80) / 8) * 8)
                                  : Math.max(8, Math.ceil(((bomTube * 80) / 64) / 8) * 8)
                              : bomTests > 0 && bomTests < 50
                                ? Math.max(8, Math.ceil(((sf.pcr_tubes_per_kit * bomTests) / 50) / 8) * 8)
                                : sf.pcr_tubes_per_kit;
                        const tb = ABT_TUBE_STRIP_CATALOG.find((t) => t.code === orderForm.tube_code);
                        const yymm = (orderForm.mfg_date || vnToday()).replace(/\D/g, "").slice(2, 6) || "2611";
                        const sampleLot = buildAbtKitLotCode({
                          baseLot: `B${yymm}001`,
                          supplyForm: orderForm.supply_form,
                          tubeCode: orderForm.tube_code,
                          isDemo: orderForm.is_demo,
                          demoSpecification: orderForm.demo_specification,
                        });
                        return (
                          <div className="p-2 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-indigo-200 dark:border-indigo-900/60 text-[11px] flex flex-wrap items-center justify-between gap-2">
                            <div className="space-y-0.5">
                              <div className="font-bold text-slate-800 dark:text-slate-100">
                                📌 Quy tắc nổ BOM tự động: <span className="text-indigo-700 dark:text-indigo-300">{sf.description}</span>
                              </div>
                              <div className="text-slate-600 dark:text-slate-400">
                                • Định mức Mix: <b>{effMixTests} test/kit</b> · Số lượng Tube PCR cấp kèm:{" "}
                                <b>
                                  {effTubes} tube ({tb ? `${tb.code} — ${tb.name} [${tb.note}]` : "Không kèm tube"})
                                </b>{" "}
                                · Ống IC rời: <b>{sf.include_ic_tube ? "Có cấp kèm" : "Không kèm (Đã pha sẵn trong Mix)"}</b> · Tube 1.5mL chứa Mix:{" "}
                                <b>{sf.include_mix_1_5ml_tubes ? "Có cấp kèm" : "Không kèm (Chia sẵn vào tube PCR)"}</b>
                              </div>
                            </div>
                            <div className="text-right">
                              <div className="text-[10px] uppercase text-slate-500 font-bold">Mẫu Lot tự sinh:</div>
                              <div className="font-mono font-extrabold text-sm text-sky-700 dark:text-sky-300">{sampleLot}</div>
                            </div>
                          </div>
                        );
                      })()}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {orderForm.is_demo && (
                          <Field label="Quy cách đóng gói Kit Demo (Giảm nguyên liệu theo tỉ lệ)">
                            <select
                              className={inputClass}
                              value={orderForm.demo_specification}
                              onChange={(e) => setOrderForm({ ...orderForm, demo_specification: e.target.value })}
                            >
                              <option value="25 test">25 test — Hậu tố .DM25 (1 ống CTT1.5 + 32 cái Tube PCR, giữ nguyên vỏ hộp)</option>
                              <option value="24 test">24 test — Hậu tố .DM24 (1/2 bộ chia sẵn · 32 cái Tube PCR, giữ nguyên vỏ hộp)</option>
                              <option value="1/2 bộ">1/2 bộ — Hậu tố .DM (50% Mix, giữ nguyên vỏ hộp)</option>
                              <option value="10 test">10 test — Hậu tố .DM10 (1 ống CTT1.5 + 16 cái Tube PCR, giữ nguyên vỏ hộp)</option>
                            </select>
                          </Field>
                        )}
                        <Field label="Mẫu lưu QC (Bộ/ĐVT)">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              step="any"
                              disabled={orderForm.no_retention}
                              className={inputClass}
                              value={orderForm.qc_retention_qty}
                              onChange={(e) => setOrderForm({ ...orderForm, qc_retention_qty: e.target.value })}
                            />
                            <label className="flex items-center gap-1 text-[11px] whitespace-nowrap text-stone-600 dark:text-slate-300">
                              <input
                                type="checkbox"
                                checked={orderForm.no_retention}
                                onChange={(e) => setOrderForm({ ...orderForm, no_retention: e.target.checked })}
                              />
                              Không lưu
                            </label>
                          </div>
                        </Field>
                      </div>
                    </div>
                  );
                })()}

                <Field label="Số Lô thành phẩm (Lot No.) — Gõ trực tiếp (VD: B2611001.C.IC.T02) hệ thống tự nhận diện quy cách & nổ BOM, hoặc để trống hệ thống tự cấp">
                  <input
                    className={`${inputClass} font-mono font-bold`}
                    placeholder="VD: B2611001.C.IC.T02 hoặc B2611001.IC.S01 (Để trống hệ thống tự cấp theo lựa chọn trên)"
                    value={orderForm.lot_code}
                    onChange={(e) => {
                      const typedLot = e.target.value;
                      const parsed = parseAbtKitLotCode(typedLot);
                      if (parsed.isAbtStructuredLot) {
                        const nextSf = parsed.supplyForm?.key || orderForm.supply_form;
                        const sfSpec = ABT_KIT_SUPPLY_FORMS[nextSf] || ABT_KIT_SUPPLY_FORMS.NO_SPLIT_NO_IC;
                        const matchedBom = (options.effective_boms ?? []).find(
                          (b) => b.product_item_id === orderForm.product_item_id && b.supply_form === nextSf
                        );
                        const nextIsDemo = parsed.isDemo ? true : orderForm.is_demo;
                        setOrderForm({
                          ...orderForm,
                          lot_code: typedLot,
                          supply_form: nextSf,
                          tube_code: parsed.tubeSpec ? parsed.tubeSpec.code : orderForm.tube_code,
                          bom_id: matchedBom ? matchedBom.id : orderForm.bom_id,
                          is_demo: nextIsDemo,
                          demo_specification: parsed.demoSpec || orderForm.demo_specification,
                          order_mode: nextIsDemo ? "DEMO" : sfSpec.is_aliquoted ? "ALIQUOTED" : "STANDARD",
                        });
                      } else {
                        setOrderForm({ ...orderForm, lot_code: typedLot });
                      }
                    }}
                  />
                </Field>
                <div className="grid grid-cols-3 gap-2">
                  <Field label="SL kế hoạch">
                    <input
                      type="number"
                      step="any"
                      className={inputClass}
                      value={orderForm.planned_qty}
                      onChange={(e) => setOrderForm({ ...orderForm, planned_qty: e.target.value })}
                      required
                    />
                  </Field>
                  <Field label="Ngày SX">
                    <input
                      type="date"
                      className={inputClass}
                      value={orderForm.mfg_date}
                      onChange={(e) => setOrderForm({ ...orderForm, mfg_date: e.target.value })}
                      required
                    />
                  </Field>
                  <Field label="Ưu tiên">
                    <select
                      className={inputClass}
                      value={orderForm.priority}
                      onChange={(e) => setOrderForm({ ...orderForm, priority: e.target.value })}
                    >
                      <option value="LOW">Thấp</option>
                      <option value="NORMAL">Thường</option>
                      <option value="HIGH">Cao</option>
                      <option value="URGENT">Khẩn</option>
                    </select>
                  </Field>
                </div>
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="ghost" onClick={() => setShowCreateOrder(false)}>
                    Hủy
                  </Button>
                  <Button type="submit">Tạo lệnh sản xuất &amp; Cấp Số Lô Chuẩn ABT</Button>
                </div>
              </form>
            )}

            {orders.length > 0 && (
              <div className="mb-3 flex items-center gap-2">
                <input
                  type="search"
                  className={`${inputClass} text-xs`}
                  placeholder="🔍 Tìm mã lệnh, mã / tên sản phẩm, số lô… (VD: SQV-106, MO2612-0070, PRRSV)"
                  value={orderSearch}
                  onChange={(e) => {
                    setOrderSearch(e.target.value);
                    setOrdersPage(1);
                  }}
                />
                {orderSearch.trim() && (
                  <span className="text-[11px] text-slate-500 whitespace-nowrap">
                    {filteredOrders.length}/{orders.length} lệnh
                  </span>
                )}
              </div>
            )}
            {orders.length === 0 ? (
              <Empty>Chưa có lệnh sản xuất Kit nào. Bấm &ldquo;+ Phát hành Lệnh sản xuất Kit&rdquo; ở góc phải để tạo mới.</Empty>
            ) : filteredOrders.length === 0 ? (
              <Empty>Không có lệnh sản xuất nào khớp &ldquo;{orderSearch.trim()}&rdquo;.</Empty>
            ) : (() => {
              const totalOrderPages = Math.max(1, Math.ceil(filteredOrders.length / ORDERS_PAGE_SIZE));
              const safeOrdersPage = Math.min(ordersPage, totalOrderPages);
              const pagedOrders = filteredOrders.slice(
                (safeOrdersPage - 1) * ORDERS_PAGE_SIZE,
                safeOrdersPage * ORDERS_PAGE_SIZE
              );
              return (
              <>
              <Table head={["Mã lệnh", "Mã Chính & Số Lô Phân Biệt Quy Cách", "Tiến độ EBR", "Trạng thái"]}>
                {pagedOrders.map((o) => {
                  const decoded = parseAbtKitLotCode(o.lot_code);
                  return (
                    <tr
                      key={o.id}
                      onClick={() => setSelectedOrderId(o.id)}
                      className={`cursor-pointer hover:bg-amber-50/60 dark:hover:bg-slate-800/60 ${selectedOrderId === o.id ? "bg-amber-50 dark:bg-sky-950/30" : ""}`}
                    >
                      <td className="px-3 py-2 font-mono text-xs font-semibold text-sky-700 dark:text-sky-400">
                        <div>{o.code}</div>
                        {o.bom_variant_code && (
                          <span className="inline-block mt-0.5 px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-[10px]">
                            BOM: {o.bom_variant_code}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        <div className="font-bold text-stone-800 dark:text-slate-100">
                          <span className="font-mono">{o.product_code}</span>
                          {o.product_name ? <span className="font-medium"> — {o.product_name}</span> : null}{" "}
                          <span className="font-semibold text-slate-600 dark:text-slate-300">({fmtQty(o.planned_qty)} {o.uom})</span>
                        </div>
                        <div className="text-sky-700 dark:text-sky-400 font-mono font-bold">
                          {o.lot_code ? `LOT: ${o.lot_code}` : "Chưa cấp lô"}
                          {o.expiry_date ? ` · HSD: ${fmtDate(o.expiry_date)}` : ""}
                        </div>
                        {o.lot_code && (
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1">
                            <span>
                              🧬{" "}
                              {!isNonQpcrKitCode(o.product_code) && decoded.supplyForm
                                ? decoded.supplyForm.short_label
                                : decoded.accessoryVariant
                                  ? `Mã phụ ${decoded.accessoryVariant}`
                                  : "Chuẩn"}
                              {!isNonQpcrKitCode(o.product_code) && decoded.tubeSpec
                                ? ` · Tube ${decoded.tubeSpec.code} (${decoded.tubeSpec.name})`
                                : ""}
                            </span>
                            {(o.is_demo || o.order_mode === "DEMO" || decoded.isDemo) && (
                              <span className="px-1.5 py-0.2 rounded bg-amber-500/20 border border-amber-500/40 text-amber-800 dark:text-amber-300 font-bold">
                                🧪 DEMO ({o.demo_specification || decoded.demoSpec || "25 test"})
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {o.done_steps}/{o.total_steps} bước
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <StatusBadge status={o.status} />
                          {canDeleteOrder && o.status === "DRAFT" && (
                            <Button
                              variant="ghost"
                              className="!px-2 !py-0.5 !text-[11px] text-rose-600 dark:text-rose-400"
                              title="Xóa Lệnh sản xuất bản nháp"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setDeletingDraftOrder(o);
                                setDeleteDraftReason("");
                                setDeleteDraftError(null);
                              }}
                            >
                              🗑️ Xóa
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </Table>
              <Pager page={safeOrdersPage} pageSize={ORDERS_PAGE_SIZE} total={filteredOrders.length} onPage={setOrdersPage} />
              </>
              );
            })()}
          </Card>
        </div>

        {detail && (
          <div className="lg:col-span-8 space-y-4">
            <Card
              title={`Lệnh ${detail.order.code} — Mã chính: ${detail.order.product_code} (${detail.order.product_name})`}
              actions={
                <div className="flex items-center gap-2">
                  <StatusBadge status={detail.order.status} />
                  {canDeleteOrder && detail.order.status === "DRAFT" && (
                    <Button
                      variant="ghost"
                      className="text-rose-600 dark:text-rose-400"
                      title="Xóa Lệnh sản xuất đang ở trạng thái Bản nháp"
                      onClick={() => {
                        setDeletingDraftOrder(detail.order);
                        setDeleteDraftReason("");
                        setDeleteDraftError(null);
                      }}
                    >
                      🗑️ Xóa lệnh nháp
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setSelectedOrderId("");
                      setDetail(null);
                    }}
                  >
                    Đóng chi tiết
                  </Button>
                </div>
              }
            >
                {/* Giải mã trực quan Số Lô chuẩn ABT (Lot Decoder Banner) */}
                {detail.order.lot_code &&
                  !isNonQpcrKitCode(detail.order.product_code) &&
                  (detail.order.bom_category ?? "PCR Kit") === "PCR Kit" &&
                  detail.order.bom_type !== "semi_finished" &&
                  detail.order.product_type !== "SEMI_FINISHED" &&
                  (() => {
                  const decoded = parseAbtKitLotCode(detail.order.lot_code);
                  const sfSpec =
                    (detail.order.supply_form && ABT_KIT_SUPPLY_FORMS[detail.order.supply_form]) ||
                    decoded.supplyForm ||
                    ABT_KIT_SUPPLY_FORMS.NO_SPLIT_NO_IC;
                  const tubeSpec =
                    ABT_TUBE_STRIP_CATALOG.find((t) => t.code === detail.order.tube_code) ||
                    decoded.tubeSpec;
                  return (
                    <div className="mb-3 p-2.5 rounded-xl border border-indigo-300 dark:border-indigo-800/70 bg-indigo-50/70 dark:bg-indigo-950/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="space-y-0.5">
                        <div className="font-bold text-indigo-950 dark:text-indigo-200 flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded bg-indigo-600 text-white font-mono text-[11px]">
                            LOT: {detail.order.lot_code}
                          </span>
                          <span>➔ {sfSpec.label}</span>
                          {tubeSpec && (
                            <span className="px-2 py-0.5 rounded bg-sky-500/20 border border-sky-500/40 text-sky-800 dark:text-sky-200 font-mono text-[11px]">
                              Tube: {tubeSpec.code} — {tubeSpec.name} ({tubeSpec.note})
                            </span>
                          )}
                          {(detail.order.is_demo || detail.order.order_mode === "DEMO" || decoded.isDemo) && (
                            <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-800 dark:text-amber-200 font-bold text-[11px]">
                              🧪 Hàng Demo ({detail.order.demo_specification || decoded.demoSpec || "25 test"})
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300">
                          📦 Xuất kho &amp; Giao hàng theo <b>Mã chính {detail.order.product_code}</b> · Công thức BOM con:{" "}
                          <b className="font-mono">{detail.order.bom_code} [{detail.order.bom_variant_code || "BASE"}]</b> · Định mức Mix:{" "}
                          <b>{detail.order.mix_tests_per_kit || sfSpec.mix_tests_per_kit} test/kit</b> · Tube PCR cấp kèm:{" "}
                          <b>{detail.order.pcr_tubes_per_kit || sfSpec.pcr_tubes_per_kit} tube/kit</b>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {detail.accessories && (
                  <div className="p-3 rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/60 dark:bg-teal-950/30 space-y-2">
                    <div className="text-xs font-extrabold text-teal-900 dark:text-teal-200 uppercase">
                      🧪 Mã phụ {detail.accessories.variant} ({detail.accessories.group}) — Vật tư cấp kèm kit tách chiết máy
                    </div>
                    <table className="w-full text-[11px]">
                      <thead>
                        <tr className="text-left text-slate-500">
                          <th className="py-1">Mã NVL</th>
                          <th className="py-1">Tên vật tư</th>
                          <th className="py-1 text-right">Cần</th>
                          <th className="py-1 w-72">Chọn lô xuất</th>
                          <th className="py-1">Lô giữ chỗ / đã xuất</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.accessories.items.map((it: any) => (
                          <tr key={it.code} className="border-t border-teal-100 dark:border-teal-900">
                            <td className="py-1 font-mono font-bold">{it.code}</td>
                            <td className="py-1">{it.name}</td>
                            <td className="py-1 text-right font-bold">
                              {it.required_qty}
                              <div className="text-[10px] font-normal text-slate-500">({it.qty_per_kit}/kit)</div>
                            </td>
                            <td className="py-1">
                              {detail.order.status === "DRAFT" ? (
                                <select
                                  className="w-full px-1.5 py-0.5 rounded border border-teal-300 bg-white dark:bg-slate-800 text-[11px]"
                                  value={it.preferred_lot_id ?? ""}
                                  onChange={(e) => handleSelectDraftLot(`acc:${it.code}`, e.target.value)}
                                >
                                  <option value="">Tự động theo FEFO (lô gần hết hạn trước)</option>
                                  {(it.available_lots ?? []).map((l: any) => (
                                    <option key={l.lot_id} value={l.lot_id} disabled={Number(l.available) < Number(it.required_qty)}>
                                      {l.lot_code} · tồn {fmtQty(l.available)}{l.expiry_date ? ` · HSD ${l.expiry_date}` : ""}
                                      {Number(l.available) < Number(it.required_qty) ? " (không đủ)" : ""}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <span className="text-slate-400">Đã khóa khi xác nhận lệnh</span>
                              )}
                              {lineErrorFor(`acc:${it.code}`) ? (
                                <div className="mt-1">
                                  <ErrorNote error={lineErrorFor(`acc:${it.code}`)} />
                                </div>
                              ) : null}
                            </td>
                            <td className="py-1">
                              {it.consumptions.length === 0
                                ? <span className="text-slate-400">Chưa giữ chỗ (giữ chỗ khi xác nhận lệnh)</span>
                                : it.consumptions.map((c: any) => (
                                    <span key={c.id} className="mr-2 font-mono">
                                      {c.lot_code ?? "—"}: {Number(c.planned_qty)} {c.uom}{Number(c.issued_qty) > 0 ? " ✓ đã xuất" : ""}
                                    </span>
                                  ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Review-by-Exception (RbE) & Actual Batch Costing Banner */}
                {(() => {
                  const steps = detail.steps ?? [];
                  const failedSteps = steps.filter((s: any) => s.status === "FAILED").length;
                  const missingDualSign = steps.filter((s: any) => s.requires_check_signature && !s.checked_by && s.status === "DONE").length;
                  const maxVar = Math.max(0, ...(detail.consumptions ?? []).map((c: any) => Math.abs(Number(c.variance_pct ?? 0))));
                  const hasException = failedSteps > 0 || missingDualSign > 0 || maxVar > 5 || !detail.order.line_clearance_passed;
                  const plannedQty = Math.max(1, Number(detail.order.planned_qty || 1));
                  const goodQty = Math.max(1, Number(detail.order.good_qty || plannedQty));
                  const consumptions = detail.consumptions ?? [];
                  const reconciledCount = consumptions.filter((c: any) => c.actual_qty != null).length;
                  return (
                    <div
                      className={`mb-3 rounded-xl border p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                        !hasException
                          ? "border-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 dark:border-emerald-800"
                          : "border-amber-300 bg-amber-50/70 dark:bg-amber-950/30 dark:border-amber-800"
                      }`}
                    >
                      <div className="space-y-0.5">
                        <div className="font-bold flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-white dark:bg-slate-900">
                            {!hasException ? "🟢 ZERO-EXCEPTION (RbE)" : "⚠️ REVIEW-BY-EXCEPTION"}
                          </span>
                          <span>
                            {!hasException
                              ? "Mọi bước EBR, Line Clearance & tiêu hao BOM nằm trong ngưỡng chuẩn — Đủ điều kiện duyệt xuất xưởng nhanh"
                              : `Cảnh báo thẩm định: Lệch BOM tối đa ${maxVar.toFixed(1)}% · Bước lỗi: ${failedSteps} · Thiếu chữ ký kép: ${missingDualSign}`}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300 font-mono">
                          📊 Đối soát tiêu hao vật tư BOM: Đã quyết toán <b>{reconciledCount}/{consumptions.length} dòng</b> · Lệch tối đa:{" "}
                          <b>{maxVar.toFixed(2)}%</b> · SL Kế hoạch / Đạt: <b>{fmtQty(plannedQty)} / {fmtQty(goodQty)} {detail.order.uom}</b>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs text-slate-600 dark:text-slate-300 mb-3">
                  <div>
                    Mã lô Kit:{" "}
                    <strong className="font-mono text-sky-700 dark:text-sky-300">{detail.order.lot_code ?? "Chưa cấp"}</strong>{" "}
                    {detail.order.lot_status && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 font-mono font-bold">
                        {detail.order.lot_status}
                      </span>
                    )}
                  </div>
                  <div>
                    SL Kế hoạch / Đạt:{" "}
                    <strong className="text-slate-900 dark:text-white font-bold">
                      {fmtQty(detail.order.planned_qty)} / {fmtQty(detail.order.good_qty)} {detail.order.uom}
                    </strong>
                  </div>
                  <div>
                    NSX / HSD cố định:{" "}
                    <strong className="text-slate-900 dark:text-white font-mono font-bold">
                      {fmtDate(detail.order.mfg_date)} → {fmtDate(detail.order.expiry_date)}
                    </strong>
                  </div>
                  <div>
                    Nhãn lô:{" "}
                    <strong className="text-slate-900 dark:text-amber-300 font-bold">
                      {detail.order.label_printed_at
                        ? `Đã in & Khóa HSD (${fmtDateTime(detail.order.label_printed_at)})`
                        : "Chưa in nhãn"}
                    </strong>
                  </div>
                  <div>
                    Dọn dây chuyền (GMP):{" "}
                    <strong className={detail.order.line_clearance_passed ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}>
                      {detail.order.line_clearance_passed ? "ĐÃ ĐẠT LINE CLEARANCE" : "Chưa xác nhận"}
                    </strong>
                  </div>
                  {detail.order.yield_pct != null && (
                    <div>
                      Hiệu suất mẻ (Batch Yield):{" "}
                      <strong className="font-mono text-slate-900 dark:text-white font-bold">
                        {fmtQty(detail.order.yield_pct)}%
                      </strong>
                    </div>
                  )}
                  <div>
                    Mẫu QC / Mẫu lưu:{" "}
                    <strong className="font-mono text-slate-900 dark:text-white font-bold">
                      {fmtQty(detail.order.sample_qty ?? 0)} /{" "}
                      {detail.order.no_retention ? "Không lưu" : `${fmtQty(detail.order.qc_retention_qty ?? detail.order.retain_qty ?? 0)} ${detail.order.uom}`}
                    </strong>
                  </div>
                  <div>
                    Dạng cung cấp &amp; Chế độ:{" "}
                    <strong className="font-mono text-sky-700 dark:text-sky-300">
                      {detail.order.supply_form && ABT_KIT_SUPPLY_FORMS[detail.order.supply_form]
                        ? ABT_KIT_SUPPLY_FORMS[detail.order.supply_form].short_label
                        : detail.order.order_mode === "ALIQUOTED" || detail.order.is_aliquoted
                          ? "Chia sẵn (.C)"
                          : "Không chia sẵn"}
                      {detail.order.tube_code ? ` · Tube ${detail.order.tube_code}` : ""}
                      {detail.order.order_mode === "DEMO" || detail.order.is_demo
                        ? ` · DEMO (${detail.order.demo_specification || "1/2 bộ"})`
                        : ""}
                    </strong>
                    {detail.order.actual_ph && (
                      <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 font-mono">
                        pH: {detail.order.actual_ph}
                      </span>
                    )}
                  </div>
                </div>

                {detail.order.status === "DRAFT" && (
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end mb-3 p-3 bg-indigo-50/80 dark:bg-slate-800/90 rounded-xl border border-indigo-200 dark:border-slate-700">
                    <div className="md:col-span-5">
                      <Field label={`Cỡ lô — SL kế hoạch (${detail.order.uom || ""}) · chỉ sửa được khi lệnh còn Bản nháp`}>
                        <input
                          type="number"
                          min={0.01}
                          step="any"
                          className={`${inputClass} font-mono font-semibold`}
                          value={batchQtyDraft}
                          onChange={(e) => setBatchQtyDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleUpdateBatchQty();
                            }
                          }}
                        />
                      </Field>
                    </div>
                    <div className="md:col-span-7 flex flex-wrap items-center gap-1.5">
                      <Button
                        onClick={() => void handleUpdateBatchQty()}
                        disabled={
                          savingBatchQty ||
                          batchQtyDraft.trim() === "" ||
                          Math.abs(Number(batchQtyDraft.replace(",", ".")) - Number(detail.order.planned_qty)) < 1e-9
                        }
                        title="Lưu cỡ lô mới; bảng nổ BOM và phiếu sản xuất sẽ tính lại theo cỡ lô này"
                      >
                        {savingBatchQty ? "Đang lưu…" : "💾 Lưu cỡ lô"}
                      </Button>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        Sửa trước khi bấm &ldquo;Xác nhận lệnh &amp; Giữ chỗ nguyên liệu&rdquo;. Bảng nổ BOM tự tính lại.
                      </span>
                    </div>
                  </div>
                )}

                {!detail.order.label_printed_at && !["COMPLETED", "CANCELLED"].includes(detail.order.status) && (
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end mb-3 p-3 bg-sky-50/80 dark:bg-slate-800/90 rounded-xl border border-sky-200 dark:border-slate-700">
                    <div className="md:col-span-5">
                      <Field label="Số Lô trên Lệnh sản xuất (Lot Code — Mở khóa cho tới khi In nhãn)">
                        <input
                          className={`${inputClass} font-mono font-semibold`}
                          placeholder="Nhập mã lô hoặc bấm Cấp tự động..."
                          value={lotEditForm.lot_code}
                          onChange={(e) => setLotEditForm({ ...lotEditForm, lot_code: e.target.value })}
                        />
                      </Field>
                    </div>
                    <div className="md:col-span-3">
                      <Field label="Ngày sản xuất (Tự tính HSD)">
                        <input
                          type="date"
                          className={inputClass}
                          value={lotEditForm.mfg_date}
                          onChange={(e) => setLotEditForm({ ...lotEditForm, mfg_date: e.target.value })}
                        />
                      </Field>
                    </div>
                    <div className="md:col-span-4 flex flex-wrap gap-1.5">
                      <Button onClick={() => handleUpdateOrderLot(false)}>Lưu Số Lô &amp; NSX</Button>
                      <Button variant="ghost" onClick={() => handleUpdateOrderLot(true)}>
                        ↻ Tự sinh Số Lô mới
                      </Button>
                    </div>
                  </div>
                )}

                {detail.order.status === "PENDING_QC" && (
                  <div className="grid grid-cols-1 md:grid-cols-5 gap-2 mb-3 p-2.5 bg-amber-50/70 dark:bg-amber-950/30 rounded border border-amber-200 dark:border-amber-800">
                    <Field label="SL Kit đạt QC (good_qty)">
                      <input
                        type="number"
                        step="any"
                        className={inputClass}
                        value={qcForm.good_qty}
                        onChange={(e) => setQcForm({ ...qcForm, good_qty: e.target.value })}
                      />
                    </Field>
                    <Field label="SL hủy (scrap_qty)">
                      <input
                        type="number"
                        step="any"
                        className={inputClass}
                        value={qcForm.scrap_qty}
                        onChange={(e) => setQcForm({ ...qcForm, scrap_qty: e.target.value })}
                      />
                    </Field>
                    <Field label="SL mẫu QC (sample_qty)">
                      <input
                        type="number"
                        step="any"
                        className={inputClass}
                        value={qcForm.sample_qty}
                        onChange={(e) => setQcForm({ ...qcForm, sample_qty: e.target.value })}
                      />
                    </Field>
                    <Field label="SL mẫu lưu (retain_qty)">
                      <input
                        type="number"
                        step="any"
                        className={inputClass}
                        value={qcForm.retain_qty}
                        onChange={(e) => setQcForm({ ...qcForm, retain_qty: e.target.value })}
                      />
                    </Field>
                    <Field label="Kết luận QC xuất xưởng">
                      <input
                        className={inputClass}
                        value={qcForm.qc_summary}
                        onChange={(e) => setQcForm({ ...qcForm, qc_summary: e.target.value })}
                      />
                    </Field>
                    {(() => {
                      // cùng công thức với máy chủ (src/factory/kit/yield.ts): SL đạt ÷ SL kế hoạch, không cộng mẫu QC / mẫu lưu
                      const planned = Number(detail.order.planned_qty);
                      const good = Number(qcForm.good_qty || detail.order.planned_qty);
                      if (!(planned > 0) || !Number.isFinite(good)) return null;
                      const y = Math.round((good / planned) * 10000) / 100;
                      const out = y < 90 || y > 102;
                      return (
                        <div className={`md:col-span-5 text-xs font-semibold ${out ? "text-rose-700 dark:text-rose-300" : "text-emerald-700 dark:text-emerald-300"}`}>
                          Hiệu suất dự kiến = SL đạt ÷ SL kế hoạch = {fmtQty(good)} ÷ {fmtQty(planned)} = <b>{fmtQty(y)}%</b>
                          {out ? " ⚠️ ngoài giới hạn chuẩn (mặc định 90% – 102%): xác nhận sẽ mở phiếu Sai lệch." : " (mẫu QC / mẫu lưu không tính vào hiệu suất)"}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {detail.order.status === "PENDING_RELEASE" && (
                  <div className="mb-3">
                    <Field label="Giải trình quyết toán vật tư tổng thể (bắt buộc nếu có dòng chênh lệch > ngưỡng 5%)">
                      <input
                        className={inputClass}
                        placeholder="Nhập giải trình hao hụt công đoạn chiết rót / đông khô (nếu có)..."
                        value={reconciliationNote}
                        onChange={(e) => setReconciliationNote(e.target.value)}
                      />
                    </Field>
                  </div>
                )}

                {(detail.uom_warnings || []).length > 0 && (
                  <div className="mb-3 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:border-rose-800/70 dark:bg-rose-950/50 dark:text-rose-200 space-y-1">
                    <div className="font-bold">⚠️ Phát hiện nguyên vật liệu trong BOM chưa khớp Đơn vị tính gốc trong Kho (cần xử lý trước khi Xác nhận / Phát hành lệnh):</div>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {(detail.uom_warnings as string[]).map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                    <div className="text-[11px] text-rose-800 dark:text-rose-300">
                      Hướng xử lý nhanh: Vào tab <b>Kho Nhà Máy → 4. Danh mục vật tư</b> để sửa ĐVT gốc của vật tư (VD từ <code className="font-mono">-</code> sang <code className="font-mono">µL</code> / <code className="font-mono">mL</code> / <code className="font-mono">tube</code>) hoặc thêm quy tắc trong <b>⚖️ Bảng Quy đổi ĐVT</b>.
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <ActionBar
                    endpoint={`/api/factory/kit/orders/${detail.order.id}/actions`}
                    version={detail.order.version}
                    actions={detail.allowed_actions}
                    labels={ACTION_LABELS}
                    extraPayload={{
                      good_qty: Number(qcForm.good_qty || detail.order.planned_qty),
                      scrap_qty: Number(qcForm.scrap_qty || 0),
                      sample_qty: Number(qcForm.sample_qty || 0),
                      retain_qty: Number(qcForm.retain_qty || 0),
                      qc_summary: qcForm.qc_summary,
                      reconciliation_note: reconciliationNote,
                    }}
                    onDone={() => {
                      loadOrders();
                      loadDetail(detail.order.id);
                      onRefreshOptions();
                    }}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button variant="ghost" onClick={() => setShowBomExplosion(!showBomExplosion)}>
                      {showBomExplosion ? "Ẩn Bảng Nổ BOM" : "🔍 Xem Bảng Nổ BOM Thông Minh"}
                    </Button>
                    <Button
                      variant="secondary"
                      title="Xem trước và In Phiếu Sản Xuất & Cấp Phát Nguyên Liệu (gồm công thức BOM, lượng cân/pha, mã lô NVL FEFO và các bước công đoạn)"
                      onClick={() => setShowProductionWorksheet((v) => !v)}
                    >
                      {showProductionWorksheet ? "Ẩn Phiếu Sản Xuất" : "📋 Xem & In Phiếu Sản Xuất (Công Thức & Lô NVL)"}
                    </Button>
                    {!detail.order.line_clearance_passed && ["CONFIRMED", "IN_PROGRESS"].includes(detail.order.status) && (
                      <Button variant="ghost" onClick={handleLineClearance}>
                        ✓ Xác nhận Dọn dây chuyền (Line Clearance)
                      </Button>
                    )}
                    {["CONFIRMED", "IN_PROGRESS"].includes(detail.order.status) && !detail.order.materials_issued && (
                      <Button onClick={handleIssueMaterials}>
                        📦 Xuất kho nguyên vật liệu theo FEFO
                      </Button>
                    )}
                    {detail.order.lot_id && (
                      <Button
                        variant="secondary"
                        title="Xem hình ảnh tem nhãn thực tế (Nhãn hộp ngoài, Nhãn ống thành phần, Mã vạch GS1/QR) và Tờ HDSD (IFU) để nhấn lệnh in"
                        onClick={() => setShowLabelSheet((v) => !v)}
                      >
                        {showLabelSheet ? "Ẩn Mẫu Nhãn & HDSD (IFU)" : "👁️ Xem & In Trọn Bộ Nhãn Kit, Ống & Tờ HDSD (IFU)"}
                      </Button>
                    )}
                  </div>
                </div>

                {showProductionWorksheet && (
                  <div className="mt-3 p-4 rounded-xl border-2 border-indigo-500/80 bg-white dark:bg-slate-950 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
                      <div>
                        <div className="text-xs font-extrabold text-indigo-900 dark:text-indigo-300 uppercase">
                          📋 PHIẾU SẢN XUẤT &amp; CẤP PHÁT NGUYÊN VẬT LIỆU THEO LÔ (BM-SX-KIT-01 · ISO 13485)
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Lệnh SX: <b>{detail.order.code}</b> · Sản phẩm: <b>{detail.order.product_code}</b> · Số Lô:{" "}
                          <b className="text-sky-600 dark:text-sky-400">{detail.order.lot_code}</b> · Quy mô mẻ:{" "}
                          <b>{fmtQty(detail.order.planned_qty)} {detail.order.uom}</b> (+ Mẫu lưu:{" "}
                          <b>{detail.order.no_retention ? 0 : fmtQty(detail.order.qc_retention_qty ?? detail.order.retain_qty ?? 0)} {detail.order.uom}</b>)
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button onClick={() => printProductionWorksheet(detail)}>
                          🖨️ Nhấn Lệnh In Phiếu Sản Xuất (Khổ A4)
                        </Button>
                        <Button variant="ghost" onClick={() => setShowProductionWorksheet(false)}>
                          Đóng
                        </Button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs">
                      <div>
                        <span className="text-slate-500">Định mức BOM &amp; TCCS:</span>
                        <div className="font-bold">{detail.order.bom_code} (v{detail.order.bom_version}) · {detail.order.tccs_code || "TCCS 01:2026/ABT"}</div>
                      </div>
                      <div>
                        <span className="text-slate-500">NSX → Hạn dùng cố định:</span>
                        <div className="font-bold font-mono">{fmtDate(detail.order.mfg_date)} → {fmtDate(detail.order.expiry_date)}</div>
                      </div>
                      <div>
                        <span className="text-slate-500">Phụ trách SX / QA Giám sát:</span>
                        <div className="font-bold">{detail.order.team_lead_name || detail.order.bom_responsible_person_name || "—"} / {detail.order.qa_assignee_name || detail.order.bom_qc_assignee_name || "—"}</div>
                      </div>
                      <div>
                        <span className="text-slate-500">Kho xuất NVL &amp; Trạng thái:</span>
                        <div className="font-bold text-emerald-700 dark:text-emerald-400">
                          {detail.order.warehouse_code} (
                          {detail.order.materials_issued
                            ? "Đã xuất kho"
                            : detail.order.status === "DRAFT"
                              ? "Chưa giữ chỗ (Bản nháp)"
                              : "Đang giữ chỗ FEFO"}
                          )
                        </div>
                      </div>
                    </div>

                    <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      I. Bảng Công Thức Pha Chế (BOM) &amp; Lô Nguyên Vật Liệu Xuất Dùng (FEFO):
                    </div>
                    <Table
                      head={[
                        "#",
                        "Hộp / Vai trò",
                        "Mã & Tên Nguyên Vật Liệu",
                        "Định mức / 1 Bộ",
                        "Tổng lượng cần cân/pha",
                        "Mã Lô NVL (FEFO) & Hạn dùng",
                        "Vị trí kệ",
                        "Trạng thái xuất",
                      ]}
                    >
                      {((detail.exploded_bom || []).length > 0 ? detail.exploded_bom : detail.consumptions || []).map((eb: any, idx: number) => {
                        const matchedCons = (detail.consumptions || []).filter(
                          (c: any) => c.bom_line_id === eb.bom_line_id || c.item_id === (eb.component_item_id ?? eb.item_id)
                        );
                        const cands =
                          detail.available_lots_by_bom_line?.[eb.bom_line_id] ??
                          detail.available_lots_by_item?.[eb.component_item_id ?? eb.item_id] ??
                          [];
                        const pref = detail.preferred_lots?.[eb.bom_line_id];
                        const prefAllocs: any[] = Array.isArray(pref?.allocations) ? pref.allocations : [];
                        const prefCand = pref?.lot_id ? cands.find((x: any) => x.lot_id === pref.lot_id) : null;
                        const firstCand = cands[0] ?? null;
                        return (
                          <tr key={eb.bom_line_id ?? eb.id ?? idx}>
                            <td className="px-2.5 py-1.5 text-xs">{eb.line_no ?? idx + 1}</td>
                            <td className="px-2.5 py-1.5 text-xs">
                              Hộp {eb.box_no || 1} · {ROLE_LABELS[eb.component_role] ?? eb.component_role}
                            </td>
                            <td className="px-2.5 py-1.5 text-xs">
                              <span className="font-mono font-bold text-sky-700 dark:text-sky-300">{eb.component_code ?? eb.item_code}</span> — {eb.component_name ?? eb.item_name}
                            </td>
                            <td className="px-2.5 py-1.5 text-xs font-mono">
                              {eb.unit_norm !== undefined ? `${fmtQty(eb.unit_norm)} ${eb.uom}` : "—"}
                            </td>
                            <td className="px-2.5 py-1.5 text-xs font-mono font-bold text-indigo-700 dark:text-indigo-300">
                              <div>
                                {fmtQty(eb.required_qty ?? eb.planned_qty)} {eb.uom}
                              </div>
                              {eb.is_integer_qty && eb.raw_qty != null && Math.abs(Number(eb.required_qty) - Number(eb.raw_qty)) > 1e-6 && (
                                <div className="text-[10px] font-sans font-normal text-indigo-600 dark:text-indigo-400">
                                  Làm tròn nguyên từ {fmtQty(eb.raw_qty)}
                                </div>
                              )}
                            </td>
                            <td className="px-2.5 py-1.5 text-xs font-mono">
                              {eb.is_stocked === false ? (
                                <span className="font-sans inline-block px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                  ⚪ Không lưu kho (Không trừ tồn)
                                </span>
                              ) : matchedCons.length > 0 ? (
                                matchedCons.map((c: any) => (
                                  <div key={c.id}>
                                    <b className="text-emerald-700 dark:text-emerald-400">{c.lot_code || "Lô FEFO"}</b>{" "}
                                    {c.expiry_date ? `(HSD: ${fmtDate(c.expiry_date)})` : ""}
                                    {c.expiry_shorter_than_product && (
                                      <span className="ml-1 inline-block px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-300 font-sans font-semibold">
                                        ⚠️ HSD NVL &lt; HSD Kit
                                      </span>
                                    )}
                                  </div>
                                ))
                              ) : prefAllocs.length > 0 ? (
                                <div className="space-y-0.5">
                                  {prefAllocs.map((a: any, ai: number) => {
                                    const ca = cands.find((x: any) => x.lot_id === a.lot_id);
                                    return (
                                      <div key={`${a.lot_id}-${ai}`}>
                                        <b className="text-sky-700 dark:text-sky-300">
                                          🎯 {a.lot_code || ca?.lot_code}: {fmtQty(a.qty)} {a.uom || eb.uom}
                                        </b>{" "}
                                        {ca?.expiry_date ? `(HSD: ${fmtDate(ca.expiry_date)})` : ""}
                                        {ca?.expiry_shorter_than_product && (
                                          <span className="ml-1 inline-block px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-300 font-sans font-semibold">
                                            ⚠️ HSD NVL &lt; HSD Kit
                                          </span>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : prefCand ? (
                                <div>
                                  <b className="text-sky-700 dark:text-sky-300">🎯 Đã chọn: {prefCand.lot_code}</b>{" "}
                                  {prefCand.expiry_date ? `(HSD: ${fmtDate(prefCand.expiry_date)})` : ""}
                                  {prefCand.expiry_shorter_than_product && (
                                    <span className="ml-1 inline-block px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-300 font-sans font-semibold">
                                      ⚠️ HSD NVL &lt; HSD Kit
                                    </span>
                                  )}
                                </div>
                              ) : firstCand ? (
                                <div>
                                  <span className="text-slate-600 dark:text-slate-300 font-sans">Dự kiến FEFO: </span>
                                  <b className="text-slate-800 dark:text-slate-100">{firstCand.lot_code}</b>{" "}
                                  {firstCand.expiry_date ? `(HSD: ${fmtDate(firstCand.expiry_date)})` : ""}
                                  {firstCand.expiry_shorter_than_product && (
                                    <span className="ml-1 inline-block px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-300 font-sans font-semibold">
                                      ⚠️ HSD NVL &lt; HSD Kit
                                    </span>
                                  )}
                                </div>
                              ) : eb.lot_code ? (
                                `${eb.lot_code} (HSD: ${fmtDate(eb.expiry_date)})`
                              ) : (
                                <span className="font-sans text-slate-500">Tự động phân bổ FEFO (Chưa có lô RELEASED tại kho)</span>
                              )}
                            </td>
                            <td className="px-2.5 py-1.5 text-xs font-mono">
                              {eb.is_stocked === false
                                ? "—"
                                : matchedCons.map((c: any) => c.location_code).filter(Boolean).join(", ") ||
                                  prefCand?.location_code ||
                                  firstCand?.location_code ||
                                  detail.order.warehouse_code}
                            </td>
                            <td className="px-2.5 py-1.5 text-xs">
                              {eb.is_stocked === false ? (
                                <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 font-semibold">
                                  ⚪ Không lưu kho
                                </span>
                              ) : detail.order.materials_issued ? (
                                <div className="space-y-0.5">
                                  <span className="inline-block px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 dark:bg-emerald-950/70 dark:text-emerald-300 font-semibold">
                                    ✓ Đã xuất kho
                                  </span>
                                  {matchedCons.some((c: any) => c.stock_document_code) && (
                                    <div className="font-mono text-[10px] text-slate-600 dark:text-slate-400">
                                      {Array.from(new Set(matchedCons.map((c: any) => c.stock_document_code).filter(Boolean))).join(", ")}
                                    </div>
                                  )}
                                </div>
                              ) : detail.order.status === "DRAFT" ? (
                                <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 font-semibold">
                                  📝 Bản nháp (Chưa giữ chỗ)
                                </span>
                              ) : (
                                <span className="inline-block px-2 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-300 font-semibold">
                                  ⏳ Đã giữ chỗ
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </Table>
                  </div>
                )}

                {showBomExplosion && (detail.exploded_bom || []).length > 0 && (
                  <div className="mt-3 pt-3 border-t border-stone-200 space-y-2">
                    <div className="text-xs font-semibold text-stone-800">
                      Bảng Tính Nổ BOM Thông Minh (`explodeKitBom` — Chế độ:{" "}
                      {detail.order.order_mode === "DEMO"
                        ? `Kit Demo (${detail.order.demo_specification})`
                        : detail.order.order_mode === "ALIQUOTED"
                          ? "Chia sẵn (.D.IC)"
                          : "Thường"}
                      )
                    </div>
                    <Table
                      head={[
                        "#",
                        "Hộp / Vai trò",
                        "Mã VT / Bán TP",
                        "Định mức đơn vị",
                        "SL tính (gồm Mẫu lưu)",
                        "Hệ số Demo",
                        "Hao hụt",
                        "Tổng SL cần xuất",
                      ]}
                    >
                      {(detail.exploded_bom || []).map((eb: any) => (
                        <tr key={eb.bom_line_id}>
                          <td className="px-3 py-1.5 text-xs">{eb.line_no}</td>
                          <td className="px-3 py-1.5 text-xs">
                            Hộp {eb.box_no} · {ROLE_LABELS[eb.component_role] ?? eb.component_role}
                          </td>
                          <td className="px-3 py-1.5 text-xs">
                            <span className="font-mono font-semibold">{eb.component_code}</span> — {eb.component_name}
                          </td>
                          <td className="px-3 py-1.5 text-xs font-mono">
                            {fmtQty(eb.unit_norm)} {eb.uom}
                          </td>
                          <td className="px-3 py-1.5 text-xs font-mono">{fmtQty(eb.effective_order_qty)}</td>
                          <td className="px-3 py-1.5 text-xs font-mono">
                            {eb.demo_ratio_applied !== 1 ? `x${eb.demo_ratio_applied}` : "1.0 (Giữ nguyên)"}
                          </td>
                          <td className="px-3 py-1.5 text-xs">{fmtQty(eb.scrap_pct)}%</td>
                          <td className="px-3 py-1.5 text-xs font-mono font-bold text-sky-800">
                            <div>
                              {fmtQty(eb.required_qty)} {eb.uom}
                              {eb.is_bundled && (
                                <span className="ml-1 font-sans text-[11px] font-semibold text-amber-700">
                                  (Dùng kèm{eb.bundle_parent_code ? ` theo ${eb.bundle_parent_code}` : ""} — không xuất kho NVL)
                                </span>
                              )}
                              {!eb.is_bundled && eb.is_stocked === false && " (Không lưu kho)"}
                            </div>
                            {eb.is_integer_qty && eb.raw_qty != null && Math.abs(Number(eb.required_qty) - Number(eb.raw_qty)) > 1e-6 && (
                              <div className="text-[10px] font-sans font-normal text-indigo-600">
                                Làm tròn nguyên từ {fmtQty(eb.raw_qty)}
                              </div>
                            )}
                            {eb.uom_error && <div className="text-[11px] font-sans font-normal text-rose-600">{eb.uom_error}</div>}
                          </td>
                        </tr>
                      ))}
                    </Table>
                  </div>
                )}

                {showLabelSheet && (() => {
                  const isSemiOrder =
                    detail.order.bom_type === "semi_finished" || detail.order.product_type === "SEMI_FINISHED";
                  const isPcrOrder =
                    !isSemiOrder &&
                    (detail.order.bom_category ?? "PCR Kit") === "PCR Kit" &&
                    !isNonQpcrKitCode(detail.order.product_code);
                  const parsedOrderLot = parseAbtKitLotCode(detail.order.lot_code);
                  const rawOrderSf = String(detail.order.supply_form || "").trim().toUpperCase();
                  const activeSfKey: AbtKitSupplyFormKey =
                    rawOrderSf && ABT_KIT_SUPPLY_FORMS[rawOrderSf]
                      ? (rawOrderSf as AbtKitSupplyFormKey)
                      : parsedOrderLot.supplyForm
                        ? parsedOrderLot.supplyForm.key
                        : detail.order.is_aliquoted || detail.order.order_mode === "ALIQUOTED"
                          ? "SPLIT_WITH_IC"
                          : "NO_SPLIT_NO_IC";
                  const activeSfSpec = ABT_KIT_SUPPLY_FORMS[activeSfKey] || ABT_KIT_SUPPLY_FORMS.NO_SPLIT_NO_IC;
                  const resolvedIfu =
                    detail.order.resolved_ifu && detail.order.resolved_ifu.variant_key === activeSfKey
                      ? detail.order.resolved_ifu
                      : resolveBomIfuFilesMap(detail.order)[activeSfKey];
                  const activeIfuUrl = String(resolvedIfu?.file_url || "");
                  const activeIfuName = String(
                    resolvedIfu?.file_name || `HDSD_${detail.order.product_code}_${activeSfSpec.variant_code}.pdf`
                  );
                  const poQty = Number(detail.order.planned_qty || 0);
                  const retQty = detail.order.no_retention
                    ? 0
                    : Number(detail.order.qc_retention_qty ?? detail.order.retain_qty ?? 0);
                  const totalKits = poQty + retQty;
                  return (
                  <div className="mt-3 p-4 rounded-xl border-2 border-sky-600 bg-white dark:bg-slate-950 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
                      <div>
                        <div className="text-xs font-extrabold text-sky-900 dark:text-sky-300 uppercase">
                          🏷️ Hình Ảnh Tem Nhãn Thực Tế (WYSIWYG) &amp; Tờ Hướng Dẫn Sử Dụng (IFU) — Lô {detail.order.lot_code} ({detail.order.product_code})
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Mẫu nhãn: <b>{detail.order.label_template_code ?? `LBL-${detail.order.product_code}-V1`}</b> · Khổ tem:{" "}
                          <b>{detail.order.label_dimensions ?? "Hộp 95×65 mm · Ống 38×19 mm"}</b> · Tài liệu IFU:{" "}
                          <b>{detail.order.ifu_code ?? `IFU-${detail.order.product_code}`} ({detail.order.ifu_version ?? "Rev 01"})</b>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          title="Mở cửa sổ Bản in Tem Nhãn Thực Tế (Nhãn hộp ngoài 95×65mm + Nhãn ống thành phần 38×19mm kèm mã vạch GS1-128 & 2D Matrix) và phát lệnh in"
                          onClick={() => printVisualStickersWindow(detail)}
                        >
                          🖨️ {detail.order.label_printed_at ? "In Lại Bộ Tem Nhãn Thực Tế" : "Xem Bản In & Nhấn Lệnh In Tem Nhãn"}
                        </Button>
                        {activeIfuUrl ? (
                          <Button
                            variant="secondary"
                            onClick={() => openOrPrintDataFile(activeIfuUrl, activeIfuName, false)}
                          >
                            📄 Mở &amp; In HDSD ({isPcrOrder ? activeSfSpec.short_label : "Tiêu chuẩn"})
                          </Button>
                        ) : isPcrOrder ? (
                          <span className="px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 text-[11px] font-bold text-amber-800 dark:text-amber-200">
                            ⚠️ BOM chưa đính kèm file HDSD cho dạng &ldquo;{activeSfSpec.short_label}&rdquo;
                          </span>
                        ) : null}
                        <Button variant="ghost" onClick={() => setShowLabelSheet(false)}>
                          Đóng
                        </Button>
                      </div>
                    </div>

                    {/* Bảng 1: Tự động tính Số lượng bản in Nhãn Hộp, Nhãn Ống & Tờ HDSD theo PO */}
                    <div className="rounded-lg border border-sky-200 dark:border-sky-900 bg-sky-50/60 dark:bg-sky-950/30 p-2.5 text-xs space-y-1.5">
                      <div className="font-bold text-sky-900 dark:text-sky-200">
                        🧮 Bảng Định Mức Số Lượng Bản In Tự Động Cho Lệnh {detail.order.code} {detail.order.kd_po_code ? `(PO: ${detail.order.kd_po_code})` : ""}:
                      </div>
                      {(() => {
                        const printKits = Math.ceil(totalKits - 1e-9);
                        return (
                      <div className="flex flex-wrap gap-3 text-[11px]">
                        <span className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                          📦 Nhãn Hộp Ngoài: <b>{printKits} tem</b> ({fmtQty(poQty)} bộ PO + {fmtQty(retQty)} bộ mẫu lưu)
                        </span>
                        <span className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                          📖 Tờ HDSD ({isPcrOrder ? activeSfSpec.short_label : detail.order.ifu_code ?? `IFU-${detail.order.product_code}`}
                          {resolvedIfu?.file_name ? ` · ${resolvedIfu.file_name}` : ""}): <b>{printKits} tờ</b> (1 tờ/hộp)
                        </span>
                        {(detail.packaging || []).map((pk: any) => (
                          <span
                            key={pk.id}
                            className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                          >
                            🧪 Nhãn ống <b>{pk.component_name}</b>: <b>{Math.ceil(totalKits * Number(pk.units_per_kit || 1) - 1e-9)} tem</b> ({pk.units_per_kit} ống/bộ)
                          </span>
                        ))}
                      </div>
                        );
                      })()}
                    </div>

                    {/* Bảng 2: Mô phỏng Hình Ảnh Tem Nhãn Thực Tế Trên Nền Giấy In Nhiệt Trắng (ISO 15223-1 + GS1-128 Barcode + 2D DataMatrix) */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                          🖼️ Xem Trước Hình Ảnh Tem Nhãn Thực Tế Trên Phôi Giấy In Tem (Chuẩn ISO 15223-1 &amp; GS1 UDI):
                        </div>
                        <span className="text-[11px] text-slate-500">
                          Bấm <b>&ldquo;🖨️ Xem Bản In &amp; Nhấn Lệnh In Tem Nhãn&rdquo;</b> ở góc phải trên để xuất ra máy in tem nhiệt hoặc giấy decal A4
                        </span>
                      </div>

                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start bg-slate-200/70 dark:bg-slate-900/80 p-4 rounded-xl border border-slate-300 dark:border-slate-800">
                        {/* Tem Nhãn Hộp Ngoài Thực Tế (95x65mm) */}
                        <div className="lg:col-span-6 flex flex-col items-center">
                          <div className="text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1.5 uppercase tracking-wider">
                            📦 Tem Nhãn Hộp Ngoài Thực Tế (Khổ 95 × 65 mm)
                          </div>
                          <div className="w-full max-w-[440px] bg-white text-slate-950 rounded-lg border-2 border-slate-900 shadow-lg p-3.5 space-y-2">
                            {/* Header thương hiệu + IVD */}
                            <div className="flex items-center justify-between border-b border-sky-600 pb-1.5">
                              <div className="flex items-center gap-2">
                                <img src="/logo-abt.png" alt="ABT" className="h-7 w-auto object-contain" />
                                <div className="text-[9px] text-slate-600 font-semibold leading-tight">
                                  ISO 13485:2016
                                  <br />
                                  In-Vitro Diagnostic
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="px-1.5 py-0.5 border-2 border-slate-900 rounded text-[10px] font-black tracking-widest bg-slate-50 text-slate-950">
                                  IVD
                                </span>
                                <span className="px-1.5 py-0.5 bg-sky-50 text-sky-950 border border-sky-300 rounded text-[9px] font-extrabold font-mono">
                                  {detail.order.bom_storage_condition || "-20°C"}
                                </span>
                              </div>
                            </div>

                            {/* Tên sản phẩm */}
                            <div className="border-b border-slate-300 pb-1.5">
                              <div className="text-sm font-black text-slate-950 leading-tight">{detail.order.product_name}</div>
                              <div className="text-[10px] text-slate-600 font-medium mt-0.5">
                                Tiêu chuẩn: <b>{detail.order.tccs_code || "TCCS 01:2026/ABT"}</b> · Mẫu nhãn:{" "}
                                <span className="font-mono">{detail.order.label_template_code ?? `LBL-${detail.order.product_code}-V1`}</span>
                              </div>
                            </div>

                            {/* Lưới biểu tượng chuẩn ISO 15223-1 */}
                            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] font-mono bg-slate-50 p-2 rounded border border-slate-200">
                              <div className="flex items-center gap-1.5">
                                <span className="px-1 py-0.2 border border-slate-900 font-black text-[9px] bg-white">REF</span>
                                <span className="font-bold text-slate-950">{detail.order.product_code}</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="px-1 py-0.2 border border-slate-900 font-black text-[9px] bg-white">LOT</span>
                                <span className="font-black text-sky-900">{detail.order.lot_code}</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="px-1 py-0.2 border border-slate-900 font-black text-[9px] bg-white" title="Ngày sản xuất">
                                  🏭 MFG
                                </span>
                                <span>{fmtDate(detail.order.mfg_date)}</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="px-1 py-0.2 border border-slate-900 font-black text-[9px] bg-white" title="Hạn sử dụng">
                                  ⌛ EXP
                                </span>
                                <span className="font-bold text-rose-800">{fmtDate(detail.order.expiry_date)}</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="px-1 py-0.2 border border-slate-900 font-black text-[9px] bg-white" title="Quy cách số phản ứng">
                                  Σ
                                </span>
                                <span className="font-bold">
                                  {detail.order.order_mode === "DEMO"
                                    ? `DEMO (${detail.order.demo_specification})`
                                    : detail.order.order_mode === "ALIQUOTED" || detail.order.is_aliquoted
                                      ? "48 Tests (.D.IC)"
                                      : String(detail.order.bom_specification || "").trim() || `${detail.order.tests_per_kit || 50} Tests`}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="px-1 py-0.2 border border-slate-900 font-black text-[9px] bg-white" title="Tham khảo HDSD">
                                  📖 i
                                </span>
                                <span className="truncate">{detail.order.ifu_code ?? `IFU-${detail.order.product_code}`}</span>
                              </div>
                            </div>

                            {/* Khu vực Mã vạch GS1-128 & 2D DataMatrix thực tế */}
                            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-300">
                              <div className="flex-1">
                                <svg className="w-full h-8" viewBox="0 0 220 32" preserveAspectRatio="none">
                                  {[2, 6, 9, 14, 18, 21, 27, 31, 35, 40, 44, 49, 53, 57, 63, 67, 72, 76, 81, 85, 90, 95, 99, 104, 108, 113, 118, 122, 127, 131, 136, 141, 145, 150, 154, 159, 164, 168, 173, 177, 182, 187, 191, 196, 201, 205, 210, 214].map(
                                    (x, i) => (
                                      <rect key={i} x={x} y={0} width={i % 3 === 0 ? 2.6 : i % 2 === 0 ? 1.6 : 1} height={28} fill="#0f172a" />
                                    )
                                  )}
                                </svg>
                                <div className="font-mono text-[9.5px] font-bold text-slate-900 tracking-tight">
                                  UDI: {detail.order.udi_di ?? "(01)08936192830117"}(10){detail.order.lot_code}
                                </div>
                              </div>
                              <div className="flex flex-col items-center border border-slate-900 p-1 rounded bg-white">
                                <svg width="34" height="34" viewBox="0 0 8 8">
                                  {[
                                    [1, 1, 1, 1, 1, 1, 1, 0],
                                    [1, 0, 1, 0, 1, 0, 1, 1],
                                    [1, 1, 0, 1, 0, 1, 0, 0],
                                    [1, 0, 1, 1, 0, 0, 1, 1],
                                    [1, 1, 0, 0, 1, 1, 0, 0],
                                    [1, 0, 0, 1, 1, 0, 1, 1],
                                    [1, 0, 1, 0, 0, 1, 0, 0],
                                    [1, 1, 1, 1, 1, 1, 1, 1],
                                  ].map((row, r) =>
                                    row.map((cell, c) =>
                                      cell ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#0f172a" /> : null
                                    )
                                  )}
                                </svg>
                                <span className="text-[7.5px] font-mono font-bold text-slate-700 mt-0.5">2D GS1</span>
                              </div>
                            </div>
                            <div className="text-[9.5px] font-extrabold text-slate-900 pt-1 border-t border-slate-200">
                              CÔNG TY TNHH GIẢI PHÁP Y SINH ABT
                            </div>
                          </div>
                        </div>

                        {/* Bộ Tem Nhãn Ống Thành Phần Thực Tế (38x19mm) */}
                        <div className="lg:col-span-6 space-y-2">
                          <div className="text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1.5 uppercase tracking-wider text-center lg:text-left">
                            🧪 Bộ Tem Nhãn Dán Từng Ống Thành Phần Thực Tế (Khổ 38 × 19 mm)
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {(detail.packaging || []).map((pk: any, idx: number) => {
                              const capColors = [
                                "border-l-4 border-l-sky-600",
                                "border-l-4 border-l-amber-500",
                                "border-l-4 border-l-emerald-600",
                                "border-l-4 border-l-rose-600",
                                "border-l-4 border-l-purple-600",
                              ];
                              return (
                                <div
                                  key={pk.id}
                                  className={`bg-white text-slate-950 rounded-md border border-slate-900 shadow-sm p-2.5 space-y-1 ${capColors[idx % capColors.length]}`}
                                >
                                  <div className="flex items-center justify-between border-b border-slate-200 pb-1">
                                    <span className="text-[9.5px] font-black text-sky-900">ABT® IVD · Hộp {pk.box_no}</span>
                                    <span className="px-1.5 py-0.2 rounded bg-sky-100 text-sky-950 border border-sky-300 font-mono text-[9px] font-bold">
                                      🌡️ {pk.storage_temp || "-20°C"}
                                    </span>
                                  </div>
                                  <div className="text-xs font-black text-slate-950 leading-snug">{pk.component_name}</div>
                                  <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[10px] text-slate-800 pt-0.5">
                                    <div>
                                      <b>Vol:</b> {fmtQty(pk.fill_qty)} {pk.fill_uom}
                                    </div>
                                    <div>
                                      <b>LOT:</b> <span className="font-bold text-sky-900">{detail.order.lot_code}</span>
                                    </div>
                                    <div>
                                      <b>EXP:</b> <span className="text-rose-800 font-semibold">{fmtDate(detail.order.expiry_date)}</span>
                                    </div>
                                    <div>
                                      <b>Quy cách:</b> {pk.units_per_kit} ống/bộ
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Bảng 3: Bản in Tờ Hướng Dẫn Sử Dụng (IFU - Instructions For Use) đi kèm Hộp Kit */}
                    <div className="p-3.5 rounded-xl border-2 border-emerald-700 bg-emerald-50/30 dark:bg-emerald-950/20 text-xs space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-300 dark:border-emerald-800 pb-1.5">
                        <div className="font-extrabold text-emerald-950 dark:text-emerald-200 uppercase">
                          📖 TỜ HƯỚNG DẪN SỬ DỤNG ĐI KÈM BỘ KIT (IFU — {detail.order.ifu_code ?? `IFU-${detail.order.product_code}`}
                          {isPcrOrder ? ` · ${activeSfSpec.short_label}` : ""})
                        </div>
                        <div className="font-mono text-[11px] text-emerald-800 dark:text-emerald-300">
                          Phiên bản: {detail.order.ifu_version ?? "Rev 01 (ISO 13485)"} · Áp dụng Lô: <b>{detail.order.lot_code}</b> (HSD: {fmtDate(detail.order.expiry_date)})
                        </div>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11px]">
                        <div>
                          <div className="font-bold text-slate-800 dark:text-slate-100">1. Mục đích sử dụng (Intended Use):</div>
                          <div className="text-slate-700 dark:text-slate-300">
                            {detail.order.ifu_intended_use ??
                              "Bộ Kit xét nghiệm chẩn đoán in vitro (IVD) phát hiện và định lượng acid nucleic đặc hiệu bằng kỹ thuật Real-time PCR / RT-qPCR."}
                          </div>
                        </div>
                        <div>
                          <div className="font-bold text-slate-800 dark:text-slate-100">2. Kênh màu Huỳnh quang (Fluorescence Channels):</div>
                          <div className="text-slate-700 dark:text-slate-300 font-mono">
                            {detail.order.ifu_channels ?? "FAM: Đích tác nhân chính (Target) · HEX/VIC: Chứng nội (IC) · ROX: Tham chiếu"}
                          </div>
                        </div>
                        <div>
                          <div className="font-bold text-slate-800 dark:text-slate-100">3. Chương trình Chu kỳ nhiệt Real-time PCR (Thermal Profile):</div>
                          <div className="text-slate-700 dark:text-slate-300">
                            {detail.order.ifu_thermal_profile ??
                              "50°C × 10 phút (1 chu kỳ) ➔ 95°C × 3 phút (1 chu kỳ) ➔ 45 chu kỳ: [95°C × 15 giây + 60°C × 45 giây (Đọc tín hiệu tại 60°C)]."}
                          </div>
                        </div>
                        <div>
                          <div className="font-bold text-slate-800 dark:text-slate-100">4. Phiên giải Kết quả Ct (Result Interpretation):</div>
                          <div className="text-slate-700 dark:text-slate-300">
                            {detail.order.ifu_interpretation ??
                              "Dương tính: Ct (FAM) ≤ 38.0 · Âm tính: Không lên FAM và Ct (HEX/IC) ≤ 35.0 · Không hợp lệ: Không lên cả FAM và HEX/IC."}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                  );
                })()}

                {detail.order.lot_id && (
                  <div className="mt-3 pt-3 border-t border-stone-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="text-xs font-semibold text-stone-700">
                        Tách lô / Chia lô thành phẩm (`kit.lot_split` — Đã tách {(detail.lot_splits || []).length} lô con)
                      </div>
                      <Button variant="ghost" onClick={() => setShowSplitForm((v) => !v)}>
                        {showSplitForm ? "Đóng tách lô" : "✂️ + Tách lô thành phẩm"}
                      </Button>
                    </div>
                    {(detail.lot_splits || []).length > 0 && (
                      <Table head={["Mã Lô con", "SL tách", "NSX → HSD", "Trạng thái lô con", "Lý do tách"]}>
                        {(detail.lot_splits || []).map((ls: any) => (
                          <tr key={ls.id}>
                            <td className="px-3 py-1.5 font-mono text-xs font-bold text-sky-700">{ls.child_lot_code}</td>
                            <td className="px-3 py-1.5 text-xs font-semibold">
                              {fmtQty(ls.split_qty)} {ls.uom}
                            </td>
                            <td className="px-3 py-1.5 text-xs">
                              {fmtDate(ls.mfg_date)} → {fmtDate(ls.expiry_date)}
                            </td>
                            <td className="px-3 py-1.5">
                              <StatusBadge status={ls.child_lot_status} />
                            </td>
                            <td className="px-3 py-1.5 text-xs text-stone-600">{ls.reason ?? "-"}</td>
                          </tr>
                        ))}
                      </Table>
                    )}
                    {showSplitForm && (
                      <form onSubmit={handleSplitLot} className="grid grid-cols-1 md:grid-cols-5 gap-2 items-end p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800">
                        <Field label="Mã Lô con (Trống = tự sinh)">
                          <input
                            className={`${inputClass} font-mono`}
                            placeholder="VD: 010326-B"
                            value={splitForm.child_lot_code}
                            onChange={(e) => setSplitForm({ ...splitForm, child_lot_code: e.target.value })}
                          />
                        </Field>
                        <Field label={`SL tách (${detail.order.uom})`}>
                          <input
                            type="number"
                            step="any"
                            className={inputClass}
                            value={splitForm.split_qty}
                            onChange={(e) => setSplitForm({ ...splitForm, split_qty: e.target.value })}
                            required
                          />
                        </Field>
                        <Field label="NSX lô con (Tùy chọn)">
                          <input
                            type="date"
                            className={inputClass}
                            value={splitForm.mfg_date}
                            onChange={(e) => setSplitForm({ ...splitForm, mfg_date: e.target.value })}
                          />
                        </Field>
                        <Field label="Lý do tách lô">
                          <input
                            className={inputClass}
                            value={splitForm.reason}
                            onChange={(e) => setSplitForm({ ...splitForm, reason: e.target.value })}
                          />
                        </Field>
                        <Button type="submit">
                          Xác nhận Tách lô
                        </Button>
                      </form>
                    )}
                  </div>
                )}
              </Card>

              <Card
                title={`1. Cấp phát FEFO & Quyết toán tiêu hao nguyên vật liệu (${detail.consumptions.length} dòng)`}
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    {detail.order.materials_issued ? (
                      <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-900 dark:bg-emerald-950/80 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800">
                        ✅ Đã xuất kho NVL ({detail.order.warehouse_code})
                      </span>
                    ) : (
                      ["CONFIRMED", "IN_PROGRESS"].includes(detail.order.status) && (
                        <Button onClick={handleIssueMaterials}>
                          📦 Xuất kho nguyên vật liệu theo FEFO (Tự động trừ tồn lô)
                        </Button>
                      )
                    )}
                    <Button variant="secondary" onClick={() => printProductionWorksheet(detail)}>
                      🖨️ In Phiếu Sản Xuất &amp; Bảng Lô NVL
                    </Button>
                  </div>
                }
              >
                {Boolean(error) && (
                  <div className="mb-3">
                    <ErrorNote error={error} />
                  </div>
                )}
                {lotSwapNotice && (
                  <div className="mb-3 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200 flex items-center justify-between gap-2">
                    <span>✅ {lotSwapNotice}</span>
                    <button
                      type="button"
                      onClick={() => setLotSwapNotice(null)}
                      className="text-emerald-700 dark:text-emerald-300 hover:underline font-semibold shrink-0"
                    >
                      Đóng
                    </button>
                  </div>
                )}
                {detail.consumptions.length === 0 ? (
                  detail.order.status === "DRAFT" && (detail.exploded_bom || []).some((eb: any) => !eb.is_bundled) ? (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-sky-200 dark:border-sky-800/70 bg-sky-50/70 dark:bg-sky-950/30 px-3 py-2.5 text-xs text-sky-950 dark:text-sky-200">
                        Mặc định khi bấm <b>Xác nhận lệnh</b>, hệ thống tự động chọn lô <b>RELEASED</b> (đã giải phóng QC) có hạn dùng gần nhất (<b>FEFO</b>). Nếu muốn chỉ định đích danh lô xuất cho từng nguyên liệu ngay từ bản nháp, chọn tại cột <b>Chọn Lô Xuất</b> bên dưới:
                      </div>
                      <Table
                        head={[
                          "Hộp / Vai trò",
                          "Vật tư / Bán TP",
                          "Tổng lượng cần",
                          "Chọn Lô Xuất (Mặc định FEFO hoặc Chỉ định Lô)",
                          "Tồn khả dụng tại kho",
                        ]}
                      >
                        {(detail.exploded_bom || [])
                          .filter((eb: any) => !eb.is_bundled)
                          .map((eb: any) => {
                            const cands: any[] =
                              detail.available_lots_by_bom_line?.[eb.bom_line_id] ??
                              detail.available_lots_by_item?.[eb.component_item_id] ??
                              [];
                            const firstCand = cands[0] ?? null;
                            const prefObj = detail.preferred_lots?.[eb.bom_line_id];
                            const prefAllocs: any[] = Array.isArray(prefObj?.allocations) ? prefObj.allocations : [];
                            const prefLotId: string = prefAllocs.length === 0 ? (prefObj?.lot_id ?? "") : "";
                            const selectedCand = prefLotId ? cands.find((x) => x.lot_id === prefLotId) : firstCand;
                            const isRealBomLine = !String(eb.bom_line_id || "").startsWith("auto-tube-");
                            const isEditingMulti = multiLotEditLineId === eb.bom_line_id;
                            const reqQtyNum = Number(eb.required_qty || 0);
                            const multiSum = isEditingMulti
                              ? multiLotRows.reduce((s, r) => s + (Number(String(r.qty || "").replace(",", ".")) || 0), 0)
                              : 0;
                            const multiDiff = Math.round((multiSum - reqQtyNum) * 1e4) / 1e4;
                            const totalAvail = cands
                              .filter((x) => !x.is_substitute)
                              .reduce((sum, x) => sum + Number(x.available || 0), 0);
                            return (
                              <tr key={eb.bom_line_id}>
                                <td className="px-3 py-2 text-xs">
                                  <div className="font-medium">Hộp {eb.box_no}</div>
                                  <div className="text-stone-500">{ROLE_LABELS[eb.component_role] ?? eb.component_role}</div>
                                </td>
                                <td className="px-3 py-2 text-xs">
                                  <span className="font-mono font-semibold">{eb.component_code}</span> — {eb.component_name}
                                </td>
                                <td className="px-3 py-2 text-xs font-mono font-semibold">
                                  <div>{fmtQty(eb.required_qty)} {eb.uom}</div>
                                  {eb.is_integer_qty && eb.raw_qty != null && Math.abs(Number(eb.required_qty) - Number(eb.raw_qty)) > 1e-6 && (
                                    <div className="text-[10px] font-sans font-normal text-indigo-600">
                                      Làm tròn nguyên từ {fmtQty(eb.raw_qty)}
                                    </div>
                                  )}
                                </td>
                                <td className="px-3 py-2 text-xs">
                                  {eb.is_stocked === false ? (
                                    <span className="inline-block px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
                                      ⚪ Không lưu kho (Không giữ chỗ / không trừ tồn)
                                    </span>
                                  ) : eb.item_tracking === "NONE" ? (
                                    <span className="text-stone-500">Vật tư không quản lý theo lô</span>
                                  ) : !isRealBomLine ? (
                                    <span className="text-stone-500">Tự động phân bổ theo FEFO</span>
                                  ) : (
                                    <div className="space-y-1.5">
                                      {isEditingMulti ? (
                                        <div className="p-2.5 rounded-xl border border-sky-300 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/30 space-y-2">
                                          <div className="flex items-center justify-between gap-2 flex-wrap">
                                            <span className="text-[11px] font-bold text-sky-800 dark:text-sky-200">
                                              ✂️ Phân bổ nhiều lô / Chỉnh số lượng ({eb.component_code})
                                            </span>
                                            <span
                                              className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded-full ${
                                                Math.abs(multiDiff) <= 1e-4
                                                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300"
                                                  : "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
                                              }`}
                                            >
                                              Tổng: {fmtQty(multiSum)} / {fmtQty(reqQtyNum)} {eb.uom}
                                              {Math.abs(multiDiff) <= 1e-4
                                                ? " ✓ Khớp"
                                                : multiDiff < 0
                                                ? ` (Thiếu ${fmtQty(Math.abs(multiDiff))})`
                                                : ` (+${fmtQty(multiDiff)})`}
                                            </span>
                                          </div>
                                          <div className="space-y-1.5">
                                            {multiLotRows.map((mr, rIdx) => (
                                              <div key={rIdx} className="flex flex-wrap items-center gap-1.5">
                                                <select
                                                  className={`${inputClass} flex-1 min-w-[200px] text-xs`}
                                                  value={mr.lot_id}
                                                  onChange={(e) =>
                                                    setMultiLotRows((prev) =>
                                                      prev.map((x, i) => (i === rIdx ? { ...x, lot_id: e.target.value } : x))
                                                    )
                                                  }
                                                >
                                                  <option value="">-- Chọn lô --</option>
                                                  {cands.map((l) => (
                                                    <option key={l.lot_id} value={l.lot_id}>
                                                      {l.lot_code}
                                                      {l.is_substitute ? ` [Thay thế: ${l.item_code}]` : ""} · HSD: {fmtDate(l.expiry_date)} · Khả dụng:{" "}
                                                      {fmtQty(l.available)} {l.base_uom}
                                                    </option>
                                                  ))}
                                                </select>
                                                <div className="flex items-center gap-1">
                                                  <input
                                                    type="text"
                                                    inputMode="decimal"
                                                    className={`${inputClass} w-24 text-xs font-mono text-right`}
                                                    placeholder="Số lượng"
                                                    value={mr.qty}
                                                    onChange={(e) =>
                                                      setMultiLotRows((prev) =>
                                                        prev.map((x, i) => (i === rIdx ? { ...x, qty: e.target.value } : x))
                                                      )
                                                    }
                                                  />
                                                  <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                                    {eb.uom}
                                                  </span>
                                                </div>
                                                {multiLotRows.length > 1 && (
                                                  <button
                                                    type="button"
                                                    onClick={() =>
                                                      setMultiLotRows((prev) => prev.filter((_, i) => i !== rIdx))
                                                    }
                                                    className="px-1.5 py-1 rounded text-[11px] font-bold text-rose-600 hover:bg-rose-100 dark:hover:bg-rose-950/60 cursor-pointer"
                                                    title="Xóa dòng lô này"
                                                  >
                                                    ✕
                                                  </button>
                                                )}
                                              </div>
                                            ))}
                                          </div>
                                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                            <button
                                              type="button"
                                              onClick={() => {
                                                const usedIds = new Set(multiLotRows.map((x) => x.lot_id));
                                                const nextCand = cands.find((c) => !usedIds.has(c.lot_id));
                                                const remain = Math.max(0, Math.round((reqQtyNum - multiSum) * 1e4) / 1e4);
                                                setMultiLotRows((prev) => [
                                                  ...prev,
                                                  { lot_id: nextCand?.lot_id ?? "", qty: remain > 0 ? String(remain) : "" },
                                                ]);
                                              }}
                                              className="px-2 py-1 rounded-lg border border-sky-300 dark:border-sky-700 bg-white dark:bg-slate-900 text-sky-700 dark:text-sky-300 text-[11px] font-bold hover:bg-sky-50 cursor-pointer"
                                            >
                                              + Thêm lô
                                            </button>
                                            <div className="flex items-center gap-1.5">
                                              <button
                                                type="button"
                                                disabled={savingMultiLot}
                                                onClick={() => {
                                                  setMultiLotEditLineId(null);
                                                  setMultiLotRows([]);
                                                }}
                                                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-[11px] font-semibold cursor-pointer"
                                              >
                                                Hủy
                                              </button>
                                              <button
                                                type="button"
                                                disabled={savingMultiLot}
                                                onClick={() => handleSaveMultiLotDraft(eb.bom_line_id)}
                                                className="px-3 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                                              >
                                                {savingMultiLot ? "Đang lưu..." : "💾 Lưu phân bổ lô"}
                                              </button>
                                            </div>
                                          </div>
                                        </div>
                                      ) : prefAllocs.length > 0 ? (
                                        <div className="p-2 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50/50 dark:bg-sky-950/30 space-y-1">
                                          <div className="space-y-0.5">
                                            {prefAllocs.map((a: any, ai: number) => {
                                              const ca = cands.find((x) => x.lot_id === a.lot_id);
                                              return (
                                                <div key={`${a.lot_id}-${ai}`} className="text-[11px] font-mono text-sky-800 dark:text-sky-200">
                                                  🎯 <b>{a.lot_code || ca?.lot_code}</b>: <b>{fmtQty(a.qty)} {a.uom || eb.uom}</b>
                                                  {ca?.expiry_date ? ` · HSD: ${fmtDate(ca.expiry_date)}` : ""}
                                                  {ca?.location_code ? ` · Kệ ${ca.location_code}` : ""}
                                                </div>
                                              );
                                            })}
                                          </div>
                                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                            <button
                                              type="button"
                                              onClick={() => openMultiLotEditor(eb, cands)}
                                              className="px-2 py-0.5 rounded bg-sky-100 dark:bg-sky-900/60 hover:bg-sky-200 text-sky-800 dark:text-sky-200 text-[11px] font-bold cursor-pointer"
                                            >
                                              ✏️ Sửa chia lô / SL
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => handleSelectDraftLot(eb.bom_line_id, "")}
                                              className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-600 dark:text-slate-300 text-[11px] font-semibold cursor-pointer"
                                            >
                                              ⚡ Về tự động FEFO
                                            </button>
                                          </div>
                                        </div>
                                      ) : (
                                        <>
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <select
                                              className={`${inputClass} flex-1 min-w-[220px] max-w-md text-xs`}
                                              value={prefLotId}
                                              onChange={(e) => handleSelectDraftLot(eb.bom_line_id, e.target.value)}
                                            >
                                              <option value="">
                                                ⚡ Tự động theo FEFO{" "}
                                                {firstCand
                                                  ? `(Dự kiến: ${firstCand.lot_code} · HSD: ${fmtDate(firstCand.expiry_date)})`
                                                  : "(Chưa có lô RELEASED)"}
                                              </option>
                                              {cands.map((l) => (
                                                <option key={l.lot_id} value={l.lot_id}>
                                                  🎯 {l.lot_code}
                                                  {l.is_substitute ? ` [Thay thế: ${l.item_code}]` : ""} · HSD: {fmtDate(l.expiry_date)} · Khả dụng:{" "}
                                                  {fmtQty(l.available)} {l.base_uom} [{l.location_code}]
                                                  {l.expiry_shorter_than_product ? " ⚠️ HSD < Kit" : ""}
                                                </option>
                                              ))}
                                            </select>
                                            {cands.length > 0 && (
                                              <button
                                                type="button"
                                                onClick={() => openMultiLotEditor(eb, cands)}
                                                className="px-2.5 py-1.5 rounded-lg border border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/50 hover:bg-sky-100 text-sky-800 dark:text-sky-200 text-[11px] font-bold whitespace-nowrap cursor-pointer"
                                                title="Chia số lượng sang nhiều lô (VD: 28,8 mL lô 1 + 8,32 mL lô 2) hoặc chỉnh số lượng xuất theo phiếu"
                                              >
                                                ✂️ Chia nhiều lô / Chỉnh SL
                                              </button>
                                            )}
                                          </div>
                                          {prefLotId ? (
                                            <div className="text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                                              🎯 Đã chỉ định thủ công {selectedCand ? `· Kệ ${selectedCand.location_code}` : ""}
                                            </div>
                                          ) : firstCand ? (
                                            <div className="text-[11px] text-slate-500">
                                              ⚡ Mặc định FEFO (HSD gần nhất: {fmtDate(firstCand.expiry_date)} · Kệ {firstCand.location_code})
                                              {firstCand.expiry_shorter_than_product && (
                                                <span className="ml-1.5 text-amber-700 dark:text-amber-300 font-semibold">
                                                  ⚠️ HSD NVL &lt; HSD Kit
                                                </span>
                                              )}
                                            </div>
                                          ) : null}
                                        </>
                                      )}
                                      {lineErrorFor(eb.bom_line_id) ? <ErrorNote error={lineErrorFor(eb.bom_line_id)} /> : null}
                                    </div>
                                  )}
                                </td>
                                <td className="px-3 py-2 text-xs font-mono">
                                  {eb.is_stocked === false ? (
                                    <span className="text-slate-400 font-sans">—</span>
                                  ) : cands.length > 0 ? (
                                    <div>
                                      <b>{fmtQty(totalAvail)}</b> {cands[0]?.base_uom ?? eb.base_uom}{" "}
                                      <span className="text-slate-500 font-sans">({cands.filter((x) => !x.is_substitute).length} lô RELEASED)</span>
                                    </div>
                                  ) : (
                                    <span className="text-rose-600 dark:text-rose-400 font-sans font-semibold">
                                      0 lô RELEASED tại {detail.order.warehouse_code}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                      </Table>
                    </div>
                  ) : (
                    <Empty>Xác nhận lệnh sản xuất để hệ thống tự động phân bổ lô nguyên vật liệu theo FEFO.</Empty>
                  )
                ) : (
                  <div className="space-y-3">
                    <BarcodeScanVerifier
                      label="Quét mã vạch lô NVL đối chiếu FEFO (Scan-to-Verify)"
                      expectedCodes={detail.consumptions.map((c: any) => c.lot_code).filter(Boolean)}
                    />
                    <Table
                      head={[
                        "Hộp / Vai trò",
                        "Vật tư / Bán TP",
                        "Lô xuất & Hạn dùng",
                        "Định mức",
                        "Đã xuất",
                        "Thực dùng & Giải trình",
                      ]}
                    >
                      {detail.consumptions.map((c: any) => (
                        <ConsumptionRow
                          key={c.id}
                          row={c}
                          locked={["COMPLETED", "CANCELLED"].includes(detail.order.status)}
                          canSwapLot={
                            ["CONFIRMED", "IN_PROGRESS", "ON_HOLD"].includes(detail.order.status) &&
                            c.item_tracking !== "NONE"
                          }
                          materialsIssued={Boolean(detail.order.materials_issued)}
                          availableLots={(
                            detail.available_lots_by_bom_line?.[c.bom_line_id] ??
                            detail.available_lots_by_item?.[c.item_id] ??
                            []
                          ).filter((l: any) => l.lot_id !== c.lot_id)}
                          onSave={handleReconcile}
                          onSwapLot={handleSwapMaterialLot}
                        />
                      ))}
                    </Table>
                  </div>
                )}
              </Card>

              {(() => {
                const stepsList: any[] = detail.steps || [];
                const doneCount = stepsList.filter((st) => st.status === "DONE" || st.status === "SKIPPED").length;
                const defaultOpenIds = new Set<string>();
                for (const st of stepsList) {
                  if (
                    ["IN_PROGRESS", "AWAITING_CHECK", "FAILED"].includes(st.status) ||
                    isStepActivelyWaitingQc(st, stepsList)
                  ) {
                    defaultOpenIds.add(st.id);
                  }
                }
                if (defaultOpenIds.size === 0) {
                  const firstPending = stepsList.find((st) => st.status === "PENDING");
                  if (firstPending) defaultOpenIds.add(firstPending.id);
                }
                const isStepOpen = (st: any) =>
                  expandAllSteps
                    ? (stepExpandOverrides[st.id] ?? true)
                    : (stepExpandOverrides[st.id] ?? defaultOpenIds.has(st.id));
                const toggleStep = (stId: string, currentlyOpen: boolean) =>
                  setStepExpandOverrides((prev) => ({ ...prev, [stId]: !currentlyOpen }));

                return (
                  <Card
                    title={`2. Hồ sơ lô điện tử — EBR (${stepsList.length} bước công đoạn & Chốt chặn QC xen kẽ)`}
                    actions={
                      stepsList.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 text-xs font-bold">
                            {doneCount}/{stepsList.length} hoàn tất
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setExpandAllSteps((v) => !v);
                              setStepExpandOverrides({});
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
                          >
                            {expandAllSteps ? (
                              <>
                                <ChevronUp className="w-3.5 h-3.5" />
                                <span>Chế độ gọn (Chỉ mở bước đang chạy)</span>
                              </>
                            ) : (
                              <>
                                <ChevronDown className="w-3.5 h-3.5" />
                                <span>Mở rộng tất cả các bước</span>
                              </>
                            )}
                          </button>
                        </div>
                      ) : undefined
                    }
                  >
                    {stepsList.length === 0 ? (
                      <Empty>
                        Bấm &ldquo;Xác nhận lệnh &amp; Giữ chỗ nguyên liệu (FEFO)&rdquo; ở trên để hệ thống khởi tạo các bước Hồ sơ lô (EBR) từ Quy trình (Routing).
                      </Empty>
                    ) : (
                      <div className="space-y-3">
                        {/* Thanh điều hướng nhanh từng bước theo thứ tự quy trình */}
                        <div className="flex flex-wrap items-center gap-1.5 pb-1">
                          {stepsList.map((st: any) => {
                            const waitingQc = isStepActivelyWaitingQc(st, stepsList);
                            const isDone = st.status === "DONE" || st.status === "SKIPPED";
                            const isActive = st.status === "IN_PROGRESS" || st.status === "AWAITING_CHECK";
                            const isFailed = st.status === "FAILED";
                            const pillCls = isDone
                              ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                              : isFailed
                                ? "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                                : waitingQc || (st.is_qc && isActive)
                                  ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-200 font-bold"
                                  : isActive
                                    ? "border-sky-400 bg-sky-50 text-sky-900 dark:border-sky-700 dark:bg-sky-950/50 dark:text-sky-200 font-bold"
                                    : "border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300";
                            return (
                              <button
                                key={st.id}
                                type="button"
                                onClick={() => {
                                  setStepExpandOverrides((prev) => ({ ...prev, [st.id]: true }));
                                  document.getElementById(`ebr-step-${st.id}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                                }}
                                title={`Bước ${st.seq}: ${st.step_name}`}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer hover:opacity-85 transition-opacity ${pillCls}`}
                              >
                                <span className="font-mono">{st.is_qc ? `🛡️ #${st.seq}` : `#${st.seq}`}</span>
                                <span className="max-w-[130px] truncate hidden sm:inline">{st.step_name}</span>
                              </button>
                            );
                          })}
                        </div>

                        {/* Vùng chứa các thẻ công đoạn tách biệt rõ ràng */}
                        <div className="p-2.5 sm:p-3 rounded-2xl bg-slate-100/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-3.5">
                          {stepsList.map((s: any) => {
                            const schema: any[] = Array.isArray(s.param_schema) ? s.param_schema : [];
                            const curVals = { ...(s.param_values || {}), ...(stepParams[s.id] || {}) };
                            const stepFlags = (s.functional_flags || {}) as Record<string, any>;
                            const requireAsset = Boolean(stepFlags.require_asset);
                            const equipmentGroup =
                              typeof stepFlags.equipment_group === "string" ? stepFlags.equipment_group : "";
                            const savedExtraIds: string[] = Array.isArray(stepFlags.extra_asset_ids)
                              ? stepFlags.extra_asset_ids.filter(
                                  (id: any): id is string => typeof id === "string" && id.length > 0
                                )
                              : [];
                            const assetEdit = stepAssetEdits[s.id];
                            const curAssetId = assetEdit !== undefined ? assetEdit.asset_id : String(s.asset_id ?? "");
                            const curExtraIds = assetEdit !== undefined ? assetEdit.extra_asset_ids : savedExtraIds;
                            const allAssets: KitAssetOption[] = options?.assets ?? [];
                            const todayStr = vnToday();
                            const selectedPrimaryAsset = allAssets.find((a) => a.id === curAssetId) ?? null;
                            const curAssetStatus = selectedPrimaryAsset?.status ?? s.asset_status ?? null;
                            const curAssetCalDue =
                              selectedPrimaryAsset?.next_calibration_due ?? s.asset_calibration_due ?? null;
                            const curAssetUsable = curAssetId
                              ? isKitAssetUsable(
                                  { status: curAssetStatus, next_calibration_due: curAssetCalDue },
                                  todayStr
                                )
                              : false;
                            const stepAssetDirty =
                              curAssetId !== String(s.asset_id ?? "") ||
                              JSON.stringify(curExtraIds) !== JSON.stringify(savedExtraIds);
                            const stepAssetLocked = s.status === "DONE" || s.status === "SKIPPED";
                            const showAssetPanel =
                              requireAsset ||
                              Boolean(equipmentGroup) ||
                              Boolean(s.required_asset_id) ||
                              Boolean(curAssetId) ||
                              curExtraIds.length > 0 ||
                              Boolean(openAssetPanelStepIds[s.id]);
                            const showAllAssets = Boolean(showAllAssetsStepIds[s.id]) || !equipmentGroup;
                            const filteredGroupAssets = showAllAssets
                              ? allAssets
                              : allAssets.filter((a) => matchesEquipmentGroup(a, equipmentGroup));
                            const primaryDropdownAssets = allAssets.filter(
                              (a) =>
                                filteredGroupAssets.some((fa) => fa.id === a.id) ||
                                a.id === curAssetId ||
                                a.id === s.required_asset_id
                            );
                            const auxiliaryDropdownAssets = filteredGroupAssets.filter(
                              (a) => a.id !== curAssetId && !curExtraIds.includes(a.id)
                            );
                            const blockingPrevQc = stepsList.find(
                              (prev: any) => prev.seq < s.seq && prev.is_qc && prev.qc_gate_status !== "PASSED"
                            );
                            const opEdit = operatorEdits[s.id] ?? {
                              assigned_to_name: s.assigned_to_name ?? "",
                              shift_code: s.shift_code ?? "CA_SANG",
                              planned_date: s.planned_date ? String(s.planned_date).slice(0, 10) : vnToday(),
                            };
                            const stepOpen = isStepOpen(s);
                            const isDone = s.status === "DONE" || s.status === "SKIPPED";
                            const isActive = s.status === "IN_PROGRESS" || s.status === "AWAITING_CHECK";
                            const isFailed = s.status === "FAILED";

                            const cardBorderCls = isDone
                              ? "border-slate-200 dark:border-slate-800 border-l-emerald-500"
                              : isFailed
                                ? "border-rose-300 dark:border-rose-800 border-l-rose-600"
                                : isActive
                                  ? s.is_qc
                                    ? "border-amber-300 dark:border-amber-700 border-l-amber-500 ring-1 ring-amber-500/20"
                                    : "border-sky-300 dark:border-sky-700 border-l-sky-600 ring-1 ring-sky-500/15"
                                  : s.is_qc
                                    ? "border-amber-300 dark:border-amber-800 border-l-amber-500"
                                    : "border-slate-200 dark:border-slate-800 border-l-slate-400";

                            const headerBgCls = isDone
                              ? "bg-emerald-50/50 dark:bg-emerald-950/20"
                              : isFailed
                                ? "bg-rose-50/60 dark:bg-rose-950/20"
                                : s.is_qc
                                  ? "bg-amber-50/70 dark:bg-amber-950/25"
                                  : isActive
                                    ? "bg-sky-50/60 dark:bg-sky-950/25"
                                    : "bg-slate-50/80 dark:bg-slate-800/40";

                            const stepNumBadgeCls = isDone
                              ? "bg-emerald-600 text-white"
                              : isFailed
                                ? "bg-rose-600 text-white"
                                : s.is_qc
                                  ? "bg-amber-600 text-white"
                                  : isActive
                                    ? "bg-sky-700 text-white"
                                    : "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100";

                            const allRequiredParamsFilled = schema.every(
                              (f: any) =>
                                !f.required ||
                                (curVals[f.key] !== undefined && curVals[f.key] !== null && String(curVals[f.key]).trim() !== "")
                            );
                            const filteredStepActions = (s.allowed_actions || [])
                              .filter((a: any) => {
                                if (a.action === "skip" && !s.allow_skip) return false;
                                if (a.action === "complete" && Boolean(s.requires_check_signature)) return false;
                                if (a.action === "complete_for_check" && !s.requires_check_signature) return false;
                                return true;
                              })
                              .map((a: any) => {
                                let blockedBy: string[] = Array.isArray(a.blockedBy) ? a.blockedBy : [];
                                if (
                                  allRequiredParamsFilled &&
                                  (a.action === "complete" || a.action === "complete_for_check")
                                ) {
                                  blockedBy = blockedBy.filter(
                                    (msg: string) => msg !== "Vui lòng nhập đầy đủ các thông số bắt buộc của công đoạn."
                                  );
                                }
                                if (
                                  curAssetId &&
                                  curAssetUsable &&
                                  (a.action === "start" || a.action === "complete" || a.action === "complete_for_check")
                                ) {
                                  blockedBy = blockedBy.filter((msg: string) => msg !== REQUIRE_STEP_ASSET_MSG);
                                }
                                return blockedBy.length !== (a.blockedBy || []).length ? { ...a, blockedBy } : a;
                              });

                            return (
                              <div
                                key={s.id}
                                id={`ebr-step-${s.id}`}
                                className={`rounded-xl border border-l-4 bg-white dark:bg-slate-900 shadow-sm overflow-hidden transition-shadow ${cardBorderCls}`}
                              >
                                {/* Thanh tiêu đề tách biệt của từng bước */}
                                <div
                                  className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 ${headerBgCls} ${
                                    stepOpen ? "border-b border-slate-200/80 dark:border-slate-800" : ""
                                  }`}
                                >
                                  <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
                                    <span className={`px-2.5 py-1 rounded-lg font-mono text-xs font-extrabold shrink-0 ${stepNumBadgeCls}`}>
                                      Bước {s.seq}
                                    </span>
                                    <div className="min-w-0">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="text-xs sm:text-[13px] font-extrabold text-slate-900 dark:text-slate-100">
                                          {s.step_name}
                                        </span>
                                        {s.is_qc && (
                                          <span
                                            title="Bước Kiểm soát Chất lượng Trung gian Xen kẽ (IPQC Gate): Các bước công đoạn phía sau sẽ bị khóa cho tới khi bước này được QA/QC xác nhận thông qua"
                                            className="inline-block px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-200/90 text-amber-950 dark:bg-amber-900/70 dark:text-amber-200"
                                          >
                                            🛡️ IPQC GATE
                                          </span>
                                        )}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                        <span className="font-mono">{s.step_code}</span>
                                        <span>· {STEP_CATEGORY_LABELS[s.category] ?? s.category}</span>
                                        {s.sop_doc_code && (
                                          <span className="font-mono" title="Quy trình thao tác chuẩn (SOP)">
                                            · SOP: {s.sop_doc_code}
                                          </span>
                                        )}
                                        {(selectedPrimaryAsset?.code || s.asset_code) ? (
                                          <span>
                                            · TB: <b>{selectedPrimaryAsset?.code ?? s.asset_code}</b>
                                            {curExtraIds.length > 0 ? ` (+${curExtraIds.length})` : ""}
                                            {curAssetId && !curAssetUsable && (
                                              <span className="text-rose-600 dark:text-rose-400 font-semibold">
                                                {" "}
                                                (Quá hạn HC/Khóa)
                                              </span>
                                            )}
                                          </span>
                                        ) : (requireAsset || equipmentGroup) ? (
                                          <span className="text-amber-700 dark:text-amber-300 font-medium">
                                            · 🔧{" "}
                                            {requireAsset
                                              ? "Cần chọn thiết bị"
                                              : `Nhóm TB: ${formatEquipmentGroupLabel(equipmentGroup)}`}
                                          </span>
                                        ) : null}
                                        {(s.performed_by_name || s.assigned_to_name) && (
                                          <span>
                                            · 👨‍🔬 <b>{s.performed_by_name || s.assigned_to_name}</b>
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-2 shrink-0">
                                    {s.deviation_code && (
                                      <span className="px-2 py-0.5 text-[11px] rounded bg-red-100 text-red-800 font-mono">
                                        Sai lệch: {s.deviation_code}
                                      </span>
                                    )}
                                    <StatusBadge status={s.status} />
                                    <button
                                      type="button"
                                      onClick={() => toggleStep(s.id, stepOpen)}
                                      aria-expanded={stepOpen}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
                                    >
                                      {stepOpen ? (
                                        <>
                                          <span>Thu gọn</span>
                                          <ChevronUp className="w-3.5 h-3.5" />
                                        </>
                                      ) : (
                                        <>
                                          <span>Chi tiết</span>
                                          <ChevronDown className="w-3.5 h-3.5" />
                                        </>
                                      )}
                                    </button>
                                  </div>
                                </div>

                                {stepOpen && (
                                  <div className="px-3.5 py-3 space-y-2.5">
                                    {blockingPrevQc && s.status === "PENDING" && (
                                      <div className="px-2.5 py-1.5 rounded-lg border border-rose-300 bg-rose-50/80 dark:bg-rose-950/30 dark:border-rose-800 text-xs text-rose-900 dark:text-rose-200 font-medium">
                                        🔒 <b>Đang khóa tự động:</b> Chưa thể bắt đầu vì bước QC xen kẽ phía trước (
                                        <b>
                                          Bước #{blockingPrevQc.seq}: {blockingPrevQc.step_name}
                                        </b>
                                        ) chưa được QA/QC xác nhận thông qua.
                                      </div>
                                    )}

                                    {s.instructions && (
                                      <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{s.instructions}</div>
                                    )}

                                    {/* Thanh tóm tắt Nhân viên phụ trách, ca trực & lịch sử thực hiện (bấm nút mới mở form chỉnh sửa) */}
                                    <div className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/50 space-y-2 text-xs">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
                                          <span>
                                            👨‍🔬 Phụ trách:{" "}
                                            <b className="text-slate-900 dark:text-slate-100">
                                              {s.assigned_to_name || "Chưa phân công"}
                                            </b>{" "}
                                            ({SHIFT_LABELS[s.shift_code] ?? "🌅 Ca sáng (07:30–16:30)"} ·{" "}
                                            {fmtDate(s.planned_date || vnToday())})
                                          </span>
                                          {s.asset_code && (
                                            <span>
                                              Thiết bị: <b>{s.asset_code}</b> ({s.asset_name})
                                            </span>
                                          )}
                                          {s.started_at && (
                                            <span>
                                              ⏱️ Bắt đầu: <b>{fmtDateTime(s.started_at)}</b>
                                            </span>
                                          )}
                                          {s.completed_at && (
                                            <span>
                                              ✅ Hoàn tất: <b>{fmtDateTime(s.completed_at)}</b>
                                            </span>
                                          )}
                                          {s.performed_by_name && (
                                            <span>
                                              Người TH: <b>{s.performed_by_name}</b>
                                            </span>
                                          )}
                                          {s.checked_by_name && (
                                            <span>
                                              Kiểm tra chéo: <b>{s.checked_by_name}</b>
                                            </span>
                                          )}
                                        </div>
                                        <div className="flex items-center gap-1.5 shrink-0">
                                          {!showAssetPanel && !stepAssetLocked && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setOpenAssetPanelStepIds((prev) => ({ ...prev, [s.id]: true }))
                                              }
                                              className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 cursor-pointer shrink-0"
                                            >
                                              🔧 Gắn thiết bị
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => setEditingAssignStepId((cur) => (cur === s.id ? null : s.id))}
                                            className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-sky-700 dark:text-sky-300 cursor-pointer shrink-0"
                                          >
                                            {editingAssignStepId === s.id ? "Đóng" : "✏️ Phân công / Đổi ca"}
                                          </button>
                                        </div>
                                      </div>

                                    {showAssetPanel && (
                                      <div className="rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/40 dark:bg-indigo-950/20 p-2.5 space-y-2">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                            <span className="font-semibold text-indigo-900 dark:text-indigo-200">
                                              🔧 Thiết bị thực hiện & Kiểm soát Hiệu chuẩn
                                            </span>
                                            {requireAsset ? (
                                              <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200 text-[10px] font-semibold">
                                                Bắt buộc chọn TB
                                              </span>
                                            ) : (
                                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 text-[10px]">
                                                Theo dõi TB (tùy chọn)
                                              </span>
                                            )}
                                            {equipmentGroup && (
                                              <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200 text-[10px] font-medium">
                                                Nhóm: {formatEquipmentGroupLabel(equipmentGroup)}
                                              </span>
                                            )}
                                            {s.required_asset_code && (
                                              <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200 text-[10px]">
                                                Mặc định QTr: {s.required_asset_code}
                                              </span>
                                            )}
                                          </div>
                                          <div className="flex items-center gap-1.5">
                                            {equipmentGroup && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setShowAllAssetsStepIds((prev) => ({
                                                    ...prev,
                                                    [s.id]: !prev[s.id],
                                                  }))
                                                }
                                                className="px-2 py-0.5 rounded border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 text-[10px] font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 cursor-pointer"
                                              >
                                                {showAllAssetsStepIds[s.id] ? "Lọc theo nhóm" : "Hiện tất cả TB"}
                                              </button>
                                            )}
                                            {!requireAsset &&
                                              !equipmentGroup &&
                                              !s.required_asset_id &&
                                              !curAssetId &&
                                              curExtraIds.length === 0 && (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setOpenAssetPanelStepIds((prev) => ({
                                                      ...prev,
                                                      [s.id]: false,
                                                    }))
                                                  }
                                                  className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[10px] text-slate-600 dark:text-slate-300 cursor-pointer"
                                                >
                                                  Ẩn
                                                </button>
                                              )}
                                          </div>
                                        </div>

                                        <div className="flex flex-wrap items-center gap-2">
                                          <select
                                            value={curAssetId}
                                            disabled={stepAssetLocked}
                                            onChange={(e) => {
                                              const nextId = e.target.value;
                                              setStepAssetEdits((prev) => ({
                                                ...prev,
                                                [s.id]: {
                                                  asset_id: nextId,
                                                  extra_asset_ids: curExtraIds.filter((id) => id !== nextId),
                                                },
                                              }));
                                            }}
                                            className="min-w-[260px] flex-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs disabled:opacity-60"
                                          >
                                            <option value="">-- Chọn thiết bị chính --</option>
                                            {curAssetId &&
                                              !primaryDropdownAssets.some((a) => a.id === curAssetId) &&
                                              s.asset_code && (
                                                <option value={curAssetId}>
                                                  {s.asset_code} — {s.asset_name}
                                                </option>
                                              )}
                                            {primaryDropdownAssets.map((a) => (
                                              <option key={a.id} value={a.id}>
                                                {formatKitAssetOptionLabel(a, todayStr)}
                                              </option>
                                            ))}
                                          </select>

                                          {!stepAssetLocked && (
                                            <button
                                              type="button"
                                              disabled={!stepAssetDirty || savingStepAssetId === s.id}
                                              onClick={() =>
                                                handleSaveStepAsset(
                                                  detail.order.id,
                                                  s.id,
                                                  curAssetId || null,
                                                  curExtraIds
                                                )
                                              }
                                              className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer shrink-0 disabled:opacity-50 ${
                                                stepAssetDirty
                                                  ? "bg-indigo-600 text-white hover:bg-indigo-700"
                                                  : "border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300"
                                              }`}
                                            >
                                              {savingStepAssetId === s.id
                                                ? "Đang lưu..."
                                                : stepAssetDirty
                                                  ? "💾 Lưu thiết bị"
                                                  : "✓ Đã lưu TB"}
                                            </button>
                                          )}
                                        </div>

                                        {curAssetId ? (
                                          <div
                                            className={`text-[11px] flex flex-wrap items-center gap-2 ${
                                              curAssetUsable
                                                ? "text-emerald-700 dark:text-emerald-300"
                                                : "text-rose-700 dark:text-rose-300 font-semibold"
                                            }`}
                                          >
                                            <span>
                                              {curAssetUsable
                                                ? `✅ Thiết bị sẵn sàng sản xuất${curAssetCalDue ? ` · Hạn hiệu chuẩn: ${String(curAssetCalDue).slice(0, 10)}` : ""}`
                                                : `⛔ Thiết bị không khả dụng / quá hạn HC (${curAssetStatus ?? "UNKNOWN"}${curAssetCalDue ? ` · Hạn HC: ${String(curAssetCalDue).slice(0, 10)}` : ""}) — Hệ thống khóa chạy công đoạn`}
                                            </span>
                                            {(selectedPrimaryAsset?.location || s.asset_location) && (
                                              <span className="text-slate-500 dark:text-slate-400 font-normal">
                                                · Vị trí: {selectedPrimaryAsset?.location ?? s.asset_location}
                                              </span>
                                            )}
                                          </div>
                                        ) : requireAsset ? (
                                          <div className="text-[11px] text-amber-700 dark:text-amber-300">
                                            ⚠️ Bước này bắt buộc chọn thiết bị còn hạn hiệu chuẩn trước khi Bắt đầu hoặc Hoàn tất.
                                          </div>
                                        ) : null}

                                        {(curExtraIds.length > 0 ||
                                          (!stepAssetLocked && auxiliaryDropdownAssets.length > 0)) && (
                                          <div className="pt-1 border-t border-indigo-100 dark:border-indigo-900/50 space-y-1.5">
                                            <div className="flex flex-wrap items-center gap-1.5">
                                              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                                                Thiết bị phụ / dùng kèm:
                                              </span>
                                              {curExtraIds.map((extraId) => {
                                                const fromOpts = allAssets.find((a) => a.id === extraId);
                                                const fromStep = (
                                                  Array.isArray(s.extra_assets) ? s.extra_assets : []
                                                ).find((a: any) => a.id === extraId);
                                                const code = fromOpts?.code ?? fromStep?.code ?? extraId.slice(0, 8);
                                                const name = fromOpts?.name ?? fromStep?.name ?? "";
                                                const extraUsable = isKitAssetUsable(
                                                  fromOpts ?? fromStep ?? null,
                                                  todayStr
                                                );
                                                return (
                                                  <span
                                                    key={extraId}
                                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border ${
                                                      extraUsable
                                                        ? "bg-white dark:bg-slate-900 border-indigo-200 dark:border-indigo-800 text-slate-700 dark:text-slate-200"
                                                        : "bg-rose-50 dark:bg-rose-950/40 border-rose-300 text-rose-800 dark:text-rose-200"
                                                    }`}
                                                  >
                                                    <span>{extraUsable ? "✅" : "⛔"}</span>
                                                    <span className="font-mono font-semibold">{code}</span>
                                                    {name && <span className="truncate max-w-[180px]">— {name}</span>}
                                                    {!stepAssetLocked && (
                                                      <button
                                                        type="button"
                                                        title="Gỡ thiết bị phụ"
                                                        onClick={() =>
                                                          setStepAssetEdits((prev) => ({
                                                            ...prev,
                                                            [s.id]: {
                                                              asset_id: curAssetId,
                                                              extra_asset_ids: curExtraIds.filter(
                                                                (id) => id !== extraId
                                                              ),
                                                            },
                                                          }))
                                                        }
                                                        className="ml-0.5 text-slate-400 hover:text-rose-600 font-bold cursor-pointer"
                                                      >
                                                        ×
                                                      </button>
                                                    )}
                                                  </span>
                                                );
                                              })}
                                            </div>
                                            {!stepAssetLocked && auxiliaryDropdownAssets.length > 0 && (
                                              <select
                                                value=""
                                                onChange={(e) => {
                                                  const addId = e.target.value;
                                                  if (!addId || curExtraIds.includes(addId)) return;
                                                  setStepAssetEdits((prev) => ({
                                                    ...prev,
                                                    [s.id]: {
                                                      asset_id: curAssetId,
                                                      extra_asset_ids: [...curExtraIds, addId],
                                                    },
                                                  }));
                                                }}
                                                className="w-full sm:w-auto min-w-[260px] rounded-md border border-dashed border-indigo-300 dark:border-indigo-800 bg-white dark:bg-slate-900 px-2 py-1 text-[11px]"
                                              >
                                                <option value="">+ Thêm thiết bị phụ (Pipet, nhiệt ẩm kế, cân...)</option>
                                                {auxiliaryDropdownAssets.map((a) => (
                                                  <option key={a.id} value={a.id}>
                                                    {formatKitAssetOptionLabel(a, todayStr)}
                                                  </option>
                                                ))}
                                              </select>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    )}

                                      {editingAssignStepId === s.id && (
                                        <div className="pt-2 border-t border-slate-200 dark:border-slate-700 flex flex-wrap items-center gap-2">
                                          <input
                                            list={`preset-operators-${s.id}`}
                                            className={`${inputClass} !w-64 !py-1 text-xs`}
                                            placeholder="Nhập hoặc chọn nhân viên thực hiện..."
                                            value={opEdit.assigned_to_name}
                                            onChange={(e) =>
                                              setOperatorEdits((prev) => ({
                                                ...prev,
                                                [s.id]: { ...opEdit, assigned_to_name: e.target.value },
                                              }))
                                            }
                                          />
                                          <datalist id={`preset-operators-${s.id}`}>
                                            {deptOperatorOptions.map((op) => (
                                              <option key={op} value={op} />
                                            ))}
                                          </datalist>
                                          <select
                                            className={`${inputClass} !w-44 !py-1 text-xs`}
                                            value={opEdit.shift_code}
                                            onChange={(e) =>
                                              setOperatorEdits((prev) => ({
                                                ...prev,
                                                [s.id]: { ...opEdit, shift_code: e.target.value },
                                              }))
                                            }
                                          >
                                            {Object.entries(SHIFT_LABELS).map(([k, lbl]) => (
                                              <option key={k} value={k}>
                                                {lbl}
                                              </option>
                                            ))}
                                          </select>
                                          <input
                                            type="date"
                                            className={`${inputClass} !w-36 !py-1 text-xs`}
                                            value={opEdit.planned_date}
                                            onChange={(e) =>
                                              setOperatorEdits((prev) => ({
                                                ...prev,
                                                [s.id]: { ...opEdit, planned_date: e.target.value },
                                              }))
                                            }
                                          />
                                          <Button
                                            variant="secondary"
                                            title="Lưu phân công nhân viên và ca sản xuất cho bước công đoạn này để theo dõi trên Bảng kế hoạch PO hằng ngày"
                                            onClick={() => handleAssignOperator(detail.order.id, s)}
                                          >
                                            💾 Lưu phân công
                                          </Button>
                                        </div>
                                      )}
                                    </div>

                                    {schema.length > 0 && (
                                      <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 space-y-1.5">
                                        <div className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                                          📐 Thông số ghi nhận tại công đoạn
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                                          {schema.map((f: any) => (
                                            <Field
                                              key={f.key}
                                              label={`${f.label} (Chuẩn: ${f.min ?? "-"}..${f.max ?? "-"} ${f.unit ?? ""})`}
                                            >
                                              <input
                                                className={inputClass}
                                                disabled={s.status === "DONE"}
                                                placeholder={`Nhập ${f.label}...`}
                                                value={String(curVals[f.key] ?? "")}
                                                onChange={(e) =>
                                                  setStepParams((prev) => ({
                                                    ...prev,
                                                    [s.id]: { ...(prev[s.id] || {}), [f.key]: e.target.value },
                                                  }))
                                                }
                                              />
                                            </Field>
                                          ))}
                                        </div>
                                      </div>
                                    )}

                                    {/* Hộp Chốt Chặn Kiểm Soát Chất Lượng Xen Kẽ (IPQC Gate) */}
                                    {s.is_qc && (
                                      <div
                                        className={`p-2.5 rounded-xl border space-y-2 text-xs ${
                                          s.qc_gate_status === "PASSED"
                                            ? "border-emerald-400 bg-emerald-50/70 dark:bg-emerald-950/30 dark:border-emerald-800"
                                            : s.qc_gate_status === "REJECTED"
                                              ? "border-rose-400 bg-rose-50/70 dark:bg-rose-950/30 dark:border-rose-800"
                                              : "border-amber-400 bg-amber-50/80 dark:bg-amber-950/30 dark:border-amber-700"
                                        }`}
                                      >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                          <div className="font-extrabold flex flex-wrap items-center gap-2">
                                            <span>🛡️ Cổng Kiểm soát Chất lượng Xen kẽ (IPQC Gate)</span>
                                            {s.qc_gate_status === "PASSED" ? (
                                              <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[11px]">
                                                ✅ Đã thông qua (Mở khóa bước tiếp theo)
                                              </span>
                                            ) : s.qc_gate_status === "REJECTED" ? (
                                              <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[11px]">
                                                ❌ Đã từ chối — Yêu cầu pha chỉnh lại
                                              </span>
                                            ) : (
                                              <span className="px-2 py-0.5 rounded-full bg-amber-600 text-white text-[11px]">
                                                ⏳ Chờ QC xác nhận thông qua
                                              </span>
                                            )}
                                          </div>
                                          {s.qc_verified_by_name ? (
                                            <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                                              Người xác nhận QC: <b>{s.qc_verified_by_name}</b> ({fmtDateTime(s.qc_verified_at)})
                                            </div>
                                          ) : (
                                            <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                                              QA giám sát:{" "}
                                              <b>{s.qa_assignee_name ?? detail.order.qa_assignee_name ?? "Chưa phân công"}</b>
                                            </div>
                                          )}
                                        </div>

                                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-2 items-end">
                                          <div className="lg:col-span-6">
                                            <Field label="Nhận xét / Kết luận IPQC">
                                              <input
                                                className={inputClass}
                                                placeholder="VD: Độ pH đạt 8.32, tín hiệu khuếch đại đạt yêu cầu..."
                                                value={qcGateNotes[s.id] ?? s.qc_gate_note ?? ""}
                                                onChange={(e) =>
                                                  setQcGateNotes((prev) => ({ ...prev, [s.id]: e.target.value }))
                                                }
                                              />
                                            </Field>
                                          </div>
                                          <div className="lg:col-span-6 flex flex-wrap items-center lg:justify-end gap-1.5">
                                            {s.qc_gate_status !== "PASSED" && (
                                              <Button
                                                variant="secondary"
                                                title="Tổ Sản xuất gửi mẫu bán thành phẩm và thông báo đẩy sang Phòng Đảm bảo & Kiểm soát Chất lượng (QA/QC) để yêu cầu xác nhận thông qua bước này"
                                                onClick={() => handleVerifyQcGate(detail.order.id, s, "REQUEST_QC", curVals)}
                                              >
                                                📤 Gửi mẫu chờ QC
                                              </Button>
                                            )}
                                            <Button
                                              title="Chuyên viên QA/QC xác nhận bán thành phẩm ĐẠT chất lượng trung gian (IPQC), tự động hoàn tất bước này và mở khóa cho phép chạy bước công đoạn kế tiếp"
                                              onClick={() => handleVerifyQcGate(detail.order.id, s, "PASS", curVals)}
                                            >
                                              🛡️ QC Xác nhận Thông qua
                                            </Button>
                                            <Button
                                              variant="danger"
                                              title="Chuyên viên QA/QC từ chối thông qua do thông số chưa đạt chuẩn, giữ khóa bước tiếp theo và yêu cầu Tổ Sản xuất pha chỉnh lại"
                                              onClick={() => handleVerifyQcGate(detail.order.id, s, "REJECT", curVals)}
                                            >
                                              ❌ QC Từ chối
                                            </Button>
                                          </div>
                                        </div>
                                      </div>
                                    )}

                                    {filteredStepActions.length > 0 && (
                                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                                        <ActionBar
                                          endpoint={`/api/factory/kit/steps/${s.id}/actions`}
                                          version={s.version}
                                          actions={filteredStepActions}
                                          labels={ACTION_LABELS}
                                          extraPayload={{
                                            param_values: curVals,
                                            asset_id: curAssetId || null,
                                            extra_asset_ids: curExtraIds,
                                          }}
                                          onDone={() => {
                                            setStepAssetEdits((prev) => {
                                              if (!(s.id in prev)) return prev;
                                              const next = { ...prev };
                                              delete next[s.id];
                                              return next;
                                            });
                                            loadDetail(detail.order.id);
                                            loadOrders();
                                          }}
                                        />
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </Card>
                );
              })()}

              <Card
                title={`3. Làm lại một phần / Thay thế Hộp thành phần (${detail.reworks.length})`}
                actions={
                  <Button variant="ghost" onClick={() => setShowReworkForm((v) => !v)}>
                    {showReworkForm ? "Đóng form Rework" : "+ Lập lệnh làm lại (Rework)"}
                  </Button>
                }
              >
                {detail.reworks.length === 0 && !showReworkForm && (
                  <Empty>Chưa có lệnh làm lại (Rework) nào cho lô sản xuất này.</Empty>
                )}
                {detail.reworks.length > 0 && (
                  <Table head={["Mã RW", "Phạm vi", "Vật tư cấp bù", "Lô xuất bù", "Trạng thái", "Thao tác"]}>
                    {detail.reworks.map((rw: any) => (
                      <tr key={rw.id}>
                        <td className="px-3 py-2 font-mono text-xs font-semibold">{rw.code}</td>
                        <td className="px-3 py-2 text-xs">
                          {rw.scope === "PARTIAL" ? `Hộp ${rw.box_no}` : "Toàn bộ"} — {rw.instructions}
                        </td>
                        <td className="px-3 py-2 text-xs">
                          {rw.component_code ? `${rw.component_code} (${fmtQty(rw.qty_to_rework)} ${rw.uom})` : "-"}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs">{rw.used_lot_code ?? "-"}</td>
                        <td className="px-3 py-2">
                          <StatusBadge status={rw.status} />
                        </td>
                        <td className="px-3 py-2">
                          <ActionBar
                            endpoint={`/api/factory/kit/reworks/${rw.id}/actions`}
                            version={rw.version}
                            actions={rw.allowed_actions || []}
                            labels={ACTION_LABELS}
                            onDone={() => {
                              loadDetail(detail.order.id);
                              loadOrders();
                            }}
                          />
                        </td>
                      </tr>
                    ))}
                  </Table>
                )}

                {showReworkForm && (
                  <form onSubmit={handleCreateRework} className="mt-3 pt-3 border-t border-stone-200 space-y-2">
                    <div className="text-xs font-semibold text-stone-700">
                      Tạo lệnh làm lại (Rework) — Hỗ trợ thay thế riêng một Hộp thành phần trong Bộ Kit nhiều hộp
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                      <Field label="Phạm vi & Hộp số">
                        <div className="flex gap-1">
                          <select
                            className={inputClass}
                            value={rwForm.scope}
                            onChange={(e) => setRwForm({ ...rwForm, scope: e.target.value })}
                          >
                            <option value="PARTIAL">Một phần (Theo Hộp)</option>
                            <option value="FULL">Toàn bộ Bộ Kit</option>
                          </select>
                          {rwForm.scope === "PARTIAL" && (
                            <input
                              type="number"
                              className={`${inputClass} w-16`}
                              value={rwForm.box_no}
                              onChange={(e) => setRwForm({ ...rwForm, box_no: e.target.value })}
                            />
                          )}
                        </div>
                      </Field>
                      <Field label="Vật tư / Bán TP xuất bù (FEFO)">
                        <select
                          className={inputClass}
                          value={rwForm.component_item_id}
                          onChange={(e) => {
                            const it = reworkCatalogItems.find((x) => x.id === e.target.value);
                            setRwForm({ ...rwForm, component_item_id: e.target.value, uom: it?.base_uom ?? "" });
                          }}
                        >
                          <option value="">-- Chọn thành phần thay thế --</option>
                          {reworkCatalogItems.map((i) => (
                            <option key={i.id} value={i.id}>
                              {i.code} — {i.name} ({i.base_uom})
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Số lượng bù & ĐVT">
                        <div className="flex gap-1">
                          <input
                            type="number"
                            step="any"
                            className={inputClass}
                            value={rwForm.qty_to_rework}
                            onChange={(e) => setRwForm({ ...rwForm, qty_to_rework: e.target.value })}
                            required
                          />
                          <input
                            className={`${inputClass} w-20`}
                            value={rwForm.uom}
                            onChange={(e) => setRwForm({ ...rwForm, uom: e.target.value })}
                            placeholder="ĐVT"
                          />
                        </div>
                      </Field>
                      <Field label="Hướng dẫn xử lý">
                        <input
                          className={inputClass}
                          value={rwForm.instructions}
                          onChange={(e) => setRwForm({ ...rwForm, instructions: e.target.value })}
                          required
                        />
                      </Field>
                    </div>
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="ghost" onClick={() => setShowReworkForm(false)}>
                        Hủy
                      </Button>
                      <Button type="submit">
                        Lập lệnh làm lại (Rework)
                      </Button>
                    </div>
                  </form>
                )}
              </Card>
          </div>
        )}
      </div>
      )}

      {deletingDraftOrder && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => {
            if (!deletingDraft) {
              setDeletingDraftOrder(null);
              setDeleteDraftError(null);
            }
          }}
        >
          <form
            className="w-full max-w-lg rounded-2xl border border-rose-200 dark:border-rose-900 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-3"
            onClick={(ev) => ev.stopPropagation()}
            onSubmit={confirmDeleteDraftOrder}
          >
            <div className="text-sm font-bold text-rose-700 dark:text-rose-400">
              🗑️ Xác nhận xóa Lệnh sản xuất bản nháp {deletingDraftOrder.code}
            </div>
            <div className="text-xs text-slate-700 dark:text-slate-200 space-y-1">
              <p>
                Bạn đang yêu cầu xóa lệnh sản xuất <b>{deletingDraftOrder.code}</b> (
                {deletingDraftOrder.product_code}
                {deletingDraftOrder.lot_code ? ` · Lô dự kiến ${deletingDraftOrder.lot_code}` : ""}).
              </p>
              <p className="text-slate-500 dark:text-slate-400">
                Vì lệnh đang ở trạng thái Bản nháp (chưa xác nhận / chưa xuất kho), hệ thống sẽ xóa bản nháp, giải phóng mã lô dự kiến để có thể dùng lại và ghi Nhật ký kiểm toán.
              </p>
            </div>
            <ErrorNote error={deleteDraftError} />
            <Field label="Lý do xóa (ghi Nhật ký kiểm toán)">
              <input
                className={inputClass}
                value={deleteDraftReason}
                onChange={(ev) => setDeleteDraftReason(ev.target.value)}
                placeholder="Nhập lý do xóa (bỏ trống sẽ ghi mặc định: Xóa lệnh sản xuất bản nháp)..."
                autoFocus
              />
            </Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                disabled={deletingDraft}
                onClick={() => {
                  setDeletingDraftOrder(null);
                  setDeleteDraftError(null);
                }}
              >
                Hủy
              </Button>
              <Button type="submit" variant="danger" disabled={deletingDraft}>
                {deletingDraft ? "Đang xóa..." : "Xác nhận Xóa lệnh nháp"}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function normalizeKitStaffKey(raw: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  const m = s.match(/\bNV-[A-Z0-9-]+\b/i);
  if (m) return m[0].toUpperCase();
  return s
    .replace(/\([^)]*\)/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function matchStaffToCanonicalOption(raw: string, staffList: string[]): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (staffList.includes(s)) return s;
  const key = normalizeKitStaffKey(s);
  if (!key) return s;
  const matched = staffList.find((opt) => normalizeKitStaffKey(opt) === key);
  return matched || s;
}

function DailyOperatorTrackerSection({
  dailySteps,
  operatorOptions,
  kitStaffOptions,
  dailyShiftFilter,
  setDailyShiftFilter,
  dailyStatusFilter,
  setDailyStatusFilter,
  dailySearch,
  setDailySearch,
  operatorEdits,
  setOperatorEdits,
  qcGateNotes,
  setQcGateNotes,
  onAssignOperator,
  onReloadOrders,
  onVerifyQcGate,
  onOpenOrderEbr,
}: {
  dailySteps: any[];
  operatorOptions: string[];
  kitStaffOptions: string[];
  dailyShiftFilter: string;
  setDailyShiftFilter: (v: string) => void;
  dailyStatusFilter: string;
  setDailyStatusFilter: (v: string) => void;
  dailySearch: string;
  setDailySearch: (v: string) => void;
  operatorEdits: Record<string, { assigned_to_name: string; shift_code: string; planned_date: string }>;
  setOperatorEdits: React.Dispatch<
    React.SetStateAction<Record<string, { assigned_to_name: string; shift_code: string; planned_date: string }>>
  >;
  qcGateNotes: Record<string, string>;
  setQcGateNotes: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onAssignOperator: (orderId: string, step: any) => void;
  onReloadOrders: () => Promise<void>;
  onVerifyQcGate: (orderId: string, step: any, decision: "REQUEST_QC" | "PASS" | "REJECT") => void;
  onOpenOrderEbr: (orderId: string) => void;
}) {
  const todayStr = vnToday();
  const [selectedPlanDate, setSelectedPlanDate] = useState<string>(todayStr);
  const [dateScope, setDateScope] = useState<"DAY" | "ALL">("DAY");
  const [expandedOrderIds, setExpandedOrderIds] = useState<Record<string, boolean>>({});
  const [showOrderPicker, setShowOrderPicker] = useState<boolean>(false);
  const [showStaffSummary, setShowStaffSummary] = useState<boolean>(true);
  const [pickedOrderIds, setPickedOrderIds] = useState<string[]>([]);
  const [bulkAssignee, setBulkAssignee] = useState<string>("");
  const [bulkParticipants, setBulkParticipants] = useState<string[]>([]);
  const [bulkShift, setBulkShift] = useState<string>("CA_SANG");
  const [orderAssignEdits, setOrderAssignEdits] = useState<
    Record<string, { assigned_to_name: string; participant_names: string[]; shift_code: string; planned_date: string }>
  >({});
  const [savingOrderId, setSavingOrderId] = useState<string | null>(null);

  // Chỉ sử dụng nhân sự Phòng Sản xuất Kit cho phân công sản xuất (fallback sang operatorOptions nếu danh sách Kit rỗng)
  const prodStaffOptions = kitStaffOptions.length > 0 ? kitStaffOptions : operatorOptions;

  // Gom các bước công đoạn theo từng Lệnh Sản Xuất (1 Lệnh SX = 1 dòng lịch sản xuất kèm người phụ trách chính & nhân sự tham gia)
  const orderGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        order_id: string;
        order_code: string;
        order_status: string;
        product_code: string;
        product_name: string;
        lot_code: string | null;
        planned_qty: number;
        uom: string;
        kd_po_code: string | null;
        internal_order_code: string | null;
        planned_date: string | null;
        primary_assignee: string;
        bom_default_assignee: string;
        participant_names: string[];
        primary_shift: string;
        steps: any[];
      }
    >();

    for (const s of dailySteps) {
      const oid = String(s.order_id);
      let g = map.get(oid);
      if (!g) {
        const rawParticipants = Array.isArray(s.order_participant_names)
          ? s.order_participant_names
              .map((x: unknown) => matchStaffToCanonicalOption(String(x || "").trim(), prodStaffOptions))
              .filter(Boolean)
          : [];
        g = {
          order_id: oid,
          order_code: s.order_code,
          order_status: s.order_status,
          product_code: s.product_code,
          product_name: s.product_name,
          lot_code: s.lot_code ?? null,
          planned_qty: Number(s.planned_qty || 1),
          uom: s.uom || "Bộ",
          kd_po_code: s.kd_po_code ?? null,
          internal_order_code: s.internal_order_code ?? null,
          planned_date: null,
          primary_assignee: matchStaffToCanonicalOption(
            s.order_team_lead_name || s.assigned_to_name || "",
            prodStaffOptions
          ),
          bom_default_assignee: matchStaffToCanonicalOption(s.bom_responsible_person_name || "", prodStaffOptions),
          participant_names: Array.from(new Set(rawParticipants)),
          primary_shift: s.shift_code || "CA_SANG",
          steps: [],
        };
        map.set(oid, g);
      }
      g.steps.push(s);
    }

    const list = Array.from(map.values());
    for (const g of list) {
      g.steps.sort((a, b) => Number(a.seq) - Number(b.seq));
      const firstStepAssigned = g.steps.find((st) => st.assigned_to_name)?.assigned_to_name;
      const resolvedPrimary = matchStaffToCanonicalOption(
        firstStepAssigned || g.primary_assignee || "",
        prodStaffOptions
      );
      const firstShift = g.steps.find((st) => st.shift_code)?.shift_code || g.primary_shift || "CA_SANG";
      // CHỈ tính là đã lên lịch ngày khi thực sự có step.planned_date (do Trưởng nhóm/nhân viên xếp lịch),
      // KHÔNG tự lấy order_planned_start_date / mfg_date của lệnh bản nháp chưa lên kế hoạch!
      const stepDate = g.steps.find((st) => st.planned_date)?.planned_date?.slice(0, 10) || null;
      g.primary_assignee = resolvedPrimary;
      g.participant_names = g.participant_names.filter(
        (p) => normalizeKitStaffKey(p) !== normalizeKitStaffKey(resolvedPrimary)
      );
      g.primary_shift = firstShift;
      g.planned_date = stepDate;
    }
    return list;
  }, [dailySteps, prodStaffOptions]);

  // Phân tách các Lệnh SX thực sự đã được xếp lịch trong ngày đang chọn (hoặc đang chạy trong ngày hôm nay)
  const scheduledOrdersForView = useMemo(() => {
    return orderGroups.filter((g) => {
      if (dateScope === "DAY") {
        const matchesDate =
          g.planned_date === selectedPlanDate ||
          g.steps.some((st) => st.planned_date && String(st.planned_date).slice(0, 10) === selectedPlanDate);
        const hasActiveStepToday =
          selectedPlanDate === todayStr &&
          g.steps.some((st) => st.status === "IN_PROGRESS" || st.status === "AWAITING_CHECK");
        if (!matchesDate && !hasActiveStepToday) return false;
      }
      if (dailyShiftFilter !== "ALL") {
        const hasShift = g.steps.some((st) => (st.shift_code || "CA_SANG") === dailyShiftFilter);
        if (!hasShift) return false;
      }
      if (dailyStatusFilter === "WAITING_QC") {
        const hasWaitingQc = g.steps.some((st) => isStepActivelyWaitingQc(st, g.steps));
        if (!hasWaitingQc) return false;
      } else if (dailyStatusFilter === "IN_PROGRESS") {
        const hasInProg = g.steps.some((st) => ["IN_PROGRESS", "AWAITING_CHECK"].includes(st.status));
        if (!hasInProg) return false;
      } else if (dailyStatusFilter === "DONE") {
        const allDone = g.steps.length > 0 && g.steps.every((st) => ["DONE", "SKIPPED"].includes(st.status));
        if (!allDone) return false;
      }
      if (dailySearch.trim()) {
        const q = dailySearch.toLowerCase();
        const hay = `${g.order_code} ${g.product_code} ${g.product_name ?? ""} ${g.lot_code ?? ""} ${g.kd_po_code ?? ""} ${g.internal_order_code ?? ""} ${g.primary_assignee} ${g.participant_names.join(" ")} ${g.steps.map((x) => `${x.assigned_to_name ?? ""} ${x.step_name}`).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [orderGroups, dateScope, selectedPlanDate, todayStr, dailyShiftFilter, dailyStatusFilter, dailySearch]);

  // Các lệnh sản xuất đang mở nhưng chưa đưa vào kế hoạch ngày selectedPlanDate
  const unscheduledOrdersForDate = useMemo(() => {
    const scheduledIds = new Set(
      orderGroups
        .filter(
          (g) =>
            g.planned_date === selectedPlanDate ||
            g.steps.some((st) => st.planned_date && String(st.planned_date).slice(0, 10) === selectedPlanDate)
        )
        .map((g) => g.order_id)
    );
    return orderGroups.filter((g) => !scheduledIds.has(g.order_id) && g.order_status !== "COMPLETED");
  }, [orderGroups, selectedPlanDate]);

  // Bước công đoạn thuộc các Lệnh SX trong chế độ xem hiện tại
  const visibleSteps = useMemo(
    () => scheduledOrdersForView.flatMap((g) => g.steps),
    [scheduledOrdersForView]
  );

  const totalOrdersCount = scheduledOrdersForView.length;
  const [dailyPage, setDailyPage] = useState(1);
  const DAILY_PAGE_SIZE = 15;
  useEffect(() => {
    setDailyPage(1);
  }, [selectedPlanDate, dateScope, dailyShiftFilter, dailyStatusFilter, dailySearch]);
  const totalDailyPages = Math.max(1, Math.ceil(scheduledOrdersForView.length / DAILY_PAGE_SIZE));
  const safeDailyPage = Math.min(dailyPage, totalDailyPages);
  const pagedScheduledOrders = useMemo(
    () => scheduledOrdersForView.slice((safeDailyPage - 1) * DAILY_PAGE_SIZE, safeDailyPage * DAILY_PAGE_SIZE),
    [scheduledOrdersForView, safeDailyPage]
  );
  const totalSteps = visibleSteps.length;
  const doneSteps = visibleSteps.filter((s) => s.status === "DONE" || s.status === "SKIPPED").length;
  const inProgressSteps = visibleSteps.filter((s) => s.status === "IN_PROGRESS" || s.status === "AWAITING_CHECK").length;
  const waitingQcSteps = visibleSteps.filter((s) => isStepActivelyWaitingQc(s, dailySteps)).length;

  // Tổng hợp lệnh theo từng Nhân sự tham gia (gộp trùng theo mã NV/họ tên, tách rõ Phụ trách chính vs Tham gia hỗ trợ)
  const operatorStats = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        name: string;
        shift: string;
        primaryOrderCodes: Set<string>;
        supportOrderCodes: Set<string>;
        totalSteps: number;
        inProgress: number;
        waitingQc: number;
        done: number;
      }
    >();

    const ensureEntry = (rawName: string, shiftCode: string) => {
      const canonical = rawName ? matchStaffToCanonicalOption(rawName, prodStaffOptions) : "Chưa phân công";
      const key = canonical === "Chưa phân công" ? "__UNASSIGNED__" : normalizeKitStaffKey(canonical) || canonical;
      let cur = map.get(key);
      if (!cur) {
        cur = {
          key,
          name: canonical,
          shift: SHIFT_LABELS[shiftCode] ?? "Ca sáng",
          primaryOrderCodes: new Set<string>(),
          supportOrderCodes: new Set<string>(),
          totalSteps: 0,
          inProgress: 0,
          waitingQc: 0,
          done: 0,
        };
        map.set(key, cur);
      }
      return cur;
    };

    for (const g of scheduledOrdersForView) {
      const primaryEntry = ensureEntry(g.primary_assignee, g.primary_shift);
      primaryEntry.primaryOrderCodes.add(g.order_code);

      for (const pName of g.participant_names) {
        const supEntry = ensureEntry(pName, g.primary_shift);
        supEntry.supportOrderCodes.add(g.order_code);
      }

      for (const s of g.steps) {
        const stepAssignee = s.assigned_to_name || g.primary_assignee || "";
        const cur = ensureEntry(stepAssignee, s.shift_code || g.primary_shift);
        cur.primaryOrderCodes.add(g.order_code);
        cur.totalSteps += 1;
        if (s.status === "DONE" || s.status === "SKIPPED") cur.done += 1;
        else if (s.status === "IN_PROGRESS" || s.status === "AWAITING_CHECK") cur.inProgress += 1;
        if (isStepActivelyWaitingQc(s, g.steps)) cur.waitingQc += 1;
      }
    }
    return Array.from(map.values()).sort(
      (a, b) =>
        b.primaryOrderCodes.size + b.supportOrderCodes.size - (a.primaryOrderCodes.size + a.supportOrderCodes.size) ||
        a.name.localeCompare(b.name, "vi")
    );
  }, [scheduledOrdersForView, prodStaffOptions]);

  const handleAssignWholeOrder = async (
    orderId: string,
    payload: {
      assigned_to_name?: string;
      participant_names?: string[];
      shift_code?: string;
      planned_date?: string | null;
      unschedule?: boolean;
    }
  ) => {
    setSavingOrderId(orderId);
    try {
      await api(`/api/factory/kit/orders/${orderId}`, {
        method: "POST",
        json: {
          operation: "assign_operator",
          apply_to_order: true,
          ...payload,
        },
      });
      setOrderAssignEdits((prev) => {
        const next = { ...prev };
        delete next[orderId];
        return next;
      });
      await onReloadOrders();
    } finally {
      setSavingOrderId(null);
    }
  };

  const handleBatchScheduleOrdersToDay = async () => {
    if (pickedOrderIds.length === 0) return;
    setSavingOrderId("BATCH");
    try {
      for (const oid of pickedOrderIds) {
        const existing = orderGroups.find((x) => x.order_id === oid);
        const mergedParticipants =
          bulkParticipants.length > 0
            ? Array.from(new Set([...(existing?.participant_names ?? []), ...bulkParticipants]))
            : undefined;
        await api(`/api/factory/kit/orders/${oid}`, {
          method: "POST",
          json: {
            operation: "assign_operator",
            apply_to_order: true,
            assigned_to_name: bulkAssignee.trim() || undefined,
            ...(mergedParticipants ? { participant_names: mergedParticipants } : {}),
            shift_code: bulkShift,
            planned_date: selectedPlanDate,
          },
        });
      }
      setPickedOrderIds([]);
      setBulkParticipants([]);
      setShowOrderPicker(false);
      setDateScope("DAY");
      await onReloadOrders();
    } finally {
      setSavingOrderId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Thanh Điều độ Kế hoạch Ngày: Chọn ngày + Chọn Lệnh SX đưa vào kế hoạch chạy trong ngày */}
      <div className="rounded-2xl border border-sky-200 dark:border-sky-900 bg-sky-50/50 dark:bg-sky-950/25 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-extrabold text-sky-900 dark:text-sky-200 uppercase">
              📅 Lịch &amp; Phân công Sản xuất theo Ngày:
            </span>
            <input
              type="date"
              className={`${inputClass} !w-40 !py-1 text-xs font-bold`}
              value={selectedPlanDate}
              onChange={(e) => {
                setSelectedPlanDate(e.target.value);
                setDateScope("DAY");
              }}
            />
            <button
              type="button"
              onClick={() => {
                setSelectedPlanDate(todayStr);
                setDateScope("DAY");
              }}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition cursor-pointer ${
                dateScope === "DAY" && selectedPlanDate === todayStr
                  ? "bg-sky-700 text-white border-sky-700"
                  : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700"
              }`}
            >
              📌 Lịch Hôm nay ({fmtDate(todayStr)})
            </button>
            <button
              type="button"
              onClick={() => setDateScope("ALL")}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition cursor-pointer ${
                dateScope === "ALL"
                  ? "bg-indigo-700 text-white border-indigo-700"
                  : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700"
              }`}
            >
              🌐 Tất cả lệnh mở ({orderGroups.length})
            </button>
          </div>

          <Button onClick={() => setShowOrderPicker((v) => !v)}>
            {showOrderPicker
              ? "Đóng bảng chọn"
              : `➕ Chọn Lệnh SX vào lịch (${unscheduledOrdersForDate.length} chờ)`}
          </Button>
        </div>

        {/* Hộp chọn một số Lệnh SX đưa vào Kế hoạch sản xuất trong ngày & Phân công nhanh */}
        {showOrderPicker && (
          <div className="rounded-xl border-2 border-sky-400/70 dark:border-sky-700 bg-white dark:bg-slate-900 p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                ☑️ Tích chọn các Lệnh Sản Xuất cần chạy trong ngày <b>{fmtDate(selectedPlanDate)}</b> (mỗi lệnh đã có sẵn Người phụ trách chính mặc định, Trưởng nhóm có thể phân công thêm nhân sự tham gia nếu cần):
              </div>
              {unscheduledOrdersForDate.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const allIds = unscheduledOrdersForDate.map((g) => g.order_id);
                    setPickedOrderIds(pickedOrderIds.length === allIds.length ? [] : allIds);
                  }}
                  className="text-xs font-bold text-sky-700 dark:text-sky-400 hover:underline cursor-pointer"
                >
                  {pickedOrderIds.length === unscheduledOrdersForDate.length ? "Bỏ chọn tất cả" : "Chọn tất cả lệnh đang chờ"}
                </button>
              )}
            </div>

            {unscheduledOrdersForDate.length === 0 ? (
              <div className="text-xs text-slate-500 py-2">
                Tất cả các Lệnh sản xuất đang mở đều đã được đưa vào lịch ngày {fmtDate(selectedPlanDate)}.
              </div>
            ) : (
              <>
                <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                  {unscheduledOrdersForDate.map((g) => {
                    const checked = pickedOrderIds.includes(g.order_id);
                    const doneCnt = g.steps.filter((s) => s.status === "DONE" || s.status === "SKIPPED").length;
                    return (
                      <label
                        key={g.order_id}
                        className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer hover:bg-sky-50/60 dark:hover:bg-sky-950/30 ${
                          checked ? "bg-sky-50 dark:bg-sky-950/40" : ""
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setPickedOrderIds(
                                checked ? pickedOrderIds.filter((id) => id !== g.order_id) : [...pickedOrderIds, g.order_id]
                              )
                            }
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-bold text-sky-700 dark:text-sky-400">{g.order_code}</span>
                              <StatusBadge status={g.order_status} />
                              <span className="font-bold text-slate-900 dark:text-slate-100">{g.product_code}</span>
                              <span className="text-slate-600 dark:text-slate-300">— {g.product_name}</span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              Lô: <b className="font-mono">{g.lot_code ?? "Chưa cấp"}</b> · SL: <b>{fmtQty(g.planned_qty)} {g.uom}</b>
                              {g.kd_po_code ? ` · PO: ${g.kd_po_code}` : ""}
                              {" · "}Phụ trách mặc định:{" "}
                              <b className="text-slate-700 dark:text-slate-200">{g.primary_assignee || "Chưa gán"}</b>
                              {g.planned_date ? ` · Đang lịch: ${fmtDate(g.planned_date)}` : " · Chưa xếp lịch ngày"}
                            </div>
                          </div>
                        </div>
                        <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {doneCnt}/{g.steps.length} bước
                        </span>
                      </label>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-end gap-2.5 pt-1">
                  <div className="min-w-[220px]">
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Đổi người phụ trách chính (để trống = giữ mặc định từng lệnh)
                    </label>
                    <select
                      className={`${inputClass} !py-1.5 text-xs`}
                      value={bulkAssignee}
                      onChange={(e) => setBulkAssignee(e.target.value)}
                    >
                      <option value="">-- Giữ nguyên người phụ trách mặc định --</option>
                      {prodStaffOptions.map((op) => (
                        <option key={op} value={op}>
                          {op}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-w-[220px]">
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Thêm nhân sự tham gia hỗ trợ (tùy chọn)
                    </label>
                    <select
                      className={`${inputClass} !py-1.5 text-xs`}
                      value=""
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v && !bulkParticipants.includes(v)) {
                          setBulkParticipants((prev) => [...prev, v]);
                        }
                      }}
                    >
                      <option value="">+ Chọn thêm nhân sự tham gia...</option>
                      {prodStaffOptions
                        .filter((op) => op !== bulkAssignee && !bulkParticipants.includes(op))
                        .map((op) => (
                          <option key={op} value={op}>
                            {op}
                          </option>
                        ))}
                    </select>
                    {bulkParticipants.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {bulkParticipants.map((p) => (
                          <span
                            key={p}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-[10px] font-semibold text-indigo-800 dark:text-indigo-200"
                          >
                            🤝 {p}
                            <button
                              type="button"
                              className="hover:text-rose-600 cursor-pointer"
                              onClick={() => setBulkParticipants((prev) => prev.filter((x) => x !== p))}
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="min-w-[180px]">
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Ca sản xuất
                    </label>
                    <select
                      className={`${inputClass} !py-1.5 text-xs`}
                      value={bulkShift}
                      onChange={(e) => setBulkShift(e.target.value)}
                    >
                      {Object.entries(SHIFT_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button
                    disabled={pickedOrderIds.length === 0 || savingOrderId === "BATCH"}
                    onClick={handleBatchScheduleOrdersToDay}
                  >
                    {savingOrderId === "BATCH"
                      ? "Đang lưu lịch..."
                      : `📅 Đưa ${pickedOrderIds.length} Lệnh vào lịch ngày ${fmtDate(selectedPlanDate)}`}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* KPI Ca sản xuất & Chốt chặn QC trong ngày */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-[11px] text-slate-500">
            {dateScope === "DAY" ? `Lệnh đã xếp lịch ngày ${fmtDate(selectedPlanDate)}` : "Tổng Lệnh SX đang mở"}
          </div>
          <div className="text-lg font-extrabold text-slate-900 dark:text-white">
            {totalOrdersCount} lệnh <span className="text-xs font-normal text-slate-500">({totalSteps} bước)</span>
          </div>
        </div>
        <div className="p-3 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/60 dark:bg-sky-950/30">
          <div className="text-[11px] text-sky-700 dark:text-sky-300">Đang thực hiện / Chờ kiểm tra chéo</div>
          <div className="text-lg font-extrabold text-sky-900 dark:text-sky-200">{inProgressSteps} bước</div>
        </div>
        <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30">
          <div className="text-[11px] text-amber-800 dark:text-amber-300">🛡️ Bước QC xen kẽ chờ QC xác nhận thông qua</div>
          <div className="text-lg font-extrabold text-amber-900 dark:text-amber-200">{waitingQcSteps} cổng IPQC</div>
        </div>
        <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/30">
          <div className="text-[11px] text-emerald-700 dark:text-emerald-300">Đã hoàn tất</div>
          <div className="text-lg font-extrabold text-emerald-900 dark:text-emerald-200">
            {doneSteps}/{totalSteps} ({totalSteps ? Math.round((doneSteps / totalSteps) * 100) : 0}%)
          </div>
        </div>
      </div>

      {/* Bảng 1 (Chính): Lịch Sản Xuất Theo Danh Sách Lệnh & Nhân sự tham gia (Phụ trách chính mặc định + Nhân sự hỗ trợ) */}
      <Card
        title={
          dateScope === "DAY"
            ? `1. Lịch Sản Xuất Ngày ${fmtDate(selectedPlanDate)} Theo Danh Sách Lệnh (${scheduledOrdersForView.length} lệnh · ${visibleSteps.length} bước)`
            : `1. Danh Sách Tất Cả Lệnh Sản Xuất Đang Mở & Nhân Sự Tham Gia (${scheduledOrdersForView.length} lệnh · ${visibleSteps.length} bước)`
        }
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              className={`${inputClass} !w-44 !py-1 text-xs`}
              value={dailyShiftFilter}
              onChange={(e) => setDailyShiftFilter(e.target.value)}
            >
              <option value="ALL">Tất cả ca làm việc</option>
              <option value="CA_SANG">🌅 Ca sáng (07:30–16:30)</option>
              <option value="CA_CHIEU">🌇 Ca chiều (13:30–21:30)</option>
              <option value="CA_TOI">🌙 Ca tối / Tăng ca</option>
            </select>
            <select
              className={`${inputClass} !w-52 !py-1 text-xs`}
              value={dailyStatusFilter}
              onChange={(e) => setDailyStatusFilter(e.target.value)}
            >
              <option value="ALL">Tất cả trạng thái lệnh</option>
              <option value="WAITING_QC">🛡️ Đang chờ QC xác nhận thông qua</option>
              <option value="IN_PROGRESS">⚡ Đang thực hiện / Chờ kiểm tra</option>
              <option value="DONE">✅ Đã hoàn tất</option>
            </select>
            <input
              className={`${inputClass} !w-56 !py-1 text-xs`}
              placeholder="Tìm PO, Mã lệnh, Tên SP, Lô, Nhân sự..."
              value={dailySearch}
              onChange={(e) => setDailySearch(e.target.value)}
            />
            {dailySearch && (
              <Button variant="ghost" onClick={() => setDailySearch("")}>
                Xóa lọc
              </Button>
            )}
          </div>
        }
      >
        {scheduledOrdersForView.length === 0 ? (
          <div className="py-6 px-4 text-center space-y-3">
            <div className="text-xs text-slate-600 dark:text-slate-300">
              {dateScope === "DAY" ? (
                <>
                  Chưa có Lệnh sản xuất nào được xếp vào lịch chạy cho ngày <b>{fmtDate(selectedPlanDate)}</b>.
                  {unscheduledOrdersForDate.length > 0
                    ? ` Hiện đang có ${unscheduledOrdersForDate.length} lệnh đang mở chờ xếp lịch.`
                    : ""}
                </>
              ) : (
                "Không có Lệnh sản xuất nào khớp với bộ lọc hiện tại."
              )}
            </div>
            {dateScope === "DAY" && (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button onClick={() => setShowOrderPicker(true)}>
                  ➕ Chọn Lệnh SX vào lịch ({unscheduledOrdersForDate.length} chờ)
                </Button>
                <Button variant="secondary" onClick={() => setDateScope("ALL")}>
                  🌐 Xem tất cả lệnh mở ({orderGroups.length})
                </Button>
              </div>
            )}
          </div>
        ) : (
          <>
          <Table
            head={[
              "Lệnh SX / Sản phẩm / Lô",
              "Người tham gia sản xuất (Phụ trách chính & Hỗ trợ)",
              "Tiến độ Công đoạn EBR",
              "Bước hiện tại & Cổng QC (IPQC)",
              "Thao tác",
            ]}
          >
            {pagedScheduledOrders.map((g) => {
              const isExpanded = Boolean(expandedOrderIds[g.order_id]);
              const ordEdit = orderAssignEdits[g.order_id] ?? {
                assigned_to_name: g.primary_assignee,
                participant_names: g.participant_names,
                shift_code: g.primary_shift,
                planned_date: g.planned_date || selectedPlanDate,
              };
              const isBomDefault =
                Boolean(ordEdit.assigned_to_name) &&
                Boolean(g.bom_default_assignee) &&
                normalizeKitStaffKey(ordEdit.assigned_to_name) === normalizeKitStaffKey(g.bom_default_assignee);
              const availableExtraStaff = prodStaffOptions.filter(
                (op) =>
                  normalizeKitStaffKey(op) !== normalizeKitStaffKey(ordEdit.assigned_to_name) &&
                  !ordEdit.participant_names.some((p) => normalizeKitStaffKey(p) === normalizeKitStaffKey(op))
              );
              const doneCnt = g.steps.filter((st) => st.status === "DONE" || st.status === "SKIPPED").length;
              const currentStep =
                g.steps.find((st) => st.status === "IN_PROGRESS" || st.status === "AWAITING_CHECK") ||
                g.steps.find((st) => st.status !== "DONE" && st.status !== "SKIPPED") ||
                null;
              const activeWaitingQcStep = g.steps.find((st) => isStepActivelyWaitingQc(st, g.steps)) || null;

              return (
                <React.Fragment key={g.order_id}>
                  {/* Dòng chính: 1 Dòng = 1 Lệnh Sản Xuất */}
                  <tr className="border-b border-slate-200 dark:border-slate-800 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 align-top">
                    {/* Cột 1: Thông tin Lệnh SX, Sản phẩm & Lô */}
                    <td className="px-3 py-3 text-xs min-w-[220px] max-w-[290px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-extrabold text-sky-700 dark:text-sky-400">
                          {g.order_code}
                        </span>
                        <StatusBadge status={g.order_status} />
                      </div>
                      <div className="mt-0.5 text-xs font-bold text-slate-900 dark:text-slate-100 leading-snug">
                        <span className="font-mono">{g.product_code}</span>
                        {g.product_name ? <span className="font-medium"> — {g.product_name}</span> : null}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Lô: <b className="font-mono text-slate-800 dark:text-slate-200">{g.lot_code ?? "Chưa cấp"}</b> ({fmtQty(g.planned_qty)} {g.uom})
                      </div>
                      {g.kd_po_code && (
                        <div className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 mt-0.5">
                          📦 PO: {g.kd_po_code} ({g.internal_order_code})
                        </div>
                      )}
                      <div className="mt-1">
                        {g.planned_date ? (
                          <span className="inline-flex items-center gap-1 rounded bg-sky-100/80 dark:bg-sky-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 dark:text-sky-300">
                            📅 Lịch SX: {fmtDate(g.planned_date)}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-100/80 dark:bg-amber-950/50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                            ⏳ Chưa xếp lịch ngày
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Cột 2: Người tham gia sản xuất (Phụ trách chính mặc định + Nhân sự tham gia hỗ trợ do Trưởng nhóm phân công) */}
                    <td className="px-3 py-3 text-xs min-w-[280px] max-w-[340px] space-y-2">
                      {/* Phụ trách chính */}
                      <div className="space-y-0.5">
                        <div className="flex items-center justify-between gap-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">
                          <span>👤 Phụ trách chính</span>
                          {isBomDefault && (
                            <span className="px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-semibold">
                              mặc định BOM
                            </span>
                          )}
                        </div>
                        <select
                          className={`${inputClass} !py-1 text-xs font-semibold`}
                          value={ordEdit.assigned_to_name}
                          onChange={(e) => {
                            const nextPrimary = e.target.value;
                            setOrderAssignEdits((prev) => ({
                              ...prev,
                              [g.order_id]: {
                                ...ordEdit,
                                assigned_to_name: nextPrimary,
                                participant_names: ordEdit.participant_names.filter(
                                  (p) => normalizeKitStaffKey(p) !== normalizeKitStaffKey(nextPrimary)
                                ),
                              },
                            }));
                          }}
                        >
                          <option value="">-- Chọn người phụ trách chính --</option>
                          {prodStaffOptions.map((op) => (
                            <option key={op} value={op}>
                              👨‍🔬 {op}
                            </option>
                          ))}
                          {ordEdit.assigned_to_name && !prodStaffOptions.includes(ordEdit.assigned_to_name) && (
                            <option value={ordEdit.assigned_to_name}>{ordEdit.assigned_to_name}</option>
                          )}
                        </select>
                      </div>

                      {/* Nhân sự tham gia hỗ trợ */}
                      <div className="space-y-1">
                        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                          🤝 Nhân sự tham gia hỗ trợ (Trưởng nhóm phân công thêm)
                        </div>
                        {ordEdit.participant_names.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {ordEdit.participant_names.map((p) => (
                              <span
                                key={p}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-[11px] font-semibold text-indigo-800 dark:text-indigo-200"
                              >
                                <span>{p}</span>
                                <button
                                  type="button"
                                  title="Gỡ nhân sự tham gia này"
                                  className="text-indigo-500 hover:text-rose-600 font-bold cursor-pointer"
                                  onClick={() =>
                                    setOrderAssignEdits((prev) => ({
                                      ...prev,
                                      [g.order_id]: {
                                        ...ordEdit,
                                        participant_names: ordEdit.participant_names.filter((x) => x !== p),
                                      },
                                    }))
                                  }
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                        <select
                          className={`${inputClass} !py-1 text-[11px] text-slate-600 dark:text-slate-300`}
                          value=""
                          onChange={(e) => {
                            const nextSup = e.target.value;
                            if (!nextSup) return;
                            setOrderAssignEdits((prev) => ({
                              ...prev,
                              [g.order_id]: {
                                ...ordEdit,
                                participant_names: [...ordEdit.participant_names, nextSup],
                              },
                            }));
                          }}
                        >
                          <option value="">+ Phân công thêm nhân sự tham gia...</option>
                          {availableExtraStaff.map((op) => (
                            <option key={op} value={op}>
                              🤝 {op}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Ca trực & Nút Lưu */}
                      <div className="flex items-center gap-1">
                        <select
                          className={`${inputClass} !py-1 text-[11px]`}
                          value={ordEdit.shift_code}
                          onChange={(e) =>
                            setOrderAssignEdits((prev) => ({
                              ...prev,
                              [g.order_id]: { ...ordEdit, shift_code: e.target.value },
                            }))
                          }
                        >
                          {Object.entries(SHIFT_LABELS).map(([k, lbl]) => (
                            <option key={k} value={k}>
                              {lbl}
                            </option>
                          ))}
                        </select>
                        <Button
                          variant="secondary"
                          className="!px-2.5 !py-1 !text-[11px] shrink-0"
                          disabled={savingOrderId === g.order_id}
                          title="Lưu người phụ trách chính, nhân sự tham gia, ca trực và ngày lịch sản xuất cho lệnh này"
                          onClick={() =>
                            handleAssignWholeOrder(g.order_id, {
                              assigned_to_name: ordEdit.assigned_to_name,
                              participant_names: ordEdit.participant_names,
                              shift_code: ordEdit.shift_code,
                              planned_date: ordEdit.planned_date || selectedPlanDate,
                            })
                          }
                        >
                          {savingOrderId === g.order_id ? "..." : "💾 Lưu"}
                        </Button>
                      </div>
                    </td>

                    {/* Cột 3: Thanh tiến trình các bước công đoạn */}
                    <td className="px-3 py-3 text-xs min-w-[230px]">
                      <div className="flex flex-wrap items-center gap-1 mb-1.5">
                        {g.steps.map((st) => {
                          const isDone = st.status === "DONE" || st.status === "SKIPPED";
                          const isCurr = currentStep?.id === st.id;
                          const isWaitQc = isStepActivelyWaitingQc(st, g.steps);
                          return (
                            <span
                              key={st.id}
                              title={`Bước #${st.seq}: ${st.step_name} (${st.assigned_to_name || "Chưa phân công"})`}
                              className={`px-2 py-0.5 rounded-md font-mono text-[11px] font-bold border ${
                                isWaitQc
                                  ? "bg-amber-200 text-amber-950 border-amber-400"
                                  : isDone
                                    ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800"
                                    : isCurr
                                      ? "bg-sky-600 text-white border-sky-600 shadow-xs"
                                      : "bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700"
                              }`}
                            >
                              {isDone ? "✓" : isCurr ? "●" : "○"} #{st.seq}
                            </span>
                          );
                        })}
                        <span className="ml-1 font-mono text-[11px] font-bold text-slate-600 dark:text-slate-300">
                          ({doneCnt}/{g.steps.length})
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                        <div
                          className="h-full bg-emerald-600 transition-all"
                          style={{ width: `${g.steps.length ? Math.round((doneCnt / g.steps.length) * 100) : 0}%` }}
                        />
                      </div>
                    </td>

                    {/* Cột 4: Bước hiện tại đang triển khai & Cổng QC */}
                    <td className="px-3 py-3 text-xs min-w-[220px]">
                      {currentStep ? (
                        <div className="space-y-1">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            Bước #{currentStep.seq}: {currentStep.step_name}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge status={currentStep.status} />
                            {currentStep.assigned_to_name && (
                              <span className="text-[11px] text-sky-700 dark:text-sky-300 font-semibold">
                                👨‍🔬 {matchStaffToCanonicalOption(currentStep.assigned_to_name, prodStaffOptions)}
                              </span>
                            )}
                          </div>
                          {activeWaitingQcStep && (
                            <div className="mt-1.5 p-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 space-y-1.5">
                              <div className="text-[11px] font-bold text-amber-900 dark:text-amber-200">
                                🛡️ Đang ở Cổng QC xen kẽ (Bước #{activeWaitingQcStep.seq})
                              </div>
                              <input
                                className={`${inputClass} !py-1 text-[11px]`}
                                placeholder="Ghi chú xác nhận QC (VD: pH=8.32 đạt)..."
                                value={qcGateNotes[activeWaitingQcStep.id] ?? activeWaitingQcStep.qc_gate_note ?? ""}
                                onChange={(e) =>
                                  setQcGateNotes((prev) => ({ ...prev, [activeWaitingQcStep.id]: e.target.value }))
                                }
                              />
                              <div className="flex flex-wrap gap-1">
                                <Button
                                  variant="secondary"
                                  onClick={() => onVerifyQcGate(g.order_id, activeWaitingQcStep, "REQUEST_QC")}
                                >
                                  📤 Gửi chờ QC
                                </Button>
                                <Button onClick={() => onVerifyQcGate(g.order_id, activeWaitingQcStep, "PASS")}>
                                  🛡️ QC Thông qua
                                </Button>
                                <Button
                                  variant="danger"
                                  onClick={() => onVerifyQcGate(g.order_id, activeWaitingQcStep, "REJECT")}
                                >
                                  ❌ Từ chối
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="inline-flex items-center rounded-lg bg-emerald-100 dark:bg-emerald-950/60 px-2.5 py-1 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                          ✅ Đã hoàn tất cả {g.steps.length} bước EBR
                        </span>
                      )}
                    </td>

                    {/* Cột 5: Thao tác điều độ */}
                    <td className="px-3 py-3 text-xs whitespace-nowrap">
                      <div className="inline-flex items-center gap-1 whitespace-nowrap">
                        <Button
                          variant="secondary"
                          className="!px-2 !py-0.5 !text-[11px]"
                          title="Xem chi tiết các bước công đoạn và phân công nhân viên theo từng bước"
                          onClick={() =>
                            setExpandedOrderIds((prev) => ({ ...prev, [g.order_id]: !prev[g.order_id] }))
                          }
                        >
                          {isExpanded ? "▴ Thu gọn" : `▾ ${g.steps.length} bước`}
                        </Button>
                        <Button
                          variant="ghost"
                          className="!px-2 !py-0.5 !text-[11px]"
                          title="Mở chi tiết Hồ sơ Lô điện tử (EBR)"
                          onClick={() => onOpenOrderEbr(g.order_id)}
                        >
                          🔎 EBR
                        </Button>
                        {g.planned_date && (
                          <Button
                            variant="ghost"
                            className="!px-2 !py-0.5 !text-[11px] text-rose-600 dark:text-rose-400"
                            onClick={() => handleAssignWholeOrder(g.order_id, { unschedule: true })}
                            title="Rút lệnh sản xuất này khỏi kế hoạch ngày để chuyển sang ngày khác"
                          >
                            🗓️ Bỏ lịch
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>

                  {/* Các dòng con (từng bước công đoạn) chỉ hiện khi bấm "▾ X bước" */}
                  {isExpanded &&
                    g.steps.map((s) => {
                      const opEdit = operatorEdits[s.id] ?? {
                        assigned_to_name: matchStaffToCanonicalOption(
                          s.assigned_to_name ?? g.primary_assignee ?? "",
                          prodStaffOptions
                        ),
                        shift_code: s.shift_code ?? g.primary_shift ?? "CA_SANG",
                        planned_date: s.planned_date
                          ? String(s.planned_date).slice(0, 10)
                          : g.planned_date || selectedPlanDate,
                      };
                      const stepWaitingQc = isStepActivelyWaitingQc(s, g.steps);
                      return (
                        <tr
                          key={s.id}
                          className="bg-slate-50/90 dark:bg-slate-900/60 border-b border-slate-100 dark:border-slate-800/60 text-xs"
                        >
                          <td className="pl-7 pr-3 py-2 text-[11px] font-mono text-slate-500">
                            ↳ Bước #{s.seq} ({s.step_code})
                          </td>
                          <td className="px-3 py-2 space-y-1">
                            <div className="flex items-center gap-1">
                              <select
                                className={`${inputClass} !py-1 text-[11px]`}
                                value={opEdit.assigned_to_name}
                                onChange={(e) =>
                                  setOperatorEdits((prev) => ({
                                    ...prev,
                                    [s.id]: { ...opEdit, assigned_to_name: e.target.value },
                                  }))
                                }
                              >
                                <option value="">-- Nhân viên bước #{s.seq} --</option>
                                {prodStaffOptions.map((op) => (
                                  <option key={op} value={op}>
                                    {op}
                                  </option>
                                ))}
                                {opEdit.assigned_to_name && !prodStaffOptions.includes(opEdit.assigned_to_name) && (
                                  <option value={opEdit.assigned_to_name}>{opEdit.assigned_to_name}</option>
                                )}
                              </select>
                              <select
                                className={`${inputClass} !py-1 text-[11px] !w-36`}
                                value={opEdit.shift_code}
                                onChange={(e) =>
                                  setOperatorEdits((prev) => ({
                                    ...prev,
                                    [s.id]: { ...opEdit, shift_code: e.target.value },
                                  }))
                                }
                              >
                                {Object.entries(SHIFT_LABELS).map(([k, lbl]) => (
                                  <option key={k} value={k}>
                                    {lbl}
                                  </option>
                                ))}
                              </select>
                              <Button variant="ghost" onClick={() => onAssignOperator(s.order_id, s)}>
                                Lưu bước
                              </Button>
                            </div>
                          </td>
                          <td className="px-3 py-2" colSpan={2}>
                            <div className="font-semibold text-slate-800 dark:text-slate-100">
                              Bước #{s.seq}: {s.step_name}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {STEP_CATEGORY_LABELS[s.category] ?? s.category}
                              {s.started_at ? ` · Bắt đầu: ${fmtDateTime(s.started_at)}` : " · Chưa bắt đầu"}
                              {s.completed_at ? ` · Hoàn tất: ${fmtDateTime(s.completed_at)}` : ""}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusBadge status={s.status} />
                              {stepWaitingQc && (
                                <Button onClick={() => onVerifyQcGate(s.order_id, s, "PASS")}>
                                  🛡️ QC Thông qua
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </React.Fragment>
              );
            })}
          </Table>
          <Pager page={safeDailyPage} pageSize={DAILY_PAGE_SIZE} total={scheduledOrdersForView.length} onPage={setDailyPage} />
          </>
        )}
      </Card>

      {/* Bảng 2 (Phụ, thu gọn được): Tổng hợp khối lượng lệnh theo từng Nhân sự tham gia */}
      {operatorStats.length > 0 && (
        <Card
          title={`2. Tổng Hợp Khối Lượng Theo Nhân Sự Tham Gia (${operatorStats.length} nhân sự)`}
          actions={
            <Button variant="ghost" onClick={() => setShowStaffSummary((v) => !v)}>
              {showStaffSummary ? "Thu gọn" : "Mở bảng tổng hợp"}
            </Button>
          }
        >
          {showStaffSummary && (
            <Table
              head={[
                "Nhân sự sản xuất",
                "Ca chính",
                "Lệnh phụ trách chính",
                "Lệnh tham gia hỗ trợ",
                "Tiến độ bước (phụ trách)",
              ]}
            >
              {operatorStats.map((op) => {
                const pct = op.totalSteps ? Math.round((op.done / op.totalSteps) * 100) : 0;
                const primaryList = Array.from(op.primaryOrderCodes);
                const supportList = Array.from(op.supportOrderCodes);
                return (
                  <tr
                    key={op.key}
                    className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                    onClick={() => setDailySearch(op.name === "Chưa phân công" ? "" : op.name)}
                    title="Bấm để lọc danh sách lệnh ở Bảng 1 theo nhân sự này"
                  >
                    <td className="px-3 py-2 text-xs font-bold text-sky-800 dark:text-sky-300">👨‍🔬 {op.name}</td>
                    <td className="px-3 py-2 text-xs">{op.shift}</td>
                    <td className="px-3 py-2 text-xs font-mono text-indigo-700 dark:text-indigo-300">
                      {primaryList.length > 0 ? (
                        <>
                          <b>{primaryList.length} lệnh</b> ({primaryList.join(", ")})
                        </>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs font-mono text-violet-700 dark:text-violet-300">
                      {supportList.length > 0 ? (
                        <>
                          <b>{supportList.length} lệnh</b> ({supportList.join(", ")})
                        </>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      <div className="flex items-center gap-2">
                        <div className="w-24 h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                          <div className="h-full bg-emerald-600" style={{ width: `${pct}%` }} />
                        </div>
                        <span className="font-mono font-semibold">
                          {op.done}/{op.totalSteps} ({pct}%)
                        </span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </Table>
          )}
        </Card>
      )}
    </div>
  );
}

function ConsumptionRow({
  row,
  locked,
  canSwapLot,
  materialsIssued,
  availableLots,
  onSave,
  onSwapLot,
}: {
  row: any;
  locked: boolean;
  canSwapLot: boolean;
  materialsIssued: boolean;
  availableLots: any[];
  onSave: (row: any, actual: string, reason: string) => void;
  onSwapLot: (consumptionId: string, newLotId: string, reason: string) => Promise<boolean>;
}) {
  const [actual, setActual] = useState(String(row.actual_qty ?? row.planned_qty));
  const [reason, setReason] = useState(row.variance_reason ?? "");
  const [swapping, setSwapping] = useState(false);
  const [newLotId, setNewLotId] = useState<string>(availableLots[0]?.lot_id ?? "");
  const [swapReason, setSwapReason] = useState("");
  const [swapBusy, setSwapBusy] = useState(false);

  useEffect(() => {
    setActual(String(row.actual_qty ?? row.planned_qty));
    setReason(row.variance_reason ?? "");
  }, [row.actual_qty, row.planned_qty, row.variance_reason]);

  useEffect(() => {
    if (!availableLots.some((l) => l.lot_id === newLotId)) {
      setNewLotId(availableLots[0]?.lot_id ?? "");
    }
  }, [availableLots, newLotId]);

  const variance = Number(row.variance_pct || 0);
  const submitSwap = async () => {
    if (!newLotId || swapReason.trim().length < 3 || swapBusy) return;
    setSwapBusy(true);
    const ok = await onSwapLot(row.id, newLotId, swapReason.trim());
    setSwapBusy(false);
    if (ok) {
      setSwapping(false);
      setSwapReason("");
    }
  };

  return (
    <tr>
      <td className="px-3 py-2 text-xs">
        <div className="font-medium">Hộp {row.box_no}</div>
        <div className="text-stone-500">{ROLE_LABELS[row.component_role] ?? row.component_role}</div>
      </td>
      <td className="px-3 py-2 text-xs">
        <span className="font-mono font-semibold">{row.item_code}</span> — {row.item_name}
      </td>
      <td className="px-3 py-2 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold text-slate-900 dark:text-slate-100">{row.lot_code || "—"}</span>
          {row.expiry_date && <span>(HSD: {fmtDate(row.expiry_date)})</span>}
          {row.location_code && <span className="text-slate-500">[{row.location_code}]</span>}
          {row.expiry_shorter_than_product && (
            <span className="inline-block px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-300 font-sans font-semibold">
              ⚠️ HSD NVL &lt; HSD Kit
            </span>
          )}
          {canSwapLot && (
            <Button
              type="button"
              variant="ghost"
              className="!px-2 !py-0.5 text-[11px] font-sans"
              onClick={() => setSwapping((v) => !v)}
            >
              {swapping ? "Đóng" : "🔄 Đổi lô"}
            </Button>
          )}
        </div>
        {row.stock_document_code && (
          <div className="mt-0.5 text-[11px] font-sans text-emerald-700 dark:text-emerald-400">
            Phiếu xuất: <span className="font-mono font-semibold">{row.stock_document_code}</span>
          </div>
        )}
        {swapping && (
          <div className="mt-2 p-2.5 rounded-lg border border-sky-300 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/40 font-sans space-y-2">
            <div className="text-[11px] text-sky-900 dark:text-sky-200 leading-snug">
              {materialsIssued
                ? "Lệnh đã xuất kho: Hệ thống sẽ tự động lập Phiếu nhập hoàn kho (NK) cho lô cũ và Phiếu xuất kho mới (XK) cho lô mới."
                : "Lệnh đang giữ chỗ: Hệ thống sẽ nhả giữ chỗ lô cũ và giữ chỗ sang lô mới."}
            </div>
            {availableLots.length === 0 ? (
              <div className="text-[11px] text-rose-700 dark:text-rose-300 font-medium">
                Kho hiện không còn lô RELEASED khả dụng nào khác của vật tư này để đổi.
              </div>
            ) : (
              <>
                <select
                  className={`${inputClass} w-full text-xs`}
                  value={newLotId}
                  onChange={(e) => setNewLotId(e.target.value)}
                >
                  {availableLots.map((l) => (
                    <option key={l.lot_id} value={l.lot_id}>
                      {l.lot_code}
                      {l.is_substitute ? ` [Thay thế: ${l.item_code}]` : ""} · HSD: {fmtDate(l.expiry_date)} · Khả dụng:{" "}
                      {fmtQty(l.available)} {l.base_uom} [{l.location_code}]
                      {l.expiry_shorter_than_product ? " ⚠️ HSD < Kit" : ""}
                    </option>
                  ))}
                </select>
                <input
                  className={`${inputClass} w-full text-xs`}
                  placeholder="Lý do đổi lô (bắt buộc, VD: Tránh HSD ngắn / Đổi lọ nguyên)..."
                  value={swapReason}
                  onChange={(e) => setSwapReason(e.target.value)}
                />
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    disabled={swapBusy || !newLotId || swapReason.trim().length < 3}
                    onClick={submitSwap}
                  >
                    {swapBusy ? "Đang xử lý..." : "Xác nhận đổi lô"}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setSwapping(false)}>
                    Hủy
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </td>
      <td className="px-3 py-2 text-xs">
        {fmtQty(row.planned_qty)} {row.uom}
      </td>
      <td className="px-3 py-2 text-xs">
        {fmtQty(row.issued_qty)} {row.uom}
      </td>
      <td className="px-3 py-2 text-xs">
        <div className="flex items-center gap-1">
          <input
            type="number"
            step="any"
            disabled={locked}
            className={`${inputClass} w-24`}
            value={actual}
            onChange={(e) => setActual(e.target.value)}
          />
          <input
            disabled={locked}
            className={`${inputClass} w-36`}
            placeholder="Lý do chênh lệch"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          {!locked && (
            <Button variant="ghost" onClick={() => onSave(row, actual, reason)}>
              Lưu ({variance > 0 ? `+${variance}%` : `${variance}%`})
            </Button>
          )}
        </div>
      </td>
    </tr>
  );
}
