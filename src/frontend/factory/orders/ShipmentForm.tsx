"use client";

import React, { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, fmtDate, fmtQty } from "../api";
import { Button, ErrorNote, Field, inputClass, Table } from "../ui";
import { findAccessorySet } from "@/frontend/utils/extractionAccessories";
import { isVariantTwinItem, lineVariantLabel, matchLotVariant, type LotVariantMatch } from "@/frontend/utils/lotVariant";

export interface OrderLine {
  id: string;
  line_no: number;
  kd_item_code: string;
  kd_item_name: string | null;
  kd_unit: string | null;
  item_id: string | null;
  item_code: string | null;
  base_uom: string | null;
  kd_unit_factor: string | null;
  qty: string;
  qty_delivered: string;
  accessory_set?: string | null;
  supply_form?: string | null;
}
interface StockRow {
  id: string;
  item_id: string;
  item_code?: string | null;
  location_id: string;
  lot_id: string | null;
  lot_code: string | null;
  lot_status: string | null;
  expiry_date: string | null;
  location_code: string;
  is_quarantine: boolean;
  qty_available: string;
  lot_accessory_set?: string | null;
  lot_supply_form?: string | null;
}
interface Pick {
  stockId: string;
  lotId: string | null;
  locationId: string;
  qty: string;
  /** Lô khác mã phụ / dạng cung cấp của dòng đặt: bắt buộc người xuất xác nhận. */
  mismatch: string | null;
  confirmMismatch: boolean;
}

