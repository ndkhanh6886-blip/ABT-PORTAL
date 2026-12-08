"use client";

import React, { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, fmtDate, fmtQty, useDebouncedValue, useFactoryMe } from "../api";
import { Card, Empty, ErrorNote, inputClass, LOT_STATUS_LABEL, Pager, StatusBadge, Table } from "../ui";
import { LotPanel, type LotPanelMode } from "./LotPanel";
import { LotLabelPrintModal, type PrintableLotInfo } from "./LotLabelPrintModal";
import { MaterialWhereUsedPanel } from "./MaterialWhereUsedPanel";

export type StockItemGroup = "" | "RAW" | "SEMI_FINISHED" | "FINISHED";

export const STOCK_ITEM_TYPE_LABEL: Record<string, string> = {
  RAW_MATERIAL: "Nguyên liệu gốc",
  REAGENT: "Hóa chất / Thuốc thử",
  CONSUMABLE: "Vật tư tiêu hao / Bao bì",
  COMPONENT: "Linh kiện / Phụ kiện",
  SEMI_FINISHED: "Bán thành phẩm (BTP)",
  FINISHED_KIT: "Thành phẩm (Bộ Kit)",
  DEVICE: "Thiết bị hoàn chỉnh",
  OLIGO_SERVICE: "Sản phẩm Oligo",
  SPARE_PART: "Phụ tùng thay thế",
};

export function resolveStockItemGroup(itemType?: string | null, itemGroup?: string | null): "RAW" | "SEMI_FINISHED" | "FINISHED" {
  if (itemGroup === "FINISHED" || itemGroup === "SEMI_FINISHED" || itemGroup === "RAW") return itemGroup;
  const t = String(itemType ?? "").toUpperCase();
  if (t === "FINISHED_KIT" || t === "DEVICE" || t === "OLIGO_SERVICE") return "FINISHED";
  if (t === "SEMI_FINISHED") return "SEMI_FINISHED";
  return "RAW";
}

export function StockCategoryBadge({
  itemType,
  itemGroup,
  canEdit,
  onChangeType,
  isUpdating,
}: {
  itemType?: string | null;
  itemGroup?: string | null;
  canEdit?: boolean;
  onChangeType?: (nextType: string) => void;
  isUpdating?: boolean;
}) {
  const grp = resolveStockItemGroup(itemType, itemGroup);
  const subLabel = itemType ? STOCK_ITEM_TYPE_LABEL[itemType] ?? itemType : "";
  const badgeMeta =
    grp === "FINISHED"
      ? {
          icon: "📦",
          groupLabel: "Thành phẩm",
          cls: "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800",
        }
      : grp === "SEMI_FINISHED"
        ? {
            icon: "⚗️",
            groupLabel: "Bán thành phẩm",
            cls: "bg-violet-50 text-violet-800 border-violet-200 dark:bg-violet-950/50 dark:text-violet-300 dark:border-violet-800",
          }
        : {
            icon: "🧪",
            groupLabel: "Nguyên liệu",
            cls:
              itemType === "CONSUMABLE" || itemType === "COMPONENT"
                ? "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800"
                : "bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800",
          };

  return (
    <div className="inline-flex items-center">
      {canEdit && onChangeType ? (
        <select
          aria-label="Đổi phân loại vật tư"
          disabled={isUpdating}
          value={itemType || "RAW_MATERIAL"}
          onChange={(e) => onChangeType(e.target.value)}
          title="Bấm để đổi phân loại (Nguyên liệu / Bán thành phẩm / Thành phẩm)"
          className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border cursor-pointer transition-colors ${badgeMeta.cls}`}
        >
          <optgroup label="🧪 Nhóm Nguyên liệu">
            <option value="RAW_MATERIAL">🧪 Nguyên liệu · Nguyên liệu gốc</option>
            <option value="REAGENT">🧪 Nguyên liệu · Hóa chất / Thuốc thử</option>
            <option value="CONSUMABLE">🧪 Nguyên liệu · Vật tư tiêu hao / Bao bì</option>
            <option value="COMPONENT">🧪 Nguyên liệu · Linh kiện / Phụ kiện</option>
          </optgroup>
          <optgroup label="⚗️ Nhóm Bán thành phẩm">
            <option value="SEMI_FINISHED">⚗️ Bán thành phẩm (MasterMix / Buffer / BTP)</option>
          </optgroup>
          <optgroup label="📦 Nhóm Thành phẩm">
            <option value="FINISHED_KIT">📦 Thành phẩm (Bộ Kit hoàn chỉnh)</option>
            <option value="DEVICE">📦 Thành phẩm (Thiết bị)</option>
          </optgroup>
        </select>
      ) : (
        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-bold border whitespace-nowrap ${badgeMeta.cls}`}>
          <span>{badgeMeta.icon}</span>
          <span>
            {badgeMeta.groupLabel}
            {subLabel && grp === "RAW" ? ` · ${subLabel}` : ""}
          </span>
        </span>
      )}
    </div>
  );
}

