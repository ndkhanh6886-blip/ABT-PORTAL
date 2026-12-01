import { itemIdentity } from "@/backend/services/storagePatch";
import type { AuthorizedUser } from "@/backend/services/authz";
import { isAdminUser } from "@/backend/services/authz";
import { hasPermission } from "@/backend/services/permissions";
import { sameStaffName, normalizeWorkspaceDept, dedupeWeeklyScheduleList } from "@/backend/services/workspaceTasks";

/**
 * Bảo vệ danh sách Lịch công tác & Lịch họp tuần (app_storage "unified_weekly_schedule").
 *
 * Nguyên nhân sự cố mất kế hoạch tuần (01/12/2026):
 *  - Một trình duyệt giữ bản cache SWR cũ (IndexedDB) chưa có các mục mới, nhưng `bases` trong bộ nhớ lại ở version mới hơn.
 *  - Khi hiệu ứng nền (reconcileSchedulesWithNotifications / syncApprovedBusinessTripsToWeeklySchedule / mirror localStorage)
 *    gửi PATCH cập nhật lên server, `buildStoragePatch` tạo ra `patch.deletes` chứa toàn bộ ID các lịch công tác mới thêm.
 *  - Ngưỡng chặn cũ (>= 10 mục VÀ >= 50% tổng danh sách) không chặn được khi tổng lịch toàn công ty lớn hơn 25 mục.
 *
 * Lớp bảo vệ máy chủ:
 *  1. Khi lưu có `upserts.length > 0` (thêm/sửa/đồng bộ lịch), TUYỆT ĐỐI không cho phép xóa bất kỳ lịch công tác/họp thường nào.
 *  2. Khi xóa tường minh (`upserts.length === 0`), chỉ cho phép xóa tối đa 1 mục lịch thường mỗi lần lưu.
 *  3. Chỉ Quản trị viên, Trưởng/Phó phòng, hoặc chính người tạo / người thực hiện mới được xóa mục lịch đó.
 *  4. Ghi đè toàn bộ (full-replace POST) không bao giờ được làm mất mục lịch thường đang có trên máy chủ.
 *  5. Tự động sao lưu vào `unified_weekly_schedule_archive` và ghi nhật ký xóa tường minh vào `deleted_weekly_schedules`.
 */
export const PROTECTED_WEEKLY_SCHEDULE_KEY = "unified_weekly_schedule";
export const WEEKLY_SCHEDULE_ARCHIVE_KEY = "unified_weekly_schedule_archive";
export const DELETED_WEEKLY_SCHEDULE_KEY = "deleted_weekly_schedules";
export const MAX_WEEKLY_SCHEDULE_DELETES_PER_SAVE = 1;

function isAutoTripSyncId(idKeyOrRaw: string): boolean {
  const clean = String(idKeyOrRaw || "").replace(/^id:/, "");
  return clean.startsWith("prop-trip-");
}

function canDeleteScheduleItem(item: any, me: AuthorizedUser): boolean {
  if (isAdminUser(me)) return true;
  const role = String(me.role || "").toLowerCase();
  if (
    role === "admin" ||
    role === "director" ||
    role.includes("manager") ||
    role.includes("head") ||
    role.includes("lead") ||
    hasPermission(me, "settings.view")
  ) {
    return true;
  }
  const myNames = [me.full_name, me.username].map((x) => String(x || "").trim()).filter(Boolean);
  if (!myNames.length) return false;
  const createdBy = String(item?.createdBy || "").trim();
  const actorRaw = String(item?.actor || "").trim();
  const actorList = actorRaw
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const nm of myNames) {
    if (createdBy && sameStaffName(createdBy, nm)) return true;
    if (actorList.some((a) => sameStaffName(a, nm))) return true;
  }
  return false;
}

/**
 * Lọc danh sách `patch.deletes` cho `unified_weekly_schedule`:
 * - Mục đồng bộ tự động từ đề xuất công tác (`prop-trip-*`) được phép cập nhật/gỡ khi đề xuất đổi trạng thái.
 * - Các mục lịch công tác / lịch họp thường: chỉ chủ sở hữu / quản lý / admin mới được xóa.
 */
