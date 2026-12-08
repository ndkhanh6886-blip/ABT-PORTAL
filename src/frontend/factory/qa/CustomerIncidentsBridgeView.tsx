"use client";

import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, fmtDateTime } from "../api";
import { Button, Card, Empty, ErrorNote, inputClass, StatusBadge } from "../ui";

interface TechNote {
  id: string;
  author: string;
  dept: string;
  role?: string;
  sample_check_result?: string | null;
  content: string;
  created_at: string;
}

interface CustomerIncidentRow {
  id: number;
  incident_code: string;
  customer_name: string;
  customer_phone?: string | null;
  organization?: string | null;
  order_code?: string | null;
  product_code?: string | null;
  product_name?: string | null;
  lot_number?: string | null;
  incident_category?: string | null;
  incident_categories?: any;
  severity?: string | null;
  patient_impact?: string | null;
  instrument_model?: string | null;
  affected_tests?: number | null;
  description?: string | null;
  attachments?: any;
  status?: string | null;
  current_step?: string | null;
  resolution_status?: string | null;
  handled_by?: string | null;
  assigned_to?: string | null;
  root_cause_data?: any;
  investigation_details?: any;
  root_cause_conclusion?: string | null;
  final_customer_solution?: string | null;
  corrective_actions?: string | null;
  preventive_actions?: string | null;
  not_real_issue_reason?: string | null;
  capa_action?: string | null;
  source?: string | null;
  reported_by?: string | null;
  reported_by_dept?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  linked_deviation?: { id: string; code: string; status: string; severity: string } | null;
}

const STEPS_META = [
  { key: "Step1", idx: 1, label: "1. Tiếp nhận" },
  { key: "Step2", idx: 2, label: "2. Xác nhận" },
  { key: "Step3", idx: 3, label: "3. Khai thác sâu" },
  { key: "Step4", idx: 4, label: "4. Nguyên nhân" },
  { key: "Step5", idx: 5, label: "5. Thí nghiệm" },
  { key: "Step6", idx: 6, label: "6. CAPA" },
  { key: "Completed", idx: 7, label: "7. Hoàn thành" },
] as const;

function stepNumberOf(step?: string | null, status?: string | null): number {
  if (status === "RESOLVED" || step === "Completed") return 7;
  const m = String(step || "").match(/Step(\d)/i);
  if (m) return Math.min(7, Math.max(1, Number(m[1])));
  return 1;
}

