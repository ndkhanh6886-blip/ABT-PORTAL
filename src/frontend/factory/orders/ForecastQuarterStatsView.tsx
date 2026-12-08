"use client";

import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, fmtQty, vnToday } from "../api";
import { Card, Empty, ErrorNote, inputClass, Pager, Table, usePagination } from "../ui";
import {
  formatQuarterLabel,
  quarterOfDate,
  type FactoryModuleKey,
  type ForecastQuarterStatRow,
  type ForecastQuarterTotals,
} from "@/factory/intake/forecastQuarter";

interface ForecastQuarterStatsResponse {
  year: number;
  quarter: number;
  label: string;
  date_from: string;
  date_to_exclusive: string;
  forecast_orders: { id: string; code: string; kd_po_code: string; status: string; module_key: FactoryModuleKey; org_unit_name: string }[];
  rows: ForecastQuarterStatRow[];
  totals: ForecastQuarterTotals;
  by_module: Record<FactoryModuleKey, ForecastQuarterTotals>;
}

const MODULE_LABEL: Record<FactoryModuleKey, string> = {
  KIT: "🧪 Phòng SX Kit",
  OLIGO: "🧬 Phòng Oligo",
  DEVICE: "⚙️ Phòng KT – Thiết bị",
};

/** Danh sách năm cho ô chọn: 2 năm trước → 2 năm sau năm hiện tại. */
export function forecastYearOptions(): number[] {
  const y = Number(vnToday().slice(0, 4));
  return [y - 2, y - 1, y, y + 1, y + 2];
}

export function currentQuarter(): { year: number; quarter: number } {
  return quarterOfDate(vnToday()) ?? { year: new Date().getFullYear(), quarter: 1 };
}

/** Quý kế tiếp — mặc định khi lập Forecast mới (KD thường lập Forecast cho quý sau). */
export function nextQuarter(): { year: number; quarter: number } {
  const c = currentQuarter();
  return c.quarter === 4 ? { year: c.year + 1, quarter: 1 } : { year: c.year, quarter: c.quarter + 1 };
}

/** Thống kê theo quý (dùng chung cache giữa bảng tổng và các ô so sánh từng dòng). */
export function useForecastQuarterStats(
  year: number | null | undefined,
  quarter: number | null | undefined,
  moduleKey: "" | FactoryModuleKey | null | undefined,
  enabled = true
) {
  return useQuery({
    queryKey: ["factory", "forecast-quarter-stats", year, quarter, moduleKey || ""],
    queryFn: () =>
      api<ForecastQuarterStatsResponse>(
        `/api/factory/intake/ops?forecast_stats=1&year=${year}&quarter=${quarter}${moduleKey ? `&module_key=${moduleKey}` : ""}`
      ),
    enabled: enabled && Boolean(year && quarter),
    staleTime: 60_000,
  });
}

/**
 * Ô so sánh của một dòng mã SP trong phiếu Forecast: Forecast của quý (cộng mọi phiếu Forecast cùng quý)
 * vs. đã đặt PO / đã SX / đã giao trong quý, kèm %.
 */
export function ForecastLineQuarterCompare({
  year,
  quarter,
  moduleKey,
  itemCode,
  unit,
}: {
  year: number | null | undefined;
  quarter: number | null | undefined;
  moduleKey: string | null | undefined;
  itemCode: string;
  unit?: string | null;
}) {
  const mod = (["KIT", "OLIGO", "DEVICE"].includes(String(moduleKey)) ? moduleKey : "") as "" | FactoryModuleKey;
  const q = useForecastQuarterStats(year, quarter, mod);
  if (!year || !quarter) {
    return <span className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">Phiếu chưa gán quý — gán quý ở đầu phiếu để so sánh</span>;
  }
  if (q.isLoading) return <span className="text-[11px] text-slate-400">Đang tải số liệu {formatQuarterLabel(year, quarter)}…</span>;
  if (q.error) return <span className="text-[11px] text-rose-600">{(q.error as Error).message}</span>;
  const code = itemCode.trim().toUpperCase();
  const r = q.data?.rows.find((x) => x.item_code === code);
  const u = unit || r?.unit || "";
  const line = (label: string, qty: number, pct: number | null, color: string) => (
    <div className="grid grid-cols-[64px_1fr] items-center gap-1.5">
      <span className="text-[10px] text-slate-500">{label}</span>
      <div className="flex items-center gap-1.5">
        <span className={`font-mono text-[11px] font-bold whitespace-nowrap ${color}`}>
          {fmtQty(qty)} {u}
        </span>
        <div className="flex-1">
          <PctBar pct={pct} />
        </div>
      </div>
    </div>
  );
  return (
    <div className="flex flex-col gap-0.5 min-w-[230px]" title={`So với tổng Forecast ${formatQuarterLabel(year, quarter)} của mã này: ${fmtQty(r?.forecast_qty ?? 0)} ${u}`}>
      <div className="text-[10px] font-bold text-amber-800 dark:text-amber-300">
        {formatQuarterLabel(year, quarter)} · Forecast quý: {fmtQty(r?.forecast_qty ?? 0)} {u}
      </div>
      {line("Đã đặt PO", r?.ordered_qty ?? 0, r?.ordered_pct ?? null, "text-indigo-700 dark:text-indigo-300")}
      {line("Đã SX", r?.produced_qty ?? 0, r?.produced_pct ?? null, "text-sky-700 dark:text-sky-300")}
      {line("Đã giao", r?.delivered_qty ?? 0, r?.delivered_pct ?? null, "text-emerald-700 dark:text-emerald-300")}
    </div>
  );
}

