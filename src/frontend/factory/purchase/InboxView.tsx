"use client";

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, fmtDate, fmtQty } from "../api";
import { CollapsibleOligoSpecBadge } from "../oligo/CollapsibleOligoSeq";
import { Button, Card, Empty, ErrorNote, Field, inputClass, Table } from "../ui";

interface OpenLine {
  pr_line_id: string;
  pr_code: string;
  needed_by: string | null;
  org_unit_name: string;
  warehouse_code: string;
  item_code: string;
  item_name: string;
  item_type?: string | null;
  uom: string;
  qty_open: string;
  est_price: string | null;
  notes?: string | null;
}
interface Pick { qty: string; unit_price: string; vat_rate: string }

const INTERNAL_OLIGO_PROVIDER = "__INTERNAL_OLIGO__";

function isOligoOpenLine(l: OpenLine): boolean {
  const rawNotes = String(l.notes || "");
  return (
    /\[OLIGO_SEQ:\s*([^\]]+)\]/i.test(rawNotes) ||
    /^\[OLIGO\]/i.test(String(l.item_name || "")) ||
    l.item_type === "OLIGO_SERVICE"
  );
}

/** Approved request lines not yet ordered: Cung ứng NVL picks lines (any department) and creates one order per supplier or dispatches internal Oligo synthesis. */
export function InboxView({ onCreated }: { onCreated: (poId: string) => void }) {
  const qc = useQueryClient();
  const lines = useQuery({ queryKey: ["factory", "pr-inbox"], queryFn: () => api<OpenLine[]>("/api/factory/purchase/inbox") });
  const suppliers = useQuery({ queryKey: ["factory", "partners", "supplier"], queryFn: () => api<{ id: string; code: string; name: string }[]>("/api/factory/master/partners?role=supplier") });
  const [picked, setPicked] = useState<Record<string, Pick>>({});
  const [head, setHead] = useState({ supplier_id: "", expected_date: "", payment_terms: "" });
  const [oligoNotice, setOligoNotice] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<{ id: string }>("/api/factory/purchase/orders", {
        method: "POST",
        idempotent: true,
        json: {
          ...head,
          expected_date: head.expected_date || null,
          lines: Object.entries(picked).map(([pr_line_id, p]) => ({ pr_line_id, qty: Number(p.qty.replace(",", ".")), unit_price: Number(p.unit_price || 0), vat_rate: Number(p.vat_rate) })),
        },
      }),
    onSuccess: (po) => {
      setPicked({});
      qc.invalidateQueries({ queryKey: ["factory", "pr-inbox"] });
      qc.invalidateQueries({ queryKey: ["factory", "pos"] });
      qc.invalidateQueries({ queryKey: ["factory", "prs"] });
      onCreated(po.id);
    },
  });

  const dispatchOligoMut = useMutation({
    mutationFn: (pr_line_ids: string[]) =>
      api<{
        internal_order_code: string;
        oligo_order_code: string;
        seq_name: string;
        scale_code: string;
        purification: string;
        count?: number;
        oligo_order_codes?: string[];
        internal_order_codes?: string[];
      }>("/api/factory/purchase/ops", {
        method: "POST",
        idempotent: true,
        json: { op: "dispatch_pr_lines_to_oligo", pr_line_ids },
      }),
    onSuccess: (res, vars) => {
      const nextPicked = { ...picked };
      for (const id of vars) delete nextPicked[id];
      setPicked(nextPicked);
      const count = res.count || vars.length;
      const ooList = (res.oligo_order_codes ?? [res.oligo_order_code]).join(", ");
      const ioList = (res.internal_order_codes ?? [res.internal_order_code]).join(", ");
      setOligoNotice(
        count > 1
          ? `🧬 Đã đặt SX nội bộ ${count} trình tự sang Phòng Tổng hợp Oligo — Mã Đơn Oligo: ${ooList} (Đơn Nội Bộ: ${ioList}).`
          : `🧬 Đã đặt SX nội bộ sang Phòng Tổng hợp Oligo — Mã Đơn Oligo: ${res.oligo_order_code} (Đơn Nội Bộ: ${res.internal_order_code}) · ${res.seq_name} (${res.scale_code} · ${res.purification}).`
      );
      qc.invalidateQueries({ queryKey: ["factory", "pr-inbox"] });
      qc.invalidateQueries({ queryKey: ["factory", "prs"] });
      qc.invalidateQueries({ queryKey: ["factory", "supply-chain-ops"] });
    },
  });

  const toggle = (l: OpenLine) => {
    const next = { ...picked };
    if (next[l.pr_line_id]) {
      delete next[l.pr_line_id];
    } else {
      next[l.pr_line_id] = { qty: String(Number(l.qty_open)), unit_price: l.est_price ? String(Number(l.est_price)) : "0", vat_rate: "8" };
      if (!head.supplier_id && isOligoOpenLine(l)) {
        setHead((prev) => ({ ...prev, supplier_id: INTERNAL_OLIGO_PROVIDER }));
      }
    }
    setPicked(next);
  };

  const setP = (id: string, p: Partial<Pick>) => setPicked({ ...picked, [id]: { ...picked[id], ...p } });
  const pickedIds = Object.keys(picked);
  const count = pickedIds.length;
  const allRows = lines.data ?? [];
  const allOligoIds = allRows.filter(isOligoOpenLine).map((l) => l.pr_line_id);
  const pickedOligoIds = pickedIds.filter((id) => {
    const row = allRows.find((r) => r.pr_line_id === id);
    return row ? isOligoOpenLine(row) : false;
  });
  const isInternalOligoSelected = head.supplier_id === INTERNAL_OLIGO_PROVIDER;

  const toggleAllRows = () => {
    if (count === allRows.length && allRows.length > 0) {
      setPicked({});
      return;
    }
    const next: Record<string, Pick> = {};
    let hasOligo = false;
    for (const l of allRows) {
      next[l.pr_line_id] = { qty: String(Number(l.qty_open)), unit_price: l.est_price ? String(Number(l.est_price)) : "0", vat_rate: "8" };
      if (isOligoOpenLine(l)) hasOligo = true;
    }
    if (hasOligo && !head.supplier_id) {
      setHead((prev) => ({ ...prev, supplier_id: INTERNAL_OLIGO_PROVIDER }));
    }
    setPicked(next);
  };

  return (
    <Card
      title="Đề nghị đã duyệt chờ đặt hàng"
      actions={
        allOligoIds.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => dispatchOligoMut.mutate(pickedOligoIds.length > 0 ? pickedOligoIds : allOligoIds)}
              disabled={dispatchOligoMut.isPending}
            >
              {dispatchOligoMut.isPending
                ? "Đang chuyển P.Oligo…"
                : pickedOligoIds.length > 0
                ? `🧬 Đặt SX nội bộ P.Oligo (${pickedOligoIds.length} trình tự đã chọn)`
                : `🧬 Đặt SX nội bộ P.Oligo (Toàn bộ ${allOligoIds.length} trình tự)`}
            </Button>
          </div>
        ) : undefined
      }
    >
      <ErrorNote error={lines.error ?? dispatchOligoMut.error} />
      {oligoNotice && (
        <div className="mb-3 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
          {oligoNotice}
        </div>
      )}
      {lines.data?.length === 0 && <Empty>Không có dòng đề nghị nào đang chờ đặt hàng.</Empty>}
      {lines.data && lines.data.length > 0 && (
        <Table
          head={[
            <input
              key="all"
              type="checkbox"
              checked={allRows.length > 0 && count === allRows.length}
              onChange={toggleAllRows}
              aria-label="Chọn tất cả"
            />,
            "Đề nghị",
            "Phòng / kho",
            "Vật tư / Trình tự Oligo",
            "Còn cần đặt",
            "Cần trước",
            "Phân luồng SX nội bộ",
            "SL đặt",
            "Đơn giá (VND)",
            "VAT %",
          ]}
        >
          {lines.data.map((l) => {
            const p = picked[l.pr_line_id];
            const rawNotes = String(l.notes || "");
            const oligoMatch = rawNotes.match(/\[OLIGO_SEQ:\s*([^\]]+)\]/i);
            const isOligo = isOligoOpenLine(l);
            return (
              <tr key={l.pr_line_id}>
                <td className="py-2 pr-2"><input type="checkbox" checked={Boolean(p)} onChange={() => toggle(l)} aria-label={`Chọn ${l.item_code}`} /></td>
                <td className="py-2 pr-3 font-mono">{l.pr_code}</td>
                <td className="py-2 pr-3">{l.org_unit_name} · {l.warehouse_code}</td>
                <td className="py-2 pr-3">
                  <div>{l.item_code} — {l.item_name}</div>
                  {oligoMatch && <CollapsibleOligoSpecBadge rawSpec={oligoMatch[1]} />}
                </td>
                <td className="py-2 pr-3 whitespace-nowrap">{fmtQty(l.qty_open)} {l.uom}</td>
                <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(l.needed_by)}</td>
                <td className="py-2 pr-3 whitespace-nowrap">
                  {isOligo ? (
                    <Button
                      onClick={() => dispatchOligoMut.mutate([l.pr_line_id])}
                      disabled={dispatchOligoMut.isPending}
                    >
                      🧬 Đặt SX nội bộ: P.Oligo
                    </Button>
                  ) : (
                    <span className="text-xs text-slate-400">Mua ngoài (PO)</span>
                  )}
                </td>
                <td className="py-2 pr-3 w-28">{p && <input className={inputClass} inputMode="decimal" value={p.qty} onChange={(e) => setP(l.pr_line_id, { qty: e.target.value })} />}</td>
                <td className="py-2 pr-3 w-36">{p && <input className={inputClass} inputMode="numeric" value={p.unit_price} onChange={(e) => setP(l.pr_line_id, { unit_price: e.target.value.replace(/\D/g, "") })} disabled={isInternalOligoSelected} />}</td>
                <td className="py-2 pr-3 w-24">
                  {p && (
                    <select className={inputClass} value={p.vat_rate} onChange={(e) => setP(l.pr_line_id, { vat_rate: e.target.value })} disabled={isInternalOligoSelected}>
                      {["0", "5", "8", "10"].map((v) => <option key={v} value={v}>{v}</option>)}
                    </select>
                  )}
                </td>
              </tr>
            );
          })}
        </Table>
      )}
      {count > 0 && (
        <form
          className="grid gap-3 sm:grid-cols-4 items-end mt-4 p-3 rounded-xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800"
          onSubmit={(e) => {
            e.preventDefault();
            if (isInternalOligoSelected) {
              dispatchOligoMut.mutate(pickedIds);
            } else {
              create.mutate();
            }
          }}
        >
          <Field label="Nhà cung cấp / Đơn vị SX nội bộ *">
            <select className={inputClass} value={head.supplier_id} onChange={(e) => setHead({ ...head, supplier_id: e.target.value })} required>
              <option value="">Chọn nhà cung cấp hoặc Phòng SX nội bộ</option>
              <optgroup label="🏭 Sản xuất nội bộ ABT">
                <option value={INTERNAL_OLIGO_PROVIDER}>🧬 [SX NỘI BỘ] Phòng Tổng hợp Oligo (Tự tổng hợp nội bộ)</option>
              </optgroup>
              <optgroup label="🚚 Nhà cung cấp bên ngoài (Đặt mua PO)">
                {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
              </optgroup>
            </select>
          </Field>
          <Field label="Ngày giao dự kiến"><input className={inputClass} type="date" value={head.expected_date} onChange={(e) => setHead({ ...head, expected_date: e.target.value })} /></Field>
          <Field label="Điều khoản / Ghi chú"><input className={inputClass} value={head.payment_terms} onChange={(e) => setHead({ ...head, payment_terms: e.target.value })} placeholder={isInternalOligoSelected ? "SX nội bộ tại Phòng Tổng hợp Oligo" : ""} /></Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={create.isPending || dispatchOligoMut.isPending}>
              {isInternalOligoSelected
                ? dispatchOligoMut.isPending
                  ? "Đang chuyển P.Oligo…"
                  : `🧬 Đặt SX nội bộ P.Oligo (${count} dòng)`
                : create.isPending
                ? "Đang tạo…"
                : `Tạo đơn mua (${count} dòng)`}
            </Button>
            {!isInternalOligoSelected && pickedOligoIds.length > 0 && (
              <Button
                type="button"
                onClick={() => dispatchOligoMut.mutate(pickedOligoIds)}
                disabled={dispatchOligoMut.isPending}
              >
                🧬 Chuyển {pickedOligoIds.length} dòng sang P.Oligo
              </Button>
            )}
          </div>
          <div className="sm:col-span-4"><ErrorNote error={create.error ?? dispatchOligoMut.error ?? suppliers.error} /></div>
        </form>
      )}
    </Card>
  );
}
