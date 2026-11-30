"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, fmtDate, fmtQty } from "../api";
import { Button, Empty, ErrorNote, Field, inputClass, Table } from "../ui";
import { SynthPortsPanel } from "./SynthPortsPanel";
import { CollapsibleSequenceText } from "./CollapsibleOligoSeq";
import { PURIFICATION, useOligoUnits } from "./shared";

interface Candidates {
  sequences: {
    id: string;
    code: string;
    name: string;
    normalized_sequence: string;
    base_count: number;
    scale_code: string;
    purification: string;
    product_type?: string;
    oligo_role?: string;
    target_pathogen?: string | null;
    order_id?: string | null;
    order_code: string | null;
    customer_label?: string | null;
    internal_order_code?: string | null;
    kd_po_code?: string | null;
    due_date: string | null;
  }[];
  synthesizers: { id: string; code: string; name: string; status: string; next_calibration_due: string | null; column_positions: number; supported_scales: string[] }[];
  column_lots: { id: string; code: string; expiry_date: string | null; item_code: string; item_name: string; available: number }[];
  programs?: {
    id: string;
    code: string;
    name: string;
    synthesizer_id: string | null;
    synthesizer_code?: string | null;
    target_scale_code: string | null;
    consumption_factor: number;
    rule_overrides?: Record<string, number>;
    notes?: string | null;
  }[];
  scale_factors?: {
    scale_code: string;
    label: string;
    synth_nmol: number;
    factor: number;
  }[];
  synth_overrides?: {
    synthesizer_id: string;
    role: string;
    qty: number;
  }[];
}

/**
 * Plans a batch: pick a synthesizer, tick pending sequences (positions follow the tick order) and a CPG column lot.
 * The server re-checks everything (scale, positions, calibration, stock) and reserves reagents on save.
 */
