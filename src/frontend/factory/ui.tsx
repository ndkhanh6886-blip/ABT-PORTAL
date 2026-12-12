"use client";

import React from "react";

/** Small shared building blocks so every factory screen looks the same. */

/** `hint`: explanatory text behind an ⓘ button next to the title, instead of a paragraph in the card body. */
export function Card({ title, hint, actions, children }: { title?: React.ReactNode; hint?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-surface shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-line/70">
          <h2 className="flex items-center gap-1.5 text-[13px] font-bold tracking-tight text-fg">
            {title}
            {hint && <InfoHint text={hint} />}
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">{actions}</div>
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

const TERM_TOOLTIPS: Record<string, string> = {
  EBR: "EBR (Electronic Batch Record): Hồ sơ lô sản xuất điện tử ghi nhận từng bước thao tác",
  BOM: "BOM (Bill of Materials): Định mức nguyên vật liệu & cấu trúc đóng gói của sản phẩm",
  ROUTING: "Routing: Quy trình các bước công đoạn sản xuất chuẩn",
  PO: "PO (Purchase / Production Order): Đơn đặt hàng / Lệnh sản xuất",
  FEFO: "FEFO (First Expired, First Out): Quy tắc ưu tiên xuất kho lô hết hạn trước",
  IFU: "IFU (Instructions For Use): Tờ hướng dẫn sử dụng đi kèm trong hộp sản phẩm",
  COA: "COA (Certificate of Analysis): Giấy chứng nhận phân tích chất lượng xuất xưởng",
  IPQC: "IPQC (In-Process Quality Control): Kiểm soát chất lượng bán thành phẩm xen kẽ giữa các công đoạn",
  IQC: "IQC (Incoming Quality Control): Kiểm tra chất lượng nguyên vật liệu đầu vào",
  FQC: "FQC (Final Quality Control): Kiểm định chất lượng thành phẩm trước xuất xưởng",
  QC: "QC (Quality Control): Kiểm soát chất lượng",
  QA: "QA (Quality Assurance): Đảm bảo chất lượng",
  NCR: "NCR (Non-Conformance Report): Báo cáo sự không phù hợp / Sản phẩm lỗi",
  CAPA: "CAPA (Corrective and Preventive Action): Hành động khắc phục và phòng ngừa",
  LINE_CLEARANCE: "Line Clearance: Kiểm tra dọn sạch dây chuyền, khử trùng UV và hủy nhãn lô cũ trước khi chạy lô mới",
  REWORK: "Rework: Lệnh làm lại / Thay thế hộp thành phần bị lỗi",
  ALIQUOT: "Aliquot: Chia lẻ hóa chất vào từng ống thành phần theo định lượng",
  CLONE: "Clone: Nhân bản toàn bộ dữ liệu sang phiên bản mới",
  DRAFT: "DRAFT: Bản nháp (đang soạn thảo, chưa áp dụng sản xuất)",
  EFFECTIVE: "EFFECTIVE: Đang có hiệu lực chính thức để áp dụng sản xuất",
  OBSOLETE: "OBSOLETE: Đã ngừng hiệu lực / Lỗi thời",
  UDI: "UDI (Unique Device Identifier): Mã định danh thiết bị y tế duy nhất theo chuẩn quốc tế",
  GMP: "GMP (Good Manufacturing Practice): Thực hành sản xuất tốt",
  RMA: "RMA (Return Merchandise Authorization): Tiếp nhận bảo hành / sửa chữa thiết bị khách hàng gửi về",
  PR: "PR (Purchase Requisition): Phiếu đề nghị mua hàng vật tư thiếu",
};

function extractTextFromNode(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractTextFromNode).join(" ");
  if (React.isValidElement(node)) {
    return extractTextFromNode((node.props as { children?: React.ReactNode }).children);
  }
  return "";
}

function buildAutoVietnameseTooltip(text: string): string | undefined {
  const upper = text.toUpperCase();
  const matched: string[] = [];
  if (upper.includes("LINE CLEARANCE")) matched.push(TERM_TOOLTIPS.LINE_CLEARANCE);
  for (const [k, desc] of Object.entries(TERM_TOOLTIPS)) {
    if (k === "LINE_CLEARANCE") continue;
    const regex = new RegExp(`\\b${k}\\b`, "i");
    if (regex.test(text)) matched.push(desc);
  }
  // Chỉ giải thích thuật ngữ viết tắt; không lặp lại nhãn nút thành tooltip
  return matched.length > 0 ? matched.join(" · ") : undefined;
}

export function Button({
  variant = "primary",
  className = "",
  title,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "secondary" | "danger" }) {
  const styles =
    variant === "primary"
      ? "bg-sky-600 hover:bg-sky-700 text-white border border-sky-700/30 shadow-xs disabled:bg-slate-200 disabled:text-slate-500 disabled:border-slate-300"
      : variant === "danger"
        ? "bg-rose-600 hover:bg-rose-700 text-white border border-rose-700/30 shadow-xs disabled:bg-slate-200 disabled:text-slate-500 disabled:border-slate-300"
        : variant === "secondary"
          ? "border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200 hover:bg-sky-100 dark:hover:bg-sky-900/60 disabled:opacity-50"
          : "border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50";
  const text = extractTextFromNode(children).trim();
  const computedTitle = title || buildAutoVietnameseTooltip(text);
  return (
    <button
      {...props}
      title={computedTitle}
      aria-label={props["aria-label"] ?? (!text && title ? title : undefined)}
      className={`px-2.5 py-1 rounded-lg text-xs font-semibold leading-tight inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors cursor-pointer disabled:cursor-not-allowed ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-semibold text-fg/80">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-muted">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "factory-input-width min-h-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500";

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
      {error instanceof Error ? error.message : String(error)}
    </div>
  );
}

export function Empty({ children, text }: { children?: React.ReactNode; text?: string }) {
  return <div className="py-10 text-center text-sm text-muted">{children ?? text}</div>;
}

export function Table({ head, children }: { head: React.ReactNode[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto -mx-4 px-4">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-muted border-b border-line bg-surface-subtle/60">
            {head.map((h, i) => (
              <th key={i} className="py-2.5 px-2.5 first:pl-3 last:pr-3 text-[11px] font-semibold tracking-tight whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line/70 text-fg/90">{children}</tbody>
      </table>
    </div>
  );
}

/**
 * Semantic tone of each status. Colours live in globals.css (`.status-badge.tone-*`), not in Tailwind classes:
 * the `orange-*`/`indigo-*` scales are remapped to the brand blue there, which made "Tạm giữ" and
 * "Chờ QA duyệt xuất xưởng" look the same as "Đang thực hiện".
 */
export type StatusTone = "success" | "info" | "pending" | "review" | "hold" | "danger" | "neutral";
export const STATUS_TONE: Record<string, StatusTone> = {
  RELEASED: "success",
  EFFECTIVE: "success",
  COMPLETED: "success",
  DONE: "success",
  PASSED: "success",
  CONFIRMED: "info",
  IN_PROGRESS: "info",
  DRAFT: "pending",
  PENDING: "pending",
  AWAITING_CHECK: "pending",
  WAITING_QC: "review",
  PENDING_QC: "review",
  IN_REVIEW: "review",
  PENDING_RELEASE: "review",
  QUARANTINE: "hold",
  ON_HOLD: "hold",
  REJECTED: "danger",
  FAILED: "danger",
  EXPIRED: "neutral",
  OBSOLETE: "neutral",
  CANCELLED: "neutral",
  SKIPPED: "neutral",
};
export const LOT_STATUS_LABEL: Record<string, string> = {
  QUARANTINE: "Biệt trữ",
  PENDING_QC: "Chờ kiểm định QC",
  RELEASED: "Đã giải phóng (Đạt)",
  ON_HOLD: "Tạm giữ (Hold)",
  REJECTED: "Không đạt (Loại bỏ)",
  EXPIRED: "Hết hạn",
  DRAFT: "Bản nháp",
  IN_REVIEW: "Chờ thẩm định",
  EFFECTIVE: "Đang hiệu lực",
  OBSOLETE: "Hết hiệu lực",
  CONFIRMED: "Đã xác nhận",
  IN_PROGRESS: "Đang thực hiện",
  PENDING: "Chờ thực hiện",
  AWAITING_CHECK: "Chờ ký kiểm tra chéo",
  WAITING_QC: "Chờ QC xác nhận thông qua",
  PASSED: "QC đã thông qua",
  PENDING_RELEASE: "Chờ QA duyệt xuất xưởng",
  COMPLETED: "Đã hoàn thành",
  DONE: "Đã hoàn tất",
  FAILED: "Báo lỗi / Không đạt",
  SKIPPED: "Đã bỏ qua",
  CANCELLED: "Đã hủy",
};

export function StatusBadge({ status, label, tone }: { status: string; label?: string; tone?: StatusTone }) {
  const vnLabel = label ?? LOT_STATUS_LABEL[status] ?? status;
  return (
    <span title={`Trạng thái: ${vnLabel} (Mã gốc: ${status})`} className={`status-badge tone-${tone ?? STATUS_TONE[status] ?? "neutral"}`}>
      {vnLabel}
    </span>
  );
}

/**
 * Props cho lớp nền (backdrop) của modal: chỉ đóng khi người dùng nhấn VÀ nhả chuột ngay trên nền.
 * Nếu chỉ dùng `onClick`, thao tác bấm-kéo chọn chữ trong một ô nhập rồi nhả chuột ra ngoài khung
 * cũng sinh `click` trên nền (phần tử cha chung gần nhất) → modal tự đóng, mất số đang sửa.
 */
export function useBackdropClose(onClose: () => void) {
  const pressedOnBackdrop = React.useRef(false);
  return {
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => {
      pressedOnBackdrop.current = e.target === e.currentTarget;
    },
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      const startedHere = pressedOnBackdrop.current;
      pressedOnBackdrop.current = false;
      if (startedHere && e.target === e.currentTarget) onClose();
    },
  };
}

export function DetailModal({
  onClose,
  maxWidth = "max-w-6xl",
  children,
}: {
  onClose: () => void;
  maxWidth?: string;
  children: React.ReactNode;
}) {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const backdrop = useBackdropClose(onClose);

  // Slide-over panel from the right (list stays visible on the left) instead of a centered modal.
  return (
    // Inline colour: the light-mode overrides in globals.css repaint bg-slate-950/* classes white.
    <div className="fixed inset-0 z-50 flex justify-end" style={{ backgroundColor: "rgba(2, 6, 23, 0.32)" }} {...backdrop}>
      <div
        role="dialog"
        aria-modal="true"
        className={`abt-v2-drawer h-full w-full ${maxWidth} overflow-y-auto bg-canvas border-l border-line shadow-2xl p-3 sm:p-4`}
      >
        {children}
      </div>
    </div>
  );
}

export function usePagination<T>(items: T[], pageSize = 15, resetDeps: readonly unknown[] = []) {
  const [page, setPage] = React.useState(1);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    setPage(1);
  }, resetDeps);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const paged = React.useMemo(
    () => items.slice((safePage - 1) * pageSize, safePage * pageSize),
    [items, safePage, pageSize]
  );
  return { page: safePage, pageSize, total, paged, setPage };
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between pt-3 text-xs text-muted">
      <span>{total.toLocaleString("vi-VN")} dòng</span>
      <div className="flex items-center gap-2">
        <Button variant="ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Trước
        </Button>
        <span>
          {page}/{pages}
        </span>
        <Button variant="ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Sau
        </Button>
      </div>
    </div>
  );
}

/* ==========================================================================
   ABT 2.0 SHARED LAYOUT PRIMITIVES (SubTabBar, PageHeader, KpiStrip, InfoHint)
   ========================================================================== */

export interface SubTabItem<K extends string = string> {
  key: K;
  label: string;
  icon?: React.ElementType;
  badge?: number | string | null;
  show?: boolean;
}

/** Sleek underline tab strip (Linear / Base.vn style) replacing chunky bordered pill containers. */
export function SubTabBar<K extends string>({
  items,
  active,
  onChange,
  rightSlot,
}: {
  items: SubTabItem<K>[];
  active: K;
  onChange: (key: K) => void;
  rightSlot?: React.ReactNode;
}) {
  const visible = items.filter((i) => i.show !== false);
  return (
    <div className="abt-v2-subtabs flex-wrap">
      <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar">
        {visible.map((t) => {
          const Icon = t.icon;
          const isAct = active === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={isAct}
              onClick={() => onChange(t.key)}
              className={`abt-v2-subtab ${isAct ? "is-active" : ""}`}
            >
              {Icon && <Icon className="w-3.5 h-3.5 shrink-0" />}
              <span>{t.label}</span>
              {t.badge !== undefined && t.badge !== null && t.badge !== "" && (
                <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-slate-100 dark:bg-slate-800 text-[10px] font-mono font-bold text-slate-600 dark:text-slate-300">
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {rightSlot && <div className="flex items-center gap-1.5 pb-1.5 shrink-0">{rightSlot}</div>}
    </div>
  );
}

/** Compact ⓘ info hint popover so multi-line instructions don't clutter the page chrome. */
export function InfoHint({ text }: { text: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <span className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onBlur={() => setTimeout(() => setOpen(false), 180)}
        title={text}
        aria-label="Hướng dẫn nhanh"
        className="w-5 h-5 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-sky-600 text-[11px] font-bold inline-flex items-center justify-center cursor-pointer"
      >
        i
      </button>
      {open && (
        <span className="absolute left-0 top-7 z-40 w-80 max-w-[85vw] p-3 rounded-xl border border-line bg-surface shadow-xl text-xs font-normal text-fg/80 leading-relaxed whitespace-normal">
          {text}
        </span>
      )}
    </span>
  );
}

export interface KpiStripItem {
  key: string;
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: "neutral" | "info" | "success" | "warning" | "danger";
  active?: boolean;
  onClick?: () => void;
}

const KPI_DOT: Record<NonNullable<KpiStripItem["tone"]>, string> = {
  neutral: "bg-slate-400",
  info: "bg-sky-500",
  success: "bg-emerald-500",
  warning: "bg-amber-500",
  danger: "bg-rose-500",
};

/** Compact 1-row flat KPI summary strip replacing tall multi-colored KPI card walls. */
export function KpiStrip({ items }: { items: KpiStripItem[] }) {
  const gridCls =
    items.length <= 2
      ? "grid-cols-2"
      : items.length === 3
        ? "grid-cols-1 sm:grid-cols-3"
        : "grid-cols-2 lg:grid-cols-4";
  return (
    <div className={`abt-v2-kpi-strip grid ${gridCls} divide-y sm:divide-y-0 sm:divide-x divide-line`}>
      {items.map((it) => {
        const Tag = it.onClick ? "button" : "div";
        return (
          <Tag
            key={it.key}
            {...(it.onClick ? { type: "button" as const, onClick: it.onClick } : {})}
            className={`abt-v2-kpi-cell px-4 py-2.5 text-left ${it.onClick ? "cursor-pointer" : ""} ${it.active ? "is-active" : ""}`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-muted truncate">{it.label}</span>
              <span className={`w-2 h-2 rounded-full shrink-0 ${KPI_DOT[it.tone ?? "neutral"]}`} />
            </div>
            <div className="text-lg font-bold font-mono text-fg mt-0.5 leading-tight">
              {it.value}
            </div>
            {it.sub && <div className="text-[11px] text-muted truncate mt-0.5">{it.sub}</div>}
          </Tag>
        );
      })}
    </div>
  );
}

/** Clean 1-row page header with concise title, optional 1-line subtitle, info popover, and right-aligned actions. */
export function PageHeader({
  title,
  subtitle,
  infoHint,
  actions,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  infoHint?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h1 className="text-base sm:text-lg font-bold tracking-tight text-fg truncate">
            {title}
          </h1>
          {infoHint && <InfoHint text={infoHint} />}
        </div>
        {subtitle && <p className="text-xs text-muted mt-0.5 truncate">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}