export function filterAuthorizedWeeklyScheduleDeletes(
  current: any,
  deletes: string[],
  me: AuthorizedUser
): { allowed: string[]; rejected: number } {
  if (!Array.isArray(deletes) || deletes.length === 0) return { allowed: [], rejected: 0 };
  const currentArr: any[] = Array.isArray(current) ? current : [];
  const byId = new Map<string, any>();
  for (const item of currentArr) {
    const id = itemIdentity(item);
    if (id !== null) byId.set(String(id), item);
  }
  const allowed: string[] = [];
  let rejected = 0;
  for (const delKey of deletes) {
    const k = String(delKey);
    if (isAutoTripSyncId(k)) {
      allowed.push(k);
      continue;
    }
    const existing = byId.get(k);
    if (!existing) continue;
    if (canDeleteScheduleItem(existing, me)) {
      allowed.push(k);
    } else {
      rejected += 1;
    }
  }
  return { allowed, rejected };
}

/**
 * Chặn xóa ngầm định các mục lịch thường khi PATCH có `upserts` (thêm/sửa/đồng bộ) hoặc xóa > 1 mục lịch thường cùng lúc.
 * Trả về số lượng mục lịch thường đã được giữ lại an toàn.
 */
export function limitWeeklyScheduleDeletes(
  patch: { upserts?: any[]; deletes?: string[] },
  upsertOnly = false
): number {
  const dels = Array.isArray(patch.deletes) ? patch.deletes : [];
  if (dels.length === 0) return 0;

  const tripDels = dels.filter((d) => isAutoTripSyncId(d));
  const manualDels = dels.filter((d) => !isAutoTripSyncId(d));
  if (manualDels.length === 0) return 0;

  const ups = Array.isArray(patch.upserts) ? patch.upserts : [];
  if (upsertOnly || ups.length > 0 || manualDels.length > MAX_WEEKLY_SCHEDULE_DELETES_PER_SAVE) {
    patch.deletes = tripDels;
    return manualDels.length;
  }
  return 0;
}

/** Ghi đè toàn bộ (full-replace): giữ lại toàn bộ mục lịch thường đang có trên máy chủ mà danh sách gửi lên bị thiếu. */
export function keepMissingWeeklySchedules(current: any, incoming: any[]): { list: any[]; kept: number } {
  if (!Array.isArray(current) || current.length === 0) return { list: incoming, kept: 0 };
  const incomingIds = new Set(incoming.map((s) => itemIdentity(s)).filter(Boolean) as string[]);
  const missing = current.filter((s: any) => {
    const id = itemIdentity(s);
    if (!id || incomingIds.has(id)) return false;
    return !isAutoTripSyncId(id);
  });
  return { list: missing.length ? [...incoming, ...missing] : incoming, kept: missing.length };
}

/** Hợp nhất danh sách hiện hành vào bản sao lưu dài hạn `unified_weekly_schedule_archive`. */
export function mergeWeeklySchedulesIntoArchive(
  archive: any,
  liveList: any[],
  deletedLog: any
): any[] {
  const delIds = new Set<string>(
    (Array.isArray(deletedLog) ? deletedLog : [])
      .map((d: any) => String(typeof d === "string" ? d : d?.id || ""))
      .filter(Boolean)
  );
  const byId = new Map<string, any>();
  for (const item of Array.isArray(archive) ? archive : []) {
    const id = itemIdentity(item);
    if (id && !delIds.has(String(id))) byId.set(String(id), item);
  }
  for (const item of Array.isArray(liveList) ? liveList : []) {
    const id = itemIdentity(item);
    if (id) byId.set(String(id), item);
  }
  const merged = Array.from(byId.values());
  // Giữ tối đa 2500 bản ghi mới nhất trong kho lưu trữ để không phình dung lượng DB
  if (merged.length > 2500) {
    merged.sort((a, b) => String(b?.date || "").localeCompare(String(a?.date || "")));
    return merged.slice(0, 2500);
  }
  return merged;
}

function getDayNameFromIso(isoStr: string): string {
  const idx = (new Date(isoStr + "T00:00:00").getDay() + 6) % 7;
  return ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ nhật"][idx] || "Thứ 2";
}

function parseDdMmToIso(dd: string, mm: string, refIso: string): string {
  const refDate = refIso ? new Date(refIso) : new Date();
  const refYear = Number.isNaN(refDate.getTime()) ? new Date().getFullYear() : refDate.getFullYear();
  const refMonth = Number.isNaN(refDate.getTime()) ? new Date().getMonth() + 1 : refDate.getMonth() + 1;
  const mNum = Number(mm);
  let year = refYear;
  if (refMonth === 12 && mNum === 1) year = refYear + 1;
  else if (refMonth === 1 && mNum === 12) year = refYear - 1;
  return `${year}-${String(mNum).padStart(2, "0")}-${String(Number(dd)).padStart(2, "0")}`;
}

