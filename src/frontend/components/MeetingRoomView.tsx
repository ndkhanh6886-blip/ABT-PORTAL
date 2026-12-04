"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  X, Video, MapPin, Clock, User, Users, FileText, Download, Trash2, Paperclip, Send, UploadCloud,
  ClipboardList, CheckCircle2, XCircle, HelpCircle, ExternalLink, Loader2, Bell, MessageSquare,
} from "lucide-react";
import { uploadFiles, type Attachment } from "@/frontend/components/AttachmentPicker";
import { useNotification } from "@/frontend/contexts/NotificationContext";

type RoomFile = { name: string; url: string; size?: number; type?: string };
type RoomData = {
  secretary: string;
  rsvp: { name: string; status: "ATTEND" | "ABSENT"; note?: string; at: string }[];
  messages: { id: string; sender: string; text: string; attachments: RoomFile[]; at: string }[];
  documents: (RoomFile & { id: string; uploadedBy: string; department?: string; note?: string; at: string })[];
  minutes: { conclusion: string; files: (RoomFile & { uploadedBy: string; at: string })[]; updatedBy?: string; updatedAt?: string };
  actionItems: { id: string; content: string; owner: string; due?: string; done: boolean; createdBy: string; at: string; doneAt?: string }[];
};
type MeetingInfo = {
  id: string; title: string; day: string; date: string; time: string; location: string; meetingLink: string;
  meetingAgenda: string; category: string; createdBy: string; host: string; attendees: string[];
};
type Me = { name: string; role: "manager" | "member" | null; isAdmin: boolean };

const POLL_MS = 8000;
const CHAT_NOTIFY_GAP_MS = 3 * 60 * 1000;

