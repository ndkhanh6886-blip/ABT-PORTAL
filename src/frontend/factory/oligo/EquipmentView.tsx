"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, fmtDate, useDebouncedValue } from "../api";
import { Button, Card, Empty, ErrorNote, Field, inputClass, Table } from "../ui";
import { useOligoUnits, useScales } from "./shared";
import { SynthPortsPanel } from "./SynthPortsPanel";

interface Asset { id: string; code: string; name: string; status: string; owner_name: string; next_calibration_due: string | null; column_positions: number | null; supported_scales: string[] | null; model: string | null; serial_no: string | null }
interface Rule { role: string; name: string; display_name: string | null; is_visible: boolean; basis: string; qty: number; uom: string; item_id: string | null; status: string; version: number; item_code: string | null; item_name: string | null; base_uom: string | null }

const BASIS: Record<string, string> = { PER_CYCLE: "mỗi chu kỳ", PER_COUPLING: "mỗi lần ghép base", PER_MOD: "mỗi modification" };
const ASSET_STATUS: Record<string, string> = { IN_SERVICE: "Đang dùng", UNDER_MAINTENANCE: "Bảo trì", OUT_OF_CALIBRATION: "Hết hiệu chuẩn", RETIRED: "Ngừng" };

function NewSynthesizer({ onClose }: { onClose?: () => void }) {
  const qc = useQueryClient();
  const units = useOligoUnits("asset.manage");
  const oligoUnits = useMemo(() => {
    const list = units.data ?? [];
    const oligoOnly = list.filter((u: any) => u.module_key === "OLIGO");
    return oligoOnly.length > 0 ? oligoOnly : list;
  }, [units.data]);
  const scales = useScales();
  const [f, setF] = useState({ owner_org_unit_id: "", name: "", model: "", serial_no: "", next_calibration_due: "", column_positions: "8", scales: [] as string[] });
  const create = useMutation({
    mutationFn: () =>
      api("/api/factory/assets", {
        method: "POST",
        idempotent: true,
        json: {
          asset_type: "SYNTHESIZER",
          name: f.name,
          owner_org_unit_id: f.owner_org_unit_id || oligoUnits[0]?.id,
          model: f.model || null,
          serial_no: f.serial_no || null,
          next_calibration_due: f.next_calibration_due || null,
          synthesizer: { column_positions: Number(f.column_positions), supported_scales: f.scales },
        },
      }),
    onSuccess: () => {
      setF({ ...f, name: "", model: "", serial_no: "" });
      qc.invalidateQueries({ queryKey: ["factory", "assets"] });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-batch-candidates"] });
      onClose?.();
    },
  });
  return (
    <form className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6 items-end mb-4 p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
      <div className="sm:col-span-3 lg:col-span-6 flex items-center justify-between">
        <div className="text-xs font-bold text-sky-800 dark:text-sky-300">➕ Khai báo Máy tổng hợp Oligo mới (dạng cột CPG)</div>
        {onClose && <Button type="button" variant="ghost" onClick={onClose}>Đóng</Button>}
      </div>
      {oligoUnits.length > 1 && (
        <Field label="Phòng quản lý">
          <select className={inputClass} value={f.owner_org_unit_id || oligoUnits[0]?.id || ""} onChange={(e) => setF({ ...f, owner_org_unit_id: e.target.value })} required>
            {oligoUnits.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Tên máy tổng hợp *"><input className={inputClass} placeholder="VD: MerMade 12 Column" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
      <Field label="Model"><input className={inputClass} placeholder="VD: MerMade-12" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} /></Field>
      <Field label="Số serial"><input className={inputClass} placeholder="VD: SN-MM12-01" value={f.serial_no} onChange={(e) => setF({ ...f, serial_no: e.target.value })} /></Field>
      <Field label="Số vị trí cột *"><input className={inputClass} type="number" min="1" max="384" value={f.column_positions} onChange={(e) => setF({ ...f, column_positions: e.target.value })} required /></Field>
      <Field label="Hạn hiệu chuẩn"><input className={inputClass} type="date" value={f.next_calibration_due} onChange={(e) => setF({ ...f, next_calibration_due: e.target.value })} /></Field>
      <div className="sm:col-span-3 lg:col-span-5 flex flex-wrap gap-3 text-xs">
        <span className="text-slate-500">Thang chạy được (bỏ trống = mọi thang):</span>
        {scales.data?.map((s) => (
          <label key={s.code} className="flex items-center gap-1">
            <input type="checkbox" checked={f.scales.includes(s.code)} onChange={(e) => setF({ ...f, scales: e.target.checked ? [...f.scales, s.code] : f.scales.filter((x) => x !== s.code) })} />
            {s.label}
          </label>
        ))}
      </div>
      <Button type="submit" disabled={create.isPending}>+ Lưu máy mới</Button>
      <div className="sm:col-span-3 lg:col-span-6"><ErrorNote error={create.error} /></div>
    </form>
  );
}

function EditSynthesizerPanel({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const qc = useQueryClient();
  const scales = useScales();
  const [f, setF] = useState({
    code: asset.code,
    name: asset.name,
    model: asset.model ?? "",
    serial_no: asset.serial_no ?? "",
    status: asset.status,
    next_calibration_due: asset.next_calibration_due ? asset.next_calibration_due.slice(0, 10) : "",
    column_positions: String(asset.column_positions ?? 8),
    scales: asset.supported_scales ?? [],
    reason: "",
  });
  const save = useMutation({
    mutationFn: () =>
      api(`/api/factory/assets/${asset.id}`, {
        method: "PATCH",
        json: {
          code: f.code.trim(),
          name: f.name,
          model: f.model || null,
          serial_no: f.serial_no || null,
          status: f.status,
          next_calibration_due: f.next_calibration_due || null,
          synthesizer: {
            column_positions: Number(f.column_positions),
            supported_scales: f.scales,
          },
          reason: f.reason || "Cập nhật thông số cài đặt máy tổng hợp",
        },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["factory", "assets"] });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-batch-candidates"] });
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: (reason: string) =>
      api(`/api/factory/assets/${asset.id}`, {
        method: "DELETE",
        json: { reason },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["factory", "assets"] });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-batch-candidates"] });
      onClose();
    },
  });
  return (
    <form className="flex flex-col gap-3 mb-4 p-3.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="flex items-center justify-between">
        <div className="text-xs font-bold text-amber-900 dark:text-amber-300">✏️ Sửa / Cài đặt máy tổng hợp: {asset.code} · {asset.name}</div>
        <Button type="button" variant="ghost" onClick={onClose}>Đóng</Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-7 items-end">
        <Field label="Mã máy *"><input className={`${inputClass} font-mono`} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required /></Field>
        <Field label="Tên máy *"><input className={inputClass} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
        <Field label="Model"><input className={inputClass} value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} /></Field>
        <Field label="Số serial"><input className={inputClass} value={f.serial_no} onChange={(e) => setF({ ...f, serial_no: e.target.value })} /></Field>
        <Field label="Số vị trí cột *"><input className={inputClass} type="number" min="1" max="384" value={f.column_positions} onChange={(e) => setF({ ...f, column_positions: e.target.value })} required /></Field>
        <Field label="Hạn hiệu chuẩn"><input className={inputClass} type="date" value={f.next_calibration_due} onChange={(e) => setF({ ...f, next_calibration_due: e.target.value })} /></Field>
        <Field label="Trạng thái">
          <select className={inputClass} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            {Object.entries(ASSET_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
      </div>
      <div className="flex flex-wrap gap-3 text-xs items-center">
        <span className="text-slate-500">Thang tổng hợp hỗ trợ (bỏ trống = mọi thang):</span>
        {scales.data?.map((s) => (
          <label key={s.code} className="flex items-center gap-1">
            <input type="checkbox" checked={f.scales.includes(s.code)} onChange={(e) => setF({ ...f, scales: e.target.checked ? [...f.scales, s.code] : f.scales.filter((x) => x !== s.code) })} />
            {s.label}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <input className={`${inputClass} w-72`} placeholder="Ghi chú / lý do cập nhật cấu hình máy" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
          <Button type="submit" disabled={save.isPending || remove.isPending}>Lưu cài đặt máy</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Hủy</Button>
        </div>
        <Button
          type="button"
          variant="danger"
          disabled={remove.isPending || save.isPending}
          onClick={() => {
            const reason = window.prompt(`Nhập lý do xóa máy ${asset.code} (${asset.name}):`, "Khai báo nhầm / loại bỏ thiết bị chưa phát sinh lô");
            if (reason && reason.trim().length >= 3) remove.mutate(reason.trim());
          }}
        >
          🗑️ Xóa máy
        </Button>
      </div>
      <ErrorNote error={save.error ?? remove.error} />
    </form>
  );
}

interface ItemOpt {
  id: string;
  code: string;
  name: string;
  base_uom: string;
  dept_qty_on_hand?: number;
}

const DEPT_SCOPE_WAREHOUSE_LABEL: Record<string, string> = {
  OLIGO: "Kho Oligo",
  RD: "Kho R&D",
  KIT: "Kho SX Kit",
  DEVICE: "Kho Thiết Bị",
  QA: "Kho QA/QC",
};

/**
 * Ô chọn Vật tư / Hóa chất tích hợp tìm kiếm trực tiếp bên trong danh sách xổ xuống (1 ô duy nhất).
 * Mặc định chỉ hiển thị danh mục nguyên liệu thuộc Kho của phòng ban đang thao tác, kèm nút chuyển nhanh sang Toàn danh mục khi cần.
 */
export function ItemPicker({
  value,
  current,
  onChange,
  deptScope = "OLIGO",
}: {
  value: string;
  current?: string;
  onChange: (id: string, picked?: ItemOpt) => void;
  deptScope?: "OLIGO" | "RD" | "KIT" | "DEVICE" | "QA" | "ALL";
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [pickedCache, setPickedCache] = useState<ItemOpt | null>(null);
  const [scopeMode, setScopeMode] = useState<"DEPT" | "ALL">(deptScope === "ALL" ? "ALL" : "DEPT");
  const debouncedQ = useDebouncedValue(q, 220);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const effectiveScope = scopeMode === "DEPT" && deptScope !== "ALL" ? deptScope : "ALL";
  const deptWhLabel = DEPT_SCOPE_WAREHOUSE_LABEL[deptScope] ?? `Kho ${deptScope}`;

  const items = useQuery({
    queryKey: ["factory", "items-pick", effectiveScope, open ? debouncedQ : ""],
    queryFn: () =>
      api<{ rows: ItemOpt[] }>(
        `/api/factory/master/items?page_size=200&dept_scope=${effectiveScope}&q=${encodeURIComponent(open ? debouncedQ : "")}`
      ),
  });

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 20);
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", onDocClick);
    };
  }, [open]);

  const rows = items.data?.rows ?? [];
  const selectedRow =
    rows.find((i) => i.id === value) ??
    (pickedCache && pickedCache.id === value ? pickedCache : undefined);
  const displayLabel = selectedRow
    ? `${selectedRow.code} · ${selectedRow.name} (${selectedRow.base_uom})`
    : value && current
      ? current
      : "";

  return (
    <div ref={containerRef} className="relative min-w-[250px] max-w-[340px]">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => {
            if (!v) setQ("");
            return !v;
          });
        }}
        title={displayLabel || `Nhấn để tìm và chọn mã vật tư / hóa chất trong ${deptWhLabel}`}
        className={`${inputClass} w-full flex items-center justify-between gap-2 text-left cursor-pointer ${
          open ? "ring-2 ring-sky-500 border-sky-500" : ""
        }`}
      >
        <span className={`truncate text-xs ${displayLabel ? "font-medium text-slate-800 dark:text-slate-100" : "text-slate-400"}`}>
          {displayLabel || "— Chọn vật tư / hóa chất —"}
        </span>
        <span className="text-[10px] text-slate-400 shrink-0">{open ? "▴" : "▾"}</span>
      </button>

      {open && (
        <div className="absolute left-0 z-50 mt-1 w-80 sm:w-96 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-2 space-y-1.5">
          {deptScope !== "ALL" && (
            <div className="flex items-center justify-between gap-1 rounded-lg bg-slate-100/80 dark:bg-slate-800/80 p-1 text-[11px]">
              <button
                type="button"
                onClick={() => setScopeMode("DEPT")}
                className={`flex-1 px-2 py-1 rounded-md font-bold transition cursor-pointer ${
                  scopeMode === "DEPT"
                    ? "bg-sky-600 text-white shadow-sm"
                    : "text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700"
                }`}
              >
                🏦 {deptWhLabel}
              </button>
              <button
                type="button"
                onClick={() => setScopeMode("ALL")}
                className={`flex-1 px-2 py-1 rounded-md font-bold transition cursor-pointer ${
                  scopeMode === "ALL"
                    ? "bg-slate-700 text-white shadow-sm"
                    : "text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700"
                }`}
              >
                🌐 Toàn danh mục
              </button>
            </div>
          )}
          <div className="relative">
            <input
              ref={inputRef}
              type="text"
              className={`${inputClass} w-full text-xs pr-7`}
              placeholder={`🔍 Gõ mã hoặc tên vật tư trong ${effectiveScope === "ALL" ? "toàn danh mục" : deptWhLabel}...`}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setOpen(false);
                }
              }}
            />
            {q && (
              <button
                type="button"
                onClick={() => setQ("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-600"
              >
                ✕
              </button>
            )}
          </div>

          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                setPickedCache(null);
                onChange("", undefined);
                setOpen(false);
              }}
              className={`w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer ${
                !value ? "font-bold text-sky-700 dark:text-sky-300 bg-sky-50/60 dark:bg-sky-950/30" : "text-slate-500"
              }`}
            >
              — Chưa gắn mã hàng —
            </button>
            {value && (selectedRow || current) && !rows.some((i) => i.id === value) && !q.trim() && (
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setOpen(false);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg font-bold text-sky-700 dark:text-sky-300 bg-sky-50/70 dark:bg-sky-950/40 cursor-pointer"
              >
                ✓ {displayLabel || current}
              </button>
            )}
            {rows.map((i) => {
              const active = i.id === value;
              const qtyOnHand = Number(i.dept_qty_on_hand ?? 0);
              return (
                <button
                  key={i.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setPickedCache(i);
                    onChange(i.id, i);
                    setOpen(false);
                  }}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-sky-50 dark:hover:bg-sky-950/50 transition cursor-pointer flex items-center justify-between gap-2 ${
                    active ? "bg-sky-50 dark:bg-sky-950/60 font-bold text-sky-700 dark:text-sky-300" : "text-slate-700 dark:text-slate-200"
                  }`}
                >
                  <span className="truncate">
                    <span className="font-mono font-bold text-sky-700 dark:text-sky-400">{i.code}</span> · {i.name}
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    {qtyOnHand > 0 && (
                      <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300">
                        Tồn: {qtyOnHand.toLocaleString("vi-VN", { maximumFractionDigits: 3 })}
                      </span>
                    )}
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {i.base_uom}
                    </span>
                  </span>
                </button>
              );
            })}
            {!items.isLoading && rows.length === 0 && (
              <div className="px-2.5 py-3 text-center text-slate-400 space-y-1.5">
                <div>Không tìm thấy mã hàng trong {effectiveScope === "ALL" ? "danh mục" : deptWhLabel} phù hợp với &ldquo;{q}&rdquo;</div>
                {scopeMode === "DEPT" && deptScope !== "ALL" && (
                  <button
                    type="button"
                    onClick={() => setScopeMode("ALL")}
                    className="text-[11px] font-bold text-sky-600 hover:underline cursor-pointer"
                  >
                    🌐 Tìm mở rộng trong Toàn danh mục chung →
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function RuleRow({ r, canManage }: { r: Rule; canManage: boolean }) {
  const qc = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [qty, setQty] = useState(String(r.qty));
  const [itemId, setItemId] = useState(r.item_id ?? "");
  const [display, setDisplay] = useState(r.display_name ?? "");
  const [visible, setVisible] = useState(r.is_visible);
  const save = useMutation({
    mutationFn: (reason: string) =>
      api(`/api/factory/oligo/reagent-rules/${encodeURIComponent(r.role)}`, {
        method: "PATCH",
        json: { version: r.version, qty: Number(qty), item_id: itemId || null, display_name: display || null, is_visible: visible, reason },
      }),
    onSuccess: () => {
      setEdit(false);
      qc.invalidateQueries({ queryKey: ["factory", "oligo-reagent-rules"] });
    },
  });
  return (
    <tr className={r.is_visible ? "" : "opacity-60"}>
      <td className="py-1.5 pr-3 font-mono text-xs">{r.role}</td>
      <td className="py-1.5 pr-3 text-xs">
        {edit ? (
          <div className="flex flex-col gap-1">
            <input className={`${inputClass} w-40`} placeholder={r.name} value={display} onChange={(e) => setDisplay(e.target.value)} aria-label="Tên hiển thị" />
            <label className="flex items-center gap-1"><input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} />Hiện cho KTV</label>
          </div>
        ) : (
          <>{r.display_name ?? r.name}{!r.is_visible && <span className="text-slate-400"> (ẩn)</span>}</>
        )}
      </td>
      <td className="py-1.5 pr-3 text-xs whitespace-nowrap">
        {edit ? <input className={`${inputClass} w-24`} type="number" step="any" min="0" value={qty} onChange={(e) => setQty(e.target.value)} /> : r.qty} {r.uom} / {BASIS[r.basis]}
      </td>
      <td className="py-1.5 pr-3 text-xs">
        {edit ? (
          <ItemPicker value={itemId} current={r.item_id ? `${r.item_code} · ${r.item_name}` : undefined} onChange={setItemId} />
        ) : r.item_id ? `${r.item_code} · ${r.item_name}` : <span className="text-amber-700 dark:text-amber-400">Chưa gắn mã hàng — chưa lập mẻ được</span>}
        {save.error != null && <ErrorNote error={save.error} />}
      </td>
      <td className="py-1.5 pr-3 text-right whitespace-nowrap">
        {canManage && !edit && <Button variant="ghost" onClick={() => setEdit(true)}>Sửa</Button>}
        {edit && (
          <>
            <Button variant="ghost" onClick={() => setEdit(false)}>Hủy</Button>
            <Button onClick={() => { const reason = window.prompt("Lý do thay đổi định mức:"); if (reason) save.mutate(reason); }} disabled={save.isPending}>Lưu</Button>
          </>
        )}
      </td>
    </tr>
  );
}

/** A reagent role of one's own (as OligoFlow), e.g. a second activator, or a rule for one modification's amidite. */
function NewRule() {
  const qc = useQueryClient();
  const [f, setF] = useState({ role: "", name: "", basis: "PER_CYCLE", qty: "", uom: "mL" });
  const add = useMutation({
    mutationFn: () => api("/api/factory/oligo/reagent-rules", { method: "POST", json: { ...f, qty: Number(f.qty) } }),
    onSuccess: () => {
      setF({ role: "", name: "", basis: "PER_CYCLE", qty: "", uom: "mL" });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-reagent-rules"] });
    },
  });
  return (
    <form className="flex flex-wrap gap-2 items-end mb-3" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
      <Field label="Mã vai trò" hint="Trùng mã modification (vd FAM) = định mức riêng của amidite đó"><input className={`${inputClass} w-32`} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} required /></Field>
      <Field label="Tên"><input className={`${inputClass} w-44`} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
      <Field label="Tính theo">
        <select className={`${inputClass} w-44`} value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })}>
          {Object.entries(BASIS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </Field>
      <Field label="Định mức"><input className={`${inputClass} w-24`} type="number" step="any" min="0" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} required /></Field>
      <Field label="Đơn vị"><input className={`${inputClass} w-20`} value={f.uom} onChange={(e) => setF({ ...f, uom: e.target.value })} required /></Field>
      <Button type="submit" variant="ghost" disabled={add.isPending}>+ Thêm vai trò</Button>
      <div className="w-full"><ErrorNote error={add.error} /></div>
    </form>
  );
}

interface Mod { id: string; code: string; name: string; kind: string; version: number; amidite_item_id: string | null; status: string }

function AmiditeRow({ m, label, canManage }: { m: Mod; label: string | undefined; canManage: boolean }) {
  const qc = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [itemId, setItemId] = useState(m.amidite_item_id ?? "");
  const save = useMutation({
    mutationFn: (reason: string) => api(`/api/factory/oligo/modifications/${m.id}`, { method: "PATCH", json: { version: m.version, amidite_item_id: itemId || null, reason } }),
    onSuccess: () => {
      setEdit(false);
      qc.invalidateQueries({ queryKey: ["factory", "oligo-catalog"] });
    },
  });
  return (
    <tr>
      <td className="py-1.5 pr-3 font-mono text-xs">{m.code}</td>
      <td className="py-1.5 pr-3 text-xs">{m.name}</td>
      <td className="py-1.5 pr-3 text-xs">
        {edit ? <ItemPicker value={itemId} current={label} onChange={setItemId} /> : m.amidite_item_id ? label ?? "đã gắn" : <span className="text-slate-400">— (dùng định mức MOD_DEFAULT nếu cần)</span>}
        {save.error != null && <ErrorNote error={save.error} />}
      </td>
      <td className="py-1.5 pr-3 text-right whitespace-nowrap">
        {canManage && !edit && <Button variant="ghost" onClick={() => setEdit(true)}>Gắn</Button>}
        {edit && (
          <>
            <Button variant="ghost" onClick={() => setEdit(false)}>Hủy</Button>
            <Button onClick={() => { const reason = window.prompt("Lý do:"); if (reason) save.mutate(reason); }} disabled={save.isPending}>Lưu</Button>
          </>
        )}
      </td>
    </tr>
  );
}

interface SynthOverrideRow {
  synthesizer_id: string;
  synthesizer_code: string;
  synthesizer_name: string;
  role: string;
  qty: number;
  notes?: string | null;
}

interface ScaleFactorRow {
  scale_code: string;
  label: string;
  synth_nmol: number;
  factor: number;
  notes?: string | null;
}

interface SynthesisProgramRow {
  id: string;
  code: string;
  name: string;
  synthesizer_id: string | null;
  synthesizer_code?: string | null;
  synthesizer_name?: string | null;
  target_scale_code: string | null;
  consumption_factor: number;
  rule_overrides: Record<string, number>;
  notes?: string | null;
  status: string;
}

interface NormProfilesResponse {
  synthOverrides: SynthOverrideRow[];
  scaleFactors: ScaleFactorRow[];
  programs: SynthesisProgramRow[];
}

function MachineNormOverridesPanel({
  assets,
  rules,
  profiles,
  canManage,
}: {
  assets: Asset[];
  rules: Rule[];
  profiles: NormProfilesResponse | undefined;
  canManage: boolean;
}) {
  const qc = useQueryClient();
  const [selectedSynthId, setSelectedSynthId] = useState<string>(assets[0]?.id ?? "");
  const [draftQty, setDraftQty] = useState<Record<string, string>>({});
  const [quickMultiplier, setQuickMultiplier] = useState<string>("1.0");
  const [savedNote, setSavedNote] = useState<string>("");

  useEffect(() => {
    if (!selectedSynthId && assets.length > 0) {
      setSelectedSynthId(assets[0].id);
    }
  }, [assets, selectedSynthId]);

  useEffect(() => {
    if (!selectedSynthId || !profiles) return;
    const map: Record<string, string> = {};
    for (const ov of profiles.synthOverrides) {
      if (ov.synthesizer_id === selectedSynthId) {
        map[ov.role] = String(ov.qty);
      }
    }
    setDraftQty(map);
    setSavedNote("");
  }, [selectedSynthId, profiles]);

  const saveOverrides = useMutation({
    mutationFn: () => {
      const overrides = rules.map((r) => {
        const raw = draftQty[r.role]?.trim() ?? "";
        return {
          role: r.role,
          qty: raw === "" ? null : Number(raw),
        };
      });
      return api("/api/factory/oligo/reagent-rules/profiles", {
        method: "POST",
        json: {
          action: "save_synth_overrides",
          synthesizer_id: selectedSynthId,
          overrides,
          reason: "Cập nhật định mức tiêu hao hóa chất riêng theo máy tổng hợp",
        },
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["factory", "oligo-norm-profiles"] });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-batch-candidates"] });
      setSavedNote("Đã lưu định mức riêng của máy tổng hợp.");
    },
  });

  const applyFactorToAll = (factor: number) => {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const next: Record<string, string> = {};
    for (const r of rules) {
      next[r.role] = String(Math.round(Number(r.qty) * factor * 10000) / 10000);
    }
    setDraftQty(next);
  };

  const selectedSynth = assets.find((a) => a.id === selectedSynthId);
  const customCount = Object.values(draftQty).filter((v) => v && v.trim() !== "").length;

  return (
    <div className="flex flex-col gap-3">
      <div className="p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Chọn Máy tổng hợp cần cài đặt định mức riêng">
            <select
              className={`${inputClass} min-w-[260px] font-semibold`}
              value={selectedSynthId}
              onChange={(e) => setSelectedSynthId(e.target.value)}
            >
              {assets.map((a) => {
                const cnt = (profiles?.synthOverrides ?? []).filter((x) => x.synthesizer_id === a.id).length;
                return (
                  <option key={a.id} value={a.id}>
                    {a.code} · {a.name} ({a.column_positions} cột){cnt > 0 ? ` — Đã cấu hình riêng (${cnt} HC)` : " — Đang dùng định mức chuẩn"}
                  </option>
                );
              })}
            </select>
          </Field>
          {canManage && selectedSynth && (
            <div className="flex flex-wrap items-end gap-1.5">
              <Field label="Nhân nhanh toàn bộ từ định mức chuẩn">
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    step="0.05"
                    min="0.1"
                    max="10"
                    className={`${inputClass} w-20`}
                    value={quickMultiplier}
                    onChange={(e) => setQuickMultiplier(e.target.value)}
                  />
                  <Button type="button" variant="ghost" onClick={() => applyFactorToAll(Number(quickMultiplier))}>
                    ⚡ Áp hệ số {quickMultiplier}x
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setDraftQty({})}
                    title="Xóa ghi đè để máy này quay về dùng định mức cơ sở chuẩn"
                  >
                    ↺ Dùng lại chuẩn chung
                  </Button>
                </div>
              </Field>
            </div>
          )}
        </div>
        {canManage && selectedSynth && (
          <div className="flex items-center gap-2">
            {savedNote && <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">✓ {savedNote}</span>}
            <Button onClick={() => saveOverrides.mutate()} disabled={saveOverrides.isPending}>
              {saveOverrides.isPending ? "Đang lưu..." : `💾 Lưu định mức máy ${selectedSynth.code}`}
            </Button>
          </div>
        )}
      </div>

      <p className="text-[11px] text-slate-500">
        💡 <b>Cơ chế kế thừa thông minh:</b> Ô nào nhập số sẽ áp dụng định mức riêng cho máy <b>{selectedSynth?.code ?? ""}</b> ({customCount}/{rules.length} vai trò đang chỉnh riêng); ô nào <b>để trống</b> sẽ tự động lấy theo <b>Định mức cơ sở (Chuẩn chung)</b>. Mã hàng kho liên kết dùng chung từ bảng chuẩn hoặc cổng hóa chất của máy.
      </p>

      <ErrorNote error={saveOverrides.error} />

      <Table head={["Vai trò", "Tên hóa chất", "Định mức cơ sở (Chuẩn)", `Định mức riêng của máy ${selectedSynth?.code ?? ""}`, "Đơn vị & Cách tính", "Mã hàng kho đang gắn"]}>
        {rules.map((r) => {
          const val = draftQty[r.role] ?? "";
          const hasCustom = val.trim() !== "";
          const diffPct = hasCustom && r.qty > 0 ? Math.round(((Number(val) - r.qty) / r.qty) * 100) : 0;
          return (
            <tr key={r.role} className={hasCustom ? "bg-sky-50/40 dark:bg-sky-950/20" : ""}>
              <td className="py-1.5 pr-3 font-mono text-xs font-bold">{r.role}</td>
              <td className="py-1.5 pr-3 text-xs">{r.display_name ?? r.name}</td>
              <td className="py-1.5 pr-3 text-xs font-mono text-slate-500">
                {r.qty} {r.uom}
              </td>
              <td className="py-1.5 pr-3 text-xs">
                {canManage ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      placeholder={`Chuẩn: ${r.qty}`}
                      value={val}
                      onChange={(e) => setDraftQty((prev) => ({ ...prev, [r.role]: e.target.value }))}
                      className={`${inputClass} w-28 font-mono ${hasCustom ? "border-sky-500 font-bold text-sky-800 dark:text-sky-300" : ""}`}
                    />
                    {hasCustom && diffPct !== 0 && (
                      <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${diffPct > 0 ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}`}>
                        {diffPct > 0 ? `+${diffPct}%` : `${diffPct}%`}
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="font-mono font-bold">{hasCustom ? `${val} ${r.uom}` : `Kế thừa (${r.qty} ${r.uom})`}</span>
                )}
              </td>
              <td className="py-1.5 pr-3 text-xs text-slate-500">
                {r.uom} / {BASIS[r.basis]}
              </td>
              <td className="py-1.5 pr-3 text-xs text-slate-600 dark:text-slate-300">
                {r.item_id ? `${r.item_code} · ${r.item_name}` : <span className="text-amber-600">Chưa gắn mã hàng</span>}
              </td>
            </tr>
          );
        })}
      </Table>
    </div>
  );
}

