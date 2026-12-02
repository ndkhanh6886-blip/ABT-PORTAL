"use client";

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as XLSX from "xlsx";
import { api, fmtDate, fmtQty, useFactoryMe } from "../api";
import { Button, Card, Empty, ErrorNote, Field, inputClass, Pager, StatusBadge, Table } from "../ui";
import { openExcelImportTemplate } from "../import/FactoryExcelImportModule";
import { ItemPicker } from "../oligo/EquipmentView";
import { printPreparation } from "./printPrep";

interface Line { line_no?: number; item_id: string; qty: number; uom: string; item_code?: string; item_name?: string }
interface Formula {
  id: string; code: string; name: string; category: string | null; output_item_id: string; output_code: string; output_name: string; basis_qty: number; basis_uom: string;
  shelf_life_days: number | null; requires_qc: boolean; incubation_days: number; instructions: string | null; status: string; version: number; lines: Line[];
}
interface Prep {
  id: string; code: string; status: string; qty_out: number; uom_out: string; prepared_at: string; formula_code: string; formula_name: string; lot_code: string; lot_status: string;
  expiry_date: string | null; prepared_by_name: string | null; notes: string | null; cancel_reason: string | null; incubation_until: string | null; incubated_at: string | null;
  lines: { item_code: string; lot_code: string | null; qty_base: number; uom: string }[];
}
interface PrepOrder {
  id: string; code: string; status: string; qty: number; uom: string; planned_date: string; formula_code: string; formula_name: string; created_by_name: string | null;
  reserved: { item_code: string; lot_code: string | null; qty: number; uom: string }[] | null;
}
interface WhOpt { id: string; code: string; name: string; locations: { id: string; code: string; name: string }[] }

const LOT_STATUS: Record<string, string> = { QUARANTINE: "Biệt trữ — chờ QC", PENDING_QC: "Chờ QC", RELEASED: "Đạt", ON_HOLD: "Tạm giữ", REJECTED: "Không đạt", EXPIRED: "Hết hạn" };

export type PrepDeptScope = "OLIGO" | "RD" | "KIT";

const PREP_SCOPE_META: Record<
  PrepDeptScope,
  {
    cardTitle: string;
    emptyText: string;
    categories: string[];
    exportFileName: string;
    importDeptCode: string;
    importWarehouseCode: string;
  }
> = {
  OLIGO: {
    cardTitle: "Công thức pha chế Oligo (Hóa chất tổng hợp & Sắc ký)",
    emptyText: "Chưa có công thức pha chế Oligo (ví dụ: Deblock 3% TCA/DCM, Cap A/B, Oxidizer, pha loãng amidite 0.1 M, đệm HPLC).",
    categories: ["Tổng hợp", "Pha loãng amidite", "Khử bảo vệ", "Tinh sạch", "Đệm HPLC", "Khác"],
    exportFileName: "oligo_prep_formulas.xlsx",
    importDeptCode: "P-OLIGO",
    importWarehouseCode: "KHO-OLIGO",
  },
  RD: {
    cardTitle: "Công thức pha chế R&D (Đệm nghiên cứu, MasterMix thử nghiệm & Dung dịch chuẩn)",
    emptyText: "Chưa có công thức pha chế R&D (ví dụ: Đệm ly giải thử nghiệm, MasterMix 2X khảo sát, Đệm TE 1X, Dung dịch pha loãng mẫu chuẩn).",
    categories: ["MasterMix thử nghiệm", "Đệm ly giải & Tách chiết", "Đệm phản ứng PCR/qPCR", "Dung dịch chuẩn / Chứng dương", "Pha loãng Primer/Probe R&D", "Khác"],
    exportFileName: "rd_prep_formulas.xlsx",
    importDeptCode: "P-RD",
    importWarehouseCode: "KHO-RD",
  },
  KIT: {
    cardTitle: "Công thức pha chế Kit IVD",
    emptyText: "Chưa có công thức pha chế Kit.",
    categories: ["MasterMix Kit", "Đệm tách chiết", "Chứng dương / Chứng nội", "Khác"],
    exportFileName: "kit_prep_formulas.xlsx",
    importDeptCode: "P-KIT",
    importWarehouseCode: "KHO-KIT",
  },
};

function exportFormulasExcel(formulas: Formula[], fileName: string) {
  const headers = [
    "Mã công thức *",
    "Tên công thức pha chế *",
    "Nhóm pha chế",
    "Mã hóa chất đích",
    "Tên hóa chất đích",
    "Mẻ chuẩn",
    "Đơn vị mẻ",
    "Hạn dùng (ngày)",
    "Yêu cầu QC",
    "Ủ (ngày)",
    "Mã nguyên liệu *",
    "Tên nguyên liệu",
    "Lượng dùng *",
    "Đơn vị NL",
    "Hướng dẫn pha chế SOP",
  ];
  const keys = [
    "formula_code",
    "formula_name",
    "category",
    "output_item_code",
    "output_item_name",
    "basis_qty",
    "basis_uom",
    "shelf_life_days",
    "requires_qc",
    "incubation_days",
    "ingredient_code",
    "ingredient_name",
    "ingredient_qty",
    "ingredient_uom",
    "instructions",
  ];
  const body: unknown[][] = [headers, keys];
  for (const f of formulas) {
    const lines = f.lines.length > 0 ? f.lines : [{ item_code: "", item_name: "", qty: 0, uom: f.basis_uom, item_id: "" }];
    for (const l of lines) {
      body.push([
        f.code,
        f.name,
        f.category ?? "",
        f.output_code,
        f.output_name,
        f.basis_qty,
        f.basis_uom,
        f.shelf_life_days ?? "",
        f.requires_qc ? "TRUE" : "FALSE",
        f.incubation_days ?? 0,
        l.item_code ?? "",
        l.item_name ?? "",
        l.qty,
        l.uom,
        f.instructions ?? "",
      ]);
    }
  }
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(body);
  XLSX.utils.book_append_sheet(wb, ws, "CongThucPhaChe");
  XLSX.writeFile(wb, fileName);
}

