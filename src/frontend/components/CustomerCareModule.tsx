"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { HeartHandshake, Wrench, ShieldAlert, Plus, Search, RefreshCw, ArrowLeft } from "lucide-react";
import { useAuth } from "@/frontend/contexts/AuthContext";
import { useNotification } from "@/frontend/contexts/NotificationContext";
import { Modal } from "@/frontend/components/Modal";
import { AttachmentPicker, type Attachment } from "@/frontend/components/AttachmentPicker";
import { IncidentCaseView, DeadlineBadge, STAGE_TONE } from "@/frontend/components/IncidentCaseView";
import { TechCareLog } from "@/frontend/components/TechCareLog";
import {
  INCIDENT_CATEGORIES,
  INCIDENT_SEVERITIES,
  INCIDENT_SEVERITY_LABEL,
  INCIDENT_SOURCE_LABEL,
  CASE_STAGE_LABEL,
  caseDataOf,
  caseStageOf,
  containmentDone,
  capaDone,
} from "@/shared/customerCare";

// Công cụ 6 bước của phòng Application (khai thác sâu, thí nghiệm kiểm chứng): mở từ nhánh CAPA của hồ sơ, chỉ tải khi cần
const ApplicationIssues = dynamic(() => import("@/frontend/components/ApplicationFullABT").then((m) => m.ApplicationFullABT), {
  ssr: false,
  loading: () => <div className="p-8 text-center text-xs text-slate-400">Đang tải màn xử lý sự cố...</div>,
});

type SubTab = "sales" | "tech" | "incidents";

type Incident = {
  id: number;
  incident_code: string;
  customer_name: string;
  customer_phone?: string;
  organization?: string;
  order_code?: string;
  product_code?: string;
  product_name?: string;
  lot_number?: string;
  incident_category?: string;
  severity?: string;
  instrument_model?: string;
  description: string;
  attachments?: Attachment[] | string;
  current_step?: string;
  resolution_status?: string;
  handled_by?: string;
  assigned_to?: string;
  root_cause_conclusion?: string;
  final_customer_solution?: string;
  corrective_actions?: string;
  preventive_actions?: string;
  not_real_issue_reason?: string;
  source?: string;
  reported_by?: string;
  reported_by_dept?: string;
  created_at?: string;
  updated_at?: string;
  verification?: any;
  containment?: any;
  capa_track?: any;
  due_date?: string;
  closed_at?: string;
};

const dt = (v: any) => {
  if (!v) return "";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v).slice(0, 10) : d.toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
};
const isDone = (i: Incident) => (i.current_step || "Step1") === "Completed";

const SEVERITY_TONE: Record<string, string> = {
  LOW: "bg-slate-500/15 text-slate-300 border-slate-500/30",
  MEDIUM: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  HIGH: "bg-orange-500/15 text-orange-300 border-orange-500/30",
  CRITICAL: "bg-rose-500/15 text-rose-300 border-rose-500/30",
};

const input =
  "w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2.5 text-sm text-slate-200 outline-none focus:ring-1 focus:ring-primary/50";
const label = "text-[11px] font-bold text-slate-400 uppercase";

const emptyReport = () => ({
  customer_name: "",
  customer_phone: "",
  organization: "",
  order_code: "",
  product_code: "",
  product_name: "",
  lot_number: "",
  instrument_model: "",
  incident_category: "PRODUCT_QUALITY",
  severity: "MEDIUM",
  description: "",
  attachments: [] as Attachment[],
});

