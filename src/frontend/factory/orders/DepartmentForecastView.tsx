"use client";

import React, { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, fmtDate, fmtQty } from "../api";
import { Button, Card, Empty, ErrorNote, inputClass, Pager, StatusBadge, Table, usePagination } from "../ui";
import { findAccessorySet } from "@/frontend/utils/extractionAccessories";
import { ForecastQuarterStatsView } from "./ForecastQuarterStatsView";
import { quarterOfDate } from "@/factory/intake/forecastQuarter";

interface IntakeOrderSummary {
  id: string;
  code: string;
  kd_po_code: string;
  kd_so_code?: string | null;
  requested_date: string | null;
  committed_date: string | null;
  notes?: string | null;
  status: string;
  created_at: string;
  org_unit_name: string;
  module_key: string;
  line_count: number;
  items_summary?: string | null;
  forecast_year?: number | null;
  forecast_quarter?: number | null;
}

interface IntakeOrderDetail {
  id: string;
  code: string;
  kd_po_code: string;
  requested_date: string | null;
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
    accessory_set?: string | null;
  }[];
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
  product_line_count?: number;
  products_without_bom?: {
    line_no: number;
    product_code: string;
    product_name: string | null;
    qty: number;
    unit: string | null;
    reason: "NO_ITEM" | "NO_BOM";
  }[];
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

function isForecastOrder(r: { kd_po_code?: string | null; notes?: string | null }): boolean {
  return (
    String(r.kd_po_code || "").toUpperCase().startsWith("FC-") ||
    String(r.notes || "").toUpperCase().includes("FORECAST")
  );
}

