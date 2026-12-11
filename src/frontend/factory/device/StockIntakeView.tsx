"use client";

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, fmtDateTime } from "../api";
import { Button, Card, Empty, ErrorNote, Field, inputClass, Pager, StatusBadge, Table, usePagination } from "../ui";

interface IntakeRow {
  id: string;
  doc_code: string;
  doc_type: "RECEIPT" | "RETURN";
  notes: string | null;
  posted_at: string;
  posted_by_name: string | null;
  item_code: string;
  item_name: string;
  lot_code: string;
  lot_status: string;
  on_hand: number;
}

type Kind = "EXISTING" | "RETURN";

const EMPTY = { model_id: "", serials: "", customer_name: "", notes: "", checked: false };

/** Nhập kho máy không qua lệnh lắp ráp trên portal: máy tồn sẵn ở xưởng, hoặc máy khách trả về. */
export function StockIntakeView({ canExisting, canReturn }: { canExisting: boolean; canReturn: boolean }) {
  const qc = useQueryClient();
  const models = useQuery({
    queryKey: ["factory", "device", "models"],
    queryFn: () => api<{ id: string; code: string; name: string }[]>("/api/factory/device/models"),
  });
  const list = useQuery({ queryKey: ["factory", "device", "stock-intake"], queryFn: () => api<IntakeRow[]>("/api/factory/device/stock-intake") });
  const pg = usePagination(list.data ?? [], 15);
  const [kind, setKind] = useState<Kind>(canExisting ? "EXISTING" : "RETURN");
  const [f, setF] = useState(EMPTY);
  const serials = f.serials.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
  const save = useMutation({
    mutationFn: () =>
      api<{ code: string; lots: string[]; kind: Kind }>("/api/factory/device/stock-intake", {
        method: "POST",
        idempotent: true,
        json: { kind, model_id: f.model_id, serials, customer_name: f.customer_name || null, notes: f.notes, checked: f.checked },
      }),
    onSuccess: () => {
      setF(EMPTY);
      qc.invalidateQueries({ queryKey: ["factory"] });
    },
  });
  const edit = (patch: Partial<typeof EMPTY>) => {
    if (save.data || save.error) save.reset();
    setF({ ...f, ...patch });
  };
  const pick = (k: Kind) => {
    save.reset();
    setKind(k);
  };

  return (
    <div className="flex flex-col gap-3">
      {(canExisting || canReturn) && (
        <Card title="Nhập máy tồn / trả về (không qua lệnh lắp ráp)">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <div className="flex flex-wrap gap-2">
              {canExisting && <Button type="button" variant={kind === "EXISTING" ? "primary" : "ghost"} onClick={() => pick("EXISTING")}>📦 Máy tồn sẵn ở xưởng</Button>}
              {canReturn && <Button type="button" variant={kind === "RETURN" ? "primary" : "ghost"} onClick={() => pick("RETURN")}>↩️ Khách trả về</Button>}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {kind === "EXISTING"
                ? "Dùng cho máy làm trước khi có portal, đã kiểm tra đạt: vào kho là giao được ngay."
                : "Máy vào khu biệt trữ và chờ QC kiểm tra. Chỉ giao lại được sau khi QC đạt và giải phóng lô."}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Model thiết bị *">
                <select className={inputClass} value={f.model_id} onChange={(e) => edit({ model_id: e.target.value })} required>
                  <option value="">Chọn model</option>
                  {models.data?.map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}
                </select>
              </Field>
              {kind === "RETURN" && (
                <Field label="Khách hàng trả máy *">
                  <input className={inputClass} value={f.customer_name} onChange={(e) => edit({ customer_name: e.target.value })} required />
                </Field>
              )}
              <Field label="Số serial * (mỗi dòng một máy)" hint={serials.length ? `${serials.length} máy` : undefined}>
                <textarea className={`${inputClass} font-mono`} rows={3} value={f.serials} onChange={(e) => edit({ serials: e.target.value })} required />
              </Field>
              <Field label={kind === "RETURN" ? "Lý do trả, tình trạng máy *" : "Nguồn máy, kết quả kiểm tra *"}>
                <textarea className={inputClass} rows={3} value={f.notes} onChange={(e) => edit({ notes: e.target.value })} required minLength={5} />
              </Field>
            </div>
            {kind === "EXISTING" && (
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={f.checked} onChange={(e) => edit({ checked: e.target.checked })} required />
                Xác nhận các máy này đã được kiểm tra đạt (ghi vào nhật ký kèm tên bạn)
              </label>
            )}
            <div><Button type="submit" disabled={save.isPending || !serials.length}>{save.isPending ? "Đang nhập…" : "Nhập kho"}</Button></div>
            <ErrorNote error={save.error} />
            {save.data && (
              <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">
                Đã nhập {save.data.lots.length} máy ({save.data.lots.join(", ")}), phiếu {save.data.code}.
                {save.data.kind === "RETURN" ? " Máy đang chờ QC." : " Đã có trong Tồn kho theo lô."}
              </p>
            )}
          </form>
        </Card>
      )}

      <Card title="Máy đã nhập">
        <ErrorNote error={list.error} />
        {list.isLoading && <p className="text-xs text-slate-400">Đang tải…</p>}
        {list.data?.length === 0 && <Empty>Chưa nhập máy tồn / trả về nào.</Empty>}
        {!!list.data?.length && (
          <>
            <Table head={["Số lô / serial", "Thiết bị", "Loại", "Trạng thái", "Tồn", "Phiếu", "Ghi chú", "Người / lúc"]}>
              {pg.paged.map((r) => (
                <tr key={r.id}>
                  <td className="py-1.5 pr-3 font-mono font-semibold whitespace-nowrap">{r.lot_code}</td>
                  <td className="py-1.5 pr-3">{r.item_code} · {r.item_name}</td>
                  <td className="py-1.5 pr-3 whitespace-nowrap">{r.doc_type === "RETURN" ? "↩️ Trả về" : "📦 Tồn sẵn"}</td>
                  <td className="py-1.5 pr-3"><StatusBadge status={r.lot_status} /></td>
                  <td className="py-1.5 pr-3 text-right">{r.on_hand}</td>
                  <td className="py-1.5 pr-3 font-mono text-xs whitespace-nowrap">{r.doc_code}</td>
                  <td className="py-1.5 pr-3 text-xs">{r.notes}</td>
                  <td className="py-1.5 pr-3 text-xs whitespace-nowrap">{r.posted_by_name} · {fmtDateTime(r.posted_at)}</td>
                </tr>
              ))}
            </Table>
            <Pager page={pg.page} pageSize={pg.pageSize} total={pg.total} onPage={pg.setPage} />
          </>
        )}
      </Card>
    </div>
  );
}
