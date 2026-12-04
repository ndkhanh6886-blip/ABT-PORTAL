import { describe, expect, it } from "vitest";
import {
  applyMeetingRoomAction,
  emptyMeetingRoom,
  isMeetingEvent,
  meetingParticipants,
  meetingRoomRole,
  normalizeMeetingRoom,
  sanitizeAttachments,
  type MeetingActor,
} from "../meetingRoom";

const ev = {
  id: "sch-1",
  title: "Họp giao ban tháng 12",
  eventType: "MEETING",
  actor: "Nguyễn Văn Hiếu, Nguyễn Duy Khánh",
  coActors: ["Trần Tài", "Nguyễn Duy Khánh"],
  createdBy: "Phan Thị Thảo Trinh",
};

const person = (name: string, extra: Partial<MeetingActor> = {}): MeetingActor => ({ name, aliases: [name], isAdmin: false, ...extra });
const host = person("Nguyễn Văn Hiếu");
const member = person("Trần Tài", { department: "Kinh doanh" });
const outsider = person("Người Ngoài");
const admin = person("Quản Trị Viên", { isAdmin: true });
const creator = person("Phan Thị Thảo Trinh");
const NOW = "2026-12-04T06:30:00.000Z";
const file = { name: "bao-cao-thang-11.pdf", url: "/api/upload?file=sha256_abc.pdf&name=bao-cao.pdf", size: 1200 };

describe("meetingRoom — thành viên & quyền", () => {
  it("nhận diện cuộc họp và bỏ qua kế hoạch đồng bộ Kỹ thuật", () => {
    expect(isMeetingEvent(ev)).toBe(true);
    expect(isMeetingEvent({ title: "Họp kỹ thuật", isHubWeeklyPlan: true })).toBe(false);
    expect(isMeetingEvent({ title: "Đi công tác Cần Thơ" })).toBe(false);
  });

  it("chủ trì là người đầu tiên, thành viên không trùng tên", () => {
    const p = meetingParticipants(ev);
    expect(p.host).toBe("Nguyễn Văn Hiếu");
    expect(p.attendees).toEqual(["Nguyễn Văn Hiếu", "Nguyễn Duy Khánh", "Trần Tài"]);
  });

  it("phân quyền: chủ trì / người tạo / thư ký / admin quản lý; thành viên; người ngoài bị chặn", () => {
    const room = emptyMeetingRoom();
    expect(meetingRoomRole(host, ev, room)).toBe("manager");
    expect(meetingRoomRole(creator, ev, room)).toBe("manager");
    expect(meetingRoomRole(admin, ev, room)).toBe("manager");
    expect(meetingRoomRole(member, ev, room)).toBe("member");
    expect(meetingRoomRole(outsider, ev, room)).toBeNull();
    expect(meetingRoomRole(member, ev, { ...room, secretary: "Trần Tài" })).toBe("manager");
  });

  it("người ngoài không thao tác được gì", () => {
    expect(() => applyMeetingRoomAction(emptyMeetingRoom(), { action: "message", text: "xin chào" }, outsider, ev, NOW)).toThrow(/không phải thành viên/);
  });
});

