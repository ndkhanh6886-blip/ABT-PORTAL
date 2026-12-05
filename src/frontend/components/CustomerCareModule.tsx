"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { HeartHandshake, Wrench, ShieldAlert, Plus, Search, RefreshCw, Paperclip, ArrowLeft, ClipboardCheck } from "lucide-react";
import { useAuth } from "@/frontend/contexts/AuthContext";
import { useNotification } from "@/frontend/contexts/NotificationContext";
import { Modal } from "@/frontend/components/Modal";
import { AttachmentPicker, AttachmentList, type Attachment } from "@/frontend/components/AttachmentPicker";
import { TechCareLog } from "@/frontend/components/TechCareLog";
import {
  INCIDENT_CATEGORIES,
  INCIDENT_SEVERITIES,
  INCIDENT_SEVERITY_LABEL,
  INCIDENT_SOURCE_LABEL,
  INCIDENT_STEPS,
} from "@/shared/customerCare";

// Màn xử lý sự cố 6 bước & CAPA của phòng Application: chỉ tải khi người xử lý mở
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
};

const dt = (v: any) => {
  if (!v) return "";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v).slice(0, 10) : d.toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
};
const attachmentsOf = (v: any): Attachment[] => {
  if (Array.isArray(v)) return v;
  try {
    const p = JSON.parse(String(v || "[]"));
    return Array.isArray(p) ? p : [];
  } catch {
    return [];
  }
};
const stepOf = (i: Incident) => i.current_step || "Step1";
const isDone = (i: Incident) => stepOf(i) === "Completed";
const categoryLabel = (c?: string) =>
  String(c || "")
    .split(",")
    .map((x) => INCIDENT_CATEGORIES[x.trim()] || x.trim())
    .filter(Boolean)
    .join(", ");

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

function StepProgress({ step }: { step: string }) {
  const keys = Object.keys(INCIDENT_STEPS);
  const idx = Math.max(0, keys.indexOf(step));
  return (
    <div className="flex items-center gap-1">
      {keys.map((k, i) => (
        <div
          key={k}
          title={INCIDENT_STEPS[k]}
          className={`h-1.5 flex-1 rounded-full ${i <= idx ? (step === "Completed" ? "bg-emerald-500" : "bg-indigo-500") : "bg-white/10"}`}
        />
      ))}
    </div>
  );
}

