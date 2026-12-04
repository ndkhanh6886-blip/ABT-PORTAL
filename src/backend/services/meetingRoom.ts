import { sameStaffName } from "@/backend/services/workspaceTasks";

/**
 * Phòng họp (màn hình toàn màn hình của một lịch họp trong "unified_weekly_schedule").
 *
 * Dữ liệu riêng của từng cuộc họp (xác nhận tham dự, trao đổi, tài liệu trước họp, biên bản, việc cần làm)
 * lưu ở bảng `meeting_rooms` — không nằm trong app_storage vì `/api/storage?all=true` trả mọi khóa
 * cho mọi nhân viên đã đăng nhập, còn phòng họp chỉ thành viên cuộc họp (và Quản trị viên) được xem.
 *
 * File này chỉ chứa logic thuần (không truy cập DB) để kiểm thử được.
 */

export type RoomAttachment = { name: string; url: string; size?: number; type?: string; sha256?: string };

export type RsvpStatus = "ATTEND" | "ABSENT";
export type RoomRsvp = { name: string; status: RsvpStatus; note?: string; at: string };
export type RoomMessage = { id: string; sender: string; text: string; attachments: RoomAttachment[]; at: string };
export type RoomDocument = RoomAttachment & {
  id: string;
  uploadedBy: string;
  department?: string;
  note?: string;
  at: string;
};
export type RoomActionItem = {
  id: string;
  content: string;
  owner: string;
  due?: string;
  done: boolean;
  createdBy: string;
  at: string;
  doneAt?: string;
};
export type RoomMinutes = {
  conclusion: string;
  files: (RoomAttachment & { uploadedBy: string; at: string })[];
  updatedBy?: string;
  updatedAt?: string;
};
export type MeetingRoomData = {
  secretary: string;
  rsvp: RoomRsvp[];
  messages: RoomMessage[];
  documents: RoomDocument[];
  minutes: RoomMinutes;
  actionItems: RoomActionItem[];
};

/** Quyền của người đang xem: admin & chủ trì/thư ký/người tạo lịch quản lý biên bản, thành viên chỉ trao đổi & gửi tài liệu. */
export type MeetingRoomRole = "manager" | "member" | null;

export type MeetingActor = { name: string; aliases: string[]; isAdmin: boolean; department?: string };

export const MAX_ROOM_MESSAGES = 2000;
export const MAX_ROOM_DOCUMENTS = 300;
export const MAX_ROOM_ACTION_ITEMS = 200;
export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_CONCLUSION_LENGTH = 50000;
export const MAX_FILES_PER_ACTION = 10;

function roomError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export function emptyMeetingRoom(): MeetingRoomData {
  return { secretary: "", rsvp: [], messages: [], documents: [], minutes: { conclusion: "", files: [] }, actionItems: [] };
}

/** Đọc dữ liệu cũ / thiếu trường thành cấu trúc đầy đủ. */
export function normalizeMeetingRoom(raw: any): MeetingRoomData {
  const r = raw && typeof raw === "object" ? raw : {};
  const arr = (v: any) => (Array.isArray(v) ? v : []);
  const minutes = r.minutes && typeof r.minutes === "object" ? r.minutes : {};
  return {
    secretary: String(r.secretary || ""),
    rsvp: arr(r.rsvp),
    messages: arr(r.messages),
    documents: arr(r.documents),
    minutes: {
      conclusion: String(minutes.conclusion || ""),
      files: arr(minutes.files),
      updatedBy: minutes.updatedBy,
      updatedAt: minutes.updatedAt,
    },
    actionItems: arr(r.actionItems),
  };
}

