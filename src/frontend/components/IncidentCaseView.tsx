"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  Clock,
  FlaskConical,
  HeartHandshake,
  History,
  Link2,
  Paperclip,
  RefreshCw,
  SearchCheck,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { useNotification } from "@/frontend/contexts/NotificationContext";
import { AttachmentList, type Attachment } from "@/frontend/components/AttachmentPicker";
import {
  CASE_STAGE_LABEL,
  CONTAINMENT_TYPES,
  INCIDENT_CATEGORIES,
  INCIDENT_SEVERITY_LABEL,
  INCIDENT_SOURCE_LABEL,
  ISHIKAWA_6M,
  RCA_METHODS,
  capaDone,
  caseDataOf,
  caseDeadline,
  caseStageOf,
  containmentDone,
  type CaseCapa,
  type CaseEvent,
  type CaseStage,
} from "@/shared/customerCare";

const input =
  "w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-sm text-slate-200 outline-none focus:ring-1 focus:ring-primary/50";
const label = "text-[11px] font-bold text-slate-400 uppercase";
const btn = "inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl font-bold text-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";

const fmt = (v: any, withTime = false) => {
  if (!v) return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 10);
  return withTime
    ? d.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" })
    : d.toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
};
const ymdVN = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
const arr = (v: any) => {
  if (Array.isArray(v)) return v;
  try {
    const p = JSON.parse(String(v || "[]"));
    return Array.isArray(p) ? p : [];
  } catch {
    return [];
  }
};

export const STAGE_TONE: Record<CaseStage, string> = {
  RECEIVED: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  VERIFYING: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  IN_PROGRESS: "bg-indigo-500/15 text-indigo-200 border-indigo-500/30",
  READY_TO_CLOSE: "bg-teal-500/15 text-teal-200 border-teal-500/30",
  CLOSED: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  CLOSED_INVALID: "bg-slate-500/15 text-slate-300 border-slate-500/30",
};

type NodeState = "done" | "active" | "todo" | "skipped" | "failed";

function FlowNode({ n, title, sub, state, icon: Icon }: { n: string; title: string; sub?: string; state: NodeState; icon: React.ElementType }) {
  const tone =
    state === "done"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
      : state === "active"
        ? "border-indigo-400/60 bg-indigo-500/15 text-white ring-1 ring-indigo-400/40"
        : state === "failed"
          ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
          : state === "skipped"
            ? "border-white/5 bg-white/[0.02] text-slate-600 line-through"
            : "border-white/10 bg-white/[0.03] text-slate-400";
  return (
    <div className={`rounded-xl border px-3 py-2 min-w-0 ${tone}`}>
      <div className="flex items-center gap-1.5 text-[11px] font-black">
        {state === "done" ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : state === "failed" ? <XCircle className="w-3.5 h-3.5 shrink-0" /> : <Icon className="w-3.5 h-3.5 shrink-0" />}
        <span className="truncate">
          {n}. {title}
        </span>
      </div>
      {sub && <div className="text-[10px] opacity-80 mt-0.5 truncate">{sub}</div>}
    </div>
  );
}

/** Sơ đồ quy trình: Tiếp nhận → Xác minh → [A. Khách hài lòng ‖ B. Nguyên nhân & CAPA] → Đóng. */
export function CaseFlow({ incident }: { incident: any }) {
  const stage = caseStageOf(incident);
  const { verification, containment, capa } = caseDataOf(incident);
  const invalid = stage === "CLOSED_INVALID";
  const verified = verification.is_valid === true;
  const aDone = containmentDone(containment);
  const bDone = capaDone(capa);
  const s2: NodeState = invalid ? "done" : verified ? "done" : stage === "RECEIVED" ? "todo" : "active";
  const trackState = (done: boolean): NodeState => (invalid ? "skipped" : !verified ? "todo" : done ? "done" : "active");
  const closeState: NodeState = stage === "CLOSED" || invalid ? "done" : stage === "READY_TO_CLOSE" ? "active" : "todo";
  return (
    <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr_auto_1.6fr_auto_1fr] items-center gap-2">
      <FlowNode n="1" title="Tiếp nhận" sub={INCIDENT_SOURCE_LABEL[incident.source || "PORTAL"]} state={stage === "RECEIVED" ? "active" : "done"} icon={ShieldAlert} />
      <span className="hidden md:block text-slate-600">→</span>
      <FlowNode
        n="2"
        title="Xác minh"
        sub={verification.is_valid === true ? "Là sự cố thật" : verification.is_valid === false ? "Không phải sự cố" : incident.assigned_to ? `Phụ trách: ${incident.assigned_to}` : "Chờ nhận xử lý"}
        state={s2}
        icon={SearchCheck}
      />
      <span className="hidden md:block text-slate-600">→</span>
      <div className="grid grid-cols-1 gap-1.5">
        <FlowNode
          n="3A"
          title="Làm khách hài lòng"
          sub={aDone ? "Khách đã hài lòng" : containment.satisfied === false ? "Khách chưa hài lòng" : `${(containment.actions || []).length} biện pháp`}
          state={containment.satisfied === false && verified ? "failed" : trackState(aDone)}
          icon={HeartHandshake}
        />
        <FlowNode
          n="3B"
          title="Nguyên nhân gốc & CAPA"
          sub={bDone ? "CAPA có hiệu lực" : capa.effective === false ? "CAPA chưa hiệu lực" : capa.root_cause ? "Đã có nguyên nhân" : "Chưa phân tích"}
          state={capa.effective === false && verified ? "failed" : trackState(bDone)}
          icon={FlaskConical}
        />
      </div>
      <span className="hidden md:block text-slate-600">→</span>
      <FlowNode n="4" title="Đóng hồ sơ" sub={incident.closed_at ? fmt(incident.closed_at) : invalid ? "Không phải sự cố" : undefined} state={closeState} icon={ClipboardCheck} />
    </div>
  );
}

