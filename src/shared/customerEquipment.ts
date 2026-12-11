/** Application › Bảo trì & Dịch vụ KH: thiết bị gom theo khách hàng và đợt lắp đặt / bảo trì nhiều máy. */

export interface CustomerDeviceLike {
  id: string;
  hospitalName: string;
  status: string;
  nextMaintenanceDate: string;
}

/** Tên khách hàng được gõ tay ở nhiều phiếu: khác hoa thường, khoảng trắng vẫn là một khách. */
export const customerKey = (name: unknown): string => String(name ?? "").normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

/** "5/12/2026" (vi-VN) hoặc "2026-12-05" → "2026-12-05"; không đọc được → null. */
export function toIsoDate(v: unknown): string | null {
  const s = String(v ?? "").trim();
  let y: number, m: number, d: number;
  const vi = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (vi) [d, m, y] = [Number(vi[1]), Number(vi[2]), Number(vi[3])];
  else if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}

export const isoToVi = (iso: string): string => iso.split("-").map(Number).reverse().join("/");

/** Cộng tháng, giữ trong tháng đích (31/8 + 6 tháng = 28/2). */
export function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

export type MaintenanceState = "OVERDUE" | "SOON" | "OK" | "UNKNOWN";

/** Quá hạn / đến hạn trong 30 ngày, theo ngày bảo trì tiếp theo. */
export function maintenanceState(next: unknown, todayIso: string): MaintenanceState {
  const iso = toIsoDate(next);
  if (!iso) return "UNKNOWN";
  const days = (Date.parse(iso) - Date.parse(todayIso)) / 86_400_000;
  return days < 0 ? "OVERDUE" : days <= 30 ? "SOON" : "OK";
}

export interface CustomerGroup<D, R> {
  key: string;
  name: string;
  devices: D[];
  /** phiếu / đợt của khách này */
  records: R[];
}

/** Mỗi khách hàng một nhóm, kể cả khách chỉ có phiếu mà chưa có máy trong danh bạ. Xếp theo tên. */
export function groupByCustomer<D extends { hospitalName: string }, R extends { hospitalName: string }>(devices: D[], records: R[]): CustomerGroup<D, R>[] {
  const map = new Map<string, CustomerGroup<D, R>>();
  const of = (name: string) => {
    const key = customerKey(name);
    let g = map.get(key);
    if (!g) map.set(key, (g = { key, name: key ? String(name).trim().replace(/\s+/g, " ") : "Chưa ghi khách hàng", devices: [], records: [] }));
    return g;
  };
  for (const d of devices) of(d.hospitalName).devices.push(d);
  for (const r of records) of(r.hospitalName).records.push(r);
  return [...map.values()].sort((a, b) => Number(!a.key) - Number(!b.key) || a.name.localeCompare(b.name, "vi"));
}

export interface VisitAttachment {
  name: string;
  url: string;
  size?: number;
  type?: string;
  uploadedAt: string;
  /** Hồ sơ của riêng một máy; bỏ trống = hồ sơ chung của cả đợt. */
  deviceId?: string | null;
}

export interface VisitMachine {
  deviceId: string;
  deviceName: string;
  model: string;
  serialNumber: string;
  result: "PENDING" | "OK" | "FAILED";
  note?: string;
}

/** Một đợt làm việc tại khách hàng: nhiều máy, một bộ hồ sơ. */
export interface ServiceVisit {
  id: string;
  code: string;
  type: "LAP_DAT" | "BAO_TRI" | "HIEU_CHUAN" | "SUA_CHUA";
  title: string;
  hospitalName: string;
  scheduledDate: string;
  assignedEngineer: string;
  notes?: string;
  machines: VisitMachine[];
  attachments: VisitAttachment[];
  status: "OPEN" | "DONE";
  createdBy?: string;
  completedDate?: string;
  completedBy?: string;
}

export const VISIT_TYPE: Record<ServiceVisit["type"], string> = {
  LAP_DAT: "Lắp đặt – bàn giao",
  BAO_TRI: "Bảo trì định kỳ",
  HIEU_CHUAN: "Hiệu chuẩn – kiểm định",
  SUA_CHUA: "Sửa chữa",
};

/**
 * Danh bạ máy sau khi một đợt hoàn thành. Máy đạt: hoạt động tốt; nếu là lắp đặt / bảo trì thì tính lại lịch bảo trì.
 * Máy chưa đạt: đang có sự cố, giữ nguyên lịch. Máy đã xóa khỏi danh bạ thì bỏ qua.
 */
export function devicesAfterVisit<D extends { id: string; status: string; maintenanceIntervalMonths: number; lastMaintenanceDate: string; nextMaintenanceDate: string }>(
  devices: D[],
  visit: ServiceVisit,
  doneIso: string
): D[] {
  const by = new Map(visit.machines.map((m) => [m.deviceId, m]));
  return devices.map((d) => {
    const m = by.get(d.id);
    if (!m || m.result === "PENDING") return d;
    if (m.result === "FAILED") return { ...d, status: "DANG_CO_SU_CO" };
    if (visit.type !== "LAP_DAT" && visit.type !== "BAO_TRI") return { ...d, status: "HOAT_DONG_TOT" };
    return {
      ...d,
      status: "HOAT_DONG_TOT",
      lastMaintenanceDate: isoToVi(doneIso),
      nextMaintenanceDate: isoToVi(addMonthsIso(doneIso, Number(d.maintenanceIntervalMonths) || 6)),
    };
  });
}
