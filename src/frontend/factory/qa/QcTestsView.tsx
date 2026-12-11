"use client";

import React, { Fragment, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionBar, type AllowedAction } from "../actions";
import { api, fmtDate, fmtQty, useFactoryMe } from "../api";
import {
  downloadKitCoaPdf,
  extractSupFromPastedHtml,
  parseScientificSupSegments,
  printKitCoaCertificate,
  printTestCoa,
} from "../coa";
import {
  DEFAULT_COA_TEMPLATES,
  DEFAULT_QC_FORMS_CONFIG,
  normalizeQcFormsConfig,
  resolveCoaTemplate,
  stripVnAccents,
  suggestCoaTemplateKey,
  type CoaCustomFields,
  type CoaTemplateCategory,
  type CoaTemplateVariant,
  type QcFormsConfig,
  type QcStaffSignatureEntry,
} from "../qcSignatures";
import { Button, Card, Empty, ErrorNote, Field, inputClass, Pager, StatusBadge, Table, usePagination } from "../ui";
import { LotLabelPrintModal } from "../warehouse/LotLabelPrintModal";
import { QcDocumentPreview } from "./QcDocumentPreview";

interface QcRow {
  id: string;
  code: string;
  entity_type?: string;
  entity_id?: string;
  spec_id?: string;
  test_kind: string;
  status: string;
  overall_result: string | null;
  spec_code: string;
  spec_name: string;
  lot_code: string | null;
  item_code: string | null;
  item_name: string | null;
  sequence_code: string | null;
  sequence_name: string | null;
  order_code?: string | null;
  device_serial_no?: string | null;
  device_revision_code?: string | null;
  device_firmware_version?: string | null;
  trial_result?: string | null;
  trial_nas_path?: string | null;
  trial_attachment_name?: string | null;
  trial_attachment_data?: string | null;
  trial_has_attachment?: boolean | null;
  trial_checklist_json?: string | any[] | null;
  trial_recorded_by_name?: string | null;
  trial_notes?: string | null;
  coa_code?: string | null;
  analyst_id?: number | null;
  analyst_name?: string | null;
  qa_assignee_id?: number | null;
  qa_assignee_name?: string | null;
  created_at: string;
}
interface Parameter {
  id: string;
  seq: number;
  name: string;
  method: string | null;
  unit: string | null;
  value_type: "NUMERIC" | "TEXT" | "PASS_FAIL";
  lower_limit: string | null;
  upper_limit: string | null;
  target: string | null;
  is_critical: boolean;
  derived_metric: "MW_DELTA_DA" | "OD_TOTAL" | "YIELD_NMOL" | "YIELD_UG" | null;
}
interface QcDetail extends QcRow {
  version: number;
  entity_type: string;
  entity_id: string;
  analyst_id: number | null;
  analyst_name: string | null;
  reviewer_name: string | null;
  spec_version: number;
  retest_reason: string | null;
  parameters: Parameter[];
  results: { parameter_id: string; value_numeric: string | null; observed_numeric: string | null; value_text: string | null; passed: boolean | null }[];
  subject: { label: string; reference: Record<string, any> | null } | null;
  actions: AllowedAction[];
}

export const QC_STATUS_LABEL: Record<string, string> = {
  PLANNED: "Chờ kiểm nghiệm",
  IN_PROGRESS: "Đang kiểm nghiệm",
  RESULTS_ENTERED: "Chờ duyệt",
  REVIEWED: "Đã duyệt",
  CANCELLED: "Đã hủy",
};
const ACTION_LABEL: Record<string, string> = {
  start: "Bắt đầu kiểm nghiệm",
  submit_results: "Gửi kết quả",
  review: "Duyệt kết quả",
  return: "Chuyển lại chờ đánh giá QC (Mở lại kiểm nghiệm)",
  cancel: "Hủy phiếu",
};

const DERIVED_HINT: Record<string, string> = { OD_TOTAL: "tổng OD", YIELD_NMOL: "nmol", YIELD_UG: "µg" };
const fromSubject = (p: Parameter) => p.derived_metric != null && p.derived_metric !== "MW_DELTA_DA";

function OligoReference({ r }: { r: Record<string, any> }) {
  const items: [string, React.ReactNode][] = [
    ["Trình tự", <span key="s" className="font-mono break-all">{r.normalized_sequence}</span>],
    ["Số base", r.base_count],
    ["MW lý thuyết", `${r.mw} Da`],
    ["ε260", r.ext_coeff_260],
    ["Thang / tinh sạch", `${r.scale_code} · ${r.purification}`],
    ["Đo được", r.od_total != null ? `${r.od_total} OD · ${r.nmol} nmol · ${r.ug} µg` : "—"],
    ["Cam kết thang", r.scale_od_min != null ? `≥ ${r.scale_od_min} OD` : `${r.scale_nmol} nmol tổng hợp`],
  ];
  return (
    <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2 text-xs p-3 rounded-xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800">
      {items.map(([k, v]) => <div key={k}><span className="text-slate-500">{k}: </span>{v}</div>)}
    </div>
  );
}