describe("meetingRoom — thao tác", () => {
  it("xác nhận tham dự / báo vắng (bắt buộc lý do), ghi đè lần trước", () => {
    let r = applyMeetingRoomAction(emptyMeetingRoom(), { action: "rsvp", status: "ATTEND" }, member, ev, NOW).room;
    expect(r.rsvp).toEqual([{ name: "Trần Tài", status: "ATTEND", note: undefined, at: NOW }]);
    expect(() => applyMeetingRoomAction(r, { action: "rsvp", status: "ABSENT" }, member, ev, NOW)).toThrow(/lý do/);
    const res = applyMeetingRoomAction(r, { action: "rsvp", status: "ABSENT", note: "Đi công tác" }, member, ev, NOW);
    r = res.room;
    expect(r.rsvp).toHaveLength(1);
    expect(r.rsvp[0].status).toBe("ABSENT");
    expect(res.notice?.title).toContain("Báo vắng");
    // Admin không trong danh sách mời thì không xác nhận hộ được
    expect(() => applyMeetingRoomAction(r, { action: "rsvp", status: "ATTEND" }, admin, ev, NOW)).toThrow(/danh sách mời/);
  });

  it("tin nhắn: lưu người gửi theo phiên, chặn tin trống và file ngoài /api/upload", () => {
    const res = applyMeetingRoomAction(
      emptyMeetingRoom(),
      { action: "message", text: "  Em gửi báo cáo ạ ", sender: "Giả mạo", attachments: [file, { name: "x", url: "https://evil.example/x.exe" }, { name: "y", url: "data:text/plain;base64,AA==" }] },
      member,
      ev,
      NOW
    );
    expect(res.room.messages[0].sender).toBe("Trần Tài");
    expect(res.room.messages[0].text).toBe("Em gửi báo cáo ạ");
    expect(res.room.messages[0].attachments.map((a) => a.url)).toEqual([file.url]);
    expect(res.notice?.title).toContain("Tin nhắn mới phòng họp");
    expect(() => applyMeetingRoomAction(emptyMeetingRoom(), { action: "message", text: "   " }, member, ev, NOW)).toThrow(/trống/);
  });

  it("tài liệu trước họp: ghi người gửi + phòng ban; chỉ người gửi hoặc quản lý được gỡ", () => {
    const r = applyMeetingRoomAction(emptyMeetingRoom(), { action: "add_documents", files: [file], note: "Báo cáo KD" }, member, ev, NOW).room;
    expect(r.documents[0]).toMatchObject({ name: file.name, uploadedBy: "Trần Tài", department: "Kinh doanh", note: "Báo cáo KD", at: NOW });
    const docId = r.documents[0].id;
    const khanh = person("Nguyễn Duy Khánh");
    expect(() => applyMeetingRoomAction(r, { action: "remove_document", docId }, khanh, ev, NOW)).toThrow(/Chỉ người gửi/);
    expect(applyMeetingRoomAction(r, { action: "remove_document", docId }, member, ev, NOW).room.documents).toHaveLength(0);
    expect(applyMeetingRoomAction(r, { action: "remove_document", docId }, host, ev, NOW).room.documents).toHaveLength(0);
  });

  it("biên bản & việc sau họp: chỉ chủ trì / thư ký / admin sửa", () => {
    expect(() => applyMeetingRoomAction(emptyMeetingRoom(), { action: "save_minutes", conclusion: "KL" }, member, ev, NOW)).toThrow(/Chỉ Chủ trì/);
    expect(() => applyMeetingRoomAction(emptyMeetingRoom(), { action: "add_minutes_files", files: [file] }, member, ev, NOW)).toThrow(/Chỉ Chủ trì/);

    let r = applyMeetingRoomAction(emptyMeetingRoom(), { action: "set_secretary", name: "Trần Tài" }, host, ev, NOW).room;
    expect(r.secretary).toBe("Trần Tài");
    expect(() => applyMeetingRoomAction(r, { action: "set_secretary", name: "Người Ngoài" }, host, ev, NOW)).toThrow(/thành viên/);

    // Thư ký giờ được soạn biên bản
    r = applyMeetingRoomAction(r, { action: "save_minutes", conclusion: "1. Chốt doanh số tháng 11" }, member, ev, NOW).room;
    r = applyMeetingRoomAction(r, { action: "add_minutes_files", files: [file] }, member, ev, NOW).room;
    expect(r.minutes.conclusion).toContain("doanh số");
    expect(r.minutes.files[0]).toMatchObject({ url: file.url, uploadedBy: "Trần Tài" });
    expect(r.minutes.updatedBy).toBe("Trần Tài");

    expect(() => applyMeetingRoomAction(r, { action: "add_action_item", content: "Báo cáo", owner: "Trần Tài", due: "04/12/2026" }, host, ev, NOW)).toThrow(/Hạn/);
    r = applyMeetingRoomAction(r, { action: "add_action_item", content: "Gửi báo cáo tồn kho", owner: "Nguyễn Duy Khánh", due: "2026-12-10" }, host, ev, NOW).room;
    const itemId = r.actionItems[0].id;
    // Người phụ trách tự đánh dấu xong; thành viên khác thì không
    expect(() => applyMeetingRoomAction({ ...r, secretary: "" }, { action: "toggle_action_item", itemId, done: true }, member, ev, NOW)).toThrow(/người phụ trách/);
    r = applyMeetingRoomAction(r, { action: "toggle_action_item", itemId, done: true }, person("Nguyễn Duy Khánh"), ev, NOW).room;
    expect(r.actionItems[0]).toMatchObject({ done: true, doneAt: NOW });
    r = applyMeetingRoomAction(r, { action: "remove_action_item", itemId }, admin, ev, NOW).room;
    expect(r.actionItems).toHaveLength(0);
  });

  it("không làm thay đổi dữ liệu gốc và chuẩn hóa dữ liệu thiếu trường", () => {
    const original = emptyMeetingRoom();
    applyMeetingRoomAction(original, { action: "message", text: "a" }, member, ev, NOW);
    expect(original.messages).toHaveLength(0);
    expect(normalizeMeetingRoom(null)).toEqual(emptyMeetingRoom());
    expect(normalizeMeetingRoom({ messages: "x", minutes: { conclusion: 5 } }).minutes.conclusion).toBe("5");
    expect(sanitizeAttachments("x")).toEqual([]);
    expect(() => applyMeetingRoomAction(original, { action: "hack" }, member, ev, NOW)).toThrow(/không hợp lệ/);
  });
});
