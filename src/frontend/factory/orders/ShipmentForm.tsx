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

const numQty = (v: string) => Number(v.replace(",", ".")) || 0;
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Một dòng đặt hàng có thể giao từ nhiều lô: mỗi lô một hàng chọn, mỗi lô chỉ chọn một lần trong dòng. */
function LineStock({ warehouseId, line, picks, onPicks }: { warehouseId: string; line: OrderLine; picks: Pick[]; onPicks: (p: Pick[]) => void }) {
  const [adding, setAdding] = useState(false);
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
  const total = round6(picks.reduce((sum, p) => sum + numQty(p.qty), 0));
  const factor = Number(line.kd_unit_factor || 1) || 1;
  const slots: (Pick | undefined)[] = adding || picks.length === 0 ? [...picks, undefined] : picks;
  const usedIds = new Set(picks.map((p) => p.stockId));
  const canAdd = !adding && picks.length > 0 && total < open && rows.some((r) => !usedIds.has(r.id));
  const setSlot = (idx: number, p: Pick | undefined) => {
    const next = [...picks];
    if (p) next[idx] = p;
    else next.splice(idx, 1);
    setAdding(false);
    onPicks(next);
  };
  const hasConversion = Math.abs(factor - 1) > 1e-6;
  const optionLabel = (r: StockRow) => {
    const availBase = Number(r.qty_available);
    const availKd = availBase / factor;
    return `Lô ${r.lot_code ?? "—"} · ${r.location_code} · HSD ${fmtDate(r.expiry_date)} · còn ${fmtQty(availKd)} ${line.kd_unit ?? ""}${
      hasConversion ? ` (${fmtQty(availBase)} ${line.base_uom ?? ""})` : ""
    }`;
  };
  return (
    <>
      {slots.map((pick, idx) => {
        const last = idx === slots.length - 1;
        // Ẩn lô đã chọn ở hàng khác của cùng dòng
        const free = (r: StockRow) => r.id === pick?.stockId || !usedIds.has(r.id);
        return (
          <tr key={pick?.stockId ?? "new"}>
            {idx === 0 && (
              <>
                <td className="py-2 pr-3 align-top" rowSpan={slots.length}>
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
                <td className="py-2 pr-3 whitespace-nowrap align-top" rowSpan={slots.length}>
                  {fmtQty(open)} {line.kd_unit}
                  {picks.length > 1 && <div className="text-[10px] mt-0.5 text-slate-500">Đang giao: {fmtQty(total)}</div>}
                  {total > open + 1e-9 && <div className="text-[10px] mt-0.5 font-semibold text-rose-600">Vượt số còn phải giao</div>}
                </td>
              </>
            )}
            <td className="py-2 pr-3 min-w-64 align-top">
              <select
                className={inputClass}
                value={pick?.stockId ?? ""}
                onChange={(e) => {
                  const chosenRow = rows.find((r) => r.id === e.target.value);
                  if (!chosenRow) return setSlot(idx, undefined);
                  // Gợi ý: phần còn thiếu của dòng, không quá tồn của lô
                  const missing = round6(open - total + (pick ? numQty(pick.qty) : 0));
                  const inLot = Math.floor((Number(chosenRow.qty_available) / factor) * 1e6 + 1e-3) / 1e6;
                  setSlot(idx, {
                    stockId: chosenRow.id,
                    lotId: chosenRow.lot_id,
                    locationId: chosenRow.location_id,
                    qty: String(Math.max(0, Math.min(missing, inLot))),
                    mismatch: chosenRow.match.status === "MISMATCH" ? chosenRow.match.message : null,
                    confirmMismatch: false,
                  });
                }}
              >
                <option value="">{picks.length > 0 ? (pick ? "— bỏ lô này —" : "— chọn thêm lô —") : "— không giao dòng này —"}</option>
                {variant && matching.length === 0 && rows.length > 0 && <option value="" disabled>(không có lô đúng {variant})</option>}
                {matching.filter(free).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.match.status === "UNKNOWN" ? "❔ " : ""}
                    {optionLabel(r)}
                  </option>
                ))}
                {others.some(free) && (
                  <optgroup label={`⚠️ Khác biến thể dòng đặt (${variant})`}>
                    {others.filter(free).map((r) => (
                      <option key={r.id} value={r.id}>
                        ⚠️ {optionLabel(r)} · {r.match.actual ?? "lô mã chính"}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              {pick?.mismatch && (
                <label className="mt-1 flex items-start gap-1.5 text-[11px] text-amber-800 dark:text-amber-200">
                  <input type="checkbox" checked={pick.confirmMismatch} onChange={(e) => setSlot(idx, { ...pick, confirmMismatch: e.target.checked })} />
                  <span>⚠️ {pick.mismatch} Xác nhận giao lô thay thế (ghi nhật ký).</span>
                </label>
              )}
              {last && canAdd && (
                <div className="mt-1">
                  <Button type="button" variant="secondary" onClick={() => setAdding(true)}>+ Thêm lô</Button>
                </div>
              )}
              {last && <ErrorNote error={stock.error} />}
            </td>
            <td className="py-2 pr-3 w-28 align-top">
              {pick && <input className={inputClass} inputMode="decimal" value={pick.qty} onChange={(e) => setSlot(idx, { ...pick, qty: e.target.value })} />}
            </td>
          </tr>
        );
      })}
    </>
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
  const [picks, setPicks] = useState<Record<string, Pick[]>>({});
  const ship = useMutation({
    mutationFn: async () => {
      const chosen = Object.entries(picks).flatMap(([id, list]) => list.map((p) => [id, p] as const));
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
            qty: numQty(p.qty),
            allow_variant_mismatch: p.mismatch ? p.confirmMismatch : undefined,
          })),
        },
      });
    },
    onSuccess: onDone,
  });
  const open = lines.filter((l) => Number(l.qty_delivered) < Number(l.qty));
  const unconfirmed = Object.values(picks).flat().some((p) => p.mismatch && !p.confirmMismatch);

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
              key={`${warehouseId}-${l.id}`}
              warehouseId={warehouseId}
              line={l}
              picks={picks[l.id] ?? []}
              onPicks={(p) => setPicks((prev) => ({ ...prev, [l.id]: p }))}
            />
          ))}
        </Table>
      )}
      <ErrorNote error={ship.error ?? warehouses.error} />
      <div><Button type="submit" disabled={ship.isPending || !Object.values(picks).some((p) => p.length) || unconfirmed}>{ship.isPending ? "Đang xuất…" : "Xuất giao hàng"}</Button></div>
    </form>
  );
}
