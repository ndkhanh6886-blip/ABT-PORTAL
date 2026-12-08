"use client";

/**
 * Hộp thoại và thông báo dùng chung, thay cho alert() / confirm() / prompt() của trình duyệt.
 *
 * - appAlert(message): thông báo nổi ở góc màn hình, tự ẩn (lỗi giữ lâu hơn), không chặn thao tác.
 * - await appConfirm(message): hộp thoại xác nhận, trả về true / false.
 * - await appPrompt(message, defaultValue): hộp thoại nhập một dòng, trả về chuỗi hoặc null khi hủy.
 *
 * Gọi được ở bất cứ đâu (không cần hook). <AppDialogHost /> gắn một lần trong layout; nếu trang nào không có
 * host thì tự quay về hộp thoại của trình duyệt để không mất chức năng.
 */

import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";

export type NoticeTone = "success" | "error" | "warning" | "info";

export interface ConfirmOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** "danger" tô đỏ nút xác nhận (xóa, hủy...). Mặc định tự nhận theo nội dung. */
  tone?: "default" | "danger";
}

export interface PromptOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  placeholder?: string;
  /** Bắt buộc nhập (không cho xác nhận khi ô trống). */
  required?: boolean;
  multiline?: boolean;
}

interface Notice {
  id: number;
  tone: NoticeTone;
  message: string;
}

type DialogRequest =
  | { id: number; kind: "confirm"; message: string; opts: ConfirmOptions; resolve: (v: boolean) => void }
  | { id: number; kind: "prompt"; message: string; defaultValue: string; opts: PromptOptions; resolve: (v: string | null) => void };

interface State {
  notices: Notice[];
  dialogs: DialogRequest[];
}

let state: State = { notices: [], dialogs: [] };
let hostCount = 0;
let seq = 0;
const listeners = new Set<() => void>();

