import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse } from "@/backend/services/apiErrors";
import { query, withTransaction, logAudit } from "@/backend/db/db";
import { getAuthorizedUser, unauthorizedResponse, forbiddenResponse, setAuditActor, isAdminUser, type AuthorizedUser } from "@/backend/services/authz";
import { PROTECTED_WEEKLY_SCHEDULE_KEY } from "@/backend/services/weeklyScheduleStoreGuard";
import {
  applyMeetingRoomAction,
  isMeetingEvent,
  meetingParticipants,
  meetingRoomRole,
  normalizeMeetingRoom,
  publicMeetingInfo,
  type MeetingActor,
} from "@/backend/services/meetingRoom";

export const dynamic = "force-dynamic";

let tableEnsured: Promise<void> | null = null;
function ensureMeetingRoomTable(): Promise<void> {
  if (!tableEnsured) {
    tableEnsured = query(`
      CREATE TABLE IF NOT EXISTS meeting_rooms (
        meeting_id VARCHAR(200) PRIMARY KEY,
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        version INT NOT NULL DEFAULT 1,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `)
      .then(() => undefined)
      .catch((err) => {
        tableEnsured = null;
        throw err;
      });
  }
  return tableEnsured;
}

function toActor(me: AuthorizedUser): MeetingActor {
  const role = String(me.role || "").toLowerCase();
  return {
    name: String(me.full_name || me.username || "").trim(),
    aliases: [me.full_name, me.username].map((x) => String(x || "").trim()).filter(Boolean),
    isAdmin: isAdminUser(me) || role === "admin" || role === "director",
    department: String(me.department || ""),
  };
}

async function loadMeeting(meetingId: string): Promise<any | null> {
  const res = await query("SELECT data FROM app_storage WHERE key = $1", [PROTECTED_WEEKLY_SCHEDULE_KEY]);
  const list = res.rows[0]?.data;
  if (!Array.isArray(list)) return null;
  return list.find((s: any) => s && String(s.id ?? "") === meetingId) || null;
}

function readMeetingId(raw: any): string {
  return String(raw ?? "").trim().slice(0, 200);
}

/** GET /api/workspace/meeting-room?id=<id lịch họp> — thông tin + dữ liệu phòng họp (chỉ thành viên / quản trị). */
export async function GET(req: NextRequest) {
  try {
    const me = await getAuthorizedUser(req);
    if (!me) return unauthorizedResponse();
    setAuditActor(me);
    const meetingId = readMeetingId(new URL(req.url).searchParams.get("id"));
    if (!meetingId) return NextResponse.json({ error: "Thiếu mã cuộc họp." }, { status: 400 });

    const ev = await loadMeeting(meetingId);
    if (!ev || !isMeetingEvent(ev)) return NextResponse.json({ error: "Không tìm thấy cuộc họp." }, { status: 404 });

    await ensureMeetingRoomTable();
    const roomRes = await query("SELECT data, version FROM meeting_rooms WHERE meeting_id = $1", [meetingId]);
    const room = normalizeMeetingRoom(roomRes.rows[0]?.data);
    const actor = toActor(me);
    const role = meetingRoomRole(actor, ev, room);
    if (!role) return forbiddenResponse("Bạn không phải thành viên của cuộc họp này.");

    return NextResponse.json({
      meeting: publicMeetingInfo(ev),
      room,
      version: roomRes.rows[0]?.version || 0,
      me: { name: actor.name, role, isAdmin: actor.isAdmin },
    });
  } catch (error) {
    return apiErrorResponse(error, "meeting-room GET");
  }
}

/** POST /api/workspace/meeting-room — { id, action, ... } (xem MeetingRoomAction). */
export async function POST(req: NextRequest) {
  try {
    const me = await getAuthorizedUser(req);
    if (!me) return unauthorizedResponse();
    setAuditActor(me);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Dữ liệu gửi lên không hợp lệ." }, { status: 400 });
    const meetingId = readMeetingId(body.id);
    if (!meetingId) return NextResponse.json({ error: "Thiếu mã cuộc họp." }, { status: 400 });

    const ev = await loadMeeting(meetingId);
    if (!ev || !isMeetingEvent(ev)) return NextResponse.json({ error: "Không tìm thấy cuộc họp." }, { status: 404 });

    await ensureMeetingRoomTable();
    const actor = toActor(me);
    const result = await withTransaction(async (client) => {
      await client.query(
        "INSERT INTO meeting_rooms (meeting_id, data, version) VALUES ($1, '{}'::jsonb, 0) ON CONFLICT (meeting_id) DO NOTHING",
        [meetingId]
      );
      const cur = await client.query("SELECT data, version FROM meeting_rooms WHERE meeting_id = $1 FOR UPDATE", [meetingId]);
      const room = normalizeMeetingRoom(cur.rows[0]?.data);
      const applied = applyMeetingRoomAction(room, body, actor, ev);
      const upd = await client.query(
        "UPDATE meeting_rooms SET data = $2::jsonb, version = version + 1, updated_at = now() WHERE meeting_id = $1 RETURNING version",
        [meetingId, JSON.stringify(applied.room)]
      );
      return { ...applied, version: upd.rows[0]?.version || 1 };
    });

    const action = String(body.action || "");
    if (action !== "message" && action !== "rsvp") {
      await logAudit("MEETING_ROOM", "WORKSPACE", `${action} · ${String(ev.title || meetingId).slice(0, 120)} (${meetingId})`);
    }

    const { attendees } = meetingParticipants(ev);
    return NextResponse.json({
      success: true,
      room: result.room,
      version: result.version,
      me: { name: actor.name, role: meetingRoomRole(actor, ev, result.room), isAdmin: actor.isAdmin },
      // Trình duyệt dùng để gửi chuông thông báo qua cơ chế notifyActivity sẵn có
      notice: result.notice ? { ...result.notice, recipients: attendees.filter((a) => a !== actor.name) } : null,
    });
  } catch (error) {
    return apiErrorResponse(error, "meeting-room POST");
  }
}
