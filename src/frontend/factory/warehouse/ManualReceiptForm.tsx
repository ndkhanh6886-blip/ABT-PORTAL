"use client";

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { Button, Card, ErrorNote, Field, inputClass, Table } from "../ui";
import { CatalogItemCombobox, type CatalogMasterItemOption } from "./CatalogItemCombobox";

type OtherType = "ISSUE" | "TRANSFER" | "ADJUSTMENT";
interface Line {
  item: CatalogMasterItemOption | null;
  qty: string;
  lot_code: string;
  mfr_lot_no: string;
  mfg_date: string;
  expiry_date: string;
}
const blank = (): Line => ({ item: null, qty: "", lot_code: "", mfr_lot_no: "", mfg_date: "", expiry_date: "" });

/**
 * Phiếu nhập tay: hàng đã nhận mà không có đường nhập nào khác (VD ống Oligo giao trước khi có luồng Cung ứng).
 * Hàng chỉ vào khu biệt trữ, mỗi dòng một lô mới chờ QC; QC đạt mới cất kệ / cấp phát được.
 */
export function ManualReceiptForm({
  warehouses,
  initialWarehouseId,
  onDone,
  onSwitchType,
}: {
  warehouses: { id: string; code: string; name: string }[];
  initialWarehouseId: string;
  onDone: () => void;
  onSwitchType: (t: OtherType) => void;
}) {
  const qc = useQueryClient();
  const [whId, setWhId] = useState(initialWarehouseId);
  const [sourceRef, setSourceRef] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<Line[]>([blank()]);
  const catalog = useQuery({
    queryKey: ["factory", "master-items-active"],
    queryFn: () => api<{ rows: CatalogMasterItemOption[]; total: number }>("/api/factory/master/items?page_size=2000&status=ACTIVE"),
  });
  const setL = (i: number, p: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const save = useMutation({
    mutationFn: () =>
      api<{ code: string }>("/api/factory/inv/documents", {
        method: "POST",
        idempotent: true,
        json: {
          doc_type: "RECEIPT",
          warehouse_id: whId,
          source_ref: sourceRef,
          notes,
          lines: lines
            .filter((l) => l.item)
            .map((l) => ({
              item_id: l.item!.id,
              qty: Number(l.qty.replace(",", ".")),
              uom: l.item!.base_uom,
              lot_code: l.lot_code.trim() || null,
              mfr_lot_no: l.mfr_lot_no.trim() || null,
              mfg_date: l.mfg_date || null,
              expiry_date: l.expiry_date || null,
            })),
        },
      }),
    onSuccess: () => {
      ["stock", "documents", "warehouse-hub-ops", "qa-queue", "lot"].forEach((k) => qc.invalidateQueries({ queryKey: ["factory", k] }));
      onDone();
    },
  });
  const ready = lines.some((l) => l.item && Number(l.qty.replace(",", ".")) > 0);

  return (
    <Card title="Lập Phiếu Kho Mới · 📥 Phiếu nhập tay (vào khu biệt trữ, chờ QC)">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Kho nhận *">
            <select className={inputClass} value={whId} onChange={(e) => setWhId(e.target.value)} required>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Loại phiếu">
            <select className={inputClass} value="RECEIPT" onChange={(e) => e.target.value !== "RECEIPT" && onSwitchType(e.target.value as OtherType)}>
              <option value="RECEIPT">📥 Phiếu nhập tay (biệt trữ, chờ QC)</option>
              <option value="TRANSFER">Điều chuyển / Cấp phát kho</option>
              <option value="ISSUE">Xuất tiêu hao</option>
              <option value="ADJUSTMENT">Điều chỉnh kiểm kê</option>
            </select>
          </Field>
          <Field label="Chứng từ gốc *">
            <input className={inputClass} placeholder="Số phiếu giao, PO, biên bản bàn giao…" value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} required />
          </Field>
          <Field label="Lý do nhập tay *">
            <input className={inputClass} placeholder="VD: nhập bù ống Oligo đã giao theo PR2612-0006" value={notes} onChange={(e) => setNotes(e.target.value)} required minLength={5} />
          </Field>
        </div>
        <p className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 rounded-lg px-3 py-2">
          Hàng nhập tay chỉ vào <b>khu biệt trữ</b> của kho, mỗi dòng tạo một lô mới ở trạng thái chờ QC. QC đạt mới cất kệ / cấp phát được. Ống Oligo: ghi
          mã lô bằng mã trình tự (VD 0261200049) để QC truy được nguồn gốc. Để trống mã lô thì hệ thống tự sinh.
        </p>
        <Table head={["Vật tư *", "Số lượng *", "Mã lô", "Lô NSX", "Ngày SX", "Hạn dùng", ""]}>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className="py-1 pr-2 min-w-[260px]">
                <CatalogItemCombobox
                  value={l.item?.id ?? ""}
                  selectedLabel={l.item ? `${l.item.code} — ${l.item.name}` : undefined}
                  items={catalog.data?.rows ?? []}
                  totalCatalogCount={catalog.data?.total}
                  onSelect={(it) => setL(i, { item: it })}
                  onClear={() => setL(i, { item: null })}
                />
              </td>
              <td className="py-1 pr-2">
                <div className="flex items-center gap-1">
                  <input className={`${inputClass} w-20`} inputMode="decimal" value={l.qty} onChange={(e) => setL(i, { qty: e.target.value })} aria-label={`Số lượng dòng ${i + 1}`} />
                  <span className="text-xs text-slate-500">{l.item?.base_uom}</span>
                </div>
              </td>
              <td className="py-1 pr-2"><input className={`${inputClass} w-32 font-mono`} value={l.lot_code} onChange={(e) => setL(i, { lot_code: e.target.value })} aria-label={`Mã lô dòng ${i + 1}`} /></td>
              <td className="py-1 pr-2"><input className={`${inputClass} w-28`} value={l.mfr_lot_no} onChange={(e) => setL(i, { mfr_lot_no: e.target.value })} aria-label={`Lô NSX dòng ${i + 1}`} /></td>
              <td className="py-1 pr-2"><input type="date" className={inputClass} value={l.mfg_date} onChange={(e) => setL(i, { mfg_date: e.target.value })} aria-label={`Ngày SX dòng ${i + 1}`} /></td>
              <td className="py-1 pr-2"><input type="date" className={inputClass} value={l.expiry_date} onChange={(e) => setL(i, { expiry_date: e.target.value })} aria-label={`Hạn dùng dòng ${i + 1}`} /></td>
              <td className="py-1">
                {lines.length > 1 && (
                  <button type="button" className="text-xs text-rose-600 hover:underline" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                    Xóa
                  </button>
                )}
              </td>
            </tr>
          ))}
        </Table>
        <div>
          <Button type="button" variant="ghost" onClick={() => setLines([...lines, blank()])}>+ Thêm dòng</Button>
        </div>
        <ErrorNote error={save.error ?? catalog.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onDone}>Hủy</Button>
          <Button type="submit" disabled={save.isPending || !ready}>{save.isPending ? "Đang ghi sổ…" : "Ghi sổ phiếu nhập"}</Button>
        </div>
      </form>
    </Card>
  );
}
