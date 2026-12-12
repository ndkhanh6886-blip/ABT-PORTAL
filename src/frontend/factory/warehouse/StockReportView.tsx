"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as XLSX from "xlsx";
import { api, fmtDate, fmtQty, vnToday } from "../api";
import { renderHtmlToPrintWindow } from "../coa";
import { Button, Card, Empty, ErrorNote, Field, inputClass, Table } from "../ui";
import {
  buildLinesPrintHtml,
  buildSummaryPrintHtml,
  linesSheet,
  periodLabel,
  summarySheet,
  type LineRow,
  type SummaryWarehouse,
} from "./stockReportPrint";

type Kind = "summary" | "in" | "out";
const ITEM_TYPES: Record<string, string> = {
  RAW_MATERIAL: "Nguyên liệu",
  REAGENT: "Hóa chất / thuốc thử",
  CONSUMABLE: "Vật tư tiêu hao",
  COMPONENT: "Linh kiện",
  SEMI_FINISHED: "Bán thành phẩm",
  FINISHED_KIT: "Kit thành phẩm",
  DEVICE: "Thiết bị",
  SPARE_PART: "Phụ tùng",
};

const monthRange = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return { from: `${ym}-01`, to: `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}` };
};

/** Báo cáo kho theo kỳ: Tổng hợp Nhập – Xuất – Tồn, Thống kê nhập kho, Thống kê xuất kho; in A4 và xuất Excel. */
export function StockReportView({ warehouses }: { warehouses: { id: string; code: string; name: string }[] }) {
  const thisMonth = vnToday().slice(0, 7);
  const [kind, setKind] = useState<Kind>("summary");
  const [month, setMonth] = useState(thisMonth);
  const [range, setRange] = useState(monthRange(thisMonth));
  const [whId, setWhId] = useState("");
  const [itemType, setItemType] = useState("");
  const [q, setQ] = useState("");
  const [byLot, setByLot] = useState(false);
  const [applied, setApplied] = useState({ kind, ...range, whId, itemType, q, byLot });

  const params = new URLSearchParams({
    kind: applied.kind,
    from: applied.from,
    to: applied.to,
    ...(applied.whId ? { warehouse_id: applied.whId } : {}),
    ...(applied.itemType ? { item_type: applied.itemType } : {}),
    ...(applied.q ? { q: applied.q } : {}),
    ...(applied.byLot ? { by_lot: "1" } : {}),
  });
  const report = useQuery({
    queryKey: ["factory", "stock-report", params.toString()],
    queryFn: () => api<{ warehouses?: SummaryWarehouse[]; rows?: LineRow[] }>(`/api/factory/inv/reports?${params}`),
  });
  const whs = report.data?.warehouses ?? [];
  const lines = report.data?.rows ?? [];
  const whLabel = applied.whId ? (() => { const w = warehouses.find((x) => x.id === applied.whId); return w ? `Kho ${w.code} – ${w.name}` : ""; })() : "Tất cả các kho";
  const fileTag = `${applied.from}_${applied.to}${applied.whId ? `_${warehouses.find((x) => x.id === applied.whId)?.code ?? ""}` : ""}`;

  const print = () => {
    const html =
      applied.kind === "summary"
        ? buildSummaryPrintHtml(whs, applied.from, applied.to, applied.byLot)
        : buildLinesPrintHtml(lines, applied.kind === "in" ? "IN" : "OUT", applied.from, applied.to, whLabel);
    renderHtmlToPrintWindow(html);
  };
  const excel = () => {
    const aoa = applied.kind === "summary" ? summarySheet(whs, applied.from, applied.to, applied.byLot) : linesSheet(lines, applied.kind === "in" ? "IN" : "OUT", applied.from, applied.to);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), applied.kind === "summary" ? "Nhap-Xuat-Ton" : applied.kind === "in" ? "Nhap kho" : "Xuat kho");
    XLSX.writeFile(wb, `${applied.kind === "summary" ? "nhap-xuat-ton" : applied.kind === "in" ? "thong-ke-nhap-kho" : "thong-ke-xuat-kho"}_${fileTag}.xlsx`);
  };
  const empty = applied.kind === "summary" ? !whs.length : !lines.length;

  return (
    <Card
      title={`📊 Báo cáo kho · ${periodLabel(applied.from, applied.to).toLowerCase()}`}
      actions={
        <>
          <Button variant="ghost" onClick={print} disabled={!report.data || empty}>🖨️ In báo cáo</Button>
          <Button variant="ghost" onClick={excel} disabled={!report.data || empty}>📥 Xuất Excel</Button>
        </>
      }
    >
      <form
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8 items-end mb-3"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied({ kind, ...range, whId, itemType, q, byLot });
        }}
      >
        <Field label="Loại báo cáo">
          <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            <option value="summary">Tổng hợp Nhập – Xuất – Tồn</option>
            <option value="in">Thống kê nhập kho (từng dòng)</option>
            <option value="out">Thống kê xuất kho (từng dòng)</option>
          </select>
        </Field>
        <Field label="Tháng">
          <input
            type="month"
            className={inputClass}
            value={month}
            onChange={(e) => {
              setMonth(e.target.value);
              if (e.target.value) setRange(monthRange(e.target.value));
            }}
          />
        </Field>
        <Field label="Từ ngày">
          <input type="date" className={inputClass} value={range.from} onChange={(e) => { setRange({ ...range, from: e.target.value }); setMonth(""); }} required />
        </Field>
        <Field label="Đến ngày">
          <input type="date" className={inputClass} value={range.to} onChange={(e) => { setRange({ ...range, to: e.target.value }); setMonth(""); }} required />
        </Field>
        <Field label="Kho">
          <select className={inputClass} value={whId} onChange={(e) => setWhId(e.target.value)}>
            <option value="">Tất cả các kho</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>{w.code} — {w.name}</option>
            ))}
          </select>
        </Field>
        <Field label="Loại vật tư">
          <select className={inputClass} value={itemType} onChange={(e) => setItemType(e.target.value)}>
            <option value="">Tất cả</option>
            {Object.entries(ITEM_TYPES).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </Field>
        <Field label="Mã / tên hàng">
          <input className={inputClass} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Lọc theo mã, tên…" />
        </Field>
        <div className="flex flex-col gap-1.5">
          {kind === "summary" && (
            <label className="text-xs flex items-center gap-1.5">
              <input type="checkbox" checked={byLot} onChange={(e) => setByLot(e.target.checked)} /> Chi tiết theo lô
            </label>
          )}
          <Button type="submit">Xem báo cáo</Button>
        </div>
      </form>
      <ErrorNote error={report.error} />
      {report.isLoading && <p className="text-xs text-slate-400">Đang tổng hợp…</p>}
      {report.data && empty && <Empty>Không có phát sinh trong kỳ này.</Empty>}
      {applied.kind === "summary" &&
        whs.map((w) => {
          const tot = (k: "opening" | "qty_in" | "qty_out" | "closing") => w.rows.reduce((s, r) => s + r[k], 0);
          return (
            <div key={w.code} className="mb-4">
              <div className="text-xs font-bold mb-1">Kho {w.code} – {w.name} ({w.rows.length} dòng)</div>
              <Table head={["Mã hàng", "Tên hàng", ...(applied.byLot ? ["Số lô"] : []), "ĐVT", "Tồn đầu kỳ", "Nhập", "Xuất", "Tồn cuối kỳ"]}>
                {w.rows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-1 pr-3 font-mono">{r.item_code}</td>
                    <td className="py-1 pr-3">{r.item_name}</td>
                    {applied.byLot && <td className="py-1 pr-3 font-mono">{r.lot_code ?? "—"}</td>}
                    <td className="py-1 pr-3">{r.uom}</td>
                    <td className="py-1 pr-3 text-right">{r.opening ? fmtQty(r.opening) : ""}</td>
                    <td className="py-1 pr-3 text-right">{r.qty_in ? fmtQty(r.qty_in) : ""}</td>
                    <td className="py-1 pr-3 text-right">{r.qty_out ? fmtQty(r.qty_out) : ""}</td>
                    <td className={`py-1 pr-3 text-right font-bold ${r.closing < 0 ? "text-rose-600" : ""}`}>{r.closing ? fmtQty(r.closing) : ""}</td>
                  </tr>
                ))}
                <tr className="font-bold border-t border-line">
                  <td className="py-1 pr-3" colSpan={applied.byLot ? 4 : 3}>Cộng kho {w.code}</td>
                  <td className="py-1 pr-3 text-right">{fmtQty(tot("opening"))}</td>
                  <td className="py-1 pr-3 text-right">{fmtQty(tot("qty_in"))}</td>
                  <td className="py-1 pr-3 text-right">{fmtQty(tot("qty_out"))}</td>
                  <td className="py-1 pr-3 text-right">{fmtQty(tot("closing"))}</td>
                </tr>
              </Table>
            </div>
          );
        })}
      {applied.kind !== "summary" && lines.length > 0 && (
        <Table head={["#", "Ngày", "Số phiếu", "Kho", "Mã hàng", "Tên hàng", "Số lô", "Hạn dùng", applied.kind === "in" ? "SL nhập" : "SL xuất", "ĐVT", "Nghiệp vụ"]}>
          {lines.map((r, i) => (
            <tr key={i}>
              <td className="py-1 pr-3">{i + 1}</td>
              <td className="py-1 pr-3">{fmtDate(r.date)}</td>
              <td className="py-1 pr-3 font-mono">{r.doc_code}</td>
              <td className="py-1 pr-3 font-mono">{r.warehouse_code}</td>
              <td className="py-1 pr-3 font-mono">{r.item_code}</td>
              <td className="py-1 pr-3">{r.item_name}</td>
              <td className="py-1 pr-3 font-mono">{r.lot_code ?? "—"}</td>
              <td className="py-1 pr-3">{fmtDate(r.expiry_date)}</td>
              <td className="py-1 pr-3 text-right font-bold">{fmtQty(r.qty)}</td>
              <td className="py-1 pr-3">{r.uom}</td>
              <td className="py-1 pr-3">{r.flow}{applied.kind === "in" ? (r.from_wh && r.from_wh !== r.warehouse_code ? ` (từ ${r.from_wh})` : "") : (r.to_wh && r.to_wh !== r.warehouse_code ? ` (đến ${r.to_wh})` : "")}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