export function DeadlineBadge({ incident }: { incident: any }) {
  const dl = caseDeadline(incident);
  if (!dl) return null;
  const today = ymdVN();
  const late = dl.date < today;
  const daysLeft = Math.round((Date.parse(`${dl.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  const soon = !late && daysLeft <= 2;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${
        late ? "bg-rose-500/15 text-rose-300 border-rose-500/30" : soon ? "bg-amber-500/15 text-amber-300 border-amber-500/30" : "bg-white/5 text-slate-300 border-white/10"
      }`}
      title={dl.kind === "verify" ? "Hạn phản hồi xác minh theo mức độ" : "Hạn đóng hồ sơ (khách hài lòng + CAPA hiệu lực)"}
    >
      <Clock className="w-3 h-3" />
      {late ? "Quá hạn " : "Hạn "}
      {dl.kind === "verify" ? "xác minh" : "đóng"} {fmt(dl.date)}
    </span>
  );
}

type Related = {
  rma: { rma_code: string; order_code?: string; status?: string; reason_category?: string; created_at?: string; linked: boolean }[];
  recall: { recall_code: string; lot_number?: string; product_name?: string; status?: string; created_at?: string; linked: boolean }[];
  similar: { incident_code: string; customer_name: string; severity?: string; current_step?: string; created_at?: string }[];
};

/** Hồ sơ một khiếu nại / sự cố: mọi bước của quy trình trên cùng một màn hình. */
export function IncidentCaseView({
  incidentId,
  canReport,
  canHandle,
  userName,
  onBack,
  onChanged,
  onOpenAnalysis,
}: {
  incidentId: number;
  canReport: boolean;
  canHandle: boolean;
  userName: string;
  onBack: () => void;
  onChanged: () => void;
  onOpenAnalysis?: (code: string) => void;
}) {
  const { showToast } = useNotification();
  const [inc, setInc] = useState<any>(null);
  const [related, setRelated] = useState<Related>({ rma: [], recall: [], similar: [] });
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/customer-care?action=incident&id=${incidentId}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        showToast(d.error || "Không tải được hồ sơ sự cố", "error");
        return;
      }
      setInc(d.incident);
      setRelated(d.related || { rma: [], recall: [], similar: [] });
    } finally {
      setLoading(false);
    }
  }, [incidentId, showToast]);

  useEffect(() => {
    load();
  }, [load]);

  const step = async (stepName: string, payload: Record<string, any>, okMsg: string) => {
    setBusy(true);
    try {
      const r = await fetch("/api/customer-care?action=incident_step", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: incidentId, step: stepName, ...payload }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.success) {
        showToast(d.error || "Không lưu được bước xử lý", "error");
        return false;
      }
      showToast(okMsg, "success");
      await load();
      onChanged();
      return true;
    } catch {
      showToast("Lỗi kết nối máy chủ", "error");
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!inc) {
    return (
      <div className="space-y-3">
        <button type="button" onClick={onBack} className={`${btn} border border-white/10 text-slate-300 hover:text-white`}>
          <ArrowLeft className="w-3.5 h-3.5" /> Về danh sách
        </button>
        <div className="p-8 text-center text-xs text-slate-400">{loading ? "Đang tải hồ sơ..." : "Không có dữ liệu."}</div>
      </div>
    );
  }

  const stage = caseStageOf(inc);
  const data = caseDataOf(inc);
  const closed = stage === "CLOSED" || stage === "CLOSED_INVALID";
  const verified = data.verification.is_valid === true;
  const canTrackA = canReport || canHandle;
  const history: CaseEvent[] = arr(inc.case_history);
  const attachments: Attachment[] = arr(inc.attachments);
  const highRiskLot = verified && !closed && (inc.severity === "HIGH" || inc.severity === "CRITICAL") && inc.lot_number && !related.recall.some((r) => r.linked);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onBack} className={`${btn} border border-white/10 text-slate-300 hover:text-white`}>
          <ArrowLeft className="w-3.5 h-3.5" /> Về danh sách khiếu nại & sự cố
        </button>
        <button type="button" onClick={load} className="p-2 rounded-xl border border-white/10 text-slate-400 hover:text-white cursor-pointer" title="Tải lại">
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="rounded-2xl border border-white/10 bg-slate-900/50 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-black text-white text-base">{inc.incident_code}</span>
              <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${STAGE_TONE[stage]}`}>{CASE_STAGE_LABEL[stage]}</span>
              <span className="px-2 py-0.5 rounded-full border border-white/10 text-[10px] font-bold text-slate-300">
                Mức độ: {INCIDENT_SEVERITY_LABEL[inc.severity || "MEDIUM"] || inc.severity}
              </span>
              <DeadlineBadge incident={inc} />
            </div>
            <div className="text-sm text-white font-bold mt-1">
              {inc.customer_name}
              {inc.organization && inc.organization !== inc.customer_name ? <span className="text-slate-400 font-normal"> · {inc.organization}</span> : null}
            </div>
            <div className="text-[11px] text-slate-400">
              Báo ngày {fmt(inc.created_at)} · {inc.reported_by || "Khách hàng"} ({INCIDENT_SOURCE_LABEL[inc.source || "PORTAL"]})
              {inc.assigned_to ? ` · Phụ trách: ${inc.assigned_to}` : ""}
            </div>
          </div>
        </div>
        <CaseFlow incident={inc} />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* Cột trái: thông tin phiếu, chứng từ liên quan, lịch sử */}
        <div className="space-y-4 xl:order-2">
          <Section icon={ShieldAlert} title="1. Nội dung khiếu nại">
            <div className="grid grid-cols-2 gap-2 text-xs text-slate-300">
              <Field k="Phân loại" v={String(inc.incident_category || "").split(",").map((x: string) => INCIDENT_CATEGORIES[x.trim()] || x.trim()).join(", ")} />
              <Field k="Liên hệ" v={inc.customer_phone} />
              <Field k="Sản phẩm" v={[inc.product_name, inc.product_code && `(${inc.product_code})`].filter(Boolean).join(" ")} />
              <Field k="Lô" v={inc.lot_number} />
              <Field k="Đơn hàng / phiếu giao" v={inc.order_code} />
              <Field k="Thiết bị" v={inc.instrument_model} />
            </div>
            <div className="mt-2 text-xs text-slate-200 whitespace-pre-wrap break-words">{inc.description}</div>
            {attachments.length > 0 && (
              <div className="mt-2">
                <div className={`${label} flex items-center gap-1`}>
                  <Paperclip className="w-3 h-3" /> Tệp đính kèm
                </div>
                <AttachmentList files={attachments} />
              </div>
            )}
          </Section>

          <RelatedDocs inc={inc} related={related} canLink={canTrackA && !busy} onLink={(kind, code, unlink) => step("link", { kind, code, unlink }, unlink ? "Đã bỏ liên kết" : "Đã liên kết chứng từ")} />

          <Section icon={History} title="Lịch sử xử lý">
            {history.length === 0 ? (
              <div className="text-[11px] text-slate-500">Phiếu tạo trước khi có lịch sử theo bước. Cập nhật gần nhất: {fmt(inc.updated_at, true) || "—"}</div>
            ) : (
              <ol className="space-y-2">
                {[...history].reverse().map((h, i) => (
                  <li key={i} className="text-[11px] border-l-2 border-white/10 pl-2">
                    <div className="text-slate-200 font-bold">{h.action}</div>
                    {h.note && <div className="text-slate-400 whitespace-pre-wrap break-words">{h.note}</div>}
                    <div className="text-slate-500">
                      {h.by} · {fmt(h.at, true)}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </div>

        {/* Cột chính: các bước */}
        <div className="xl:col-span-2 space-y-4 xl:order-1">
          <VerifyPanel inc={inc} stage={stage} data={data} canHandle={canHandle} userName={userName} busy={busy} step={step} />

          {highRiskLot && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
              <span>
                Sự cố mức {INCIDENT_SEVERITY_LABEL[inc.severity]} trên lô <b>{inc.lot_number}</b>: cân nhắc phong tỏa tồn kho / thu hồi lô và liên kết phiếu thu hồi vào hồ sơ này.
                {related.similar.length > 0 && ` Đã có ${related.similar.length} phiếu khác cùng lô / sản phẩm.`}
              </span>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent("tbr-navigate", { detail: { tab: "warehouse", subTab: "lot_trace" } }))}
                className={`${btn} border border-amber-400/40 text-amber-100 hover:bg-amber-500/20`}
              >
                Mở truy xuất / thu hồi lô
              </button>
            </div>
          )}

          {stage !== "CLOSED_INVALID" && (
            <div className="grid grid-cols-1 2xl:grid-cols-2 gap-4">
              <TrackA inc={inc} data={data} enabled={verified && !closed && canTrackA} locked={!verified} busy={busy} step={step} />
              <TrackB inc={inc} data={data} enabled={verified && !closed && canHandle} locked={!verified} busy={busy} step={step} onOpenAnalysis={onOpenAnalysis} canHandle={canHandle} />
            </div>
          )}

          {stage === "READY_TO_CLOSE" && (
            <div className="rounded-2xl border border-teal-500/30 bg-teal-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-teal-100">
                <div className="font-black text-sm">4. Đóng hồ sơ</div>
                Khách đã xác nhận hài lòng và CAPA đã kiểm tra hiệu lực.
              </div>
              {canHandle ? (
                <button type="button" disabled={busy} onClick={() => step("close", {}, "Đã đóng hồ sơ sự cố")} className={`${btn} bg-teal-600 hover:bg-teal-500 text-white`}>
                  <ClipboardCheck className="w-4 h-4" /> Đóng hồ sơ
                </button>
              ) : (
                <span className="text-[11px] text-teal-200">Chờ bộ phận xử lý sự cố đóng hồ sơ.</span>
              )}
            </div>
          )}
          {stage === "CLOSED" && (
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-100">
              <div className="font-black text-sm">Hồ sơ đã đóng {inc.closed_at ? `ngày ${fmt(inc.closed_at)}` : ""}</div>
              {data.capa.customer_reply && <div className="mt-1">Trả lời khách: {data.capa.customer_reply}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Section({ icon: Icon, title, right, children, className = "" }: { icon: React.ElementType; title: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl border border-white/10 bg-slate-900/40 p-4 ${className}`}>
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="text-sm font-black text-white flex items-center gap-2">
          <Icon className="w-4 h-4 text-indigo-300" /> {title}
        </div>
        {right}
      </div>
      {children}
    </div>
  );
}