function PctBar({ pct }: { pct: number | null }) {
  if (pct == null) return <span className="text-slate-400 text-[11px]">—</span>;
  const w = Math.min(100, Math.max(0, pct));
  const color = pct > 100 ? "bg-rose-500" : pct >= 80 ? "bg-emerald-500" : pct >= 40 ? "bg-sky-500" : "bg-amber-500";
  return (
    <div className="flex items-center gap-1.5 min-w-[110px]">
      <div className="flex-1 h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
        <div className={`h-full ${color}`} style={{ width: `${w}%` }} />
      </div>
      <span className={`font-mono text-[11px] font-bold w-12 text-right ${pct > 100 ? "text-rose-600 dark:text-rose-400" : "text-slate-700 dark:text-slate-200"}`}>
        {fmtQty(pct)}%
      </span>
    </div>
  );
}

function TotalsTile({ title, t }: { title: string; t: ForecastQuarterTotals }) {
  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex flex-col gap-1.5">
      <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
        {title} <span className="font-normal text-slate-400">· {t.item_count} mã Forecast</span>
      </div>
      <div className="grid grid-cols-4 gap-2 text-[11px]">
        <div>
          <div className="text-slate-500">Forecast</div>
          <div className="font-mono font-extrabold text-amber-700 dark:text-amber-300">{fmtQty(t.forecast_qty)}</div>
        </div>
        <div>
          <div className="text-slate-500">Đã đặt PO</div>
          <div className="font-mono font-extrabold text-indigo-700 dark:text-indigo-300">{fmtQty(t.ordered_qty)}</div>
        </div>
        <div>
          <div className="text-slate-500">Đã SX</div>
          <div className="font-mono font-extrabold text-sky-700 dark:text-sky-300">{fmtQty(t.produced_qty)}</div>
        </div>
        <div>
          <div className="text-slate-500">Đã giao</div>
          <div className="font-mono font-extrabold text-emerald-700 dark:text-emerald-300">{fmtQty(t.delivered_qty)}</div>
        </div>
      </div>
      <div className="text-[10px] text-slate-500">% Đã đặt PO / Forecast</div>
      <PctBar pct={t.ordered_pct} />
      <div className="text-[10px] text-slate-500">% Sản xuất / Forecast</div>
      <PctBar pct={t.produced_pct} />
      <div className="text-[10px] text-slate-500">% Đã giao / Forecast</div>
      <PctBar pct={t.delivered_pct} />
    </div>
  );
}

/**
 * Thống kê theo quý: Forecast vs. Đã sản xuất vs. Đã giao cho từng mã thành phẩm và tổng,
 * lọc theo năm, quý, phòng.
 */