function FormulaEditor({ base, isClone, deptScope, onClose }: { base?: Formula; isClone?: boolean; deptScope: PrepDeptScope; onClose: () => void }) {
  const qc = useQueryClient();
  const isEdit = Boolean(base && !isClone);
  const meta = PREP_SCOPE_META[deptScope];
  const datalistId = `prep-categories-${deptScope}`;
  const [f, setF] = useState({
    code: isClone && base ? `${base.code}-COPY` : (base?.code ?? ""),
    name: isClone && base ? `${base.name} (Bản sao)` : (base?.name ?? ""),
    category: base?.category ?? "",
    output_item_id: isClone ? "" : (base?.output_item_id ?? ""),
    basis_qty: String(base?.basis_qty ?? ""),
    basis_uom: base?.basis_uom ?? "mL",
    shelf_life_days: base?.shelf_life_days ? String(base.shelf_life_days) : "",
    requires_qc: base?.requires_qc ?? false,
    incubation_days: String(base?.incubation_days ?? 0),
    instructions: base?.instructions ?? "",
    status: base?.status ?? "ACTIVE",
  });
  const [lines, setLines] = useState<(Line & { label?: string })[]>(base?.lines.map((l) => ({ ...l, label: `${l.item_code} · ${l.item_name}` })) ?? [{ item_id: "", qty: 0, uom: "mL" }]);
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, dept_scope: deptScope, basis_qty: Number(f.basis_qty), shelf_life_days: f.shelf_life_days ? Number(f.shelf_life_days) : null, incubation_days: Number(f.incubation_days || 0), lines: lines.map((l) => ({ item_id: l.item_id, qty: Number(l.qty), uom: l.uom })) };
      if (!isEdit) return api("/api/factory/prep/formulas", { method: "POST", idempotent: true, json: body });
      const reason = window.prompt("Lý do sửa công thức:");
      if (!reason) throw new Error("Cần lý do sửa.");
      return api(`/api/factory/prep/formulas/${base!.id}`, { method: "PUT", json: { ...body, version: base!.version, reason } });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["factory", "prep-formulas", deptScope] });
      onClose();
    },
  });
  return (
    <form className="flex flex-col gap-3 p-3 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/60 dark:bg-sky-950/30" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6 items-end">
        <Field label="Mã *"><input className={inputClass} value={f.code} disabled={isEdit} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} required /></Field>
        <Field label="Tên *"><input className={inputClass} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
        <Field label="Nhóm"><input className={inputClass} list={datalistId} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></Field>
        <Field label="Mẻ chuẩn *" hint="Lượng thành phẩm mà các nguyên liệu dưới tạo ra">
          <div className="flex gap-1">
            <input className={inputClass} type="number" step="any" min="0" value={f.basis_qty} onChange={(e) => setF({ ...f, basis_qty: e.target.value })} required />
            <input className={`${inputClass} w-16`} value={f.basis_uom} onChange={(e) => setF({ ...f, basis_uom: e.target.value })} required aria-label="Đơn vị" />
          </div>
        </Field>
        <Field label="Hạn dùng (ngày)" hint="Không quá hạn nguyên liệu sớm nhất"><input className={inputClass} type="number" min="1" value={f.shelf_life_days} onChange={(e) => setF({ ...f, shelf_life_days: e.target.value })} /></Field>
        <Field label="Trạng thái">
          <select className={inputClass} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="ACTIVE">Đang dùng</option>
            <option value="INACTIVE">Ngừng</option>
          </select>
        </Field>
      </div>
      <datalist id={datalistId}>{meta.categories.map((c) => <option key={c} value={c} />)}</datalist>
      <div className="flex flex-wrap gap-3 items-center text-xs">
        <label className="flex items-center gap-1"><input type="checkbox" checked={f.requires_qc} onChange={(e) => setF({ ...f, requires_qc: e.target.checked })} />Cần QC trước khi dùng</label>
        <label className="flex items-center gap-1">Thời gian ủ tối thiểu<input className={`${inputClass} w-16`} type="number" min="0" max="365" value={f.incubation_days} onChange={(e) => setF({ ...f, incubation_days: e.target.value })} />ngày</label>
        <span className="text-slate-500">
          (Sản phẩm kho sau pha tự động gắn theo mã công thức <b className="font-mono text-sky-700 dark:text-sky-400">{f.code || "..."}</b>)
        </span>
      </div>
      <div className="text-xs font-bold">Nguyên liệu (cho một mẻ chuẩn)</div>
      {lines.map((l, i) => (
        <div key={i} className="flex flex-wrap gap-2 items-center text-xs">
          <ItemPicker
            deptScope={deptScope}
            value={l.item_id}
            current={l.label}
            onChange={(id, picked) =>
              setLines(
                lines.map((x, j) =>
                  j === i
                    ? {
                        ...x,
                        item_id: id,
                        label: picked ? `${picked.code} · ${picked.name} (${picked.base_uom})` : id ? x.label : undefined,
                        uom: picked?.base_uom || x.uom,
                      }
                    : x
                )
              )
            }
          />
          <input className={`${inputClass} w-28`} type="number" step="any" min="0" placeholder="Định lượng" value={l.qty || ""} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value) } : x)))} required aria-label="Lượng" />
          <input className={`${inputClass} w-20`} placeholder="Đơn vị" value={l.uom} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, uom: e.target.value } : x)))} required aria-label="Đơn vị" />
          {lines.length > 1 && <button type="button" className="text-rose-600 cursor-pointer font-semibold px-2 py-1" onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕ Xóa</button>}
        </div>
      ))}
      <Field label="Hướng dẫn pha"><textarea className={`${inputClass} h-20`} value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} /></Field>
      <div className="flex gap-2">
        <Button type="button" variant="ghost" onClick={() => setLines([...lines, { item_id: "", qty: 0, uom: "mL" }])}>+ Nguyên liệu</Button>
        <Button type="button" variant="ghost" onClick={onClose}>Hủy</Button>
        <Button type="submit" disabled={save.isPending}>Lưu công thức</Button>
      </div>
      <ErrorNote error={save.error} />
    </form>
  );
}

