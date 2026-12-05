"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
    FlaskConical, Plus, Search, ChevronLeft, Save, Send, CheckCircle2, Undo2, XCircle, RotateCcw, Printer, Trash2,
    ClipboardList, TestTubes, Package, Activity, FileCheck, History, Pencil, ClipboardPaste, AlertTriangle, Loader2, Paperclip,
} from "lucide-react";
import { Modal } from "@/frontend/components/Modal";
import { AttachmentPicker, AttachmentList, type Attachment } from "@/frontend/components/AttachmentPicker";
import { DateInputVN } from "@/frontend/components/DateInputVN";
import { useNotification } from "@/frontend/contexts/NotificationContext";
import { writeSafePrintDocument } from "@/frontend/utils/safePrint";
import { escapeHtml } from "@/backend/services/html";
import { todayVN } from "@/backend/services/dates";
import {
    ACTION_LABELS, EXP_STATUSES, EXP_TYPES, ITEM_KINDS, VERDICTS, editableFields, labelOf, parsePastedResults, parseQualitative,
    type ExpAction, type ExpStatus, type ExperimentStats, type Ratio,
} from "@/backend/services/appExperiments";

const API = "/api/application/experiments";

type Me = { canEdit: boolean; canApprove: boolean; name: string };
type ListRow = {
    id: number; code: string; title: string; exp_type: string; product_name: string | null; customer_name: string | null; issue_id: string | null;
    owner_name: string | null; planned_start: string | null; planned_end: string | null; status: ExpStatus; verdict: string | null;
    sample_count: number; run_count: number; valid_run_count: number; updated_at: string;
};
type Sample = { sample_code: string; sample_type: string; source: string; collected_date: string; ref_result: string; ref_value: string; note: string };
type Item = { kind: string; name: string; lot_or_serial: string; expiry_date: string; note: string };
type ResultRow = { sample_code: string; value: string; result: string; note: string };
type Run = {
    id: number; run_no: number; run_date: string | null; operator: string | null; equipment: string | null; conditions: string | null; value_label: string | null;
    is_valid: boolean; invalid_reason: string | null; results: { sample_code: string; value: number | null; result: string; note: string }[]; note: string | null;
    attachments: Attachment[];
};
type Detail = {
    experiment: any; samples: any[]; items: any[]; runs: Run[]; events: any[]; stats: ExperimentStats; actions: ExpAction[]; me: Me; notice?: any;
};

const ymd = (v: any) => (v ? String(v).slice(0, 10) : "");
const vn = (v: any) => { const s = ymd(v); return s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : ""; };
const vnTime = (v: any) => {
    if (!v) return "";
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return String(v);
    return d.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" });
};
const pct = (r: Ratio | null | undefined) => (r && r.value !== null ? `${(r.value * 100).toFixed(1)}%` : "—");
const ci = (r: Ratio | null | undefined) => (r && r.low !== null && r.high !== null ? `${(r.low * 100).toFixed(1)}–${(r.high * 100).toFixed(1)}%` : "");
const fmtNum = (n: number | null | undefined, d = 2) => (n === null || n === undefined || !Number.isFinite(n) ? "—" : Number(n.toFixed(d)).toString());
const qualLabel = (q: string) => (q === "POS" ? "Dương" : q === "NEG" ? "Âm" : q === "INVALID" ? "Không hợp lệ" : "");

const STATUS_TONE: Record<string, string> = {
    DRAFT: "bg-slate-500/10 border-slate-500/30 text-slate-300",
    PROTOCOL_REVIEW: "bg-amber-500/10 border-amber-500/30 text-amber-400",
    IN_PROGRESS: "bg-sky-500/10 border-sky-500/30 text-sky-400",
    REPORT_REVIEW: "bg-violet-500/10 border-violet-500/30 text-violet-400",
    COMPLETED: "bg-emerald-500/10 border-emerald-500/30 text-emerald-400",
    CANCELLED: "bg-rose-500/10 border-rose-500/30 text-rose-400",
};
const VERDICT_TONE: Record<string, string> = { PASS: "text-emerald-400", FAIL: "text-rose-400", CONDITIONAL: "text-amber-400" };

const inputCls = "w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-sm text-slate-200 outline-none focus:ring-1 focus:ring-primary/50 disabled:opacity-60";
const cellCls = "w-full bg-transparent border border-white/10 rounded-lg px-2 py-1 text-xs text-slate-200 outline-none focus:ring-1 focus:ring-primary/50 disabled:opacity-60";
const labelCls = "text-[11px] font-bold text-slate-400 uppercase";
const btn = "inline-flex items-center gap-1.5 px-3 py-2 rounded-xl font-bold text-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition";
const btnPrimary = `${btn} bg-indigo-600 hover:bg-indigo-500 text-white`;
const btnGhost = `${btn} border border-white/10 text-slate-300 hover:bg-white/10`;

async function api(method: "GET" | "POST", url: string, body?: unknown) {
    const res = await fetch(url, method === "POST" ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Lỗi ${res.status}`);
    return data;
}

function StatusBadge({ status }: { status: string }) {
    return <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border whitespace-nowrap ${STATUS_TONE[status] || ""}`}>{labelOf(EXP_STATUSES, status)}</span>;
}