export function splitNames(raw: any): string[] {
  return String(raw || "")
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Lịch có phải cuộc họp (không phải kế hoạch đồng bộ từ phân hệ Kỹ thuật / lịch công tác)? */
export function isMeetingEvent(ev: any): boolean {
  if (!ev || typeof ev !== "object" || ev.isHubWeeklyPlan) return false;
  return ev.eventType === "MEETING" || String(ev.title || "").toLowerCase().includes("họp");
}

/** Chủ trì = người đầu tiên trong `actor`; thành viên = actor + coActors (không trùng tên). */
export function meetingParticipants(ev: any): { host: string; attendees: string[] } {
  const actors = splitNames(ev?.actor);
  const co = Array.isArray(ev?.coActors) ? ev.coActors.map((s: any) => String(s || "").trim()).filter(Boolean) : [];
  const attendees: string[] = [];
  for (const n of [...actors, ...co]) {
    if (!attendees.some((a) => sameStaffName(a, n))) attendees.push(n);
  }
  return { host: actors[0] || "", attendees };
}

function isPerson(actor: MeetingActor, name: string): boolean {
  if (!name) return false;
  return actor.aliases.some((a) => sameStaffName(a, name));
}

export function meetingRoomRole(actor: MeetingActor, ev: any, room: MeetingRoomData): MeetingRoomRole {
  const { host, attendees } = meetingParticipants(ev);
  if (actor.isAdmin) return "manager";
  if (isPerson(actor, host) || isPerson(actor, room.secretary) || isPerson(actor, String(ev?.createdBy || ""))) return "manager";
  if (attendees.some((a) => isPerson(actor, a))) return "member";
  return null;
}

/** Chỉ nhận file đã tải lên máy chủ qua /api/upload (không nhận data:, link ngoài). */
export function sanitizeAttachments(raw: any): RoomAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: RoomAttachment[] = [];
  for (const a of raw.slice(0, MAX_FILES_PER_ACTION)) {
    if (!a || typeof a !== "object") continue;
    const url = String(a.url || "");
    if (!url.startsWith("/api/upload?file=")) continue;
    const name = String(a.name || "").trim().slice(0, 255) || "tep-dinh-kem";
    const att: RoomAttachment = { name, url: url.slice(0, 1000) };
    if (Number.isFinite(Number(a.size)) && Number(a.size) > 0) att.size = Number(a.size);
    if (a.type) att.type = String(a.type).slice(0, 120);
    if (a.sha256) att.sha256 = String(a.sha256).replace(/[^a-f0-9]/gi, "").slice(0, 64);
    out.push(att);
  }
  return out;
}

export type MeetingRoomAction =
  | { action: "rsvp"; status: RsvpStatus; note?: string }
  | { action: "message"; text?: string; attachments?: any[] }
  | { action: "add_documents"; files: any[]; note?: string }
  | { action: "remove_document"; docId: string }
  | { action: "save_minutes"; conclusion: string }
  | { action: "add_minutes_files"; files: any[] }
  | { action: "remove_minutes_file"; url: string }
  | { action: "set_secretary"; name: string }
  | { action: "add_action_item"; content: string; owner: string; due?: string }
  | { action: "toggle_action_item"; itemId: string; done: boolean }
  | { action: "remove_action_item"; itemId: string };

/** Kết quả áp dụng: dữ liệu mới + ai cần được thông báo (để trình duyệt gửi chuông qua notifyActivity). */
export type ApplyResult = { room: MeetingRoomData; notice?: { title: string; message: string } };

let idSeq = 0;
function newId(prefix: string, nowIso: string): string {
  idSeq = (idSeq + 1) % 1_000_000;
  return `${prefix}-${Date.parse(nowIso) || Date.now()}-${idSeq}-${Math.random().toString(36).slice(2, 7)}`;
}