interface StockRow {
  id: string;
  item_id: string;
  lot_id: string | null;
  item_code: string;
  item_name: string;
  item_type?: string;
  item_version?: number;
  item_group?: "RAW" | "SEMI_FINISHED" | "FINISHED";
  base_uom: string;
  lot_code: string | null;
  mfr_lot_no: string | null;
  lot_status: string | null;
  expiry_date: string | null;
  warehouse_code: string;
  location_id?: string;
  location_code: string;
  is_quarantine: boolean;
  qty_on_hand: string;
  qty_reserved: string;
  qty_available: string;
  incubation_until: string | null;
}

interface StockGroupCounts {
  total_lots: number;
  total_items: number;
  raw_lots: number;
  raw_items: number;
  semi_lots: number;
  semi_items: number;
  finished_lots: number;
  finished_items: number;
  chemical_lots: number;
  consumable_lots: number;
}

export function StockView({
  warehouses,
  initialWarehouseId = "",
  initialStatus = "",
  focusLotId = "",
}: {
  warehouses: { id: string; code: string; name: string; owner_name?: string; owner_module_key?: string }[];
  initialWarehouseId?: string;
  initialStatus?: string;
  focusLotId?: string;
}) {
  const me = useFactoryMe();
  const perms = new Set(me.data?.permissions ?? []);
  const canManageItem = perms.has("master.item.manage");
  const qc = useQueryClient();

  const [warehouseId, setWarehouseId] = useState(initialWarehouseId);
  const [itemGroup, setItemGroup] = useState<StockItemGroup>("");
  const [itemTypeFilter, setItemTypeFilter] = useState("");
  const [q, setQ] = useState("");
  const debouncedQ = useDebouncedValue(q, 300);
  const [status, setStatus] = useState(initialStatus);
  const [page, setPage] = useState(1);
  const [lotId, setLotId] = useState<string | null>(null);
  const [lotMode, setLotMode] = useState<LotPanelMode>("VIEW");
  const [printingLot, setPrintingLot] = useState<PrintableLotInfo | null>(null);

  React.useEffect(() => {
    if (!focusLotId) return;
    const target = String(focusLotId).trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target);
    if (isUuid) {
      setLotId(target);
      setLotMode("VIEW");
    } else {
      setQ(target);
    }
  }, [focusLotId]);
  const [whereUsedItemCode, setWhereUsedItemCode] = useState<string | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);

  const exportStockToExcel = async () => {
    try {
      setExportingExcel(true);
      const PAGE_SIZE = 200;
      const buildParams = (p: number) => {
        const ep = new URLSearchParams({ page: String(p), page_size: String(PAGE_SIZE) });
        if (warehouseId) ep.set("warehouse_id", warehouseId);
        if (itemGroup) ep.set("item_group", itemGroup);
        if (itemTypeFilter) ep.set("item_type", itemTypeFilter);
        if (debouncedQ.trim()) ep.set("q", debouncedQ.trim());
        if (status) ep.set("status", status);
        return ep;
      };

      const firstPage = await api<{ rows: StockRow[]; total: number }>(`/api/factory/inv/stock?${buildParams(1)}`);
      const allRows: StockRow[] = [...(firstPage.rows ?? [])];
      const total = Number(firstPage.total ?? allRows.length);
      const totalPages = Math.min(50, Math.ceil(total / PAGE_SIZE));
      for (let start = 2; start <= totalPages; start += 4) {
        const batchNums: number[] = [];
        for (let p = start; p < start + 4 && p <= totalPages; p++) batchNums.push(p);
        const batchRes = await Promise.all(
          batchNums.map((p) => api<{ rows: StockRow[]; total: number }>(`/api/factory/inv/stock?${buildParams(p)}`))
        );
        for (const r of batchRes) {
          if (Array.isArray(r.rows)) allRows.push(...r.rows);
        }
      }
      if (allRows.length === 0) {
        window.alert("Không có dữ liệu tồn kho phù hợp bộ lọc để xuất Excel.");
        return;
      }

      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();

      // Sheet 1: Chi tiết tồn kho theo lô & vị trí (kèm cột Kiểm thực tế & công thức Chênh lệch)
      const detailHeader = [
        "STT",
        "Kho",
        "Vị trí / Kệ",
        "Mã vật tư",
        "Tên vật tư",
        "Phân loại",
        "Mã Lô",
        "Lô NSX",
        "Hạn dùng (HSD)",
        "Trạng thái QC",
        "ĐVT",
        "Tồn trên phần mềm",
        "Đang giữ chỗ",
        "Khả dụng",
        "Kiểm thực tế",
        "Chênh lệch (Thực tế - PM)",
        "Ghi chú kiểm kê",
      ];
      const detailAoA: any[][] = [detailHeader];
      allRows.forEach((r, idx) => {
        const excelRow = idx + 2;
        const grp = resolveStockItemGroup(r.item_type, r.item_group);
        const grpLabel = grp === "FINISHED" ? "Thành phẩm" : grp === "SEMI_FINISHED" ? "Bán thành phẩm" : "Nguyên liệu";
        const typeLabel = r.item_type ? STOCK_ITEM_TYPE_LABEL[r.item_type] ?? r.item_type : "";
        detailAoA.push([
          idx + 1,
          r.warehouse_code || "",
          r.location_code || "",
          r.item_code || "",
          r.item_name || "",
          typeLabel ? `${grpLabel} · ${typeLabel}` : grpLabel,
          r.lot_code || "",
          r.mfr_lot_no || "",
          r.expiry_date ? fmtDate(r.expiry_date) : "",
          r.lot_status ? (LOT_STATUS_LABEL[r.lot_status] ?? r.lot_status) : "",
          r.base_uom || "",
          Number(r.qty_on_hand) || 0,
          Number(r.qty_reserved) || 0,
          Number(r.qty_available) || 0,
          "",
          { f: `IF(O${excelRow}="","",O${excelRow}-L${excelRow})` },
          "",
        ]);
      });
      const wsDetail = XLSX.utils.aoa_to_sheet(detailAoA);
      wsDetail["!cols"] = [
        { wch: 5 },
        { wch: 13 },
        { wch: 12 },
        { wch: 16 },
        { wch: 36 },
        { wch: 24 },
        { wch: 16 },
        { wch: 16 },
        { wch: 13 },
        { wch: 16 },
        { wch: 9 },
        { wch: 16 },
        { wch: 14 },
        { wch: 14 },
        { wch: 16 },
        { wch: 20 },
        { wch: 26 },
      ];
      XLSX.utils.book_append_sheet(wb, wsDetail, "Kiem_Ke_Theo_Lo");

      // Sheet 2: Tổng hợp theo mã vật tư & kho
      const summaryMap = new Map<
        string,
        { warehouse: string; code: string; name: string; category: string; uom: string; lots: number; onHand: number; reserved: number; avail: number }
      >();
      for (const r of allRows) {
        const key = `${r.warehouse_code}||${r.item_code}`;
        const grp = resolveStockItemGroup(r.item_type, r.item_group);
        const grpLabel = grp === "FINISHED" ? "Thành phẩm" : grp === "SEMI_FINISHED" ? "Bán thành phẩm" : "Nguyên liệu";
        const cur = summaryMap.get(key) ?? {
          warehouse: r.warehouse_code || "",
          code: r.item_code || "",
          name: r.item_name || "",
          category: grpLabel,
          uom: r.base_uom || "",
          lots: 0,
          onHand: 0,
          reserved: 0,
          avail: 0,
        };
        cur.lots += 1;
        cur.onHand += Number(r.qty_on_hand) || 0;
        cur.reserved += Number(r.qty_reserved) || 0;
        cur.avail += Number(r.qty_available) || 0;
        summaryMap.set(key, cur);
      }
      const summaryAoA: any[][] = [
        ["STT", "Kho", "Mã vật tư", "Tên vật tư", "Phân loại", "Số lô", "ĐVT", "Tồn trên phần mềm", "Đang giữ chỗ", "Khả dụng", "Kiểm thực tế", "Chênh lệch (Thực tế - PM)", "Ghi chú kiểm kê"],
      ];
      Array.from(summaryMap.values()).forEach((s, idx) => {
        const excelRow = idx + 2;
        summaryAoA.push([
          idx + 1,
          s.warehouse,
          s.code,
          s.name,
          s.category,
          s.lots,
          s.uom,
          Math.round(s.onHand * 1e4) / 1e4,
          Math.round(s.reserved * 1e4) / 1e4,
          Math.round(s.avail * 1e4) / 1e4,
          "",
          { f: `IF(K${excelRow}="","",K${excelRow}-H${excelRow})` },
          "",
        ]);
      });
      const wsSummary = XLSX.utils.aoa_to_sheet(summaryAoA);
      wsSummary["!cols"] = [
        { wch: 5 },
        { wch: 13 },
        { wch: 16 },
        { wch: 36 },
        { wch: 16 },
        { wch: 8 },
        { wch: 9 },
        { wch: 16 },
        { wch: 14 },
        { wch: 14 },
        { wch: 16 },
        { wch: 20 },
        { wch: 26 },
      ];
      XLSX.utils.book_append_sheet(wb, wsSummary, "Tong_Hop_Theo_Ma");

      const dateTag = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
      const whTag = selectedWhCode || "TatCaKho";
      XLSX.writeFile(wb, `TonKho_KiemKe_${whTag}_${dateTag}.xlsx`);
    } catch (e) {
      window.alert(`Không xuất được Excel tồn kho: ${(e as Error).message}`);
    } finally {
      setExportingExcel(false);
    }
  };

  const params = new URLSearchParams({ page: String(page), page_size: "50" });
  if (warehouseId) params.set("warehouse_id", warehouseId);
  if (itemGroup) params.set("item_group", itemGroup);
  if (itemTypeFilter) params.set("item_type", itemTypeFilter);
  if (debouncedQ.trim()) params.set("q", debouncedQ.trim());
  if (status) params.set("status", status);

  const stock = useQuery({
    queryKey: ["factory", "stock", params.toString()],
    queryFn: () =>
      api<{ rows: StockRow[]; total: number; page: number; page_size: number; group_counts?: StockGroupCounts }>(
        `/api/factory/inv/stock?${params}`
      ),
    placeholderData: keepPreviousData,
  });

  const updateTypeMut = useMutation({
    mutationFn: (payload: { itemId: string; version: number; item_type: string; code: string }) =>
      api(`/api/factory/master/items/${payload.itemId}`, {
        method: "PATCH",
        json: {
          version: payload.version,
          item_type: payload.item_type,
          is_manufacturable: ["SEMI_FINISHED", "FINISHED_KIT", "DEVICE"].includes(payload.item_type),
          reason: `Phân loại lại ${payload.code} sang ${STOCK_ITEM_TYPE_LABEL[payload.item_type] ?? payload.item_type}`,
        },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["factory", "stock"] });
      qc.invalidateQueries({ queryKey: ["factory", "items"] });
      qc.invalidateQueries({ queryKey: ["factory", "dept-quick-stock"] });
    },
    onError: (e) => window.alert((e as Error).message),
  });

  const reset = (fn: () => void) => {
    fn();
    setPage(1);
  };

  const counts = stock.data?.group_counts;
  const selectedWhCode = warehouses.find((w) => w.id === warehouseId)?.code ?? "";
  const visibleStockRows = React.useMemo(() => {
    const raw = stock.data?.rows ?? [];
    if (!stock.isPlaceholderData) return raw;
    const typeSet = itemTypeFilter ? new Set(itemTypeFilter.split(",").map((s) => s.trim())) : null;
    return raw.filter((r) => {
      if (selectedWhCode && r.warehouse_code !== selectedWhCode) return false;
      if (itemGroup && r.item_group !== itemGroup) return false;
      if (typeSet && (!r.item_type || !typeSet.has(r.item_type))) return false;
      if (status && r.lot_status !== status) return false;
      return true;
    });
  }, [stock.data?.rows, stock.isPlaceholderData, selectedWhCode, itemGroup, itemTypeFilter, status]);

  const handleDropdownTypeChange = (val: string) => {
    reset(() => {
      if (!val) {
        setItemGroup("");
        setItemTypeFilter("");
      } else if (val === "GROUP:RAW") {
        setItemGroup("RAW");
        setItemTypeFilter("");
      } else if (val === "GROUP:SEMI_FINISHED") {
        setItemGroup("SEMI_FINISHED");
        setItemTypeFilter("");
      } else if (val === "GROUP:FINISHED") {
        setItemGroup("FINISHED");
        setItemTypeFilter("");
      } else {
        if (val === "SEMI_FINISHED") setItemGroup("SEMI_FINISHED");
        else if (val === "FINISHED_KIT" || val === "DEVICE") setItemGroup("FINISHED");
        else setItemGroup("RAW");
        setItemTypeFilter(val);
      }
    });
  };

  const dropdownValue = itemTypeFilter
    ? itemTypeFilter
    : itemGroup
      ? `GROUP:${itemGroup}`
      : "";

  return (
    <>
    {printingLot && (
      <LotLabelPrintModal lot={printingLot} onClose={() => setPrintingLot(null)} />
    )}
    <MaterialWhereUsedPanel
      externalItemCode={whereUsedItemCode}
      onClearExternal={() => setWhereUsedItemCode(null)}
    />
    <Card
      title="Tồn kho theo lô và vị trí (Kho Tổng & Kho Nhánh Phòng Ban)"
      actions={
        <button
          type="button"
          disabled={exportingExcel || stock.isLoading}
          onClick={exportStockToExcel}
          className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-2xs cursor-pointer whitespace-nowrap"
          title="Xuất toàn bộ tồn kho theo bộ lọc hiện tại ra file Excel (có sẵn cột Tồn phần mềm, Kiểm thực tế & Chênh lệch)"
        >
          {exportingExcel ? "⏳ Đang xuất Excel…" : "📊 Xuất Excel Kiểm kho (.xlsx)"}
        </button>
      }
    >
      {warehouses.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 mb-2.5">
          <button
            type="button"
            onClick={() => reset(() => setWarehouseId(""))}
            className={`px-3 py-1 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
              warehouseId === ""
                ? "bg-sky-700 text-white border-sky-700"
                : "bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100"
            }`}
          >
            Tất cả kho ({warehouses.length})
          </button>
          {warehouses.map((w) => {
            const shortLabel =
              w.code === "KHO-TONG"
                ? "KHO-TONG · Kho Trung Tâm"
                : w.code === "KHO-KIT"
                  ? "KHO-KIT · Kho SX Kit"
                  : w.code === "KHO-OLIGO"
                    ? "KHO-OLIGO · Kho Oligo"
                    : w.code === "KHO-DEVICE"
                      ? "KHO-DEVICE · Kho Thiết Bị"
                      : w.code === "KHO-RD"
                        ? "KHO-RD · Kho R&D"
                        : w.code === "KHO-QA"
                          ? "KHO-QA · Kho QA/QC"
                          : `${w.code} · ${w.name}`;
            return (
              <button
                key={w.id}
                type="button"
                title={`${w.code} — ${w.name}${w.owner_name ? ` (${w.owner_name})` : ""}`}
                onClick={() => reset(() => setWarehouseId(w.id))}
                className={`px-2.5 py-1 rounded-xl text-xs font-bold border transition-colors cursor-pointer whitespace-nowrap ${
                  warehouseId === w.id
                    ? "bg-sky-700 text-white border-sky-700"
                    : "bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100"
                }`}
              >
                {shortLabel}
              </button>
            );
          })}
        </div>
      )}

      {/* Bộ lọc Phân loại 3 nhóm: Nguyên liệu / Bán thành phẩm / Thành phẩm */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3 p-2 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 px-1">
            Phân loại tồn kho:
          </span>
          <button
            type="button"
            onClick={() =>
              reset(() => {
                setItemGroup("");
                setItemTypeFilter("");
              })
            }
            className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
              itemGroup === "" && !itemTypeFilter
                ? "bg-slate-800 text-white border-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100"
                : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100"
            }`}
          >
            Tất cả phân loại
            {counts ? ` (${counts.total_lots} lô · ${counts.total_items} mã)` : ""}
          </button>

          <button
            type="button"
            onClick={() =>
              reset(() => {
                setItemGroup("RAW");
                setItemTypeFilter("");
              })
            }
            className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
              itemGroup === "RAW" && !itemTypeFilter
                ? "bg-sky-700 text-white border-sky-700"
                : "bg-white dark:bg-slate-800 text-sky-800 dark:text-sky-300 border-sky-200 dark:border-sky-800/70 hover:bg-sky-50"
            }`}
            title="Bao gồm Nguyên liệu gốc, Hóa chất / Thuốc thử, Mồi & Probe, Bao bì & Vật tư tiêu hao"
          >
            🧪 Nguyên liệu
            {counts ? ` (${counts.raw_lots} lô · ${counts.raw_items} mã)` : ""}
          </button>

          <button
            type="button"
            onClick={() =>
              reset(() => {
                setItemGroup("SEMI_FINISHED");
                setItemTypeFilter("");
              })
            }
            className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
              itemGroup === "SEMI_FINISHED"
                ? "bg-violet-700 text-white border-violet-700"
                : "bg-white dark:bg-slate-800 text-violet-800 dark:text-violet-300 border-violet-200 dark:border-violet-800/70 hover:bg-violet-50"
            }`}
            title="Bao gồm Master Mix, Buffer, Dung dịch pha chế, Chứng dương (PC) & Chứng nội (IC)"
          >
            ⚗️ Bán thành phẩm
            {counts ? ` (${counts.semi_lots} lô · ${counts.semi_items} mã)` : ""}
          </button>

          <button
            type="button"
            onClick={() =>
              reset(() => {
                setItemGroup("FINISHED");
                setItemTypeFilter("");
              })
            }
            className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
              itemGroup === "FINISHED"
                ? "bg-emerald-700 text-white border-emerald-700"
                : "bg-white dark:bg-slate-800 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70 hover:bg-emerald-50"
            }`}
            title="Bao gồm Bộ Kit thành phẩm (PCR Kit, Kit tách chiết) và sản phẩm hoàn chỉnh"
          >
            📦 Thành phẩm
            {counts ? ` (${counts.finished_lots} lô · ${counts.finished_items} mã)` : ""}
          </button>
        </div>

        {/* Bộ lọc nhánh con khi đang xem Nguyên liệu */}
        {itemGroup === "RAW" && (
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            <span className="text-slate-400 mr-0.5">Nhóm con:</span>
            <button
              type="button"
              onClick={() => reset(() => setItemTypeFilter(""))}
              className={`px-2 py-0.5 rounded-md font-semibold border cursor-pointer ${
                !itemTypeFilter
                  ? "bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-900/60 dark:text-sky-100"
                  : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
              }`}
            >
              Tất cả NL ({counts?.raw_lots ?? 0})
            </button>
            <button
              type="button"
              onClick={() => reset(() => setItemTypeFilter("RAW_MATERIAL,REAGENT"))}
              className={`px-2 py-0.5 rounded-md font-semibold border cursor-pointer ${
                itemTypeFilter === "RAW_MATERIAL,REAGENT"
                  ? "bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-900/60 dark:text-sky-100"
                  : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
              }`}
            >
              Hóa chất / Nguyên liệu / Mồi ({counts?.chemical_lots ?? 0})
            </button>
            <button
              type="button"
              onClick={() => reset(() => setItemTypeFilter("CONSUMABLE,COMPONENT,SPARE_PART"))}
              className={`px-2 py-0.5 rounded-md font-semibold border cursor-pointer ${
                itemTypeFilter === "CONSUMABLE,COMPONENT,SPARE_PART"
                  ? "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/60 dark:text-amber-100"
                  : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
              }`}
            >
              Bao bì / Tiêu hao / Phụ kiện ({counts?.consumable_lots ?? 0})
            </button>
          </div>
        )}
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 mb-3">
        <select className={inputClass} value={warehouseId} onChange={(e) => reset(() => setWarehouseId(e.target.value))} aria-label="Kho">
          <option value="">Tất cả kho được xem</option>
          {warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.code} — {w.name}
            </option>
          ))}
        </select>
        <select
          className={inputClass}
          value={dropdownValue}
          onChange={(e) => handleDropdownTypeChange(e.target.value)}
          aria-label="Phân loại vật tư"
        >
          <option value="">Mọi phân loại (Nguyên liệu / BTP / Thành phẩm)</option>
          <optgroup label="3 Nhóm chính trong Kho">
            <option value="GROUP:RAW">🧪 Nhóm Nguyên liệu (Hóa chất, Mồi, Bao bì, Tiêu hao)</option>
            <option value="GROUP:SEMI_FINISHED">⚗️ Nhóm Bán thành phẩm (MasterMix, Buffer, BTP pha chế)</option>
            <option value="GROUP:FINISHED">📦 Nhóm Thành phẩm (Bộ Kit hoàn chỉnh)</option>
          </optgroup>
          <optgroup label="Chi tiết theo loại">
            <option value="REAGENT">• Hóa chất / Thuốc thử / Mồi (REAGENT)</option>
            <option value="RAW_MATERIAL">• Nguyên liệu gốc (RAW_MATERIAL)</option>
            <option value="CONSUMABLE">• Vật tư tiêu hao / Bao bì (CONSUMABLE)</option>
            <option value="COMPONENT">• Linh kiện / Phụ kiện (COMPONENT)</option>
            <option value="SEMI_FINISHED">• Bán thành phẩm (SEMI_FINISHED)</option>
            <option value="FINISHED_KIT">• Kit thành phẩm (FINISHED_KIT)</option>
          </optgroup>
        </select>
        <input className={inputClass} placeholder="Tìm mã, tên vật tư, số lô…" value={q} onChange={(e) => reset(() => setQ(e.target.value))} />
        <select className={inputClass} value={status} onChange={(e) => reset(() => setStatus(e.target.value))} aria-label="Trạng thái lô">
          <option value="">Mọi trạng thái lô</option>
          {Object.entries(LOT_STATUS_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <ErrorNote error={stock.error} />
      {stock.isFetching && visibleStockRows.length === 0 && <Empty>⏳ Đang tải tồn kho…</Empty>}
      {!stock.isFetching && stock.data && visibleStockRows.length === 0 && <Empty>Chưa có tồn kho phù hợp bộ lọc.</Empty>}
      {visibleStockRows.length > 0 && (
        <>
          <Table head={["Lô / Lô NSX", "Trạng thái", "Hạn dùng", "Kho · Vị trí", "Tồn", "Giữ chỗ", "Khả dụng", "Thao tác"]}>
            {visibleStockRows.map((r, idx) => {
              const isLotOpen = Boolean(r.lot_id && lotId === r.lot_id);
              const prevRow = idx > 0 ? visibleStockRows[idx - 1] : null;
              const isFirstOfItemGroup = !prevRow || prevRow.item_id !== r.item_id;
              let itemGroupLotCount = 0;
              let itemGroupTotalAvail = 0;
              if (isFirstOfItemGroup) {
                for (let j = idx; j < visibleStockRows.length && visibleStockRows[j].item_id === r.item_id; j++) {
                  itemGroupLotCount += 1;
                  itemGroupTotalAvail += Number(visibleStockRows[j].qty_available) || 0;
                }
              }
              return (
                <React.Fragment key={r.id}>
                  {isFirstOfItemGroup && (
                    <tr className="bg-slate-100/85 dark:bg-slate-800/75 border-t-2 border-slate-200 dark:border-slate-700">
                      <td colSpan={8} className="py-2 px-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="font-mono font-extrabold text-xs px-2 py-0.5 rounded-md bg-sky-100 dark:bg-sky-950 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800 shrink-0">
                              {r.item_code}
                            </span>
                            <span className="font-bold text-xs sm:text-[13px] text-slate-900 dark:text-slate-100 break-words">
                              {r.item_name}
                            </span>
                            <StockCategoryBadge
                              itemType={r.item_type}
                              itemGroup={r.item_group}
                              canEdit={canManageItem && typeof r.item_version === "number"}
                              isUpdating={updateTypeMut.isPending}
                              onChangeType={(nextType) => {
                                if (typeof r.item_version !== "number" || nextType === r.item_type) return;
                                updateTypeMut.mutate({
                                  itemId: r.item_id,
                                  version: r.item_version,
                                  item_type: nextType,
                                  code: r.item_code,
                                });
                              }}
                            />
                          </div>
                          {itemGroupLotCount > 1 && (
                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0">
                              {itemGroupLotCount} lô · Tổng khả dụng: <b className="text-emerald-700 dark:text-emerald-400">{fmtQty(String(itemGroupTotalAvail))} {r.base_uom}</b>
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                  <tr className={isLotOpen ? "bg-sky-50/70 dark:bg-sky-950/30" : ""}>
                    <td className="py-2 pl-3 pr-3 whitespace-nowrap">
                      {r.lot_id ? (
                        <button
                          className="font-mono font-bold text-sky-700 dark:text-sky-400 underline underline-offset-2 cursor-pointer"
                          onClick={() => setLotId(isLotOpen ? null : r.lot_id)}
                          title="Xem lô, QC và thao tác chất lượng"
                        >
                          {r.lot_code}
                        </button>
                      ) : (
                        <div className="font-mono">—</div>
                      )}
                      <div className="text-slate-500 dark:text-slate-400">{r.mfr_lot_no ?? ""}</div>
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {r.lot_status ? <StatusBadge status={r.lot_status} /> : "—"}
                      {r.incubation_until && (
                        <div className="text-[11px] text-amber-700 dark:text-amber-400">
                          Đang ủ đến {fmtDate(r.incubation_until)}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(r.expiry_date)}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {r.warehouse_code} · {r.location_code}
                      {r.is_quarantine && <span className="ml-1 text-amber-600 dark:text-amber-400">(biệt trữ)</span>}
                    </td>
                    <td className="py-2 pr-3 text-right whitespace-nowrap">
                      {fmtQty(r.qty_on_hand)} {r.base_uom}
                    </td>
                    <td className="py-2 pr-3 text-right whitespace-nowrap">{fmtQty(r.qty_reserved)}</td>
                    <td className="py-2 pr-3 text-right whitespace-nowrap font-semibold">{fmtQty(r.qty_available)}</td>
                    <td className="py-2 pr-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setWhereUsedItemCode(r.item_code)}
                          title={`Xem mã vật tư ${r.item_code} dùng cho những sản phẩm nào và tồn kho hiện tại sản xuất được bao nhiêu thành phẩm`}
                          className="px-2 py-1 rounded-lg text-[11px] font-bold border bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 transition cursor-pointer"
                        >
                          🔍 SP dùng &amp; SL SX
                        </button>
                      {r.lot_id && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setPrintingLot({
                                lot_code: r.lot_code || "",
                                mfr_lot_no: r.mfr_lot_no,
                                item_code: r.item_code,
                                item_name: r.item_name,
                                status: r.lot_status,
                                expiry_date: r.expiry_date,
                                warehouse_code: r.warehouse_code,
                                location_code: r.location_code,
                              })
                            }
                            title="In tem dán lô (khổ 35×22mm hoặc 50×25mm kèm mã vạch)"
                            className="px-2 py-1 rounded-lg text-[11px] font-bold border bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 border-teal-300 dark:border-teal-800 hover:bg-teal-100 transition cursor-pointer"
                          >
                            🏷️ In tem
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setLotId(r.lot_id);
                              setLotMode("EDIT");
                            }}
                            title="Sửa thông tin cơ bản (Tên vật tư, ĐVT, Mã lô, Lô NSX, Ngày SX, Hạn dùng)"
                            className="px-2 py-1 rounded-lg text-[11px] font-bold border bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800 hover:bg-amber-100 transition cursor-pointer"
                          >
                            ✏️ Sửa
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setLotId(r.lot_id);
                              setLotMode("ISSUE");
                            }}
                            title="Xuất kho trực tiếp từ lô này"
                            className="px-2 py-1 rounded-lg text-[11px] font-bold border bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800 hover:bg-rose-100 transition cursor-pointer"
                          >
                            📤 Xuất
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setLotId(r.lot_id);
                              setLotMode("ADJUST");
                            }}
                            title="Điều chỉnh / Cân đối tồn kho thực tế của lô này"
                            className="px-2 py-1 rounded-lg text-[11px] font-bold border bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border-indigo-300 dark:border-indigo-800 hover:bg-indigo-100 transition cursor-pointer"
                          >
                            ⚖️ Cân đối
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isLotOpen && lotMode === "VIEW") {
                                setLotId(null);
                              } else {
                                setLotId(r.lot_id);
                                setLotMode("VIEW");
                              }
                            }}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                              isLotOpen
                                ? "bg-sky-600 text-white border-sky-500"
                                : r.lot_status === "QUARANTINE" || r.lot_status === "PENDING_QC"
                                  ? "bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/40 hover:bg-amber-500/25"
                                  : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-200"
                            }`}
                          >
                            {isLotOpen
                              ? "Đóng lô"
                              : r.lot_status === "QUARANTINE" || r.lot_status === "PENDING_QC"
                                ? "🧪 Duyệt QC"
                                : "Chi tiết"}
                          </button>
                        </>
                      )}
                      </div>
                    </td>
                  </tr>
                  {isLotOpen && r.lot_id && (
                    <tr className="bg-sky-50/40 dark:bg-sky-950/20">
                      <td colSpan={8} className="p-3 border-b-2 border-sky-400 dark:border-sky-700">
                        <LotPanel
                          key={r.lot_id}
                          lotId={r.lot_id}
                          initialMode={lotMode}
                          defaultLocationId={r.location_id}
                          onClose={() => setLotId(null)}
                        />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </Table>
          <Pager
            page={stock.data?.page ?? page}
            pageSize={stock.data?.page_size ?? 50}
            total={stock.isPlaceholderData ? visibleStockRows.length : stock.data?.total ?? visibleStockRows.length}
            onPage={setPage}
          />
        </>
      )}
    </Card>
    </>
  );
}
