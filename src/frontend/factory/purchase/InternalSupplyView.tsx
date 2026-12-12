"use client";

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, fmtDate, fmtQty } from "../api";
import { Button, Card, Empty, ErrorNote, StatusBadge, Table, type StatusTone } from "../ui";

interface Line {
  line_no: number;
  qty: number;
  uom: string;
  lot_code: string;
  lot_status: string;
  item_code: string;
  item_name: string;
  qc_code: string | null;
  stage: "TO_RECEIVE" | "IN_QC" | "TO_ISSUE" | "ISSUED" | "REJECTED";
}
interface Doc {
  id: string;
  code: string;
  status: "DRAFT" | "POSTED";
  notes: string | null;
  created_at: string;
  kd_po_code: string | null;
  io_code: string | null;
  pr_code: string | null;
  requester_name: string | null;
  target_warehouse_code: string | null;
  lines: Line[];
  done: boolean;
}

const STAGE: Record<Line["stage"], { label: string; tone: StatusTone }> = {
  TO_RECEIVE: { label: "Chờ Cung ứng nhập", tone: "pending" },
  IN_QC: { label: "Đang chờ QC", tone: "review" },
  TO_ISSUE: { label: "QC đạt · chờ cấp phát", tone: "info" },
  ISSUED: { label: "Đã cấp phát", tone: "success" },
  REJECTED: { label: "QC loại", tone: "danger" },
};

/**
 * Hàng phòng khối Kỹ thuật (Oligo…) làm theo đề nghị của phòng khác: Cung ứng nhập Kho Tổng (biệt trữ),
 * QC kiểm từng lô, đạt thì Cung ứng cấp phát sang kho phòng đề nghị.
 */
export function InternalSupplyView({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const [showDone, setShowDone] = useState(false);
  const list = useQuery({ queryKey: ["factory", "internal-supply"], queryFn: () => api<Doc[]>("/api/factory/purchase/ops?view=internal_supply") });
  const act = useMutation({
    mutationFn: (v: { op: "receive_internal_supply" | "issue_internal_supply"; document_id: string }) =>
      api<{ code: string; lots?: string[]; waiting?: string[]; to?: string }>("/api/factory/purchase/ops", { method: "POST", idempotent: true, json: v }),
    onSuccess: () => ["internal-supply", "stock", "lot", "qa-queue"].forEach((k) => qc.invalidateQueries({ queryKey: ["factory", k] })),
  });
  const docs = (list.data ?? []).filter((d) => showDone || !d.done);
  const count = (d: Doc, s: Line["stage"]) => d.lines.filter((l) => l.stage === s).length;

  return (
    <Card
      title="Hàng phòng SX nội bộ giao về (Oligo…) · Nhập Kho Tổng → QC → Cấp phát"
      actions={
        <label className="text-xs flex items-center gap-1.5">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Hiện phiếu đã xong
        </label>
      }
    >
      <p className="text-xs text-slate-600 dark:text-slate-300 mb-2">
        Phòng sản xuất giao hàng theo đề nghị (PR) của phòng ban thì hàng về đây. Cung ứng bấm <b>Nhập Kho Tổng</b>: hàng vào khu biệt trữ, mỗi ống là một lô
        (mã lô = mã trình tự) và hiện trong hàng chờ QC. QC đạt thì bấm <b>Cấp phát</b> để chuyển sang kho phòng đề nghị.
      </p>
      <ErrorNote error={list.error ?? act.error} />
      {act.data && (
        <p className="text-xs text-emerald-700 dark:text-emerald-400 my-2">
          Đã lập phiếu {act.data.code}
          {act.data.lots ? ` · cấp phát ${act.data.lots.join(", ")} sang ${act.data.to}` : ""}
          {act.data.waiting?.length ? ` · còn chờ QC: ${act.data.waiting.join(", ")}` : ""}
        </p>
      )}
      {list.isLoading && <p className="text-xs text-slate-400">Đang tải…</p>}
      {list.data && !docs.length && <Empty>Không có hàng nội bộ nào chờ xử lý.</Empty>}
      <div className="flex flex-col gap-3 mt-2">
        {docs.map((d) => (
          <div key={d.id} className="rounded-xl border border-line p-3">
            <div className="flex flex-wrap items-start justify-between gap-2 mb-2">
              <div className="text-xs">
                <div className="font-bold">
                  <span className="font-mono">{d.code}</span> · {d.pr_code ?? d.kd_po_code ?? d.io_code} · cấp cho {d.requester_name ?? "—"}
                  {d.target_warehouse_code ? ` (${d.target_warehouse_code})` : ""}
                </div>
                <div className="text-slate-500">{fmtDate(d.created_at)} · {d.notes}</div>
              </div>
              {canManage && (
                <div className="flex gap-1.5">
                  {d.status === "DRAFT" && (
                    <Button disabled={act.isPending} onClick={() => act.mutate({ op: "receive_internal_supply", document_id: d.id })}>
                      Nhập Kho Tổng ({d.lines.length} lô)
                    </Button>
                  )}
                  {count(d, "TO_ISSUE") > 0 && (
                    <Button variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ op: "issue_internal_supply", document_id: d.id })}>
                      🚚 Cấp phát {count(d, "TO_ISSUE")} lô QC đạt → {d.target_warehouse_code}
                    </Button>
                  )}
                </div>
              )}
            </div>
            <Table head={["Lô (mã trình tự)", "Vật tư", "SL", "Phiếu QC", "Trạng thái"]}>
              {d.lines.map((l) => (
                <tr key={l.line_no}>
                  <td className="py-1 pr-3 font-mono">{l.lot_code}</td>
                  <td className="py-1 pr-3">{l.item_code} · {l.item_name}</td>
                  <td className="py-1 pr-3 text-right">{fmtQty(l.qty)} {l.uom}</td>
                  <td className="py-1 pr-3 font-mono">{l.qc_code ?? "—"}</td>
                  <td className="py-1 pr-3"><StatusBadge status={l.stage} label={STAGE[l.stage].label} tone={STAGE[l.stage].tone} /></td>
                </tr>
              ))}
            </Table>
          </div>
        ))}
      </div>
    </Card>
  );
}