/** Danh sách khiếu nại / sự cố cho mọi phòng: theo dõi tiến độ xử lý và báo sự cố thay khách hàng. */
function IncidentDesk({ canReport, canHandle, userName, onOpenHandling }: { canReport: boolean; canHandle: boolean; userName: string; onOpenHandling: () => void }) {
  const { showToast } = useNotification();
  const [rows, setRows] = useState<Incident[]>([]);
  const [loading, setLoading] = useState(false);
  const [state, setState] = useState<"open" | "done" | "">("open");
  const [search, setSearch] = useState("");
  const [mineOnly, setMineOnly] = useState(false);
  const [selected, setSelected] = useState<Incident | null>(null);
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
  useEffect(() => {
    if (selected) setSelected(rows.find((r) => r.id === selected.id) || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const counts = useMemo(
    () => ({
      open: rows.filter((r) => !isDone(r)).length,
      critical: rows.filter((r) => !isDone(r) && (r.severity === "HIGH" || r.severity === "CRITICAL")).length,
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
      showToast(`Đã gửi phiếu ${d.incident?.incident_code || ""} sang bộ phận xử lý sự cố`, "success");
      setOpen(false);
      setForm(emptyReport());
      setState("open");
      load();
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
            Một danh sách chung cho phiếu khách tự báo qua cổng, phiếu Kinh doanh báo và phiếu Application báo. Bộ phận Application xử lý theo quy trình 6 bước & CAPA.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canHandle && (
            <button
              type="button"
              onClick={onOpenHandling}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 font-bold text-xs cursor-pointer"
            >
              <ClipboardCheck className="w-4 h-4" /> Xử lý sự cố (6 bước & CAPA)
            </button>
          )}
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
          {counts.open} phiếu đang xử lý{counts.critical > 0 && <span className="text-rose-300 font-bold"> · {counts.critical} phiếu mức Cao / Nghiêm trọng</span>}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-4">
        <div className={`rounded-2xl border border-white/10 overflow-x-auto ${selected ? "xl:col-span-3" : "xl:col-span-5"}`}>
          <table className="w-full text-xs">
            <thead className="bg-white/5 text-slate-400 text-[10px] uppercase">
              <tr>
                <th className="text-left p-3">Mã / Ngày</th>
                <th className="text-left p-3">Khách hàng</th>
                <th className="text-left p-3">Sản phẩm / Lô</th>
                <th className="text-left p-3">Mức độ</th>
                <th className="text-left p-3 min-w-[160px]">Tiến độ</th>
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
                  onClick={() => setSelected(r)}
                  className={`border-t border-white/5 align-top cursor-pointer hover:bg-white/5 ${selected?.id === r.id ? "bg-indigo-500/10" : ""}`}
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
                    <div className={`text-[11px] font-bold mb-1 ${isDone(r) ? "text-emerald-300" : "text-indigo-200"}`}>
                      {isDone(r) && r.resolution_status === "Not an issue" ? "Không phải sự cố" : INCIDENT_STEPS[stepOf(r)] || stepOf(r)}
                    </div>
                    <StepProgress step={stepOf(r)} />
                    {r.handled_by && <div className="text-[10px] text-slate-400 mt-1">Xử lý: {r.handled_by}</div>}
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

        {selected && (
          <div className="xl:col-span-2 rounded-2xl border border-white/10 bg-slate-900/40 p-4 space-y-3 text-xs text-slate-300 self-start">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-mono font-black text-white">{selected.incident_code}</div>
                <div className="text-[11px] text-slate-400">
                  {selected.customer_name}
                  {selected.customer_phone ? ` · ${selected.customer_phone}` : ""}
                </div>
              </div>
              <button type="button" onClick={() => setSelected(null)} className="text-slate-400 hover:text-white cursor-pointer text-[11px]">
                Đóng
              </button>
            </div>
            <StepProgress step={stepOf(selected)} />
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className={label}>Phân loại</div>
                <div>{categoryLabel(selected.incident_category) || "—"}</div>
              </div>
              <div>
                <div className={label}>Mức độ</div>
                <div>{INCIDENT_SEVERITY_LABEL[selected.severity || "MEDIUM"] || selected.severity}</div>
              </div>
              <div>
                <div className={label}>Sản phẩm</div>
                <div>
                  {selected.product_name || "—"} {selected.product_code && <span className="text-slate-500">({selected.product_code})</span>}
                </div>
              </div>
              <div>
                <div className={label}>Lô / Đơn hàng</div>
                <div>
                  {selected.lot_number || "—"}
                  {selected.order_code ? ` · ${selected.order_code}` : ""}
                </div>
              </div>
              {selected.instrument_model && (
                <div>
                  <div className={label}>Thiết bị</div>
                  <div>{selected.instrument_model}</div>
                </div>
              )}
              <div>
                <div className={label}>Người báo</div>
                <div>
                  {selected.reported_by || "Khách hàng"} — {INCIDENT_SOURCE_LABEL[selected.source || "PORTAL"]}
                </div>
              </div>
            </div>
            <div>
              <div className={label}>Mô tả</div>
              <div className="whitespace-pre-wrap break-words">{selected.description}</div>
            </div>
            {attachmentsOf(selected.attachments).length > 0 && (
              <div>
                <div className={`${label} flex items-center gap-1`}>
                  <Paperclip className="w-3 h-3" /> Tệp đính kèm
                </div>
                <AttachmentList files={attachmentsOf(selected.attachments)} />
              </div>
            )}
            <div className="rounded-xl border border-white/10 bg-slate-950/40 p-3 space-y-2">
              <div className="font-bold text-white">Kết quả xử lý</div>
              <div>
                <span className="text-slate-400">Tiến độ: </span>
                {INCIDENT_STEPS[stepOf(selected)] || stepOf(selected)}
                {selected.handled_by ? ` — ${selected.handled_by}` : ""}
              </div>
              {selected.not_real_issue_reason && (
                <div>
                  <span className="text-slate-400">Không phải sự cố: </span>
                  {selected.not_real_issue_reason}
                </div>
              )}
              {selected.root_cause_conclusion && (
                <div>
                  <span className="text-slate-400">Nguyên nhân: </span>
                  {selected.root_cause_conclusion}
                </div>
              )}
              {selected.final_customer_solution && (
                <div>
                  <span className="text-slate-400">Giải pháp cho khách: </span>
                  {selected.final_customer_solution}
                </div>
              )}
              {selected.corrective_actions && (
                <div>
                  <span className="text-slate-400">Khắc phục: </span>
                  {selected.corrective_actions}
                </div>
              )}
              {selected.preventive_actions && (
                <div>
                  <span className="text-slate-400">Phòng ngừa: </span>
                  {selected.preventive_actions}
                </div>
              )}
              {!selected.root_cause_conclusion && !selected.final_customer_solution && !selected.not_real_issue_reason && (
                <div className="text-slate-500">Chưa có kết luận. Cập nhật mới nhất: {dt(selected.updated_at) || "—"}</div>
              )}
            </div>
          </div>
        )}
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
  const [tab, setTab] = useState<SubTab>(() => {
    try {
      const pending = sessionStorage.getItem("care_pending_subtab");
      sessionStorage.removeItem("care_pending_subtab");
      if (pending === "sales" || pending === "tech" || pending === "incidents") return pending;
    } catch {}
    return can("care.sales.manage") || !can("care.tech.manage") ? "sales" : "tech";
  });
  const [handling, setHandling] = useState(false);

  // mở thẳng một tab từ thông báo / liên kết cũ của phòng Application
  useEffect(() => {
    const onNav = (e: any) => {
      const sub = e?.detail?.tab === "customer-care" ? e.detail.subTab : null;
      if (sub === "sales" || sub === "tech" || sub === "incidents") {
        try { sessionStorage.removeItem("care_pending_subtab"); } catch {}
        setTab(sub);
        setHandling(false);
      }
    };
    window.addEventListener("tbr-navigate" as any, onNav);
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
                  setHandling(false);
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
      {tab === "incidents" && !handling && (
        <IncidentDesk
          canReport={can("care.incident.report")}
          canHandle={can("care.incident.handle") && can("application.view")}
          userName={userName}
          onOpenHandling={() => setHandling(true)}
        />
      )}
      {tab === "incidents" && handling && (
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => setHandling(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-white/10 text-slate-300 hover:text-white text-xs font-bold cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Về danh sách khiếu nại & sự cố
          </button>
          <ApplicationIssues only="issues" />
        </div>
      )}
    </div>
  );
}