function parseJsonSafe<T>(raw: any, fallback: T): T {
  if (raw == null) return fallback;
  if (typeof raw === "object") return raw as T;
  if (typeof raw === "string" && raw.trim()) {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

const SEV_BADGE: Record<string, { tone: "info" | "warn" | "bad"; label: string }> = {
  LOW: { tone: "info", label: "Thấp" },
  MEDIUM: { tone: "warn", label: "Trung bình" },
  HIGH: { tone: "bad", label: "Cao" },
  CRITICAL: { tone: "bad", label: "Khẩn cấp" },
};

export function CustomerIncidentsBridgeView({
  focusCode = "",
  canOpenDeviation = true,
  contextLabel = "Khối Kỹ thuật & Phòng QA/QC",
}: {
  focusCode?: string;
  canOpenDeviation?: boolean;
  contextLabel?: string;
}) {
  const qc = useQueryClient();
  const [stateFilter, setStateFilter] = useState<"" | "open" | "done">("open");
  const [search, setSearch] = useState(focusCode || "");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [feedbackText, setFeedbackText] = useState("");
  const [sampleCheckResult, setSampleCheckResult] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: ["factory", "customer-incidents-bridge", stateFilter],
    queryFn: () =>
      api<{ incidents: CustomerIncidentRow[]; total: number; open_count: number }>(
        `/api/factory/qms/customer-incidents${stateFilter ? `?state=${stateFilter}` : ""}`
      ),
  });

  const incidents = listQuery.data?.incidents ?? [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return incidents;
    return incidents.filter((r) => {
      const hay = [
        r.incident_code,
        r.customer_name,
        r.organization,
        r.product_code,
        r.product_name,
        r.lot_number,
        r.order_code,
        r.description,
        r.reported_by,
        r.handled_by,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [incidents, search]);

  const activeIncident = useMemo(() => {
    if (selectedId) {
      const found = filtered.find((x) => x.id === selectedId);
      if (found) return found;
    }
    if (focusCode) {
      const byCode = filtered.find((x) => String(x.incident_code || "").toUpperCase() === focusCode.toUpperCase());
      if (byCode) return byCode;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedId, focusCode]);

  const addFeedbackMut = useMutation({
    mutationFn: () =>
      api<{ success: boolean }>("/api/factory/qms/customer-incidents", {
        method: "POST",
        json: {
          action: "add_tech_feedback",
          incident_id: activeIncident!.id,
          content: feedbackText.trim(),
          sample_check_result: sampleCheckResult.trim() || undefined,
        },
      }),
    onSuccess: () => {
      setFeedbackText("");
      setSampleCheckResult("");
      setNotice("Đã ghi nhận phản hồi Kỹ thuật / QA-QC và đồng bộ trực tiếp về hồ sơ sự cố bên Kinh doanh / Application.");
      qc.invalidateQueries({ queryKey: ["factory", "customer-incidents-bridge"] });
    },
  });

  const openDevMut = useMutation({
    mutationFn: (incidentId: number) =>
      api<{ success: boolean; deviation: { id: string; code: string } }>("/api/factory/qms/customer-incidents", {
        method: "POST",
        json: { action: "open_qms_deviation", incident_id: incidentId },
      }),
    onSuccess: (res) => {
      setNotice(`Đã mở phiếu Sai lệch QMS ${res.deviation.code} liên kết với sự cố khách hàng này.`);
      qc.invalidateQueries({ queryKey: ["factory", "customer-incidents-bridge"] });
      qc.invalidateQueries({ queryKey: ["factory", "qms"] });
    },
  });

  const activeAttachments = useMemo(() => {
    if (!activeIncident) return [] as any[];
    const parsed = parseJsonSafe<any[]>(activeIncident.attachments, []);
    return Array.isArray(parsed) ? parsed : [];
  }, [activeIncident]);

  const activeDetails = useMemo(
    () => (activeIncident ? parseJsonSafe<Record<string, any>>(activeIncident.investigation_details, {}) : {}),
    [activeIncident]
  );

  const activeRootCause = useMemo(
    () => (activeIncident ? parseJsonSafe<Record<string, any>>(activeIncident.root_cause_data, {}) : {}),
    [activeIncident]
  );

  const techNotes: TechNote[] = Array.isArray(activeDetails.factory_tech_notes) ? activeDetails.factory_tech_notes : [];
  const hypotheses: any[] = Array.isArray(activeRootCause?.hypotheses)
    ? activeRootCause.hypotheses
    : Array.isArray(activeDetails?.hypotheses)
      ? activeDetails.hypotheses
      : [];

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-2xl border border-rose-200/80 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/20 px-4 py-3 text-xs text-rose-950 dark:text-rose-200 flex flex-wrap items-center justify-between gap-2">
        <div>
          <b>🚨 Liên thông Khiếu nại &amp; Sự cố Khách hàng (Khối Kinh doanh / Application ⇄ {contextLabel}):</b>{" "}
          Hiển thị trực tiếp theo thời gian thực toàn bộ sự cố khách hàng (tiến trình 7 bước, số lô, mã SP, tài liệu đính kèm) để <b>QA/QC</b> và <b>Quản lý các phòng ban Khối Kỹ thuật</b> cùng nắm thông tin, kiểm tra mẫu lưu và phản hồi phối hợp.
        </div>
        <button
          type="button"
          onClick={() => listQuery.refetch()}
          className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-[11px] font-bold cursor-pointer hover:bg-rose-100"
        >
          🔄 Làm mới ({listQuery.data?.open_count ?? 0} đang xử lý)
        </button>
      </div>

      <ErrorNote error={listQuery.error ?? addFeedbackMut.error ?? openDevMut.error} />
      {notice && (
        <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-200 flex items-center justify-between">
          <span>✅ {notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="underline ml-2 cursor-pointer">
            Đóng
          </button>
        </div>
      )}

      <Card
        title={`📋 Danh sách Khiếu nại & Sự cố Khách hàng (${filtered.length})`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="🔍 Tìm mã INC, mã SP, số lô, khách hàng..."
              className={`${inputClass} !w-64 !text-xs`}
            />
            <select
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value as "" | "open" | "done")}
              className={`${inputClass} !w-44 !text-xs`}
              aria-label="Lọc trạng thái sự cố"
            >
              <option value="open">⏳ Đang xử lý</option>
              <option value="done">✅ Đã hoàn thành</option>
              <option value="">📋 Tất cả sự cố</option>
            </select>
          </div>
        }
      >
        {listQuery.isLoading ? (
          <p className="text-xs text-slate-500 py-4">Đang tải danh sách sự cố từ Khối Kinh doanh…</p>
        ) : filtered.length === 0 ? (
          <Empty>Chưa có hồ sơ khiếu nại / sự cố khách hàng nào phù hợp bộ lọc.</Empty>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left list */}
            <div className="lg:col-span-4 space-y-2 max-h-[70vh] overflow-y-auto pr-1">
              {filtered.map((inc) => {
                const isSelected = activeIncident?.id === inc.id;
                const stepNo = stepNumberOf(inc.current_step, inc.status);
                const sev = SEV_BADGE[String(inc.severity || "MEDIUM").toUpperCase()] ?? SEV_BADGE.MEDIUM;
                return (
                  <button
                    key={inc.id}
                    type="button"
                    onClick={() => setSelectedId(inc.id)}
                    className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer space-y-1 ${
                      isSelected
                        ? "bg-sky-50/90 dark:bg-sky-950/50 border-sky-400 dark:border-sky-600 ring-1 ring-sky-300"
                        : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5 flex-wrap">
                      <span className="font-mono font-extrabold text-xs text-sky-800 dark:text-sky-300">
                        {inc.incident_code}
                      </span>
                      <div className="flex items-center gap-1">
                        <StatusBadge status={sev.tone} label={sev.label} />
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-700 dark:text-slate-300">
                          Bước {stepNo}/7
                        </span>
                      </div>
                    </div>
                    <div className="font-bold text-xs text-slate-900 dark:text-white line-clamp-1">
                      {inc.product_name || inc.product_code || "Chưa ghi mã sản phẩm"}
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                      Lô: <b>{inc.lot_number || "—"}</b> · SP: <b>{inc.product_code || "—"}</b>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-slate-500 pt-0.5">
                      <span className="truncate max-w-[65%]">🏢 {inc.organization || inc.customer_name}</span>
                      <span>{inc.created_at ? String(inc.created_at).slice(0, 10) : ""}</span>
                    </div>
                    {inc.linked_deviation && (
                      <div className="pt-0.5">
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-200 font-mono text-[10px] font-bold">
                          🛡️ QMS: {inc.linked_deviation.code}
                        </span>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Right detail */}
            {activeIncident && (
              <div className="lg:col-span-8 space-y-4 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 bg-white dark:bg-slate-900">
                <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-extrabold text-sm text-sky-700 dark:text-sky-300">
                        {activeIncident.incident_code}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                        Nguồn: {activeIncident.source || "PORTAL"}
                      </span>
                      {activeIncident.linked_deviation && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-200 font-mono text-[11px] font-bold">
                          🛡️ QMS Deviation: {activeIncident.linked_deviation.code} ({activeIncident.linked_deviation.status})
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300">
                      Khách hàng: <b>{activeIncident.organization || activeIncident.customer_name}</b>
                      {activeIncident.reported_by ? ` · Tiếp nhận: ${activeIncident.reported_by}` : ""}
                      {activeIncident.reported_by_dept ? ` (${activeIncident.reported_by_dept})` : ""}
                      {activeIncident.handled_by ? ` · Phụ trách xử lý: ${activeIncident.handled_by}` : ""}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeIncident.lot_number && (
                      <button
                        type="button"
                        onClick={() => {
                          window.sessionStorage.setItem("factory_open_lot_code", String(activeIncident.lot_number));
                          window.dispatchEvent(
                            new CustomEvent("factory-switch-tab", {
                              detail: { tab: "factory-warehouse", lotCode: activeIncident.lot_number },
                            })
                          );
                        }}
                        className="px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 text-sky-800 dark:text-sky-200 text-xs font-bold cursor-pointer"
                      >
                        🔍 Truy vết Lô {activeIncident.lot_number} ↗
                      </button>
                    )}
                    {canOpenDeviation && !activeIncident.linked_deviation && (
                      <Button
                        variant="secondary"
                        disabled={openDevMut.isPending}
                        onClick={() => {
                          if (window.confirm(`Mở phiếu Sai lệch QMS (ISO 13485) liên kết sự cố ${activeIncident.incident_code}?`)) {
                            openDevMut.mutate(activeIncident.id);
                          }
                        }}
                      >
                        {openDevMut.isPending ? "Đang tạo…" : "🛡️ Mở Sai lệch / CAPA QMS"}
                      </Button>
                    )}
                  </div>
                </div>

                {/* 7-step progress */}
                <div className="grid grid-cols-7 gap-1">
                  {STEPS_META.map((st) => {
                    const curNo = stepNumberOf(activeIncident.current_step, activeIncident.status);
                    const done = st.idx < curNo || curNo === 7;
                    const active = st.idx === curNo && curNo < 7;
                    return (
                      <div
                        key={st.key}
                        className={`px-1.5 py-1.5 rounded-lg text-center text-[10px] font-bold border ${
                          done
                            ? "bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200"
                            : active
                              ? "bg-sky-600 border-sky-600 text-white"
                              : "bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-400"
                        }`}
                      >
                        {st.label}
                      </div>
                    );
                  })}
                </div>

                {/* Product / Lot / Description */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs bg-slate-50 dark:bg-slate-950/50 p-3 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div>
                    <span className="text-slate-500">Sản phẩm: </span>
                    <b>{activeIncident.product_code || "—"}</b> {activeIncident.product_name ? `— ${activeIncident.product_name}` : ""}
                  </div>
                  <div>
                    <span className="text-slate-500">Số Lô (Lot): </span>
                    <b className="font-mono text-indigo-700 dark:text-indigo-300">{activeIncident.lot_number || "—"}</b>
                    {activeIncident.order_code ? ` · Đơn: ${activeIncident.order_code}` : ""}
                  </div>
                  <div>
                    <span className="text-slate-500">Phân loại sự cố: </span>
                    <b>{activeIncident.incident_category || "—"}</b>
                  </div>
                  <div>
                    <span className="text-slate-500">Thiết bị / Ảnh hưởng: </span>
                    <b>{activeIncident.instrument_model || "—"}</b>
                    {activeIncident.patient_impact ? ` · ${activeIncident.patient_impact}` : ""}
                  </div>
                  <div className="sm:col-span-2 pt-1 border-t border-slate-200/80 dark:border-slate-800">
                    <div className="text-slate-500 font-semibold mb-0.5">Mô tả hiện tượng sự cố:</div>
                    <div className="whitespace-pre-wrap text-slate-800 dark:text-slate-200">
                      {activeIncident.description || "—"}
                    </div>
                  </div>
                </div>

                {/* Attachments */}
                {activeAttachments.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      📎 Hình ảnh, video &amp; tài liệu sự cố ({activeAttachments.length}):
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {activeAttachments.map((att: any, idx: number) => {
                        const url = att?.url || att?.data || att?.href || "";
                        const name = att?.name || att?.filename || `Tệp đính kèm ${idx + 1}`;
                        return url ? (
                          <a
                            key={idx}
                            href={url}
                            download={name}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-sky-50 text-xs font-semibold text-sky-700 dark:text-sky-300"
                          >
                            📄 {name}
                          </a>
                        ) : (
                          <span
                            key={idx}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-600"
                          >
                            📄 {name}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Root cause / CAPA summary from KD/App */}
                {(hypotheses.length > 0 ||
                  activeIncident.root_cause_conclusion ||
                  activeIncident.corrective_actions ||
                  activeIncident.preventive_actions ||
                  activeIncident.final_customer_solution) && (
                  <div className="space-y-2 p-3 rounded-xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/60 text-xs">
                    <div className="font-extrabold text-amber-900 dark:text-amber-200">
                      🔬 Phân tích nguyên nhân &amp; CAPA (từ hồ sơ xử lý):
                    </div>
                    {hypotheses.length > 0 && (
                      <ul className="list-disc pl-4 space-y-0.5 text-slate-700 dark:text-slate-300">
                        {hypotheses.map((h: any, i: number) => (
                          <li key={i}>
                            <b>{h.cause || h.title || h.text || String(h)}</b>
                            {h.status ? ` [${h.status}]` : ""}
                            {h.reason ? ` — ${h.reason}` : ""}
                          </li>
                        ))}
                      </ul>
                    )}
                    {activeIncident.root_cause_conclusion && (
                      <div>
                        <b>Kết luận nguyên nhân gốc:</b> {activeIncident.root_cause_conclusion}
                      </div>
                    )}
                    {activeIncident.corrective_actions && (
                      <div>
                        <b>Hành động khắc phục:</b> {activeIncident.corrective_actions}
                      </div>
                    )}
                    {activeIncident.preventive_actions && (
                      <div>
                        <b>Hành động phòng ngừa:</b> {activeIncident.preventive_actions}
                      </div>
                    )}
                    {activeIncident.final_customer_solution && (
                      <div>
                        <b>Phương án phản hồi khách hàng:</b> {activeIncident.final_customer_solution}
                      </div>
                    )}
                  </div>
                )}

                {/* 2-way Technical / QA feedback log */}
                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                    💬 Phối hợp &amp; Phản hồi từ Khối Kỹ thuật / QA-QC ({techNotes.length}):
                  </div>
                  {techNotes.length > 0 && (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {techNotes.map((n) => (
                        <div
                          key={n.id}
                          className="p-2.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/60 text-xs space-y-0.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
                            <span className="font-bold text-sky-900 dark:text-sky-200">
                              {n.author} <span className="font-normal text-slate-500">({n.dept})</span>
                            </span>
                            <span className="font-mono text-[10px] text-slate-400">{fmtDateTime(n.created_at)}</span>
                          </div>
                          {n.sample_check_result && (
                            <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                              🧪 Kết quả kiểm tra mẫu lưu / đối chứng: {n.sample_check_result}
                            </div>
                          )}
                          <div className="whitespace-pre-wrap text-slate-800 dark:text-slate-200">{n.content}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2 pt-1">
                    <input
                      type="text"
                      value={sampleCheckResult}
                      onChange={(e) => setSampleCheckResult(e.target.value)}
                      placeholder="Kết quả kiểm tra mẫu lưu / hồ sơ lô (tùy chọn — VD: Mẫu lưu lô B2610176 chạy lại đạt Ct 24.5)..."
                      className={`${inputClass} !text-xs`}
                    />
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={feedbackText}
                        onChange={(e) => setFeedbackText(e.target.value)}
                        placeholder="Nhập ý kiến đánh giá kỹ thuật / kết quả kiểm tra QA-QC gửi lại Kinh doanh & Application..."
                        className={`${inputClass} flex-1 !text-xs`}
                      />
                      <Button
                        disabled={addFeedbackMut.isPending || !feedbackText.trim()}
                        onClick={() => addFeedbackMut.mutate()}
                      >
                        {addFeedbackMut.isPending ? "Đang gửi…" : "Gửi phản hồi"}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