function Field({ k, v }: { k: string; v?: string }) {
  return (
    <div className="min-w-0">
      <div className={label}>{k}</div>
      <div className="break-words">{v || "—"}</div>
    </div>
  );
}

type StepFn = (step: string, payload: Record<string, any>, okMsg: string) => Promise<boolean>;

function VerifyPanel({ inc, stage, data, canHandle, userName, busy, step }: { inc: any; stage: CaseStage; data: ReturnType<typeof caseDataOf>; canHandle: boolean; userName: string; busy: boolean; step: StepFn }) {
  const [valid, setValid] = useState<boolean | null>(null);
  const [evidence, setEvidence] = useState("");
  const [conclusion, setConclusion] = useState("");
  const [reply, setReply] = useState("");
  const [assignee, setAssignee] = useState("");
  const v = data.verification;
  const pending = stage === "RECEIVED" || stage === "VERIFYING";

  if (!pending) {
    return (
      <Section icon={SearchCheck} title="2. Xác minh khiếu nại">
        <div className="text-xs text-slate-300 space-y-1">
          <div>
            Kết luận:{" "}
            <b className={v.is_valid === false ? "text-slate-200" : "text-amber-200"}>{v.is_valid === false ? "Không phải sự cố" : "Là sự cố thật"}</b>
            {v.by && <span className="text-slate-500"> — {v.by}{v.at ? `, ${fmt(v.at)}` : ""}</span>}
          </div>
          {v.evidence && <div className="text-slate-400 whitespace-pre-wrap">Căn cứ: {v.evidence}</div>}
          {v.conclusion && <div className="whitespace-pre-wrap">{v.conclusion}</div>}
          {v.customer_reply && <div className="whitespace-pre-wrap">Phản hồi khách: {v.customer_reply}</div>}
        </div>
      </Section>
    );
  }
  if (!canHandle) {
    return (
      <Section icon={SearchCheck} title="2. Xác minh khiếu nại">
        <div className="text-xs text-slate-400">
          {inc.assigned_to ? `${inc.assigned_to} đang xác minh khiếu nại.` : "Chờ bộ phận xử lý sự cố (Application / QA) nhận phiếu và xác minh."} Bạn sẽ thấy kết luận và các bước tiếp theo ngay trên hồ sơ này.
        </div>
      </Section>
    );
  }
  return (
    <Section
      icon={SearchCheck}
      title="2. Xác minh: khiếu nại có đúng, có thật sự là sự cố?"
      right={
        stage === "RECEIVED" ? (
          <div className="flex items-center gap-1.5">
            <input value={assignee} onChange={(e) => setAssignee(e.target.value)} placeholder={userName || "Người phụ trách"} className={`${input} !py-1.5 !text-xs w-40`} />
            <button type="button" disabled={busy} onClick={() => step("take", { assigned_to: assignee }, "Đã nhận xử lý phiếu")} className={`${btn} bg-indigo-600 hover:bg-indigo-500 text-white`}>
              Nhận xử lý
            </button>
          </div>
        ) : null
      }
    >
      <div className="space-y-3 text-xs text-slate-300">
        <p className="text-[11px] text-slate-400">
          Đối chiếu hồ sơ lô (CoA, lưu mẫu), điều kiện bảo quản / vận chuyển, quy trình khách thực hiện và thiết bị; liên hệ khách lấy thêm dữ liệu nếu cần.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setValid(true)}
            className={`${btn} border ${valid === true ? "border-amber-400 bg-amber-500/20 text-amber-100" : "border-white/10 text-slate-300 hover:bg-white/5"}`}
          >
            <ShieldAlert className="w-4 h-4" /> Là sự cố thật → xử lý 2 nhánh
          </button>
          <button
            type="button"
            onClick={() => setValid(false)}
            className={`${btn} border ${valid === false ? "border-slate-300 bg-slate-500/20 text-white" : "border-white/10 text-slate-300 hover:bg-white/5"}`}
          >
            <XCircle className="w-4 h-4" /> Không phải sự cố → đóng phiếu
          </button>
        </div>
        {valid !== null && (
          <>
            <div className="space-y-1">
              <label className={label}>Căn cứ đã kiểm tra</label>
              <textarea rows={2} value={evidence} onChange={(e) => setEvidence(e.target.value)} className={input} placeholder="Hồ sơ lô, mẫu lưu, nhật ký thiết bị, ảnh khách gửi..." />
            </div>
            <div className="space-y-1">
              <label className={label}>Kết luận xác minh *</label>
              <textarea rows={2} value={conclusion} onChange={(e) => setConclusion(e.target.value)} className={input} />
            </div>
            {valid === false && (
              <div className="space-y-1">
                <label className={label}>Phản hồi gửi khách *</label>
                <textarea rows={2} value={reply} onChange={(e) => setReply(e.target.value)} className={input} placeholder="Giải thích cho khách vì sao không phải lỗi sản phẩm / dịch vụ, hướng dẫn sử dụng đúng..." />
              </div>
            )}
            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy || !conclusion.trim() || (valid === false && !reply.trim())}
                onClick={() =>
                  step(
                    "verify",
                    { is_valid: valid, evidence, conclusion, customer_reply: reply },
                    valid ? "Đã xác nhận sự cố — mở xử lý khách hàng và CAPA" : "Đã đóng phiếu: không phải sự cố"
                  )
                }
                className={`${btn} ${valid ? "bg-amber-600 hover:bg-amber-500" : "bg-slate-600 hover:bg-slate-500"} text-white`}
              >
                {valid ? "Xác nhận sự cố" : "Đóng phiếu (không phải sự cố)"}
              </button>
            </div>
          </>
        )}
      </div>
    </Section>
  );
}