/** Thí nghiệm & Đánh giá của Phòng Application: danh sách + màn chi tiết một hồ sơ. */
export function ApplicationExperiments({
    openId, onOpenHandled, createPreset, onCreatePresetHandled, onCreated,
}: {
    /** mở thẳng một hồ sơ (vd. từ CAPA bước 5) */
    openId?: number | null;
    onOpenHandled?: () => void;
    /** mở khung tạo mới với dữ liệu điền sẵn */
    createPreset?: Record<string, any> | null;
    onCreatePresetHandled?: () => void;
    onCreated?: (exp: { id: number; code: string; issue_id?: string | null; status: string }) => void;
}) {
    const [selectedId, setSelectedId] = useState<number | null>(null);
    const [rows, setRows] = useState<ListRow[]>([]);
    const [me, setMe] = useState<Me>({ canEdit: false, canApprove: false, name: "" });
    const [loading, setLoading] = useState(false);
    const [filterStatus, setFilterStatus] = useState("");
    const [filterType, setFilterType] = useState("");
    const [search, setSearch] = useState("");
    const [createOpen, setCreateOpen] = useState(false);
    const [preset, setPreset] = useState<Record<string, any> | null>(null);
    const { showToast } = useNotification();

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const d = await api("GET", API);
            setRows(d.experiments || []);
            if (d.me) setMe(d.me);
        } catch (e: any) {
            showToast(`Không tải được danh sách thí nghiệm: ${e.message}`, "error");
        } finally {
            setLoading(false);
        }
    }, [showToast]);

    useEffect(() => { load(); }, [load]);
    useEffect(() => { if (openId) { setSelectedId(openId); onOpenHandled?.(); } }, [openId, onOpenHandled]);
    useEffect(() => {
        if (createPreset) { setPreset(createPreset); setCreateOpen(true); onCreatePresetHandled?.(); }
    }, [createPreset, onCreatePresetHandled]);

    const counts = useMemo(() => {
        const c: Record<string, number> = {};
        for (const r of rows) c[r.status] = (c[r.status] || 0) + 1;
        return c;
    }, [rows]);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return rows.filter(r =>
            (!filterStatus || r.status === filterStatus) && (!filterType || r.exp_type === filterType) &&
            (!q || [r.code, r.title, r.product_name, r.customer_name, r.owner_name].some(x => String(x || "").toLowerCase().includes(q))));
    }, [rows, filterStatus, filterType, search]);

    if (selectedId) {
        return <ExperimentDetail id={selectedId} onBack={() => { setSelectedId(null); load(); }} />;
    }

    return (
        <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h3 className="text-sm font-black text-white flex items-center gap-2"><FlaskConical className="w-4 h-4 text-orange-400" /> Thí nghiệm & Đánh giá ứng dụng</h3>
                    <p className="text-[11px] text-slate-400">Đánh giá kit trên mẫu lâm sàng, so sánh thiết bị / phương pháp, xác nhận hiệu năng tại khách hàng, kiểm chứng sự cố. Đề cương → duyệt → các lần chạy → báo cáo → duyệt.</p>
                </div>
                {me.canEdit && (
                    <button type="button" onClick={() => { setPreset(null); setCreateOpen(true); }} className={btnPrimary}>
                        <Plus className="w-4 h-4" /> Lập thí nghiệm mới
                    </button>
                )}
            </div>

            <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
                {EXP_STATUSES.map(s => (
                    <button key={s.key} type="button" onClick={() => setFilterStatus(filterStatus === s.key ? "" : s.key)}
                        className={`text-left rounded-2xl border p-3 cursor-pointer transition ${filterStatus === s.key ? "ring-1 ring-indigo-500 " : ""}${STATUS_TONE[s.key]}`}>
                        <div className="text-[10px] font-bold uppercase opacity-80">{s.label}</div>
                        <div className="text-xl font-black">{counts[s.key] || 0}</div>
                    </button>
                ))}
            </div>

            <div className="flex flex-wrap gap-2">
                <div className="relative flex-1 min-w-[220px]">
                    <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Tìm mã, tên, sản phẩm, khách hàng, người chủ trì..." className={`${inputCls} pl-9`} />
                </div>
                <select value={filterType} onChange={e => setFilterType(e.target.value)} className={`${inputCls} w-auto`}>
                    <option value="">Tất cả loại thí nghiệm</option>
                    {EXP_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
                </select>
                <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} className={`${inputCls} w-auto`}>
                    <option value="">Tất cả trạng thái</option>
                    {EXP_STATUSES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
                </select>
            </div>

            <div className="rounded-2xl border border-white/10 overflow-x-auto">
                <table className="w-full text-xs">
                    <thead className="bg-white/5 text-slate-400 text-[10px] uppercase">
                        <tr>
                            <th className="text-left p-3">Mã</th><th className="text-left p-3">Thí nghiệm</th><th className="text-left p-3">Loại</th>
                            <th className="text-left p-3">Sản phẩm / Nơi thực hiện</th><th className="text-left p-3">Chủ trì</th><th className="text-left p-3">Kế hoạch</th>
                            <th className="text-center p-3">Mẫu</th><th className="text-center p-3">Lần chạy</th><th className="text-left p-3">Trạng thái</th><th className="text-left p-3">Kết quả</th>
                        </tr>
                    </thead>
                    <tbody>
                        {filtered.length === 0 && (
                            <tr><td colSpan={10} className="p-8 text-center text-slate-500">{loading ? "Đang tải..." : rows.length ? "Không có thí nghiệm khớp bộ lọc." : "Chưa có thí nghiệm nào. Bấm \"Lập thí nghiệm mới\" để bắt đầu."}</td></tr>
                        )}
                        {filtered.map(r => (
                            <tr key={r.id} onClick={() => setSelectedId(r.id)} className="border-t border-white/5 align-top hover:bg-white/5 cursor-pointer">
                                <td className="p-3 font-mono text-indigo-300 whitespace-nowrap">{r.code}</td>
                                <td className="p-3 font-bold text-white max-w-[320px]">{r.title}{r.issue_id && <div className="text-[10px] font-normal text-rose-300">CAPA {r.issue_id}</div>}</td>
                                <td className="p-3 text-slate-300">{labelOf(EXP_TYPES, r.exp_type)}</td>
                                <td className="p-3 text-slate-300">{r.product_name || "—"}{r.customer_name && <div className="text-[10px] text-slate-400">{r.customer_name}</div>}</td>
                                <td className="p-3 text-slate-300 whitespace-nowrap">{r.owner_name || "—"}</td>
                                <td className="p-3 text-slate-400 whitespace-nowrap">{r.planned_start ? `${vn(r.planned_start)}${r.planned_end ? ` → ${vn(r.planned_end)}` : ""}` : "—"}</td>
                                <td className="p-3 text-center text-slate-300">{r.sample_count}</td>
                                <td className="p-3 text-center text-slate-300">{r.valid_run_count}/{r.run_count}</td>
                                <td className="p-3"><StatusBadge status={r.status} /></td>
                                <td className={`p-3 font-bold whitespace-nowrap ${VERDICT_TONE[r.verdict || ""] || "text-slate-500"}`}>{r.verdict ? labelOf(VERDICTS, r.verdict) : "—"}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            <CreateExperimentModal
                open={createOpen}
                preset={preset}
                defaultOwner={me.name}
                onClose={() => setCreateOpen(false)}
                onCreated={(d) => {
                    setCreateOpen(false);
                    showToast(`Đã lập hồ sơ thí nghiệm ${d.experiment.code}`, "success");
                    onCreated?.({ id: d.experiment.id, code: d.experiment.code, issue_id: d.experiment.issue_id, status: d.experiment.status });
                    setSelectedId(d.experiment.id);
                }}
            />
        </div>
    );
}

function useCustomerNames() {
    const [names, setNames] = useState<string[]>([]);
    useEffect(() => {
        fetch("/api/sales?action=customers").then(r => (r.ok ? r.json() : null)).then(d => {
            if (d && Array.isArray(d.customers)) setNames(Array.from(new Set(d.customers.map((c: any) => String(c.name || "").trim()).filter(Boolean))) as string[]);
        }).catch(() => {});
    }, []);
    return names;
}

function CreateExperimentModal({ open, preset, defaultOwner, onClose, onCreated }: {
    open: boolean; preset: Record<string, any> | null; defaultOwner: string; onClose: () => void; onCreated: (d: Detail) => void;
}) {
    const empty = useCallback(() => ({
        title: "", exp_type: "KIT_CLINICAL", product_name: "", customer_name: "", objective: "", owner_name: defaultOwner,
        planned_start: todayVN(), planned_end: "", issue_id: "", ...(preset || {}),
    }), [defaultOwner, preset]);
    const [form, setForm] = useState<Record<string, any>>(empty);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const customers = useCustomerNames();
    useEffect(() => { if (open) { setForm(empty()); setError(""); } }, [open, empty]);
    const set = (k: string) => (e: any) => setForm(f => ({ ...f, [k]: e.target.value }));

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
            const d = await api("POST", API, { action: "create", fields: form });
            onCreated(d);
        } catch (err: any) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal isOpen={open} onClose={onClose} title="LẬP HỒ SƠ THÍ NGHIỆM / ĐÁNH GIÁ" size="2xl">
            <form onSubmit={submit} className="space-y-4 text-slate-300">
                <div className="space-y-1">
                    <label className={labelCls}>Tên thí nghiệm *</label>
                    <input required minLength={3} value={form.title} onChange={set("title")} className={inputCls} placeholder="VD: Đánh giá kit HBV Real-time trên 100 mẫu huyết thanh tại BV X" />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1">
                        <label className={labelCls}>Loại thí nghiệm</label>
                        <select value={form.exp_type} onChange={set("exp_type")} className={inputCls}>
                            {EXP_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
                        </select>
                    </div>
                    <div className="space-y-1">
                        <label className={labelCls}>Sản phẩm / thiết bị được đánh giá</label>
                        <input value={form.product_name} onChange={set("product_name")} className={inputCls} />
                    </div>
                    <div className="space-y-1">
                        <label className={labelCls}>Khách hàng / nơi thực hiện</label>
                        <input value={form.customer_name} onChange={set("customer_name")} list="app-exp-customers" className={inputCls} placeholder="Để trống nếu làm tại Lab công ty" />
                        <datalist id="app-exp-customers">{customers.map(c => <option key={c} value={c} />)}</datalist>
                    </div>
                    <div className="space-y-1">
                        <label className={labelCls}>Người chủ trì</label>
                        <input value={form.owner_name} onChange={set("owner_name")} className={inputCls} />
                    </div>
                    <div className="space-y-1">
                        <label className={labelCls}>Bắt đầu dự kiến</label>
                        <DateInputVN value={form.planned_start} onChange={set("planned_start")} className={inputCls} />
                    </div>
                    <div className="space-y-1">
                        <label className={labelCls}>Kết thúc dự kiến</label>
                        <DateInputVN value={form.planned_end} onChange={set("planned_end")} className={inputCls} />
                    </div>
                </div>
                <div className="space-y-1">
                    <label className={labelCls}>Mục tiêu</label>
                    <textarea rows={3} value={form.objective} onChange={set("objective")} className={inputCls} />
                </div>
                {form.issue_id && <p className="text-[11px] text-rose-300">Liên kết phiếu sự cố / CAPA: <b>{form.issue_id}</b></p>}
                {error && <p className="text-xs text-rose-400">{error}</p>}
                <div className="flex justify-end gap-2">
                    <button type="button" onClick={onClose} className={btnGhost}>Hủy</button>
                    <button type="submit" disabled={busy} className={btnPrimary}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Lập hồ sơ</button>
                </div>
            </form>
        </Modal>
    );
}

// ---------------------------------------------------------------------------------------------------------------
// Chi tiết
// ---------------------------------------------------------------------------------------------------------------

type Section = "protocol" | "samples" | "items" | "runs" | "report" | "history";
const SECTIONS: { key: Section; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { key: "protocol", label: "Hồ sơ & Đề cương", icon: ClipboardList },
    { key: "samples", label: "Mẫu", icon: TestTubes },
    { key: "items", label: "Kit & Thiết bị", icon: Package },
    { key: "runs", label: "Lần chạy & Kết quả", icon: Activity },
    { key: "report", label: "Kết luận & Báo cáo", icon: FileCheck },
    { key: "history", label: "Lịch sử", icon: History },
];

const ACTION_STYLE: Partial<Record<ExpAction, { cls: string; icon: React.ComponentType<{ className?: string }> }>> = {
    submit_protocol: { cls: btnPrimary, icon: Send },
    submit_report: { cls: btnPrimary, icon: Send },
    approve_protocol: { cls: `${btn} bg-emerald-600 hover:bg-emerald-500 text-white`, icon: CheckCircle2 },
    approve_report: { cls: `${btn} bg-emerald-600 hover:bg-emerald-500 text-white`, icon: CheckCircle2 },
    return_protocol: { cls: `${btn} bg-amber-600 hover:bg-amber-500 text-white`, icon: Undo2 },
    return_report: { cls: `${btn} bg-amber-600 hover:bg-amber-500 text-white`, icon: Undo2 },
    withdraw: { cls: btnGhost, icon: Undo2 },
    reopen: { cls: btnGhost, icon: RotateCcw },
    cancel: { cls: `${btn} border border-rose-500/40 text-rose-400 hover:bg-rose-500/10`, icon: XCircle },
};
const REASON_ACTIONS: ExpAction[] = ["return_protocol", "return_report", "withdraw", "cancel", "reopen"];

function ExperimentDetail({ id, onBack }: { id: number; onBack: () => void }) {
    const [d, setD] = useState<Detail | null>(null);
    const [section, setSection] = useState<Section>("protocol");
    const [busy, setBusy] = useState(false);
    const [reasonFor, setReasonFor] = useState<ExpAction | null>(null);
    const [reason, setReason] = useState("");
    const { showToast, notifyActivity } = useNotification();

    const load = useCallback(async () => {
        try {
            setD(await api("GET", `${API}?id=${id}`));
        } catch (e: any) {
            showToast(e.message, "error");
        }
    }, [id, showToast]);
    useEffect(() => { load(); }, [load]);

    /** Gửi một thay đổi; nhận lại chi tiết mới. */
    const send = useCallback(async (body: Record<string, any>, okMsg?: string) => {
        setBusy(true);
        try {
            const res: Detail = await api("POST", API, { id, ...body });
            setD(res);
            if (okMsg) showToast(okMsg, "success");
            return res;
        } catch (e: any) {
            showToast(e.message, "error");
            return null;
        } finally {
            setBusy(false);
        }
    }, [id, showToast]);

    if (!d) {
        return <div className="p-10 text-center text-slate-500 text-sm"><Loader2 className="w-5 h-5 animate-spin inline mr-2" /> Đang tải hồ sơ thí nghiệm...</div>;
    }
    const exp = d.experiment;
    const status = exp.status as ExpStatus;

    const doAction = async (action: ExpAction, why?: string) => {
        const res = await send({ action: "transition", version: exp.version, transition: action, reason: why || null }, `${ACTION_LABELS[action]}: ${exp.code}`);
        if (!res) return;
        setReasonFor(null);
        setReason("");
        const toApprover = action === "submit_protocol" || action === "submit_report";
        notifyActivity({
            title: `Thí nghiệm App: ${ACTION_LABELS[action]}`,
            message: `${exp.code} – ${exp.title}${why ? ` (Lý do: ${why})` : ""}`,
            category: "application",
            type: action.startsWith("approve") ? "success" : action.startsWith("return") || action === "cancel" ? "warning" : "info",
            eventKey: "app_experiment",
            ...(toApprover ? { targetRole: "app_head" } : { assignee: exp.owner_name || exp.created_by || undefined }),
            link: { tab: "application", subTab: "experiments", itemId: String(exp.id) },
        });
    };

    const del = async () => {
        if (!confirm(`Xóa hồ sơ nháp ${exp.code}? Không khôi phục được.`)) return;
        setBusy(true);
        try {
            await api("POST", API, { action: "delete", id });
            showToast(`Đã xóa ${exp.code}`, "success");
            onBack();
        } catch (e: any) {
            showToast(e.message, "error");
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-5">
            <div className="p-5 rounded-3xl bg-slate-900/40 border border-white/5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                        <button type="button" onClick={onBack} className="text-[11px] font-bold text-slate-400 hover:text-white inline-flex items-center gap-1 cursor-pointer"><ChevronLeft className="w-3.5 h-3.5" /> Danh sách thí nghiệm</button>
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs text-indigo-300">{exp.code}</span>
                            <StatusBadge status={status} />
                            {exp.verdict && <span className={`text-xs font-black ${VERDICT_TONE[exp.verdict]}`}>{labelOf(VERDICTS, exp.verdict)}</span>}
                        </div>
                        <h3 className="text-base font-black text-white">{exp.title}</h3>
                        <p className="text-[11px] text-slate-400">
                            {labelOf(EXP_TYPES, exp.exp_type)}{exp.product_name ? ` · ${exp.product_name}` : ""}{exp.customer_name ? ` · ${exp.customer_name}` : ""} · Chủ trì: {exp.owner_name || "—"}
                            {exp.issue_id ? ` · CAPA ${exp.issue_id}` : ""}
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {d.actions.map(a => {
                            const st = ACTION_STYLE[a] || { cls: btnGhost, icon: Send };
                            const Icon = st.icon;
                            return (
                                <button key={a} type="button" disabled={busy} className={st.cls}
                                    onClick={() => (REASON_ACTIONS.includes(a) ? (setReasonFor(a), setReason("")) : confirm(`${ACTION_LABELS[a]} cho ${exp.code}?`) && doAction(a))}>
                                    <Icon className="w-4 h-4" /> {ACTION_LABELS[a]}
                                </button>
                            );
                        })}
                        <button type="button" className={btnGhost} onClick={() => printReport(d)}><Printer className="w-4 h-4" /> In hồ sơ / báo cáo</button>
                        {status === "DRAFT" && d.me.canEdit && <button type="button" disabled={busy} className={`${btn} text-rose-400 hover:bg-rose-500/10`} onClick={del} title="Xóa hồ sơ nháp"><Trash2 className="w-4 h-4" /></button>}
                    </div>
                </div>
                {exp.return_reason && (status === "DRAFT" || status === "IN_PROGRESS") && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300 flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0" /> Lý do trả lại / mở lại: {exp.return_reason}</div>
                )}
                {status === "CANCELLED" && exp.cancel_reason && (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">Đã hủy: {exp.cancel_reason}</div>
                )}
                <Stepper exp={exp} />
                <div className="flex flex-wrap gap-1 border-t border-white/5 pt-3">
                    {SECTIONS.map(s => {
                        const Icon = s.icon;
                        const count = s.key === "samples" ? d.samples.length : s.key === "items" ? d.items.length : s.key === "runs" ? d.runs.length : null;
                        return (
                            <button key={s.key} type="button" onClick={() => setSection(s.key)}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${section === s.key ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/60"}`}>
                                <Icon className="w-3.5 h-3.5" /> {s.label}{count !== null && <span className="opacity-70">({count})</span>}
                            </button>
                        );
                    })}
                </div>
            </div>

            {section === "protocol" && <ProtocolSection d={d} busy={busy} send={send} />}
            {section === "samples" && <SamplesSection d={d} busy={busy} send={send} />}
            {section === "items" && <ItemsSection d={d} busy={busy} send={send} />}
            {section === "runs" && <RunsSection d={d} busy={busy} send={send} />}
            {section === "report" && <ReportSection d={d} busy={busy} send={send} />}
            {section === "history" && <HistorySection d={d} />}

            <Modal isOpen={!!reasonFor} onClose={() => setReasonFor(null)} title={reasonFor ? ACTION_LABELS[reasonFor].toUpperCase() : ""} size="lg">
                <div className="space-y-3 text-slate-300">
                    <label className={labelCls}>Lý do *</label>
                    <textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} className={inputCls} autoFocus />
                    <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => setReasonFor(null)} className={btnGhost}>Đóng</button>
                        <button type="button" disabled={busy || !reason.trim()} onClick={() => reasonFor && doAction(reasonFor, reason.trim())} className={btnPrimary}>Xác nhận</button>
                    </div>
                </div>
            </Modal>
        </div>
    );
}

function Stepper({ exp }: { exp: any }) {
    const steps = [
        { key: "DRAFT", label: "Lập đề cương", who: exp.protocol_submitted_by, at: exp.protocol_submitted_at },
        { key: "PROTOCOL_REVIEW", label: "Duyệt đề cương", who: exp.protocol_approved_by, at: exp.protocol_approved_at },
        { key: "IN_PROGRESS", label: "Thực hiện", who: exp.report_submitted_by, at: exp.report_submitted_at },
        { key: "REPORT_REVIEW", label: "Duyệt báo cáo", who: exp.report_approved_by, at: exp.report_approved_at },
        { key: "COMPLETED", label: "Hoàn thành", who: null, at: exp.finished_at },
    ];
    const order = steps.map(s => s.key);
    const cur = exp.status === "CANCELLED" ? -1 : order.indexOf(exp.status);
    return (
        <div className="grid grid-cols-5 gap-2">
            {steps.map((s, i) => {
                const done = cur > i || exp.status === "COMPLETED";
                const active = cur === i && exp.status !== "COMPLETED";
                return (
                    <div key={s.key} className={`rounded-xl border px-2.5 py-2 text-[11px] ${done ? "border-emerald-500/30 bg-emerald-500/10" : active ? "border-indigo-500/50 bg-indigo-500/10" : "border-white/5 bg-white/5"}`}>
                        <div className={`font-bold ${done ? "text-emerald-400" : active ? "text-indigo-300" : "text-slate-500"}`}>{i + 1}. {s.label}</div>
                        {s.who && <div className="text-slate-400 truncate" title={s.who}>{s.who}</div>}
                        {s.at && <div className="text-slate-500">{vnTime(s.at)}</div>}
                    </div>
                );
            })}
        </div>
    );
}

type SectionProps = { d: Detail; busy: boolean; send: (body: Record<string, any>, okMsg?: string) => Promise<Detail | null> };

function Panel({ title, hint, children, right }: { title: string; hint?: string; children: React.ReactNode; right?: React.ReactNode }) {
    return (
        <div className="p-5 rounded-3xl bg-slate-900/40 border border-white/5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                    <h4 className="text-xs font-black text-white uppercase tracking-wide">{title}</h4>
                    {hint && <p className="text-[11px] text-slate-400 mt-0.5">{hint}</p>}
                </div>
                {right}
            </div>
            {children}
        </div>
    );
}

function ProtocolSection({ d, busy, send }: SectionProps) {
    const exp = d.experiment;
    const editable = d.me.canEdit ? editableFields(exp.status) : new Set<string>();
    const init = useCallback(() => ({
        title: exp.title || "", exp_type: exp.exp_type, product_name: exp.product_name || "", customer_name: exp.customer_name || "",
        objective: exp.objective || "", scope: exp.scope || "", method: exp.method || "", acceptance_criteria: exp.acceptance_criteria || "",
        sample_plan: exp.sample_plan || "", protocol_refs: exp.protocol_refs || "", owner_name: exp.owner_name || "",
        members: (Array.isArray(exp.members) ? exp.members : []).join(", "), planned_start: ymd(exp.planned_start), planned_end: ymd(exp.planned_end),
        attachments: Array.isArray(exp.attachments) ? exp.attachments : [],
    }), [exp]);
    const [form, setForm] = useState<Record<string, any>>(init);
    useEffect(() => setForm(init()), [init]);
    const customers = useCustomerNames();
    const set = (k: string) => (e: any) => setForm(f => ({ ...f, [k]: e.target.value }));
    const dis = (k: string) => !editable.has(k);
    const anyEditable = editable.size > 0;

    const save = () => {
        const fields: Record<string, any> = {};
        for (const k of Object.keys(form)) if (editable.has(k)) fields[k] = form[k];
        send({ action: "update", version: exp.version, fields }, "Đã lưu hồ sơ / đề cương");
    };

    const area = (k: string, label: string, rows = 3, ph = "") => (
        <div className="space-y-1">
            <label className={labelCls}>{label}</label>
            <textarea rows={rows} value={form[k]} onChange={set(k)} disabled={dis(k)} placeholder={ph} className={inputCls} />
        </div>
    );

    return (
        <Panel
            title="Hồ sơ & Đề cương (Protocol)"
            hint={exp.status === "DRAFT" ? "Đề cương cần mục tiêu, phương pháp và tiêu chí chấp nhận trước khi gửi duyệt." : exp.status === "IN_PROGRESS" ? "Đề cương đã duyệt (khóa). Vẫn cập nhật được nhân sự, thời gian và tài liệu." : "Hồ sơ đang khóa theo trạng thái."}
            right={anyEditable ? <button type="button" disabled={busy} onClick={save} className={btnPrimary}><Save className="w-4 h-4" /> Lưu</button> : null}
        >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-slate-300">
                <div className="space-y-1 md:col-span-2">
                    <label className={labelCls}>Tên thí nghiệm</label>
                    <input value={form.title} onChange={set("title")} disabled={dis("title")} className={inputCls} />
                </div>
                <div className="space-y-1">
                    <label className={labelCls}>Loại thí nghiệm</label>
                    <select value={form.exp_type} onChange={set("exp_type")} disabled={dis("exp_type")} className={inputCls}>
                        {EXP_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
                    </select>
                </div>
                <div className="space-y-1">
                    <label className={labelCls}>Sản phẩm / thiết bị được đánh giá</label>
                    <input value={form.product_name} onChange={set("product_name")} disabled={dis("product_name")} className={inputCls} />
                </div>
                <div className="space-y-1">
                    <label className={labelCls}>Khách hàng / nơi thực hiện</label>
                    <input value={form.customer_name} onChange={set("customer_name")} disabled={dis("customer_name")} list="app-exp-customers-d" className={inputCls} />
                    <datalist id="app-exp-customers-d">{customers.map(c => <option key={c} value={c} />)}</datalist>
                </div>
                <div className="space-y-1">
                    <label className={labelCls}>Người chủ trì</label>
                    <input value={form.owner_name} onChange={set("owner_name")} disabled={dis("owner_name")} className={inputCls} />
                </div>
                <div className="space-y-1">
                    <label className={labelCls}>Thành viên (cách nhau dấu phẩy)</label>
                    <input value={form.members} onChange={set("members")} disabled={dis("members")} className={inputCls} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                        <label className={labelCls}>Bắt đầu dự kiến</label>
                        <DateInputVN value={form.planned_start} onChange={set("planned_start")} disabled={dis("planned_start")} className={inputCls} />
                    </div>
                    <div className="space-y-1">
                        <label className={labelCls}>Kết thúc dự kiến</label>
                        <DateInputVN value={form.planned_end} onChange={set("planned_end")} disabled={dis("planned_end")} className={inputCls} />
                    </div>
                </div>
                <div className="md:col-span-2">{area("objective", "Mục tiêu *", 3)}</div>
                {area("scope", "Phạm vi / đối tượng", 3, "Loại mẫu, số lượng, tiêu chuẩn chọn / loại mẫu...")}
                {area("sample_plan", "Kế hoạch mẫu", 3, "VD: 50 mẫu dương, 50 mẫu âm theo phương pháp đối chiếu; chạy lặp 3 lần x 3 ngày...")}
                <div className="md:col-span-2">{area("method", "Phương pháp thực hiện *", 5, "Quy trình tách chiết, chương trình nhiệt, thiết bị, cách đọc kết quả...")}</div>
                {area("acceptance_criteria", "Tiêu chí chấp nhận *", 4, "VD: Độ nhạy ≥ 95%, độ đặc hiệu ≥ 98%, CV% Ct ≤ 5%...")}
                {area("protocol_refs", "Tài liệu tham chiếu", 4, "IFU, hướng dẫn CLSI EP12 / EP15, quy trình nội bộ...")}
                <div className="md:col-span-2 space-y-1">
                    {editable.has("attachments") ? (
                        <AttachmentPicker files={form.attachments} onChange={files => setForm(f => ({ ...f, attachments: files }))} label="Tài liệu hồ sơ / đề cương" hint="Bản đề cương ký, IFU, phiếu đồng ý của khách hàng..." />
                    ) : (
                        <>
                            <label className={labelCls}>Tài liệu hồ sơ / đề cương</label>
                            {form.attachments.length ? <AttachmentList files={form.attachments} /> : <p className="text-xs text-slate-500">Chưa có.</p>}
                        </>
                    )}
                </div>
            </div>
            <p className="text-[10px] text-slate-500">Phiên bản đề cương {exp.protocol_version} · Lập bởi {exp.created_by || "—"} lúc {vnTime(exp.created_at)}</p>
        </Panel>
    );
}

const emptySample = (): Sample => ({ sample_code: "", sample_type: "", source: "", collected_date: "", ref_result: "", ref_value: "", note: "" });

function SamplesSection({ d, busy, send }: SectionProps) {
    const exp = d.experiment;
    const editable = d.me.canEdit && (exp.status === "DRAFT" || exp.status === "IN_PROGRESS");
    const init = useCallback(() => d.samples.map((s: any) => ({
        sample_code: s.sample_code || "", sample_type: s.sample_type || "", source: s.source || "", collected_date: ymd(s.collected_date),
        ref_result: s.ref_result || "", ref_value: s.ref_value === null || s.ref_value === undefined ? "" : String(s.ref_value), note: s.note || "",
    })), [d.samples]);
    const [rows, setRows] = useState<Sample[]>(init);
    const [pasteOpen, setPasteOpen] = useState(false);
    const [paste, setPaste] = useState("");
    useEffect(() => setRows(init()), [init]);
    const upd = (i: number, k: keyof Sample, v: string) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

    const applyPaste = () => {
        const added: Sample[] = [];
        for (const line of paste.split(/\r?\n/)) {
            if (!line.trim()) continue;
            const [code, type, source, ref, refValue, note] = line.split("\t").map(c => c.trim());
            if (!code || (added.length === 0 && /m[aã]\s*m[aẫ]u|sample/i.test(code))) continue;
            const q = parseQualitative(ref);
            added.push({ ...emptySample(), sample_code: code, sample_type: type || "", source: source || "", ref_result: q === "POS" || q === "NEG" ? q : "", ref_value: refValue || "", note: note || "" });
        }
        setRows(rs => [...rs.filter(r => r.sample_code.trim()), ...added]);
        setPasteOpen(false);
        setPaste("");
    };

    return (
        <Panel
            title="Danh sách mẫu"
            hint="Kết quả tham chiếu (theo phương pháp đối chiếu / kết quả đã biết) dùng để tính độ nhạy, độ đặc hiệu."
            right={editable ? (
                <div className="flex gap-2">
                    <button type="button" onClick={() => setPasteOpen(true)} className={btnGhost}><ClipboardPaste className="w-4 h-4" /> Dán từ Excel</button>
                    <button type="button" onClick={() => setRows(rs => [...rs, emptySample()])} className={btnGhost}><Plus className="w-4 h-4" /> Thêm mẫu</button>
                    <button type="button" disabled={busy} onClick={() => send({ action: "samples", version: exp.version, samples: rows }, "Đã lưu danh sách mẫu")} className={btnPrimary}><Save className="w-4 h-4" /> Lưu</button>
                </div>
            ) : null}
        >
            <div className="overflow-x-auto rounded-2xl border border-white/10">
                <table className="w-full text-xs">
                    <thead className="bg-white/5 text-slate-400 text-[10px] uppercase">
                        <tr>
                            <th className="p-2 w-8">#</th><th className="text-left p-2">Mã mẫu *</th><th className="text-left p-2">Loại mẫu</th><th className="text-left p-2">Nguồn</th>
                            <th className="text-left p-2">Ngày lấy</th><th className="text-left p-2">KQ tham chiếu</th><th className="text-left p-2">Giá trị tham chiếu</th><th className="text-left p-2">Ghi chú</th><th className="p-2 w-8"></th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.length === 0 && <tr><td colSpan={9} className="p-6 text-center text-slate-500">Chưa có mẫu.</td></tr>}
                        {rows.map((r, i) => (
                            <tr key={i} className="border-t border-white/5">
                                <td className="p-2 text-center text-slate-500">{i + 1}</td>
                                <td className="p-1.5"><input value={r.sample_code} onChange={e => upd(i, "sample_code", e.target.value)} disabled={!editable} className={cellCls} /></td>
                                <td className="p-1.5"><input value={r.sample_type} onChange={e => upd(i, "sample_type", e.target.value)} disabled={!editable} className={cellCls} placeholder="Huyết thanh, swab..." /></td>
                                <td className="p-1.5"><input value={r.source} onChange={e => upd(i, "source", e.target.value)} disabled={!editable} className={cellCls} /></td>
                                <td className="p-1.5"><input type="date" value={r.collected_date} onChange={e => upd(i, "collected_date", e.target.value)} disabled={!editable} className={cellCls} /></td>
                                <td className="p-1.5">
                                    <select value={r.ref_result} onChange={e => upd(i, "ref_result", e.target.value)} disabled={!editable} className={cellCls}>
                                        <option value="">—</option><option value="POS">Dương</option><option value="NEG">Âm</option>
                                    </select>
                                </td>
                                <td className="p-1.5"><input value={r.ref_value} onChange={e => upd(i, "ref_value", e.target.value)} disabled={!editable} className={cellCls} inputMode="decimal" /></td>
                                <td className="p-1.5"><input value={r.note} onChange={e => upd(i, "note", e.target.value)} disabled={!editable} className={cellCls} /></td>
                                <td className="p-1.5 text-center">{editable && <button type="button" onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} className="text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <Modal isOpen={pasteOpen} onClose={() => setPasteOpen(false)} title="DÁN DANH SÁCH MẪU TỪ EXCEL" size="2xl">
                <div className="space-y-3 text-slate-300">
                    <p className="text-xs text-slate-400">Chép các cột theo thứ tự: <b>Mã mẫu · Loại mẫu · Nguồn · KQ tham chiếu (Dương/Âm) · Giá trị tham chiếu · Ghi chú</b>. Dòng tiêu đề tự bỏ qua; mẫu được thêm vào cuối danh sách.</p>
                    <textarea rows={10} value={paste} onChange={e => setPaste(e.target.value)} className={`${inputCls} font-mono text-xs`} />
                    <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => setPasteOpen(false)} className={btnGhost}>Đóng</button>
                        <button type="button" onClick={applyPaste} className={btnPrimary}>Thêm vào danh sách</button>
                    </div>
                </div>
            </Modal>
        </Panel>
    );
}

const emptyItem = (): Item => ({ kind: "KIT_LOT", name: "", lot_or_serial: "", expiry_date: "", note: "" });

function ItemsSection({ d, busy, send }: SectionProps) {
    const exp = d.experiment;
    const editable = d.me.canEdit && (exp.status === "DRAFT" || exp.status === "IN_PROGRESS");
    const init = useCallback(() => d.items.map((s: any) => ({ kind: s.kind, name: s.name || "", lot_or_serial: s.lot_or_serial || "", expiry_date: ymd(s.expiry_date), note: s.note || "" })), [d.items]);
    const [rows, setRows] = useState<Item[]>(init);
    useEffect(() => setRows(init()), [init]);
    const upd = (i: number, k: keyof Item, v: string) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
    return (
        <Panel
            title="Kit, thiết bị & vật tư sử dụng"
            hint="Ghi lô kit đánh giá, kit / phương pháp đối chiếu, thiết bị (số serial) và hóa chất đi kèm để truy xuất."
            right={editable ? (
                <div className="flex gap-2">
                    <button type="button" onClick={() => setRows(rs => [...rs, emptyItem()])} className={btnGhost}><Plus className="w-4 h-4" /> Thêm dòng</button>
                    <button type="button" disabled={busy} onClick={() => send({ action: "items", version: exp.version, items: rows }, "Đã lưu kit / thiết bị")} className={btnPrimary}><Save className="w-4 h-4" /> Lưu</button>
                </div>
            ) : null}
        >
            <div className="overflow-x-auto rounded-2xl border border-white/10">
                <table className="w-full text-xs">
                    <thead className="bg-white/5 text-slate-400 text-[10px] uppercase">
                        <tr><th className="text-left p-2">Loại</th><th className="text-left p-2">Tên *</th><th className="text-left p-2">Số lô / Serial</th><th className="text-left p-2">Hạn dùng</th><th className="text-left p-2">Ghi chú</th><th className="p-2 w-8"></th></tr>
                    </thead>
                    <tbody>
                        {rows.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-slate-500">Chưa có kit / thiết bị.</td></tr>}
                        {rows.map((r, i) => (
                            <tr key={i} className="border-t border-white/5">
                                <td className="p-1.5">
                                    <select value={r.kind} onChange={e => upd(i, "kind", e.target.value)} disabled={!editable} className={cellCls}>
                                        {ITEM_KINDS.map(k => <option key={k.key} value={k.key}>{k.label}</option>)}
                                    </select>
                                </td>
                                <td className="p-1.5"><input value={r.name} onChange={e => upd(i, "name", e.target.value)} disabled={!editable} className={cellCls} /></td>
                                <td className="p-1.5"><input value={r.lot_or_serial} onChange={e => upd(i, "lot_or_serial", e.target.value)} disabled={!editable} className={cellCls} /></td>
                                <td className="p-1.5"><input type="date" value={r.expiry_date} onChange={e => upd(i, "expiry_date", e.target.value)} disabled={!editable} className={cellCls} /></td>
                                <td className="p-1.5"><input value={r.note} onChange={e => upd(i, "note", e.target.value)} disabled={!editable} className={cellCls} /></td>
                                <td className="p-1.5 text-center">{editable && <button type="button" onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} className="text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </Panel>
    );
}

function StatsBlock({ stats }: { stats: ExperimentStats }) {
    const c = stats.concordance;
    return (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-2xl border border-white/10 p-4 space-y-3">
                <div className="text-xs font-bold text-white">So với kết quả tham chiếu ({stats.validRuns}/{stats.totalRuns} lần chạy hợp lệ)</div>
                {!c || c.tp + c.fp + c.fn + c.tn === 0 ? (
                    <p className="text-xs text-slate-500">Chưa đủ dữ liệu: cần kết quả định tính (Dương / Âm) trong lần chạy hợp lệ và kết quả tham chiếu của mẫu.</p>
                ) : (
                    <>
                        <table className="text-xs w-full max-w-sm">
                            <thead><tr className="text-slate-400"><th></th><th className="p-1.5">Tham chiếu +</th><th className="p-1.5">Tham chiếu −</th></tr></thead>
                            <tbody className="text-center">
                                <tr><td className="text-left text-slate-400 p-1.5">Kit đánh giá +</td><td className="p-1.5 font-bold text-emerald-400">{c.tp}</td><td className="p-1.5 font-bold text-rose-400">{c.fp}</td></tr>
                                <tr><td className="text-left text-slate-400 p-1.5">Kit đánh giá −</td><td className="p-1.5 font-bold text-rose-400">{c.fn}</td><td className="p-1.5 font-bold text-emerald-400">{c.tn}</td></tr>
                            </tbody>
                        </table>
                        <div className="grid grid-cols-2 md:grid-cols-3 gap-2 text-xs">
                            {[["Độ nhạy", c.sensitivity], ["Độ đặc hiệu", c.specificity], ["Độ phù hợp", c.agreement], ["PPV", c.ppv], ["NPV", c.npv]].map(([l, r]) => (
                                <div key={l as string} className="rounded-xl bg-white/5 p-2">
                                    <div className="text-[10px] text-slate-400 uppercase">{l as string}</div>
                                    <div className="font-black text-white">{pct(r as Ratio)}</div>
                                    <div className="text-[10px] text-slate-500">{ci(r as Ratio) && `KTC 95%: ${ci(r as Ratio)}`}</div>
                                </div>
                            ))}
                            <div className="rounded-xl bg-white/5 p-2">
                                <div className="text-[10px] text-slate-400 uppercase">Kappa</div>
                                <div className="font-black text-white">{fmtNum(c.kappa, 3)}</div>
                            </div>
                        </div>
                        {(c.invalid > 0 || c.noReference > 0) && <p className="text-[10px] text-slate-500">Không tính: {c.invalid} kết quả không hợp lệ, {c.noReference} kết quả của mẫu chưa có tham chiếu.</p>}
                    </>
                )}
            </div>
            <div className="rounded-2xl border border-white/10 p-4 space-y-3">
                <div className="text-xs font-bold text-white">Độ lặp lại theo mẫu (giá trị định lượng, ≥ 2 lần đo)</div>
                {stats.repeatability.length === 0 ? (
                    <p className="text-xs text-slate-500">Chưa có mẫu nào đo lặp lại.</p>
                ) : (
                    <div className="max-h-72 overflow-y-auto">
                        <table className="w-full text-xs">
                            <thead className="text-slate-400 text-[10px] uppercase"><tr><th className="text-left p-1.5">Mẫu</th><th className="p-1.5">n</th><th className="p-1.5">TB</th><th className="p-1.5">SD</th><th className="p-1.5">CV%</th><th className="p-1.5">Min–Max</th></tr></thead>
                            <tbody className="text-center text-slate-300">
                                {stats.repeatability.map(r => (
                                    <tr key={r.sample_code} className="border-t border-white/5">
                                        <td className="text-left p-1.5 font-bold">{r.sample_code}</td><td className="p-1.5">{r.n}</td><td className="p-1.5">{fmtNum(r.mean)}</td>
                                        <td className="p-1.5">{fmtNum(r.sd, 3)}</td><td className="p-1.5 font-bold">{fmtNum(r.cv)}</td><td className="p-1.5">{fmtNum(r.min)}–{fmtNum(r.max)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}

function RunsSection({ d, busy, send }: SectionProps) {
    const exp = d.experiment;
    const editable = d.me.canEdit && exp.status === "IN_PROGRESS";
    const [editing, setEditing] = useState<Run | "new" | null>(null);
    return (
        <div className="space-y-5">
            <Panel
                title="Các lần chạy"
                hint={exp.status === "DRAFT" || exp.status === "PROTOCOL_REVIEW" ? "Ghi lần chạy sau khi đề cương được duyệt." : "Mỗi lần chạy: điều kiện, bảng kết quả theo mẫu và file xuất từ máy. Lần chạy không hợp lệ không đưa vào thống kê."}
                right={editable ? <button type="button" onClick={() => setEditing("new")} className={btnPrimary}><Plus className="w-4 h-4" /> Thêm lần chạy</button> : null}
            >
                {d.runs.length === 0 && <p className="text-xs text-slate-500">Chưa có lần chạy.</p>}
                <div className="space-y-3">
                    {d.runs.map(r => (
                        <div key={r.id} className={`rounded-2xl border p-4 space-y-2 ${r.is_valid ? "border-white/10" : "border-rose-500/30 bg-rose-500/5"}`}>
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                    <div className="text-sm font-black text-white">Lần chạy #{r.run_no} {!r.is_valid && <span className="text-xs text-rose-400 font-bold">· Không hợp lệ</span>}</div>
                                    <div className="text-[11px] text-slate-400">{vn(r.run_date) || "—"} · {r.operator || "—"}{r.equipment ? ` · ${r.equipment}` : ""}</div>
                                    {r.conditions && <div className="text-[11px] text-slate-400 whitespace-pre-wrap">Điều kiện: {r.conditions}</div>}
                                    {!r.is_valid && r.invalid_reason && <div className="text-[11px] text-rose-300">Lý do: {r.invalid_reason}</div>}
                                </div>
                                {editable && (
                                    <div className="flex gap-1.5">
                                        <button type="button" onClick={() => setEditing(r)} className={btnGhost}><Pencil className="w-3.5 h-3.5" /> Sửa</button>
                                        <button type="button" disabled={busy} onClick={() => confirm(`Xóa lần chạy #${r.run_no}?`) && send({ action: "delete_run", run_id: r.id }, `Đã xóa lần chạy #${r.run_no}`)} className={`${btn} text-rose-400 hover:bg-rose-500/10`}><Trash2 className="w-3.5 h-3.5" /></button>
                                    </div>
                                )}
                            </div>
                            {r.results.length > 0 && (
                                <details>
                                    <summary className="text-[11px] text-indigo-300 cursor-pointer">{r.results.length} dòng kết quả</summary>
                                    <div className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-white/10">
                                        <table className="w-full text-xs">
                                            <thead className="bg-white/5 text-slate-400 text-[10px] uppercase"><tr><th className="text-left p-1.5">Mẫu</th><th className="p-1.5">{r.value_label || "Giá trị"}</th><th className="p-1.5">Kết quả</th><th className="text-left p-1.5">Ghi chú</th></tr></thead>
                                            <tbody>
                                                {r.results.map((x, i) => (
                                                    <tr key={i} className="border-t border-white/5 text-slate-300">
                                                        <td className="p-1.5 font-bold">{x.sample_code}</td><td className="p-1.5 text-center">{x.value ?? "—"}</td>
                                                        <td className={`p-1.5 text-center font-bold ${x.result === "POS" ? "text-rose-400" : x.result === "NEG" ? "text-emerald-400" : "text-slate-500"}`}>{qualLabel(x.result) || "—"}</td>
                                                        <td className="p-1.5">{x.note}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </details>
                            )}
                            {r.note && <div className="text-[11px] text-slate-300 whitespace-pre-wrap">{r.note}</div>}
                            {Array.isArray(r.attachments) && r.attachments.length > 0 && (
                                <div className="space-y-1"><div className="text-[10px] text-slate-400 flex items-center gap-1"><Paperclip className="w-3 h-3" /> File dữ liệu</div><AttachmentList files={r.attachments} /></div>
                            )}
                        </div>
                    ))}
                </div>
            </Panel>
            <Panel title="Thống kê kết quả" hint="Tự tính từ các lần chạy hợp lệ; khoảng tin cậy 95% theo Wilson.">
                <StatsBlock stats={d.stats} />
            </Panel>
            {editing && (
                <RunEditor
                    run={editing === "new" ? null : editing}
                    samples={d.samples.map((s: any) => s.sample_code)}
                    defaultOperator={d.me.name}
                    busy={busy}
                    onClose={() => setEditing(null)}
                    onSave={async (run, runId) => {
                        const res = await send({ action: "run", run_id: runId, run }, runId ? "Đã lưu lần chạy" : "Đã thêm lần chạy");
                        if (res) setEditing(null);
                    }}
                />
            )}
        </div>
    );
}

function RunEditor({ run, samples, defaultOperator, busy, onClose, onSave }: {
    run: Run | null; samples: string[]; defaultOperator: string; busy: boolean; onClose: () => void; onSave: (run: any, runId: number | null) => void;
}) {
    const [form, setForm] = useState(() => ({
        run_date: ymd(run?.run_date) || todayVN(), operator: run?.operator || defaultOperator, equipment: run?.equipment || "", conditions: run?.conditions || "",
        value_label: run?.value_label || "Ct", is_valid: run ? run.is_valid : true, invalid_reason: run?.invalid_reason || "", note: run?.note || "",
        attachments: (run?.attachments || []) as Attachment[],
    }));
    const [rows, setRows] = useState<ResultRow[]>(() =>
        run && run.results.length
            ? run.results.map(r => ({ sample_code: r.sample_code, value: r.value === null || r.value === undefined ? "" : String(r.value), result: r.result || "", note: r.note || "" }))
            : samples.map(code => ({ sample_code: code, value: "", result: "", note: "" })));
    const [paste, setPaste] = useState("");
    const [showPaste, setShowPaste] = useState(false);
    const set = (k: string) => (e: any) => setForm(f => ({ ...f, [k]: e.target.value }));
    const upd = (i: number, k: keyof ResultRow, v: string) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

    const applyPaste = () => {
        const parsed = parsePastedResults(paste);
        if (parsed.length === 0) return;
        // gộp vào các dòng trống của cùng mẫu trước, phần còn lại (lặp lại) thêm vào cuối
        setRows(rs => {
            const next = [...rs];
            for (const p of parsed) {
                const idx = next.findIndex(r => r.sample_code.toLowerCase() === p.sample_code.toLowerCase() && !r.value && !r.result);
                const row = { sample_code: p.sample_code, value: p.value === null ? "" : String(p.value), result: p.result, note: p.note };
                if (idx >= 0) next[idx] = row; else next.push(row);
            }
            return next;
        });
        setPaste("");
        setShowPaste(false);
    };

    const submit = () => {
        const results = rows.filter(r => r.value.trim() || r.result || r.note.trim());
        onSave({ ...form, results }, run?.id ?? null);
    };

    return (
        <Modal isOpen onClose={onClose} title={run ? `SỬA LẦN CHẠY #${run.run_no}` : "THÊM LẦN CHẠY"} size="5xl">
            <div className="space-y-4 text-slate-300">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <div className="space-y-1"><label className={labelCls}>Ngày chạy</label><DateInputVN value={form.run_date} onChange={set("run_date")} className={inputCls} /></div>
                    <div className="space-y-1"><label className={labelCls}>Người chạy</label><input value={form.operator} onChange={set("operator")} className={inputCls} /></div>
                    <div className="space-y-1"><label className={labelCls}>Thiết bị</label><input value={form.equipment} onChange={set("equipment")} className={inputCls} placeholder="Tên máy / serial" /></div>
                    <div className="space-y-1"><label className={labelCls}>Tên cột giá trị</label><input value={form.value_label} onChange={set("value_label")} className={inputCls} placeholder="Ct, IU/mL, OD..." /></div>
                </div>
                <div className="space-y-1"><label className={labelCls}>Điều kiện chạy</label><textarea rows={2} value={form.conditions} onChange={set("conditions")} className={inputCls} placeholder="Chương trình nhiệt, thể tích mẫu, chứng dương / âm..." /></div>
                <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-2 text-xs font-bold cursor-pointer">
                        <input type="checkbox" checked={form.is_valid} onChange={e => setForm(f => ({ ...f, is_valid: e.target.checked }))} /> Lần chạy hợp lệ (chứng đạt)
                    </label>
                    {!form.is_valid && <input value={form.invalid_reason} onChange={set("invalid_reason")} className={`${inputCls} flex-1`} placeholder="Lý do không hợp lệ *" />}
                </div>

                <div className="flex items-center justify-between">
                    <div className="text-xs font-bold text-white">Bảng kết quả ({rows.length} dòng)</div>
                    <div className="flex gap-2">
                        <button type="button" onClick={() => setShowPaste(v => !v)} className={btnGhost}><ClipboardPaste className="w-4 h-4" /> Dán từ Excel</button>
                        <button type="button" onClick={() => setRows(rs => [...rs, { sample_code: "", value: "", result: "", note: "" }])} className={btnGhost}><Plus className="w-4 h-4" /> Thêm dòng</button>
                    </div>
                </div>
                {showPaste && (
                    <div className="space-y-2 rounded-xl border border-white/10 p-3">
                        <p className="text-[11px] text-slate-400">Cột: <b>Mã mẫu · Giá trị · Kết quả (Dương / Âm / Không hợp lệ) · Ghi chú</b>. Mẫu chạy lặp lại thì để nhiều dòng cùng mã.</p>
                        <textarea rows={6} value={paste} onChange={e => setPaste(e.target.value)} className={`${inputCls} font-mono text-xs`} />
                        <div className="flex justify-end"><button type="button" onClick={applyPaste} className={btnPrimary}>Đưa vào bảng</button></div>
                    </div>
                )}
                <datalist id="app-exp-run-samples">{samples.map(s => <option key={s} value={s} />)}</datalist>
                <div className="max-h-[45vh] overflow-y-auto rounded-xl border border-white/10">
                    <table className="w-full text-xs">
                        <thead className="bg-white/5 text-slate-400 text-[10px] uppercase sticky top-0"><tr><th className="text-left p-2">Mẫu</th><th className="text-left p-2">{form.value_label || "Giá trị"}</th><th className="text-left p-2">Kết quả</th><th className="text-left p-2">Ghi chú</th><th className="w-8"></th></tr></thead>
                        <tbody>
                            {rows.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-slate-500">Chưa có mẫu: thêm mẫu ở mục "Mẫu" hoặc thêm dòng.</td></tr>}
                            {rows.map((r, i) => (
                                <tr key={i} className="border-t border-white/5">
                                    <td className="p-1"><input value={r.sample_code} onChange={e => upd(i, "sample_code", e.target.value)} list="app-exp-run-samples" className={cellCls} /></td>
                                    <td className="p-1"><input value={r.value} onChange={e => upd(i, "value", e.target.value)} inputMode="decimal" className={cellCls} /></td>
                                    <td className="p-1">
                                        <select value={r.result} onChange={e => upd(i, "result", e.target.value)} className={cellCls}>
                                            <option value="">—</option><option value="POS">Dương</option><option value="NEG">Âm</option><option value="INVALID">Không hợp lệ</option>
                                        </select>
                                    </td>
                                    <td className="p-1"><input value={r.note} onChange={e => upd(i, "note", e.target.value)} className={cellCls} /></td>
                                    <td className="p-1 text-center"><button type="button" onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} className="text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <div className="space-y-1"><label className={labelCls}>Ghi chú / quan sát</label><textarea rows={2} value={form.note} onChange={set("note")} className={inputCls} /></div>
                <AttachmentPicker files={form.attachments} onChange={files => setForm(f => ({ ...f, attachments: files }))} label="File dữ liệu thô" hint="File xuất từ máy, ảnh đường cong khuếch đại, ảnh gel..." />
                <div className="flex justify-end gap-2">
                    <button type="button" onClick={onClose} className={btnGhost}>Đóng</button>
                    <button type="button" disabled={busy} onClick={submit} className={btnPrimary}><Save className="w-4 h-4" /> Lưu lần chạy</button>
                </div>
            </div>
        </Modal>
    );
}

function ReportSection({ d, busy, send }: SectionProps) {
    const exp = d.experiment;
    const editable = d.me.canEdit && exp.status === "IN_PROGRESS";
    const init = useCallback(() => ({
        conclusion: exp.conclusion || "", verdict: exp.verdict || "", recommendation: exp.recommendation || "",
        report_attachments: (Array.isArray(exp.report_attachments) ? exp.report_attachments : []) as Attachment[],
    }), [exp]);
    const [form, setForm] = useState(init);
    useEffect(() => setForm(init()), [init]);
    return (
        <div className="space-y-5">
            <Panel
                title="Kết luận & Báo cáo"
                hint={editable ? "Gửi duyệt báo cáo cần ít nhất một lần chạy hợp lệ có kết quả, kết luận và kết quả đánh giá." : "Kết luận / báo cáo nhập khi hồ sơ Đang thực hiện."}
                right={editable ? <button type="button" disabled={busy} onClick={() => send({ action: "update", version: exp.version, fields: form }, "Đã lưu kết luận")} className={btnPrimary}><Save className="w-4 h-4" /> Lưu</button> : null}
            >
                <div className="space-y-4 text-slate-300">
                    <div className="space-y-1">
                        <label className={labelCls}>Kết quả đánh giá so với tiêu chí chấp nhận</label>
                        <div className="flex flex-wrap gap-2">
                            {VERDICTS.map(v => (
                                <button key={v.key} type="button" disabled={!editable} onClick={() => setForm(f => ({ ...f, verdict: v.key }))}
                                    className={`${btn} border ${form.verdict === v.key ? `border-current ${VERDICT_TONE[v.key]} bg-white/5` : "border-white/10 text-slate-400"}`}>{v.label}</button>
                            ))}
                        </div>
                        {exp.acceptance_criteria && <p className="text-[11px] text-slate-500 whitespace-pre-wrap">Tiêu chí: {exp.acceptance_criteria}</p>}
                    </div>
                    <div className="space-y-1"><label className={labelCls}>Kết luận *</label><textarea rows={5} value={form.conclusion} onChange={e => setForm(f => ({ ...f, conclusion: e.target.value }))} disabled={!editable} className={inputCls} /></div>
                    <div className="space-y-1"><label className={labelCls}>Khuyến nghị / hành động tiếp theo</label><textarea rows={3} value={form.recommendation} onChange={e => setForm(f => ({ ...f, recommendation: e.target.value }))} disabled={!editable} className={inputCls} /></div>
                    {editable ? (
                        <AttachmentPicker files={form.report_attachments} onChange={files => setForm(f => ({ ...f, report_attachments: files }))} label="Báo cáo / biên bản đính kèm" hint="Báo cáo đã ký, biên bản xác nhận của khách hàng..." />
                    ) : (
                        <div className="space-y-1"><label className={labelCls}>Báo cáo / biên bản đính kèm</label>{form.report_attachments.length ? <AttachmentList files={form.report_attachments} /> : <p className="text-xs text-slate-500">Chưa có.</p>}</div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <div className="rounded-xl bg-white/5 p-3"><div className="text-[10px] text-slate-400 uppercase">Đề cương duyệt bởi</div><div className="font-bold text-white">{exp.protocol_approved_by || "—"}</div><div className="text-slate-500">{vnTime(exp.protocol_approved_at)}</div></div>
                        <div className="rounded-xl bg-white/5 p-3"><div className="text-[10px] text-slate-400 uppercase">Báo cáo duyệt bởi</div><div className="font-bold text-white">{exp.report_approved_by || "—"}</div><div className="text-slate-500">{vnTime(exp.report_approved_at)}</div></div>
                    </div>
                </div>
            </Panel>
            <Panel title="Thống kê kết quả"><StatsBlock stats={d.stats} /></Panel>
        </div>
    );
}

const EVENT_LABEL: Record<string, string> = { create: "Lập hồ sơ", update: "Cập nhật", samples: "Danh sách mẫu", items: "Kit / thiết bị", run: "Lần chạy", run_delete: "Xóa lần chạy", ...ACTION_LABELS };

function HistorySection({ d }: { d: Detail }) {
    return (
        <Panel title="Lịch sử hồ sơ">
            <div className="space-y-2">
                {d.events.length === 0 && <p className="text-xs text-slate-500">Chưa có.</p>}
                {d.events.map((e: any) => (
                    <div key={e.id} className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs border-b border-white/5 pb-2">
                        <span className="text-slate-500 whitespace-nowrap">{vnTime(e.at)}</span>
                        <span className="font-bold text-white">{e.actor || "—"}</span>
                        <span className="text-indigo-300">{EVENT_LABEL[e.action] || e.action}</span>
                        {e.to_status && <span className="text-slate-400">→ {labelOf(EXP_STATUSES, e.to_status)}</span>}
                        {e.note && <span className="text-slate-300 w-full">{e.note}</span>}
                    </div>
                ))}
            </div>
        </Panel>
    );
}

// ---------------------------------------------------------------------------------------------------------------
// In hồ sơ / báo cáo
// ---------------------------------------------------------------------------------------------------------------

function printReport(d: Detail) {
    const e = d.experiment;
    const h = escapeHtml;
    const para = (v: any) => (v ? h(v).replace(/\n/g, "<br>") : "—");
    const s = d.stats;
    const c = s.concordance;
    const rowsHtml = (list: any[], cols: [string, (x: any) => string][]) =>
        `<table><thead><tr>${cols.map(([l]) => `<th>${h(l)}</th>`).join("")}</tr></thead><tbody>${list.length ? list.map(x => `<tr>${cols.map(([, f]) => `<td>${f(x)}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${cols.length}">—</td></tr>`}</tbody></table>`;
    const runsHtml = d.runs.map(r => `
        <h3>Lần chạy #${r.run_no}${r.is_valid ? "" : " (không hợp lệ)"} – ${h(vn(r.run_date))} – ${h(r.operator || "")}${r.equipment ? ` – ${h(r.equipment)}` : ""}</h3>
        ${r.conditions ? `<p>Điều kiện: ${para(r.conditions)}</p>` : ""}${!r.is_valid && r.invalid_reason ? `<p>Lý do: ${para(r.invalid_reason)}</p>` : ""}
        ${rowsHtml(r.results, [["Mẫu", x => h(x.sample_code)], [r.value_label || "Giá trị", x => h(x.value ?? "")], ["Kết quả", x => h(qualLabel(x.result))], ["Ghi chú", x => h(x.note)]])}`).join("");
    const statsHtml = c && c.tp + c.fp + c.fn + c.tn > 0 ? `
        <table class="narrow"><tr><th></th><th>Tham chiếu +</th><th>Tham chiếu −</th></tr><tr><th>Kit +</th><td>${c.tp}</td><td>${c.fp}</td></tr><tr><th>Kit −</th><td>${c.fn}</td><td>${c.tn}</td></tr></table>
        <p>Độ nhạy: <b>${pct(c.sensitivity)}</b> (KTC 95% ${ci(c.sensitivity)}) · Độ đặc hiệu: <b>${pct(c.specificity)}</b> (KTC 95% ${ci(c.specificity)}) · Độ phù hợp: <b>${pct(c.agreement)}</b> · Kappa: <b>${fmtNum(c.kappa, 3)}</b></p>` : "<p>Không có dữ liệu so sánh định tính.</p>";
    const repHtml = s.repeatability.length ? rowsHtml(s.repeatability, [["Mẫu", x => h(x.sample_code)], ["n", x => String(x.n)], ["TB", x => fmtNum(x.mean)], ["SD", x => fmtNum(x.sd, 3)], ["CV%", x => fmtNum(x.cv)]]) : "";
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${h(e.code)}</title><style>
        body{font-family:Arial,sans-serif;font-size:12px;color:#111;margin:24px}h1{font-size:18px;margin:0 0 4px}h2{font-size:14px;margin:18px 0 6px;border-bottom:1px solid #999;padding-bottom:2px}h3{font-size:12px;margin:12px 0 4px}
        table{border-collapse:collapse;width:100%;margin:4px 0}th,td{border:1px solid #999;padding:3px 5px;text-align:left;vertical-align:top}th{background:#eee}table.narrow{width:auto}
        .meta td{border:none;padding:2px 8px 2px 0}.sign{display:flex;justify-content:space-around;margin-top:30px;text-align:center}
    </style></head><body>
        <h1>HỒ SƠ THÍ NGHIỆM / ĐÁNH GIÁ – ${h(e.code)}</h1>
        <div><b>${h(e.title)}</b></div>
        <table class="meta"><tr><td>Loại: ${h(labelOf(EXP_TYPES, e.exp_type))}</td><td>Sản phẩm: ${h(e.product_name || "—")}</td><td>Nơi thực hiện: ${h(e.customer_name || "Lab công ty")}</td></tr>
        <tr><td>Chủ trì: ${h(e.owner_name || "—")}</td><td>Thành viên: ${h((e.members || []).join(", ") || "—")}</td><td>Trạng thái: ${h(labelOf(EXP_STATUSES, e.status))}</td></tr></table>
        <h2>1. Đề cương (phiên bản ${e.protocol_version})</h2>
        <p><b>Mục tiêu:</b> ${para(e.objective)}</p><p><b>Phạm vi:</b> ${para(e.scope)}</p><p><b>Kế hoạch mẫu:</b> ${para(e.sample_plan)}</p>
        <p><b>Phương pháp:</b> ${para(e.method)}</p><p><b>Tiêu chí chấp nhận:</b> ${para(e.acceptance_criteria)}</p><p><b>Tài liệu tham chiếu:</b> ${para(e.protocol_refs)}</p>
        <h2>2. Kit, thiết bị & vật tư</h2>
        ${rowsHtml(d.items, [["Loại", x => h(labelOf(ITEM_KINDS, x.kind))], ["Tên", x => h(x.name)], ["Lô / Serial", x => h(x.lot_or_serial || "")], ["Hạn dùng", x => h(vn(x.expiry_date))]])}
        <h2>3. Mẫu (${d.samples.length})</h2>
        ${rowsHtml(d.samples, [["Mã mẫu", x => h(x.sample_code)], ["Loại", x => h(x.sample_type || "")], ["Nguồn", x => h(x.source || "")], ["KQ tham chiếu", x => h(qualLabel(x.ref_result || ""))], ["Giá trị TC", x => h(x.ref_value ?? "")]])}
        <h2>4. Kết quả các lần chạy</h2>${runsHtml || "<p>—</p>"}
        <h2>5. Thống kê (${s.validRuns}/${s.totalRuns} lần chạy hợp lệ)</h2>${statsHtml}${repHtml}
        <h2>6. Kết luận</h2>
        <p><b>Kết quả đánh giá:</b> ${h(e.verdict ? labelOf(VERDICTS, e.verdict) : "—")}</p><p>${para(e.conclusion)}</p><p><b>Khuyến nghị:</b> ${para(e.recommendation)}</p>
        <div class="sign">
            <div>Người lập<br><br><b>${h(e.report_submitted_by || e.protocol_submitted_by || e.created_by || "")}</b><br>${h(vnTime(e.report_submitted_at || e.protocol_submitted_at))}</div>
            <div>Duyệt đề cương<br><br><b>${h(e.protocol_approved_by || "")}</b><br>${h(vnTime(e.protocol_approved_at))}</div>
            <div>Duyệt báo cáo<br><br><b>${h(e.report_approved_by || "")}</b><br>${h(vnTime(e.report_approved_at))}</div>
        </div>
    </body></html>`;
    const win = window.open("", "_blank");
    if (!win) return;
    writeSafePrintDocument(win, html, { autoPrint: false, title: e.code });
}