/**
 * Khôi phục tự động một lần các lịch công tác tuần bị xóa nhầm do lỗi cache cũ
 * từ nhật ký thông báo `tbr_activity_notifications` ("Lịch Công Tác / Điều Phối Tuần Mới").
 * Chỉ khôi phục các mục của nhân sự có >= 3 lịch bị mất trắng trong 72h gần nhất và KHÔNG nằm trong `deleted_weekly_schedules`.
 */
export function recoverWipedWeeklySchedulesFromNotifications(
  currentList: any[],
  activityNotifications: any,
  deletedLog: any
): { list: any[]; recoveredCount: number } {
  const baseList = Array.isArray(currentList) ? [...currentList] : [];
  if (!Array.isArray(activityNotifications) || activityNotifications.length === 0) {
    return { list: baseList, recoveredCount: 0 };
  }

  const deletedSigs = new Set<string>(
    (Array.isArray(deletedLog) ? deletedLog : [])
      .map((d: any) => String(d?.sig || "").trim().toLowerCase())
      .filter(Boolean)
  );

  const nowMs = Date.now();
  const MAX_AGE_MS = 72 * 60 * 60 * 1000; // 72 giờ gần nhất
  const candidatesByActor = new Map<string, any[]>();

  // Định dạng tin nhắn:
  // `<Actor> đã lên lịch "<Title>" vào Thứ 3 01/12 (08:00 - 08:30) tại <Location>.`
  const MSG_RE = /^(.+?)\s+đã lên lịch\s+"(.+?)"(?:\s*\(\+\d+\s*mục khác\))?\s+vào\s+(?:Thứ\s*\d|Chủ nhật)?\s*(\d{2})\/(\d{2})(?:\/(\d{4}))?\s*\(([^)]+)\)\s+tại\s+(.+?)\.?$/i;

  for (const n of activityNotifications) {
    if (!n || typeof n !== "object") continue;
    const title = String(n.title || "").trim();
    if (!/lịch công tác\s*\/\s*điều phối tuần mới/i.test(title)) continue;
    const createdAt = n.createdAt ? new Date(n.createdAt).getTime() : 0;
    if (!createdAt || Number.isNaN(createdAt) || nowMs - createdAt > MAX_AGE_MS) continue;

    const msg = String(n.message || "").trim();
    const m = MSG_RE.exec(msg);
    if (!m) continue;

    const actorName = String(n?.sender?.name || m[1] || "").trim();
    const itemTitle = m[2].trim();
    const dd = m[3];
    const mm = m[4];
    const yyyy = m[5];
    const timeStr = m[6].trim();
    const location = m[7].trim();
    if (!actorName || !itemTitle) continue;

    const isoDate = yyyy ? `${yyyy}-${mm}-${dd}` : parseDdMmToIso(dd, mm, String(n.createdAt || ""));
    const sig = `${isoDate}|${timeStr}|${actorName.toLowerCase()}|${itemTitle.toLowerCase()}|${location.toLowerCase()}`;
    if (deletedSigs.has(sig)) continue;

    const alreadyInLive = baseList.some(
      (s: any) =>
        s &&
        String(s.date || "").slice(0, 10) === isoDate &&
        sameStaffName(String(s.actor || ""), actorName) &&
        String(s.title || "").trim().toLowerCase() === itemTitle.toLowerCase()
    );
    if (alreadyInLive) continue;

    const actorKey = actorName.toLowerCase();
    const arr = candidatesByActor.get(actorKey) || [];
    const category = normalizeWorkspaceDept(String(n.targetDept || "Nghiên Cứu R&D"));
    arr.push({
      id: `sch-rec-${Math.abs(createdAt)}-${arr.length}`,
      day: getDayNameFromIso(isoDate),
      date: isoDate,
      endDate: isoDate,
      time: timeStr,
      category,
      title: itemTitle,
      actor: actorName,
      coActors: [],
      createdBy: actorName,
      location,
      linkedTaskCodes: [],
      eventType: "WORK",
      isPublic: false,
      recoveredFromNotification: true,
    });
    candidatesByActor.set(actorKey, arr);
  }

  let recoveredCount = 0;
  for (const [, items] of candidatesByActor) {
    // Chỉ khôi phục tự động khi phát hiện >= 3 lịch công tác của cùng 1 nhân sự bị mất trắng đồng loạt
    if (items.length < 3) continue;
    baseList.push(...items);
    recoveredCount += items.length;
  }

  if (recoveredCount === 0) return { list: baseList, recoveredCount: 0 };
  return { list: dedupeWeeklyScheduleList(baseList), recoveredCount };
}