function Locked({ text }: { text: string }) {
  return <div className="text-[11px] text-slate-500 flex items-center gap-1.5"><Circle className="w-3 h-3" /> {text}</div>;
}

function TrackA({ inc, data, enabled, locked, busy, step }: { inc: any; data: ReturnType<typeof caseDataOf>; enabled: boolean; locked: boolean; busy: boolean; step: StepFn }) {
  const c = data.containment;
  const [type, setType] = useState("REPLACE");
  const [note, setNote] = useState("");
  const [ref, setRef] = useState("");
  const [satNote, setSatNote] = useState("");
  const actions = c.actions || [];
  return (
    <Section
      icon={HeartHandshake}
      title="3A. Làm khách hàng hài lòng"
      className={containmentDone(c) ? "!border-emerald-500/30" : ""}
      right={containmentDone(c) ? <span className="text-[10px] font-bold text-emerald-300">Hoàn tất</span> : null}
    >
      {locked ? (
        <Locked text="Mở sau khi xác minh là sự cố thật." />
      ) : (
        <div className="space-y-3 text-xs text-slate-300">
          <p className="text-[11px] text-slate-400">Biện pháp tức thời cho khách (song song với phân tích nguyên nhân): đổi hàng, hỗ trợ kỹ thuật, bồi hoàn… rồi xác nhận khách hài lòng.</p>
          {actions.length > 0 ? (
            <ul className="space-y-1.5">
              {actions.map((a, i) => (
                <li key={i} className="rounded-lg bg-slate-950/50 border border-white/5 p-2">
                  <div className="font-bold text-slate-200">
                    {CONTAINMENT_TYPES[a.type] || a.type}
                    {a.ref_code && <span className="font-mono text-indigo-200"> · {a.ref_code}</span>}
                  </div>
                  <div className="whitespace-pre-wrap break-words">{a.note}</div>
                  <div className="text-[10px] text-slate-500">
                    {a.by} · {fmt(a.at, true)}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-[11px] text-slate-500">Chưa ghi biện pháp nào.</div>
          )}
          {enabled && (
            <div className="rounded-xl border border-white/10 p-3 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select value={type} onChange={(e) => setType(e.target.value)} className={input}>
                  {Object.entries(CONTAINMENT_TYPES).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Mã chứng từ (RMA, phiếu xuất…) nếu có" className={input} />
              </div>
              <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Đã làm gì cho khách, khi nào, ai thực hiện..." className={input} />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy || !note.trim()}
                  onClick={async () => {
                    if (await step("containment_add", { type, note, ref_code: ref }, "Đã ghi biện pháp cho khách")) {
                      setNote("");
                      setRef("");
                    }
                  }}
                  className={`${btn} bg-indigo-600 hover:bg-indigo-500 text-white`}
                >
                  Ghi biện pháp
                </button>
              </div>
            </div>
          )}
          {c.satisfied != null && (
            <div className={`rounded-lg p-2 border ${c.satisfied ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-100" : "border-rose-500/30 bg-rose-500/10 text-rose-100"}`}>
              <b>{c.satisfied ? "Khách xác nhận hài lòng" : "Khách chưa hài lòng"}</b>
              {c.satisfaction_note && <div className="whitespace-pre-wrap">{c.satisfaction_note}</div>}
              {c.confirmed_by && (
                <div className="text-[10px] opacity-70">
                  {c.confirmed_by} · {fmt(c.confirmed_at, true)}
                </div>
              )}
            </div>
          )}
          {enabled && !containmentDone(c) && actions.length > 0 && (
            <div className="rounded-xl border border-white/10 p-3 space-y-2">
              <label className={label}>Phản hồi của khách sau xử lý *</label>
              <textarea rows={2} value={satNote} onChange={(e) => setSatNote(e.target.value)} placeholder="Ai xác nhận, qua kênh nào (điện thoại, email, biên bản)..." className={input} />
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" disabled={busy || !satNote.trim()} onClick={() => step("containment_confirm", { satisfied: false, note: satNote }, "Đã ghi: khách chưa hài lòng")} className={`${btn} border border-rose-500/40 text-rose-200 hover:bg-rose-500/10`}>
                  Khách chưa hài lòng
                </button>
                <button type="button" disabled={busy || !satNote.trim()} onClick={() => step("containment_confirm", { satisfied: true, note: satNote }, "Đã ghi: khách hài lòng")} className={`${btn} bg-emerald-600 hover:bg-emerald-500 text-white`}>
                  <CheckCircle2 className="w-4 h-4" /> Khách đã hài lòng
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

function TrackB({
  inc,
  data,
  enabled,
  locked,
  busy,
  step,
  onOpenAnalysis,
  canHandle,
}: {
  inc: any;
  data: ReturnType<typeof caseDataOf>;
  enabled: boolean;
  locked: boolean;
  busy: boolean;
  step: StepFn;
  onOpenAnalysis?: (code: string) => void;
  canHandle: boolean;
}) {
  const saved = data.capa;
  const [f, setF] = useState<CaseCapa>(() => ({ ...saved, five_why: saved.five_why?.length ? saved.five_why : ["", "", ""], ishikawa: saved.ishikawa || {} }));
  const [effResult, setEffResult] = useState("");
  const [showFishbone, setShowFishbone] = useState(() => Object.values(saved.ishikawa || {}).some(Boolean));
  useEffect(() => {
    setF({ ...data.capa, five_why: data.capa.five_why?.length ? data.capa.five_why : ["", "", ""], ishikawa: data.capa.ishikawa || {} });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inc.updated_at]);
  const dirty = useMemo(() => JSON.stringify({ ...saved, five_why: saved.five_why || [] }) !== JSON.stringify({ ...f, five_why: (f.five_why || []).filter((x) => x.trim()) }), [saved, f]);
  const ro = !enabled;
  const set = (k: keyof CaseCapa, v: any) => setF((p) => ({ ...p, [k]: v }));
  const whys = f.five_why || [];
  const hasAction = !!(saved.corrective || saved.preventive);

  return (
    <Section
      icon={FlaskConical}
      title="3B. Nguyên nhân gốc & CAPA"
      className={capaDone(saved) ? "!border-emerald-500/30" : ""}
      right={
        capaDone(saved) ? (
          <span className="text-[10px] font-bold text-emerald-300">Hoàn tất</span>
        ) : canHandle && onOpenAnalysis && !locked ? (
          <button type="button" onClick={() => onOpenAnalysis(inc.incident_code)} className="text-[11px] font-bold text-indigo-300 hover:text-indigo-200 cursor-pointer" title="Màn 6 bước của Application: khai thác sâu, thí nghiệm kiểm chứng">
            Công cụ 6 bước / thí nghiệm →
          </button>
        ) : null
      }
    >
      {locked ? (
        <Locked text="Mở sau khi xác minh là sự cố thật." />
      ) : (
        <div className="space-y-3 text-xs text-slate-300">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="space-y-1">
              <label className={label}>Phương pháp</label>
              <select disabled={ro} value={f.method || ""} onChange={(e) => set("method", e.target.value)} className={input}>
                <option value="">—</option>
                {Object.entries(RCA_METHODS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className={label}>Phụ trách CAPA</label>
              <input disabled={ro} value={f.owner || ""} onChange={(e) => set("owner", e.target.value)} className={input} />
            </div>
            <div className="space-y-1">
              <label className={label}>Hạn hoàn thành CAPA</label>
              <input disabled={ro} type="date" value={f.due_date || ""} onChange={(e) => set("due_date", e.target.value)} className={input} />
            </div>
          </div>

          <div className="space-y-1">
            <label className={label}>5 Why (hỏi “vì sao” đến khi ra nguyên nhân gốc)</label>
            {whys.map((w, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="text-[10px] text-slate-500 w-12 shrink-0">Vì sao {i + 1}</span>
                <input
                  disabled={ro}
                  value={w}
                  onChange={(e) => set("five_why", whys.map((x, j) => (j === i ? e.target.value : x)))}
                  className={`${input} !py-1.5`}
                />
              </div>
            ))}
            {!ro && whys.length < 7 && (
              <button type="button" onClick={() => set("five_why", [...whys, ""])} className="text-[11px] text-indigo-300 hover:text-indigo-200 cursor-pointer">
                + thêm “vì sao”
              </button>
            )}
          </div>

          <div>
            <button type="button" onClick={() => setShowFishbone((s) => !s)} className="text-[11px] font-bold text-slate-300 hover:text-white cursor-pointer">
              {showFishbone ? "▾" : "▸"} Xương cá – Ishikawa 6M
            </button>
            {showFishbone && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                {Object.entries(ISHIKAWA_6M).map(([k, l]) => (
                  <div key={k} className="space-y-1">
                    <label className="text-[10px] text-slate-500">{l}</label>
                    <input disabled={ro} value={f.ishikawa?.[k] || ""} onChange={(e) => set("ishikawa", { ...(f.ishikawa || {}), [k]: e.target.value })} className={`${input} !py-1.5`} />
                  </div>
                ))}
              </div>
            )}
          </div>

          <TextArea ro={ro} label="Nguyên nhân gốc (kết luận) *" value={f.root_cause} onChange={(v) => set("root_cause", v)} />
          <TextArea ro={ro} label="Trả lời khách hàng (nguyên nhân & cam kết)" value={f.customer_reply} onChange={(v) => set("customer_reply", v)} placeholder="Nội dung báo cáo gửi khách: nguyên nhân, biện pháp đã và sẽ làm" />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-2">
            <TextArea ro={ro} label="Khắc phục tức thời (Correction)" value={f.correction} onChange={(v) => set("correction", v)} placeholder="Xử lý sản phẩm lỗi: phong tỏa, thu hồi, làm lại..." />
            <TextArea ro={ro} label="Hành động khắc phục (CA)" value={f.corrective} onChange={(v) => set("corrective", v)} placeholder="Loại bỏ nguyên nhân gốc để không lặp lại" />
            <TextArea ro={ro} label="Hành động phòng ngừa (PA)" value={f.preventive} onChange={(v) => set("preventive", v)} placeholder="Áp dụng cho sản phẩm / quy trình tương tự" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-end">
            <div className="space-y-1">
              <label className={label}>Ngày kiểm tra hiệu lực dự kiến</label>
              <input disabled={ro} type="date" value={f.effectiveness_due || ""} onChange={(e) => set("effectiveness_due", e.target.value)} className={input} />
            </div>
            {!ro && (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy || !dirty}
                  onClick={() => step("capa_save", { capa: { ...f, five_why: (f.five_why || []).filter((x) => x.trim()) } }, "Đã lưu phân tích nguyên nhân / CAPA")}
                  className={`${btn} bg-indigo-600 hover:bg-indigo-500 text-white`}
                >
                  Lưu nguyên nhân & CAPA
                </button>
              </div>
            )}
          </div>

          {saved.effective != null && (
            <div className={`rounded-lg p-2 border ${saved.effective ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-100" : "border-rose-500/30 bg-rose-500/10 text-rose-100"}`}>
              <b>{saved.effective ? "CAPA có hiệu lực" : "CAPA chưa hiệu lực — cần làm lại"}</b>
              {saved.effectiveness_result && <div className="whitespace-pre-wrap">{saved.effectiveness_result}</div>}
              {saved.verified_by && (
                <div className="text-[10px] opacity-70">
                  {saved.verified_by} · {fmt(saved.verified_at, true)}
                </div>
              )}
            </div>
          )}
          {!ro && !capaDone(saved) && (
            <div className="rounded-xl border border-white/10 p-3 space-y-2">
              <label className={label}>Kiểm tra hiệu lực CAPA</label>
              {!saved.root_cause || !hasAction ? (
                <div className="text-[11px] text-slate-500">Lưu nguyên nhân gốc và ít nhất một hành động khắc phục / phòng ngừa trước khi kiểm tra hiệu lực.</div>
              ) : (
                <>
                  <textarea rows={2} value={effResult} onChange={(e) => setEffResult(e.target.value)} placeholder="Theo dõi bao lâu, các lô / khách sau đó có lặp lại không, bằng chứng..." className={input} />
                  <div className="flex flex-wrap justify-end gap-2">
                    <button type="button" disabled={busy || !effResult.trim() || dirty} onClick={() => step("capa_verify", { effective: false, result: effResult }, "Đã ghi: CAPA chưa hiệu lực")} className={`${btn} border border-rose-500/40 text-rose-200 hover:bg-rose-500/10`}>
                      Chưa hiệu lực
                    </button>
                    <button type="button" disabled={busy || !effResult.trim() || dirty} onClick={() => step("capa_verify", { effective: true, result: effResult }, "Đã ghi: CAPA có hiệu lực")} className={`${btn} bg-emerald-600 hover:bg-emerald-500 text-white`}>
                      <CheckCircle2 className="w-4 h-4" /> CAPA có hiệu lực
                    </button>
                  </div>
                  {dirty && <div className="text-[10px] text-amber-300 text-right">Lưu thay đổi CAPA trước khi kiểm tra hiệu lực.</div>}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

function TextArea({ ro, label: l, value, onChange, placeholder }: { ro: boolean; label: string; value?: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="space-y-1">
      <label className={label}>{l}</label>
      <textarea disabled={ro} rows={2} value={value || ""} onChange={(e) => onChange(e.target.value)} placeholder={ro ? "" : placeholder} className={`${input} disabled:opacity-80`} />
    </div>
  );
}

function RelatedDocs({ inc, related, canLink, onLink }: { inc: any; related: Related; canLink: boolean; onLink: (kind: "rma" | "recall", code: string, unlink?: boolean) => void }) {
  const Row = ({ kind, code, sub, linked }: { kind: "rma" | "recall"; code: string; sub: string; linked: boolean }) => (
    <li className="flex items-center justify-between gap-2 text-[11px]">
      <div className="min-w-0">
        <span className={`font-mono font-bold ${linked ? "text-indigo-200" : "text-slate-300"}`}>{code}</span>
        <span className="text-slate-500"> · {sub}</span>
      </div>
      {canLink && (
        <button type="button" onClick={() => onLink(kind, code, linked)} className={`shrink-0 text-[10px] font-bold cursor-pointer ${linked ? "text-slate-400 hover:text-rose-300" : "text-indigo-300 hover:text-indigo-200"}`}>
          {linked ? "Bỏ liên kết" : "Liên kết"}
        </button>
      )}
    </li>
  );
  return (
    <Section icon={Link2} title="Chứng từ liên quan">
      <div className="space-y-3">
        <div>
          <div className={label}>Phiếu trả hàng (RMA) — cùng đơn / khách</div>
          {related.rma.length ? (
            <ul className="space-y-1 mt-1">
              {related.rma.map((r) => (
                <Row key={r.rma_code} kind="rma" code={r.rma_code} linked={r.linked} sub={[r.order_code, r.status, fmt(r.created_at)].filter(Boolean).join(" · ")} />
              ))}
            </ul>
          ) : (
            <div className="text-[11px] text-slate-500">Không có.</div>
          )}
        </div>
        <div>
          <div className={label}>Thu hồi lô {inc.lot_number ? `— lô ${inc.lot_number}` : ""}</div>
          {related.recall.length ? (
            <ul className="space-y-1 mt-1">
              {related.recall.map((r) => (
                <Row key={r.recall_code} kind="recall" code={r.recall_code} linked={r.linked} sub={[r.lot_number, r.status, fmt(r.created_at)].filter(Boolean).join(" · ")} />
              ))}
            </ul>
          ) : (
            <div className="text-[11px] text-slate-500">Không có.</div>
          )}
        </div>
        <div>
          <div className={label}>Khiếu nại khác cùng lô / sản phẩm</div>
          {related.similar.length ? (
            <ul className="space-y-1 mt-1">
              {related.similar.map((s) => (
                <li key={s.incident_code} className="text-[11px] text-slate-300">
                  <span className="font-mono">{s.incident_code}</span> · {s.customer_name} · {fmt(s.created_at)}
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-[11px] text-slate-500">Không có — chưa thấy dấu hiệu lặp lại.</div>
          )}
        </div>
      </div>
    </Section>
  );
}