function splitNames(raw: any): string[] {
  return String(raw || "").split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
}
function normName(s: string) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/\s+/g, " ").trim();
}
function sameName(a: string, b: string) {
  return !!a && !!b && normName(a) === normName(b);
}
function infoFromEvent(ev: any): MeetingInfo {
  const actors = splitNames(ev?.actor);
  const co = Array.isArray(ev?.coActors) ? ev.coActors.map((s: any) => String(s || "").trim()).filter(Boolean) : [];
  const attendees: string[] = [];
  for (const n of [...actors, ...co]) if (!attendees.some((a) => sameName(a, n))) attendees.push(n);
  return {
    id: String(ev?.id ?? ""), title: String(ev?.title || ""), day: ev?.day || "", date: ev?.date || "", time: ev?.time || "",
    location: ev?.location || "", meetingLink: ev?.meetingLink || "", meetingAgenda: ev?.meetingAgenda || ev?.description || ev?.notes || "",
    category: ev?.category || "", createdBy: ev?.createdBy || "", host: actors[0] || "", attendees,
  };
}
function fmtDate(iso: string) {
  return iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "";
}
function fmtStamp(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" });
}
function fmtSize(n?: number) {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
function joinUrl(link: string) {
  return String(link).startsWith("http") ? link : `https://${link}`;
}
/** "13:30 - 17:00" → mốc bắt đầu/kết thúc để biết cuộc họp sắp diễn ra / đang diễn ra / đã kết thúc. */
function meetingPhase(date: string, time: string): { label: string; cls: string } | null {
  if (!date) return null;
  const times = String(time || "").match(/\d{1,2}[:h]\d{2}/g) || [];
  const toDate = (t?: string, fallback = "08:00") => {
    const [h, m] = String(t || fallback).split(/[:h]/);
    return new Date(`${String(date).slice(0, 10)}T${h.padStart(2, "0")}:${m}:00`);
  };
  const start = toDate(times[0]);
  const end = times[1] ? toDate(times[1]) : new Date(start.getTime() + 2 * 3600 * 1000);
  if (isNaN(start.getTime())) return null;
  const now = Date.now();
  if (now < start.getTime()) return { label: "Sắp diễn ra", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" };
  if (now <= end.getTime()) return { label: "Đang diễn ra", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" };
  return { label: "Đã kết thúc", cls: "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300" };
}

function FileRow({ f, meta, onRemove }: { f: RoomFile; meta?: React.ReactNode; onRemove?: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2">
      <FileText className="w-5 h-5 text-indigo-500 shrink-0" />
      <div className="min-w-0 flex-1">
        <a href={f.url} target="_blank" rel="noreferrer" className="block text-sm font-semibold text-slate-900 dark:text-white truncate hover:text-indigo-600" title={f.name}>{f.name}</a>
        <div className="text-[11px] text-slate-500 truncate">{[fmtSize(f.size), meta].filter(Boolean).map((x, i) => <span key={i}>{i > 0 && " · "}{x}</span>)}</div>
      </div>
      <a href={f.url} download={f.name} className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-slate-800" title="Tải xuống"><Download className="w-4 h-4" /></a>
      {onRemove && (
        <button type="button" onClick={onRemove} className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-slate-800 cursor-pointer" title="Gỡ tệp"><Trash2 className="w-4 h-4" /></button>
      )}
    </div>
  );
}

export default function MeetingRoomView({
  event,
  onClose,
  onRemind,
  reminding,
}: {
  event: any;
  onClose: () => void;
  onRemind: (ev: any) => void;
  reminding?: boolean;
}) {
  const { showToast, notifyActivity } = useNotification();
  const meetingId = String(event?.id ?? "");
  const [meeting, setMeeting] = useState<MeetingInfo>(() => infoFromEvent(event));
  const [room, setRoom] = useState<RoomData | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [loadError, setLoadError] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string>("");
  const [tab, setTab] = useState<"docs" | "minutes" | "actions">("docs");
  const [chatText, setChatText] = useState("");
  const [chatFiles, setChatFiles] = useState<Attachment[]>([]);
  const [docNote, setDocNote] = useState("");
  const [docGroup, setDocGroup] = useState<"person" | "dept">("person");
  const [absentNote, setAbsentNote] = useState("");
  const [showAbsent, setShowAbsent] = useState(false);
  const [conclusionDraft, setConclusionDraft] = useState<string | null>(null);
  const [newItem, setNewItem] = useState({ content: "", owner: "", due: "" });
  const chatEndRef = useRef<HTMLDivElement>(null);
  const lastChatNotifyRef = useRef(0);
  const lastMsgCountRef = useRef(0);

  const load = useCallback(async (silent = false) => {
    if (!meetingId) return;
    if (!silent) setLoading(true);
    try {
      const res = await fetch(`/api/workspace/meeting-room?id=${encodeURIComponent(meetingId)}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoadError(res.status === 404
          ? "Cuộc họp chưa có trên máy chủ (có thể vừa tạo và đang đồng bộ). Phòng họp sẽ sẵn sàng sau khi lịch được lưu."
          : data?.error || "Không tải được phòng họp.");
        return;
      }
      setLoadError("");
      setMeeting(data.meeting);
      setRoom(data.room);
      setMe(data.me);
    } catch {
      if (!silent) setLoadError("Mất kết nối máy chủ, chưa tải được phòng họp.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, [meetingId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") load(true); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    const n = room?.messages.length || 0;
    if (n !== lastMsgCountRef.current) {
      lastMsgCountRef.current = n;
      chatEndRef.current?.scrollIntoView({ block: "end" });
    }
  }, [room?.messages.length]);

  const isManager = me?.role === "manager";
  const canUse = !!room && !!me?.role;

  const act = useCallback(async (payload: Record<string, any>, okMsg?: string): Promise<boolean> => {
    setBusy(String(payload.action));
    try {
      const res = await fetch("/api/workspace/meeting-room", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: meetingId, ...payload }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data?.error || "Không lưu được thao tác.", "error");
        return false;
      }
      setRoom(data.room);
      if (data.me) setMe(data.me);
      const notice = data.notice;
      if (notice && Array.isArray(notice.recipients) && notice.recipients.length > 0) {
        const isChat = payload.action === "message";
        const now = Date.now();
        if (!isChat || now - lastChatNotifyRef.current > CHAT_NOTIFY_GAP_MS) {
          if (isChat) lastChatNotifyRef.current = now;
          notifyActivity({
            title: notice.title,
            message: notice.message,
            type: "info",
            category: "plan",
            sender: { name: data.me?.name || "" },
            targetEmployeeNames: notice.recipients,
            link: { tab: "workspace", subTab: "planner", itemId: meetingId },
          });
        }
      }
      if (okMsg) showToast(okMsg, "success");
      return true;
    } catch {
      showToast("Mất kết nối máy chủ, thao tác chưa được lưu.", "error");
      return false;
    } finally {
      setBusy("");
    }
  }, [meetingId, notifyActivity, showToast]);

  const pickAndUpload = useCallback(async (files: FileList | null): Promise<Attachment[]> => {
    if (!files || files.length === 0) return [];
    setBusy("upload");
    try {
      return await uploadFiles(files, (msg) => showToast(msg, "error"));
    } finally {
      setBusy("");
    }
  }, [showToast]);

  // ---------- Thành viên & xác nhận tham dự ----------
  const rsvpOf = useCallback((name: string) => room?.rsvp.find((r) => sameName(r.name, name)), [room]);
  const rsvpCounts = useMemo(() => {
    let attend = 0, absent = 0;
    for (const a of meeting.attendees) {
      const r = rsvpOf(a);
      if (r?.status === "ATTEND") attend++;
      else if (r?.status === "ABSENT") absent++;
    }
    return { attend, absent, pending: meeting.attendees.length - attend - absent };
  }, [meeting.attendees, rsvpOf]);
  const myAttendeeName = me ? meeting.attendees.find((a) => sameName(a, me.name)) : undefined;
  const myRsvp = myAttendeeName ? rsvpOf(myAttendeeName) : undefined;

  // ---------- Tài liệu trước họp ----------
  const docGroups = useMemo(() => {
    const map = new Map<string, RoomData["documents"]>();
    for (const d of room?.documents || []) {
      const key = docGroup === "person" ? d.uploadedBy || "Không rõ" : d.department || "Chưa rõ phòng ban";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(d);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], "vi"));
  }, [room?.documents, docGroup]);

  const phase = meetingPhase(meeting.date, meeting.time);
  const dateLabel = `${meeting.day ? `${meeting.day} ` : ""}${fmtDate(meeting.date)}`.trim();
  const conclusion = conclusionDraft ?? room?.minutes.conclusion ?? "";
  const minutesDirty = conclusionDraft !== null && conclusionDraft !== (room?.minutes.conclusion ?? "");

  const sendChat = async () => {
    const text = chatText.trim();
    if (!text && chatFiles.length === 0) return;
    const ok = await act({ action: "message", text, attachments: chatFiles });
    if (ok) { setChatText(""); setChatFiles([]); }
  };

  const infoRow = (icon: React.ReactNode, label: string, value: React.ReactNode) => value ? (
    <div className="flex gap-3">
      <div className="mt-0.5 text-slate-400 shrink-0">{icon}</div>
      <div className="min-w-0">
        <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</div>
        <div className="text-sm text-slate-900 dark:text-white break-words">{value}</div>
      </div>
    </div>
  ) : null;

  const tabBtn = (id: typeof tab, label: string, count?: number) => (
    <button
      type="button"
      onClick={() => setTab(id)}
      className={`px-3 py-2 rounded-lg text-sm font-bold cursor-pointer whitespace-nowrap ${tab === id ? "bg-indigo-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}
    >
      {label}{typeof count === "number" && count > 0 ? ` (${count})` : ""}
    </button>
  );

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-slate-100 dark:bg-slate-950" role="dialog" aria-modal="true" aria-label={`Phòng họp: ${meeting.title}`}>
      {/* ĐẦU TRANG */}
      <header className="flex items-center gap-3 px-4 md:px-6 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shadow-sm">
        <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-900/40 text-rose-600 flex items-center justify-center shrink-0"><Video className="w-5 h-5" /></div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-extrabold uppercase text-rose-600">🎥 Phòng họp</span>
            {phase && <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${phase.cls}`}>{phase.label}</span>}
            {meeting.category && <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">{meeting.category}</span>}
          </div>
          <h1 className="text-lg md:text-xl font-black text-slate-900 dark:text-white truncate" title={meeting.title}>{meeting.title}</h1>
        </div>
        {meeting.meetingLink && (
          <a href={joinUrl(meeting.meetingLink)} target="_blank" rel="noreferrer" className="hidden sm:inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white">
            <Video className="w-4 h-4" /> Tham gia họp
          </a>
        )}
        <button type="button" onClick={() => onRemind(event)} disabled={reminding} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-bold bg-amber-500 hover:bg-amber-600 text-white cursor-pointer disabled:opacity-60">
          <Bell className="w-4 h-4" /> <span className="hidden sm:inline">{reminding ? "Đang nhắc..." : "Nhắc họp"}</span>
        </button>
        <button type="button" onClick={onClose} className="p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer" title="Đóng (Esc)"><X className="w-6 h-6" /></button>
      </header>

      {loadError && (
        <div className="mx-4 md:mx-6 mt-3 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 px-4 py-2 text-sm text-amber-900 dark:text-amber-200">{loadError}</div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)_380px] gap-4 p-4 md:p-6">
        {/* CỘT TRÁI: THÔNG TIN + THÀNH VIÊN */}
        <aside className="space-y-4 lg:overflow-y-auto lg:min-h-0">
          <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <h2 className="text-sm font-black text-slate-900 dark:text-white">Thông tin cuộc họp</h2>
            {infoRow(<Clock className="w-4 h-4" />, "Thời gian", [dateLabel, meeting.time].filter(Boolean).join(" • "))}
            {infoRow(<MapPin className="w-4 h-4" />, "Địa điểm", meeting.location)}
            {meeting.meetingLink && (
              <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 p-3 space-y-2">
                <div className="text-[11px] font-bold uppercase text-emerald-700 dark:text-emerald-300">Link họp trực tuyến</div>
                <a href={joinUrl(meeting.meetingLink)} target="_blank" rel="noreferrer" className="block text-sm text-emerald-800 dark:text-emerald-200 underline break-all">{meeting.meetingLink}</a>
                <a href={joinUrl(meeting.meetingLink)} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-lg text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white">
                  <ExternalLink className="w-4 h-4" /> Tham gia họp ngay
                </a>
              </div>
            )}
            {infoRow(<User className="w-4 h-4" />, "Chủ trì", meeting.host)}
            <div className="flex gap-3">
              <div className="mt-0.5 text-slate-400 shrink-0"><ClipboardList className="w-4 h-4" /></div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Thư ký</div>
                {isManager ? (
                  <select
                    value={room?.secretary || ""}
                    disabled={!!busy}
                    onChange={(e) => act({ action: "set_secretary", name: e.target.value }, e.target.value ? `Đã chọn thư ký: ${e.target.value}` : "Đã bỏ chọn thư ký")}
                    className="mt-0.5 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-sm"
                  >
                    <option value="">— Chưa chọn thư ký —</option>
                    {meeting.attendees.map((a) => <option key={a} value={a}>{a}</option>)}
                  </select>
                ) : (
                  <div className="text-sm text-slate-900 dark:text-white">{room?.secretary || <span className="text-slate-400 italic">Chưa chỉ định</span>}</div>
                )}
              </div>
            </div>
            {meeting.createdBy && infoRow(<User className="w-4 h-4" />, "Người tạo lịch", meeting.createdBy)}
          </section>

          {meeting.meetingAgenda && (
            <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
              <h2 className="text-sm font-black text-slate-900 dark:text-white mb-2">Chương trình / Nội dung họp</h2>
              <div className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line break-words max-h-80 overflow-y-auto">{meeting.meetingAgenda}</div>
            </section>
          )}

          <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5"><Users className="w-4 h-4" /> Thành viên ({meeting.attendees.length})</h2>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/40 py-1.5"><div className="text-base font-black text-emerald-700 dark:text-emerald-300">{rsvpCounts.attend}</div><div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">Tham dự</div></div>
              <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 py-1.5"><div className="text-base font-black text-rose-700 dark:text-rose-300">{rsvpCounts.absent}</div><div className="text-[10px] font-bold text-rose-700 dark:text-rose-300">Vắng</div></div>
              <div className="rounded-lg bg-slate-100 dark:bg-slate-800 py-1.5"><div className="text-base font-black text-slate-700 dark:text-slate-200">{rsvpCounts.pending}</div><div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">Chưa phản hồi</div></div>
            </div>

            {myAttendeeName && canUse && (
              <div className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/60 dark:bg-indigo-950/30 p-3 space-y-2">
                <div className="text-xs font-bold text-indigo-900 dark:text-indigo-200">
                  Xác nhận của bạn: {myRsvp ? (myRsvp.status === "ATTEND" ? "✅ Tham dự" : `🚫 Vắng${myRsvp.note ? ` — ${myRsvp.note}` : ""}`) : "chưa phản hồi"}
                </div>
                <div className="flex gap-2">
                  <button type="button" disabled={!!busy} onClick={() => { setShowAbsent(false); act({ action: "rsvp", status: "ATTEND" }, "Đã xác nhận tham dự"); }} className="flex-1 px-2 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer disabled:opacity-60">✅ Tôi tham dự</button>
                  <button type="button" disabled={!!busy} onClick={() => setShowAbsent((v) => !v)} className="flex-1 px-2 py-1.5 rounded-lg text-xs font-bold bg-rose-100 hover:bg-rose-200 text-rose-800 dark:bg-rose-900/50 dark:text-rose-100 cursor-pointer disabled:opacity-60">🚫 Báo vắng</button>
                </div>
                {showAbsent && (
                  <div className="flex gap-2">
                    <input value={absentNote} onChange={(e) => setAbsentNote(e.target.value)} placeholder="Lý do vắng mặt..." className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs" />
                    <button type="button" disabled={!!busy || !absentNote.trim()} onClick={async () => { if (await act({ action: "rsvp", status: "ABSENT", note: absentNote }, "Đã báo vắng")) { setShowAbsent(false); setAbsentNote(""); } }} className="px-2 py-1 rounded-lg text-xs font-bold bg-rose-600 text-white cursor-pointer disabled:opacity-50">Gửi</button>
                  </div>
                )}
              </div>
            )}

            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {meeting.attendees.map((a) => {
                const r = rsvpOf(a);
                const isHost = sameName(a, meeting.host);
                const isSec = !!room?.secretary && sameName(a, room.secretary);
                return (
                  <li key={a} className="flex items-center gap-2 py-1.5">
                    {r?.status === "ATTEND" ? <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" /> : r?.status === "ABSENT" ? <XCircle className="w-4 h-4 text-rose-600 shrink-0" /> : <HelpCircle className="w-4 h-4 text-slate-300 shrink-0" />}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm text-slate-900 dark:text-white truncate">
                        {a}
                        {isHost && <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-200">Chủ trì</span>}
                        {isSec && <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-200">Thư ký</span>}
                      </div>
                      {r?.status === "ABSENT" && r.note && <div className="text-[11px] text-rose-600 truncate" title={r.note}>Lý do: {r.note}</div>}
                    </div>
                    <span className={`text-[10px] font-bold whitespace-nowrap ${r?.status === "ATTEND" ? "text-emerald-700" : r?.status === "ABSENT" ? "text-rose-700" : "text-slate-400"}`}>
                      {r?.status === "ATTEND" ? "Tham dự" : r?.status === "ABSENT" ? "Vắng" : "Chưa phản hồi"}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        </aside>

        {/* CỘT GIỮA: TÀI LIỆU / BIÊN BẢN / VIỆC CẦN LÀM */}
        <main className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col min-h-[480px] lg:min-h-0">
          <div className="flex items-center gap-1 p-2 border-b border-slate-200 dark:border-slate-800 overflow-x-auto">
            {tabBtn("docs", "📎 Tài liệu trước họp", room?.documents.length)}
            {tabBtn("minutes", "📝 Biên bản cuộc họp", room ? room.minutes.files.length + (room.minutes.conclusion.trim() ? 1 : 0) : 0)}
            {tabBtn("actions", "✅ Việc cần làm sau họp", room?.actionItems.length)}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-4">
            {loading && !room ? (
              <div className="flex items-center justify-center py-16 text-slate-400 gap-2 text-sm"><Loader2 className="w-4 h-4 animate-spin" /> Đang tải phòng họp...</div>
            ) : !canUse ? (
              <div className="text-center py-16 text-sm text-slate-500">Chỉ thành viên cuộc họp mới xem được tài liệu, biên bản và khung trao đổi.</div>
            ) : tab === "docs" ? (
              <div className="space-y-4">
                <div className="rounded-xl border-2 border-dashed border-indigo-200 dark:border-indigo-900 bg-indigo-50/40 dark:bg-indigo-950/20 p-4 space-y-2">
                  <div className="text-sm font-bold text-slate-800 dark:text-slate-100">Gửi báo cáo / bài trình bày trước buổi họp</div>
                  <input value={docNote} onChange={(e) => setDocNote(e.target.value)} placeholder="Ghi chú (không bắt buộc), ví dụ: Báo cáo phòng Kinh doanh tháng 11" className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-sm" />
                  <label className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-bold bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer ${busy ? "opacity-60 pointer-events-none" : ""}`}>
                    {busy === "upload" || busy === "add_documents" ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />} Chọn tệp tải lên
                    <input type="file" multiple className="hidden" onChange={async (e) => {
                      const files = await pickAndUpload(e.target.files);
                      e.target.value = "";
                      if (files.length && await act({ action: "add_documents", files, note: docNote }, `Đã gửi ${files.length} tài liệu`)) setDocNote("");
                    }} />
                  </label>
                  <div className="text-[11px] text-slate-500">Tối đa 10 tệp mỗi lần, mỗi tệp đến 250 MB. Mọi thành viên cuộc họp đều tải xuống được.</div>
                </div>
                <div className="flex items-center justify-between">
                  <div className="text-sm font-black text-slate-900 dark:text-white">Tài liệu đã gửi ({room!.documents.length})</div>
                  <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-xs font-bold">
                    <button type="button" onClick={() => setDocGroup("person")} className={`px-2 py-1 rounded-md cursor-pointer ${docGroup === "person" ? "bg-white dark:bg-slate-700 shadow-sm" : "text-slate-500"}`}>Theo người gửi</button>
                    <button type="button" onClick={() => setDocGroup("dept")} className={`px-2 py-1 rounded-md cursor-pointer ${docGroup === "dept" ? "bg-white dark:bg-slate-700 shadow-sm" : "text-slate-500"}`}>Theo phòng ban</button>
                  </div>
                </div>
                {docGroups.length === 0 ? (
                  <div className="text-center py-10 text-sm text-slate-400 italic">Chưa có tài liệu nào được gửi trước buổi họp.</div>
                ) : docGroups.map(([group, docs]) => (
                  <div key={group} className="space-y-2">
                    <div className="text-xs font-extrabold uppercase text-slate-500">{group} · {docs.length} tệp</div>
                    {docs.map((d) => (
                      <FileRow
                        key={d.id}
                        f={d}
                        meta={<>{docGroup === "person" ? (d.department || "") : d.uploadedBy}{(docGroup === "person" ? d.department : true) ? " · " : ""}{fmtStamp(d.at)}{d.note ? ` · ${d.note}` : ""}</>}
                        onRemove={isManager || sameName(d.uploadedBy, me?.name || "") ? () => { if (window.confirm(`Gỡ tài liệu "${d.name}" khỏi phòng họp?`)) act({ action: "remove_document", docId: d.id }, "Đã gỡ tài liệu"); } : undefined}
                      />
                    ))}
                  </div>
                ))}
              </div>
            ) : tab === "minutes" ? (
              <div className="space-y-5">
                {!isManager && (
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-xs text-slate-600 dark:text-slate-300">Biên bản do Chủ trì / Thư ký cuộc họp cập nhật. Bạn có thể xem và tải về.</div>
                )}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-sm font-black text-slate-900 dark:text-white">Kết luận cuộc họp</div>
                    {room!.minutes.updatedAt && <div className="text-[11px] text-slate-500">Cập nhật: {room!.minutes.updatedBy} · {fmtStamp(room!.minutes.updatedAt)}</div>}
                  </div>
                  {isManager ? (
                    <>
                      <textarea
                        value={conclusion}
                        onChange={(e) => setConclusionDraft(e.target.value)}
                        rows={10}
                        placeholder={"Ghi kết luận, ý kiến chỉ đạo của Chủ trì...\n1. ...\n2. ..."}
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm leading-relaxed"
                      />
                      <div className="flex justify-end gap-2">
                        {minutesDirty && <button type="button" onClick={() => setConclusionDraft(null)} className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-200 dark:bg-slate-800 cursor-pointer">Hủy thay đổi</button>}
                        <button type="button" disabled={!minutesDirty || !!busy} onClick={async () => { if (await act({ action: "save_minutes", conclusion }, "Đã lưu kết luận cuộc họp")) setConclusionDraft(null); }} className="px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 text-white cursor-pointer disabled:opacity-50">Lưu kết luận</button>
                      </div>
                    </>
                  ) : room!.minutes.conclusion.trim() ? (
                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-4 py-3 text-sm whitespace-pre-line break-words">{room!.minutes.conclusion}</div>
                  ) : (
                    <div className="text-sm text-slate-400 italic">Chưa có kết luận.</div>
                  )}
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-sm font-black text-slate-900 dark:text-white">Tệp biên bản ({room!.minutes.files.length})</div>
                    {isManager && (
                      <label className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer ${busy ? "opacity-60 pointer-events-none" : ""}`}>
                        <UploadCloud className="w-4 h-4" /> Tải biên bản lên
                        <input type="file" multiple className="hidden" onChange={async (e) => {
                          const files = await pickAndUpload(e.target.files);
                          e.target.value = "";
                          if (files.length) await act({ action: "add_minutes_files", files }, "Đã tải biên bản lên");
                        }} />
                      </label>
                    )}
                  </div>
                  {room!.minutes.files.length === 0 ? (
                    <div className="text-sm text-slate-400 italic">Chưa có tệp biên bản.</div>
                  ) : room!.minutes.files.map((f) => (
                    <FileRow key={f.url} f={f} meta={`${f.uploadedBy} · ${fmtStamp(f.at)}`} onRemove={isManager ? () => { if (window.confirm(`Gỡ tệp biên bản "${f.name}"?`)) act({ action: "remove_minutes_file", url: f.url }, "Đã gỡ tệp biên bản"); } : undefined} />
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {isManager && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 grid grid-cols-1 md:grid-cols-[1fr_200px_150px_auto] gap-2 items-end">
                    <label className="text-xs font-bold text-slate-600 dark:text-slate-300">Nội dung công việc
                      <input value={newItem.content} onChange={(e) => setNewItem({ ...newItem, content: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-sm font-normal" placeholder="Ví dụ: Hoàn thiện báo cáo tồn kho" />
                    </label>
                    <label className="text-xs font-bold text-slate-600 dark:text-slate-300">Người phụ trách
                      <select value={newItem.owner} onChange={(e) => setNewItem({ ...newItem, owner: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-sm font-normal">
                        <option value="">— Chọn —</option>
                        {meeting.attendees.map((a) => <option key={a} value={a}>{a}</option>)}
                      </select>
                    </label>
                    <label className="text-xs font-bold text-slate-600 dark:text-slate-300">Hạn hoàn thành
                      <input type="date" value={newItem.due} onChange={(e) => setNewItem({ ...newItem, due: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-sm font-normal" />
                    </label>
                    <button type="button" disabled={!!busy || !newItem.content.trim() || !newItem.owner} onClick={async () => { if (await act({ action: "add_action_item", ...newItem }, "Đã thêm việc cần làm")) setNewItem({ content: "", owner: "", due: "" }); }} className="px-3 py-2 rounded-lg text-sm font-bold bg-indigo-600 text-white cursor-pointer disabled:opacity-50">+ Thêm</button>
                  </div>
                )}
                {room!.actionItems.length === 0 ? (
                  <div className="text-center py-10 text-sm text-slate-400 italic">Chưa có việc cần làm sau họp.</div>
                ) : (
                  <ul className="space-y-2">
                    {room!.actionItems.map((it) => {
                      const canToggle = isManager || sameName(it.owner, me?.name || "");
                      const overdue = !it.done && it.due && it.due < new Date().toISOString().slice(0, 10);
                      return (
                        <li key={it.id} className={`flex items-start gap-3 rounded-xl border px-3 py-2 ${it.done ? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-900 dark:bg-emerald-950/20" : "border-slate-200 dark:border-slate-700"}`}>
                          <input type="checkbox" checked={it.done} disabled={!canToggle || !!busy} onChange={(e) => act({ action: "toggle_action_item", itemId: it.id, done: e.target.checked })} className="mt-1 w-4 h-4 cursor-pointer" title={canToggle ? "Đánh dấu hoàn thành" : "Chỉ người phụ trách hoặc Chủ trì/Thư ký"} />
                          <div className="min-w-0 flex-1">
                            <div className={`text-sm ${it.done ? "line-through text-slate-500" : "text-slate-900 dark:text-white"}`}>{it.content}</div>
                            <div className="text-[11px] text-slate-500">
                              Phụ trách: <b>{it.owner}</b>
                              {it.due && <> · Hạn: <span className={overdue ? "text-rose-600 font-bold" : ""}>{fmtDate(it.due)}{overdue ? " (quá hạn)" : ""}</span></>}
                              {it.done && it.doneAt && <> · Xong lúc {fmtStamp(it.doneAt)}</>}
                            </div>
                          </div>
                          {isManager && <button type="button" onClick={() => { if (window.confirm("Xóa việc cần làm này?")) act({ action: "remove_action_item", itemId: it.id }, "Đã xóa việc cần làm"); }} className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer" title="Xóa"><Trash2 className="w-4 h-4" /></button>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
        </main>

        {/* CỘT PHẢI: TRAO ĐỔI */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col min-h-[480px] lg:min-h-0">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-indigo-600" />
            <h2 className="text-sm font-black text-slate-900 dark:text-white">Trao đổi cuộc họp</h2>
            <span className="ml-auto text-[11px] text-slate-400">Chỉ thành viên cuộc họp thấy</span>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-2">
            {!canUse ? (
              <div className="text-center py-10 text-sm text-slate-400">Khung trao đổi dành cho thành viên cuộc họp.</div>
            ) : room!.messages.length === 0 ? (
              <div className="text-center py-10 text-sm text-slate-400 italic">Chưa có tin nhắn. Hãy bắt đầu trao đổi trước buổi họp.</div>
            ) : room!.messages.map((m) => {
              const mine = sameName(m.sender, me?.name || "");
              return (
                <div key={m.id} className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
                  <div className="text-[10px] text-slate-500 mb-0.5">{mine ? "Bạn" : m.sender} · {fmtStamp(m.at)}</div>
                  <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm whitespace-pre-line break-words ${mine ? "bg-indigo-600 text-white rounded-br-sm" : "bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white rounded-bl-sm"}`}>
                    {m.text}
                    {m.attachments.length > 0 && (
                      <div className={`space-y-1 ${m.text ? "mt-1.5" : ""}`}>
                        {m.attachments.map((a) => (
                          <a key={a.url} href={a.url} target="_blank" rel="noreferrer" className={`flex items-center gap-1 text-xs underline ${mine ? "text-indigo-100" : "text-indigo-600"}`}><Paperclip className="w-3 h-3" />{a.name}</a>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            <div ref={chatEndRef} />
          </div>
          {canUse && (
            <div className="border-t border-slate-200 dark:border-slate-800 p-3 space-y-2">
              {chatFiles.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {chatFiles.map((f, i) => (
                    <span key={f.url} className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800">
                      <Paperclip className="w-3 h-3" />{f.name}
                      <button type="button" onClick={() => setChatFiles(chatFiles.filter((_, j) => j !== i))} className="cursor-pointer text-slate-400 hover:text-rose-600"><X className="w-3 h-3" /></button>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex items-end gap-2">
                <label className={`p-2 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer ${busy === "upload" ? "opacity-50 pointer-events-none" : ""}`} title="Đính kèm tệp">
                  {busy === "upload" ? <Loader2 className="w-5 h-5 animate-spin" /> : <Paperclip className="w-5 h-5" />}
                  <input type="file" multiple className="hidden" onChange={async (e) => {
                    const files = await pickAndUpload(e.target.files);
                    e.target.value = "";
                    if (files.length) setChatFiles((prev) => [...prev, ...files].slice(0, 5));
                  }} />
                </label>
                <textarea
                  value={chatText}
                  onChange={(e) => setChatText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); sendChat(); } }}
                  rows={2}
                  placeholder="Nhập tin nhắn... (Enter để gửi, Shift+Enter xuống dòng)"
                  className="flex-1 min-w-0 resize-none rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                />
                <button type="button" onClick={sendChat} disabled={busy === "message" || (!chatText.trim() && chatFiles.length === 0)} className="p-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer disabled:opacity-50" title="Gửi">
                  {busy === "message" ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