function ScaleAndProgramNormsPanel({
  assets,
  rules,
  profiles,
  canManage,
}: {
  assets: Asset[];
  rules: Rule[];
  profiles: NormProfilesResponse | undefined;
  canManage: boolean;
}) {
  const qc = useQueryClient();
  const [scaleMap, setScaleMap] = useState<Record<string, { factor: string; notes: string }>>({});
  const [scaleSavedMsg, setScaleSavedMsg] = useState("");
  const [editingProg, setEditingProg] = useState<{
    id?: string | null;
    code: string;
    name: string;
    synthesizer_id: string;
    target_scale_code: string;
    consumption_factor: string;
    rule_overrides: Record<string, string>;
    notes: string;
  } | null>(null);

  useEffect(() => {
    if (!profiles?.scaleFactors) return;
    const next: Record<string, { factor: string; notes: string }> = {};
    for (const sf of profiles.scaleFactors) {
      next[sf.scale_code] = {
        factor: String(sf.factor ?? 1),
        notes: sf.notes ?? "",
      };
    }
    setScaleMap(next);
  }, [profiles?.scaleFactors]);

  const saveScales = useMutation({
    mutationFn: () => {
      const factors = (profiles?.scaleFactors ?? []).map((sf) => ({
        scale_code: sf.scale_code,
        factor: Number(scaleMap[sf.scale_code]?.factor || sf.factor || 1),
        notes: scaleMap[sf.scale_code]?.notes || sf.notes || null,
      }));
      return api("/api/factory/oligo/reagent-rules/profiles", {
        method: "POST",
        json: { action: "save_scale_factors", factors },
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["factory", "oligo-norm-profiles"] });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-batch-candidates"] });
      setScaleSavedMsg("Đã lưu hệ số tiêu hao theo Thang tổng hợp (Scale).");
    },
  });

  const saveProg = useMutation({
    mutationFn: () => {
      if (!editingProg) throw new Error("Chưa có dữ liệu chương trình");
      const cleanOverrides: Record<string, number> = {};
      for (const [role, raw] of Object.entries(editingProg.rule_overrides)) {
        if (raw && raw.trim() !== "" && !Number.isNaN(Number(raw))) {
          cleanOverrides[role] = Number(raw);
        }
      }
      return api("/api/factory/oligo/reagent-rules/profiles", {
        method: "POST",
        json: {
          action: "save_program",
          id: editingProg.id || null,
          code: editingProg.code,
          name: editingProg.name,
          synthesizer_id: editingProg.synthesizer_id || null,
          target_scale_code: editingProg.target_scale_code || null,
          consumption_factor: Number(editingProg.consumption_factor || 1),
          rule_overrides: cleanOverrides,
          notes: editingProg.notes || null,
        },
      });
    },
    onSuccess: () => {
      setEditingProg(null);
      qc.invalidateQueries({ queryKey: ["factory", "oligo-norm-profiles"] });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-batch-candidates"] });
    },
  });

  const deleteProg = useMutation({
    mutationFn: (id: string) =>
      api("/api/factory/oligo/reagent-rules/profiles", {
        method: "POST",
        json: { action: "delete_program", id },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["factory", "oligo-norm-profiles"] });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-batch-candidates"] });
    },
  });

  const sampleDaQty = rules.find((r) => r.role === "dA")?.qty ?? 0.55;
  const sampleAcnQty = rules.find((r) => r.role === "ACN")?.qty ?? 4.0;

  return (
    <div className="flex flex-col gap-4">
      {/* Phần 1: Hệ số tiêu hao theo Thang tổng hợp (Scale 100 / 200 / 500 / 1000 nmol) */}
      <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
              1️⃣ HỆ SỐ TIÊU HAO THEO THANG TỔNG HỢP (SCALE MULTIPLIER: 100 / 200 / 500 / 1000 nmol)
            </div>
            <p className="text-[11px] text-slate-500">
              Khi xếp trình tự có thang lớn (VD: <b>500 nmol</b> hoặc <b>1000 nmol / 1 µmol</b>) vào cột máy, lượng hóa chất giữ chỗ trên mỗi chu kỳ / mỗi lần ghép của cột đó sẽ tự động nhân với hệ số của thang tương ứng.
            </p>
          </div>
          {canManage && (
            <div className="flex items-center gap-2">
              {scaleSavedMsg && <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">✓ {scaleSavedMsg}</span>}
              <Button onClick={() => saveScales.mutate()} disabled={saveScales.isPending}>
                {saveScales.isPending ? "Đang lưu..." : "💾 Lưu hệ số Thang (Scale)"}
              </Button>
            </div>
          )}
        </div>

        <ErrorNote error={saveScales.error} />

        <Table head={["Mã thang (Scale)", "Tên hiển thị", "Cỡ tổng hợp (nmol)", "Hệ số nhân tiêu hao", "Ví dụ quy đổi Amidite dA / lần ghép", "Ví dụ quy đổi ACN / chu kỳ", "Ghi chú vận hành"]}>
          {(profiles?.scaleFactors ?? []).map((sf) => {
            const curFactor = Number(scaleMap[sf.scale_code]?.factor ?? sf.factor ?? 1);
            return (
              <tr key={sf.scale_code} className={curFactor > 1 ? "bg-amber-50/40 dark:bg-amber-950/20" : ""}>
                <td className="py-1.5 pr-3 font-mono text-xs font-bold">{sf.scale_code}</td>
                <td className="py-1.5 pr-3 text-xs font-semibold">{sf.label}</td>
                <td className="py-1.5 pr-3 text-xs font-mono">{sf.synth_nmol} nmol</td>
                <td className="py-1.5 pr-3 text-xs">
                  {canManage ? (
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        step="0.05"
                        min="0.1"
                        max="50"
                        className={`${inputClass} w-24 font-mono font-bold`}
                        value={scaleMap[sf.scale_code]?.factor ?? String(sf.factor)}
                        onChange={(e) =>
                          setScaleMap((prev) => ({
                            ...prev,
                            [sf.scale_code]: { factor: e.target.value, notes: prev[sf.scale_code]?.notes ?? sf.notes ?? "" },
                          }))
                        }
                      />
                      <span className="text-xs font-bold text-slate-500">× chuẩn</span>
                    </div>
                  ) : (
                    <span className="font-mono font-bold">{curFactor}×</span>
                  )}
                </td>
                <td className="py-1.5 pr-3 text-xs font-mono text-sky-700 dark:text-sky-300">
                  {(Math.round(sampleDaQty * curFactor * 1000) / 1000).toLocaleString("vi-VN")} mL
                </td>
                <td className="py-1.5 pr-3 text-xs font-mono text-sky-700 dark:text-sky-300">
                  {(Math.round(sampleAcnQty * curFactor * 1000) / 1000).toLocaleString("vi-VN")} mL
                </td>
                <td className="py-1.5 pr-3 text-xs">
                  {canManage ? (
                    <input
                      type="text"
                      className={`${inputClass} w-full min-w-[220px]`}
                      value={scaleMap[sf.scale_code]?.notes ?? sf.notes ?? ""}
                      onChange={(e) =>
                        setScaleMap((prev) => ({
                          ...prev,
                          [sf.scale_code]: { factor: prev[sf.scale_code]?.factor ?? String(sf.factor), notes: e.target.value },
                        }))
                      }
                      placeholder="Ghi chú chương trình bơm theo thang..."
                    />
                  ) : (
                    <span className="text-slate-500">{sf.notes || "—"}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </Table>
      </div>

      {/* Phần 2: Danh mục Chương trình chạy máy tổng hợp (Synthesis Programs) */}
      <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
              2️⃣ DANH MỤC CHƯƠNG TRÌNH CHẠY MÁY TỔNG HỢP (SYNTHESIS PROGRAMS)
            </div>
            <p className="text-[11px] text-slate-500">
              Khai báo các chương trình chạy máy (VD: chương trình chuẩn 100–200 nmol, chương trình Double-Coupling / High-Volume cho 500 &amp; 1000 nmol). Mỗi chương trình có thể đặt <b>hệ số nhân thêm</b> hoặc <b>định mức mL riêng cho từng hóa chất</b>.
            </p>
          </div>
          {canManage && !editingProg && (
            <Button
              onClick={() =>
                setEditingProg({
                  id: null,
                  code: "",
                  name: "",
                  synthesizer_id: "",
                  target_scale_code: "",
                  consumption_factor: "1.0",
                  rule_overrides: {},
                  notes: "",
                })
              }
            >
              + Thêm chương trình chạy máy
            </Button>
          )}
        </div>

        {editingProg && (
          <form
            className="p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              saveProg.mutate();
            }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-sky-800 dark:text-sky-300">
                {editingProg.id ? `✏️ Chỉnh sửa chương trình: ${editingProg.code}` : "➕ Thêm Chương trình chạy máy tổng hợp mới"}
              </span>
              <Button type="button" variant="ghost" onClick={() => setEditingProg(null)}>
                Đóng
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end">
              <Field label="Mã chương trình *">
                <input
                  className={`${inputClass} font-mono uppercase`}
                  placeholder="VD: HIGH-500NM-COL"
                  value={editingProg.code}
                  onChange={(e) => setEditingProg({ ...editingProg, code: e.target.value })}
                  required
                />
              </Field>
              <Field label="Tên chương trình *">
                <input
                  className={inputClass}
                  placeholder="VD: Chương trình High-Load 500 nmol"
                  value={editingProg.name}
                  onChange={(e) => setEditingProg({ ...editingProg, name: e.target.value })}
                  required
                />
              </Field>
              <Field label="Áp dụng cho Máy tổng hợp">
                <select
                  className={inputClass}
                  value={editingProg.synthesizer_id}
                  onChange={(e) => setEditingProg({ ...editingProg, synthesizer_id: e.target.value })}
                >
                  <option value="">🌐 Dùng chung mọi máy tổng hợp</option>
                  {assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Thang (Scale) khuyến nghị">
                <select
                  className={inputClass}
                  value={editingProg.target_scale_code}
                  onChange={(e) => setEditingProg({ ...editingProg, target_scale_code: e.target.value })}
                >
                  <option value="">— Mọi thang —</option>
                  {(profiles?.scaleFactors ?? []).map((sf) => (
                    <option key={sf.scale_code} value={sf.scale_code}>
                      {sf.scale_code} ({sf.label})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Hệ số nhân thêm của chương trình">
                <input
                  type="number"
                  step="0.05"
                  min="0.1"
                  max="20"
                  className={`${inputClass} font-mono font-bold`}
                  value={editingProg.consumption_factor}
                  onChange={(e) => setEditingProg({ ...editingProg, consumption_factor: e.target.value })}
                  required
                />
              </Field>
            </div>

            <div>
              <div className="text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                Định mức riêng của chương trình cho từng hóa chất (Tùy chọn — bỏ trống nếu dùng định mức máy / chuẩn nhân hệ số):
              </div>
              <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {rules.map((r) => (
                  <div key={r.role} className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-mono font-bold text-sky-700 dark:text-sky-400">{r.role}</span>
                      <span className="text-slate-400">Chuẩn: {r.qty} {r.uom}</span>
                    </div>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      placeholder={`Mặc định (${r.qty})`}
                      className={`${inputClass} text-xs font-mono`}
                      value={editingProg.rule_overrides[r.role] ?? ""}
                      onChange={(e) =>
                        setEditingProg({
                          ...editingProg,
                          rule_overrides: { ...editingProg.rule_overrides, [r.role]: e.target.value },
                        })
                      }
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                className={`${inputClass} flex-1 min-w-[240px]`}
                placeholder="Ghi chú thông số bơm / thời gian coupling của chương trình..."
                value={editingProg.notes}
                onChange={(e) => setEditingProg({ ...editingProg, notes: e.target.value })}
              />
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" onClick={() => setEditingProg(null)}>
                  Hủy
                </Button>
                <Button type="submit" disabled={saveProg.isPending}>
                  {saveProg.isPending ? "Đang lưu..." : "💾 Lưu chương trình"}
                </Button>
              </div>
            </div>
            <ErrorNote error={saveProg.error} />
          </form>
        )}

        <Table head={["Mã chương trình", "Tên chương trình chạy máy", "Máy áp dụng", "Thang khuyến nghị", "Hệ số chương trình", "Định mức hóa chất ghi đè riêng", "Thao tác"]}>
          {(profiles?.programs ?? []).map((p) => {
            const ovEntries = Object.entries(p.rule_overrides ?? {});
            return (
              <tr key={p.id}>
                <td className="py-1.5 pr-3 font-mono text-xs font-bold text-sky-700 dark:text-sky-400">{p.code}</td>
                <td className="py-1.5 pr-3 text-xs font-medium">
                  <div>{p.name}</div>
                  {p.notes && <div className="text-[11px] text-slate-400">{p.notes}</div>}
                </td>
                <td className="py-1.5 pr-3 text-xs">
                  {p.synthesizer_code ? `${p.synthesizer_code} · ${p.synthesizer_name}` : "🌐 Mọi máy"}
                </td>
                <td className="py-1.5 pr-3 text-xs font-mono">{p.target_scale_code || "Mọi thang"}</td>
                <td className="py-1.5 pr-3 text-xs font-mono font-bold">{p.consumption_factor}×</td>
                <td className="py-1.5 pr-3 text-xs">
                  {ovEntries.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {ovEntries.map(([k, v]) => (
                        <span key={k} className="px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-950 text-sky-800 dark:text-sky-300 font-mono text-[10px]">
                          {k}: {v}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-slate-400">Theo định mức máy / chuẩn × hệ số thang</span>
                  )}
                </td>
                <td className="py-1.5 pr-3 text-right whitespace-nowrap">
                  {canManage && (
                    <div className="inline-flex items-center gap-1">
                      <Button
                        variant="ghost"
                        onClick={() => {
                          const strOverrides: Record<string, string> = {};
                          for (const [k, v] of Object.entries(p.rule_overrides ?? {})) {
                            strOverrides[k] = String(v);
                          }
                          setEditingProg({
                            id: p.id,
                            code: p.code,
                            name: p.name,
                            synthesizer_id: p.synthesizer_id ?? "",
                            target_scale_code: p.target_scale_code ?? "",
                            consumption_factor: String(p.consumption_factor ?? 1),
                            rule_overrides: strOverrides,
                            notes: p.notes ?? "",
                          });
                        }}
                      >
                        Sửa
                      </Button>
                      <Button
                        variant="ghost"
                        className="text-rose-600"
                        onClick={() => {
                          if (window.confirm(`Xóa chương trình chạy máy ${p.code}?`)) {
                            deleteProg.mutate(p.id);
                          }
                        }}
                      >
                        Xóa
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </Table>
      </div>
    </div>
  );
}

/** Synthesizers of the Oligo department and the consumption rules (OligoFlow model) that size reservations. */
export function EquipmentView({
  canManageAssets, canManageRules, canManageCatalog, canOperate, section = "all",
}: { canManageAssets: boolean; canManageRules: boolean; canManageCatalog: boolean; canOperate: boolean; section?: "all" | "machines" | "rules" }) {
  const [portsOf, setPortsOf] = useState<string | null>(null);
  const [editingSynth, setEditingSynth] = useState<Asset | null>(null);
  const [showAddSynth, setShowAddSynth] = useState(false);
  const [showAddRule, setShowAddRule] = useState(false);
  const [ruleTab, setRuleTab] = useState<"base" | "by_machine" | "by_program_scale">("base");
  const qc = useQueryClient();
  const deleteSynth = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api(`/api/factory/assets/${id}`, { method: "DELETE", json: { reason } }),
    onSuccess: () => {
      setEditingSynth(null);
      qc.invalidateQueries({ queryKey: ["factory", "assets"] });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-batch-candidates"] });
    },
  });
  const mods = useQuery({ queryKey: ["factory", "oligo-catalog"], queryFn: () => api<Mod[]>("/api/factory/oligo/modifications") });
  const modItems = useQuery({
    queryKey: ["factory", "items-by-id", mods.data?.map((m) => m.amidite_item_id).filter(Boolean).join(",")],
    enabled: !!mods.data,
    queryFn: () => api<{ rows: ItemOpt[] }>("/api/factory/master/items?page_size=2000"),
  });
  const itemLabel = (id: string | null) => {
    const i = id ? modItems.data?.rows.find((x) => x.id === id) : undefined;
    return i ? `${i.code} · ${i.name}` : undefined;
  };
  const assets = useQuery({
    queryKey: ["factory", "assets", "SYNTHESIZER", "P-OLIGO"],
    queryFn: () => api<Asset[]>("/api/factory/assets?type=SYNTHESIZER&dept=P-OLIGO"),
  });
  const rules = useQuery({ queryKey: ["factory", "oligo-reagent-rules"], queryFn: () => api<Rule[]>("/api/factory/oligo/reagent-rules") });
  const normProfiles = useQuery({
    queryKey: ["factory", "oligo-norm-profiles"],
    enabled: section !== "machines",
    queryFn: () => api<NormProfilesResponse>("/api/factory/oligo/reagent-rules/profiles"),
  });
  return (
    <div className="flex flex-col gap-3">
      {section !== "rules" && (
      <Card
        title="Máy tổng hợp Oligo (dạng cột CPG)"
        actions={
          canManageAssets && !showAddSynth && (
            <Button onClick={() => { setShowAddSynth(true); setEditingSynth(null); }}>
              + Khai báo Máy tổng hợp mới
            </Button>
          )
        }
      >
        {canManageAssets && showAddSynth && (
          <NewSynthesizer onClose={() => setShowAddSynth(false)} />
        )}
        <ErrorNote error={assets.error ?? deleteSynth.error} />
        {assets.data?.length === 0 && <Empty>Chưa khai báo máy tổng hợp.</Empty>}
        {assets.data && assets.data.length > 0 && (
          <Table head={["Mã máy", "Tên máy tổng hợp", "Phòng", "Model / Serial", "Số cột CPG", "Thang hỗ trợ", "Hạn hiệu chuẩn", "Trạng thái", "Thao tác"]}>
            {assets.data.map((a) => {
              const isRowEditing = canManageAssets && editingSynth?.id === a.id;
              const isPortsOpen = portsOf === a.id;
              return (
                <React.Fragment key={a.id}>
                  <tr className={isRowEditing || isPortsOpen ? "bg-amber-50/70 dark:bg-amber-950/30" : ""}>
                    <td className="py-1.5 pr-3 font-mono font-bold text-xs">{a.code}</td>
                    <td className="py-1.5 pr-3 font-medium">{a.name}</td>
                    <td className="py-1.5 pr-3 text-xs">{a.owner_name}</td>
                    <td className="py-1.5 pr-3 text-xs">{[a.model, a.serial_no].filter(Boolean).join(" / ") || "—"}</td>
                    <td className="py-1.5 pr-3 text-right font-mono font-bold">{a.column_positions} cột</td>
                    <td className="py-1.5 pr-3 text-xs">{a.supported_scales?.length ? a.supported_scales.join(", ") : "Mọi thang"}</td>
                    <td className="py-1.5 pr-3 text-xs">{fmtDate(a.next_calibration_due)}</td>
                    <td className="py-1.5 pr-3 text-xs">
                      <span className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${a.status === "IN_SERVICE" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300" : "bg-amber-100 text-amber-800"}`}>
                        {ASSET_STATUS[a.status] ?? a.status}
                      </span>
                    </td>
                    <td className="py-1.5 pr-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        {canManageAssets && (
                          <>
                            <Button
                              variant={isRowEditing ? "primary" : "ghost"}
                              onClick={() => {
                                setEditingSynth(isRowEditing ? null : a);
                                setShowAddSynth(false);
                              }}
                            >
                              {isRowEditing ? "Đóng sửa" : "✏️ Sửa / Cài đặt"}
                            </Button>
                            <Button
                              variant="ghost"
                              className="text-rose-600 dark:text-rose-400"
                              disabled={deleteSynth.isPending}
                              onClick={() => {
                                const reason = window.prompt(`Nhập lý do xóa máy ${a.code} (${a.name}):`, "Khai báo nhầm / loại bỏ thiết bị chưa phát sinh lô");
                                if (reason && reason.trim().length >= 3) {
                                  deleteSynth.mutate({ id: a.id, reason: reason.trim() });
                                }
                              }}
                            >
                              🗑️ Xóa
                            </Button>
                          </>
                        )}
                        <Button
                          variant={isPortsOpen ? "primary" : "ghost"}
                          onClick={() => setPortsOf(isPortsOpen ? null : a.id)}
                        >
                          {isPortsOpen ? "Đóng cổng HC" : "🧪 Cổng hóa chất"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                  {isRowEditing && (
                    <tr className="bg-amber-50/30 dark:bg-amber-950/20">
                      <td colSpan={9} className="p-2.5 border-b-2 border-amber-300 dark:border-amber-700">
                        <EditSynthesizerPanel key={a.id} asset={a} onClose={() => setEditingSynth(null)} />
                      </td>
                    </tr>
                  )}
                  {isPortsOpen && (
                    <tr className="bg-sky-50/30 dark:bg-sky-950/20">
                      <td colSpan={9} className="p-2.5 border-b-2 border-sky-300 dark:border-sky-700">
                        <SynthPortsPanel
                          key={a.id}
                          synthId={a.id}
                          canConfigure={canManageAssets || canManageRules || canOperate}
                          canOperate={canOperate}
                          onClose={() => setPortsOf(null)}
                        />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </Table>
        )}
      </Card>
      )}
      {section !== "machines" && (
      <>
      <Card
        title="Định mức hóa chất tổng hợp (Chuẩn chung · Theo Máy tổng hợp · Theo Chương trình & Thang Scale)"
        actions={
          canManageRules && ruleTab === "base" ? (
            <Button variant="ghost" onClick={() => setShowAddRule((v) => !v)}>
              {showAddRule ? "Đóng form" : "+ Thêm vai trò định mức"}
            </Button>
          ) : null
        }
      >
        <div className="flex flex-wrap items-center gap-1.5 mb-3 p-1 rounded-xl bg-slate-100/80 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
          <button
            type="button"
            onClick={() => setRuleTab("base")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              ruleTab === "base"
                ? "bg-sky-700 text-white shadow-sm"
                : "text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700"
            }`}
          >
            🌐 1. Định mức cơ sở (Chuẩn chung &amp; Gắn mã kho)
          </button>
          <button
            type="button"
            onClick={() => setRuleTab("by_machine")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              ruleTab === "by_machine"
                ? "bg-sky-700 text-white shadow-sm"
                : "text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700"
            }`}
          >
            🖥️ 2. Định mức riêng theo từng Máy tổng hợp
            {(normProfiles.data?.synthOverrides?.length ?? 0) > 0 && (
              <span className="ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] bg-amber-400/20 text-amber-200 border border-amber-400/40">
                {new Set(normProfiles.data?.synthOverrides.map((x) => x.synthesizer_id)).size} máy
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setRuleTab("by_program_scale")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              ruleTab === "by_program_scale"
                ? "bg-sky-700 text-white shadow-sm"
                : "text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700"
            }`}
          >
            ⚙️ 3. Chương trình chạy máy &amp; Hệ số Thang (Scale 100 / 200 / 500 / 1000 nmol)
          </button>
        </div>

        {ruleTab === "base" && (
          <>
            <p className="text-[11px] text-slate-500 mb-2">
              Định mức chuẩn cơ sở dùng làm gốc và để gắn mã hàng kho NVL cho từng vai trò hóa chất. Khi lập mẻ trên máy cụ thể hoặc chạy thang lớn (500 / 1000 nmol), hệ thống tự động kết hợp định mức riêng của Máy + Chương trình chạy máy + Hệ số Thang tổng hợp để giữ chỗ chính xác; lượng thực tế nhập khi kết thúc mẻ.
            </p>
            {canManageRules && showAddRule && <NewRule />}
            <ErrorNote error={rules.error} />
            {rules.data && (
              <Table head={["Vai trò", "Tên hiển thị", "Định mức cơ sở (Thang chuẩn)", "Mã hàng kho", ""]}>
                {rules.data.map((r) => <RuleRow key={r.role} r={r} canManage={canManageRules} />)}
              </Table>
            )}
          </>
        )}

        {ruleTab === "by_machine" && rules.data && (
          <MachineNormOverridesPanel
            assets={assets.data ?? []}
            rules={rules.data}
            profiles={normProfiles.data}
            canManage={canManageRules}
          />
        )}

        {ruleTab === "by_program_scale" && rules.data && (
          <ScaleAndProgramNormsPanel
            assets={assets.data ?? []}
            rules={rules.data}
            profiles={normProfiles.data}
            canManage={canManageRules}
          />
        )}
      </Card>
      <Card title="Amidite của modification">
        <p className="text-[11px] text-slate-500 mb-2">Modification gắn mã hàng riêng được giữ chỗ / xuất đúng mã đó; chưa gắn thì tính theo vai trò MOD_DEFAULT (dye nội phân tử theo ALKYL).</p>
        <ErrorNote error={mods.error} />
        {mods.data && (
          <Table head={["Mã", "Tên", "Mã hàng amidite", ""]}>
            {mods.data.filter((m) => m.kind !== "BASE" && m.status === "ACTIVE").map((m) => <AmiditeRow key={m.id} m={m} label={itemLabel(m.amidite_item_id)} canManage={canManageCatalog} />)}
          </Table>
        )}
      </Card>
      </>
      )}
    </div>
  );
}