export function applyMeetingRoomAction(
  room: MeetingRoomData,
  body: any,
  actor: MeetingActor,
  ev: any,
  nowIso: string = new Date().toISOString()
): ApplyResult {
  const role = meetingRoomRole(actor, ev, room);
  if (!role) throw roomError(403, "Bạn không phải thành viên của cuộc họp này.");
  const isManager = role === "manager";
  const requireManager = () => {
    if (!isManager) throw roomError(403, "Chỉ Chủ trì, Thư ký cuộc họp hoặc Quản trị viên được thực hiện thao tác này.");
  };
  const next: MeetingRoomData = normalizeMeetingRoom(JSON.parse(JSON.stringify(room)));
  const title = String(ev?.title || "Cuộc họp");
  const action = String(body?.action || "");

  switch (action) {
    case "rsvp": {
      const { attendees } = meetingParticipants(ev);
      const myName = attendees.find((a) => isPerson(actor, a));
      if (!myName) throw roomError(403, "Chỉ thành viên trong danh sách mời mới xác nhận tham dự.");
      const status = body.status === "ABSENT" ? "ABSENT" : body.status === "ATTEND" ? "ATTEND" : null;
      if (!status) throw roomError(400, "Trạng thái xác nhận không hợp lệ.");
      const note = String(body.note || "").trim().slice(0, 500);
      if (status === "ABSENT" && !note) throw roomError(400, "Vui lòng ghi lý do vắng mặt.");
      next.rsvp = next.rsvp.filter((r) => !sameStaffName(r.name, myName));
      next.rsvp.push({ name: myName, status, note: note || undefined, at: nowIso });
      return {
        room: next,
        notice: status === "ABSENT"
          ? { title: `📭 Báo vắng họp: ${title}`, message: `${myName} báo vắng mặt. Lý do: ${note}` }
          : undefined,
      };
    }
    case "message": {
      const text = String(body.text || "").trim();
      const attachments = sanitizeAttachments(body.attachments);
      if (!text && attachments.length === 0) throw roomError(400, "Tin nhắn trống.");
      if (text.length > MAX_MESSAGE_LENGTH) throw roomError(400, `Tin nhắn tối đa ${MAX_MESSAGE_LENGTH} ký tự.`);
      next.messages.push({ id: newId("msg", nowIso), sender: actor.name, text, attachments, at: nowIso });
      if (next.messages.length > MAX_ROOM_MESSAGES) next.messages = next.messages.slice(-MAX_ROOM_MESSAGES);
      return {
        room: next,
        notice: {
          title: `💬 Tin nhắn mới phòng họp: ${title}`,
          message: `${actor.name}: ${text ? text.slice(0, 160) : `đã gửi ${attachments.length} tệp`}`,
        },
      };
    }
    case "add_documents": {
      const files = sanitizeAttachments(body.files);
      if (files.length === 0) throw roomError(400, "Chưa có tệp hợp lệ để gửi.");
      if (next.documents.length + files.length > MAX_ROOM_DOCUMENTS) throw roomError(400, "Phòng họp đã đạt số lượng tài liệu tối đa.");
      const note = String(body.note || "").trim().slice(0, 500);
      for (const f of files) {
        next.documents.push({
          ...f,
          id: newId("doc", nowIso),
          uploadedBy: actor.name,
          department: actor.department || undefined,
          note: note || undefined,
          at: nowIso,
        });
      }
      return {
        room: next,
        notice: {
          title: `📎 Tài liệu trước họp: ${title}`,
          message: `${actor.name} đã gửi ${files.length} tài liệu: ${files.map((f) => f.name).join(", ").slice(0, 200)}`,
        },
      };
    }
    case "remove_document": {
      const doc = next.documents.find((d) => d.id === String(body.docId || ""));
      if (!doc) throw roomError(404, "Không tìm thấy tài liệu.");
      if (!isManager && !isPerson(actor, doc.uploadedBy)) throw roomError(403, "Chỉ người gửi hoặc Chủ trì/Thư ký được gỡ tài liệu này.");
      next.documents = next.documents.filter((d) => d.id !== doc.id);
      return { room: next };
    }
    case "save_minutes": {
      requireManager();
      const conclusion = String(body.conclusion ?? "").slice(0, MAX_CONCLUSION_LENGTH);
      const had = next.minutes.conclusion.trim().length > 0;
      next.minutes.conclusion = conclusion;
      next.minutes.updatedBy = actor.name;
      next.minutes.updatedAt = nowIso;
      return {
        room: next,
        notice: conclusion.trim()
          ? { title: `📝 ${had ? "Cập nhật" : "Đã có"} kết luận cuộc họp: ${title}`, message: `${actor.name} đã ${had ? "cập nhật" : "đăng"} kết luận / biên bản cuộc họp.` }
          : undefined,
      };
    }
    case "add_minutes_files": {
      requireManager();
      const files = sanitizeAttachments(body.files);
      if (files.length === 0) throw roomError(400, "Chưa có tệp biên bản hợp lệ.");
      for (const f of files) next.minutes.files.push({ ...f, uploadedBy: actor.name, at: nowIso });
      next.minutes.updatedBy = actor.name;
      next.minutes.updatedAt = nowIso;
      return {
        room: next,
        notice: { title: `📝 Biên bản cuộc họp: ${title}`, message: `${actor.name} đã tải lên biên bản: ${files.map((f) => f.name).join(", ").slice(0, 200)}` },
      };
    }
    case "remove_minutes_file": {
      requireManager();
      const url = String(body.url || "");
      const before = next.minutes.files.length;
      next.minutes.files = next.minutes.files.filter((f) => f.url !== url);
      if (next.minutes.files.length === before) throw roomError(404, "Không tìm thấy tệp biên bản.");
      next.minutes.updatedBy = actor.name;
      next.minutes.updatedAt = nowIso;
      return { room: next };
    }
    case "set_secretary": {
      requireManager();
      const name = String(body.name || "").trim();
      if (name) {
        const { attendees } = meetingParticipants(ev);
        const match = attendees.find((a) => sameStaffName(a, name));
        if (!match) throw roomError(400, "Thư ký phải là một thành viên của cuộc họp.");
        next.secretary = match;
      } else {
        next.secretary = "";
      }
      return { room: next };
    }
    case "add_action_item": {
      requireManager();
      const content = String(body.content || "").trim().slice(0, 1000);
      const owner = String(body.owner || "").trim().slice(0, 150);
      if (!content) throw roomError(400, "Nhập nội dung việc cần làm.");
      if (!owner) throw roomError(400, "Chọn người phụ trách.");
      const due = String(body.due || "").trim();
      if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw roomError(400, "Hạn hoàn thành không hợp lệ.");
      if (next.actionItems.length >= MAX_ROOM_ACTION_ITEMS) throw roomError(400, "Đã đạt số việc tối đa của cuộc họp.");
      next.actionItems.push({ id: newId("act", nowIso), content, owner, due: due || undefined, done: false, createdBy: actor.name, at: nowIso });
      return {
        room: next,
        notice: { title: `✅ Việc sau họp: ${title}`, message: `${owner} phụ trách: ${content.slice(0, 160)}${due ? ` (hạn ${due.slice(8, 10)}/${due.slice(5, 7)}/${due.slice(0, 4)})` : ""}` },
      };
    }
    case "toggle_action_item": {
      const item = next.actionItems.find((a) => a.id === String(body.itemId || ""));
      if (!item) throw roomError(404, "Không tìm thấy việc cần làm.");
      if (!isManager && !isPerson(actor, item.owner)) throw roomError(403, "Chỉ người phụ trách hoặc Chủ trì/Thư ký được cập nhật việc này.");
      item.done = Boolean(body.done);
      item.doneAt = item.done ? nowIso : undefined;
      return { room: next };
    }
    case "remove_action_item": {
      requireManager();
      const before = next.actionItems.length;
      next.actionItems = next.actionItems.filter((a) => a.id !== String(body.itemId || ""));
      if (next.actionItems.length === before) throw roomError(404, "Không tìm thấy việc cần làm.");
      return { room: next };
    }
    default:
      throw roomError(400, "Thao tác không hợp lệ.");
  }
}

/** Thông tin cuộc họp gửi về trình duyệt (chỉ các trường hiển thị). */
export function publicMeetingInfo(ev: any) {
  const { host, attendees } = meetingParticipants(ev);
  return {
    id: String(ev?.id ?? ""),
    title: String(ev?.title || ""),
    day: ev?.day || "",
    date: ev?.date || "",
    time: ev?.time || "",
    location: ev?.location || "",
    meetingLink: ev?.meetingLink || "",
    meetingAgenda: ev?.meetingAgenda || ev?.description || ev?.notes || "",
    category: ev?.category || "",
    createdBy: ev?.createdBy || "",
    host,
    attendees,
  };
}