function setState(next: State) {
  state = next;
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
const getSnapshot = () => state;
const EMPTY: State = { notices: [], dialogs: [] };
const getServerSnapshot = () => EMPTY;

const LEADING_MARK = /^[\s☀-➿\u{1F300}-\u{1FAFF}️‍]+/u;

/** Đoán sắc thái của một thông báo kiểu alert() cũ theo nội dung. */
export function guessNoticeTone(message: string): NoticeTone {
  const m = message.trim();
  if (/^(✅|🎉|✔)/u.test(m)) return "success";
  if (/^(❌|⛔|🚫)/u.test(m)) return "error";
  if (/^(⚠️|⚠)/u.test(m)) return "warning";
  const low = m.toLowerCase();
  if (/(lỗi|thất bại|không thể|không được|không lưu được|không tìm thấy|bị chặn|error|failed)/.test(low)) return "error";
  if (/(thành công|đã lưu|đã cập nhật|đã tạo|đã xóa|đã gửi|đã nạp|hoàn tất)/.test(low)) return "success";
  if (/(vui lòng|chưa |cần |lưu ý|cảnh báo|không )/.test(low)) return "warning";
  return "info";
}

const NOTICE_MS: Record<NoticeTone, number> = { success: 4000, info: 6000, warning: 8000, error: 10000 };

export function dismissNotice(id: number) {
  setState({ ...state, notices: state.notices.filter((n) => n.id !== id) });
}

/** Thay cho alert(): hiện thông báo nổi, không chặn thao tác. */
export function appAlert(message: unknown, tone?: NoticeTone): void {
  const text = String(message ?? "");
  if (hostCount === 0 || typeof window === "undefined") {
    if (typeof window !== "undefined") window.alert(text);
    return;
  }
  const t = tone ?? guessNoticeTone(text);
  const clean = text.replace(LEADING_MARK, "").trim() || text;
  const id = ++seq;
  setState({ ...state, notices: [...state.notices.slice(-3), { id, tone: t, message: clean }] });
  // Thông báo dài cần thêm thời gian đọc
  const ms = NOTICE_MS[t] + Math.min(8000, Math.max(0, clean.length - 80) * 40);
  window.setTimeout(() => dismissNotice(id), ms);
}

const DANGER_WORDS = /(xóa|xoá|hủy|huỷ|gỡ|loại bỏ|giải tỏa|giải phóng|không lưu)/i;

/** Thay cho confirm(): trả về true khi người dùng bấm xác nhận. */
export function appConfirm(message: string, opts: ConfirmOptions = {}): Promise<boolean> {
  if (hostCount === 0 || typeof window === "undefined") {
    return Promise.resolve(typeof window !== "undefined" ? window.confirm(message) : false);
  }
  return new Promise((resolve) => {
    const id = ++seq;
    setState({ ...state, dialogs: [...state.dialogs, { id, kind: "confirm", message, opts, resolve }] });
  });
}

/** Thay cho prompt(): trả về chuỗi đã nhập, hoặc null khi hủy. */
export function appPrompt(message: string, defaultValue = "", opts: PromptOptions = {}): Promise<string | null> {
  if (hostCount === 0 || typeof window === "undefined") {
    return Promise.resolve(typeof window !== "undefined" ? window.prompt(message, defaultValue) : null);
  }
  return new Promise((resolve) => {
    const id = ++seq;
    setState({ ...state, dialogs: [...state.dialogs, { id, kind: "prompt", message, defaultValue, opts, resolve }] });
  });
}

function closeDialog(id: number) {
  setState({ ...state, dialogs: state.dialogs.filter((d) => d.id !== id) });
}

const NOTICE_STYLE: Record<NoticeTone, { box: string; icon: React.ReactNode; label: string }> = {
  success: {
    box: "border-emerald-300 dark:border-emerald-800",
    icon: <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />,
    label: "Thành công",
  },
  error: {
    box: "border-rose-300 dark:border-rose-800",
    icon: <XCircle className="w-5 h-5 text-rose-600 dark:text-rose-400" />,
    label: "Có lỗi",
  },
  warning: {
    box: "border-amber-300 dark:border-amber-800",
    icon: <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400" />,
    label: "Lưu ý",
  },
  info: {
    box: "border-sky-300 dark:border-sky-800",
    icon: <Info className="w-5 h-5 text-sky-600 dark:text-sky-400" />,
    label: "Thông báo",
  },
};

function DialogBox({ req, isTop }: { req: DialogRequest; isTop: boolean }) {
  const titleId = useId();
  const msgId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const [value, setValue] = useState(req.kind === "prompt" ? req.defaultValue ?? "" : "");

  const isPrompt = req.kind === "prompt";
  const danger = req.kind === "confirm" && (req.opts.tone ? req.opts.tone === "danger" : DANGER_WORDS.test(req.message));
  const title = req.opts.title ?? (isPrompt ? "Nhập thông tin" : danger ? "Xác nhận thao tác" : "Xác nhận");
  const okLabel = req.opts.confirmLabel ?? (isPrompt ? "Đồng ý" : danger ? "Đồng ý" : "Đồng ý");
  const cancelLabel = req.opts.cancelLabel ?? "Hủy";
  const required = isPrompt && !!(req.opts as PromptOptions).required;
  const okDisabled = required && !value.trim();

  const finish = (ok: boolean) => {
    closeDialog(req.id);
    if (req.kind === "confirm") req.resolve(ok);
    else req.resolve(ok ? value : null);
  };

  // Con trỏ: ô nhập (prompt), nút Hủy (thao tác nguy hiểm) hoặc nút Đồng ý
  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => {
      if (isPrompt) {
        inputRef.current?.focus();
        inputRef.current?.select();
      } else if (danger) cancelRef.current?.focus();
      else okRef.current?.focus();
    }, 0);
    return () => {
      window.clearTimeout(t);
      if (returnTo && document.contains(returnTo)) returnTo.focus({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isTop) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
        return;
      }
      if (e.key === "Tab") {
        const box = boxRef.current;
        if (!box) return;
        const items = Array.from(box.querySelectorAll<HTMLElement>("input, textarea, button:not([disabled])"));
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    // capture: chặn trước các phím tắt Esc của Modal / trang phía sau
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTop, value]);

  return (
    <div className="app-dialog-layer">
      <div className="app-dialog-backdrop absolute inset-0" onClick={() => finish(false)} />
      <div
        ref={boxRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={msgId}
        className="relative w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!okDisabled) finish(true);
          }}
        >
          <div className="px-5 pt-5 pb-4 flex flex-col gap-3">
            <h2 id={titleId} className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {title}
            </h2>
            <p id={msgId} className="text-sm leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-line max-h-[50vh] overflow-y-auto">
              {req.message}
            </p>
            {isPrompt &&
              ((req.opts as PromptOptions).multiline ? (
                <textarea
                  ref={inputRef}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  placeholder={(req.opts as PromptOptions).placeholder}
                  rows={3}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              ) : (
                <input
                  ref={inputRef}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  placeholder={(req.opts as PromptOptions).placeholder}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              ))}
          </div>
          <div className="flex justify-end gap-2 px-5 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 rounded-b-xl">
            <button
              ref={cancelRef}
              type="button"
              onClick={() => finish(false)}
              className="min-h-9 px-4 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
            >
              {cancelLabel}
            </button>
            <button
              ref={okRef}
              type="submit"
              disabled={okDisabled}
              className={`app-dialog-ok min-h-9 px-4 rounded-md text-sm font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed${danger ? " is-danger" : ""}`}
            >
              {okLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Gắn một lần (layout). Hiển thị thông báo nổi và hộp thoại xác nhận / nhập liệu. */
export function AppDialogHost() {
  const s = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  useEffect(() => {
    hostCount++;
    return () => {
      hostCount--;
    };
  }, []);

  return (
    <>
      <div
        className="app-notice-stack"
        aria-live="polite"
      >
        {s.notices.map((n) => {
          const st = NOTICE_STYLE[n.tone];
          return (
            <div
              key={n.id}
              role={n.tone === "error" ? "alert" : "status"}
              className={`pointer-events-auto flex items-start gap-3 rounded-lg border bg-white dark:bg-slate-900 px-3.5 py-3 shadow-lg ${st.box}`}
            >
              <span className="shrink-0 mt-0.5">{st.icon}</span>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">{st.label}</p>
                <p className="text-sm text-slate-800 dark:text-slate-100 whitespace-pre-line break-words">{n.message}</p>
              </div>
              <button
                type="button"
                onClick={() => dismissNotice(n.id)}
                aria-label="Đóng thông báo"
                className="shrink-0 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>
      {s.dialogs.map((d, i) => (
        <DialogBox key={d.id} req={d} isTop={i === s.dialogs.length - 1} />
      ))}
    </>
  );
}
