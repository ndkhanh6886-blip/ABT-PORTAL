import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse } from "@/backend/services/apiErrors";
import { getAuthorizedUser, unauthorizedResponse, forbiddenResponse, setAuditActor } from "@/backend/services/authz";
import { hasPermission } from "@/backend/services/permissions";
import { query } from "@/backend/db/db";
import {
  advanceIncident,
  CareError,
  deleteCare,
  getIncidentCase,
  listCare,
  listIncidents,
  markFollowupDone,
  parseCareKind,
  reportIncident,
  saveCare,
} from "@/backend/services/customerCare";

/** Khu "Chăm sóc KH & Sự cố" (Khối Kinh doanh): nhật ký chăm sóc kỹ thuật / kinh doanh và khiếu nại – sự cố. */

function careError(e: unknown) {
  if (e instanceof CareError) return NextResponse.json({ error: e.message }, { status: e.status });
  return apiErrorResponse(e);
}

export async function GET(req: NextRequest) {
  try {
    const user = await getAuthorizedUser(req);
    if (!user) return unauthorizedResponse();
    setAuditActor(user);
    if (!hasPermission(user, "care.view")) return forbiddenResponse("Bạn không có quyền xem khu Chăm sóc khách hàng & Sự cố.");
    const sp = new URL(req.url).searchParams;
    const action = sp.get("action") || "";

    if (action === "care") {
      const kind = parseCareKind(sp.get("kind"));
      const data = await listCare(kind, { customer: sp.get("customer") || "", type: sp.get("type") || "", performer: sp.get("performer") || "" });
      return NextResponse.json(data);
    }

    if (action === "incidents") {
      const incidents = await listIncidents({ state: sp.get("state") || "", customer: sp.get("customer") || "", reporter: sp.get("reporter") || "" });
      return NextResponse.json({ incidents });
    }

    // hồ sơ một sự cố: phiếu + RMA / thu hồi lô liên quan + phiếu cùng lô / sản phẩm
    if (action === "incident") {
      return NextResponse.json(await getIncidentCase(Number(sp.get("id"))));
    }

    // gợi ý tên khách hàng cho ô nhập (mọi người có quyền vào khu này, kể cả không có quyền Kinh doanh)
    if (action === "customers") {
      const res = await query("SELECT id, name, phone FROM sales_customers WHERE COALESCE(name, '') <> '' ORDER BY name ASC LIMIT 3000");
      return NextResponse.json({ customers: res.rows });
    }

    return NextResponse.json({ error: "Hành động không hợp lệ" }, { status: 400 });
  } catch (e) {
    return careError(e);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthorizedUser(req);
    if (!user) return unauthorizedResponse();
    setAuditActor(user);
    if (!hasPermission(user, "care.view")) return forbiddenResponse("Bạn không có quyền thao tác khu Chăm sóc khách hàng & Sự cố.");
    const action = new URL(req.url).searchParams.get("action") || "";
    const body = await req.json().catch(() => ({}));

    if (action === "care") {
      const log = await saveCare(user, parseCareKind(body.kind), body);
      return NextResponse.json({ success: true, log });
    }
    if (action === "care_followup_done") {
      await markFollowupDone(user, parseCareKind(body.kind), Number(body.id));
      return NextResponse.json({ success: true });
    }
    if (action === "delete_care") {
      await deleteCare(user, parseCareKind(body.kind), Number(body.id));
      return NextResponse.json({ success: true });
    }
    if (action === "report_incident") {
      const incident = await reportIncident(user, body);
      return NextResponse.json({ success: true, incident });
    }

    if (action === "incident_step") {
      const incident = await advanceIncident(user, Number(body.id), String(body.step || ""), body);
      return NextResponse.json({ success: true, incident });
    }

    return NextResponse.json({ error: "Hành động không hợp lệ" }, { status: 400 });
  } catch (e) {
    return careError(e);
  }
}