function PrepareForm({ formula, deptScope, onDone }: { formula: Formula; deptScope: PrepDeptScope; onDone: () => void }) {
  const opts = useQuery({
    queryKey: ["factory", "prep-options", deptScope],
    queryFn: () => api<WhOpt[]>(`/api/factory/prep/options?dept=${deptScope}`),
  });
  const [f, setF] = useState({ qty: String(formula.basis_qty), uom: formula.basis_uom, warehouse_id: "", to_location_id: "", notes: "", mode: "now", planned_date: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10) });
  const wh = opts.data?.find((w) => w.id === f.warehouse_id) ?? (opts.data?.length === 1 ? opts.data[0] : undefined);
  const defaultLocId = wh?.locations?.[0]?.id ?? "";
  const effectiveLocId = f.to_location_id || defaultLocId;
  const factor = Number(f.qty) / formula.basis_qty;
  const run = useMutation({
    mutationFn: () => {
      const body = { formula_id: formula.id, qty: Number(f.qty), uom: f.uom, warehouse_id: wh?.id, to_location_id: effectiveLocId || null, notes: f.notes || null };
      return f.mode === "order"
        ? api<{ code: string; lot_code?: string; qc_needed?: boolean; incubation_until?: string | null }>("/api/factory/prep/orders", { method: "POST", idempotent: true, json: { ...body, planned_date: f.planned_date } })
        : api<{ code: string; lot_code?: string; qc_needed?: boolean; incubation_until?: string | null }>("/api/factory/prep/preparations", { method: "POST", idempotent: true, json: body });
    },
    onSuccess: onDone,
  });
  if (opts.data && !opts.data.length) return <Empty>Bạn chưa có quyền pha chế ở kho nào.</Empty>;
  const locLabel = formula.requires_qc
    ? formula.incubation_days
      ? `Cất vào vị trí (sau ủ ${formula.incubation_days} ngày & QC đạt) *`
      : "Cất vào vị trí (sau khi QC đạt) *"
    : formula.incubation_days
      ? `Cất vào sau ủ ${formula.incubation_days} ngày *`
      : "Cất vào vị trí *";
  const locHint = formula.requires_qc
    ? `Trong thời gian chờ QC${formula.incubation_days ? ` (và ủ ${formula.incubation_days} ngày)` : ""}, lô tạm giữ ở Biệt trữ; khi duyệt QC đạt sẽ tự chuyển về vị trí này.`
    : undefined;
  return (
    <form className="flex flex-col gap-3 p-3 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/60 dark:bg-sky-950/30" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
      <div className="text-xs font-bold">Lệnh pha: <span className="font-mono text-sky-700 dark:text-sky-400">{formula.code}</span> — {formula.name}</div>
      <div className="flex gap-3 text-xs">
        <label className="flex items-center gap-1"><input type="radio" checked={f.mode === "now"} onChange={() => setF({ ...f, mode: "now" })} />Pha ngay</label>
        <label className="flex items-center gap-1"><input type="radio" checked={f.mode === "order"} onChange={() => setF({ ...f, mode: "order" })} />Lập lệnh chờ (giữ chỗ nguyên liệu)</label>
        {f.mode === "order" && <input className={`${inputClass} w-40`} type="date" value={f.planned_date} onChange={(e) => setF({ ...f, planned_date: e.target.value })} aria-label="Ngày pha dự kiến" />}
      </div>
      <div className="grid gap-3 sm:grid-cols-4 items-end">
        <Field label="Lượng pha *">
          <div className="flex gap-1">
            <input className={inputClass} type="number" step="any" min="0" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} required />
            <input className={`${inputClass} w-16`} value={f.uom} onChange={(e) => setF({ ...f, uom: e.target.value })} required aria-label="Đơn vị" />
          </div>
        </Field>
        {(opts.data?.length ?? 0) > 1 && (
          <Field label="Kho *">
            <select className={inputClass} value={f.warehouse_id} onChange={(e) => setF({ ...f, warehouse_id: e.target.value, to_location_id: "" })} required>
              <option value="">Chọn</option>
              {opts.data?.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
            </select>
          </Field>
        )}
        <Field label={locLabel} hint={locHint}>
          <select className={inputClass} value={effectiveLocId} onChange={(e) => setF({ ...f, to_location_id: e.target.value })} required>
            <option value="">Chọn</option>
            {wh?.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
          </select>
        </Field>
        <Field label="Ghi chú"><input className={inputClass} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      {f.uom === formula.basis_uom && factor > 0 && (
        <Table head={["Nguyên liệu", "Cần dùng (ước tính)"]}>
          {formula.lines.map((l) => (
            <tr key={l.line_no}>
              <td className="py-1 pr-3 text-xs">{l.item_code} · {l.item_name}</td>
              <td className="py-1 pr-3 text-right text-xs">{fmtQty(Math.round(l.qty * factor * 1e6) / 1e6)} {l.uom}</td>
            </tr>
          ))}
        </Table>
      )}
      <p className="text-[11px] text-slate-500">Nguyên liệu lấy theo hạn dùng sớm nhất (lô đã giải phóng, còn hạn). Hạn của lô pha không vượt hạn nguyên liệu sớm nhất.</p>
      <div><Button type="submit" disabled={run.isPending}>{run.isPending ? "Đang lưu…" : f.mode === "order" ? "Lập lệnh pha" : "Xác nhận pha chế"}</Button></div>
      {run.data && (
        <p className="text-xs text-emerald-700 dark:text-emerald-400">
          {run.data.lot_code ? `Đã pha ${run.data.code}, lô ${run.data.lot_code}${run.data.incubation_until ? ` (đang ủ đến ${fmtDate(run.data.incubation_until)})` : ""}${run.data.qc_needed ? " (chờ QC)" : ""}.` : `Đã lập lệnh ${run.data.code}, nguyên liệu đã được giữ chỗ.`}
        </p>
      )}
      <ErrorNote error={run.error} />
    </form>
  );
}