export function ForecastQuarterStatsView({ defaultModule = "" }: { defaultModule?: "" | FactoryModuleKey }) {
  const cur = currentQuarter();
  const [year, setYear] = useState(cur.year);
  const [quarter, setQuarter] = useState(cur.quarter);
  const [moduleKey, setModuleKey] = useState<"" | FactoryModuleKey>(defaultModule);
  const [showUnforecast, setShowUnforecast] = useState(false);
  const [open, setOpen] = useState(true);

  const statsQuery = useForecastQuarterStats(year, quarter, moduleKey, open);

  const data = statsQuery.data;
  const rows = useMemo(
    () => (data?.rows ?? []).filter((r) => showUnforecast || r.in_forecast),
    [data?.rows, showUnforecast]
  );
  const unforecastCount = (data?.rows ?? []).filter((r) => !r.in_forecast).length;
  const pg = usePagination(rows, 20, [year, quarter, moduleKey, showUnforecast]);
  const modulesShown: FactoryModuleKey[] = moduleKey ? [moduleKey] : ["KIT", "OLIGO", "DEVICE"];

  const exportQuarterStatsExcel = async () => {
    if (!data || rows.length === 0) {
      window.alert("Chưa có dữ liệu Forecast trong quý này để xuất Excel.");
      return;
    }
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();
      const aoa: any[][] = [
        [
          "STT",
          "Phòng",
          "Mã thành phẩm",
          "Tên thành phẩm",
          "ĐVT",
          "Forecast",
          "Đã đặt PO",
          "% Đặt / Forecast",
          "Đã sản xuất",
          "% SX / Forecast",
          "Đã giao",
          "% Giao / Forecast",
          "Còn phải SX",
          "Phiếu Forecast",
          "Ghi chú gửi P.SX",
        ],
      ];
      rows.forEach((r, idx) => {
        const remain = Math.max(0, Math.round((r.forecast_qty - r.produced_qty) * 1e4) / 1e4);
        const pctOrd = r.forecast_qty > 0 ? Math.round((r.ordered_qty / r.forecast_qty) * 100) : 0;
        const pctProd = r.forecast_qty > 0 ? Math.round((r.produced_qty / r.forecast_qty) * 100) : 0;
        const pctDeliv = r.forecast_qty > 0 ? Math.round((r.delivered_qty / r.forecast_qty) * 100) : 0;
        aoa.push([
          idx + 1,
          MODULE_LABEL[r.module_key] ?? r.module_key,
          r.item_code || "",
          r.item_name || "",
          r.unit || "",
          Number(r.forecast_qty) || 0,
          Number(r.ordered_qty) || 0,
          r.in_forecast ? `${pctOrd}%` : "—",
          Number(r.produced_qty) || 0,
          r.in_forecast ? `${pctProd}%` : "—",
          Number(r.delivered_qty) || 0,
          r.in_forecast ? `${pctDeliv}%` : "—",
          remain,
          (r.forecast_order_codes ?? []).join(", "),
          "",
        ]);
      });
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws["!cols"] = [
        { wch: 5 },
        { wch: 22 },
        { wch: 16 },
        { wch: 36 },
        { wch: 9 },
        { wch: 12 },
        { wch: 12 },
        { wch: 14 },
        { wch: 13 },
        { wch: 14 },
        { wch: 12 },
        { wch: 14 },
        { wch: 13 },
        { wch: 22 },
        { wch: 28 },
      ];
      XLSX.utils.book_append_sheet(wb, ws, `Forecast_Q${quarter}_${year}`);
      const dateTag = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
      XLSX.writeFile(wb, `ThongKe_Forecast_Q${quarter}_${year}_${dateTag}.xlsx`);
    } catch (e) {
      window.alert(`Không xuất được Excel Thống kê Forecast: ${(e as Error).message}`);
    }
  };

  return (
    <Card
      title={`📈 Thống kê Forecast theo Quý — ${formatQuarterLabel(year, quarter)}: Forecast vs. Đã sản xuất vs. Đã giao`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <select className={`${inputClass} !w-24 !py-1 !text-xs`} value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Năm">
            {forecastYearOptions().map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <select className={`${inputClass} !w-20 !py-1 !text-xs`} value={quarter} onChange={(e) => setQuarter(Number(e.target.value))} aria-label="Quý">
            {[1, 2, 3, 4].map((q) => (
              <option key={q} value={q}>
                Q{q}
              </option>
            ))}
          </select>
          <select
            className={`${inputClass} !w-48 !py-1 !text-xs`}
            value={moduleKey}
            onChange={(e) => setModuleKey(e.target.value as "" | FactoryModuleKey)}
            aria-label="Phòng sản xuất"
          >
            <option value="">Mọi phòng sản xuất</option>
            <option value="KIT">Phòng Sản xuất Kit</option>
            <option value="OLIGO">Phòng Tổng hợp Oligo</option>
            <option value="DEVICE">Phòng Kỹ thuật – Thiết bị</option>
          </select>
          <button
            type="button"
            disabled={!data || rows.length === 0}
            onClick={exportQuarterStatsExcel}
            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
            title="Xuất bảng thống kê Forecast theo Quý ra file Excel (có cột Ghi chú gửi P.SX)"
          >
            📊 Xuất Excel (.xlsx)
          </button>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            {open ? "Ẩn ▲" : "Xem ▼"}
          </button>
        </div>
      }
    >
      {!open ? (
        <p className="text-xs text-slate-500">Bấm “Xem” để mở bảng thống kê theo quý.</p>
      ) : (
        <div className="flex flex-col gap-3">
          <ErrorNote error={statsQuery.error} />
          {data && (
            <p className="text-[11px] text-slate-500">
              Kỳ {data.label}: {data.date_from.split("-").reverse().join("/")} →{" "}
              {(() => {
                const d = new Date(`${data.date_to_exclusive}T00:00:00Z`);
                d.setUTCDate(d.getUTCDate() - 1);
                return d.toISOString().slice(0, 10).split("-").reverse().join("/");
              })()}
              . <b>Đã đặt PO</b> = số lượng trên các Đơn nội bộ (PO Kinh doanh) thực tế nhận trong quý. <b>Đã sản xuất</b> = Lệnh SX Kit hoàn tất (quy về đơn vị KD) + máy Thiết bị được QA duyệt xuất xưởng + đơn Oligo hoàn tất,
              trong quý. <b>Đã giao</b> = số lượng trên Phiếu giao hàng của Đơn nội bộ thực tế (không tính phiếu Forecast) trong quý.
              Phiếu Forecast của quý: {data.forecast_orders.length > 0 ? data.forecast_orders.map((o) => o.kd_po_code).join(", ") : "chưa có"}.
            </p>
          )}
          {statsQuery.isLoading ? (
            <p className="text-xs text-slate-500 py-3">Đang tổng hợp Forecast, sản xuất và giao hàng của quý…</p>
          ) : data ? (
            <>
              <div className={`grid gap-2 ${modulesShown.length > 1 ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-2"}`}>
                <TotalsTile title={`Tổng ${data.label}`} t={data.totals} />
                {modulesShown.map((m) => (
                  <TotalsTile key={m} title={MODULE_LABEL[m]} t={data.by_module[m]} />
                ))}
              </div>
              <p className="text-[10px] text-slate-500">
                Ô tổng cộng số lượng của mọi mã (khác đơn vị tính) để xem tiến độ chung; % chỉ tính trên các mã có Forecast.
                {data.totals.unforecast_produced_qty > 0 || data.totals.unforecast_delivered_qty > 0
                  ? ` Ngoài Forecast còn ${fmtQty(data.totals.unforecast_produced_qty)} đã SX và ${fmtQty(data.totals.unforecast_delivered_qty)} đã giao.`
                  : ""}
              </p>

              {unforecastCount > 0 && (
                <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer w-fit">
                  <input type="checkbox" checked={showUnforecast} onChange={(e) => setShowUnforecast(e.target.checked)} />
                  Hiện cả {unforecastCount} mã có sản xuất / giao trong quý nhưng không có trong Forecast
                </label>
              )}

              {rows.length === 0 ? (
                <Empty>
                  Chưa có phiếu Forecast nào được ấn định cho {data.label}
                  {moduleKey ? ` ở ${MODULE_LABEL[moduleKey]}` : ""}. Lập Forecast mới (chọn Năm + Quý) hoặc đổi quý của phiếu cũ ở cột “Mã đơn”.
                </Empty>
              ) : (
                <>
                  <Table
                    head={[
                      "Phòng",
                      "Mã & Tên thành phẩm",
                      "Forecast",
                      "Đã đặt PO",
                      "% Đặt / Forecast",
                      "Đã sản xuất",
                      "% SX / Forecast",
                      "Đã giao",
                      "% Giao / Forecast",
                      "Còn phải SX",
                    ]}
                  >
                    {pg.paged.map((r) => {
                      const remain = Math.max(0, Math.round((r.forecast_qty - r.produced_qty) * 1e4) / 1e4);
                      return (
                        <tr key={`${r.module_key}|${r.item_code}`} className={r.in_forecast ? "" : "opacity-75"}>
                          <td className="py-2 pr-3 whitespace-nowrap text-[11px]">{MODULE_LABEL[r.module_key]}</td>
                          <td className="py-2 pr-3">
                            <div className="font-mono font-bold text-slate-900 dark:text-white">
                              {r.item_code}
                              {!r.in_forecast && (
                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-sans font-bold text-slate-500">
                                  Ngoài Forecast
                                </span>
                              )}
                            </div>
                            {r.item_name && <div className="text-[11px] text-slate-600 dark:text-slate-300">{r.item_name}</div>}
                            {r.forecast_order_codes.length > 0 && (
                              <div className="text-[10px] font-mono text-slate-400 truncate max-w-[260px]" title={r.forecast_order_codes.join(", ")}>
                                {r.forecast_order_codes.join(", ")}
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-3 font-mono font-bold whitespace-nowrap text-amber-800 dark:text-amber-300">
                            {fmtQty(r.forecast_qty)} {r.unit || ""}
                          </td>
                          <td className="py-2 pr-3 font-mono font-bold whitespace-nowrap text-indigo-700 dark:text-indigo-300">
                            {fmtQty(r.ordered_qty)} {r.unit || ""}
                          </td>
                          <td className="py-2 pr-3">
                            <PctBar pct={r.ordered_pct} />
                          </td>
                          <td className="py-2 pr-3 font-mono font-bold whitespace-nowrap text-sky-700 dark:text-sky-300">
                            {fmtQty(r.produced_qty)} {r.unit || ""}
                          </td>
                          <td className="py-2 pr-3">
                            <PctBar pct={r.produced_pct} />
                          </td>
                          <td className="py-2 pr-3 font-mono font-bold whitespace-nowrap text-emerald-700 dark:text-emerald-300">
                            {fmtQty(r.delivered_qty)} {r.unit || ""}
                          </td>
                          <td className="py-2 pr-3">
                            <PctBar pct={r.delivered_pct} />
                          </td>
                          <td className="py-2 pr-3 font-mono whitespace-nowrap">
                            {r.in_forecast ? (
                              r.produced_qty > r.forecast_qty ? (
                                <span className="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 font-bold text-[11px]">
                                  Vượt +{fmtQty(Math.round((r.produced_qty - r.forecast_qty) * 1e4) / 1e4)}
                                </span>
                              ) : (
                                <span className="text-slate-700 dark:text-slate-200 font-semibold">{fmtQty(remain)}</span>
                              )
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </Table>
                  <Pager page={pg.page} pageSize={pg.pageSize} total={pg.total} onPage={pg.setPage} />
                </>
              )}
            </>
          ) : null}
        </div>
      )}
    </Card>
  );
}

/**
 * Nhãn quý của một phiếu Forecast; bấm để chỉnh tay (dữ liệu cũ được suy quý tự động có thể sai).
 */
export function ForecastQuarterBadge({
  orderId,
  year,
  quarter,
}: {
  orderId: string;
  year: number | null | undefined;
  quarter: number | null | undefined;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const fallback = nextQuarter();
  const [y, setY] = useState<number>(year ?? fallback.year);
  const [q, setQ] = useState<number>(quarter ?? fallback.quarter);

  const mut = useMutation({
    mutationFn: () =>
      api("/api/factory/intake/ops", {
        method: "POST",
        idempotent: true,
        json: { op: "set_forecast_quarter", order_id: orderId, forecast_year: y, forecast_quarter: q },
      }),
    onSuccess: () => {
      setEditing(false);
      qc.invalidateQueries({ queryKey: ["factory", "internal-orders"] });
      qc.invalidateQueries({ queryKey: ["factory", "internal-order", orderId] });
      qc.invalidateQueries({ queryKey: ["factory", "forecast-quarter-stats"] });
      qc.invalidateQueries({ queryKey: ["factory", "dept-forecasts"] });
    },
  });

  if (!editing) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
        title="Bấm để đổi quý của phiếu Forecast"
        className={`px-1.5 py-0.5 rounded-md border text-[10px] font-bold w-fit cursor-pointer ${
          year && quarter
            ? "bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200"
            : "bg-rose-50 dark:bg-rose-950/50 border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300"
        }`}
      >
        📅 {year && quarter ? formatQuarterLabel(year, quarter) : "Chưa gán quý"} ✎
      </button>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <select className={`${inputClass} !w-20 !py-0.5 !text-[11px]`} value={y} onChange={(e) => setY(Number(e.target.value))} aria-label="Năm Forecast">
        {forecastYearOptions().map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
      <select className={`${inputClass} !w-16 !py-0.5 !text-[11px]`} value={q} onChange={(e) => setQ(Number(e.target.value))} aria-label="Quý Forecast">
        {[1, 2, 3, 4].map((opt) => (
          <option key={opt} value={opt}>
            Q{opt}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={mut.isPending}
        onClick={() => mut.mutate()}
        className="px-1.5 py-0.5 rounded bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-bold cursor-pointer disabled:opacity-60"
      >
        {mut.isPending ? "…" : "Lưu"}
      </button>
      <button type="button" onClick={() => setEditing(false)} className="px-1 text-[10px] text-slate-500 cursor-pointer">
        Hủy
      </button>
      {mut.error && <span className="text-[10px] text-rose-600">{(mut.error as Error).message}</span>}
    </div>
  );
}