export function BatchPlanForm({ onCreated, onClose }: { onCreated: (id: string) => void; onClose?: () => void }) {
  const qc = useQueryClient();
  const units = useOligoUnits("oligo.batch.manage");
  const [unitId, setUnitId] = useState("");
  const unit = unitId || (units.data?.length ? units.data[0].id : "");
  const cand = useQuery({
    queryKey: ["factory", "oligo-batch-candidates", unit],
    enabled: !!unit,
    queryFn: () => api<Candidates>(`/api/factory/oligo/batch-candidates?org_unit_id=${unit}`),
  });
  const [synthId, setSynthId] = useState("");
  const [lotId, setLotId] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [posNoBySeq, setPosNoBySeq] = useState<Record<string, number>>({});
  const [lotBySeq, setLotBySeq] = useState<Record<string, string>>({});
  const [program, setProgram] = useState("");
  const [allowAdjacentContam, setAllowAdjacentContam] = useState(false);
  const [showPortsConfig, setShowPortsConfig] = useState(false);

  // Bộ lọc trình tự theo Đơn hàng, Vai trò, Thang tổng hợp & Từ khóa
  const [orderFilter, setOrderFilter] = useState("ALL");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [scaleFilter, setScaleFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  // Auto-select first usable synthesizer and CPG column lot when candidates arrive
  useEffect(() => {
    if (!cand.data) return;
    if (!synthId) {
      const firstSynth = cand.data.synthesizers.find((s) => s.status === "IN_SERVICE") ?? cand.data.synthesizers[0];
      if (firstSynth) setSynthId(firstSynth.id);
    }
    if (!lotId && cand.data.column_lots.length > 0) {
      setLotId(cand.data.column_lots[0].id);
    }
  }, [cand.data, synthId, lotId]);

  const synth = cand.data?.synthesizers.find((s) => s.id === synthId);
  const fits = (scale: string) => !synth || !synth.supported_scales.length || synth.supported_scales.includes(scale);
  const full = !!synth && picked.length >= synth.column_positions;
  const allSequences = useMemo(() => cand.data?.sequences ?? [], [cand.data]);

  const availablePrograms = useMemo(() => {
    const list = cand.data?.programs ?? [];
    return list.filter((p) => !p.synthesizer_id || p.synthesizer_id === synthId);
  }, [cand.data?.programs, synthId]);

  const pickedSequences = useMemo(
    () => allSequences.filter((s) => picked.includes(s.id)),
    [allSequences, picked]
  );

  // Tự động gợi ý chương trình chạy máy phù hợp với Thang tổng hợp lớn nhất trong các trình tự đã chọn
  useEffect(() => {
    if (!availablePrograms.length) return;
    const isStandardCode = !program || availablePrograms.some((p) => p.code === program);
    if (!isStandardCode) return;

    const scalesInBatch = new Set(pickedSequences.map((s) => s.scale_code));
    let targetProg = availablePrograms.find((p) => p.synthesizer_id === synthId && p.target_scale_code && scalesInBatch.has(p.target_scale_code));
    if (!targetProg) {
      if (scalesInBatch.has("1UMOL")) {
        targetProg = availablePrograms.find((p) => p.target_scale_code === "1UMOL" || p.code.includes("1000"));
      } else if (scalesInBatch.has("500NMOL") || scalesInBatch.has("OD50-100")) {
        targetProg = availablePrograms.find((p) => p.target_scale_code === "500NMOL" || p.code.includes("500"));
      } else if (pickedSequences.length > 0 || !program) {
        targetProg = availablePrograms.find((p) => p.target_scale_code === "200NMOL" || p.code.includes("100-200")) ?? availablePrograms[0];
      }
    }
    if (targetProg && targetProg.code !== program) {
      setProgram(targetProg.code);
    }
  }, [pickedSequences, availablePrograms, synthId]);

  const scaleFactorByCode = useMemo(() => {
    const map: Record<string, number> = {};
    for (const sf of cand.data?.scale_factors ?? []) {
      map[sf.scale_code] = sf.factor;
    }
    return map;
  }, [cand.data?.scale_factors]);

  const synthCustomRuleCount = useMemo(
    () => (cand.data?.synth_overrides ?? []).filter((x) => x.synthesizer_id === synthId).length,
    [cand.data?.synth_overrides, synthId]
  );

  const activeProgramObj = useMemo(
    () => availablePrograms.find((p) => p.code.toUpperCase() === program.trim().toUpperCase()),
    [availablePrograms, program]
  );

  // Danh sách các Đơn Oligo đang có trình tự chờ tổng hợp
  const orderGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        order_code: string;
        customer_label: string | null;
        kd_po_code: string | null;
        internal_order_code: string | null;
        due_date: string | null;
        count: number;
      }
    >();
    for (const s of allSequences) {
      const key = s.order_code ?? "__POOL__";
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, {
          key,
          order_code: s.order_code ?? "Trình tự gộp",
          customer_label: s.customer_label ?? null,
          kd_po_code: s.kd_po_code ?? null,
          internal_order_code: s.internal_order_code ?? null,
          due_date: s.due_date ?? null,
          count: 1,
        });
      }
    }
    return Array.from(map.values());
  }, [allSequences]);

  const availableScales = useMemo(
    () => Array.from(new Set(allSequences.map((s) => s.scale_code))).filter(Boolean),
    [allSequences]
  );

  // Danh sách trình tự sau khi lọc theo Đơn hàng / Vai trò / Thang / Tìm kiếm
  const visible = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allSequences.filter((s) => {
      if (orderFilter !== "ALL") {
        const key = s.order_code ?? "__POOL__";
        if (key !== orderFilter) return false;
      }
      if (roleFilter === "PRIMER_PROBE") {
        const isAmp =
          s.product_type === "AMPLICON_LINEAR" ||
          s.product_type === "AMPLICON_PLASMID" ||
          s.oligo_role === "POSITIVE_CONTROL" ||
          s.oligo_role === "TEMPLATE";
        if (isAmp) return false;
      } else if (roleFilter === "AMPLICON") {
        const isAmp =
          s.product_type === "AMPLICON_LINEAR" ||
          s.product_type === "AMPLICON_PLASMID" ||
          s.oligo_role === "POSITIVE_CONTROL" ||
          s.oligo_role === "TEMPLATE";
        if (!isAmp) return false;
      }
      if (scaleFilter !== "ALL" && s.scale_code !== scaleFilter) return false;
      if (q) {
        const hay = `${s.code} ${s.name ?? ""} ${s.order_code ?? ""} ${s.kd_po_code ?? ""} ${s.internal_order_code ?? ""} ${s.target_pathogen ?? ""} ${s.normalized_sequence}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allSequences, orderFilter, roleFilter, scaleFilter, searchQuery]);

  const maxCols = synth?.column_positions ?? 12;

  const resolvePosNo = (id: string, idxFallback: number): number => {
    const explicit = posNoBySeq[id];
    if (explicit && explicit >= 1 && explicit <= maxCols) return explicit;
    return idxFallback + 1;
  };

  const assignSequenceToPos = (seqId: string, targetPos: number | null) => {
    if (!targetPos || targetPos < 1) {
      setPicked((prev) => prev.filter((x) => x !== seqId));
      setPosNoBySeq((prev) => {
        const next = { ...prev };
        delete next[seqId];
        return next;
      });
      return;
    }
    setPicked((prev) => {
      const alreadyIn = prev.includes(seqId);
      const nextPicked = alreadyIn ? prev : prev.length >= maxCols ? prev : [...prev, seqId];
      if (!nextPicked.includes(seqId)) return prev;
      setPosNoBySeq((prevMap) => {
        const nextMap: Record<string, number> = { ...prevMap };
        // Ensure every currently picked sequence has an explicit position number
        const used = new Set<number>();
        for (const id of nextPicked) {
          if (id !== seqId && nextMap[id] && nextMap[id] >= 1 && nextMap[id] <= maxCols) {
            used.add(nextMap[id]);
          }
        }
        for (const id of nextPicked) {
          if (id !== seqId && (!nextMap[id] || nextMap[id] < 1 || nextMap[id] > maxCols)) {
            for (let c = 1; c <= maxCols; c++) {
              if (!used.has(c)) {
                nextMap[id] = c;
                used.add(c);
                break;
              }
            }
          }
        }
        const oldPos = nextMap[seqId];
        const holderId = nextPicked.find((id) => id !== seqId && nextMap[id] === targetPos);
        if (holderId) {
          if (oldPos && oldPos >= 1 && oldPos <= maxCols) {
            nextMap[holderId] = oldPos;
          } else {
            for (let c = 1; c <= maxCols; c++) {
              if (c !== targetPos && !Object.entries(nextMap).some(([k, v]) => k !== holderId && k !== seqId && v === c)) {
                nextMap[holderId] = c;
                break;
              }
            }
          }
        }
        nextMap[seqId] = targetPos;
        return nextMap;
      });
      return nextPicked;
    });
  };

  const plan = useMutation({
    mutationFn: () => {
      const orderedPicked = [...picked]
        .map((id, idx) => ({
          sequence_id: id,
          position_no: resolvePosNo(id, idx),
          column_lot_id: lotBySeq[id] || lotId,
        }))
        .sort((a, b) => a.position_no - b.position_no);
      return api<{ id: string }>("/api/factory/oligo/batches", {
        method: "POST",
        idempotent: true,
        json: {
          org_unit_id: unit,
          synthesizer_id: synthId,
          program_name: program || null,
          allow_adjacent_contamination: allowAdjacentContam,
          contamination_override_reason: allowAdjacentContam
            ? "Xác nhận xếp chung mẻ có kiểm soát nhiễm chéo cột theo phê duyệt kỹ thuật"
            : null,
          positions: orderedPicked,
        },
      });
    },
    onSuccess: (b) => {
      setPicked([]);
      setPosNoBySeq({});
      setLotBySeq({});
      qc.invalidateQueries({ queryKey: ["factory", "oligo-batches"] });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-batch-candidates"] });
      qc.invalidateQueries({ queryKey: ["factory", "oligo-orders"] });
      onCreated(b.id);
    },
  });
  const toggle = (id: string) => {
    if (picked.includes(id)) {
      assignSequenceToPos(id, null);
    } else if (!full) {
      const used = new Set(picked.map((pid, idx) => resolvePosNo(pid, idx)));
      let nextFree = 1;
      for (let c = 1; c <= maxCols; c++) {
        if (!used.has(c)) {
          nextFree = c;
          break;
        }
      }
      assignSequenceToPos(id, nextFree);
    }
  };
  const selectAllFitting = () => {
    if (!synth) return;
    const fittingIds = visible.filter((s) => fits(s.scale_code)).map((s) => s.id).slice(0, synth.column_positions);
    const nextMap: Record<string, number> = {};
    fittingIds.forEach((id, idx) => {
      nextMap[id] = idx + 1;
    });
    setPicked(fittingIds);
    setPosNoBySeq(nextMap);
  };

  if (units.data && !units.data.length) return <Empty>Bạn chưa có quyền lập mẻ tổng hợp ở phòng Oligo nào.</Empty>;
  return (
    <div className="flex flex-col gap-2.5 mb-3 p-3 rounded-xl bg-slate-50/90 dark:bg-slate-950/60 border border-sky-200 dark:border-sky-900/60">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-extrabold text-sky-700 dark:text-sky-400">🧪 LẬP MẺ TỔNG HỢP OLIGO</span>
          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-100 dark:bg-sky-950 text-sky-800 dark:text-sky-300">
            {allSequences.length > 0
              ? `${allSequences.length} trình tự chờ tổng hợp • Đã xếp ${picked.length}${synth ? `/${synth.column_positions}` : ""} cột`
              : "0 trình tự chờ tổng hợp"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {visible.length > 0 && synth && (
            <>
              <Button
                variant="ghost"
                onClick={selectAllFitting}
                title="Tự động xếp các trình tự phù hợp đang hiển thị trong bộ lọc vào các vị trí cột trống của máy"
              >
                ⚡ Chọn nhanh {orderFilter !== "ALL" ? `đơn ${orderFilter}` : "theo bộ lọc"} ({Math.min(visible.filter((s) => fits(s.scale_code)).length, synth.column_positions)} cột)
              </Button>
              {picked.length > 0 && <Button variant="ghost" onClick={() => setPicked([])}>Bỏ chọn ({picked.length})</Button>}
            </>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="px-2 py-1 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
              title="Thu gọn khung lập mẻ"
            >
              ✕ Thu gọn
            </button>
          )}
        </div>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-12 items-start">
        {(units.data?.length ?? 0) > 1 && (
          <div className="lg:col-span-2">
            <Field label="Phòng Oligo">
              <select className={inputClass} value={unit} onChange={(e) => { setUnitId(e.target.value); setSynthId(""); setLotId(""); setPicked([]); }}>
                {units.data?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </Field>
          </div>
        )}
        <div className={(units.data?.length ?? 0) > 1 ? "lg:col-span-4" : "lg:col-span-5"}>
          <Field label="1. Máy tổng hợp (dạng cột) *">
            <div className="flex items-center gap-1.5">
              <select className={`${inputClass} flex-1 min-w-0`} value={synthId} onChange={(e) => { setSynthId(e.target.value); setPicked([]); }}>
                <option value="">— Chọn máy tổng hợp —</option>
                {cand.data?.synthesizers.map((s) => (
                  <option key={s.id} value={s.id} disabled={s.status !== "IN_SERVICE"}>
                    {s.code} · {s.name} ({s.column_positions} cột{s.next_calibration_due ? `, HC ${fmtDate(s.next_calibration_due)}` : ""})
                  </option>
                ))}
              </select>
              {synthId && (
                <Button
                  type="button"
                  variant={showPortsConfig ? "primary" : "ghost"}
                  onClick={() => setShowPortsConfig((v) => !v)}
                  title="Xem và cài đặt khớp các cổng hóa chất trên máy với mã hóa chất & lô chai trong kho"
                >
                  {showPortsConfig ? "Đóng cổng HC" : "🧪 Cổng HC"}
                </Button>
              )}
            </div>
          </Field>
        </div>
        <div className={(units.data?.length ?? 0) > 1 ? "lg:col-span-4" : "lg:col-span-4"}>
          <Field label="2. Lô cột CPG mặc định *">
            <select className={inputClass} value={lotId} onChange={(e) => setLotId(e.target.value)} title="Mỗi vị trí giữ chỗ 1 cột (có thể đổi riêng từng cột ở bảng dưới)">
              <option value="">— Chọn lô cột CPG —</option>
              {cand.data?.column_lots.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.item_code}{l.item_name ? ` — ${l.item_name}` : ""} · Lô {l.code} (còn {fmtQty(l.available)}{l.expiry_date ? `, HD ${fmtDate(l.expiry_date)}` : ""})
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className={(units.data?.length ?? 0) > 1 ? "lg:col-span-2" : "lg:col-span-3"}>
          <Field label="3. Chương trình chạy máy (Định mức theo Scale)">
            <div className="flex items-center gap-1">
              <select
                className={`${inputClass} flex-1 min-w-0`}
                value={availablePrograms.some((p) => p.code === program) ? program : "__CUSTOM__"}
                onChange={(e) => {
                  if (e.target.value !== "__CUSTOM__") setProgram(e.target.value);
                }}
                title="Chọn chương trình chạy máy để tự động áp dụng định mức hóa chất theo máy và thang tổng hợp"
              >
                {availablePrograms.map((p) => (
                  <option key={p.id} value={p.code}>
                    {p.code} — {p.name} ({p.consumption_factor}×)
                  </option>
                ))}
                <option value="__CUSTOM__">✍️ Tự gõ mã chương trình khác...</option>
              </select>
              {(!availablePrograms.length || !availablePrograms.some((p) => p.code === program)) && (
                <input
                  className={`${inputClass} w-36 font-mono`}
                  value={program}
                  onChange={(e) => setProgram(e.target.value)}
                  placeholder="VD: STD-200NM"
                />
              )}
            </div>
          </Field>
        </div>
      </div>

      {/* Thanh tóm tắt chế độ tính định mức hóa chất đang áp dụng cho mẻ */}
      {synth && (
        <div className="px-3 py-1.5 rounded-lg bg-sky-50/80 dark:bg-sky-950/40 border border-sky-200/80 dark:border-sky-800/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-700 dark:text-slate-300">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-sky-800 dark:text-sky-300">⚗️ Chế độ tính định mức hóa chất:</span>
            <span className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-medium">
              🖥️ Máy <b>{synth.code}</b>: {synthCustomRuleCount > 0 ? `Định mức riêng (${synthCustomRuleCount} hóa chất)` : "Định mức cơ sở chuẩn"}
            </span>
            {activeProgramObj && (
              <span className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-medium">
                ⚙️ Chương trình <b>{activeProgramObj.code}</b>: hệ số <b>{activeProgramObj.consumption_factor}×</b>
                {Object.keys(activeProgramObj.rule_overrides ?? {}).length > 0
                  ? ` (+${Object.keys(activeProgramObj.rule_overrides ?? {}).length} HC ghi đè)`
                  : ""}
              </span>
            )}
            {pickedSequences.length > 0 && (
              <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-300 font-medium">
                ⚖️ Hệ số Thang (Scale):{" "}
                {Array.from(new Set(pickedSequences.map((s) => s.scale_code)))
                  .map((sc) => `${sc} (${scaleFactorByCode[sc] ?? 1}×)`)
                  .join(", ")}
              </span>
            )}
          </div>
          <span className="text-[10px] text-slate-500">
            Cấu hình chi tiết tại tab <b>Định mức hóa chất</b>
          </span>
        </div>
      )}

      {showPortsConfig && synthId && (
        <SynthPortsPanel
          key={synthId}
          synthId={synthId}
          canConfigure={true}
          canOperate={true}
          onClose={() => setShowPortsConfig(false)}
        />
      )}

      {/* Bộ lọc trình tự gọn gàng trong 1 hàng */}
      {allSequences.length > 0 && (
        <div className="flex flex-col gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60">
          {orderGroups.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">📦 Đơn hàng:</span>
              <button
                type="button"
                onClick={() => setOrderFilter("ALL")}
                className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                  orderFilter === "ALL"
                    ? "bg-sky-700 text-white border-sky-700"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-sky-400"
                }`}
              >
                Tất cả ({allSequences.length})
              </button>
              {orderGroups.map((og) => (
                <button
                  key={og.key}
                  type="button"
                  onClick={() => setOrderFilter(og.key)}
                  title={og.customer_label ? `${og.order_code} — ${og.customer_label}` : og.order_code}
                  className={`px-2 py-0.5 rounded-lg text-[11px] font-mono font-bold border transition cursor-pointer ${
                    orderFilter === og.key
                      ? "bg-sky-700 text-white border-sky-700"
                      : "bg-white dark:bg-slate-900 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800 hover:bg-sky-50 dark:hover:bg-sky-950/50"
                  }`}
                >
                  {og.order_code} ({og.count})
                </button>
              ))}
            </div>
          )}

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 items-center">
            <select
              className={inputClass}
              value={orderFilter}
              onChange={(e) => setOrderFilter(e.target.value)}
              aria-label="Lọc theo Đơn Oligo"
            >
              <option value="ALL">📦 Tất cả đơn hàng ({allSequences.length} trình tự)</option>
              {orderGroups.map((og) => (
                <option key={og.key} value={og.key}>
                  {og.order_code}
                  {og.kd_po_code ? ` · ${og.kd_po_code}` : ""}
                  {og.customer_label ? ` — ${og.customer_label}` : ""} ({og.count})
                </option>
              ))}
            </select>
            <select
              className={inputClass}
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              aria-label="Phân nhóm trình tự"
            >
              <option value="ALL">🧪 Mọi vai trò (Primer, Probe & Amplicon)</option>
              <option value="PRIMER_PROBE">Primer & Probe</option>
              <option value="AMPLICON">Amplicon / Chứng dương</option>
            </select>
            <select
              className={inputClass}
              value={scaleFilter}
              onChange={(e) => setScaleFilter(e.target.value)}
              aria-label="Thang tổng hợp"
            >
              <option value="ALL">⚖️ Mọi thang tổng hợp</option>
              {availableScales.map((sc) => (
                <option key={sc} value={sc}>{sc}</option>
              ))}
            </select>
            <div className="flex items-center gap-1.5">
              <input
                className={`${inputClass} flex-1`}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="🔍 Tìm mã ống, tên trình tự..."
              />
              {(orderFilter !== "ALL" || roleFilter !== "ALL" || scaleFilter !== "ALL" || searchQuery.trim() !== "") && (
                <button
                  type="button"
                  onClick={() => {
                    setOrderFilter("ALL");
                    setRoleFilter("ALL");
                    setScaleFilter("ALL");
                    setSearchQuery("");
                  }}
                  className="px-2 py-1.5 rounded-lg text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 shrink-0 cursor-pointer"
                  title="Xóa bộ lọc"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {cand.data && cand.data.synthesizers.length === 0 && (
        <div className="px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
          Phòng chưa khai báo máy tổng hợp (vào tab Thiết bị &amp; định mức để thêm máy).
        </div>
      )}
      {cand.data && cand.data.column_lots.length === 0 && (
        <div className="px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
          Kho chưa có lô cột CPG (CONSUMABLE) ở trạng thái RELEASED.
        </div>
      )}
      {cand.data && allSequences.length === 0 && (
        <div className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 flex items-center justify-between gap-2">
          <span>Chưa có trình tự ở trạng thái <b>Chờ tổng hợp (PENDING)</b>. Vào tab <b>&quot;Đơn Oligo &amp; Giao hàng&quot;</b> để tạo đơn hoặc thêm trình tự mới.</span>
        </div>
      )}
      {cand.data && allSequences.length > 0 && visible.length === 0 && (
        <div className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500">
          Không có trình tự nào khớp bộ lọc đang chọn ({allSequences.length} trình tự đang ẩn).
        </div>
      )}
      {visible.length > 0 && (
        <Table head={["Vị trí cột #", "Lô cột CPG (Mã — Tên cột)", "Mã & Tên trình tự", "Vai trò / Tác nhân đích", "Đơn hàng / PO", "Hạn giao", "Thang", "Tinh sạch", "Số base", "Chuỗi (5'→3')"]}>
          {visible.map((s) => {
            const posIdx = picked.indexOf(s.id);
            const isPicked = posIdx >= 0;
            const assignedColNo = isPicked ? resolvePosNo(s.id, posIdx) : 0;
            const ok = fits(s.scale_code);
            const rowLotId = lotBySeq[s.id] || lotId;
            return (
              <tr key={s.id} className={ok ? "cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800/50" : "opacity-40"} onClick={() => ok && toggle(s.id)}>
                <td className="py-1.5 pr-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={isPicked}
                      disabled={!ok || (full && !isPicked)}
                      onChange={() => ok && toggle(s.id)}
                      className="cursor-pointer"
                    />
                    <select
                      aria-label={`Chọn vị trí cột cho ${s.code}`}
                      disabled={!ok || (full && !isPicked)}
                      value={isPicked ? String(assignedColNo) : ""}
                      onChange={(e) => {
                        const v = e.target.value ? Number(e.target.value) : null;
                        assignSequenceToPos(s.id, v);
                      }}
                      className={`rounded-lg border px-2 py-0.5 text-xs font-bold cursor-pointer ${
                        isPicked
                          ? "bg-sky-700 text-white border-sky-700"
                          : "bg-white dark:bg-slate-900 text-slate-500 border-slate-200 dark:border-slate-700"
                      }`}
                    >
                      <option value="" className="bg-white text-slate-700">Chưa xếp</option>
                      {Array.from({ length: maxCols }, (_, i) => i + 1).map((colNo) => {
                        const holderId = picked.find((pid, idx) => pid !== s.id && resolvePosNo(pid, idx) === colNo);
                        const holderSeq = holderId ? allSequences.find((x) => x.id === holderId) : null;
                        return (
                          <option key={colNo} value={colNo} className="bg-white text-slate-900">
                            Cột {colNo}{holderSeq ? ` (đang gắn ${holderSeq.code})` : ""}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </td>
                <td className="py-1.5 pr-3" onClick={(e) => e.stopPropagation()}>
                  <select
                    aria-label={`Chọn lô cột CPG cho ${s.code}`}
                    value={rowLotId}
                    onChange={(e) => setLotBySeq((prev) => ({ ...prev, [s.id]: e.target.value }))}
                    className="w-full max-w-[240px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-800 dark:text-slate-200 cursor-pointer"
                  >
                    {cand.data?.column_lots.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.item_code}{l.item_name ? ` — ${l.item_name}` : ""} · Lô {l.code} (còn {fmtQty(l.available)})
                      </option>
                    ))}
                  </select>
                </td>
                <td className="py-1.5 pr-3 font-mono text-xs">{s.code} <span className="font-sans text-slate-500">{s.name}</span></td>
                <td className="py-1.5 pr-3 text-xs">
                  <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] ${s.oligo_role === "POSITIVE_CONTROL" || s.oligo_role === "TEMPLATE" || s.product_type === "AMPLICON_LINEAR" || s.product_type === "AMPLICON_PLASMID" ? "bg-rose-100 text-rose-800 font-bold" : "bg-slate-100 text-slate-700"}`}>
                    {s.product_type === "AMPLICON_LINEAR" || s.product_type === "AMPLICON_PLASMID" ? "AMPLICON" : s.oligo_role || "PRIMER"}
                  </span>
                  {s.target_pathogen && <span className="ml-1 text-slate-500">({s.target_pathogen})</span>}
                </td>
                <td className="py-1.5 pr-3 text-xs">
                  <div className="flex flex-col gap-0.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOrderFilter(s.order_code ?? "__POOL__");
                      }}
                      title="Bấm để lọc riêng các trình tự thuộc đơn hàng này"
                      className="font-mono font-bold text-sky-700 dark:text-sky-400 hover:underline text-left cursor-pointer"
                    >
                      {s.order_code ?? "gộp"}
                    </button>
                    {(s.kd_po_code || s.internal_order_code) && (
                      <span className="text-[10px] text-slate-500 font-mono">
                        {s.internal_order_code ? `${s.internal_order_code}` : ""}
                        {s.kd_po_code ? ` · ${s.kd_po_code}` : ""}
                      </span>
                    )}
                  </div>
                </td>
                <td className="py-1.5 pr-3 text-xs whitespace-nowrap">{fmtDate(s.due_date)}</td>
                <td className="py-1.5 pr-3 text-xs">{s.scale_code}</td>
                <td className="py-1.5 pr-3 text-xs">{PURIFICATION[s.purification as keyof typeof PURIFICATION]}</td>
                <td className="py-1.5 pr-3 text-right">{s.base_count}</td>
                <td className="py-1.5 pr-3">
                  <CollapsibleSequenceText sequence={s.normalized_sequence} baseCount={s.base_count} />
                </td>
              </tr>
            );
          })}
        </Table>
      )}
      {allSequences.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/80 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={!synthId || !lotId || !picked.length || plan.isPending} onClick={() => plan.mutate()}>
              + Lập mẻ tổng hợp ({picked.length}{synth ? `/${synth.column_positions}` : ""} vị trí cột)
            </Button>
            <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
              <input type="checkbox" checked={allowAdjacentContam} onChange={(e) => setAllowAdjacentContam(e.target.checked)} />
              <span>Cho phép xếp cột Chứng dương/Template cạnh Primer/Probe</span>
            </label>
          </div>
          <span className="text-[11px] text-slate-400">Giữ chỗ cột CPG &amp; hóa chất theo định mức khi lưu mẻ.</span>
        </div>
      )}
      <ErrorNote error={plan.error ?? cand.error ?? units.error} />
    </div>
  );
}