function DeviceReference({ t }: { t: QcDetail }) {
  const ref = t.subject?.reference?.kind === "DEVICE_UNIT" ? t.subject.reference : null;
  const trial = ref?.trial_run ?? null;
  const serialNo = t.device_serial_no ?? ref?.serial_no ?? t.lot_code ?? "—";
  const modelCode = t.item_code ?? ref?.model_code ?? "—";
  const modelName = t.item_name ?? ref?.model_name ?? "";
  const revisionCode = t.device_revision_code ?? ref?.revision_code ?? null;
  const orderCode = t.order_code ?? ref?.order_code ?? null;
  const firmware = t.device_firmware_version ?? ref?.firmware_version ?? null;
  const trialResult = t.trial_result ?? trial?.result ?? null;
  const trialNasPath = t.trial_nas_path ?? trial?.nas_path ?? null;
  const trialAttachmentName = t.trial_attachment_name ?? trial?.attachment_name ?? null;
  const trialAttachmentData = t.trial_attachment_data ?? trial?.attachment_data ?? null;
  const trialRecordedBy = t.trial_recorded_by_name ?? trial?.recorded_by_name ?? null;
  const trialNotes = t.trial_notes ?? trial?.notes ?? null;
  const rawChecklist = t.trial_checklist_json ?? trial?.checklist_json ?? null;
  let checklist: Array<{ code?: string; label: string; passed: boolean }> = [];
  if (Array.isArray(rawChecklist)) {
    checklist = rawChecklist;
  } else if (typeof rawChecklist === "string" && rawChecklist.trim()) {
    try {
      const parsed = JSON.parse(rawChecklist);
      if (Array.isArray(parsed)) checklist = parsed;
    } catch {
      checklist = [];
    }
  }

  return (
    <div className="p-3 rounded-xl bg-sky-50/60 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/70 flex flex-col gap-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-extrabold text-sky-950 dark:text-sky-200 flex flex-wrap items-center gap-2">
          <span>🖥️ Hồ sơ Thiết bị (DHR) &amp; Kết quả Kiểm tra thử nghiệm từ Phòng KTCN</span>
          <span className="px-2 py-0.5 rounded-lg bg-sky-700 text-white font-mono">
            Serial: {serialNo}
          </span>
          {orderCode && (
            <span className="px-2 py-0.5 rounded-lg bg-indigo-100 dark:bg-indigo-900/50 text-indigo-800 dark:text-indigo-200 font-mono">
              Lệnh SX: {orderCode}
            </span>
          )}
        </div>
        {trialAttachmentName && trialAttachmentData ? (
          <a
            href={trialAttachmentData}
            download={trialAttachmentName}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-2xs"
          >
            📎 Tải Phiếu thử nghiệm KTCN: {trialAttachmentName}
          </a>
        ) : (
          <span className="px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 font-bold">
            ⚠️ KTCN chưa đính kèm file Phiếu thử nghiệm (Có thể bổ sung ngay tại Hồ sơ DHR của Serial {serialNo})
          </span>
        )}
      </div>

      <div className="grid gap-x-4 gap-y-1 sm:grid-cols-3 text-xs">
        <div>
          <span className="text-slate-500">Số Serial (SN): </span>
          <b className="font-mono text-slate-900 dark:text-slate-100">{serialNo}</b>
        </div>
        <div>
          <span className="text-slate-500">Model Thiết bị: </span>
          <b>{modelCode}{modelName ? ` — ${modelName}` : ""}</b>
        </div>
        <div>
          <span className="text-slate-500">Phiên bản / Firmware: </span>
          <span className="font-mono">
            {revisionCode ? `Rev ${revisionCode}` : "—"}
            {firmware ? ` · FW ${firmware}` : ""}
            {ref?.component_count != null ? ` · ${ref.component_count} linh kiện DHR` : ""}
          </span>
        </div>
        <div>
          <span className="text-slate-500">KQ Thử nghiệm KTCN: </span>
          {trialResult ? (
            <b className={trialResult === "PASS" ? "text-emerald-700 dark:text-emerald-300" : "text-rose-600"}>
              {trialResult === "PASS" ? "PASS — ĐẠT" : "FAIL — KHÔNG ĐẠT"}
            </b>
          ) : (
            "—"
          )}
          {trialRecordedBy ? ` (Bởi: ${trialRecordedBy})` : ""}
        </div>
        <div>
          <span className="text-slate-500">Mã phiếu / Đường dẫn NAS: </span>
          <span className="font-mono">{trialNasPath || "Chưa nhập đường dẫn NAS"}</span>
        </div>
        <div>
          <span className="text-slate-500">Ghi chú KTCN: </span>
          <span>{trialNotes || "—"}</span>
        </div>
      </div>

      {checklist.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-sky-200/70 dark:border-sky-800/60">
          {checklist.map((item, idx) => (
            <span
              key={item.code || idx}
              className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                item.passed
                  ? "bg-emerald-100/80 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200"
                  : "bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200"
              }`}
            >
              {item.passed ? "✓" : "✕"} {item.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

const limits = (p: Parameter) =>
  p.value_type === "NUMERIC"
    ? [
        p.target ? p.target.trim() : null,
        [p.lower_limit != null ? `≥ ${Number(p.lower_limit)}` : null, p.upper_limit != null ? `≤ ${Number(p.upper_limit)}` : null].filter(Boolean).join(", ") || null,
      ]
        .filter(Boolean)
        .join(" · ") || "—"
    : (p.target && p.target.trim()) || (p.value_type === "PASS_FAIL" ? "Đạt" : "—");

function QcDetailPanel({
  id,
  specs,
  standards,
  standardUsages,
  formsConfig,
  issuedCoas,
  onClose,
}: {
  id: string;
  specs: any[];
  standards: any[];
  standardUsages: any[];
  formsConfig: QcFormsConfig;
  issuedCoas: any[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const me = useFactoryMe();
  const test = useQuery({ queryKey: ["factory", "qc-test", id], queryFn: () => api<QcDetail>(`/api/factory/qms/tests/${id}`) });
  const [previewMode, setPreviewMode] = useState<null | "QC_REPORT" | "COA">(null);
  const [showLotLabelModal, setShowLotLabelModal] = useState(false);
  const reportQuery = useQuery({
    queryKey: ["factory", "qc-test-coa", id],
    queryFn: () => api<any>(`/api/factory/qms/tests/${id}/coa`),
    enabled: test.data?.status === "REVIEWED" && (previewMode !== null || Boolean(test.data?.coa_code)),
  });
  const [values, setValues] = useState<Record<string, string>>({});
  const [textPassed, setTextPassed] = useState<Record<string, boolean>>({});

  // Reference Standard usage form state
  const [stdId, setStdId] = useState("");
  const [stdMeasuredVal, setStdMeasuredVal] = useState("");
  const [stdNotes, setStdNotes] = useState("");
  const [retainQty, setRetainQty] = useState("2");
  const [releaseNotice, setReleaseNotice] = useState<string | null>(null);
  const [sigMethod, setSigMethod] = useState<"PIN" | "PASSWORD">("PIN");
  const [sigSecret, setSigSecret] = useState("");
  const [selectedTplKey, setSelectedTplKey] = useState<string>("");
  const [customFields, setCustomFields] = useState<CoaCustomFields>({});

  useEffect(() => {
    if (!test.data) return;
    const autoKey = suggestCoaTemplateKey(formsConfig, {
      item_code: test.data.item_code,
      item_name: test.data.item_name,
      test_kind: test.data.test_kind,
    });
    const tpl = resolveCoaTemplate(formsConfig, autoKey);
    setSelectedTplKey(tpl.key);
    setCustomFields((prev) => ({
      ...prev,
      contract_no: prev.contract_no ?? tpl.default_contract_no ?? "",
      oem_partner: prev.oem_partner ?? tpl.oem_partner_name ?? "",
    }));
    setValues(
      Object.fromEntries(
        test.data.results.map((r) => [
          r.parameter_id,
          r.observed_numeric != null
            ? String(Number(r.observed_numeric))
            : r.value_numeric != null
              ? String(Number(r.value_numeric))
              : r.value_text ?? "",
        ])
      )
    );
    setTextPassed(
      Object.fromEntries(
        test.data.results
          .filter((r) => typeof r.passed === "boolean")
          .map((r) => [r.parameter_id, Boolean(r.passed)])
      )
    );
  }, [test.data]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["factory", "qc-test", id] });
    qc.invalidateQueries({ queryKey: ["factory", "qc-tests"] });
    qc.invalidateQueries({ queryKey: ["factory", "qa-ops"] });
    qc.invalidateQueries({ queryKey: ["factory", "lot"] });
    qc.invalidateQueries({ queryKey: ["factory", "stock"] });
  };

  const save = useMutation({
    mutationFn: () =>
      api(`/api/factory/qms/tests/${id}/results`, {
        method: "PUT",
        json: {
          results: test.data!.parameters
            .filter((p) => fromSubject(p) || (values[p.id] ?? "") !== "")
            .map((p) =>
              fromSubject(p)
                ? { parameter_id: p.id }
                : p.value_type === "NUMERIC"
                  ? { parameter_id: p.id, value_numeric: Number(values[p.id].replace(",", ".")) }
                  : p.value_type === "TEXT"
                    ? { parameter_id: p.id, value_text: values[p.id], passed: textPassed[p.id] ?? true }
                    : { parameter_id: p.id, value_text: values[p.id] }
            ),
        },
      }),
    onSuccess: refresh,
  });

  const recordStdMut = useMutation({
    mutationFn: () =>
      api("/api/factory/qms/ops", {
        method: "POST",
        json: {
          op: "record_standard_usage",
          standard_id: stdId,
          test_id: id,
          measured_value: stdMeasuredVal !== "" ? Number(stdMeasuredVal) : null,
          aliquots_used: 1,
          freeze_thaw_increment: 1,
          notes: stdNotes || null,
        },
      }),
    onSuccess: () => {
      setStdMeasuredVal("");
      setStdNotes("");
      refresh();
    },
  });

  const issueCoaMut = useMutation({
    mutationFn: () =>
      api<{ coa: { code: string; lot_code: string }; already_issued: boolean }>("/api/factory/qms/ops", {
        method: "POST",
        json: {
          op: "issue_coa_from_test",
          test_id: id,
          template_key: selectedTplKey || undefined,
          custom_fields: customFields,
          credential: { method: sigMethod, secret: sigSecret },
        },
      }),
    onSuccess: (res) => {
      setSigSecret("");
      setReleaseNotice(
        res.already_issued
          ? `📜 COA ${res.coa.code} đã được cấp và đồng bộ ánh xạ sang Phòng Sản xuất Kit & Kinh doanh cho lô ${res.coa.lot_code}.`
          : `✅ Đã cấp phát chính thức Giấy Chứng Nhận Phân Tích COA ${res.coa.code} tại Phòng QA/QC và tự động ánh xạ sang Phòng Sản xuất Kit & Kinh doanh!`
      );
      refresh();
    },
  });

  const releaseLotMut = useMutation({
    mutationFn: () =>
      api<{ lot_code: string; putaway_executed: boolean; retention_code: string | null; coa_code?: string | null }>("/api/factory/qms/ops", {
        method: "POST",
        json: {
          op: "release_lot_from_test",
          test_id: id,
          auto_putaway: true,
          retain_sample_qty: Number(retainQty || 0),
          template_key: selectedTplKey || undefined,
          custom_fields: customFields,
          credential: { method: sigMethod, secret: sigSecret },
        },
      }),
    onSuccess: (res) => {
      setSigSecret("");
      setReleaseNotice(
        `✅ Đã giải phóng lô ${res.lot_code} (RELEASED)${
          res.coa_code ? `, cấp phát & ánh xạ COA ${res.coa_code} sang Phòng Sản xuất Kit` : ""
        }${res.putaway_executed ? ", tự động chuyển hàng từ khu Biệt trữ sang kệ Chính thức" : ""}${
          res.retention_code ? ` và ghi nhận mẫu lưu ${res.retention_code}` : ""
        }!`
      );
      refresh();
    },
  });

  const retest = useMutation({
    mutationFn: (reason: string) => api<{ id: string; code: string }>(`/api/factory/qms/tests/${id}/retest`, { method: "POST", idempotent: true, json: { reason } }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });

  const changeSpecInDetailMut = useMutation({
    mutationFn: (nextSpecId: string) =>
      api("/api/factory/qms/ops", {
        method: "POST",
        json: { op: "change_test_spec", test_id: id, spec_id: nextSpecId },
      }),
    onSuccess: () => {
      setValues({});
      refresh();
    },
  });

  const t = test.data;
  const editable = t?.status === "IN_PROGRESS" && t.analyst_id === me.data?.profile.user_id;
  const result = (pid: string) => t?.results.find((r) => r.parameter_id === pid);
  const linkedUsages = standardUsages.filter((u) => u.test_id === id);
  const activeStandards = standards.filter((s) => s.status === "ACTIVE");
  const linkedCoa = t
    ? issuedCoas.find((c) => c.qc_test_id === t.id || (t.coa_code && c.code === t.coa_code)) ??
      reportQuery.data?.linked_coa ??
      null
    : null;

  return (
    <Card title={t ? `Phiếu ${t.code} — ${t.spec_code} rev ${t.spec_version} (${t.test_kind})` : "Phiếu QC"} actions={<Button variant="ghost" onClick={onClose}>Đóng</Button>}>
      <ErrorNote error={test.error ?? save.error ?? recordStdMut.error ?? issueCoaMut.error ?? releaseLotMut.error ?? retest.error ?? changeSpecInDetailMut.error} />
      {t && (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-slate-600 dark:text-slate-300">
            {t.entity_type === "DEVICE_UNIT"
              ? `Thiết bị Serial ${t.device_serial_no ?? t.lot_code ?? "—"} — ${t.item_code ?? ""} ${t.item_name ?? ""}${t.device_revision_code ? ` (Rev ${t.device_revision_code})` : ""}${t.order_code ? ` · Lệnh ${t.order_code}` : ""}`
              : t.lot_code
                ? `Lô ${t.lot_code} — ${t.item_code} ${t.item_name}`
                : t.subject?.label ?? t.spec_name}{" "}
            · {QC_STATUS_LABEL[t.status]} · Kiểm nghiệm: {t.analyst_name ?? "—"} · Duyệt: {t.reviewer_name ?? "—"}
            {t.retest_reason && <> · Ghi chú / Kiểm lại: <b>{t.retest_reason}</b></>}
          </p>
          {t.entity_type === "DEVICE_UNIT" ? (
            <DeviceReference t={t} />
          ) : (t.entity_type === "OLIGO_SEQUENCE" || Boolean((t.subject?.reference as any)?.normalized_sequence)) &&
            t.subject?.reference ? (
            <OligoReference r={t.subject.reference} />
          ) : null}

          {/* Reference Standard & Control Panel Suitability Check Section (không áp dụng cho phiếu FQC Thiết bị) */}
          {t.entity_type !== "DEVICE_UNIT" && (
          <div className="p-3 rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/40 dark:bg-indigo-950/20 flex flex-col gap-2 text-xs">
            <div className="font-bold text-indigo-900 dark:text-indigo-200">
              🧬 1. Đối chiếu Bộ Mẫu Chuẩn / Chủng Chuẩn Kiểm Nghiệm (System Suitability & Reference Standards)
            </div>
            {linkedUsages.length > 0 && (
              <Table head={["Mã mẫu chuẩn", "Tên mẫu chuẩn", "Chỉ số chuẩn", "Khoảng hợp lệ", "Giá trị đo trong mẻ", "Đánh giá mẻ chạy", "Người chạy"]}>
                {linkedUsages.map((u) => (
                  <tr key={u.id}>
                    <td className="py-1.5 pr-2 font-mono font-semibold text-indigo-700 dark:text-indigo-300">{u.standard_code}</td>
                    <td className="py-1.5 pr-2 font-semibold">{u.standard_name}</td>
                    <td className="py-1.5 pr-2">{u.target_metric}</td>
                    <td className="py-1.5 pr-2 font-mono">
                      [{u.lower_limit ?? "—"} ÷ {u.upper_limit ?? "—"}] {u.unit || ""}
                    </td>
                    <td className="py-1.5 pr-2 font-mono font-bold">
                      {u.measured_value != null ? `${Number(u.measured_value)} ${u.unit || ""}` : u.measured_text || "Đạt"}
                    </td>
                    <td className="py-1.5 pr-2">
                      <StatusBadge
                        status={u.passed ? "RELEASED" : "REJECTED"}
                        label={u.passed ? "Mẫu chuẩn HỢP LỆ" : "LỆCH CHUẨN (INVALID RUN)"}
                      />
                    </td>
                    <td className="py-1.5 pr-2">{u.user_name || "—"}</td>
                  </tr>
                ))}
              </Table>
            )}

            {t.status !== "REVIEWED" && t.status !== "CANCELLED" && (
              <form
                className="grid gap-2 sm:grid-cols-5 items-end"
                onSubmit={(e) => {
                  e.preventDefault();
                  recordStdMut.mutate();
                }}
              >
                <div className="sm:col-span-2">
                  <Field label="Chọn Lô Bộ Mẫu Chuẩn / Panel đối chiếu trong lần chạy này *">
                    <select className={inputClass} value={stdId} onChange={(e) => setStdId(e.target.value)} required>
                      <option value="">-- Chọn Bộ mẫu chuẩn đang hiệu lực --</option>
                      {activeStandards.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code} ({s.lot_no}) — {s.name} [{s.lower_limit ?? ""}..{s.upper_limit ?? ""} {s.unit || ""}] · Còn {s.aliquots_remaining} ống
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                <Field label="Giá trị mẫu chuẩn đo được">
                  <input
                    type="number"
                    step="any"
                    className={inputClass}
                    value={stdMeasuredVal}
                    onChange={(e) => setStdMeasuredVal(e.target.value)}
                    placeholder="VD: Ct = 25.8"
                  />
                </Field>
                <Field label="Ghi chú mẻ chạy chuẩn">
                  <input className={inputClass} value={stdNotes} onChange={(e) => setStdNotes(e.target.value)} placeholder="VD: Đường chuẩn R² = 0.998" />
                </Field>
                <Button type="submit" disabled={recordStdMut.isPending}>+ Ghi nhận Mẫu chuẩn</Button>
              </form>
            )}
          </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-xs text-slate-700 dark:text-slate-200">
              📋 {t.entity_type === "DEVICE_UNIT" ? "1." : "2."} Kết quả Kiểm nghiệm các Chỉ tiêu theo Tiêu chuẩn ({t.spec_code} — {t.spec_name})
            </div>
            {t.status !== "REVIEWED" && t.status !== "CANCELLED" && specs.length > 0 && (
              <div className="flex items-center gap-1.5 text-xs">
                <span className="font-semibold text-slate-600 dark:text-slate-300">Đổi Tiêu chuẩn áp dụng:</span>
                <select
                  className={`${inputClass} !py-1 !text-xs font-semibold min-w-[260px]`}
                  value={t.spec_id ?? specs.find((s) => s.code === t.spec_code)?.id ?? ""}
                  disabled={changeSpecInDetailMut.isPending}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    if (nextId && nextId !== t.spec_id) {
                      changeSpecInDetailMut.mutate(nextId);
                    }
                  }}
                >
                  {specs
                    .filter((sp: any) => sp.status === "EFFECTIVE")
                    .map((sp: any) => (
                      <option key={sp.id} value={sp.id}>
                        {sp.code} (rev {sp.spec_version}) — {sp.name}
                      </option>
                    ))}
                </select>
              </div>
            )}
          </div>
          <Table head={["#", "Chỉ tiêu", "Phương pháp", "Yêu cầu", "Kết quả", "Đánh giá"]}>
            {t.parameters.map((p) => {
              const r = result(p.id);
              return (
                <tr key={p.id}>
                  <td className="py-2 pr-3">{p.seq}</td>
                  <td className="py-2 pr-3">{p.name}{p.is_critical && <span className="text-rose-600"> *</span>}</td>
                  <td className="py-2 pr-3">{p.method ? p.method.replace(/^phương\s*pháp\s*:\s*/i, "") : "—"}</td>
                  <td className="py-2 pr-3 max-w-xs whitespace-pre-wrap">{limits(p)} {p.value_type === "NUMERIC" ? p.unit ?? "" : ""}</td>
                  <td className="py-2 pr-3 min-w-36">
                    {editable && fromSubject(p) ? (
                      <span className="text-[11px] text-slate-500">Tự lấy {DERIVED_HINT[p.derived_metric!]} từ hậu tổng hợp khi lưu</span>
                    ) : editable ? (
                      p.value_type === "PASS_FAIL" ? (
                        <select
                          className={inputClass}
                          value={
                            (values[p.id] ?? "").toUpperCase() === "ĐẠT"
                              ? "PASS"
                              : (values[p.id] ?? "").toUpperCase() === "KHÔNG ĐẠT"
                                ? "FAIL"
                                : values[p.id] ?? ""
                          }
                          onChange={(e) => setValues({ ...values, [p.id]: e.target.value })}
                        >
                          <option value="">— Chọn Đạt / Không đạt —</option>
                          <option value="PASS">✓ Đạt</option>
                          <option value="FAIL">✕ Không đạt</option>
                        </select>
                      ) : p.value_type === "TEXT" ? (
                        <div className="flex flex-col gap-1 min-w-[200px]">
                          <input
                            className={inputClass}
                            type="text"
                            placeholder="Nhập nội dung / kích thước cụ thể..."
                            value={
                              values[p.id] === "PASS"
                                ? "Đạt"
                                : values[p.id] === "FAIL"
                                  ? "Không đạt"
                                  : values[p.id] ?? ""
                            }
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setValues({ ...values, [p.id]: nextVal });
                              const up = nextVal.trim().toUpperCase();
                              if (up === "FAIL" || up === "KHÔNG ĐẠT" || up === "KHONG DAT") {
                                setTextPassed((prev) => ({ ...prev, [p.id]: false }));
                              } else if (up === "PASS" || up === "ĐẠT" || up === "DAT") {
                                setTextPassed((prev) => ({ ...prev, [p.id]: true }));
                              }
                            }}
                          />
                          <div className="flex items-center gap-1 text-[10px]">
                            <button
                              type="button"
                              onClick={() => {
                                setTextPassed((prev) => ({ ...prev, [p.id]: true }));
                                if (!(values[p.id] ?? "").trim()) setValues({ ...values, [p.id]: "Đạt" });
                              }}
                              className={`px-1.5 py-0.5 rounded font-semibold cursor-pointer ${
                                (textPassed[p.id] ?? true)
                                  ? "bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  : "bg-slate-100 text-slate-500 border border-slate-200 dark:bg-slate-800"
                              }`}
                            >
                              ✓ Đạt
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setTextPassed((prev) => ({ ...prev, [p.id]: false }));
                                if (!(values[p.id] ?? "").trim()) setValues({ ...values, [p.id]: "Không đạt" });
                              }}
                              className={`px-1.5 py-0.5 rounded font-semibold cursor-pointer ${
                                textPassed[p.id] === false
                                  ? "bg-rose-100 text-rose-800 border border-rose-300 dark:bg-rose-950/60 dark:text-rose-300"
                                  : "bg-slate-100 text-slate-500 border border-slate-200 dark:bg-slate-800"
                              }`}
                            >
                              ✕ Không đạt
                            </button>
                          </div>
                        </div>
                      ) : (
                        <input
                          className={inputClass}
                          inputMode={p.value_type === "NUMERIC" ? "decimal" : "text"}
                          placeholder={p.derived_metric === "MW_DELTA_DA" ? "MW đo được (Da)" : undefined}
                          value={values[p.id] ?? ""}
                          onChange={(e) => setValues({ ...values, [p.id]: e.target.value })}
                        />
                      )
                    ) : r ? (
                      r.value_numeric != null
                        ? `${Number(r.value_numeric)} ${p.unit ?? ""}${r.observed_numeric != null ? ` (đo ${Number(r.observed_numeric)})` : ""}`
                        : r.value_text === "PASS"
                          ? "Đạt"
                          : r.value_text === "FAIL"
                            ? "Không đạt"
                            : r.value_text
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-2 pr-3">{r?.passed == null ? "—" : <StatusBadge status={r.passed ? "RELEASED" : "REJECTED"} label={r.passed ? "Đạt" : "Không đạt"} />}</td>
                </tr>
              );
            })}
          </Table>

          {editable && (
            <div className="flex gap-2 items-center">
              <Button onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? "Đang lưu…" : "Lưu kết quả"}</Button>
              <span className="text-[11px] text-slate-400">Máy chủ tự đánh giá Đạt/Không đạt theo tiêu chuẩn.</span>
            </div>
          )}

          {t.overall_result && (
            <p className="text-sm font-bold">
              Kết luận: <StatusBadge status={t.overall_result === "PASS" ? "RELEASED" : "REJECTED"} label={t.overall_result === "PASS" ? "ĐẠT" : "KHÔNG ĐẠT"} />
            </p>
          )}

          <ActionBar endpoint={`/api/factory/qms/tests/${t.id}/actions`} version={t.version} actions={t.actions} labels={ACTION_LABEL} onDone={refresh} />

          {releaseNotice && (
            <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-semibold">
              {releaseNotice}
            </div>
          )}

          {showLotLabelModal && t.lot_code && (
            <LotLabelPrintModal
              lot={{
                lot_code: t.lot_code,
                mfr_lot_no: (t.subject?.reference as any)?.mfr_lot_no ?? null,
                item_code: (t as any).item_code || (t.subject?.reference as any)?.item_code || t.spec_code,
                item_name: (t as any).item_name || (t.subject?.reference as any)?.item_name || t.subject?.label || t.spec_name,
                status: t.overall_result === "PASS" ? "RELEASED" : t.overall_result || "RELEASED",
                mfg_date: (t.subject?.reference as any)?.mfg_date ?? null,
                expiry_date: (t.subject?.reference as any)?.expiry_date ?? null,
                qc_code: t.code,
                qc_date: t.created_at,
              }}
              onClose={() => setShowLotLabelModal(false)}
            />
          )}

          {t.status === "REVIEWED" && (
            <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-end gap-2">
                <Button
                  variant={previewMode === "QC_REPORT" ? "primary" : "ghost"}
                  onClick={() => setPreviewMode((m) => (m === "QC_REPORT" ? null : "QC_REPORT"))}
                >
                  👁️ {previewMode === "QC_REPORT" ? "Ẩn" : "Xem"} Phiếu Trả KQ QC (BM-QC-TR-01)
                </Button>
                <Button variant="ghost" onClick={() => printTestCoa(t.id, formsConfig).catch((e) => window.alert(e.message))}>
                  🖨️ In Phiếu Trả KQ QC (A4)
                </Button>
                {t.lot_code && (
                  <Button variant="secondary" onClick={() => setShowLotLabelModal(true)}>
                    🏷️ In tem dán Lô (35×22 / 50×25mm)
                  </Button>
                )}
                {linkedCoa && (
                  <>
                    <Button
                      variant={previewMode === "COA" ? "primary" : "ghost"}
                      onClick={() => setPreviewMode((m) => (m === "COA" ? null : "COA"))}
                    >
                      👁️ {previewMode === "COA" ? "Ẩn" : "Xem"} COA (BM-QC-COA-01)
                    </Button>
                    <Button variant="ghost" onClick={() => printKitCoaCertificate(linkedCoa, formsConfig, "BI")}>
                      📄 Xuất COA (Mẫu chuẩn)
                    </Button>
                    <Button variant="ghost" onClick={() => printKitCoaCertificate(linkedCoa, formsConfig, "VI")}>
                      🇻🇳 COA (Tiếng Việt)
                    </Button>
                    <Button variant="ghost" onClick={() => printKitCoaCertificate(linkedCoa, formsConfig, "EN")}>
                      🇬🇧 COA (English)
                    </Button>
                  </>
                )}
                {["LOT", "PRODUCTION_ORDER"].includes(t.entity_type) && t.overall_result === "PASS" && (
                  <>
                    {(() => {
                      const activeTpl = resolveCoaTemplate(formsConfig, selectedTplKey || linkedCoa?.template_key || "STANDARD");
                      return (
                        <div className="w-full p-3 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/30 space-y-2.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-extrabold text-indigo-900 dark:text-indigo-200 uppercase">
                              📑 Chọn Mẫu COA áp dụng cho Lô / Sản phẩm này (tự gợi ý theo nhóm SP — QC có thể đổi &amp; bấm Cấp/Áp dụng lại)
                            </span>
                            <span className="text-[11px] text-slate-500">{activeTpl.note}</span>
                          </div>
                          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                            <div className="sm:col-span-2">
                              <Field label="Mẫu COA áp dụng *">
                                <select
                                  className={inputClass}
                                  value={activeTpl.key}
                                  onChange={(e) => {
                                    const nextTpl = resolveCoaTemplate(formsConfig, e.target.value);
                                    setSelectedTplKey(nextTpl.key);
                                    setCustomFields((prev) => ({
                                      ...prev,
                                      contract_no: nextTpl.default_contract_no || prev.contract_no || "",
                                      oem_partner: nextTpl.oem_partner_name || prev.oem_partner || "",
                                    }));
                                  }}
                                >
                                  {(formsConfig.coa_templates?.length ? formsConfig.coa_templates : DEFAULT_COA_TEMPLATES)
                                    .filter((x) => x.active !== false)
                                    .map((x) => (
                                      <option key={x.key} value={x.key}>
                                        {x.name} ({x.form_code})
                                      </option>
                                    ))}
                                </select>
                              </Field>
                            </div>
                            {activeTpl.category === "OEM" && (
                              <>
                                <Field label="Số hợp đồng gia công (OEM) *">
                                  <input
                                    className={inputClass}
                                    placeholder="VD: 01/2026/HĐGC-ABT"
                                    value={customFields.contract_no ?? activeTpl.default_contract_no ?? ""}
                                    onChange={(e) => setCustomFields({ ...customFields, contract_no: e.target.value })}
                                  />
                                </Field>
                                <Field label="Đơn vị đặt gia công">
                                  <input
                                    className={inputClass}
                                    value={customFields.oem_partner ?? activeTpl.oem_partner_name ?? ""}
                                    onChange={(e) => setCustomFields({ ...customFields, oem_partner: e.target.value })}
                                  />
                                </Field>
                              </>
                            )}
                            {activeTpl.show_volume_conc_seq && (
                              <>
                                <Field label="Thể tích (Volume)">
                                  <input
                                    className={inputClass}
                                    placeholder="VD: 1.0 mL / ống"
                                    value={customFields.volume ?? ""}
                                    onChange={(e) => setCustomFields({ ...customFields, volume: e.target.value })}
                                  />
                                </Field>
                                <Field label="Nồng độ (Concentration)">
                                  <input
                                    className={inputClass}
                                    placeholder="VD: 10^2 copies/µL hoặc 10 µM"
                                    value={customFields.concentration ?? ""}
                                    onChange={(e) => setCustomFields({ ...customFields, concentration: e.target.value })}
                                    onPaste={(e) => {
                                      const parsed = extractSupFromPastedHtml(e.clipboardData.getData("text/html"));
                                      if (parsed) {
                                        e.preventDefault();
                                        setCustomFields({ ...customFields, concentration: parsed });
                                      }
                                    }}
                                  />
                                  {customFields.concentration && customFields.concentration.includes("^") && (
                                    <div className="mt-0.5 text-[11px] text-sky-700">
                                      Hiển thị trên COA:{" "}
                                      <b>
                                        {parseScientificSupSegments(customFields.concentration).map((seg, i) =>
                                          seg.sup ? <sup key={i}>{seg.text}</sup> : <Fragment key={i}>{seg.text}</Fragment>
                                        )}
                                      </b>
                                    </div>
                                  )}
                                </Field>
                              </>
                            )}
                            {activeTpl.show_ct_standard && (
                              <>
                                <Field label="Tiêu chuẩn Ct (Chứng dương)">
                                  <input
                                    className={inputClass}
                                    placeholder="VD: Ct 25.0 ± 2.0"
                                    value={customFields.ct_standard ?? ""}
                                    onChange={(e) => setCustomFields({ ...customFields, ct_standard: e.target.value })}
                                  />
                                </Field>
                                <Field label="Số TCCS của bộ Kit">
                                  <input
                                    className={inputClass}
                                    placeholder="Tự lấy theo Kit hoặc gõ tại đây"
                                    value={customFields.kit_tccs_code ?? ""}
                                    onChange={(e) => setCustomFields({ ...customFields, kit_tccs_code: e.target.value })}
                                  />
                                </Field>
                              </>
                            )}
                            {activeTpl.show_volume_conc_seq && !activeTpl.show_ct_standard && (
                              <div className="sm:col-span-2">
                                <Field label="Trình tự 5'→3' (nếu yêu cầu)">
                                  <input
                                    className={`${inputClass} font-mono`}
                                    placeholder="Để trống nếu không yêu cầu in trình tự"
                                    value={customFields.sequence ?? ""}
                                    onChange={(e) => setCustomFields({ ...customFields, sequence: e.target.value })}
                                  />
                                </Field>
                              </div>
                            )}
                            {activeTpl.show_raw_material_lot && (
                              <Field label="Số lô nguyên liệu / NSX (1 lô NL - 1 COA)">
                                <input
                                  className={inputClass}
                                  placeholder={t.lot_code || "Tự lấy theo số lô"}
                                  value={customFields.supplier_lot_no ?? ""}
                                  onChange={(e) => setCustomFields({ ...customFields, supplier_lot_no: e.target.value })}
                                />
                              </Field>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                    <div className="flex flex-wrap items-end gap-2 p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40">
                      <Field label="Ký số (21 CFR Part 11)">
                        <select
                          className={`${inputClass} w-28`}
                          value={sigMethod}
                          onChange={(e) => setSigMethod(e.target.value as "PIN" | "PASSWORD")}
                        >
                          <option value="PIN">Mã PIN</option>
                          <option value="PASSWORD">Mật khẩu</option>
                        </select>
                      </Field>
                      <Field label="PIN / Mật khẩu *">
                        <input
                          type="text"
                          name="qc_coa_esign_username"
                          autoComplete="username"
                          tabIndex={-1}
                          aria-hidden="true"
                          readOnly
                          value=""
                          className="sr-only"
                        />
                        <input
                          type="password"
                          name="qc_coa_esign_secret"
                          autoComplete="new-password"
                          data-lpignore="true"
                          data-1p-ignore="true"
                          className={`${inputClass} w-36`}
                          placeholder="Nhập để ký COA/Lô"
                          value={sigSecret}
                          onChange={(e) => setSigSecret(e.target.value)}
                        />
                      </Field>
                    </div>
                    {t.coa_code ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="px-3 py-2 rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/30 text-xs font-semibold text-sky-900 dark:text-sky-200 flex items-center gap-2">
                          <span>
                            📜 Đã cấp COA: <b className="font-mono">{t.coa_code}</b>
                            {linkedCoa?.template_key ? ` · Mẫu: ${linkedCoa.template_key}` : ""}
                          </span>
                        </div>
                        <Button variant="secondary" onClick={() => issueCoaMut.mutate()} disabled={issueCoaMut.isPending}>
                          🔄 Áp dụng Mẫu COA / Thông tin đặc thù đã chọn
                        </Button>
                      </div>
                    ) : (
                      <Button onClick={() => issueCoaMut.mutate()} disabled={issueCoaMut.isPending}>
                        📜 Cấp COA Chính Thức &amp; Ánh Xạ Sang Sản Xuất / Kinh Doanh
                      </Button>
                    )}
                    <div className="flex flex-wrap items-end gap-2 p-2 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20">
                      <Field label="Số lượng trích Mẫu lưu QC">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          className={`${inputClass} w-28`}
                          value={retainQty}
                          onChange={(e) => setRetainQty(e.target.value)}
                        />
                      </Field>
                      <Button onClick={() => releaseLotMut.mutate()} disabled={releaseLotMut.isPending}>
                        ✅ Giải phóng Lô &amp; Cấp COA ngay tại QC
                      </Button>
                    </div>
                  </>
                )}
                {t.entity_type === "DEVICE_UNIT" && (
                  <Button
                    variant="secondary"
                    disabled={retest.isPending}
                    onClick={() => {
                      const r = window.prompt("Lý do chuyển máy lại bước Đang chờ đánh giá QC (để KTCN cập nhật lại phiếu thử nghiệm):", "Bổ sung / cập nhật lại phiếu thử nghiệm thiết bị");
                      if (r !== null) {
                        api("/api/factory/qms/ops", {
                          method: "POST",
                          json: { op: "reopen_qc_test", test_id: t.id },
                        }).then(() => {
                          refresh();
                          onClose();
                        });
                      }
                    }}
                  >
                    🔄 Chuyển lại bước Đang chờ đánh giá QC
                  </Button>
                )}
                {me.data?.permissions.includes("qms.qc.lead") && (
                  <Button variant="ghost" onClick={() => { const r = window.prompt("Lý do kiểm lại:"); if (r) retest.mutate(r); }}>
                    🔄 Tạo phiếu kiểm lại (Retest)
                  </Button>
                )}
              </div>

              {previewMode === "QC_REPORT" && reportQuery.data && (
                <div className="pt-2">
                  <QcDocumentPreview
                    kind="QC_REPORT"
                    data={reportQuery.data}
                    formsConfig={formsConfig}
                    onPrintReport={(sigOverrides) =>
                      printTestCoa(t.id, formsConfig, sigOverrides).catch((e) => window.alert(e.message))
                    }
                  />
                </div>
              )}

              {previewMode === "COA" && linkedCoa && (
                <div className="pt-2">
                  <QcDocumentPreview kind="COA" data={linkedCoa} formsConfig={formsConfig} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

const QC_CATEGORY_LABEL: Record<string, { label: string; badge: string }> = {
  IQC: { label: "IQC — Nguyên vật liệu & Linh kiện đầu vào", badge: "QUARANTINE" },
  IPQC: { label: "IPQC — Bán thành phẩm Pha chế / Cụm lắp ráp", badge: "PENDING_QC" },
  FQC: { label: "FQC — Thành phẩm Kit / Oligo / Thiết bị", badge: "RELEASED" },
};

export function QcTestsView({ focusId, focusCode }: { focusId?: string; focusCode?: string } = {}) {
  const qc = useQueryClient();
  const me = useFactoryMe();
  const [status, setStatus] = useState("");
  const [queueFilter, setQueueFilter] = useState<"ALL" | "IQC" | "IPQC" | "FQC">("ALL");
  const [showTicketedInQueue, setShowTicketedInQueue] = useState(false);
  const [openingReleaseNotice, setOpeningReleaseNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedSource, setSelectedSource] = useState<"queue" | "list" | "coa">("list");
  const [selectedAnchorId, setSelectedAnchorId] = useState<string | null>(null);
  const [selectedCoa, setSelectedCoa] = useState<any | null>(null);

  const openTestInline = (testId: string, source: "queue" | "list" | "coa", anchorId?: string) => {
    const targetAnchor = anchorId ?? testId;
    if (selected === testId && selectedSource === source && selectedAnchorId === targetAnchor) {
      setSelected(null);
      setSelectedAnchorId(null);
      return;
    }
    setSelected(testId);
    setSelectedSource(source);
    setSelectedAnchorId(targetAnchor);
  };
  const [showProactiveForm, setShowProactiveForm] = useState(false);
  const [proactiveLotId, setProactiveLotId] = useState("");
  const [proactiveKind, setProactiveKind] = useState<"IQC" | "IPQC" | "FQC" | "RELEASE" | "STABILITY">("IQC");
  const [proactiveSpecId, setProactiveSpecId] = useState("");
  const [proactiveQaStaffId, setProactiveQaStaffId] = useState("");
  const [queueAssigneeDraft, setQueueAssigneeDraft] = useState<Record<string, string>>({});

  // Dual Template Config (BM-QC-TR-01 & BM-QC-COA-01) + Staff Signatures + COA Editor States
  const [showCoaTemplateConfig, setShowCoaTemplateConfig] = useState(false);
  const [formsConfig, setFormsConfig] = useState<QcFormsConfig>(() => structuredClone(DEFAULT_QC_FORMS_CONFIG));
  const [sigUploadNotice, setSigUploadNotice] = useState<string | null>(null);
  const [editingCoa, setEditingCoa] = useState<any | null>(null);
  const [activeTplKey, setActiveTplKey] = useState<string>("STANDARD");
  const [coaNotice, setCoaNotice] = useState<string | null>(null);
  const [coaSigMethod, setCoaSigMethod] = useState<"PIN" | "PASSWORD">("PIN");
  const [coaSigSecret, setCoaSigSecret] = useState("");

  const list = useQuery({
    queryKey: ["factory", "qc-tests", status],
    queryFn: () => api<QcRow[]>(`/api/factory/qms/tests${status ? `?status=${status}` : ""}`),
  });
  const qaOps = useQuery({
    queryKey: ["factory", "qa-ops"],
    queryFn: () => api<any>("/api/factory/qms/ops"),
  });
  const specsList = useQuery({
    queryKey: ["factory", "specs"],
    queryFn: () => api<any[]>("/api/factory/qms/specs"),
  });

  useEffect(() => {
    if (!focusId && !focusCode) return;
    const targetId = String(focusId || "").trim();
    const targetCode = String(focusCode || focusId || "").trim().toUpperCase();
    const rows = list.data ?? [];
    if (rows.length > 0) {
      const matched = rows.find(
        (r) =>
          String(r.id) === targetId ||
          String(r.code || "").toUpperCase() === targetCode ||
          String(r.entity_id || "") === targetId ||
          String(r.lot_code || "").toUpperCase() === targetCode ||
          String(r.device_serial_no || "").toUpperCase() === targetCode
      );
      if (matched?.id) {
        setSelected(matched.id);
        setSelectedSource("list");
        setSelectedAnchorId(matched.id);
        return;
      }
    }
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId);
    if (isUuid && rows.some((r) => r.id === targetId)) {
      setSelected(targetId);
      setSelectedSource("list");
      setSelectedAnchorId(targetId);
    }
  }, [focusId, focusCode, list.data]);

  useEffect(() => {
    if (qaOps.data?.coa_template || qaOps.data?.qc_forms_config || qaOps.data?.qa_personnel) {
      setFormsConfig(
        normalizeQcFormsConfig(
          qaOps.data?.coa_template,
          qaOps.data?.qc_forms_config,
          qaOps.data?.qa_personnel
        )
      );
    }
  }, [qaOps.data?.coa_template, qaOps.data?.qc_forms_config, qaOps.data?.qa_personnel]);

  const saveTplMut = useMutation({
    mutationFn: (cfg: QcFormsConfig) =>
      api<any>("/api/factory/qms/ops", {
        method: "POST",
        json: {
          op: "save_coa_template",
          company_name: `${cfg.company_name_vi} — ${cfg.company_name_en}`,
          document_title: `${cfg.coa.title_bi_main} / ${cfg.coa.title_bi_sub}`,
          iso_subtitle: cfg.iso_badge_vi,
          address_line: cfg.address_vi,
          footer_statement: cfg.footer_note,
          approver_title: `${cfg.manager_label_vi} / ${cfg.manager_label_en}`,
          results_display_mode: cfg.coa.results_mode,
          default_coa_parameters: cfg.coa.custom_summary_rows,
          apply_to_existing_coas: true,
          qc_forms_config: cfg,
        },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["factory", "qa-ops"] });
      qc.invalidateQueries({ queryKey: ["factory", "qc-test-coa"] });
      setShowCoaTemplateConfig(false);
      setCoaNotice(
        "✅ Đã lưu cài đặt Mẫu Phiếu trả kết quả QC (BM-QC-TR-01), Mẫu COA (BM-QC-COA-01) và Chữ ký Nhân viên QC (giữ nguyên toàn vẹn dữ liệu COA đã phát hành)!"
      );
    },
  });

  const updateCoaMut = useMutation({
    mutationFn: (payload: any) =>
      api<any>("/api/factory/qms/ops", {
        method: "POST",
        json: {
          op: "update_coa_certificate",
          ...payload,
          credential: { method: coaSigMethod, secret: coaSigSecret },
        },
      }),
    onSuccess: (updated) => {
      qc.invalidateQueries({ queryKey: ["factory", "qa-ops"] });
      setCoaSigSecret("");
      setSelectedCoa(updated);
      setEditingCoa(null);
      setCoaNotice(`✅ Đã ban hành phụ lục COA ${updated.code} (Phiên bản v${updated.revision_no ?? 1}) theo quy tắc chỉ ghi nối (append-only)!`);
    },
  });

  const startEditingCoa = (c: any) => {
    const rawResults = Array.isArray(c.qc_results_snapshot) ? c.qc_results_snapshot : [];
    const demoMatch =
      c.is_demo && c.demo_specification
        ? String(c.demo_specification).match(/(\d+)\s*(?:tests?|rxns?|phản\s*ứng)/i)
        : null;
    const defaultTestsPerKit =
      demoMatch && Number(c.revision_no ?? 1) <= 1 ? Number(demoMatch[1]) : Number(c.tests_per_kit ?? 0);
    setEditingCoa({
      id: c.id,
      code: c.code ?? "",
      product_code: c.product_code ?? "",
      product_name: c.product_name ?? "",
      lot_code: c.lot_code ?? "",
      mfg_date: (c.mfg_date ?? "").slice(0, 10),
      expiry_date: (c.expiry_date ?? "").slice(0, 10),
      tests_per_kit: defaultTestsPerKit,
      good_qty: Number(c.good_qty ?? 1),
      uom: c.uom ?? "mL",
      spec_code: c.spec_code ?? "",
      qc_summary: c.qc_summary ?? "",
      analyst_name: c.analyst_name ?? "",
      issued_by_name: c.issued_by_name ?? "",
      custom_notes: c.custom_notes ?? "",
      template_key: c.template_key ?? "STANDARD",
      custom_fields: c.custom_fields && typeof c.custom_fields === "object" ? { ...c.custom_fields } : {},
      reason: "",
      qc_results_snapshot: rawResults.map((st: any, idx: number) => ({
        seq: st.seq ?? idx + 1,
        parameter_name: st.parameter_name ?? `${st.step_code ?? ""} ${st.step_name ?? ""}`.trim(),
        method: st.method ?? "SOP-QC",
        spec_limit: st.spec_limit ?? "Đạt chuẩn / Conforms",
        observed_value:
          st.observed_value ??
          (st.param_values && Object.keys(st.param_values).length > 0
            ? Object.entries(st.param_values)
                .map(([k, v]) => `${k}: ${v}`)
                .join(" · ")
            : "—"),
        passed: st.passed === true,
      })),
    });
    setSelectedCoa(c);
  };

  const receiveLotMut = useMutation({
    mutationFn: (payload: {
      lot_id?: string;
      unit_id?: string | null;
      test_kind?: string;
      spec_id?: string | null;
      qa_assignee_id?: number | null;
      qa_assignee_name?: string | null;
      _source?: "queue" | "list";
    }) =>
      api<{ test_id: string; test_code: string }>("/api/factory/qms/ops", {
        method: "POST",
        json: {
          op: "receive_lot_qc",
          lot_id: payload.lot_id || undefined,
          unit_id: payload.unit_id || undefined,
          test_kind: payload.test_kind,
          spec_id: payload.spec_id,
          qa_assignee_id: payload.qa_assignee_id ?? null,
          qa_assignee_name: payload.qa_assignee_name ?? null,
        },
      }),
    onSuccess: (res, vars) => {
      qc.invalidateQueries({ queryKey: ["factory", "qc-tests"] });
      qc.invalidateQueries({ queryKey: ["factory", "qa-ops"] });
      setShowProactiveForm(false);
      if (res?.test_id) {
        setStatus("");
        setSelected(res.test_id);
        setSelectedSource("list");
        setSelectedAnchorId(res.test_id);
      }
    },
  });

  const assignQcStaffMut = useMutation({
    mutationFn: (payload: {
      test_id?: string | null;
      lot_id?: string | null;
      unit_id?: string | null;
      qa_assignee_id?: number | null;
      qa_assignee_name?: string | null;
    }) =>
      api<{ ok: boolean; qa_assignee_id: number | null; qa_assignee_name: string | null }>("/api/factory/qms/ops", {
        method: "POST",
        json: {
          op: "assign_qc_staff",
          ...payload,
        },
      }),
    onSuccess: (_res, vars) => {
      qc.invalidateQueries({ queryKey: ["factory", "qa-ops"] });
      qc.invalidateQueries({ queryKey: ["factory", "qc-tests"] });
      if (vars.test_id) {
        qc.invalidateQueries({ queryKey: ["factory", "qc-test", vars.test_id] });
      }
    },
  });

  const reopenTestMut = useMutation({
    mutationFn: (test_id: string) =>
      api<{ id: string }>("/api/factory/qms/ops", {
        method: "POST",
        json: {
          op: "reopen_qc_test",
          test_id,
        },
      }),
    onSuccess: (_res, test_id) => {
      qc.invalidateQueries({ queryKey: ["factory", "qc-tests"] });
      qc.invalidateQueries({ queryKey: ["factory", "qc-test", test_id] });
      qc.invalidateQueries({ queryKey: ["factory", "qa-ops"] });
      setStatus("");
      openTestInline(test_id, "list", test_id);
    },
  });

  const releaseOpeningMut = useMutation({
    mutationFn: (reason: string) =>
      api<{
        released_lots: number;
        cancelled_tests: number;
        moved_balances: number;
        transfer_docs: number;
      }>("/api/factory/qms/ops", {
        method: "POST",
        json: { op: "release_opening_lots", reason },
      }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["factory", "qa-ops"] });
      qc.invalidateQueries({ queryKey: ["factory", "qc-tests"] });
      qc.invalidateQueries({ queryKey: ["factory", "lot"] });
      qc.invalidateQueries({ queryKey: ["factory", "stock"] });
      setOpeningReleaseNotice(
        `✅ Đã giải phóng ${res.released_lots} lô tồn đầu kỳ sang Đã duyệt (RELEASED)` +
          (res.cancelled_tests > 0 ? `, hủy ${res.cancelled_tests} phiếu QC chưa duyệt` : "") +
          ` và chuyển ${res.moved_balances} dòng tồn kho từ khu Biệt trữ (BT) sang Kệ chính (${res.transfer_docs} phiếu PUTAWAY)!`
      );
    },
  });

  const [testSearch, setTestSearch] = useState("");
  const [testSearchEditable, setTestSearchEditable] = useState(false);
  const [coaSearch, setCoaSearch] = useState("");
  const [coaSearchEditable, setCoaSearchEditable] = useState(false);

  const queue: any[] = qaOps.data?.reception_queue ?? [];
  const allLots: any[] = qaOps.data?.all_lots ?? queue;
  const qaStaffList: Array<{ user_id: number; employee_code: string; full_name: string; display_name: string; position: string; label: string }> =
    qaOps.data?.qa_staff ?? [];
  const hasActiveTicket = (q: any) => Boolean(q.latest_test_id && q.latest_test_status !== "CANCELLED");
  const unticketedQueue = queue.filter((q) => !hasActiveTicket(q));
  const ticketedQueue = queue.filter((q) => hasActiveTicket(q));
  const visibleBaseQueue = showTicketedInQueue ? queue : unticketedQueue;
  const filteredQueue = queueFilter === "ALL" ? visibleBaseQueue : visibleBaseQueue.filter((q) => q.qc_category === queueFilter);
  const queuePg = usePagination(filteredQueue, 15, [queueFilter, showTicketedInQueue]);
  const filteredTests = (list.data ?? []).filter((r: any) => {
    const q = testSearch.trim().toLowerCase();
    if (!q) return true;
    const hay = [
      r.code,
      r.lot_code,
      r.device_serial_no,
      r.item_code,
      r.item_name,
      r.order_code,
      r.sequence_code,
      r.sequence_name,
      r.spec_code,
      r.coa_code,
      r.assigned_qa_name,
      r.qc_category,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
  const filteredCoas = (qaOps.data?.issued_coas ?? []).filter((c: any) => {
    const q = coaSearch.trim().toLowerCase();
    if (!q) return true;
    const hay = [
      c.code,
      c.qc_test_code,
      c.lot_code,
      c.product_code,
      c.item_code,
      c.product_name,
      c.item_name,
      c.order_code,
      c.tccs_code,
      c.tested_by_name,
      c.approved_by_name,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
  const testsPg = usePagination(filteredTests, 15, [status, testSearch]);
  const coasPg = usePagination(filteredCoas, 15, [coaSearch]);
  const openingQueueCount = queue.filter((q) => q.origin === "OPENING").length;
  const canReleaseOpening = Boolean(me.data?.is_root || me.data?.permissions?.includes("inv.lot.release"));

  const changeSpecMut = useMutation({
    mutationFn: (payload: { test_id: string; spec_id: string }) =>
      api("/api/factory/qms/ops", {
        method: "POST",
        json: {
          op: "change_test_spec",
          test_id: payload.test_id,
          spec_id: payload.spec_id,
        },
      }),
    onSuccess: (_res, vars) => {
      qc.invalidateQueries({ queryKey: ["factory", "qc-tests"] });
      qc.invalidateQueries({ queryKey: ["factory", "qc-test", vars.test_id] });
      qc.invalidateQueries({ queryKey: ["factory", "qa-ops"] });
    },
  });

  const renderInlineDetailPanel = (testId: string) => (
    <QcDetailPanel
      key={testId}
      id={testId}
      specs={specsList.data ?? []}
      standards={qaOps.data?.standards ?? []}
      standardUsages={qaOps.data?.standard_usages ?? []}
      formsConfig={formsConfig}
      issuedCoas={qaOps.data?.issued_coas ?? []}
      onClose={() => {
        setSelected(null);
        setSelectedAnchorId(null);
      }}
    />
  );

  const isQueueRowSelected = (q: any) =>
    Boolean(
      selected &&
        selectedSource === "queue" &&
        (selectedAnchorId === q.lot_id || q.latest_test_id === selected)
    );

  const isRenderedInlineInQueue = Boolean(selected && selectedSource === "queue" && filteredQueue.some(isQueueRowSelected));
  const isRenderedInlineInList = Boolean(
    selected && selectedSource === "list" && (list.data ?? []).some((r) => r.id === selected)
  );
  const isRenderedInlineInCoa = Boolean(
    selected &&
      selectedSource === "coa" &&
      (qaOps.data?.issued_coas ?? []).some(
        (c: any) => c.qc_test_id === selected && (!selectedAnchorId || c.id === selectedAnchorId)
      )
  );

  return (
    <div className="flex flex-col gap-3">
      {/* Unified 1-Stop QC Reception Queue */}
      <Card
        title="📥 Bước 1: Trung tâm Tiếp nhận Yêu cầu QC Một Cửa (Lô mới chờ tiếp nhận & lập phiếu IQC · IPQC · FQC)"
        actions={
          <div className="flex flex-wrap gap-1.5">
            {(["ALL", "IQC", "IPQC", "FQC"] as const).map((cat) => {
              const cnt = cat === "ALL" ? visibleBaseQueue.length : visibleBaseQueue.filter((q) => q.qc_category === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setQueueFilter(cat)}
                  className={`px-2.5 py-1 rounded-xl text-xs font-bold border cursor-pointer transition-colors ${
                    queueFilter === cat
                      ? "bg-sky-700 text-white border-sky-700"
                      : "bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                  }`}
                >
                  {cat === "ALL" ? "Chờ lập phiếu QC" : cat} ({cnt})
                </button>
              );
            })}
            {ticketedQueue.length > 0 && (
              <button
                type="button"
                onClick={() => setShowTicketedInQueue((v) => !v)}
                className={`px-2.5 py-1 rounded-xl text-xs font-bold border cursor-pointer transition-colors ${
                  showTicketedInQueue
                    ? "bg-indigo-600 text-white border-indigo-600"
                    : "bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100"
                }`}
                title="Các lô/máy đã có mã phiếu QC (QCxxxx) tự động chuyển xuống Bảng 2 bên dưới để tránh hiện trùng ở 2 nơi. Bấm nếu muốn hiện lại trên Bảng 1."
              >
                {showTicketedInQueue
                  ? `▲ Ẩn ${ticketedQueue.length} lô đã có phiếu QC`
                  : `👁️ Hiện cả ${ticketedQueue.length} lô đã chuyển xuống Bảng 2`}
              </button>
            )}
            {canReleaseOpening && openingQueueCount > 0 && (
              <Button
                variant="secondary"
                className="!border-amber-300 dark:!border-amber-800 !bg-amber-50 dark:!bg-amber-950/50 !text-amber-800 dark:!text-amber-200 hover:!bg-amber-100 dark:hover:!bg-amber-900/60"
                disabled={releaseOpeningMut.isPending}
                onClick={() => {
                  const reason = window.prompt(
                    "Xác nhận giải phóng toàn bộ lô tồn kho đầu kỳ (OPENING) không qua IQC và tự động chuyển từ khu Biệt trữ (BT) sang Kệ chính.\nNhập lý do lưu vết Audit:",
                    "Nguyên liệu nhập lần đầu lên hệ thống đã được đánh giá chất lượng trước đó"
                  );
                  if (reason === null) return;
                  setOpeningReleaseNotice(null);
                  releaseOpeningMut.mutate(
                    reason.trim() || "Nguyên liệu nhập lần đầu lên hệ thống đã được đánh giá chất lượng trước đó"
                  );
                }}
              >
                {releaseOpeningMut.isPending
                  ? "Đang giải phóng tồn đầu kỳ..."
                  : `⚡ Giải phóng tồn đầu kỳ (${openingQueueCount} lô — Bỏ qua IQC)`}
              </Button>
            )}
            <Button onClick={() => setShowProactiveForm(!showProactiveForm)}>+ Tạo Phiếu QC Chủ động</Button>
          </div>
        }
      >
        <ErrorNote error={qaOps.error ?? receiveLotMut.error ?? releaseOpeningMut.error} />
        {openingReleaseNotice && (
          <div className="mb-3 px-3 py-2 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
            {openingReleaseNotice}
          </div>
        )}

        {showProactiveForm && (
          <form
            className="grid gap-2 sm:grid-cols-6 items-end p-3 mb-3 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/40 dark:bg-sky-950/20"
            onSubmit={(e) => {
              e.preventDefault();
              const chosenQa = qaStaffList.find((s) => String(s.user_id) === proactiveQaStaffId);
              receiveLotMut.mutate({
                lot_id: proactiveLotId,
                test_kind: proactiveKind,
                spec_id: proactiveSpecId || null,
                qa_assignee_id: chosenQa ? chosenQa.user_id : null,
                qa_assignee_name: chosenQa ? chosenQa.label : null,
                _source: "queue",
              });
            }}
          >
            <div className="sm:col-span-2">
              <Field label="Chọn Lô Nguyên vật liệu / Bán thành phẩm / Thành phẩm cần kiểm nghiệm *">
                <select className={inputClass} value={proactiveLotId} onChange={(e) => setProactiveLotId(e.target.value)} required>
                  <option value="">-- Chọn lô hàng trong nhà máy --</option>
                  {allLots.map((q) => (
                    <option key={q.lot_id} value={q.lot_id}>
                      Lô {q.lot_code} [{q.lot_status}] — {q.item_code} {q.item_name} ({q.item_type})
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label="Loại hình Kiểm nghiệm QC *">
              <select className={inputClass} value={proactiveKind} onChange={(e) => setProactiveKind(e.target.value as any)}>
                <option value="IQC">IQC — Kiểm tra Nguyên liệu đầu vào</option>
                <option value="IPQC">IPQC — Kiểm tra Bán thành phẩm</option>
                <option value="FQC">FQC — Kiểm tra Thành phẩm</option>
                <option value="RELEASE">RELEASE — Duyệt xuất xưởng</option>
                <option value="STABILITY">STABILITY — Kiểm tra Độ ổn định</option>
              </select>
            </Field>
            <Field label="Tiêu chuẩn QC áp dụng (Spec)">
              <select className={inputClass} value={proactiveSpecId} onChange={(e) => setProactiveSpecId(e.target.value)}>
                <option value="">-- Tự động lấy theo sản phẩm đã gán --</option>
                {(specsList.data ?? []).map((sp: any) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.code} v{sp.spec_version} — {sp.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="🛡️ QA phụ trách">
              <select className={inputClass} value={proactiveQaStaffId} onChange={(e) => setProactiveQaStaffId(e.target.value)}>
                <option value="">-- Chọn nhân sự QA/QC phụ trách --</option>
                {qaStaffList.map((s) => (
                  <option key={s.user_id} value={String(s.user_id)}>
                    {s.label}
                  </option>
                ))}
              </select>
            </Field>
            <Button type="submit" disabled={receiveLotMut.isPending}>🧪 Tiếp nhận & Mở Phiếu QC</Button>
          </form>
        )}

        {selected && selectedSource === "queue" && !isRenderedInlineInQueue && (
          <div className="mb-3">{renderInlineDetailPanel(selected)}</div>
        )}

        {filteredQueue.length === 0 ? (
          ticketedQueue.length > 0 && !showTicketedInQueue ? (
            <div className="px-3.5 py-2.5 rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-900 dark:text-emerald-200 flex flex-wrap items-center justify-between gap-2">
              <span>
                ✅ Toàn bộ <strong>{ticketedQueue.length} yêu cầu QC hiện tại</strong> đều đã được cấp Mã phiếu kiểm nghiệm (<code>QCxxxx</code>) và tự động chuyển xuống <strong>Bảng 2: Danh sách Phiếu Kiểm nghiệm Chất lượng</strong> ngay bên dưới để cập nhật kết quả &amp; phê duyệt (không hiển thị trùng ở 2 bảng).
              </span>
              <button
                type="button"
                onClick={() => setShowTicketedInQueue(true)}
                className="px-2.5 py-1 rounded-lg font-bold bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 cursor-pointer shrink-0"
              >
                👁️ Xem {ticketedQueue.length} lô này tại Bảng 1
              </button>
            </div>
          ) : (
            <Empty>Hiện không có lô hàng mới nào đang chờ tiếp nhận lập phiếu QC trong hàng đợi này.</Empty>
          )
        ) : (
          <>
          <Table head={["Phân loại QC", "Số Lô / Serial", "Mã & Tên Vật tư / BTP / Thành phẩm", "Số lượng · Kho", "Hạn dùng", "Trạng thái", "🛡️ QA phụ trách", "Phiếu QC hiện tại", "Thao tác tại QC"]}>
            {queuePg.paged.map((q) => {
              const rowExpanded = isQueueRowSelected(q);
              const isDeviceRow = q.queue_entity_type === "DEVICE_UNIT";
              const currentQaIdStr =
                queueAssigneeDraft[q.lot_id] ??
                (q.qa_assignee_id ? String(q.qa_assignee_id) : "");
              return (
                <Fragment key={`${q.queue_entity_type || "LOT"}_${q.lot_id}`}>
                  <tr className={rowExpanded ? "bg-sky-50/70 dark:bg-sky-950/30" : ""}>
                    <td className="py-2 pr-3">
                      <StatusBadge status={QC_CATEGORY_LABEL[q.qc_category]?.badge ?? "QUARANTINE"} label={q.qc_category} />
                    </td>
                    <td className="py-2 pr-3 font-mono font-semibold text-sky-700 dark:text-sky-400">
                      {isDeviceRow ? `🖥️ S/N: ${q.lot_code}` : q.lot_code}
                      {q.mfr_lot_no && (
                        <div className="text-[11px] text-slate-400">
                          {isDeviceRow ? `Lệnh: ${q.mfr_lot_no}` : `NSX: ${q.mfr_lot_no}`}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      <div className="font-semibold">{q.item_code} — {q.item_name}</div>
                      <div className="text-[11px] text-slate-500">Nguồn: {q.origin} · Loại: {q.item_type}</div>
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {fmtQty(q.qty_on_hand)} {q.base_uom}
                      <div className="text-[11px] text-slate-400">{q.warehouse_locations || "—"}</div>
                    </td>
                    <td className="py-2 pr-3 font-mono whitespace-nowrap">{fmtDate(q.expiry_date)}</td>
                    <td className="py-2 pr-3">
                      <StatusBadge status={q.lot_status} label={q.lot_status === "QUARANTINE" ? "Biệt trữ chờ lấy mẫu" : "Đang kiểm QC"} />
                    </td>
                    <td className="py-2 pr-3 min-w-[200px]">
                      <select
                        className={`${inputClass} !py-1 !px-2 !text-xs font-semibold ${
                          !currentQaIdStr && !q.qa_assignee_name ? "border-amber-400 dark:border-amber-700" : ""
                        }`}
                        value={currentQaIdStr}
                        disabled={assignQcStaffMut.isPending}
                        onChange={(e) => {
                          const nextUidStr = e.target.value;
                          setQueueAssigneeDraft((prev) => ({ ...prev, [q.lot_id]: nextUidStr }));
                          const staffObj = qaStaffList.find((s) => String(s.user_id) === nextUidStr);
                          assignQcStaffMut.mutate({
                            test_id: q.latest_test_id || null,
                            lot_id: isDeviceRow ? null : q.lot_id,
                            unit_id: isDeviceRow ? q.unit_id || q.lot_id : null,
                            qa_assignee_id: staffObj ? staffObj.user_id : null,
                            qa_assignee_name: staffObj ? staffObj.label : null,
                          });
                        }}
                      >
                        <option value="">{q.qa_assignee_name ? `🛡️ ${q.qa_assignee_name}` : "-- Chọn QA phụ trách --"}</option>
                        {qaStaffList.map((s) => (
                          <option key={s.user_id} value={String(s.user_id)}>
                            🛡️ {s.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 pr-3">
                      {q.latest_test_code ? (
                        <button
                          type="button"
                          className="font-mono font-semibold text-sky-700 dark:text-sky-400 underline cursor-pointer"
                          onClick={() => openTestInline(q.latest_test_id, "queue", q.lot_id)}
                        >
                          {q.latest_test_code} ({QC_STATUS_LABEL[q.latest_test_status] ?? q.latest_test_status})
                        </button>
                      ) : (
                        <span className="text-slate-400 text-xs">Chưa lập phiếu</span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {q.latest_test_id ? (
                        <Button
                          variant={rowExpanded ? "secondary" : "ghost"}
                          onClick={() => openTestInline(q.latest_test_id, "queue", q.lot_id)}
                        >
                          {rowExpanded ? "Đóng phiếu QC ▲" : "📝 Cập nhật KQ QC ▼"}
                        </Button>
                      ) : (
                        <Button
                          onClick={() => {
                            const chosenStaff = qaStaffList.find((s) => String(s.user_id) === currentQaIdStr);
                            receiveLotMut.mutate({
                              lot_id: isDeviceRow ? undefined : q.lot_id,
                              unit_id: isDeviceRow ? q.unit_id || q.lot_id : null,
                              test_kind: q.qc_category,
                              qa_assignee_id: chosenStaff ? chosenStaff.user_id : q.qa_assignee_id ?? null,
                              qa_assignee_name: chosenStaff ? chosenStaff.label : q.qa_assignee_name ?? null,
                              _source: "queue",
                            });
                          }}
                          disabled={receiveLotMut.isPending}
                        >
                          🧪 Tiếp nhận & Lập phiếu {q.qc_category}
                        </Button>
                      )}
                    </td>
                  </tr>
                  {rowExpanded && selected && (
                    <tr className="bg-sky-50/40 dark:bg-sky-950/20">
                      <td colSpan={9} className="p-3 border-b-2 border-sky-400 dark:border-sky-700">
                        {renderInlineDetailPanel(selected)}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </Table>
          <Pager page={queuePg.page} pageSize={queuePg.pageSize} total={queuePg.total} onPage={queuePg.setPage} />
          </>
        )}
      </Card>

      <Card
        title={`🧪 Bước 2: Danh sách Phiếu Kiểm nghiệm Chất lượng (IQC / IPQC / FQC / Stability — Nhập kết quả & Duyệt cấp COA)${
          testSearch.trim() ? ` (${filteredTests.length}/${(list.data ?? []).length})` : ""
        }`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <input
                type="search"
                name="qc_test_filter_query"
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
                readOnly={!testSearchEditable}
                onMouseDown={() => setTestSearchEditable(true)}
                onFocus={() => setTestSearchEditable(true)}
                onBlur={() => setTestSearchEditable(false)}
                className={`${inputClass} !w-64 !pr-7 !text-xs`}
                value={testSearch}
                onChange={(e) => setTestSearch(e.target.value)}
                placeholder="🔍 Tìm mã phiếu QC, mã hàng, số lô, COA..."
                aria-label="Tìm phiếu kiểm nghiệm"
              />
              {testSearch && (
                <button
                  type="button"
                  onClick={() => setTestSearch("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs font-bold cursor-pointer"
                  title="Xóa từ khóa"
                >
                  ✕
                </button>
              )}
            </div>
            <select className={`${inputClass} w-52`} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Lọc trạng thái">
              <option value="">Đang mở (cần xử lý)</option>
              <option value="REVIEWED">Đã duyệt (PASS / FAIL)</option>
              <option value="CANCELLED">Đã hủy</option>
            </select>
          </div>
        }
      >
        <ErrorNote error={list.error ?? changeSpecMut.error ?? assignQcStaffMut.error ?? reopenTestMut.error} />
        {selected && selectedSource === "list" && !isRenderedInlineInList && (
          <div className="mb-3">{renderInlineDetailPanel(selected)}</div>
        )}
        {filteredTests.length === 0 && (
          <Empty>{testSearch.trim() ? `Không tìm thấy phiếu QC nào khớp "${testSearch.trim()}".` : "Không có phiếu QC nào."}</Empty>
        )}
        {filteredTests.length > 0 && (
          <>
          <Table head={["Mã phiếu", "Đối tượng (Lô NVL / BTP / Thành phẩm)", "Loại QC", "Tiêu chuẩn áp dụng", "🛡️ QA phụ trách", "Trạng thái", "Kết luận", "COA (Do QC cấp)", "Thao tác"]}>
            {testsPg.paged.map((r) => {
              const rowExpanded = selected === r.id && selectedSource === "list";
              return (
                <Fragment key={r.id}>
                  <tr
                    className={`cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 ${
                      rowExpanded ? "bg-sky-50/70 dark:bg-sky-950/30" : ""
                    }`}
                    onClick={() => openTestInline(r.id, "list", r.id)}
                  >
                    <td className="py-2 pr-3 font-mono font-semibold text-sky-700 dark:text-sky-400">{r.code}</td>
                    <td className="py-2 pr-3">
                      {r.entity_type === "DEVICE_UNIT" || r.device_serial_no ? (
                        <div className="flex flex-col gap-0.5">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            🖥️ Serial <span className="font-mono text-sky-700 dark:text-sky-300">{r.device_serial_no ?? r.lot_code}</span>
                            {" · "}
                            {r.item_code} {r.item_name}
                            {r.device_revision_code ? ` (Rev ${r.device_revision_code})` : ""}
                            {r.order_code ? ` · Lệnh ${r.order_code}` : ""}
                          </div>
                          <div className="text-[11px] flex flex-wrap items-center gap-1.5">
                            {r.trial_attachment_name ? (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-semibold">
                                📎 Phiếu thử nghiệm: {r.trial_attachment_name}
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-semibold">
                                ⚠️ Chưa đính kèm file phiếu thử nghiệm
                              </span>
                            )}
                            {r.trial_nas_path && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono">
                                📁 NAS: {r.trial_nas_path}
                              </span>
                            )}
                          </div>
                        </div>
                      ) : r.lot_code ? (
                        `Lô ${r.lot_code} · ${r.item_code} ${r.item_name}${r.order_code ? ` (${r.order_code})` : ""}`
                      ) : r.sequence_code ? (
                        `Oligo ${r.sequence_code} · ${r.sequence_name}`
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2 pr-3 font-mono font-semibold">{r.test_kind}</td>
                    <td className="py-2 pr-3 font-mono" onClick={(e) => e.stopPropagation()}>
                      {r.status !== "REVIEWED" && r.status !== "CANCELLED" && (specsList.data ?? []).length > 0 ? (
                        <select
                          className={`${inputClass} !py-1 !px-2 !text-xs font-mono font-bold text-sky-800 dark:text-sky-300 max-w-[230px] cursor-pointer`}
                          title={`Đang áp dụng: ${r.spec_code} — ${r.spec_name}. Bấm để đổi sang tiêu chuẩn QC khác (VD: TC0005).`}
                          value={r.spec_id ?? (specsList.data ?? []).find((s: any) => s.code === r.spec_code)?.id ?? ""}
                          disabled={changeSpecMut.isPending}
                          onChange={(e) => {
                            const nextSpecId = e.target.value;
                            if (nextSpecId && nextSpecId !== r.spec_id) {
                              changeSpecMut.mutate({ test_id: r.id, spec_id: nextSpecId });
                            }
                          }}
                        >
                          {(specsList.data ?? [])
                            .filter((sp: any) => sp.status === "EFFECTIVE")
                            .map((sp: any) => (
                              <option key={sp.id} value={sp.id}>
                                {sp.code} — {sp.name}
                              </option>
                            ))}
                        </select>
                      ) : (
                        <span title={r.spec_name}>{r.spec_code}</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 min-w-[190px]" onClick={(e) => e.stopPropagation()}>
                      {r.status !== "REVIEWED" && qaStaffList.length > 0 ? (
                        <select
                          className={`${inputClass} !py-1 !px-2 !text-xs font-semibold ${
                            !r.qa_assignee_id && !r.qa_assignee_name ? "border-amber-400 dark:border-amber-700" : ""
                          }`}
                          value={r.qa_assignee_id ? String(r.qa_assignee_id) : ""}
                          disabled={assignQcStaffMut.isPending}
                          onChange={(e) => {
                            const nextUidStr = e.target.value;
                            const staffObj = qaStaffList.find((s) => String(s.user_id) === nextUidStr);
                            assignQcStaffMut.mutate({
                              test_id: r.id,
                              qa_assignee_id: staffObj ? staffObj.user_id : null,
                              qa_assignee_name: staffObj ? staffObj.label : null,
                            });
                          }}
                        >
                          <option value="">{r.qa_assignee_name ? `🛡️ ${r.qa_assignee_name}` : "-- Chọn QA phụ trách --"}</option>
                          {qaStaffList.map((s) => (
                            <option key={s.user_id} value={String(s.user_id)}>
                              🛡️ {s.label}
                            </option>
                          ))}
                        </select>
                      ) : r.qa_assignee_name ? (
                        <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">🛡️ {r.qa_assignee_name}</span>
                      ) : (
                        <span className="text-slate-400 text-xs">—</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">{QC_STATUS_LABEL[r.status]}</td>
                    <td className="py-2 pr-3">
                      {r.overall_result ? (
                        <StatusBadge
                          status={r.overall_result === "PASS" ? "RELEASED" : "REJECTED"}
                          label={r.overall_result === "PASS" ? "Đạt" : "Không đạt"}
                        />
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2 pr-3 font-mono text-xs">
                      {r.coa_code ? (
                        <span className="px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-bold">
                          📜 {r.coa_code}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center gap-1.5">
                        {(r.status === "CANCELLED" || (r.status === "REVIEWED" && (r.entity_type === "DEVICE_UNIT" || r.device_serial_no))) && (
                          <Button
                            variant="secondary"
                            disabled={reopenTestMut.isPending}
                            onClick={() => reopenTestMut.mutate(r.id)}
                          >
                            {r.status === "REVIEWED" ? "🔄 Chuyển lại chờ QC" : "🔄 Mở lại phiếu"}
                          </Button>
                        )}
                        <Button
                          variant={rowExpanded ? "secondary" : "ghost"}
                          onClick={() => openTestInline(r.id, "list", r.id)}
                        >
                          {rowExpanded ? "Đóng phiếu ▲" : "📝 Cập nhật KQ QC ▼"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                  {rowExpanded && (
                    <tr className="bg-sky-50/40 dark:bg-sky-950/20">
                      <td colSpan={9} className="p-3 border-b-2 border-sky-400 dark:border-sky-700">
                        {renderInlineDetailPanel(r.id)}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </Table>
          <Pager page={testsPg.page} pageSize={testsPg.pageSize} total={testsPg.total} onPage={testsPg.setPage} />
          </>
        )}
      </Card>

      {/* Official COA Issuance Registry at QA/QC */}
      <Card
        title={`📜 Sổ Cấp Phát Giấy Chứng Nhận Phân Tích (COA) — Do Phòng QA/QC Cấp & Ánh Xạ Sang Sản Xuất / Kinh Doanh (${
          coaSearch.trim()
            ? `${filteredCoas.length}/${(qaOps.data?.issued_coas ?? []).length}`
            : (qaOps.data?.issued_coas ?? []).length
        })`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <input
                type="search"
                name="qc_coa_filter_query"
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
                readOnly={!coaSearchEditable}
                onMouseDown={() => setCoaSearchEditable(true)}
                onFocus={() => setCoaSearchEditable(true)}
                onBlur={() => setCoaSearchEditable(false)}
                className={`${inputClass} !w-64 !pr-7 !text-xs`}
                value={coaSearch}
                onChange={(e) => setCoaSearch(e.target.value)}
                placeholder="🔍 Tìm số COA, mã hàng, số lô, lệnh SX..."
                aria-label="Tìm COA"
              />
              {coaSearch && (
                <button
                  type="button"
                  onClick={() => setCoaSearch("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs font-bold cursor-pointer"
                  title="Xóa từ khóa"
                >
                  ✕
                </button>
              )}
            </div>
            <Button variant="ghost" onClick={() => setShowCoaTemplateConfig((v) => !v)}>
              ⚙️ {showCoaTemplateConfig ? "Đóng Cài đặt Biểu mẫu QC & COA" : "Cài đặt Mẫu Phiếu trả KQ QC, Mẫu COA & Chữ ký Nhân viên"}
            </Button>
          </div>
        }
      >
        <ErrorNote error={saveTplMut.error ?? updateCoaMut.error} />
        {coaNotice && (
          <div className="mb-3 p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-200 flex items-center justify-between">
            <span>{coaNotice}</span>
            <button type="button" className="text-emerald-600 underline ml-2 cursor-pointer" onClick={() => setCoaNotice(null)}>
              Đóng
            </button>
          </div>
        )}

        {showCoaTemplateConfig && (
          <form
            className="mb-4 p-4 rounded-xl border border-sky-300 dark:border-sky-800 bg-sky-50/40 dark:bg-sky-950/20 space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              saveTplMut.mutate(formsConfig);
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200 dark:border-sky-800 pb-3">
              <div>
                <div className="text-xs font-extrabold uppercase text-sky-800 dark:text-sky-300">
                  ⚙️ Cài đặt 2 Biểu mẫu Chuẩn Phòng QC (Phiếu trả KQ QC `BM-QC-TR-01` &amp; Phiếu COA `BM-QC-COA-01`) + Chữ ký Nhân viên
                </div>
                <div className="text-[11px] text-slate-500">
                  Thiết lập chuẩn 2 mẫu đang áp dụng tại Chi nhánh Long Hậu, hỗ trợ xuất COA Tiếng Việt / Tiếng Anh / Song ngữ kèm chữ ký tay từng nhân viên QC.
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    const synced = normalizeQcFormsConfig(null, null, qaOps.data?.qa_personnel);
                    setFormsConfig(synced);
                    setSigUploadNotice(
                      `Đã nạp lại chuẩn 2 Mẫu ABT Long Hậu & ${synced.staff_signatures.length} nhân sự QC/QA theo mã nhân sự (NV-ABT-xxx). Bấm 'Lưu Cấu hình' để áp dụng.`
                    );
                  }}
                >
                  ⚡ Khôi phục chuẩn 2 Mẫu ABT Long Hậu
                </Button>
                <Button type="submit" disabled={saveTplMut.isPending}>
                  💾 Lưu Cấu hình Mẫu &amp; Chữ ký
                </Button>
                <Button type="button" variant="ghost" onClick={() => setShowCoaTemplateConfig(false)}>
                  Hủy
                </Button>
              </div>
            </div>

            {/* PHẦN I: THÔNG TIN PHÁP NHÂN & HEADER DÙNG CHUNG */}
            <div className="space-y-2">
              <div className="text-xs font-extrabold uppercase text-blue-900 dark:text-sky-300">
                I. Thông tin Pháp nhân, Địa chỉ &amp; Tiêu chuẩn ISO (Dùng chung cho cả 2 biểu mẫu)
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Tên Công ty (Tiếng Việt) *">
                  <input
                    className={inputClass}
                    value={formsConfig.company_name_vi}
                    onChange={(e) => setFormsConfig({ ...formsConfig, company_name_vi: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Tên Công ty (Tiếng Anh) *">
                  <input
                    className={inputClass}
                    value={formsConfig.company_name_en}
                    onChange={(e) => setFormsConfig({ ...formsConfig, company_name_en: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Địa chỉ (Tiếng Việt)">
                  <input
                    className={inputClass}
                    value={formsConfig.address_vi}
                    onChange={(e) => setFormsConfig({ ...formsConfig, address_vi: e.target.value })}
                  />
                </Field>
                <Field label="Địa chỉ (Tiếng Anh)">
                  <input
                    className={inputClass}
                    value={formsConfig.address_en}
                    onChange={(e) => setFormsConfig({ ...formsConfig, address_en: e.target.value })}
                  />
                </Field>
                <Field label="Số điện thoại">
                  <input
                    className={inputClass}
                    value={formsConfig.phone}
                    onChange={(e) => setFormsConfig({ ...formsConfig, phone: e.target.value })}
                  />
                </Field>
                <Field label="Email liên hệ">
                  <input
                    className={inputClass}
                    value={formsConfig.email}
                    onChange={(e) => setFormsConfig({ ...formsConfig, email: e.target.value })}
                  />
                </Field>
                <Field label="Dòng chứng nhận ISO (Tiếng Việt / Song ngữ)">
                  <input
                    className={inputClass}
                    value={formsConfig.iso_badge_vi}
                    onChange={(e) => setFormsConfig({ ...formsConfig, iso_badge_vi: e.target.value })}
                  />
                </Field>
                <Field label="Dòng chứng nhận ISO (Tiếng Anh)">
                  <input
                    className={inputClass}
                    value={formsConfig.iso_badge_en}
                    onChange={(e) => setFormsConfig({ ...formsConfig, iso_badge_en: e.target.value })}
                  />
                </Field>
              </div>
              <Field label="Ghi chú chân trang (Footer Note)">
                <input
                  className={inputClass}
                  value={formsConfig.footer_note}
                  onChange={(e) => setFormsConfig({ ...formsConfig, footer_note: e.target.value })}
                />
              </Field>
            </div>

            {/* PHẦN II: MẪU 1 — PHIẾU TRẢ KẾT QUẢ KIỂM NGHIỆM QC (BM-QC-TR-01) */}
            <div className="pt-3 border-t border-sky-200 dark:border-sky-800 space-y-3">
              <div>
                <div className="text-xs font-extrabold uppercase text-blue-900 dark:text-sky-300">
                  II. Cài đặt Mẫu 1 — Phiếu Trả Kết Quả Kiểm Nghiệm Chất Lượng ({formsConfig.qc_report.form_code})
                </div>
                <div className="text-[11px] text-slate-500">
                  Hiển thị chi tiết từng chỉ tiêu thử nghiệm, phương pháp kiểm tra, thiết bị đo chuyên dụng, yêu cầu kỹ thuật và giá trị đo thực tế.
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Mã biểu mẫu Phiếu KQ QC">
                  <input
                    className={inputClass}
                    value={formsConfig.qc_report.form_code}
                    onChange={(e) =>
                      setFormsConfig({
                        ...formsConfig,
                        qc_report: { ...formsConfig.qc_report, form_code: e.target.value },
                      })
                    }
                  />
                </Field>
                <Field label="Tiền tố mã phiếu KQ (VD: TR-)">
                  <input
                    className={inputClass}
                    value={formsConfig.qc_report.doc_prefix}
                    onChange={(e) =>
                      setFormsConfig({
                        ...formsConfig,
                        qc_report: { ...formsConfig.qc_report, doc_prefix: e.target.value },
                      })
                    }
                  />
                </Field>
                <Field label="Tiêu đề chính (EN)">
                  <input
                    className={inputClass}
                    value={formsConfig.qc_report.title_en}
                    onChange={(e) =>
                      setFormsConfig({
                        ...formsConfig,
                        qc_report: { ...formsConfig.qc_report, title_en: e.target.value },
                      })
                    }
                  />
                </Field>
                <Field label="Tiêu đề phụ (VI)">
                  <input
                    className={inputClass}
                    value={formsConfig.qc_report.title_vi}
                    onChange={(e) =>
                      setFormsConfig({
                        ...formsConfig,
                        qc_report: { ...formsConfig.qc_report, title_vi: e.target.value },
                      })
                    }
                  />
                </Field>
              </div>
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formsConfig.qc_report.show_equipment_in_method}
                  onChange={(e) =>
                    setFormsConfig({
                      ...formsConfig,
                      qc_report: { ...formsConfig.qc_report, show_equipment_in_method: e.target.checked },
                    })
                  }
                />
                Hiển thị dòng &quot;Thiết bị:&quot; màu xanh ngay dưới dòng &quot;Phương pháp:&quot; trong bảng Kết quả Phiếu QC
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Nội dung Kết luận khi ĐẠT (Phiếu KQ QC)">
                  <textarea
                    rows={2}
                    className={inputClass}
                    value={formsConfig.qc_report.conclusion_pass_bi}
                    onChange={(e) =>
                      setFormsConfig({
                        ...formsConfig,
                        qc_report: { ...formsConfig.qc_report, conclusion_pass_bi: e.target.value },
                      })
                    }
                  />
                </Field>
                <Field label="Nội dung Kết luận khi KHÔNG ĐẠT (Phiếu KQ QC)">
                  <textarea
                    rows={2}
                    className={inputClass}
                    value={formsConfig.qc_report.conclusion_fail_bi}
                    onChange={(e) =>
                      setFormsConfig({
                        ...formsConfig,
                        qc_report: { ...formsConfig.qc_report, conclusion_fail_bi: e.target.value },
                      })
                    }
                  />
                </Field>
              </div>
            </div>

            {/* PHẦN III: DANH MỤC MẪU COA THEO NHÓM SẢN PHẨM (9 MẪU CHUẨN + TÙY THÊM MẪU MỚI) */}
            <div className="pt-3 border-t border-sky-200 dark:border-sky-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-extrabold uppercase text-blue-900 dark:text-sky-300">
                    III. Quản lý Các Mẫu COA Theo Nhóm Sản Phẩm ({formsConfig.coa_templates.length} mẫu) &amp; Ngôn ngữ xuất
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Mỗi nhóm sản phẩm (Kit phổ biến, OEM HN / TBR / Celltek / Medi / Metalab, Hóa chất tự pha, Chứng dương, Vật tư nguyên liệu) có mẫu COA riêng với câu chữ, tiêu đề, số HĐ gia công và trường thông tin riêng.
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    const rawKey = window.prompt("Nhập mã định danh mẫu COA mới (VD: OEM_ABC, KIT_EXPORT):");
                    if (!rawKey) return;
                    const key = rawKey.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
                    if (!key) return;
                    if (formsConfig.coa_templates.some((t) => t.key === key)) {
                      window.alert("Mã mẫu COA này đã tồn tại!");
                      setActiveTplKey(key);
                      return;
                    }
                    const name = window.prompt("Nhập tên hiển thị của mẫu COA:", `COA ${key}`) || `COA ${key}`;
                    const baseTpl = resolveCoaTemplate(formsConfig, "STANDARD");
                    const newTpl: CoaTemplateVariant = {
                      ...structuredClone(baseTpl),
                      key,
                      name: name.trim(),
                      category: key.startsWith("OEM") ? "OEM" : "STANDARD",
                      form_code: `BM-QC-COA-${key}`,
                      note: "Mẫu COA tùy chỉnh do Phòng QC tạo thêm.",
                      match_item_types: [],
                      match_product_prefixes: [],
                      match_product_codes: [],
                    };
                    setFormsConfig({
                      ...formsConfig,
                      coa_templates: [...formsConfig.coa_templates, newTpl],
                    });
                    setActiveTplKey(key);
                  }}
                >
                  + Tạo thêm Mẫu COA mới
                </Button>
              </div>

              {/* Template selector pills */}
              <div className="flex flex-wrap gap-1.5">
                {formsConfig.coa_templates.map((tpl) => (
                  <button
                    key={tpl.key}
                    type="button"
                    onClick={() => setActiveTplKey(tpl.key)}
                    className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border cursor-pointer transition-colors ${
                      activeTplKey === tpl.key
                        ? "bg-blue-800 text-white border-blue-800 shadow-xs"
                        : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {tpl.name} <span className="opacity-75 font-mono text-[10px]">({tpl.form_code})</span>
                  </button>
                ))}
              </div>

              {(() => {
                const tplIdx = Math.max(
                  0,
                  formsConfig.coa_templates.findIndex((t) => t.key === activeTplKey)
                );
                const tpl = formsConfig.coa_templates[tplIdx] ?? formsConfig.coa_templates[0];
                if (!tpl) return null;

                const updateActiveTpl = (patch: Partial<CoaTemplateVariant>) => {
                  const nextList = [...formsConfig.coa_templates];
                  const updated = { ...tpl, ...patch };
                  nextList[tplIdx] = updated;
                  // Đồng bộ mẫu STANDARD với formsConfig.coa để giữ tương thích ngược
                  const nextCoa =
                    updated.key === "STANDARD"
                      ? {
                          ...formsConfig.coa,
                          form_code: updated.form_code,
                          doc_prefix: updated.doc_prefix,
                          default_lang: updated.default_lang,
                          title_bi_main: updated.title_bi_main,
                          title_bi_sub: updated.title_bi_sub,
                          title_vi_main: updated.title_vi_main,
                          title_en_main: updated.title_en_main,
                          title_en_sub: updated.title_en_sub,
                          results_mode: updated.results_mode,
                          tccs_param_vi: updated.tccs_param_vi,
                          tccs_param_en: updated.tccs_param_en,
                          tccs_method_vi: updated.tccs_method_vi,
                          tccs_method_en: updated.tccs_method_en,
                          tccs_spec_template_vi: updated.tccs_spec_template_vi,
                          tccs_spec_template_en: updated.tccs_spec_template_en,
                          tccs_spec_fallback_vi: updated.tccs_spec_fallback_vi,
                          tccs_spec_fallback_en: updated.tccs_spec_fallback_en,
                          conclusion_pass_vi: updated.conclusion_pass_vi,
                          conclusion_pass_en: updated.conclusion_pass_en,
                          conclusion_fail_vi: updated.conclusion_fail_vi,
                          conclusion_fail_en: updated.conclusion_fail_en,
                          custom_summary_rows: updated.custom_summary_rows,
                        }
                      : formsConfig.coa;
                  setFormsConfig({ ...formsConfig, coa: nextCoa, coa_templates: nextList });
                };

                return (
                  <div className="p-3.5 rounded-xl border border-blue-200 dark:border-blue-800 bg-white dark:bg-slate-900 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
                      <div>
                        <span className="text-xs font-extrabold text-blue-900 dark:text-sky-300">
                          Đang chỉnh mẫu: {tpl.name} (Mã: {tpl.key})
                        </span>
                        <div className="text-[11px] text-slate-500">{tpl.note}</div>
                      </div>
                      {!DEFAULT_COA_TEMPLATES.some((d) => d.key === tpl.key) && (
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => {
                            const nextList = formsConfig.coa_templates.filter((t) => t.key !== tpl.key);
                            setFormsConfig({ ...formsConfig, coa_templates: nextList });
                            setActiveTplKey("STANDARD");
                          }}
                        >
                          🗑️ Xóa mẫu này
                        </Button>
                      )}
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <Field label="Tên mẫu COA *">
                        <input
                          className={inputClass}
                          value={tpl.name}
                          onChange={(e) => updateActiveTpl({ name: e.target.value })}
                        />
                      </Field>
                      <Field label="Phân nhóm mẫu COA">
                        <select
                          className={inputClass}
                          value={tpl.category}
                          onChange={(e) => updateActiveTpl({ category: e.target.value as CoaTemplateCategory })}
                        >
                          <option value="STANDARD">1. COA phổ biến (Chuẩn ABT)</option>
                          <option value="OEM">2. COA OEM (Gia công theo HĐ)</option>
                          <option value="SELF_PREP">3. COA tự pha (BTP / Dung dịch)</option>
                          <option value="POSITIVE_CONTROL">4. COA chứng dương (Positive Control)</option>
                          <option value="RAW_MATERIAL">5. COA vật tư / nguyên liệu (1 lô - 1 COA)</option>
                        </select>
                      </Field>
                      <Field label="Mã biểu mẫu COA">
                        <input
                          className={inputClass}
                          value={tpl.form_code}
                          onChange={(e) => updateActiveTpl({ form_code: e.target.value })}
                        />
                      </Field>
                      <Field label="Tiền tố mã COA (VD: COA-)">
                        <input
                          className={inputClass}
                          value={tpl.doc_prefix}
                          onChange={(e) => updateActiveTpl({ doc_prefix: e.target.value })}
                        />
                      </Field>
                      <Field label="Ngôn ngữ xuất mặc định">
                        <select
                          className={inputClass}
                          value={tpl.default_lang}
                          onChange={(e) => updateActiveTpl({ default_lang: e.target.value as any })}
                        >
                          <option value="BI">Song ngữ Mẫu chuẩn (BI)</option>
                          <option value="VI">🇻🇳 Tiếng Việt hoàn toàn (VI)</option>
                          <option value="EN">🇬🇧 Tiếng Anh hoàn toàn (EN)</option>
                        </select>
                      </Field>
                      <Field label="Chế độ Bảng kết quả trên COA">
                        <select
                          className={inputClass}
                          value={tpl.results_mode}
                          onChange={(e) => updateActiveTpl({ results_mode: e.target.value as any })}
                        >
                          <option value="TCCS_CONFORMANCE">1. Chỉ ghi Đạt / Không đạt theo TCCS</option>
                          <option value="SUMMARY_TEMPLATE">2. Bộ chỉ tiêu tổng quát tự cấu hình</option>
                          <option value="CONFORMS_ONLY">3. Tên chỉ tiêu từ QC nhưng chỉ ghi Đạt chuẩn</option>
                          <option value="DETAILED_QC">4. Hiển thị chi tiết giá trị đo thực tế từ QC</option>
                        </select>
                      </Field>
                      <Field label="Tiêu đề phụ COA (Song ngữ / VI)">
                        <input
                          className={inputClass}
                          value={tpl.title_bi_sub}
                          onChange={(e) => updateActiveTpl({ title_bi_sub: e.target.value, title_vi_main: `${e.target.value} (COA)` })}
                        />
                      </Field>
                      <Field label="Tiêu đề phụ COA (English)">
                        <input
                          className={inputClass}
                          value={tpl.title_en_sub}
                          onChange={(e) => updateActiveTpl({ title_en_sub: e.target.value })}
                        />
                      </Field>
                    </div>

                    {/* Quy tắc hiển thị đặc thù theo mẫu */}
                    <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
                      <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                        Tùy chọn trường thông tin đặc thù &amp; Gợi ý tự động theo nhóm sản phẩm:
                      </div>
                      <div className="flex flex-wrap gap-4 text-xs">
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={tpl.hide_tccs}
                            onChange={(e) => updateActiveTpl({ hide_tccs: e.target.checked })}
                          />
                          Ẩn số TCCS (dùng cho COA tự pha / COA vật tư)
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={tpl.show_volume_conc_seq}
                            onChange={(e) => updateActiveTpl({ show_volume_conc_seq: e.target.checked })}
                          />
                          Thể hiện Thể tích, Nồng độ, Trình tự (nếu yêu cầu)
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={tpl.show_ct_standard}
                            onChange={(e) => updateActiveTpl({ show_ct_standard: e.target.checked })}
                          />
                          Thể hiện Tiêu chuẩn Ct &amp; Số TCCS bộ Kit (COA chứng dương)
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={tpl.show_raw_material_lot}
                            onChange={(e) => updateActiveTpl({ show_raw_material_lot: e.target.checked })}
                          />
                          Xuất theo lô nguyên liệu (1 lô nguyên liệu - 1 COA)
                        </label>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-3">
                        {tpl.category === "OEM" && (
                          <>
                            <Field label="Tên đơn vị OEM (VD: HN, TBR, Celltek...)">
                              <input
                                className={inputClass}
                                value={tpl.oem_partner_name}
                                onChange={(e) => updateActiveTpl({ oem_partner_name: e.target.value })}
                              />
                            </Field>
                            <Field label="Số Hợp đồng gia công mặc định">
                              <input
                                className={inputClass}
                                placeholder="VD: 01/2026/HĐGC-HN"
                                value={tpl.default_contract_no}
                                onChange={(e) => updateActiveTpl({ default_contract_no: e.target.value })}
                              />
                            </Field>
                          </>
                        )}
                        <Field label="Tiền tố mã SP tự gợi ý (cách bởi dấu phẩy, VD: SOL-, PREP-)">
                          <input
                            className={inputClass}
                            placeholder="VD: SOL-, PREP-, PC-"
                            value={tpl.match_product_prefixes.join(", ")}
                            onChange={(e) =>
                              updateActiveTpl({
                                match_product_prefixes: e.target.value
                                  .split(",")
                                  .map((s) => s.trim().toUpperCase())
                                  .filter(Boolean),
                              })
                            }
                          />
                        </Field>
                        <Field label="Mã sản phẩm gán cố định vào mẫu này (cách bởi dấu phẩy)">
                          <input
                            className={inputClass}
                            placeholder="VD:SQH-001, HI-002"
                            value={tpl.match_product_codes.join(", ")}
                            onChange={(e) =>
                              updateActiveTpl({
                                match_product_codes: e.target.value
                                  .split(",")
                                  .map((s) => s.trim().toUpperCase())
                                  .filter(Boolean),
                              })
                            }
                          />
                        </Field>
                      </div>
                    </div>

                    {tpl.results_mode === "TCCS_CONFORMANCE" && (
                      <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 space-y-2.5">
                        <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                          Nội dung dòng Chỉ tiêu đánh giá của mẫu {tpl.name} (dùng <code>{"{TCCS}"}</code> để tự chèn mã TCCS):
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Field label="Chỉ tiêu (VI / Song ngữ)">
                            <input
                              className={inputClass}
                              value={tpl.tccs_param_vi}
                              onChange={(e) => updateActiveTpl({ tccs_param_vi: e.target.value })}
                            />
                          </Field>
                          <Field label="Chỉ tiêu (English)">
                            <input
                              className={inputClass}
                              value={tpl.tccs_param_en}
                              onChange={(e) => updateActiveTpl({ tccs_param_en: e.target.value })}
                            />
                          </Field>
                          <Field label="Phương pháp kiểm tra (VI / Song ngữ)">
                            <input
                              className={inputClass}
                              value={tpl.tccs_method_vi}
                              onChange={(e) => updateActiveTpl({ tccs_method_vi: e.target.value })}
                            />
                          </Field>
                          <Field label="Phương pháp kiểm tra (English)">
                            <input
                              className={inputClass}
                              value={tpl.tccs_method_en}
                              onChange={(e) => updateActiveTpl({ tccs_method_en: e.target.value })}
                            />
                          </Field>
                          <Field label="Mẫu Yêu cầu kỹ thuật (VI · dùng {TCCS})">
                            <input
                              className={inputClass}
                              value={tpl.tccs_spec_template_vi}
                              onChange={(e) => updateActiveTpl({ tccs_spec_template_vi: e.target.value })}
                            />
                          </Field>
                          <Field label="Mẫu Yêu cầu kỹ thuật (EN · dùng {TCCS})">
                            <input
                              className={inputClass}
                              value={tpl.tccs_spec_template_en}
                              onChange={(e) => updateActiveTpl({ tccs_spec_template_en: e.target.value })}
                            />
                          </Field>
                        </div>
                      </div>
                    )}

                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Câu chữ Kết luận ĐẠT trên COA (Tiếng Việt / Song ngữ)">
                        <textarea
                          rows={2}
                          className={inputClass}
                          value={tpl.conclusion_pass_vi}
                          onChange={(e) => updateActiveTpl({ conclusion_pass_vi: e.target.value })}
                        />
                      </Field>
                      <Field label="Câu chữ Kết luận ĐẠT trên COA (English)">
                        <textarea
                          rows={2}
                          className={inputClass}
                          value={tpl.conclusion_pass_en}
                          onChange={(e) => updateActiveTpl({ conclusion_pass_en: e.target.value })}
                        />
                      </Field>
                    </div>

                    {tpl.results_mode === "SUMMARY_TEMPLATE" && (
                      <div className="space-y-2 bg-slate-50/60 dark:bg-slate-900 p-3 rounded-xl border border-slate-200 dark:border-slate-800">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                            Danh sách Chỉ tiêu Tổng quát của mẫu {tpl.name} ({tpl.custom_summary_rows.length} dòng):
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() =>
                              updateActiveTpl({
                                custom_summary_rows: [
                                  ...tpl.custom_summary_rows,
                                  {
                                    seq: tpl.custom_summary_rows.length + 1,
                                    parameter_name: "Cảm quan và kỹ thuật",
                                    parameter_name_en: "Sensory & Technical",
                                    method: "Kiểm tra theo SOP",
                                    method_en: "Tested according to SOP",
                                    spec_limit: "Đạt yêu cầu",
                                    spec_limit_en: "Conforms",
                                    observed_value: "ĐẠT (PASS)",
                                    observed_value_en: "PASS",
                                    passed: true,
                                  },
                                ],
                              })
                            }
                          >
                            + Thêm dòng chỉ tiêu COA
                          </Button>
                        </div>

                        <Table head={["#", "Chỉ tiêu (VI)", "Chỉ tiêu (EN)", "Phương pháp (VI)", "Yêu cầu (VI)", "Kết luận", ""]}>
                          {tpl.custom_summary_rows.map((row, idx) => (
                            <tr key={idx}>
                              <td className="py-1.5 pr-2 font-mono text-xs w-8">{idx + 1}</td>
                              <td className="py-1.5 pr-2">
                                <input
                                  className={inputClass}
                                  value={row.parameter_name}
                                  onChange={(e) => {
                                    const next = [...tpl.custom_summary_rows];
                                    next[idx] = { ...next[idx], parameter_name: e.target.value };
                                    updateActiveTpl({ custom_summary_rows: next });
                                  }}
                                />
                              </td>
                              <td className="py-1.5 pr-2">
                                <input
                                  className={inputClass}
                                  value={row.parameter_name_en ?? ""}
                                  onChange={(e) => {
                                    const next = [...tpl.custom_summary_rows];
                                    next[idx] = { ...next[idx], parameter_name_en: e.target.value };
                                    updateActiveTpl({ custom_summary_rows: next });
                                  }}
                                />
                              </td>
                              <td className="py-1.5 pr-2">
                                <input
                                  className={inputClass}
                                  value={row.method}
                                  onChange={(e) => {
                                    const next = [...tpl.custom_summary_rows];
                                    next[idx] = { ...next[idx], method: e.target.value };
                                    updateActiveTpl({ custom_summary_rows: next });
                                  }}
                                />
                              </td>
                              <td className="py-1.5 pr-2">
                                <input
                                  className={inputClass}
                                  value={row.spec_limit}
                                  onChange={(e) => {
                                    const next = [...tpl.custom_summary_rows];
                                    next[idx] = { ...next[idx], spec_limit: e.target.value };
                                    updateActiveTpl({ custom_summary_rows: next });
                                  }}
                                />
                              </td>
                              <td className="py-1.5 pr-2 w-28">
                                <select
                                  className={inputClass}
                                  value={row.passed ? "PASS" : "FAIL"}
                                  onChange={(e) => {
                                    const next = [...tpl.custom_summary_rows];
                                    next[idx] = { ...next[idx], passed: e.target.value === "PASS" };
                                    updateActiveTpl({ custom_summary_rows: next });
                                  }}
                                >
                                  <option value="PASS">ĐẠT / PASS</option>
                                  <option value="FAIL">KHÔNG ĐẠT</option>
                                </select>
                              </td>
                              <td className="py-1.5 text-right w-8">
                                <button
                                  type="button"
                                  className="text-rose-600 hover:text-rose-800 font-bold px-2 py-1 cursor-pointer"
                                  title="Xóa dòng"
                                  onClick={() => {
                                    const next = tpl.custom_summary_rows.filter((_, i) => i !== idx);
                                    updateActiveTpl({ custom_summary_rows: next });
                                  }}
                                >
                                  ✕
                                </button>
                              </td>
                            </tr>
                          ))}
                        </Table>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* PHẦN IV: QUẢN LÝ CHỮ KÝ NHÂN VIÊN PHÒNG QC/QA */}
            <div className="pt-3 border-t border-sky-200 dark:border-sky-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-extrabold uppercase text-blue-900 dark:text-sky-300">
                    IV. Quản lý Chữ ký Tay Nhân viên Phòng QC/QA ({formsConfig.staff_signatures.length} nhân sự)
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Mã nhân viên (NV-ABT-xxx) tự động đồng bộ theo Trang Nhân sự. Hệ thống ghép ảnh chữ ký tương ứng theo Người kiểm nghiệm &amp; Trưởng phòng QC/QA khi in Phiếu trả KQ QC và COA.
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      const hrList = Array.isArray(qaOps.data?.qa_personnel) && qaOps.data.qa_personnel.length > 0
                        ? qaOps.data.qa_personnel
                        : DEFAULT_QC_FORMS_CONFIG.staff_signatures.map((s) => ({
                            employee_code: s.emp_code,
                            full_name: s.full_name,
                            position: s.title_vi,
                          }));
                      const synced = normalizeQcFormsConfig(null, formsConfig, hrList);
                      setFormsConfig(synced);
                      setSigUploadNotice(
                        `✅ Đã đồng bộ ${synced.staff_signatures.length} nhân sự QC/QA theo đúng mã nhân viên từ Trang Nhân sự (NV-ABT-xxx). Bấm 'Lưu Cấu hình' để lưu.`
                      );
                    }}
                  >
                    🔄 Đồng bộ Mã NV từ Nhân sự
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      const hrList: Array<{ employee_code: string; full_name: string; position?: string }> =
                        Array.isArray(qaOps.data?.qa_personnel) ? qaOps.data.qa_personnel : [];
                      const missingHr = hrList.find(
                        (h) =>
                          !formsConfig.staff_signatures.some(
                            (s) =>
                              stripVnAccents(s.emp_code) === stripVnAccents(h.employee_code) ||
                              stripVnAccents(s.full_name) === stripVnAccents(h.full_name)
                          )
                      );
                      const newEntry: QcStaffSignatureEntry = missingHr
                        ? {
                            id: missingHr.employee_code.trim().toLowerCase(),
                            emp_code: missingHr.employee_code.trim(),
                            full_name: missingHr.full_name.trim(),
                            title_vi: missingHr.position?.trim() || "Nhân viên QC",
                            title_en: "QC Analyst",
                            role: /trưởng phòng|phó trưởng phòng|manager|head/i.test(missingHr.position || "")
                              ? "MANAGER"
                              : "ANALYST",
                            signature_url: "",
                            aliases: [missingHr.employee_code.trim().toLowerCase(), stripVnAccents(missingHr.full_name)],
                            active: true,
                          }
                        : {
                            id: `nv-custom-${Date.now()}`,
                            emp_code: "NV-ABT-",
                            full_name: "Nhân viên QC mới",
                            title_vi: "Nhân viên QC",
                            title_en: "QC Analyst",
                            role: "ANALYST",
                            signature_url: "",
                            aliases: [],
                            active: true,
                          };
                      setFormsConfig({
                        ...formsConfig,
                        staff_signatures: [...formsConfig.staff_signatures, newEntry],
                      });
                    }}
                  >
                    + Thêm nhân viên ký tên
                  </Button>
                </div>
              </div>

              <datalist id="qc-hr-emp-codes">
                {(qaOps.data?.qa_personnel ?? DEFAULT_QC_FORMS_CONFIG.staff_signatures.map((s) => ({
                  employee_code: s.emp_code,
                  full_name: s.full_name,
                  position: s.title_vi,
                }))).map((p: any) => (
                  <option key={p.employee_code} value={p.employee_code}>
                    {p.full_name} — {p.position || "Nhân viên QC"}
                  </option>
                ))}
              </datalist>
              <datalist id="qc-hr-emp-names">
                {formsConfig.staff_signatures.map((s) => (
                  <option key={s.id} value={s.full_name}>
                    {s.emp_code ? `${s.emp_code} · ` : ""}{s.title_vi}
                  </option>
                ))}
              </datalist>

              {sigUploadNotice && (
                <div className="p-2 rounded-lg bg-sky-100/70 dark:bg-sky-900/40 text-xs text-sky-900 dark:text-sky-200">
                  {sigUploadNotice}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Người kiểm nghiệm mặc định (Nếu phiếu chưa ghi tên)">
                  <select
                    className={inputClass}
                    value={formsConfig.default_analyst_name}
                    onChange={(e) => setFormsConfig({ ...formsConfig, default_analyst_name: e.target.value })}
                  >
                    <option value="">-- Tự động theo Người kiểm nghiệm trên phiếu QC --</option>
                    {formsConfig.staff_signatures.map((s) => (
                      <option key={s.id} value={s.full_name}>
                        {s.emp_code ? `${s.emp_code} — ` : ""}{s.full_name} ({s.title_vi})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Trưởng phòng QC/QA ký duyệt mặc định">
                  <select
                    className={inputClass}
                    value={formsConfig.default_manager_name}
                    onChange={(e) => setFormsConfig({ ...formsConfig, default_manager_name: e.target.value })}
                  >
                    {formsConfig.staff_signatures.map((s) => (
                      <option key={s.id} value={s.full_name}>
                        {s.emp_code ? `${s.emp_code} — ` : ""}{s.full_name} ({s.title_vi})
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {formsConfig.staff_signatures.map((sig, idx) => (
                  <div
                    key={sig.id}
                    className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-indigo-50 text-indigo-800">
                        {sig.emp_code || "Chưa gán mã"}
                      </span>
                      <select
                        className="text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-0.5"
                        value={sig.role}
                        onChange={(e) => {
                          const next = [...formsConfig.staff_signatures];
                          next[idx] = { ...next[idx], role: e.target.value as "ANALYST" | "MANAGER" };
                          setFormsConfig({ ...formsConfig, staff_signatures: next });
                        }}
                      >
                        <option value="ANALYST">Kiểm nghiệm viên (Analyst)</option>
                        <option value="MANAGER">Trưởng phòng QC/QA (Manager)</option>
                      </select>
                      {formsConfig.staff_signatures.length > 1 && (
                        <button
                          type="button"
                          className="text-rose-600 hover:text-rose-800 text-xs font-bold cursor-pointer"
                          title="Xóa chữ ký này"
                          onClick={() => {
                            const next = formsConfig.staff_signatures.filter((_, i) => i !== idx);
                            setFormsConfig({ ...formsConfig, staff_signatures: next });
                          }}
                        >
                          ✕
                        </button>
                      )}
                    </div>

                    <div className="grid gap-1.5">
                      <input
                        list="qc-hr-emp-codes"
                        className={`${inputClass} !text-xs font-mono`}
                        placeholder="Mã NV (VD: NV-ABT-060)"
                        value={sig.emp_code}
                        onChange={(e) => {
                          const val = e.target.value;
                          const hrList: any[] = qaOps.data?.qa_personnel ?? [];
                          const matchedHr = hrList.find(
                            (h) => stripVnAccents(h.employee_code) === stripVnAccents(val)
                          );
                          const next = [...formsConfig.staff_signatures];
                          next[idx] = {
                            ...next[idx],
                            emp_code: val,
                            ...(matchedHr
                              ? {
                                  full_name: matchedHr.full_name,
                                  title_vi: matchedHr.position || next[idx].title_vi,
                                }
                              : {}),
                          };
                          setFormsConfig({ ...formsConfig, staff_signatures: next });
                        }}
                      />
                      <input
                        list="qc-hr-emp-names"
                        className={`${inputClass} !text-xs font-semibold`}
                        placeholder="Họ và tên nhân viên"
                        value={sig.full_name}
                        onChange={(e) => {
                          const val = e.target.value;
                          const hrList: any[] = qaOps.data?.qa_personnel ?? [];
                          const matchedHr = hrList.find(
                            (h) => stripVnAccents(h.full_name) === stripVnAccents(val)
                          );
                          const next = [...formsConfig.staff_signatures];
                          next[idx] = {
                            ...next[idx],
                            full_name: val,
                            ...(matchedHr && (!next[idx].emp_code || next[idx].emp_code === "NV-ABT-")
                              ? {
                                  emp_code: matchedHr.employee_code,
                                  title_vi: matchedHr.position || next[idx].title_vi,
                                }
                              : {}),
                          };
                          setFormsConfig({ ...formsConfig, staff_signatures: next });
                        }}
                      />
                      <input
                        className={`${inputClass} !text-xs`}
                        placeholder="Chức vụ (VD: Trưởng phòng Tổng hợp Oligo)"
                        title='Chức vụ "Trưởng phòng Tổng hợp Oligo" sẽ được ký trên COA đơn Oligo'
                        value={sig.title_vi}
                        onChange={(e) => {
                          const next = [...formsConfig.staff_signatures];
                          next[idx] = { ...next[idx], title_vi: e.target.value };
                          setFormsConfig({ ...formsConfig, staff_signatures: next });
                        }}
                      />
                    </div>

                    <div className="h-16 rounded-lg border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center p-1">
                      {sig.signature_url ? (
                        <img
                          src={sig.signature_url}
                          alt={`Chữ ký ${sig.full_name}`}
                          className="max-h-14 max-w-full object-contain"
                        />
                      ) : (
                        <span className="text-[11px] text-slate-400">Chưa có chữ ký</span>
                      )}
                    </div>

                    <label className="block text-[11px] font-semibold text-sky-700 hover:text-sky-800 cursor-pointer">
                      <span>📤 Đổi / Tải ảnh chữ ký PNG mới</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          if (file.size > 1_500_000) {
                            setSigUploadNotice("⚠️ Ảnh chữ ký quá lớn (>1.5MB). Vui lòng nén ảnh PNG nhỏ hơn 1.5MB.");
                            return;
                          }
                          const reader = new FileReader();
                          reader.onload = () => {
                            if (typeof reader.result === "string") {
                              const next = [...formsConfig.staff_signatures];
                              next[idx] = { ...next[idx], signature_url: reader.result };
                              setFormsConfig({ ...formsConfig, staff_signatures: next });
                              setSigUploadNotice(`✅ Đã tải ảnh chữ ký mới cho ${sig.full_name}. Bấm 'Lưu Cấu hình' để lưu.`);
                            }
                          };
                          reader.readAsDataURL(file);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                ))}
              </div>
            </div>
          </form>
        )}

        {selected && selectedSource === "coa" && !isRenderedInlineInCoa && (
          <div className="mb-3">{renderInlineDetailPanel(selected)}</div>
        )}
        {filteredCoas.length === 0 ? (
          <Empty>
            {coaSearch.trim()
              ? `Không tìm thấy COA nào khớp "${coaSearch.trim()}".`
              : "Chưa có COA nào được cấp phát. Duyệt đạt Phiếu QC để cấp COA và tự động ánh xạ sang Phòng Sản xuất Kit & Kinh doanh."}
          </Empty>
        ) : (
          <>
          <Table head={["Số COA (Do QC cấp)", "Phiếu QC gốc", "Mã Lô & Sản phẩm", "NSX → HSD", "Quy cách / SL Đạt", "Người kiểm nghiệm & Người ký duyệt COA", "Trạng thái Ánh xạ", "Thao tác"]}>
            {coasPg.paged.map((c: any) => {
              const rowExpanded =
                selected &&
                selectedSource === "coa" &&
                c.qc_test_id === selected &&
                (!selectedAnchorId || c.id === selectedAnchorId);
              return (
                <Fragment key={c.id}>
                  <tr className={rowExpanded ? "bg-sky-50/70 dark:bg-sky-950/30" : ""}>
                    <td className="py-2 pr-3 font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400">
                      <div>{c.code}</div>
                      <div className="flex flex-wrap gap-1 mt-0.5 font-sans">
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          v{c.revision_no ?? 1}
                        </span>
                        {c.is_superseded && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                            Đã thay thế (Superseded)
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 pr-3 font-mono text-xs">
                      {c.qc_test_code ? (
                        <button
                          type="button"
                          className="text-sky-700 dark:text-sky-400 underline font-semibold cursor-pointer"
                          onClick={() => c.qc_test_id && openTestInline(c.qc_test_id, "coa", c.id)}
                        >
                          {c.qc_test_code}
                        </button>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                      {c.spec_code && <div className="text-[11px] text-slate-400">{c.spec_code} v{c.spec_version ?? 1}</div>}
                    </td>
                    <td className="py-2 pr-3 text-xs">
                      <div className="font-mono font-bold text-sky-700 dark:text-sky-300">Lô: {c.lot_code}</div>
                      <div className="font-medium">{c.product_code} — {c.product_name}</div>
                    </td>
                    <td className="py-2 pr-3 text-xs font-mono whitespace-nowrap">
                      {fmtDate(c.mfg_date)} → {fmtDate(c.expiry_date)}
                    </td>
                    <td className="py-2 pr-3 text-xs">
                      <div className="font-semibold">{fmtQty(c.good_qty)} {c.uom}</div>
                      <div className="text-[11px] text-slate-400">
                        {Number(c.tests_per_kit) > 0 ? `${c.tests_per_kit} test/Kit` : "Bán thành phẩm / Lô đơn"}
                        {c.actual_ph ? ` · pH ${c.actual_ph}` : ""}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-xs">
                      {c.analyst_name && <div className="text-slate-500">KN: <b>{c.analyst_name}</b></div>}
                      <div>Ký duyệt: <b className="text-emerald-700 dark:text-emerald-400">{c.issued_by_name}</b></div>
                    </td>
                    <td className="py-2 pr-3 text-xs">
                      <StatusBadge
                        status={c.is_superseded ? "CANCELLED" : "RELEASED"}
                        label={
                          c.is_superseded
                            ? "Bản cũ (Đã cấp phụ lục mới)"
                            : c.order_code
                              ? `Đã ánh xạ → ${c.order_code}`
                              : "Đã ánh xạ sang SX & KD"
                        }
                      />
                    </td>
                    <td className="py-2 pr-3 text-xs whitespace-nowrap">
                      <div className="inline-flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          title="Xem & Tùy chọn Ngôn ngữ COA"
                          className="px-2 py-1 rounded-lg text-[11px] font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          onClick={() => {
                            setEditingCoa(null);
                            setSelectedCoa(c);
                          }}
                        >
                          📄 Xem COA
                        </button>
                        <button
                          type="button"
                          title="Tải trực tiếp file PDF COA (Mẫu chuẩn A4 — lưu trữ QC)"
                          className="px-2 py-1 rounded-lg text-[11px] font-semibold bg-sky-50 text-sky-800 border border-sky-300 hover:bg-sky-100 dark:bg-sky-950/60 dark:text-sky-200 dark:border-sky-800 cursor-pointer"
                          onClick={() => downloadKitCoaPdf(c, formsConfig, "BI").catch((e) => window.alert(e?.message || "Lỗi tải PDF COA"))}
                        >
                          📥 Tải PDF
                        </button>
                        <button
                          type="button"
                          title="Tải trực tiếp file PDF COA Tiếng Việt"
                          className="px-2 py-1 rounded-lg text-[11px] font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          onClick={() => downloadKitCoaPdf(c, formsConfig, "VI").catch((e) => window.alert(e?.message || "Lỗi tải PDF COA"))}
                        >
                          🇻🇳 Việt
                        </button>
                        <button
                          type="button"
                          title="Download COA PDF in English"
                          className="px-2 py-1 rounded-lg text-[11px] font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          onClick={() => downloadKitCoaPdf(c, formsConfig, "EN").catch((e) => window.alert(e?.message || "Lỗi tải PDF COA"))}
                        >
                          🇬🇧 EN
                        </button>
                        <button
                          type="button"
                          title="Sửa thông tin & chỉ tiêu trên COA"
                          className="px-2 py-1 rounded-lg text-[11px] font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          onClick={() => startEditingCoa(c)}
                        >
                          ✏️ Sửa
                        </button>
                        {c.qc_test_id && (
                          <button
                            type="button"
                            title="In Phiếu Trả Kết quả QC gốc (BM-QC-TR-01)"
                            className="px-2 py-1 rounded-lg text-[11px] font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            onClick={() => printTestCoa(c.qc_test_id, formsConfig).catch((e) => window.alert(e.message))}
                          >
                            🖨️ Phiếu KQ QC
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {rowExpanded && c.qc_test_id && (
                    <tr className="bg-sky-50/40 dark:bg-sky-950/20">
                      <td colSpan={8} className="p-3 border-b-2 border-sky-400 dark:border-sky-700">
                        {renderInlineDetailPanel(c.qc_test_id)}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </Table>
          <Pager page={coasPg.page} pageSize={coasPg.pageSize} total={coasPg.total} onPage={coasPg.setPage} />
          </>
        )}
      </Card>

      {selectedCoa && (
        <Card
          title={`Phiếu Chứng nhận Phân tích COA (${selectedCoa.code} · BM-QC-COA-01 · Cấp bởi Phòng QA/QC)`}
          actions={
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" onClick={() => (editingCoa ? setEditingCoa(null) : startEditingCoa(selectedCoa))}>
                {editingCoa ? "👁️ Xem trước Bản in COA" : "✏️ Chỉnh sửa thông tin & chỉ tiêu COA"}
              </Button>
              <Button onClick={() => downloadKitCoaPdf(selectedCoa, formsConfig, "BI").catch((e) => window.alert(e?.message || "Lỗi tải PDF COA"))}>📥 Tải PDF (Mẫu chuẩn)</Button>
              <Button variant="secondary" onClick={() => downloadKitCoaPdf(selectedCoa, formsConfig, "VI").catch((e) => window.alert(e?.message || "Lỗi tải PDF COA"))}>🇻🇳 Tải PDF Việt</Button>
              <Button variant="secondary" onClick={() => downloadKitCoaPdf(selectedCoa, formsConfig, "EN").catch((e) => window.alert(e?.message || "Lỗi tải PDF COA"))}>🇬🇧 Download PDF EN</Button>
              <Button variant="ghost" onClick={() => printKitCoaCertificate(selectedCoa, formsConfig, "BI")}>🖨️ In bản A4</Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setEditingCoa(null);
                  setSelectedCoa(null);
                }}
              >
                Đóng
              </Button>
            </div>
          }
        >
          {editingCoa && (
            <form
              className="mb-5 p-4 rounded-xl border-2 border-amber-400 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/20 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                updateCoaMut.mutate(editingCoa);
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 dark:border-amber-800 pb-2">
                <div>
                  <div className="text-xs font-extrabold uppercase text-amber-900 dark:text-amber-300">
                    ✏️ Ban hành Phụ lục Sửa đổi COA (-R{Number(selectedCoa?.revision_no ?? 1) + 1} · Chỉ ghi nối Append-only)
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Bản COA cũ ({selectedCoa?.code}) được giữ nguyên lịch sử và đánh dấu Đã thay thế (Superseded) theo 21 CFR Part 11.
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    className={`${inputClass} w-28`}
                    value={coaSigMethod}
                    onChange={(e) => setCoaSigMethod(e.target.value as "PIN" | "PASSWORD")}
                  >
                    <option value="PIN">Mã PIN</option>
                    <option value="PASSWORD">Mật khẩu</option>
                  </select>
                  <input
                    type="text"
                    name="qc_coa_amend_username"
                    autoComplete="username"
                    tabIndex={-1}
                    aria-hidden="true"
                    readOnly
                    value=""
                    className="sr-only"
                  />
                  <input
                    type="password"
                    name="qc_coa_amend_secret"
                    autoComplete="new-password"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    className={`${inputClass} w-40`}
                    placeholder="PIN / Mật khẩu ký số *"
                    value={coaSigSecret}
                    onChange={(e) => setCoaSigSecret(e.target.value)}
                    required
                  />
                  <Button type="submit" disabled={updateCoaMut.isPending}>
                    💾 Ban hành Phụ lục COA
                  </Button>
                  <Button variant="ghost" onClick={() => setEditingCoa(null)}>
                    Hủy sửa
                  </Button>
                </div>
              </div>
              <ErrorNote error={updateCoaMut.error} />

              <div className="grid gap-3 sm:grid-cols-4">
                <Field label="Số chứng nhận COA *">
                  <input
                    className={inputClass}
                    value={editingCoa.code}
                    onChange={(e) => setEditingCoa({ ...editingCoa, code: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Mã sản phẩm / REF *">
                  <input
                    className={inputClass}
                    value={editingCoa.product_code}
                    onChange={(e) => setEditingCoa({ ...editingCoa, product_code: e.target.value })}
                    required
                  />
                </Field>
                <div className="sm:col-span-2">
                  <Field label="Tên sản phẩm hiển thị trên COA *">
                    <input
                      className={inputClass}
                      value={editingCoa.product_name}
                      onChange={(e) => setEditingCoa({ ...editingCoa, product_name: e.target.value })}
                      required
                    />
                  </Field>
                </div>
                <Field label="Số Lô (LOT) *">
                  <input
                    className={inputClass}
                    value={editingCoa.lot_code}
                    onChange={(e) => setEditingCoa({ ...editingCoa, lot_code: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Ngày sản xuất (MFG) *">
                  <input
                    type="date"
                    className={inputClass}
                    value={editingCoa.mfg_date}
                    onChange={(e) => setEditingCoa({ ...editingCoa, mfg_date: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Hạn sử dụng (EXP) *">
                  <input
                    type="date"
                    className={inputClass}
                    value={editingCoa.expiry_date}
                    onChange={(e) => setEditingCoa({ ...editingCoa, expiry_date: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Mã Tiêu chuẩn (Spec)">
                  <input
                    className={inputClass}
                    value={editingCoa.spec_code}
                    onChange={(e) => setEditingCoa({ ...editingCoa, spec_code: e.target.value })}
                    placeholder="VD: TC0001"
                  />
                </Field>
                <Field label="Số lượng đạt *">
                  <input
                    type="number"
                    step="any"
                    className={inputClass}
                    value={editingCoa.good_qty}
                    onChange={(e) => setEditingCoa({ ...editingCoa, good_qty: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Đơn vị tính (ĐVT) *">
                  <input
                    className={inputClass}
                    value={editingCoa.uom}
                    onChange={(e) => setEditingCoa({ ...editingCoa, uom: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Số test/Kit (Nhập 0 nếu là BTP/Lẻ)">
                  <input
                    type="number"
                    min={0}
                    className={inputClass}
                    value={editingCoa.tests_per_kit}
                    onChange={(e) => setEditingCoa({ ...editingCoa, tests_per_kit: Number(e.target.value) })}
                  />
                </Field>
                <Field label="Chuyên viên Kiểm nghiệm (KN)">
                  <input
                    list="qc-hr-emp-names"
                    className={inputClass}
                    value={editingCoa.analyst_name}
                    onChange={(e) => setEditingCoa({ ...editingCoa, analyst_name: e.target.value })}
                  />
                </Field>
                <Field label="Người ký duyệt COA (QA/QC) *">
                  <input
                    list="qc-hr-emp-names"
                    className={inputClass}
                    value={editingCoa.issued_by_name}
                    onChange={(e) => setEditingCoa({ ...editingCoa, issued_by_name: e.target.value })}
                    required
                  />
                </Field>
                <div className="sm:col-span-2">
                  <Field label="Kết luận xuất xưởng (Final Disposition) *">
                    <input
                      className={inputClass}
                      value={editingCoa.qc_summary}
                      onChange={(e) => setEditingCoa({ ...editingCoa, qc_summary: e.target.value })}
                      required
                    />
                  </Field>
                </div>
                <Field label="Mẫu COA áp dụng">
                  <select
                    className={inputClass}
                    value={editingCoa.template_key || "STANDARD"}
                    onChange={(e) => {
                      const nextKey = e.target.value;
                      const isNextSelfPrep = nextKey === "SELF_PREP";
                      const nextRows =
                        isNextSelfPrep && Array.isArray(editingCoa.qc_results_snapshot)
                          ? editingCoa.qc_results_snapshot.map((r: any) =>
                              r?.source === "COA_TCCS" || /đạt yêu cầu về cảm quan và kỹ thuật theo/i.test(String(r?.spec_limit ?? ""))
                                ? {
                                    ...r,
                                    parameter_name: "Đánh giá cảm quan",
                                    method: "Đánh giá cảm quan",
                                    spec_limit: "Đạt yêu cầu về cảm quan",
                                  }
                                : r
                            )
                          : editingCoa.qc_results_snapshot;
                      setEditingCoa({
                        ...editingCoa,
                        template_key: nextKey,
                        qc_results_snapshot: nextRows,
                      });
                    }}
                  >
                    {formsConfig.coa_templates.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.name} ({t.form_code})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Số HĐ gia công (nếu mẫu OEM)">
                  <input
                    className={inputClass}
                    value={editingCoa.custom_fields?.contract_no ?? ""}
                    onChange={(e) =>
                      setEditingCoa({
                        ...editingCoa,
                        custom_fields: { ...(editingCoa.custom_fields ?? {}), contract_no: e.target.value },
                      })
                    }
                    placeholder="VD: 01/2026/HĐGC-ABT"
                  />
                </Field>
                <Field label="Thể tích / Nồng độ (nếu tự pha / chứng dương)">
                  <div className="flex gap-1.5">
                    <input
                      className={inputClass}
                      value={editingCoa.custom_fields?.volume ?? ""}
                      onChange={(e) =>
                        setEditingCoa({
                          ...editingCoa,
                          custom_fields: { ...(editingCoa.custom_fields ?? {}), volume: e.target.value },
                        })
                      }
                      placeholder="Thể tích"
                    />
                    <input
                      className={inputClass}
                      value={editingCoa.custom_fields?.concentration ?? ""}
                      onChange={(e) =>
                        setEditingCoa({
                          ...editingCoa,
                          custom_fields: { ...(editingCoa.custom_fields ?? {}), concentration: e.target.value },
                        })
                      }
                      onPaste={(e) => {
                        const parsed = extractSupFromPastedHtml(e.clipboardData.getData("text/html"));
                        if (parsed) {
                          e.preventDefault();
                          setEditingCoa({
                            ...editingCoa,
                            custom_fields: { ...(editingCoa.custom_fields ?? {}), concentration: parsed },
                          });
                        }
                      }}
                      placeholder="Nồng độ (VD: 10^2 copies/µL)"
                    />
                  </div>
                  {editingCoa.custom_fields?.concentration && editingCoa.custom_fields.concentration.includes("^") ? (
                    <div className="mt-0.5 text-[11px] text-sky-700">
                      Hiển thị trên COA:{" "}
                      <b>
                        {parseScientificSupSegments(editingCoa.custom_fields.concentration).map((seg, i) =>
                          seg.sup ? <sup key={i}>{seg.text}</sup> : <Fragment key={i}>{seg.text}</Fragment>
                        )}
                      </b>
                    </div>
                  ) : (
                    <div className="mt-0.5 text-[10px] text-slate-400">
                      Mẹo: Gõ <code className="font-mono">10^2 copies/µL</code> (hoặc dán từ Word) sẽ tự hiển thị <b>10<sup>2</sup> copies/µL</b> trên COA.
                    </div>
                  )}
                </Field>
                <Field label="Tiêu chuẩn Ct / Trình tự (nếu có)">
                  <div className="flex gap-1.5">
                    <input
                      className={inputClass}
                      value={editingCoa.custom_fields?.ct_standard ?? ""}
                      onChange={(e) =>
                        setEditingCoa({
                          ...editingCoa,
                          custom_fields: { ...(editingCoa.custom_fields ?? {}), ct_standard: e.target.value },
                        })
                      }
                      placeholder="Tiêu chuẩn Ct"
                    />
                    <input
                      className={inputClass}
                      value={editingCoa.custom_fields?.sequence ?? ""}
                      onChange={(e) =>
                        setEditingCoa({
                          ...editingCoa,
                          custom_fields: { ...(editingCoa.custom_fields ?? {}), sequence: e.target.value },
                        })
                      }
                      placeholder="Trình tự 5'→3'"
                    />
                  </div>
                </Field>
                <Field label="Ghi chú bổ sung trên COA">
                  <input
                    className={inputClass}
                    value={editingCoa.custom_notes}
                    onChange={(e) => setEditingCoa({ ...editingCoa, custom_notes: e.target.value })}
                    placeholder="Ghi chú điều kiện bảo quản / vận chuyển..."
                  />
                </Field>
                <div className="sm:col-span-4">
                  <Field label="Lý do ban hành phụ lục COA (Tối thiểu 5 ký tự — Audit Trail 21 CFR Part 11) *">
                    <input
                      className={inputClass}
                      value={editingCoa.reason ?? ""}
                      onChange={(e) => setEditingCoa({ ...editingCoa, reason: e.target.value })}
                      placeholder="Nhập rõ lý do hiệu chỉnh / ban hành phụ lục COA..."
                      minLength={5}
                      required
                    />
                  </Field>
                </div>
              </div>

              {/* Editable Analytical Results Table */}
              <div className="space-y-2 pt-2 border-t border-amber-200 dark:border-amber-800">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold uppercase text-slate-700 dark:text-slate-200">
                    📋 Danh sách Chỉ tiêu Kiểm nghiệm in trên COA ({editingCoa.qc_results_snapshot.length} chỉ tiêu)
                  </span>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      setEditingCoa({
                        ...editingCoa,
                        qc_results_snapshot: [
                          ...editingCoa.qc_results_snapshot,
                          {
                            seq: editingCoa.qc_results_snapshot.length + 1,
                            parameter_name: "Chỉ tiêu kiểm nghiệm mới",
                            method: "SOP-QC",
                            spec_limit: "Đạt chuẩn / Conforms",
                            observed_value: "Đạt / Pass",
                            passed: true,
                          },
                        ],
                      })
                    }
                  >
                    + Thêm dòng chỉ tiêu COA
                  </Button>
                </div>

                <Table head={["#", "Chỉ tiêu kiểm nghiệm (Parameter)", "Phương pháp thử (Method)", "Mức yêu cầu (Specification)", "Kết quả phân tích (Result)", "Đánh giá", ""]}>
                  {editingCoa.qc_results_snapshot.map((row: any, idx: number) => (
                    <tr key={idx}>
                      <td className="py-1.5 pr-2 font-mono text-xs w-10">{idx + 1}</td>
                      <td className="py-1.5 pr-2">
                        <input
                          className={inputClass}
                          value={row.parameter_name}
                          onChange={(e) => {
                            const next = [...editingCoa.qc_results_snapshot];
                            next[idx] = { ...next[idx], parameter_name: e.target.value };
                            setEditingCoa({ ...editingCoa, qc_results_snapshot: next });
                          }}
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <input
                          className={inputClass}
                          value={row.method}
                          onChange={(e) => {
                            const next = [...editingCoa.qc_results_snapshot];
                            next[idx] = { ...next[idx], method: e.target.value };
                            setEditingCoa({ ...editingCoa, qc_results_snapshot: next });
                          }}
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <input
                          className={inputClass}
                          value={row.spec_limit}
                          onChange={(e) => {
                            const next = [...editingCoa.qc_results_snapshot];
                            next[idx] = { ...next[idx], spec_limit: e.target.value };
                            setEditingCoa({ ...editingCoa, qc_results_snapshot: next });
                          }}
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <input
                          className={inputClass}
                          value={row.observed_value}
                          onChange={(e) => {
                            const next = [...editingCoa.qc_results_snapshot];
                            next[idx] = { ...next[idx], observed_value: e.target.value };
                            setEditingCoa({ ...editingCoa, qc_results_snapshot: next });
                          }}
                        />
                      </td>
                      <td className="py-1.5 pr-2 w-28">
                        <select
                          className={inputClass}
                          value={row.passed ? "PASS" : "FAIL"}
                          onChange={(e) => {
                            const next = [...editingCoa.qc_results_snapshot];
                            next[idx] = { ...next[idx], passed: e.target.value === "PASS" };
                            setEditingCoa({ ...editingCoa, qc_results_snapshot: next });
                          }}
                        >
                          <option value="PASS">ĐẠT / PASS</option>
                          <option value="FAIL">KHÔNG ĐẠT</option>
                        </select>
                      </td>
                      <td className="py-1.5 text-right w-10">
                        <button
                          type="button"
                          className="text-rose-600 hover:text-rose-800 font-bold px-2 py-1 cursor-pointer"
                          title="Xóa dòng chỉ tiêu này"
                          onClick={() => {
                            const next = editingCoa.qc_results_snapshot.filter((_: any, i: number) => i !== idx);
                            setEditingCoa({ ...editingCoa, qc_results_snapshot: next });
                          }}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </Table>
              </div>
            </form>
          )}

          <QcDocumentPreview kind="COA" data={selectedCoa} formsConfig={formsConfig} />
        </Card>
      )}
    </div>
  );
}