/** Tiến độ hai nhánh song song: A = khách hài lòng, B = nguyên nhân gốc & CAPA. */
function TrackDots({ inc }: { inc: Incident }) {
  const stage = caseStageOf(inc);
  if (stage === "CLOSED_INVALID" || stage === "RECEIVED" || stage === "VERIFYING") return null;
  const d = caseDataOf(inc);
  const dot = (done: boolean, failed: boolean) => (done ? "bg-emerald-400" : failed ? "bg-rose-400" : "bg-indigo-400/60");
  return (
    <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-1">
      <span className="inline-flex items-center gap-1" title="Nhánh A: làm khách hài lòng">
        <span className={`w-2 h-2 rounded-full ${dot(containmentDone(d.containment), d.containment.satisfied === false)}`} /> Khách
      </span>
      <span className="inline-flex items-center gap-1" title="Nhánh B: nguyên nhân gốc & CAPA">
        <span className={`w-2 h-2 rounded-full ${dot(capaDone(d.capa), d.capa.effective === false)}`} /> CAPA
      </span>
    </div>
  );
}

/** Danh sách khiếu nại / sự cố cho mọi phòng: theo dõi tiến độ xử lý và báo sự cố thay khách hàng. */
function IncidentDesk({ canReport, userName, onOpenCase }: { canReport: boolean; userName: string; onOpenCase: (id: number) => void }) {
  const { showToast } = useNotification();
  const [rows, setRows] = useState<Incident[]>([]);
  const [loading, setLoading] = useState(false);
  const [state, setState] = useState<"open" | "done" | "">("open");
  const [search, setSearch] = useState("");
  const [mineOnly, setMineOnly] = useState(false);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyReport);
  const [saving, setSaving] = useState(false);
  const [customers, setCustomers] = useState<{ name: string; phone?: string }[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ action: "incidents", state, customer: search, reporter: mineOnly ? userName : "" });
      const r = await fetch(`/api/customer-care?${qs}`);
      const d = await r.json().catch(() => ({}));
      if (r.ok) setRows(d.incidents || []);
      else showToast(d.error || "Không tải được danh sách sự cố", "error");
    } finally {
      setLoading(false);
    }
  }, [state, search, mineOnly, userName, showToast]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    fetch("/api/customer-care?action=customers")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && Array.isArray(d.customers) && setCustomers(d.customers))
      .catch(() => {});
  }, []);

  const counts = useMemo(
    () => ({
      open: rows.filter((r) => !isDone(r)).length,
      critical: rows.filter((r) => !isDone(r) && (r.severity === "HIGH" || r.severity === "CRITICAL")).length,
      waiting: rows.filter((r) => caseStageOf(r) === "RECEIVED").length,
    }),
    [rows]
  );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.customer_name.trim() || !form.description.trim()) {
      showToast("Cần nhập khách hàng và mô tả sự cố", "error");
      return;
    }
    setSaving(true);
    try {
      const r = await fetch("/api/customer-care?action=report_incident", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.success) {
        showToast(d.error || "Không gửi được phiếu sự cố", "error");
        return;
      }
      showToast(`Đã tiếp nhận ${d.incident?.incident_code || ""} — bộ phận xử lý sự cố sẽ xác minh trên cùng hồ sơ này`, "success");
      setOpen(false);
      setForm(emptyReport());
      setState("open");
      if (d.incident?.id) onOpenCase(Number(d.incident.id));
      else load();
    } catch {
      showToast("Lỗi kết nối máy chủ", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-black text-white flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-rose-400" /> Tiếp nhận khiếu nại & Xử lý sự cố
          </h3>
          <p className="text-[11px] text-slate-400">
            Mỗi khiếu nại là một hồ sơ xuyên suốt: tiếp nhận → xác minh → (nếu là sự cố) song song làm khách hài lòng và phân tích nguyên nhân gốc & CAPA → đóng.
            Bấm vào một phiếu để xem và xử lý bước đang chờ.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canReport && (
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Báo khiếu nại / sự cố
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        <div className="flex bg-slate-950/70 p-1 rounded-xl border border-white/10 gap-1">
          {([
            ["open", "Đang xử lý"],
            ["done", "Đã hoàn thành"],
            ["", "Tất cả"],
          ] as const).map(([k, l]) => (
            <button
              key={k || "all"}
              type="button"
              onClick={() => setState(k)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${state === k ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-slate-200"}`}
            >
              {l}
            </button>
          ))}
        </div>
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Tìm theo khách hàng / đơn vị..." className={`${input} pl-9`} />
        </div>
        <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 px-2 cursor-pointer select-none">
          <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} className="accent-rose-500" /> Phiếu tôi báo
        </label>
        <button type="button" onClick={load} className="p-2 rounded-xl border border-white/10 text-slate-400 hover:text-white cursor-pointer" title="Tải lại">
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {state !== "done" && counts.open > 0 && (
        <div className="text-[11px] text-slate-400">
          {counts.open} phiếu đang xử lý
          {counts.waiting > 0 && <span className="text-amber-300 font-bold"> · {counts.waiting} phiếu chờ nhận xử lý</span>}
          {counts.critical > 0 && <span className="text-rose-300 font-bold"> · {counts.critical} phiếu mức Cao / Nghiêm trọng</span>}
        </div>
      )}

      <div>
        <div className="rounded-2xl border border-white/10 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-white/5 text-slate-400 text-[10px] uppercase">
              <tr>
                <th className="text-left p-3">Mã / Ngày</th>
                <th className="text-left p-3">Khách hàng</th>
                <th className="text-left p-3">Sản phẩm / Lô</th>
                <th className="text-left p-3">Mức độ</th>
                <th className="text-left p-3 min-w-[180px]">Giai đoạn</th>
                <th className="text-left p-3">Nguồn / Người báo</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-slate-500">
                    {loading ? "Đang tải..." : "Không có phiếu khiếu nại / sự cố nào."}
                  </td>
                </tr>
              )}
              {rows.map((r) => (
                <tr
                  key={r.id}
                  onClick={() => onOpenCase(r.id)}
                  className="border-t border-white/5 align-top cursor-pointer hover:bg-white/5"
                >
                  <td className="p-3 whitespace-nowrap">
                    <div className="font-bold text-white font-mono">{r.incident_code}</div>
                    <div className="text-[10px] text-slate-400">{dt(r.created_at)}</div>
                  </td>
                  <td className="p-3">
                    <div className="font-bold text-white">{r.customer_name}</div>
                    {r.organization && r.organization !== r.customer_name && <div className="text-[10px] text-slate-400">{r.organization}</div>}
                  </td>
                  <td className="p-3 text-slate-300">
                    <div>{r.product_name || r.product_code || "—"}</div>
                    {r.lot_number && <div className="text-[10px] text-slate-400">Lô {r.lot_number}</div>}
                  </td>
                  <td className="p-3 whitespace-nowrap">
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${SEVERITY_TONE[r.severity || "MEDIUM"] || SEVERITY_TONE.MEDIUM}`}>
                      {INCIDENT_SEVERITY_LABEL[r.severity || "MEDIUM"] || r.severity}
                    </span>
                  </td>
                  <td className="p-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${STAGE_TONE[caseStageOf(r)]}`}>{CASE_STAGE_LABEL[caseStageOf(r)]}</span>
                      <DeadlineBadge incident={r} />
                    </div>
                    <TrackDots inc={r} />
                    {(r.assigned_to || r.handled_by) && <div className="text-[10px] text-slate-400 mt-1">Phụ trách: {r.assigned_to || r.handled_by}</div>}
                  </td>
                  <td className="p-3 text-[11px] text-slate-300">
                    <div>{INCIDENT_SOURCE_LABEL[r.source || "PORTAL"] || r.source}</div>
                    {r.reported_by && <div className="text-[10px] text-slate-400">{r.reported_by}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal isOpen={open} onClose={() => setOpen(false)} title="BÁO KHIẾU NẠI / SỰ CỐ CỦA KHÁCH HÀNG" size="2xl">
        <form onSubmit={submit} className="space-y-4 text-slate-300">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className={label}>Khách hàng / cơ sở y tế *</label>
              <input
                required
                list="care-incident-customers"
                value={form.customer_name}
                onChange={(e) => {
                  const name = e.target.value;
                  const c = customers.find((x) => x.name === name);
                  setForm({ ...form, customer_name: name, customer_phone: form.customer_phone || c?.phone || "" });
                }}
                placeholder="Gõ để tìm khách hàng"
                className={input}
              />
              <datalist id="care-incident-customers">
                {customers.map((c) => (
                  <option key={c.name} value={c.name} />
                ))}
              </datalist>
            </div>
            <div className="space-y-1">
              <label className={label}>Người liên hệ / SĐT</label>
              <input value={form.customer_phone} onChange={(e) => setForm({ ...form, customer_phone: e.target.value })} placeholder="BS / KTV, số điện thoại" className={input} />
            </div>
            <div className="space-y-1">
              <label className={label}>Phân loại *</label>
              <select value={form.incident_category} onChange={(e) => setForm({ ...form, incident_category: e.target.value })} className={input}>
                {Object.entries(INCIDENT_CATEGORIES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className={label}>Mức độ *</label>
              <select value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })} className={input}>
                {INCIDENT_SEVERITIES.map((k) => (
                  <option key={k} value={k}>
                    {INCIDENT_SEVERITY_LABEL[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className={label}>Sản phẩm</label>
              <input value={form.product_name} onChange={(e) => setForm({ ...form, product_name: e.target.value })} placeholder="Tên sản phẩm / kit" className={input} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className={label}>Mã sản phẩm</label>
                <input value={form.product_code} onChange={(e) => setForm({ ...form, product_code: e.target.value })} className={input} />
              </div>
              <div className="space-y-1">
                <label className={label}>Số lô</label>
                <input value={form.lot_number} onChange={(e) => setForm({ ...form, lot_number: e.target.value })} className={input} />
              </div>
            </div>
            <div className="space-y-1">
              <label className={label}>Mã đơn hàng / phiếu giao</label>
              <input value={form.order_code} onChange={(e) => setForm({ ...form, order_code: e.target.value })} className={input} />
            </div>
            <div className="space-y-1">
              <label className={label}>Thiết bị liên quan</label>
              <input value={form.instrument_model} onChange={(e) => setForm({ ...form, instrument_model: e.target.value })} placeholder="Model / số serial máy (nếu có)" className={input} />
            </div>
          </div>
          <div className="space-y-1">
            <label className={label}>Mô tả sự cố / nội dung khiếu nại *</label>
            <textarea
              required
              rows={4}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Khách phản ánh gì, xảy ra khi nào, đã xử lý tạm thời ra sao, khách mong muốn gì..."
              className={input}
            />
          </div>
          <div className="rounded-xl border border-white/10 bg-slate-950/40 p-3">
            <AttachmentPicker files={form.attachments} onChange={(files) => setForm({ ...form, attachments: files })} label="Hình ảnh / tài liệu" hint="Ảnh kết quả, ảnh hàng hóa, biên bản, tin nhắn của khách..." />
          </div>
          <div className="flex gap-3 pt-3 border-t border-white/5">
            <button type="button" onClick={() => setOpen(false)} className="flex-1 py-2.5 bg-white/5 text-slate-400 hover:bg-white/10 border border-white/5 font-bold rounded-xl text-xs cursor-pointer">
              Hủy
            </button>
            <button type="submit" disabled={saving} className="flex-2 py-2.5 bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white font-bold rounded-xl text-xs cursor-pointer">
              {saving ? "Đang gửi..." : "Gửi phiếu sự cố"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

/** Khu "Chăm sóc KH & Sự cố" của Khối Kinh doanh: chăm sóc khách hàng (sale), chăm sóc kỹ thuật (APP), khiếu nại & sự cố. */
export function CustomerCareModule() {
  const { user, can } = useAuth();
  const { showToast } = useNotification();
  const userName = String((user as any)?.full_name || (user as any)?.name || "");
  const [tab, setTab] = useState<SubTab>(() => (can("care.sales.manage") || !can("care.tech.manage") ? "sales" : "tech"));
  // hồ sơ sự cố đang mở; analysisCode: đang mở công cụ 6 bước của Application cho hồ sơ đó
  const [caseId, setCaseId] = useState<number | null>(null);
  const [analysisCode, setAnalysisCode] = useState<string | null>(null);
  const [listVersion, setListVersion] = useState(0);
  const canHandle = can("care.incident.handle");

  // mở thẳng một hồ sơ từ thông báo: { tab: "customer-care", subTab: "incidents", itemId: <id> }
  useEffect(() => {
    const onNav = (e: any) => {
      const d = e?.detail;
      if (!d || d.tab !== "customer-care") return;
      if (d.subTab === "sales" || d.subTab === "tech" || d.subTab === "incidents") setTab(d.subTab);
      if (d.subTab === "incidents" && Number(d.itemId) > 0) {
        setAnalysisCode(null);
        setCaseId(Number(d.itemId));
      }
    };
    window.addEventListener("tbr-navigate" as any, onNav);
    // khu này vừa được tải do chính lần điều hướng đó (ví dụ bấm thông báo): áp dụng lại điểm đến
    const last = (window as any).__tbrLastNav;
    if (last && last.tab === "customer-care" && Date.now() - Number(last.at || 0) < 5000) onNav({ detail: last });
    return () => window.removeEventListener("tbr-navigate" as any, onNav);
  }, []);

  const tabs: { key: SubTab; label: string; icon: React.ElementType }[] = [
    { key: "sales", label: "Chăm sóc khách hàng", icon: HeartHandshake },
    { key: "tech", label: "Chăm sóc kỹ thuật", icon: Wrench },
    { key: "incidents", label: "Khiếu nại & Sự cố", icon: ShieldAlert },
  ];

  return (
    <div className="space-y-5 pb-12">
      <div className="p-4 sm:p-5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-3.5">
        <div>
          <div className="flex items-center gap-2">
            <HeartHandshake className="w-5 h-5 text-teal-400 shrink-0" />
            <h1 className="text-lg sm:text-xl font-black text-white tracking-tight uppercase">Chăm sóc khách hàng & Sự cố</h1>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Nhật ký chăm sóc của Kinh doanh và Application trên cùng một khách hàng, kèm một đầu mối duy nhất tiếp nhận khiếu nại và theo dõi xử lý sự cố.
          </p>
        </div>
        <div className="pt-2.5 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center bg-slate-950/70 p-1 rounded-xl border border-slate-800/80 gap-1">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => {
                  setTab(t.key);
                  setCaseId(null);
                  setAnalysisCode(null);
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                  tab === t.key ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/60"
                }`}
              >
                <t.icon className="w-3.5 h-3.5" /> {t.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {tab === "sales" && <TechCareLog key="sales" kind="SALES" canManage={can("care.sales.manage")} currentUserName={userName} showToast={showToast} />}
      {tab === "tech" && <TechCareLog key="tech" kind="TECH" canManage={can("care.tech.manage")} currentUserName={userName} showToast={showToast} />}
      {tab === "incidents" && caseId == null && (
        <IncidentDesk key={listVersion} canReport={can("care.incident.report")} userName={userName} onOpenCase={setCaseId} />
      )}
      {tab === "incidents" && caseId != null && !analysisCode && (
        <IncidentCaseView
          incidentId={caseId}
          canReport={can("care.incident.report")}
          canHandle={canHandle}
          userName={userName}
          onBack={() => setCaseId(null)}
          onChanged={() => setListVersion((v) => v + 1)}
          onOpenAnalysis={can("application.view") ? setAnalysisCode : undefined}
        />
      )}
      {tab === "incidents" && caseId != null && analysisCode && (
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => setAnalysisCode(null)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-white/10 text-slate-300 hover:text-white text-xs font-bold cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Về hồ sơ {analysisCode}
          </button>
          <ApplicationIssues only="issues" focusIssueCode={analysisCode} />
        </div>
      )}
    </div>
  );
}
