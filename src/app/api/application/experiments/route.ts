import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse } from "@/backend/services/apiErrors";
import { logAudit } from "@/backend/db/db";
import { forbiddenResponse, getAuthorizedUser, isAdminUser, setAuditActor, unauthorizedResponse, type AuthorizedUser } from "@/backend/services/authz";
import { hasPermission } from "@/backend/services/permissions";
import { ACTION_LABELS, type ExpAction, type ExpActor } from "@/backend/services/appExperiments";
import {
  createExperiment,
  deleteExperiment,
  deleteRun,
  getExperimentDetail,
  listExperiments,
  saveItems,
  saveRun,
  saveSamples,
  toHttpError,
  transitionExperiment,
  updateExperiment,
} from "@/backend/services/appExperimentsDb";

export const dynamic = "force-dynamic";

/** Thí nghiệm & Đánh giá của Phòng Application: xem cần `application.view`, lập / sửa `application.create`, duyệt `application.approve`. */
function toActor(me: AuthorizedUser): ExpActor {
  const admin = isAdminUser(me);
  return {
    name: String(me.full_name || me.username || "").trim(),
    username: String(me.username || ""),
    isAdmin: admin,
    canEdit: admin || hasPermission(me, "application.create"),
    canApprove: admin || hasPermission(me, "application.approve"),
  };
}

async function authed(req: NextRequest): Promise<{ me: AuthorizedUser; actor: ExpActor } | { response: NextResponse }> {
  const me = await getAuthorizedUser(req);
  if (!me) return { response: unauthorizedResponse() };
  setAuditActor(me);
  if (!isAdminUser(me) && !hasPermission(me, "application.view")) {
    return { response: forbiddenResponse("Bạn không có quyền xem thí nghiệm của Phòng Application.") };
  }
  return { me, actor: toActor(me) };
}

const idOf = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

/** GET ?id=… chi tiết một hồ sơ; không có id: danh sách (lọc status, type, q, issue_id). */
export async function GET(req: NextRequest) {
  try {
    const a = await authed(req);
    if ("response" in a) return a.response;
    const sp = new URL(req.url).searchParams;
    const id = idOf(sp.get("id"));
    if (id) return NextResponse.json({ ...(await getExperimentDetail(id, a.actor)), me: { canEdit: a.actor.canEdit, canApprove: a.actor.canApprove, name: a.actor.name } });
    const rows = await listExperiments({
      status: sp.get("status") || "",
      type: sp.get("type") || "",
      q: sp.get("q") || "",
      issueId: sp.get("issue_id") || "",
    });
    return NextResponse.json({ experiments: rows, me: { canEdit: a.actor.canEdit, canApprove: a.actor.canApprove, name: a.actor.name } });
  } catch (error) {
    return apiErrorResponse(toHttpError(error), "application.experiments.get");
  }
}

/**
 * POST { action, ... }:
 *  create {…hồ sơ} · update { id, version, fields } · samples { id, version, samples } · items { id, version, items }
 *  run { id, run_id?, run } · delete_run { id, run_id } · transition { id, version, transition, reason } · delete { id }
 * Trả về chi tiết hồ sơ sau khi thay đổi.
 */
export async function POST(req: NextRequest) {
  try {
    const a = await authed(req);
    if ("response" in a) return a.response;
    const { actor } = a;
    const body = (await req.json().catch(() => null)) as Record<string, any> | null;
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Dữ liệu gửi lên không hợp lệ." }, { status: 400 });
    const action = String(body.action || "");
    const id = idOf(body.id);
    if (action !== "create" && !id) return NextResponse.json({ error: "Thiếu mã hồ sơ thí nghiệm." }, { status: 400 });

    let notice: unknown = null;
    let targetId = id;
    switch (action) {
      case "create": {
        const created = await createExperiment(actor, (body.fields ?? body) as Record<string, unknown>);
        targetId = created.id;
        await logAudit("CREATE", "APP_EXPERIMENT", `Lập hồ sơ thí nghiệm ${created.code}`);
        break;
      }
      case "update":
        await updateExperiment(actor, id, body.version, (body.fields ?? {}) as Record<string, unknown>);
        break;
      case "samples":
        await saveSamples(actor, id, body.version, body.samples);
        break;
      case "items":
        await saveItems(actor, id, body.version, body.items);
        break;
      case "run":
        await saveRun(actor, id, idOf(body.run_id) || null, body.run);
        break;
      case "delete_run":
        await deleteRun(actor, id, idOf(body.run_id));
        break;
      case "transition": {
        const t = String(body.transition || "") as ExpAction;
        if (!(t in ACTION_LABELS)) return NextResponse.json({ error: "Thao tác không hợp lệ." }, { status: 400 });
        notice = await transitionExperiment(actor, id, body.version, t, body.reason ? String(body.reason) : null);
        await logAudit("UPDATE", "APP_EXPERIMENT", `${ACTION_LABELS[t]}: thí nghiệm ${(notice as any).code}${body.reason ? ` (${String(body.reason).slice(0, 200)})` : ""}`);
        break;
      }
      case "delete":
        await deleteExperiment(actor, id);
        await logAudit("DELETE", "APP_EXPERIMENT", `Xóa hồ sơ thí nghiệm nháp #${id}`);
        return NextResponse.json({ success: true });
      default:
        return NextResponse.json({ error: "Thao tác không hợp lệ." }, { status: 400 });
    }
    const detail = await getExperimentDetail(targetId, actor);
    return NextResponse.json({ ...detail, notice, me: { canEdit: actor.canEdit, canApprove: actor.canApprove, name: actor.name } });
  } catch (error) {
    return apiErrorResponse(toHttpError(error), "application.experiments.post");
  }
}