/** "Pha chế hóa chất" (as OligoFlow): formulas, the preparation order and the preparation log. */
function foldSearchText(raw: string | null | undefined): string {
  return String(raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

export function PreparationView({
  canManage,
  canExecute,
  canDelete,
  deptScope = "OLIGO",
}: {
  canManage: boolean;
  canExecute: boolean;
  canDelete?: boolean;
  deptScope?: PrepDeptScope;
}) {
  const qc = useQueryClient();
  const me = useFactoryMe();
  const meta = PREP_SCOPE_META[deptScope];
  const allowDelete = canDelete ?? Boolean(me.data?.is_root || me.data?.permissions?.includes("prep.formula.delete"));
  const formulas = useQuery({
    queryKey: ["factory", "prep-formulas", deptScope],
    queryFn: () => api<Formula[]>(`/api/factory/prep/formulas?dept=${deptScope}`),
  });
  const preps = useQuery({
    queryKey: ["factory", "prep-log", deptScope],
    queryFn: () => api<Prep[]>(`/api/factory/prep/preparations?dept=${deptScope}`),
  });
  const [editing, setEditing] = useState<{ item?: Formula; isClone?: boolean } | null>(null);
  const [preparing, setPreparing] = useState<Formula | null>(null);

  // Quick search & filter states for Formulas
  const [formulaQ, setFormulaQ] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [showCategoryChips, setShowCategoryChips] = useState(false);
  const [qcFilter, setQcFilter] = useState<"" | "QC_REQUIRED" | "INCUBATION" | "DIRECT">("");
  const [statusFilter, setStatusFilter] = useState<"" | "ACTIVE" | "INACTIVE">("");

  // Quick search & filter states for Preparation Log
  const [prepLogQ, setPrepLogQ] = useState("");
  const [prepLotStatusFilter, setPrepLotStatusFilter] = useState("");
  const [qcTargetPrepId, setQcTargetPrepId] = useState<string | null>(null);
  const [qcNotes, setQcNotes] = useState("");

  const removeFormula = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api(`/api/factory/prep/formulas/${id}`, { method: "DELETE", json: { reason } }),
    onSuccess: (_res, vars) => {
      if (editing?.item?.id === vars.id) setEditing(null);
      if (preparing?.id === vars.id) setPreparing(null);
      qc.invalidateQueries({ queryKey: ["factory", "prep-formulas", deptScope] });
    },
  });
  const refresh = () => {
    ["prep-log", "prep-orders"].forEach((k) => qc.invalidateQueries({ queryKey: ["factory", k, deptScope] }));
    qc.invalidateQueries({ queryKey: ["factory", "stock"] });
    qc.invalidateQueries({ queryKey: ["factory", "warehouse-hub-ops"] });
    qc.invalidateQueries({ queryKey: ["factory", "dept-quick-stock"] });
  };
  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api(`/api/factory/prep/preparations/${id}/cancel`, { method: "POST", json: { reason } }),
    onSuccess: refresh,
  });
  const incubated = useMutation({ mutationFn: (id: string) => api(`/api/factory/prep/preparations/${id}/incubated`, { method: "POST", json: {} }), onSuccess: refresh });
  const confirmQc = useMutation({
    mutationFn: ({ id, result, notes }: { id: string; result: "PASS" | "FAIL"; notes?: string }) =>
      api(`/api/factory/prep/preparations/${id}/qc`, {
        method: "POST",
        json: { result, notes: notes || undefined },
      }),
    onSuccess: () => {
      setQcTargetPrepId(null);
      setQcNotes("");
      refresh();
    },
  });
  const confirmAllPendingQc = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) {
        await api(`/api/factory/prep/preparations/${id}/qc`, {
          method: "POST",
          json: { result: "PASS", notes: "Đạt kiểm tra QC nội bộ sau pha chế — giải phóng đưa lên kệ sử dụng" },
        });
      }
    },
    onSuccess: () => {
      setQcTargetPrepId(null);
      setQcNotes("");
      refresh();
    },
  });
  const orders = useQuery({
    queryKey: ["factory", "prep-orders", deptScope],
    queryFn: () => api<PrepOrder[]>(`/api/factory/prep/orders?dept=${deptScope}`),
  });
  const orderAct = useMutation({
    mutationFn: ({ id, act }: { id: string; act: "execute" | "cancel" }) => {
      if (act === "execute") return api(`/api/factory/prep/orders/${id}/execute`, { method: "POST", idempotent: true, json: {} });
      const reason = window.prompt("Lý do hủy lệnh pha:");
      if (!reason) throw new Error("Cần lý do.");
      return api(`/api/factory/prep/orders/${id}/cancel`, { method: "POST", json: { reason } });
    },
    onSuccess: refresh,
  });
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

  const allFormulas = formulas.data ?? [];
  const categoryStats = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const f of allFormulas) {
      const cat = (f.category || "Chưa phân nhóm").trim();
      map.set(cat, (map.get(cat) ?? 0) + 1);
    }
    return Array.from(map.entries());
  }, [allFormulas]);

  const filteredFormulas = React.useMemo(() => {
    const needle = foldSearchText(formulaQ.trim());
    return allFormulas.filter((f) => {
      if (categoryFilter) {
        const cat = (f.category || "Chưa phân nhóm").trim();
        if (cat !== categoryFilter) return false;
      }
      if (statusFilter && f.status !== statusFilter) return false;
      if (qcFilter === "QC_REQUIRED" && !f.requires_qc) return false;
      if (qcFilter === "INCUBATION" && !(f.incubation_days > 0)) return false;
      if (qcFilter === "DIRECT" && (f.requires_qc || f.incubation_days > 0)) return false;
      if (!needle) return true;
      const ingredientsStr = f.lines.map((l) => `${l.item_code ?? ""} ${l.item_name ?? ""}`).join(" ");
      const hay = foldSearchText(
        `${f.code} ${f.name} ${f.category ?? ""} ${f.output_code} ${f.output_name} ${ingredientsStr} ${f.instructions ?? ""}`
      );
      return needle.split(/\s+/).every((tok) => hay.includes(tok));
    });
  }, [allFormulas, formulaQ, categoryFilter, statusFilter, qcFilter]);

  const hasFormulaFilter = Boolean(formulaQ.trim() || categoryFilter || qcFilter || statusFilter);
  const [formulaPage, setFormulaPage] = useState(1);
  const FORMULA_PAGE_SIZE = 15;
  React.useEffect(() => {
    setFormulaPage(1);
  }, [formulaQ, categoryFilter, qcFilter, statusFilter, deptScope]);
  const totalFormulaPages = Math.max(1, Math.ceil(filteredFormulas.length / FORMULA_PAGE_SIZE));
  const safeFormulaPage = Math.min(formulaPage, totalFormulaPages);
  const pagedFormulas = React.useMemo(
    () => filteredFormulas.slice((safeFormulaPage - 1) * FORMULA_PAGE_SIZE, safeFormulaPage * FORMULA_PAGE_SIZE),
    [filteredFormulas, safeFormulaPage]
  );

  const allPreps = preps.data ?? [];
  const filteredPreps = React.useMemo(() => {
    const needle = foldSearchText(prepLogQ.trim());
    return allPreps.filter((p) => {
      if (prepLotStatusFilter && p.lot_status !== prepLotStatusFilter) return false;
      if (!needle) return true;
      const linesStr = p.lines.map((l) => `${l.item_code} ${l.lot_code ?? ""}`).join(" ");
      const hay = foldSearchText(
        `${p.code} ${p.formula_code} ${p.formula_name} ${p.lot_code} ${p.prepared_by_name ?? ""} ${p.notes ?? ""} ${linesStr}`
      );
      return needle.split(/\s+/).every((tok) => hay.includes(tok));
    });
  }, [allPreps, prepLogQ, prepLotStatusFilter]);

  const [prepPage, setPrepPage] = useState(1);
  const PREP_PAGE_SIZE = 15;
  React.useEffect(() => {
    setPrepPage(1);
  }, [prepLogQ, prepLotStatusFilter, deptScope]);
  const totalPrepPages = Math.max(1, Math.ceil(filteredPreps.length / PREP_PAGE_SIZE));
  const safePrepPage = Math.min(prepPage, totalPrepPages);
  const pagedPreps = React.useMemo(
    () => filteredPreps.slice((safePrepPage - 1) * PREP_PAGE_SIZE, safePrepPage * PREP_PAGE_SIZE),
    [filteredPreps, safePrepPage]
  );

  return (
    <div className="flex flex-col gap-3">
      <Card
        title={meta.cardTitle}
        actions={
          <div className="flex flex-wrap gap-1.5">
            {formulas.data && formulas.data.length > 0 && (
              <Button type="button" variant="ghost" onClick={() => exportFormulasExcel(filteredFormulas, meta.exportFileName)}>
                📤 Xuất Excel (.xlsx)
              </Button>
            )}
            {canManage && (
              <Button
                type="button"
                variant="ghost"
                onClick={() =>
                  openExcelImportTemplate({
                    templateKey: "PREP_OLIGO_FORMULA",
                    deptFilter: meta.importDeptCode,
                    targetDeptCode: meta.importDeptCode,
                    targetWarehouseCode: meta.importWarehouseCode,
                  })
                }
              >
                📥 Nhập Excel Công thức ↗
              </Button>
            )}
            {canManage && !editing && (
              <Button type="button" onClick={() => setEditing({})}>
                + Công thức
              </Button>
            )}
          </div>
        }
      >
        {editing && !editing.item && (
          <FormulaEditor
            key={`${deptScope}-new`}
            deptScope={deptScope}
            onClose={() => setEditing(null)}
          />
        )}

        {/* Thanh Tìm kiếm nhanh & Bộ lọc Công thức pha chế */}
        {allFormulas.length > 0 && (
          <div className="flex flex-col gap-2 mb-3 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">Nhóm công thức:</span>
                <button
                  type="button"
                  onClick={() => setCategoryFilter("")}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                    categoryFilter === ""
                      ? "bg-sky-700 text-white border-sky-700"
                      : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100"
                  }`}
                >
                  Tất cả ({allFormulas.length})
                </button>
                {categoryFilter && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-sky-700 text-white border border-sky-700">
                    <span>
                      {categoryFilter} ({categoryStats.find(([c]) => c === categoryFilter)?.[1] ?? 0})
                    </span>
                    <button
                      type="button"
                      onClick={() => setCategoryFilter("")}
                      className="ml-1 hover:text-rose-200 cursor-pointer"
                      title="Bỏ lọc nhóm này"
                    >
                      ✕
                    </button>
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setShowCategoryChips((v) => !v)}
                  className="px-2.5 py-1 rounded-lg text-xs font-bold border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/70 transition-colors cursor-pointer"
                >
                  {showCategoryChips ? `▲ Thu gọn nhóm (${categoryStats.length})` : `▼ Xổ ra chọn nhóm (${categoryStats.length} nhóm)`}
                </button>
              </div>
            </div>

            {showCategoryChips && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-slate-200/70 dark:border-slate-800">
                {categoryStats.map(([cat, cnt]) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(categoryFilter === cat ? "" : cat)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                      categoryFilter === cat
                        ? "bg-sky-700 text-white border-sky-700"
                        : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {cat} ({cnt})
                  </button>
                ))}
              </div>
            )}

            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-12 items-center">
              <div className="sm:col-span-2 lg:col-span-6 relative">
                <input
                  className={`${inputClass} pr-8`}
                  placeholder="🔍 Tìm nhanh mã công thức (STO001...), tên dung dịch, thành phẩm, hoặc mã nguyên liệu (SC1, LC1...)..."
                  value={formulaQ}
                  onChange={(e) => setFormulaQ(e.target.value)}
                />
                {formulaQ && (
                  <button
                    type="button"
                    onClick={() => setFormulaQ("")}
                    title="Xóa từ khóa tìm kiếm"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 text-xs font-bold cursor-pointer"
                  >
                    ✕
                  </button>
                )}
              </div>
              <div className="lg:col-span-3">
                <select
                  className={inputClass}
                  value={qcFilter}
                  onChange={(e) => setQcFilter(e.target.value as typeof qcFilter)}
                  aria-label="Lọc theo yêu cầu QC và thời gian ủ"
                >
                  <option value="">Mọi điều kiện QC / Thời gian ủ</option>
                  <option value="QC_REQUIRED">🛡️ Bắt buộc QC trước khi dùng</option>
                  <option value="INCUBATION">⏳ Có yêu cầu thời gian ủ</option>
                  <option value="DIRECT">⚡ Dùng ngay (Không chờ QC/ủ)</option>
                </select>
              </div>
              <div className="lg:col-span-2">
                <select
                  className={inputClass}
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
                  aria-label="Lọc trạng thái công thức"
                >
                  <option value="">Mọi trạng thái</option>
                  <option value="ACTIVE">Đang dùng</option>
                  <option value="INACTIVE">Ngừng dùng</option>
                </select>
              </div>
              <div className="lg:col-span-1 flex items-center justify-end">
                {hasFormulaFilter ? (
                  <button
                    type="button"
                    onClick={() => {
                      setFormulaQ("");
                      setCategoryFilter("");
                      setQcFilter("");
                      setStatusFilter("");
                    }}
                    className="text-xs font-bold text-rose-600 hover:underline cursor-pointer whitespace-nowrap"
                  >
                    Đặt lại
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-400 whitespace-nowrap">
                    {filteredFormulas.length}/{allFormulas.length} mã
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        <ErrorNote error={formulas.error ?? removeFormula.error} />
        {allFormulas.length === 0 && !editing && <Empty>{meta.emptyText}</Empty>}
        {allFormulas.length > 0 && filteredFormulas.length === 0 && (
          <Empty>Không tìm thấy công thức pha chế nào khớp từ khóa hoặc bộ lọc đang chọn.</Empty>
        )}
        {filteredFormulas.length > 0 && (
          <>
          <Table head={["Mã sản phẩm / Công thức", "Tên hóa chất / Nhóm pha chế", "Mẻ chuẩn", "Nguyên liệu thành phần", "Hạn dùng / QC", ""]}>
            {pagedFormulas.map((f) => {
              const isRowEditing = editing?.item?.id === f.id;
              const isRowPreparing = preparing?.id === f.id;
              return (
                <React.Fragment key={f.id}>
                  <tr
                    className={`${f.status === "ACTIVE" ? "" : "opacity-50"} ${
                      isRowEditing || isRowPreparing ? "bg-sky-50/80 dark:bg-sky-950/30 font-semibold" : ""
                    }`}
                  >
                    <td className="py-1.5 pr-3 font-mono font-bold text-xs text-sky-700 dark:text-sky-400">{f.code}</td>
                    <td className="py-1.5 pr-3">{f.name}{f.category && <div className="text-[11px] text-slate-500">{f.category}</div>}</td>
                    <td className="py-1.5 pr-3 text-xs whitespace-nowrap">{fmtQty(f.basis_qty)} {f.basis_uom}</td>
                    <td className="py-1.5 pr-3 text-xs">{f.lines.map((l) => `${l.item_code} ${fmtQty(l.qty)} ${l.uom}`).join(" · ")}</td>
                    <td className="py-1.5 pr-3 text-xs">{f.shelf_life_days ? `${f.shelf_life_days} ngày` : "—"}{f.requires_qc && " · cần QC"}{f.incubation_days > 0 && ` · ủ ${f.incubation_days} ngày`}</td>
                    <td className="py-1.5 pr-3 text-right whitespace-nowrap">
                      <div className="inline-flex flex-wrap justify-end gap-1">
                        {canExecute && f.status === "ACTIVE" && (
                          <Button
                            type="button"
                            variant={isRowPreparing ? "primary" : "ghost"}
                            onClick={() => setPreparing(isRowPreparing ? null : f)}
                          >
                            {isRowPreparing ? "Đóng pha" : "Pha"}
                          </Button>
                        )}
                        {canManage && (
                          <>
                            <Button
                              type="button"
                              variant={isRowEditing && !editing?.isClone ? "primary" : "ghost"}
                              onClick={() =>
                                setEditing(isRowEditing && !editing?.isClone ? null : { item: f, isClone: false })
                              }
                            >
                              {isRowEditing && !editing?.isClone ? "Đóng sửa" : "Sửa"}
                            </Button>
                            <Button
                              type="button"
                              variant={isRowEditing && editing?.isClone ? "primary" : "ghost"}
                              onClick={() =>
                                setEditing(isRowEditing && editing?.isClone ? null : { item: f, isClone: true })
                              }
                            >
                              {isRowEditing && editing?.isClone ? "Đóng nhân bản" : "Nhân bản"}
                            </Button>
                          </>
                        )}
                        {allowDelete && (
                          <Button
                            type="button"
                            variant="danger"
                            disabled={removeFormula.isPending}
                            onClick={() => {
                              const reason = window.prompt(`Nhập lý do xóa công thức ${f.code} (${f.name}):`);
                              if (reason && reason.trim()) {
                                removeFormula.mutate({ id: f.id, reason: reason.trim() });
                              }
                            }}
                          >
                            Xóa
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {isRowEditing && (
                    <tr>
                      <td colSpan={6} className="py-2 pr-3">
                        <FormulaEditor
                          key={`${deptScope}-${f.id}-${editing?.isClone ? "clone" : "edit"}`}
                          base={f}
                          isClone={editing?.isClone}
                          deptScope={deptScope}
                          onClose={() => setEditing(null)}
                        />
                      </td>
                    </tr>
                  )}
                  {isRowPreparing && (
                    <tr>
                      <td colSpan={6} className="py-2 pr-3">
                        <PrepareForm
                          key={f.id}
                          formula={f}
                          deptScope={deptScope}
                          onDone={() => {
                            setPreparing(null);
                            refresh();
                          }}
                        />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </Table>
          <Pager page={safeFormulaPage} pageSize={FORMULA_PAGE_SIZE} total={filteredFormulas.length} onPage={setFormulaPage} />
          </>
        )}
      </Card>
      <Card title="Lệnh pha chế chờ thực hiện">
        <ErrorNote error={orders.error ?? orderAct.error} />
        {orders.data?.filter((o) => o.status === "PLANNED").length === 0 && <Empty>Không có lệnh chờ. Lập lệnh bằng nút “Pha” → “Lập lệnh chờ”.</Empty>}
        {orders.data && orders.data.some((o) => o.status === "PLANNED") && (
          <Table head={["Lệnh", "Công thức", "Lượng", "Ngày pha", "Nguyên liệu giữ chỗ", "Người lập", ""]}>
            {orders.data.filter((o) => o.status === "PLANNED").map((o) => (
              <tr key={o.id}>
                <td className="py-1.5 pr-3 font-mono text-xs">{o.code}</td>
                <td className="py-1.5 pr-3 text-xs">{o.formula_code} · {o.formula_name}</td>
                <td className="py-1.5 pr-3 text-right text-xs">{fmtQty(o.qty)} {o.uom}</td>
                <td className="py-1.5 pr-3 text-xs">{fmtDate(o.planned_date)}</td>
                <td className="py-1.5 pr-3 text-xs">{(o.reserved ?? []).map((r) => `${r.item_code} ${r.lot_code ?? ""} ${fmtQty(r.qty)} ${r.uom}`).join(" · ") || "—"}</td>
                <td className="py-1.5 pr-3 text-xs">{o.created_by_name ?? ""}</td>
                <td className="py-1.5 pr-3 text-right whitespace-nowrap">
                  {canExecute && <Button variant="ghost" onClick={() => orderAct.mutate({ id: o.id, act: "execute" })} disabled={orderAct.isPending}>Thực hiện pha</Button>}
                  {canExecute && <Button variant="ghost" onClick={() => orderAct.mutate({ id: o.id, act: "cancel" })}>Hủy</Button>}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card
        title="Nhật ký pha chế"
        actions={
          allPreps.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {(() => {
                const pendingQcIds = filteredPreps
                  .filter(
                    (p) =>
                      p.status === "DONE" &&
                      ["QUARANTINE", "PENDING_QC"].includes(p.lot_status) &&
                      (!p.incubation_until || Boolean(p.incubated_at))
                  )
                  .map((p) => p.id);
                if (!canExecute && !canManage) return null;
                if (pendingQcIds.length === 0) return null;
                return (
                  <Button
                    type="button"
                    disabled={confirmAllPendingQc.isPending}
                    onClick={() => confirmAllPendingQc.mutate(pendingQcIds)}
                    title="Xác nhận Đạt QC cho tất cả các lô pha chế đang ở trạng thái Biệt trữ — chờ QC và tự động chuyển lên kệ chính (A1) để sử dụng"
                  >
                    {confirmAllPendingQc.isPending
                      ? "Đang duyệt QC..."
                      : `✅ Duyệt Đạt QC tất cả (${pendingQcIds.length} lô chờ QC)`}
                  </Button>
                );
              })()}
              <input
                className={`${inputClass} w-64`}
                placeholder="🔍 Tìm mã lệnh, công thức, số lô pha..."
                value={prepLogQ}
                onChange={(e) => setPrepLogQ(e.target.value)}
              />
              <select
                className={`${inputClass} w-44`}
                value={prepLotStatusFilter}
                onChange={(e) => setPrepLotStatusFilter(e.target.value)}
                aria-label="Lọc trạng thái lô pha"
              >
                <option value="">Mọi trạng thái lô</option>
                {Object.entries(LOT_STATUS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          ) : undefined
        }
      >
        <ErrorNote error={preps.error ?? cancel.error ?? incubated.error ?? confirmQc.error ?? confirmAllPendingQc.error} />
        {allPreps.length === 0 && <Empty>Chưa có lệnh pha.</Empty>}
        {allPreps.length > 0 && filteredPreps.length === 0 && <Empty>Không có nhật ký pha chế nào khớp bộ lọc.</Empty>}
        {filteredPreps.length > 0 && (
          <>
          <Table head={["Lệnh", "Công thức", "Lô pha", "Lượng", "Nguyên liệu đã dùng (lô)", "Hạn dùng", "Người / lúc", "Thao tác"]}>
            {pagedPreps.map((p) => {
              const needsQcConfirm =
                p.status === "DONE" &&
                ["QUARANTINE", "PENDING_QC"].includes(p.lot_status) &&
                (!p.incubation_until || Boolean(p.incubated_at));
              const isConfirmingThis = qcTargetPrepId === p.id;
              return (
                <React.Fragment key={p.id}>
                  <tr
                    className={`${p.status === "CANCELLED" ? "opacity-50" : ""} ${
                      isConfirmingThis ? "bg-emerald-50/60 dark:bg-emerald-950/30" : ""
                    }`}
                  >
                    <td className="py-1.5 pr-3 font-mono text-xs">
                      {p.code}
                      {p.status === "CANCELLED" && <div className="font-sans text-rose-600">Đã hủy: {p.cancel_reason}</div>}
                    </td>
                    <td className="py-1.5 pr-3 text-xs">
                      <div>{p.formula_code} · {p.formula_name}</div>
                      {p.notes && <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{p.notes}</div>}
                    </td>
                    <td className="py-1.5 pr-3 text-xs">
                      <span className="font-mono font-bold">{p.lot_code}</span>{" "}
                      <StatusBadge status={p.lot_status} label={LOT_STATUS[p.lot_status]} />
                    </td>
                    <td className="py-1.5 pr-3 text-right text-xs whitespace-nowrap">
                      {fmtQty(p.qty_out)} {p.uom_out}
                    </td>
                    <td className="py-1.5 pr-3 text-xs">
                      {p.lines.map((l) => `${l.item_code} ${l.lot_code ?? ""} ${fmtQty(l.qty_base)} ${l.uom}`).join(" · ")}
                    </td>
                    <td className="py-1.5 pr-3 text-xs">
                      {fmtDate(p.expiry_date)}
                      {p.incubation_until && !p.incubated_at && (
                        <div className="text-amber-700 dark:text-amber-400">Đang ủ đến {fmtDate(p.incubation_until)}</div>
                      )}
                      {p.incubated_at && <div className="text-slate-500">Ủ xong {fmtDate(p.incubated_at)}</div>}
                    </td>
                    <td className="py-1.5 pr-3 text-xs whitespace-nowrap">
                      {p.prepared_by_name ?? ""} · {new Date(p.prepared_at).toLocaleString("vi-VN")}
                    </td>
                    <td className="py-1.5 pr-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        {(canExecute || canManage) && needsQcConfirm && (
                          <Button
                            type="button"
                            variant={isConfirmingThis ? "primary" : "secondary"}
                            onClick={() => {
                              if (isConfirmingThis) {
                                setQcTargetPrepId(null);
                              } else {
                                setQcTargetPrepId(p.id);
                                setQcNotes("");
                              }
                            }}
                          >
                            {isConfirmingThis ? "Đóng QC" : "✅ Xác nhận QC"}
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          onClick={() => printPreparation(p.id).catch((e) => window.alert(e.message))}
                        >
                          In phiếu
                        </Button>
                        {canExecute && p.status === "DONE" && p.incubation_until && !p.incubated_at && (
                          <Button
                            variant="ghost"
                            disabled={p.incubation_until > today || incubated.isPending}
                            title={p.incubation_until > today ? "Chưa đủ thời gian ủ" : undefined}
                            onClick={() => incubated.mutate(p.id)}
                          >
                            Ủ xong
                          </Button>
                        )}
                        {canExecute && p.status === "DONE" && (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              const r = window.prompt("Lý do hủy lệnh pha (chỉ hủy được khi lô pha chưa dùng):");
                              if (r) cancel.mutate({ id: p.id, reason: r });
                            }}
                          >
                            Hủy
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {isConfirmingThis && needsQcConfirm && (
                    <tr className="bg-emerald-50/40 dark:bg-emerald-950/25">
                      <td colSpan={8} className="p-3 border-b-2 border-emerald-400 dark:border-emerald-700">
                        <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
                          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                            <span className="font-bold text-emerald-900 dark:text-emerald-200 whitespace-nowrap">
                              🧪 Xác nhận kết quả QC lô pha <span className="font-mono">{p.lot_code}</span> ({p.formula_code} ·{" "}
                              {fmtQty(p.qty_out)} {p.uom_out}):
                            </span>
                            <input
                              className={`${inputClass} flex-1 min-w-[220px]`}
                              placeholder="Ghi chú kết quả QC / cảm quan / nồng độ (tùy chọn khi Đạt, bắt buộc khi Không đạt)..."
                              value={qcNotes}
                              onChange={(e) => setQcNotes(e.target.value)}
                            />
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              disabled={confirmQc.isPending}
                              onClick={() =>
                                confirmQc.mutate({
                                  id: p.id,
                                  result: "PASS",
                                  notes: qcNotes.trim() || "Đạt kiểm tra QC nội bộ sau pha chế",
                                })
                              }
                            >
                              ✅ Đạt QC — Giải phóng &amp; Cất lên kệ A1 sử dụng
                            </Button>
                            <Button
                              type="button"
                              variant="danger"
                              disabled={confirmQc.isPending}
                              onClick={() => {
                                const failNote =
                                  qcNotes.trim() ||
                                  window.prompt(
                                    `Nhập lý do lô pha ${p.lot_code} không đạt QC:`,
                                    "Dung dịch không đạt cảm quan / nồng độ"
                                  ) ||
                                  "";
                                if (failNote.trim().length >= 3) {
                                  confirmQc.mutate({
                                    id: p.id,
                                    result: "FAIL",
                                    notes: failNote.trim(),
                                  });
                                }
                              }}
                            >
                              ❌ Không đạt (Loại lô)
                            </Button>
                            <Button type="button" variant="ghost" onClick={() => setQcTargetPrepId(null)}>
                              Đóng
                            </Button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </Table>
          <Pager page={safePrepPage} pageSize={PREP_PAGE_SIZE} total={filteredPreps.length} onPage={setPrepPage} />
          </>
        )}
      </Card>
    </div>
  );
}