function LineStock({ warehouseId, line, pick, onPick }: { warehouseId: string; line: OrderLine; pick?: Pick; onPick: (p: Pick | undefined) => void }) {
  const stock = useQuery({
    queryKey: ["factory", "stock", "ship", warehouseId, line.item_code],
    queryFn: () => api<{ rows: StockRow[] }>(`/api/factory/inv/stock?warehouse_id=${warehouseId}&status=RELEASED&page_size=200&q=${encodeURIComponent(line.item_code ?? "")}`),
    enabled: Boolean(warehouseId && line.item_code),
  });
  const variant = lineVariantLabel(line);
  const accVariant = line.accessory_set ? findAccessorySet(line.accessory_set)?.variant ?? null : null;
  const rows: (StockRow & { match: LotVariantMatch })[] = (stock.data?.rows ?? [])
    // cả lô của mã song sinh mang đuôi mã phụ (vd HI-007.A-B32 cho dòng HI-007.A.B32)
    .filter((r) => (r.item_id === line.item_id || isVariantTwinItem(line.item_code, line.accessory_set, r.item_code)) && !r.is_quarantine)
    .map((r) => ({ ...r, match: matchLotVariant(line, { lot_code: r.lot_code, accessory_set: r.lot_accessory_set, supply_form: r.lot_supply_form }) }));
  const matching = rows.filter((r) => r.match.status !== "MISMATCH");
  const others = rows.filter((r) => r.match.status === "MISMATCH");
  const open = Number(line.qty) - Number(line.qty_delivered);
  const factor = Number(line.kd_unit_factor || 1) || 1;
  const hasConversion = Math.abs(factor - 1) > 1e-6;
  const optionLabel = (r: StockRow) => {
    const availBase = Number(r.qty_available);
    const availKd = availBase / factor;
    return `Lô ${r.lot_code ?? "—"} · ${r.location_code} · HSD ${fmtDate(r.expiry_date)} · còn ${fmtQty(availKd)} ${line.kd_unit ?? ""}${
      hasConversion ? ` (${fmtQty(availBase)} ${line.base_uom ?? ""})` : ""
    }`;
  };
  return (
    <tr>
      <td className="py-2 pr-3">
        <div>
          {line.kd_item_code}
          {accVariant ? <span className="font-bold text-indigo-700 dark:text-indigo-300">.{accVariant}</span> : null} →{" "}
          {line.item_code ?? <span className="text-rose-600">chưa gắn mã</span>}
        </div>
        {variant && <div className="text-[10px] mt-0.5 font-semibold text-indigo-700 dark:text-indigo-300">Giao đúng: {variant}</div>}
        {hasConversion && (
          <div className={`text-[10px] mt-0.5 ${factor < 1 ? "text-amber-700 dark:text-amber-300 font-semibold" : "text-slate-500"}`}>
            {factor < 1 ? "⚠️ " : ""}Quy đổi: 1 {line.kd_unit || "ĐV KD"} = {fmtQty(factor)} {line.base_uom || "ĐV kho"}
            {factor < 1 ? " (kiểm tra hệ số quy đổi trên Danh mục vật tư nếu bị ngược)" : ""}
          </div>
        )}
      </td>
      <td className="py-2 pr-3 whitespace-nowrap">{fmtQty(open)} {line.kd_unit}</td>
      <td className="py-2 pr-3 min-w-64">
        <select
          className={inputClass}
          value={pick?.stockId ?? ""}
          onChange={(e) => {
            const chosenRow = rows.find((r) => r.id === e.target.value);
            onPick(
              chosenRow
                ? {
                    stockId: chosenRow.id,
                    lotId: chosenRow.lot_id,
                    locationId: chosenRow.location_id,
                    qty: pick?.qty ?? String(open),
                    mismatch: chosenRow.match.status === "MISMATCH" ? chosenRow.match.message : null,
                    confirmMismatch: false,
                  }
                : undefined
            );
          }}
        >
          <option value="">— không giao dòng này —</option>
          {variant && matching.length === 0 && rows.length > 0 && <option value="" disabled>(không có lô đúng {variant})</option>}
          {matching.map((r) => (
            <option key={r.id} value={r.id}>
              {r.match.status === "UNKNOWN" ? "❔ " : ""}
              {optionLabel(r)}
            </option>
          ))}
          {others.length > 0 && (
            <optgroup label={`⚠️ Khác biến thể dòng đặt (${variant})`}>
              {others.map((r) => (
                <option key={r.id} value={r.id}>
                  ⚠️ {optionLabel(r)} · {r.match.actual ?? "lô mã chính"}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {pick?.mismatch && (
          <label className="mt-1 flex items-start gap-1.5 text-[11px] text-amber-800 dark:text-amber-200">
            <input type="checkbox" checked={pick.confirmMismatch} onChange={(e) => onPick({ ...pick, confirmMismatch: e.target.checked })} />
            <span>⚠️ {pick.mismatch} Xác nhận giao lô thay thế (ghi nhật ký).</span>
          </label>
        )}
        <ErrorNote error={stock.error} />
      </td>
      <td className="py-2 pr-3 w-28">{pick && <input className={inputClass} inputMode="decimal" value={pick.qty} onChange={(e) => onPick({ ...pick, qty: e.target.value })} />}</td>
    </tr>
  );
}

/** Ships released, unexpired lots from the department's own warehouse (quantities in the Kinh doanh unit). */
export function ShipmentForm({
  orderId,
  orgUnitId,
  lines,
  onDone,
}: {
  orderId: string;
  orgUnitId: string;
  lines: OrderLine[];
  onDone: () => void;
}) {
  const warehouses = useQuery({
    queryKey: ["factory", "warehouses"],
    queryFn: () => api<{ id: string; code: string; name: string; owner_org_unit_id: string }[]>("/api/factory/master/warehouses"),
  });
  const own = warehouses.data?.filter((w) => w.owner_org_unit_id === orgUnitId) ?? [];
  const [warehouseId, setWarehouseId] = useState("");
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const ship = useMutation({
    mutationFn: async () => {
      const chosen = Object.entries(picks);
      return api("/api/factory/intake/shipments", {
        method: "POST",
        idempotent: true,
        json: {
          order_id: orderId,
          warehouse_id: warehouseId,
          lines: chosen.map(([order_line_id, p]) => ({
            order_line_id,
            lot_id: p.lotId,
            from_location_id: p.locationId,
            qty: Number(p.qty.replace(",", ".")),
            allow_variant_mismatch: p.mismatch ? p.confirmMismatch : undefined,
          })),
        },
      });
    },
    onSuccess: onDone,
  });
  const open = lines.filter((l) => Number(l.qty_delivered) < Number(l.qty));
  const unconfirmed = Object.values(picks).some((p) => p.mismatch && !p.confirmMismatch);

  return (
    <form className="flex flex-col gap-2 p-3 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/60 dark:bg-sky-950/30" onSubmit={(e) => { e.preventDefault(); ship.mutate(); }}>
      <div className="text-xs font-bold">Xuất giao hàng — chỉ lô đã giải phóng, còn hạn, từ kho của phòng.</div>
      <Field label="Kho xuất">
        <select className={`${inputClass} sm:w-72`} value={warehouseId} onChange={(e) => { setWarehouseId(e.target.value); setPicks({}); }} required>
          <option value="">Chọn kho thành phẩm của phòng</option>
          {own.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
        </select>
      </Field>
      {warehouseId && (
        <Table head={["Mã hàng KD → nhà máy", "Còn phải giao", "Lô / vị trí", "SL giao (ĐV KD)"]}>
          {open.map((l) => (
            <LineStock
              key={l.id}
              warehouseId={warehouseId}
              line={l}
              pick={picks[l.id]}
              onPick={(p) => {
                const next = { ...picks };
                if (p) next[l.id] = p;
                else delete next[l.id];
                setPicks(next);
              }}
            />
          ))}
        </Table>
      )}
      <ErrorNote error={ship.error ?? warehouses.error} />
      <div><Button type="submit" disabled={ship.isPending || !Object.keys(picks).length || unconfirmed}>{ship.isPending ? "Đang xuất…" : "Xuất giao hàng"}</Button></div>
    </form>
  );
}
