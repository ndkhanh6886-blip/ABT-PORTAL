export type PoTrackingStage =
  | "SENT_TO_AGENT"
  | "CONSOLIDATING"
  | "ORDERED_WITH_MFR"
  | "MFR_CONFIRMED"
  | "IN_TRANSIT"
  | "CUSTOMS_CLEARANCE"
  | "READY_TO_DELIVER"
  | "DELAYED";

export interface PoTrackingHistoryEntry {
  at: string;
  by: string;
  stage: PoTrackingStage;
  mfr_po_sent_date?: string | null;
  mfr_po_code?: string | null;
  expected_date?: string | null;
  note?: string | null;
}

export interface PoTrackingStageMeta {
  key: PoTrackingStage;
  icon: string;
  label: string;
  shortLabel: string;
  badgeClass: string;
  description: string;
}

export const PO_TRACKING_STAGES: PoTrackingStageMeta[] = [
  {
    key: "SENT_TO_AGENT",
    icon: "📨",
    label: "Đã gửi Cty trung gian / NCC",
    shortLabel: "Đã gửi NCC",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700",
    description: "PO đã phát hành sang công ty trung gian / nhà phân phối, chưa xác nhận đã đặt hãng.",
  },
  {
    key: "CONSOLIDATING",
    icon: "📦",
    label: "NCC đang gom đơn (chờ đặt hãng)",
    shortLabel: "Đang gom đơn",
    badgeClass: "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700",
    description: "Công ty trung gian đang gom đơn trước khi gửi PO sang hãng — cần theo sát tránh trễ.",
  },
  {
    key: "ORDERED_WITH_MFR",
    icon: "🏭",
    label: "Đã gửi PO cho hãng / NSX",
    shortLabel: "Đã đặt hãng",
    badgeClass: "bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-700",
    description: "Công ty trung gian đã chính thức gửi đơn đặt hàng sang hãng sản xuất.",
  },
  {
    key: "MFR_CONFIRMED",
    icon: "✅",
    label: "Hãng đã xác nhận đơn & lịch giao",
    shortLabel: "Hãng xác nhận",
    badgeClass: "bg-indigo-100 text-indigo-900 border-indigo-300 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-700",
    description: "Hãng đã xác nhận đơn hàng, số lượng và lịch giao hàng dự kiến (ETA).",
  },
  {
    key: "IN_TRANSIT",
    icon: "✈️",
    label: "Hàng đang vận chuyển / về VN",
    shortLabel: "Đang vận chuyển",
    badgeClass: "bg-cyan-100 text-cyan-900 border-cyan-300 dark:bg-cyan-950/60 dark:text-cyan-300 dark:border-cyan-700",
    description: "Hãng đã xuất hàng, đang trên đường vận chuyển về Việt Nam.",
  },
  {
    key: "CUSTOMS_CLEARANCE",
    icon: "🛃",
    label: "Đang thông quan / thủ tục NK",
    shortLabel: "Đang thông quan",
    badgeClass: "bg-violet-100 text-violet-900 border-violet-300 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-700",
    description: "Hàng đã tới cảng / sân bay, đang làm thủ tục hải quan nhập khẩu.",
  },
  {
    key: "READY_TO_DELIVER",
    icon: "🚚",
    label: "Hàng đã về NCC — chuẩn bị giao kho",
    shortLabel: "Sẵn sàng giao",
    badgeClass: "bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700",
    description: "Hàng đã về kho công ty trung gian / NCC, đang sắp xếp giao về kho ABT.",
  },
  {
    key: "DELAYED",
    icon: "⚠️",
    label: "Trễ tiến độ / Hãng báo hết hàng",
    shortLabel: "Trễ tiến độ",
    badgeClass: "bg-rose-100 text-rose-900 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-700",
    description: "Đơn hàng bị trễ lịch giao, backorder hoặc cần xử lý gấp.",
  },
];

export const PO_TRACKING_STAGE_MAP: Record<string, PoTrackingStageMeta> = Object.fromEntries(
  PO_TRACKING_STAGES.map((s) => [s.key, s])
);

export function getPoTrackingMeta(stage: string | null | undefined, poStatus?: string | null): PoTrackingStageMeta | null {
  if (stage && PO_TRACKING_STAGE_MAP[stage]) return PO_TRACKING_STAGE_MAP[stage];
  if (poStatus === "ISSUED" || poStatus === "PARTIALLY_RECEIVED") {
    return PO_TRACKING_STAGE_MAP.SENT_TO_AGENT;
  }
  return null;
}