/** Parse "AEP-01 (30 Hộp), DD-007 (10 Chai)" -> Map<SKU_UPPER, totalQty> */
function aggregateActualQtyFromSummaries(orders: IntakeOrderSummary[]): Map<string, { qty: number; poCodes: string[] }> {
  const map = new Map<string, { qty: number; poCodes: string[] }>();
  const re = /([A-Za-z0-9._-]+)\s*\(\s*([\d.,]+)/g;
  for (const ord of orders) {
    const summary = String(ord.items_summary || "");
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((m = re.exec(summary)) !== null) {
      const code = m[1].trim().toUpperCase();
      const qty = Number(m[2].replace(",", "."));
      if (!code || !Number.isFinite(qty) || qty <= 0) continue;
      const cur = map.get(code) ?? { qty: 0, poCodes: [] };
      cur.qty = Math.round((cur.qty + qty) * 1e4) / 1e4;
      if (ord.kd_po_code && !cur.poCodes.includes(ord.kd_po_code)) cur.poCodes.push(ord.kd_po_code);
      map.set(code, cur);
    }
  }
  return map;
}

export function DepartmentForecastView({
  moduleKey,
  deptLabel,
}: {
  moduleKey: "KIT" | "DEVICE" | "OLIGO";
  deptLabel: string;
}) {
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mrpProductFilter, setMrpProductFilter] = useState<string | null>(null);
  const [prMode, setPrMode] = useState<"SHORTAGE_ONLY" | "FULL_GROSS">("SHORTAGE_ONLY");
  const [bufferPct, setBufferPct] = useState("5");
  const [createdPrBanner, setCreatedPrBanner] = useState<{ pr_code: string; message: string } | null>(null);
  const mrpRef = useRef<HTMLDivElement | null>(null);

  const ordersQuery = useQuery({
    queryKey: ["factory", "dept-forecasts", moduleKey],
    queryFn: () => api<IntakeOrderSummary[]>("/api/factory/intake/orders"),
  });

  const deptOrders = useMemo(
    () => (ordersQuery.data ?? []).filter((r) => r.module_key === moduleKey),
    [ordersQuery.data, moduleKey]
  );

  const forecasts = useMemo(
    () => deptOrders.filter((r) => isForecastOrder(r)),
    [deptOrders]
  );

  const actualOrders = useMemo(
    () =>
      deptOrders.filter(
        (r) => !isForecastOrder(r) && !["CANCELLED", "REJECTED"].includes(String(r.status || "").toUpperCase())
      ),
    [deptOrders]
  );

  const activeForecast = forecasts.find((f) => f.id === selectedId) ?? forecasts[0] ?? null;

  // Chỉ đối chiếu với PO thực tế nhận trong cùng quý của phiếu Forecast (giờ VN); phiếu chưa gán quý thì cộng mọi PO như trước
  const fcYear = activeForecast?.forecast_year ?? null;
  const fcQuarter = activeForecast?.forecast_quarter ?? null;
  const quarterActualOrders = useMemo(() => {
    if (!fcYear || !fcQuarter) return actualOrders;
    return actualOrders.filter((r) => {
      const t = Date.parse(r.created_at);
      if (!Number.isFinite(t)) return false;
      const q = quarterOfDate(new Date(t + 7 * 3600 * 1000).toISOString());
      return q?.year === fcYear && q?.quarter === fcQuarter;
    });
  }, [actualOrders, fcYear, fcQuarter]);

  const actualQtyBySku = useMemo(() => aggregateActualQtyFromSummaries(quarterActualOrders), [quarterActualOrders]);

  const detailQuery = useQuery({
    queryKey: ["factory", "dept-forecast-detail", activeForecast?.id],
    queryFn: () => api<IntakeOrderDetail>(`/api/factory/intake/orders/${activeForecast!.id}`),
    enabled: Boolean(activeForecast?.id),
  });

  const mrpQuery = useQuery({
    queryKey: ["factory", "order-mrp", activeForecast?.id],
    queryFn: () => api<ForecastMrpResponse>(`/api/factory/intake/ops?mrp_order_id=${activeForecast!.id}`),
    enabled: Boolean(activeForecast?.id),
  });

  const createPrMut = useMutation({
    mutationFn: () =>
      api<{ pr_id: string; pr_code: string; line_count: number; message: string }>("/api/factory/intake/ops", {
        method: "POST",
        idempotent: true,
        json: {
          op: "create_pr_from_order_mrp",
          order_id: activeForecast!.id,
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

  const lines = detailQuery.data?.lines ?? [];
  const linesPg = usePagination(lines, 15, [activeForecast?.id]);

  const allMrpComponents = mrpQuery.data?.components ?? [];
  const filteredMrpComponents = useMemo(() => {
    if (!mrpProductFilter) return allMrpComponents;
    const fUp = mrpProductFilter.trim().toUpperCase();
    return allMrpComponents.filter((c) =>
      (c.used_by_products ?? []).some((p) => {
        const pUp = String(p || "").trim().toUpperCase();
        return pUp === fUp || pUp.startsWith(`${fUp} `) || pUp.startsWith(`${fUp}(`) || pUp.startsWith(`${fUp}.`);
      })
    );
  }, [allMrpComponents, mrpProductFilter]);
  const mrpPg = usePagination(filteredMrpComponents, 15, [activeForecast?.id, mrpProductFilter]);
  const productsWithoutBom = mrpQuery.data?.products_without_bom ?? [];
  const noBomCodes = useMemo(() => new Set(productsWithoutBom.map((p) => p.product_code.toUpperCase())), [productsWithoutBom]);
  const shortageCount = mrpQuery.data?.shortage_count ?? 0;

  // Nếu MRP vừa tự động thu hồi thêm dòng sản phẩm Kit bị phân luồng nhầm từ phiếu Forecast -DEVICE / -OLIGO cùng đợt, nạp lại chi tiết dòng SP
  React.useEffect(() => {
    const mrpLineCount = mrpQuery.data?.product_line_count;
    if (typeof mrpLineCount === "number" && detailQuery.data && mrpLineCount !== (detailQuery.data.lines?.length ?? 0)) {
      detailQuery.refetch();
    }
  }, [mrpQuery.data?.product_line_count, detailQuery.data?.lines?.length]);

  /** Nổ BOM toàn bộ: bỏ lọc từng mã, tính lại và cuộn tới Bảng 2 (tổng hợp NVL của tất cả mã SP trong Forecast). */
  const explodeAll = () => {
    setMrpProductFilter(null);
    mrpQuery.refetch();
    setTimeout(() => mrpRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };

  const exportForecastMrpExcel = async () => {
    if (!activeForecast) return;
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();

      // Sheet 1: Nhu cầu NVL & Thiếu hụt cần mua (MRP)
      const mrpRows = filteredMrpComponents;
      const mrpAoA: any[][] = [
        [
          "STT",
          "Mã NVL / Linh kiện",
          "Tên NVL / Linh kiện",
          "Nhóm",
          "Phục vụ Mã SP (Forecast)",
          "ĐVT",
          "Tổng Nhu Cầu BOM",
          "Tồn Khả Dụng (Kho Phòng + Tổng)",
          "Đang Đặt (PR/PO)",
          "Thiếu Cần Mua",
          "Trạng thái",
          "Ghi chú gửi P.SX",
        ],
      ];
      mrpRows.forEach((c, idx) => {
        const grpLabel =
          c.source_type === "PACKAGING"
            ? "Bao bì / Cấp kèm"
            : c.source_type === "SUBCONTRACT"
              ? "Gia công"
              : c.source_type === "BUY"
                ? "Linh kiện"
                : "Hóa chất / NVL";
        mrpAoA.push([
          idx + 1,
          c.component_code || "",
          c.component_name || "",
          grpLabel,
          (c.used_by_products ?? []).join(", "),
          c.uom || "",
          Number(c.gross_required_qty) || 0,
          Number(c.total_available_qty) || 0,
          Number(c.open_pr_po_qty) || 0,
          Number(c.net_shortage_qty) || 0,
          c.net_shortage_qty > 0 ? "Cần mua" : "Đủ tồn",
          "",
        ]);
      });
      const wsMrp = XLSX.utils.aoa_to_sheet(mrpAoA);
      wsMrp["!cols"] = [
        { wch: 5 },
        { wch: 18 },
        { wch: 36 },
        { wch: 18 },
        { wch: 28 },
        { wch: 9 },
        { wch: 16 },
        { wch: 18 },
        { wch: 15 },
        { wch: 15 },
        { wch: 12 },
        { wch: 30 },
      ];
      XLSX.utils.book_append_sheet(wb, wsMrp, "Nhu_Cau_NVL_Can_Mua");

      // Sheet 2: Danh mục Sản phẩm trong phiếu Forecast
      const spAoA: any[][] = [
        [
          "STT",
          "Mã SP",
          "Tên Sản phẩm",
          "ĐVT",
          "SL Forecast",
          "Trạng thái Định mức BOM",
          "Đặt thực tế qua PO",
          "Còn lại so với Forecast",
          "Tiến độ (%)",
          "Ghi chú gửi P.SX",
        ],
      ];
      lines.forEach((l, idx) => {
        const sku = String(l.item_code || l.kd_item_code || "").trim().toUpperCase();
        const accSet = l.accessory_set ? findAccessorySet(l.accessory_set) : null;
        const displayCode = accSet ? `${sku}.${accSet.variant}` : sku;
        const fcQty = Number(l.qty) || 0;
        const isMissingBom = noBomCodes.has(displayCode.toUpperCase()) || noBomCodes.has(sku);
        const actual = actualQtyBySku.get(sku) ?? { qty: 0, poCodes: [] };
        const remain = Math.max(0, Math.round((fcQty - actual.qty) * 1e4) / 1e4);
        const pct = fcQty > 0 ? Math.min(100, Math.round((actual.qty / fcQty) * 100)) : 0;
        spAoA.push([
          idx + 1,
          displayCode,
          l.kd_item_name || "",
          l.kd_unit || l.base_uom || "",
          fcQty,
          isMissingBom ? "Chưa có BOM" : "Đã nổ BOM",
          actual.qty,
          remain,
          pct,
          "",
        ]);
      });
      const wsSp = XLSX.utils.aoa_to_sheet(spAoA);
      wsSp["!cols"] = [
        { wch: 5 },
        { wch: 16 },
        { wch: 38 },
        { wch: 10 },
        { wch: 14 },
        { wch: 18 },
        { wch: 16 },
        { wch: 18 },
        { wch: 12 },
        { wch: 28 },
      ];
      XLSX.utils.book_append_sheet(wb, wsSp, "Danh_Muc_SP_Forecast");

      // Sheet 3 (nếu có): Danh sách Mã SP trong Forecast chưa có định mức BOM trong hệ thống
      if (productsWithoutBom.length > 0) {
        const missingAoA: any[][] = [
          ["STT", "Dòng Forecast", "Mã SP chưa có BOM", "Tên Sản phẩm", "ĐVT", "SL Forecast", "Nguyên nhân"],
          ...productsWithoutBom.map((p, idx) => [
            idx + 1,
            p.line_no,
            p.product_code || "",
            p.product_name || "",
            p.unit || "",
            Number(p.qty) || 0,
            p.reason === "NO_ITEM" ? "Chưa có mã trong Danh mục vật tư" : "Chưa khai báo công thức BOM",
          ]),
        ];
        const wsMissing = XLSX.utils.aoa_to_sheet(missingAoA);
        wsMissing["!cols"] = [{ wch: 5 }, { wch: 14 }, { wch: 20 }, { wch: 40 }, { wch: 10 }, { wch: 14 }, { wch: 32 }];
        XLSX.utils.book_append_sheet(wb, wsMissing, "SP_Chua_Co_BOM");
      }

      const dateTag = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
      const safeCode = String(activeForecast.kd_po_code || activeForecast.code || "Forecast").replace(/[^A-Za-z0-9_-]/g, "_");
      XLSX.writeFile(wb, `Forecast_MRP_${safeCode}_${dateTag}.xlsx`);
    } catch (e) {
      window.alert(`Không xuất được Excel Forecast: ${(e as Error).message}`);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-2xl border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/50 dark:bg-amber-950/20 px-4 py-3 text-xs text-amber-950 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
        <div>
          <b>📊 Forecast Quý &amp; Dự Trù Nguyên Vật Liệu — {deptLabel}:</b> Khu vực riêng để theo dõi bảng Forecast từ Kinh doanh, <b>nổ định mức BOM / lập PR dự trù NVL</b> và <b>đối chiếu với số lượng sản xuất thực tế qua các Đơn hàng (PO)</b>. Forecast không hiển thị ở danh sách PO sản xuất và không phát lệnh sản xuất.
        </div>
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(new CustomEvent("factory-switch-tab", { detail: { tab: "factory-orders" } }))
          }
          className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
        >
          Mở Đơn Nội Bộ → Forecast ↗
        </button>
      </div>

      <ErrorNote error={ordersQuery.error} />

      <ForecastQuarterStatsView defaultModule={moduleKey} />

      {forecasts.length === 0 ? (
        <Card title={`📊 Danh sách Forecast Quý — ${deptLabel} (0)`}>
          <Empty>
            Chưa có phiếu Forecast Quý nào được phân luồng cho <b>{deptLabel}</b>. Khi Phòng Kinh doanh lập Forecast tại phân hệ <b>Đơn Nội Bộ → Tab Forecast Quý</b>, dữ liệu dự trù sẽ tự động hiển thị tại đây.
          </Empty>
        </Card>
      ) : (
        <>
          {/* Thanh chọn phiếu Forecast Quý */}
          <Card title={`📊 Phiếu Forecast Quý đã nhận (${forecasts.length})`}>
            <div className="flex flex-wrap gap-2">
              {forecasts.map((f) => {
                const active = activeForecast?.id === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(f.id);
                      setMrpProductFilter(null);
                      setCreatedPrBanner(null);
                    }}
                    className={`px-3 py-2 rounded-xl border text-left transition cursor-pointer ${
                      active
                        ? "bg-amber-50 dark:bg-amber-950/50 border-amber-500 ring-2 ring-amber-200 dark:ring-amber-900"
                        : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    }`}
                  >
                    <div className="font-mono font-extrabold text-xs text-amber-900 dark:text-amber-200">
                      {f.kd_po_code} <span className="font-normal text-slate-400">({f.code})</span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {f.forecast_year && f.forecast_quarter ? (
                        <b className="text-amber-800 dark:text-amber-300">📅 Q{f.forecast_quarter}/{f.forecast_year} · </b>
                      ) : null}
                      {f.line_count} mã SP · Hạn dự trù: <b>{fmtDate(f.requested_date)}</b>
                    </div>
                  </button>
                );
              })}
            </div>
          </Card>

          {activeForecast && (
            <>
              {/* Bảng 1: Đối chiếu Forecast vs. Đặt hàng / Sản xuất thực tế qua Đơn hàng (PO) */}
              <Card
                title={`1. Đối chiếu Forecast (${activeForecast.kd_po_code}) vs. Sản lượng Đặt hàng Thực tế qua PO ${
                  fcYear && fcQuarter ? `trong Q${fcQuarter}/${fcYear}` : "(phiếu chưa gán quý — cộng mọi PO)"
                } (${lines.length} mã SP · ${quarterActualOrders.length} đơn PO thực tế)`}
                actions={
                  lines.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={exportForecastMrpExcel}
                        className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                        title="Xuất Excel danh mục SP Forecast và bảng nổ BOM NVL cần mua (có cột Ghi chú gửi P.SX)"
                      >
                        📊 Xuất Excel Forecast (.xlsx)
                      </button>
                      <Button onClick={explodeAll} disabled={mrpQuery.isFetching}>
                        {mrpQuery.isFetching ? "Đang nổ BOM…" : `📊 Nổ BOM toàn bộ Forecast (${lines.length} mã SP)`}
                      </Button>
                    </div>
                  )
                }
              >
                <ErrorNote error={detailQuery.error} />
                {detailQuery.isLoading ? (
                  <p className="text-xs text-slate-500 py-3">Đang tải danh mục sản phẩm Forecast…</p>
                ) : lines.length === 0 ? (
                  <Empty>Phiếu Forecast này chưa có dòng sản phẩm nào.</Empty>
                ) : (
                  <>
                    <Table
                      head={[
                        "#",
                        "Mã & Tên Sản phẩm",
                        "SL Forecast",
                        "Đặt thực tế qua PO",
                        "Còn lại so với Forecast",
                        "Tiến độ thực tế",
                        "BOM từng mã",
                      ]}
                    >
                      {linesPg.paged.map((l) => {
                        const sku = String(l.item_code || l.kd_item_code || "").trim().toUpperCase();
                        const accSet = l.accessory_set ? findAccessorySet(l.accessory_set) : null;
                        const filterKey = accSet ? `${sku}.${accSet.variant}` : sku;
                        const fcQty = Number(l.qty) || 0;
                        const actual = actualQtyBySku.get(sku) ?? { qty: 0, poCodes: [] };
                        const remain = Math.max(0, Math.round((fcQty - actual.qty) * 1e4) / 1e4);
                        const over = actual.qty > fcQty ? Math.round((actual.qty - fcQty) * 1e4) / 1e4 : 0;
                        const pct = fcQty > 0 ? Math.min(100, Math.round((actual.qty / fcQty) * 100)) : 0;
                        const isFiltered = mrpProductFilter === filterKey;
                        const noBom = noBomCodes.has(filterKey.toUpperCase());

                        return (
                          <tr key={l.id}>
                            <td className="py-2 pr-3 font-mono text-slate-400">{l.line_no}</td>
                            <td className="py-2 pr-3">
                              <div className="font-mono font-bold text-slate-900 dark:text-white">
                                {sku}
                                {accSet ? <span className="text-indigo-700 dark:text-indigo-300">.{accSet.variant}</span> : null}
                                {l.kd_item_name ? <span className="font-sans font-normal text-slate-600 dark:text-slate-300"> — {l.kd_item_name}</span> : null}
                              </div>
                              {accSet && (
                                <div className="text-[10px] font-mono text-indigo-700 dark:text-indigo-300 mt-0.5">
                                  Mã phụ {accSet.variant}: {accSet.items.map((i) => i.code).join(" + ")}
                                </div>
                              )}
                            </td>
                            <td className="py-2 pr-3 font-mono font-bold whitespace-nowrap">
                              {fmtQty(fcQty)} {l.kd_unit || l.base_uom || ""}
                            </td>
                            <td className="py-2 pr-3 whitespace-nowrap">
                              <div className="font-mono font-bold text-sky-700 dark:text-sky-400">
                                {fmtQty(actual.qty)} {l.kd_unit || l.base_uom || ""}
                              </div>
                              {actual.poCodes.length > 0 && (
                                <div className="text-[10px] font-mono text-slate-500 truncate max-w-[180px]" title={actual.poCodes.join(", ")}>
                                  PO: {actual.poCodes.slice(0, 2).join(", ")}{actual.poCodes.length > 2 ? ` +${actual.poCodes.length - 2}` : ""}
                                </div>
                              )}
                            </td>
                            <td className="py-2 pr-3 font-mono whitespace-nowrap">
                              {over > 0 ? (
                                <span className="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 font-bold text-[11px]">
                                  Vượt +{fmtQty(over)}
                                </span>
                              ) : (
                                <span className="text-slate-700 dark:text-slate-200 font-semibold">
                                  Còn {fmtQty(remain)}
                                </span>
                              )}
                            </td>
                            <td className="py-2 pr-3 min-w-[120px]">
                              <div className="flex items-center gap-1.5">
                                <div className="flex-1 h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                                  <div
                                    className={`h-full ${over > 0 ? "bg-rose-500" : pct >= 80 ? "bg-emerald-500" : "bg-sky-500"}`}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                                <span className="font-mono text-[11px] font-bold text-slate-600 dark:text-slate-300 w-9 text-right">
                                  {pct}%
                                </span>
                              </div>
                            </td>
                            <td className="py-2 pr-3 whitespace-nowrap">
                              {noBom ? (
                                <span
                                  className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-300"
                                  title="Mã này chưa có BOM trong Định mức Kit nên không tính được nhu cầu NVL"
                                >
                                  ⚠️ Chưa có định mức
                                </span>
                              ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setMrpProductFilter(isFiltered ? null : filterKey);
                                  setTimeout(() => mrpRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
                                }}
                                className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
                                  isFiltered
                                    ? "bg-amber-600 text-white border-amber-600"
                                    : "bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-100"
                                }`}
                              >
                                {isFiltered ? "✅ Đang lọc BOM mã này" : "🔍 Xem BOM mã này"}
                              </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </Table>
                    <Pager page={linesPg.page} pageSize={linesPg.pageSize} total={linesPg.total} onPage={linesPg.setPage} />
                  </>
                )}
              </Card>

              {/* Bảng 2: Bảng Nổ Định Mức BOM & Dự Trù Nguyên Vật Liệu (MRP) */}
              <div ref={mrpRef}>
                <Card
                  title={`2. Bảng Nổ Định Mức BOM & Dự Trù Nguyên Vật Liệu (MRP) — ${activeForecast.kd_po_code}`}
                  actions={
                    mrpQuery.data && (
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          className={`${inputClass} !w-52 !py-1 !text-xs`}
                          value={prMode}
                          onChange={(e) => setPrMode(e.target.value as "SHORTAGE_ONLY" | "FULL_GROSS")}
                        >
                          <option value="SHORTAGE_ONLY">Chỉ lập PR lượng THIẾU</option>
                          <option value="FULL_GROSS">Lập PR toàn bộ định mức Quý</option>
                        </select>
                        <div className="flex items-center gap-1 text-xs">
                          <span className="text-slate-500">+ Dự phòng (%):</span>
                          <input
                            className={`${inputClass} !w-14 !py-1 !text-xs text-center`}
                            inputMode="decimal"
                            value={bufferPct}
                            onChange={(e) => setBufferPct(e.target.value)}
                          />
                        </div>
                        <button
                          type="button"
                          disabled={filteredMrpComponents.length === 0}
                          onClick={exportForecastMrpExcel}
                          className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                          title="Xuất Excel bảng nhu cầu NVL & thiếu cần mua để note gửi P.SX"
                        >
                          📊 Xuất Excel NVL (.xlsx)
                        </button>
                        <Button
                          onClick={() => createPrMut.mutate()}
                          disabled={createPrMut.isPending || allMrpComponents.length === 0}
                        >
                          {createPrMut.isPending ? "Đang tạo PR…" : "🛒 Phát hành PR Dự trù → Cung Ứng"}
                        </Button>
                      </div>
                    )
                  }
                >
                  <ErrorNote error={mrpQuery.error ?? createPrMut.error} />
                  {createdPrBanner && (
                    <div className="mb-3 p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-800 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900 dark:text-emerald-200 font-bold">
                      <span>✅ {createdPrBanner.message}</span>
                      <button
                        type="button"
                        onClick={() =>
                          window.dispatchEvent(new CustomEvent("factory-switch-tab", { detail: { tab: "factory-purchase" } }))
                        }
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                      >
                        Mở Cung Ứng ({createdPrBanner.pr_code}) ↗
                      </button>
                    </div>
                  )}

                  {mrpQuery.data && !mrpProductFilter && (
                    <div className="mb-3 px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-950 dark:text-amber-200">
                      📊 <b>Tổng hợp toàn bộ Forecast:</b> {mrpQuery.data.product_line_count ?? lines.length} mã SP →{" "}
                      <b>{allMrpComponents.length} mã NVL gốc</b> (đã phân rã đa cấp BTP → nguyên liệu gốc, gộp theo mã, cộng nhu cầu, đối chiếu tồn Kho Phòng + Kho Tổng và PR/PO đang mở)
                      {" · "}
                      <b className={shortageCount > 0 ? "text-rose-700 dark:text-rose-300" : "text-emerald-700 dark:text-emerald-300"}>
                        {shortageCount} mã thiếu cần mua
                      </b>
                      {productsWithoutBom.length > 0 && (
                        <>
                          {" · "}
                          <b>{productsWithoutBom.length} mã SP chưa có định mức</b> (liệt kê cuối bảng)
                        </>
                      )}
                    </div>
                  )}

                  {mrpProductFilter && (
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-sky-50 dark:bg-sky-950/50 border border-sky-300 dark:border-sky-800 text-xs">
                      <span className="text-sky-900 dark:text-sky-200 font-semibold">
                        🔍 Đang lọc BOM riêng cho mã: <b className="font-mono">{mrpProductFilter}</b> ({filteredMrpComponents.length} / {allMrpComponents.length} mã NVL)
                      </span>
                      <button
                        type="button"
                        onClick={() => setMrpProductFilter(null)}
                        className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold cursor-pointer"
                      >
                        ✕ Xem toàn bộ Forecast ({allMrpComponents.length} mã NVL)
                      </button>
                    </div>
                  )}

                  {mrpQuery.isLoading ? (
                    <p className="text-xs text-slate-500 py-3">Đang nổ định mức BOM và đối chiếu tồn kho…</p>
                  ) : filteredMrpComponents.length === 0 ? (
                    <Empty>
                      {mrpProductFilter
                        ? `Mã ${mrpProductFilter} chưa có định mức BOM nguyên liệu nào.`
                        : "Chưa có dòng nguyên vật liệu định mức nào cho phiếu Forecast này."}
                    </Empty>
                  ) : (
                    <>
                      <Table
                        head={[
                          "Mã & Tên Nguyên Vật Liệu / Linh Kiện",
                          "Nhóm",
                          "Phục vụ Mã SP (Forecast)",
                          "Tổng Nhu Cầu BOM",
                          "Tồn Khả Dụng (Kho Phòng + Tổng)",
                          "Đang Đặt (PR/PO)",
                          "Thiếu Cần Mua",
                        ]}
                      >
                        {mrpPg.paged.map((c) => {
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
                                    ? "📦 Bao bì / Cấp kèm"
                                    : c.source_type === "SUBCONTRACT"
                                      ? "🔨 Gia công"
                                      : c.source_type === "BUY"
                                        ? "🛒 Linh kiện"
                                        : "🧪 Hóa chất / NVL"}
                                </span>
                              </td>
                              <td className="py-2 pr-3 text-[11px] font-mono text-slate-600 dark:text-slate-300 max-w-xs">
                                {c.used_by_products.join(", ")}
                              </td>
                              <td className="py-2 pr-3 font-mono font-bold whitespace-nowrap">
                                {fmtQty(c.gross_required_qty)} {c.uom}
                              </td>
                              <td className="py-2 pr-3 font-mono whitespace-nowrap">
                                {fmtQty(c.total_available_qty)} {c.uom}
                              </td>
                              <td className="py-2 pr-3 font-mono whitespace-nowrap text-slate-500">
                                {fmtQty(c.open_pr_po_qty)} {c.uom}
                              </td>
                              <td className="py-2 pr-3 whitespace-nowrap">
                                {isShort ? (
                                  <StatusBadge status="REJECTED" label={`Thiếu ${fmtQty(c.net_shortage_qty)} ${c.uom}`} />
                                ) : (
                                  <StatusBadge status="RELEASED" label="Đủ tồn kho" />
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </Table>
                      <Pager page={mrpPg.page} pageSize={mrpPg.pageSize} total={mrpPg.total} onPage={mrpPg.setPage} />
                    </>
                  )}

                  {!mrpProductFilter && productsWithoutBom.length > 0 && (
                    <details className="mt-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 px-3 py-2 text-xs">
                      <summary className="cursor-pointer font-bold text-slate-700 dark:text-slate-200">
                        ⚠️ {productsWithoutBom.length} mã SP chưa có định mức BOM — chưa tính vào bảng NVL ở trên
                      </summary>
                      <p className="mt-2 text-slate-500">
                        Bổ sung BOM tại phân hệ Định mức Kit (BOM &amp; Quy trình) rồi bấm lại <b>Nổ BOM toàn bộ Forecast</b>.
                      </p>
                      <ul className="mt-2 grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
                        {productsWithoutBom.map((p) => (
                          <li key={`${p.line_no}-${p.product_code}`} className="font-mono text-slate-700 dark:text-slate-300">
                            <b>{p.product_code}</b>
                            {p.product_name ? <span className="font-sans"> — {p.product_name}</span> : null} ({fmtQty(p.qty)} {p.unit || ""})
                            {p.reason === "NO_ITEM" && (
                              <span className="ml-1 font-sans text-rose-600 dark:text-rose-400">· chưa khớp mã SP nhà máy</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </Card>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
