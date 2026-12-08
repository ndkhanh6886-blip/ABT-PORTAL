import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse } from "@/backend/services/apiErrors";
import { query, withTransaction } from "@/backend/db/db";
import { getAuthorizedUser, isAdminUser, setAuditActor, unauthorizedResponse } from "@/backend/services/authz";
import { getFactoryPool, withTransaction as withFactoryTx } from "@/factory/core/db";
import { markRead as markFactoryNotificationsRead } from "@/factory/core/notifications";
import { FACTORY_NOTICE_EVENTS, factoryNoticeKey, TECHNICAL_MATRIX_ROLES } from "@/factory/noticeMatrix";

export const dynamic = "force-dynamic";
let personnelDobColEnsured = false;

function resolveDefaultFactoryRoles(type: string, category: string): string[] {
  const t = (type || "").toUpperCase();
  const def = FACTORY_NOTICE_EVENTS.find((e) => e.type.toUpperCase() === t);
  if (def && def.defaultRoles !== undefined) {
    return [...def.defaultRoles];
  }
  const dept = def?.dept || "";
  switch (dept) {
    case "Đơn Nội Bộ":
      return ["factory_intake", "factory_kit", "factory_oligo", "factory_device", "sales_head"];
    case "Nghiên cứu R&D": {
      const roles = ["factory_rd"];
      if (t.includes("GATE") || t.includes("HOLD") || t.includes("KILL") || t.includes("APPROVE")) roles.push("admin");
      if (t.includes("TECH_TRANSFER")) roles.push("factory_kit", "factory_qa");
      return roles;
    }
    case "Sản xuất Kit": {
      const roles = ["factory_kit"];
      if (t.includes("QC") || t.includes("QA") || t.includes("EBR") || t.includes("BOM") || t.includes("ROUTING")) roles.push("factory_qa");
      if (t.includes("FAIL_QC")) roles.push("admin");
      return roles;
    }
    case "Tổng hợp Oligo": {
      const roles = ["factory_oligo"];
      if (t.includes("QC")) roles.push("factory_qa");
      if (t.includes("QC_PASSED")) roles.push("factory_intake");
      return roles;
    }
    case "Kỹ thuật – Thiết bị": {
      const roles = ["factory_device"];
      if (t.includes("FQC") || t.includes("QA") || t.includes("VALIDATION") || t.includes("ECO")) roles.push("factory_qa");
      if (t.includes("COMPLETE_PQ") || t.includes("ECO_SUBMIT")) roles.push("admin");
      return roles;
    }
    case "QA/QC": {
      const roles = ["factory_qa", "qa_qc"];
      if (t.includes("CONCESSION") || t.includes("DEVIATION") || t.includes("NCR")) roles.push("admin");
      if (t.includes("IQC")) roles.push("factory_wh");
      return roles;
    }
    case "Kho Nhà máy": {
      const roles = ["factory_wh", "factory_qa"];
      if (t.includes("REJECT")) roles.push("factory_purchase");
      if (t.includes("RECONCILE")) roles.push("accountant", "admin");
      return roles;
    }
    case "Mua hàng Nhà máy": {
      const roles = ["factory_purchase"];
      if (t.includes("ESCALATE") || t.includes("BOD")) roles.push("admin");
      if (t.includes("APPROVE") || t.includes("MRP") || t.includes("DELIVERY")) roles.push("factory_wh");
      return roles;
    }
    default:
      return [category || "factory_qa"];
  }
}

function resolveMatrixRule(
  eventKey: string | undefined,
  storedMatrix: Record<string, any>,
  fallbackRoles: string[]
): {
  enabled: boolean;
  targetRoles: string[];
  targetEmployeeNames: string[];
  targetEmployeeIds: string[];
} {
  const cfg = eventKey && storedMatrix && typeof storedMatrix === "object" ? storedMatrix[eventKey] : undefined;
  if (cfg && typeof cfg === "object") {
    return {
      enabled: typeof cfg.enabled === "boolean" ? cfg.enabled : true,
      targetRoles: Array.isArray(cfg.targetRoles) ? cfg.targetRoles : fallbackRoles,
      targetEmployeeNames: Array.isArray(cfg.targetEmployeeNames) ? cfg.targetEmployeeNames : [],
      targetEmployeeIds: Array.isArray(cfg.targetEmployeeIds) ? cfg.targetEmployeeIds : [],
    };
  }
  return {
    enabled: true,
    targetRoles: fallbackRoles,
    targetEmployeeNames: [],
    targetEmployeeIds: [],
  };
}

function toIso(val: any, fallback?: string): string {
  if (!val) return fallback ?? new Date().toISOString();
  try {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  } catch {
    // ignore parse error
  }
  return fallback ?? new Date().toISOString();
}

function splitNames(raw: any): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || "").trim()).filter(Boolean);
  }
  return String(raw)
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function inferFactoryCategory(type: string, link?: string | null): string {
  const t = (type || "").toUpperCase();
  const l = (link || "").toLowerCase();
  if (l.includes("factory-rd") || t.startsWith("RD_")) return "factory_rd";
  if (l.includes("factory-kit") || t.startsWith("KIT_")) return "factory_kit";
  if (l.includes("factory-oligo") || t.startsWith("OLIGO_") || t.startsWith("SYNTHESIS_")) return "factory_oligo";
  if (l.includes("factory-device") || t.startsWith("DEVICE_") || t.startsWith("ASSET_") || t.startsWith("RD_SW_")) return "factory_device";
  if (l.includes("factory-qa") || t.startsWith("QC_") || t.startsWith("NCR_") || t.startsWith("QMS_") || t.startsWith("IQC_")) return "quality";
  if (l.includes("factory-warehouse") || t.startsWith("LOT_") || t.startsWith("FEFO_") || t.startsWith("INV_") || t.startsWith("FINISHED_LOT")) return "factory_warehouse";
  if (l.includes("factory-purchase") || t.startsWith("PURCHASE_") || t.startsWith("MRP_") || t.startsWith("FACTORY_PO")) return "factory_procurement";
  if (l.includes("internal-orders") || t.startsWith("INTERNAL_ORDER")) return "factory_intake";
  return "factory_rd";
}

function extractCodes(text: string): string[] {
  const matches = text.match(/\b(?:WF\d*|TSK|TASK|PR\d*|PO\d*|BG\d*|SO\d*|HD\d*|DXNP|DX|DNTT|DNTU|QT|TTR|DXM|EXP\d*|PRJ\d*|IDEA\d*|TT\d*|OLI\d*|BAT\d*|SEQ\d*|KIT\d*|BOM\d*|RT\d*|QCT\d*|NCR\d*|DEV\d*|ECO\d*|DMO\d*|SVC\d*|SUB\d*|NOI\d*|LOT\d*|GR\d*)-[A-Z0-9-]+\b/gi);
  return matches ? matches.map((m) => m.toUpperCase()) : [];
}

function extractTabFromLinkUrl(linkUrl?: string | null): { tab: string; subTab?: string; itemId?: string } | undefined {
  if (!linkUrl) return undefined;
  try {
    const u = new URL(linkUrl, "http://localhost");
    const tab = u.searchParams.get("tab");
    const subTab = u.searchParams.get("sub") || u.searchParams.get("subTab") || undefined;
    const itemId = u.searchParams.get("id") || u.searchParams.get("lot") || u.searchParams.get("code") || undefined;
    if (tab) return { tab, subTab, itemId };
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

function inferFactoryDeepLink(
  type?: string | null,
  entityType?: string | null,
  title?: string | null
): { tab: string; subTab: string } {
  const t = String(type || "").toUpperCase();
  const et = String(entityType || "").toLowerCase();
  const tl = String(title || "").toLowerCase();

  if (et === "rd_experiment" || t.startsWith("RD_EXPERIMENT") || tl.includes("eln") || tl.includes("nhật ký thí nghiệm")) {
    return { tab: "factory-rd", subTab: "eln" };
  }
  if (et === "rd_idea" || t.startsWith("RD_IDEA") || tl.includes("ý tưởng")) {
    return { tab: "factory-rd", subTab: "ideas" };
  }
  if (et === "rd_tech_transfer" || t.startsWith("RD_TECH_TRANSFER") || tl.includes("chuyển giao công nghệ")) {
    return { tab: "factory-rd", subTab: "transfer" };
  }
  if (et === "rd_project" || et === "rd_project_gate" || t.startsWith("RD_PROJECT") || tl.includes("cổng giai đoạn") || tl.includes("đề tài")) {
    return { tab: "factory-rd", subTab: "projects" };
  }
  if (et === "synthesis_batch" || t.startsWith("SYNTHESIS_BATCH") || tl.includes("mẻ tổng hợp")) {
    return { tab: "factory-oligo", subTab: "batches" };
  }
  if (et === "oligo_sequence" || t.startsWith("OLIGO_SEQUENCE") || tl.includes("trình tự")) {
    return { tab: "factory-oligo", subTab: "post" };
  }
  if (et === "oligo_order" || t.startsWith("OLIGO_ORDER")) {
    return { tab: "factory-oligo", subTab: "orders" };
  }
  if (et === "kit_bom" || et === "kit_routing" || t.startsWith("KIT_BOM") || t.startsWith("KIT_ROUTING") || tl.includes("bom kit") || tl.includes("routing")) {
    return { tab: "factory-kit", subTab: "bom" };
  }
  if (et === "kit_production_order" || et === "kit_production_step" || t.startsWith("KIT_PRODUCTION") || t.startsWith("KIT_IPC") || t.startsWith("KIT_QA")) {
    return { tab: "factory-kit", subTab: "orders" };
  }
  if (et === "device_eco" || et === "device_model_revision" || t.startsWith("DEVICE_ECO") || t.startsWith("DEVICE_MODEL")) {
    return { tab: "factory-device", subTab: "models" };
  }
  if (et === "device_subcontract_order" || t.startsWith("DEVICE_SUBCONTRACT") || tl.includes("gia công")) {
    return { tab: "factory-device", subTab: "subcontract" };
  }
  if (et === "device_service_ticket" || et === "asset_event" || t.startsWith("DEVICE_SERVICE") || t.startsWith("ASSET_EVENT")) {
    return { tab: "factory-device", subTab: "service" };
  }
  if (et === "device_order" || et === "device_unit" || t.startsWith("DEVICE_ORDER") || t.startsWith("DEVICE_UNIT") || t.startsWith("DEVICE_FQC")) {
    return { tab: "factory-device", subTab: "assembly" };
  }
  if (et === "ncr" || t.startsWith("NCR_")) {
    return { tab: "factory-qa", subTab: "ncr" };
  }
  if (et === "deviation" || t === "QMS_DEVIATION" || tl.includes("sai lệch")) {
    return { tab: "factory-qa", subTab: "incidents" };
  }
  if (et === "qms_controlled_document" || t.startsWith("QMS_CONTROLLED_DOCUMENT")) {
    return { tab: "factory-qa", subTab: "methods" };
  }
  if (et === "qc_test" || et === "goods_receipt" || t.startsWith("QC_") || t === "IQC_PENDING") {
    return { tab: "factory-qa", subTab: "tests" };
  }
  if (et === "purchase_request" || t.startsWith("PURCHASE_REQUEST") || tl.includes("pr kỹ thuật") || tl.includes("pr nhà máy")) {
    return { tab: "factory-purchase", subTab: "requests" };
  }
  if (t.startsWith("FACTORY_PO") || et === "purchase_order") {
    return { tab: "factory-purchase", subTab: "orders" };
  }
  if (t.startsWith("MRP_")) {
    return { tab: "factory-purchase", subTab: "radar" };
  }
  if (et === "lot" || t.startsWith("LOT_") || t.startsWith("FEFO_") || t.startsWith("FINISHED_LOT") || t.startsWith("INV_")) {
    return { tab: "factory-warehouse", subTab: "stock" };
  }
  if (et === "internal_order" || t.startsWith("INTERNAL_ORDER")) {
    return { tab: "factory-orders", subTab: "orders" };
  }
  return { tab: "factory-rd", subTab: "projects" };
}

const TASK_STATUS_VI: Record<string, string> = {
  TODO: "Cần làm",
  IN_PROGRESS: "Đang thực hiện",
  DONE: "Hoàn thành",
  CANCELLED: "Đã hủy",
};

const WF_STATUS_VI: Record<string, string> = {
  PENDING: "Chờ tiếp nhận",
  IN_PROGRESS: "Đang xử lý",
  COMPLETED: "Hoàn tất",
  REJECTED: "Từ chối",
  CANCELLED: "Đã hủy",
};

const PROPOSAL_STATUS_VI: Record<string, string> = {
  PENDING: "Chờ phê duyệt",
  RETURNED: "Trả lại chỉnh sửa",
  APPROVED: "Đã phê duyệt",
  EXECUTED: "Đã thực thi",
  REJECTED: "Từ chối",
};

export async function GET(req: NextRequest) {
  try {
    const me = await getAuthorizedUser(req);
    if (!me) return unauthorizedResponse();
    setAuditActor(me);
    const admin = isAdminUser(me);
    const meId = Number(me.id);
    const meReaderKeys = [(me as any).email, me.username, me.full_name]
      .map((s) => String(s || "").trim())
      .filter(Boolean);

    const [
      storageRes,
      tasksRes,
      wfRes,
      dailyRes,
      factoryNotifRes,
      rdProjectsRes,
      rdExpRes,
      birthdaysRes,
    ] = await Promise.all([
      query(
        `SELECT key, data FROM app_storage
          WHERE key = ANY($1::text[])`,
        [["tbr_activity_notifications", "workspace_proposals", "notification_read_receipts", "system_notification_matrix"]]
      ).catch(() => ({ rows: [] as any[] })),

      query(
        `SELECT id, task_code, title, department, task_category, assignee_name, status, created_by_name, created_at, updated_at
           FROM company_tasks
          ORDER BY COALESCE(updated_at, created_at) DESC NULLS LAST, id DESC
          LIMIT 80`
      ).catch(() => ({ rows: [] as any[] })),

      query(
        `SELECT id, workflow_code, workflow_type, title, requester_name, requester_dept, assignee_name, target_dept, status, created_at, updated_at
           FROM workflow_requests
          ORDER BY COALESCE(updated_at, created_at) DESC NULLS LAST, id DESC
          LIMIT 60`
      ).catch(() => ({ rows: [] as any[] })),

      query(
        `SELECT id, log_date, department, employee_name, work_content, result, issues, created_at
           FROM company_daily_logs
          ORDER BY log_date DESC NULLS LAST, id DESC
          LIMIT 30`
      ).catch(() => ({ rows: [] as any[] })),

      (async () => {
        try {
          const pool = getFactoryPool();
          if (admin) {
            return await pool.query(
              `SELECT DISTINCT ON (COALESCE(n.source_key, n.type || ':' || n.title || ':' || COALESCE(n.entity_id, n.id::text)))
                      n.id, n.user_id, n.type, n.title, n.body, n.entity_type, n.entity_id, n.link, n.source_key, n.read_at, n.created_at,
                      up.display_name AS recipient_name,
                      ou.code AS recipient_org_code,
                      pr_ou.code AS pr_org_code,
                      pr.status AS pr_status,
                      io_ou.code AS io_org_code
                 FROM core.notification n
                 LEFT JOIN core.user_profile up ON up.user_id = n.user_id
                 LEFT JOIN core.org_unit ou ON ou.id = up.org_unit_id
                 LEFT JOIN purchase.purchase_request pr ON n.entity_type = 'purchase_request' AND pr.id::text = n.entity_id
                 LEFT JOIN core.org_unit pr_ou ON pr_ou.id = pr.org_unit_id
                 LEFT JOIN intake.internal_order io ON n.entity_type = 'internal_order' AND io.id::text = n.entity_id
                 LEFT JOIN core.org_unit io_ou ON io_ou.id = io.org_unit_id
                WHERE NOT (
                  ou.code IN ('P-RD', 'P-KIT', 'P-OLIGO', 'P-DEVICE', 'P-IT')
                  AND (
                    (n.entity_type = 'purchase_request' AND pr_ou.code IS NOT NULL AND pr_ou.code <> ou.code)
                    OR (n.entity_type = 'internal_order' AND io_ou.code IS NOT NULL AND io_ou.code <> ou.code)
                  )
                )
                ORDER BY COALESCE(n.source_key, n.type || ':' || n.title || ':' || COALESCE(n.entity_id, n.id::text)),
                         CASE WHEN n.user_id = $1 THEN 0 ELSE 1 END,
                         n.created_at DESC
                LIMIT 100`,
              [meId]
            );
          }
          return await pool.query(
            `SELECT n.id, n.user_id, n.type, n.title, n.body, n.entity_type, n.entity_id, n.link, n.source_key, n.read_at, n.created_at,
                    up.display_name AS recipient_name,
                    ou.code AS recipient_org_code,
                    pr_ou.code AS pr_org_code,
                    pr.status AS pr_status,
                    io_ou.code AS io_org_code
               FROM core.notification n
               LEFT JOIN core.user_profile up ON up.user_id = n.user_id
               LEFT JOIN core.org_unit ou ON ou.id = up.org_unit_id
               LEFT JOIN purchase.purchase_request pr ON n.entity_type = 'purchase_request' AND pr.id::text = n.entity_id
               LEFT JOIN core.org_unit pr_ou ON pr_ou.id = pr.org_unit_id
               LEFT JOIN intake.internal_order io ON n.entity_type = 'internal_order' AND io.id::text = n.entity_id
               LEFT JOIN core.org_unit io_ou ON io_ou.id = io.org_unit_id
              WHERE n.user_id = $1
                AND NOT (
                  ou.code IN ('P-RD', 'P-KIT', 'P-OLIGO', 'P-DEVICE', 'P-IT')
                  AND (
                    (n.entity_type = 'purchase_request' AND pr_ou.code IS NOT NULL AND pr_ou.code <> ou.code)
                    OR (n.entity_type = 'internal_order' AND io_ou.code IS NOT NULL AND io_ou.code <> ou.code)
                  )
                )
              ORDER BY n.created_at DESC
              LIMIT 80`,
            [meId]
          );
        } catch {
          return { rows: [] as any[] };
        }
      })(),

      (async () => {
        try {
          return await getFactoryPool().query(
            `SELECT p.id, p.code, p.name, p.target_domain, p.status, p.current_stage, p.created_at, p.updated_at,
                    u.name AS dept_name,
                    coalesce(nullif(p.leader_name_override, ''), l.display_name) AS leader_name
               FROM rd.project p
               JOIN core.org_unit u ON u.id = p.owner_org_unit_id
               LEFT JOIN core.user_profile l ON l.user_id = p.leader_id
              ORDER BY COALESCE(p.updated_at, p.created_at) DESC
              LIMIT 25`
          );
        } catch {
          return { rows: [] as any[] };
        }
      })(),

      (async () => {
        try {
          return await getFactoryPool().query(
            `SELECT e.id, e.code, e.title, e.status, e.created_at, e.updated_at,
                    coalesce(nullif(e.performer_name, ''), up.display_name) AS performer_name
               FROM rd.experiment e
               LEFT JOIN core.user_profile up ON up.user_id = coalesce(e.submitted_by, e.created_by)
              ORDER BY COALESCE(e.updated_at, e.created_at) DESC
              LIMIT 25`
          );
        } catch {
          return { rows: [] as any[] };
        }
      })(),

      (async () => {
        try {
          if (!personnelDobColEnsured) {
            personnelDobColEnsured = true;
            await query("ALTER TABLE personnel ADD COLUMN IF NOT EXISTS date_of_birth DATE").catch(() => {});
          }
          return await query(
            `SELECT id, employee_code, full_name, department, position, date_of_birth::text AS date_of_birth
               FROM personnel
              WHERE date_of_birth IS NOT NULL
                AND (status IS NULL OR (UPPER(status) <> 'INACTIVE' AND UPPER(status) <> 'RESIGNED'))
              ORDER BY id ASC`
          );
        } catch {
          return { rows: [] as any[] };
        }
      })(),
    ]);

    const storageMap = new Map<string, any>();
    for (const r of storageRes.rows) {
      storageMap.set(r.key, r.data);
    }

    const storedRaw = storageMap.get("tbr_activity_notifications");
    const storedList: any[] = Array.isArray(storedRaw) ? storedRaw : [];
    const proposalsRaw = storageMap.get("workspace_proposals");
    const proposalsList: any[] = Array.isArray(proposalsRaw) ? proposalsRaw : [];
    const proposalByCode = new Map<string, any>();
    const proposalById = new Map<string, any>();
    for (const p of proposalsList) {
      if (p?.proposalCode) proposalByCode.set(String(p.proposalCode).toUpperCase(), p);
      if (p?.id) proposalById.set(String(p.id).toUpperCase(), p);
    }
    const normCompare = (v: any) =>
      String(v || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .replace(/\s*\(.*?\)/g, "")
        .toLowerCase()
        .trim();
    const elnStatusByCode = new Map<string, string>();
    for (const e of rdExpRes.rows) {
      if (e?.code) elnStatusByCode.set(String(e.code).toUpperCase(), String(e.status || "").toUpperCase());
      if (e?.id) elnStatusByCode.set(String(e.id).toUpperCase(), String(e.status || "").toUpperCase());
    }

    let storedListCleaned = false;
    for (const n of storedList) {
      if (Array.isArray(n?.targetEmployeeNames) && n.targetEmployeeNames.length > 12) {
        const codes = extractCodes(`${n?.title || ""} ${n?.message || ""}`);
        const matchedProp = codes.map((c) => proposalByCode.get(c)).find(Boolean);
        if (matchedProp) {
          const steps: any[] = Array.isArray(matchedProp.steps) ? matchedProp.steps : [];
          const stepApprovers = steps.flatMap((s) => splitNames(s?.decidedBy || s?.approverName));
          const cleanTargets = Array.from(
            new Set([
              ...splitNames(matchedProp.requesterName),
              ...stepApprovers,
              ...(Array.isArray(matchedProp.followers) ? matchedProp.followers : []),
            ].filter(Boolean))
          );
          n.targetEmployeeNames = cleanTargets;
          storedListCleaned = true;
        } else {
          const titleColon = String(n?.title || "").split(":").slice(1).join(":").trim();
          n.targetEmployeeNames = titleColon ? [titleColon] : [];
          storedListCleaned = true;
        }
      }
    }
    if (storedListCleaned) {
      query(
        `UPDATE app_storage SET data = $2::jsonb, updated_at = CURRENT_TIMESTAMP WHERE key = $1`,
        ["tbr_activity_notifications", JSON.stringify(storedList)]
      ).catch(() => {});
    }

    const receiptsRaw = storageMap.get("notification_read_receipts");
    const receipts: Record<string, string[]> =
      receiptsRaw && typeof receiptsRaw === "object" && !Array.isArray(receiptsRaw) ? receiptsRaw : {};
    const matrixRaw = storageMap.get("system_notification_matrix");
    const storedMatrix: Record<string, any> =
      matrixRaw && typeof matrixRaw === "object" && !Array.isArray(matrixRaw) ? matrixRaw : {};

    const coveredCodes = new Set<string>();
    for (const n of storedList) {
      const candidates = [n?.taskId, n?.workflowCode, n?.workflowId, n?.orderCode, n?.targetId, n?.link?.itemId]
        .filter(Boolean)
        .map((x) => String(x).toUpperCase());
      candidates.forEach((c) => coveredCodes.add(c));
      extractCodes(`${n?.title || ""} ${n?.message || ""}`).forEach((c) => coveredCodes.add(c));
    }

    const feed: any[] = [];
    const emittedProposalSubmitKeys = new Set<string>();
    for (const rawN of storedList) {
      if (!rawN) continue;
      let titleText = String(rawN.title || "");
      let msgText = String(rawN.message || "");
      const combinedLower = `${titleText} ${msgText}`.toLowerCase();
      let evKey = rawN.eventKey;

      // Rà soát các thông báo lịch họp / nhắc họp / đề xuất bị gán nhầm eventKey "plan_weekly_submit" trước đây
      const isMeetingNotice =
        combinedLower.includes("thông báo lịch họp") ||
        combinedLower.includes("nhắc lịch họp") ||
        combinedLower.includes("[mời họp]") ||
        combinedLower.includes("[nhắc họp]");
      if (isMeetingNotice && evKey === "plan_weekly_submit") {
        evKey = undefined;
      }

      // Đồng bộ trạng thái đề xuất thực tế từ workspace_proposals cho thông báo trình duyệt cũ
      const metaPropId = String(rawN?.metadata?.proposalId || rawN?.targetId || "").toUpperCase();
      const matchedPropCode = extractCodes(`${titleText} ${msgText}`).find((c) => proposalByCode.has(c));
      let liveProp = (metaPropId && proposalById.get(metaPropId)) || (matchedPropCode ? proposalByCode.get(matchedPropCode) : undefined);

      // Kiểm tra nếu thông báo là "📝 Trình duyệt [MÃ]" nhưng mã đó trên máy chủ thuộc về một người đề xuất khác
      // (do máy chủ đã tự động cấp lại mã mới dedupeProposalCodes cho đơn bị trùng mã lúc gửi):
      const isProposalSubmitNotice = titleText.includes("Trình duyệt [");
      const senderNameNorm = normCompare(rawN?.sender?.name || rawN?.creator || "");
      const quotedTitleMatch = msgText.match(/vừa trình duyệt\s+"([^"]+)"/i);
      const quotedPropTitleNorm = normCompare(quotedTitleMatch?.[1] || "");

      if (
        isProposalSubmitNotice &&
        liveProp &&
        senderNameNorm &&
        normCompare(liveProp.requesterName) &&
        normCompare(liveProp.requesterName) !== senderNameNorm
      ) {
        // Mã trong thông báo đã thuộc về người khác! Tìm đúng đơn thật của senderNameNorm đã được cấp mã mới trên máy chủ
        const recodedProp = proposalsList.find(
          (p) =>
            p &&
            normCompare(p.requesterName) === senderNameNorm &&
            ((quotedPropTitleNorm && normCompare(p.title) === quotedPropTitleNorm) ||
              (Array.isArray(p.auditLogs) &&
                matchedPropCode &&
                p.auditLogs.some((log: any) => String(log?.detail || "").toUpperCase().includes(matchedPropCode))))
        );
        if (recodedProp) {
          liveProp = recodedProp;
          if (matchedPropCode && recodedProp.proposalCode) {
            titleText = titleText.replace(matchedPropCode, recodedProp.proposalCode);
            msgText = msgText.replace(matchedPropCode, recodedProp.proposalCode);
          }
        } else {
          // Không tìm thấy đơn tương ứng (thông báo mồ côi do trùng mã cũ) -> bỏ qua để không mở nhầm sang đơn của người khác
          continue;
        }
      }

      let syncedMetadata = rawN.metadata && typeof rawN.metadata === "object" ? { ...rawN.metadata } : undefined;
      let syncedLink = rawN.link ? { ...rawN.link } : undefined;
      let syncedAssignee = rawN.assignee;
      if (liveProp) {
        const realCode = String(liveProp.proposalCode || matchedPropCode || "");
        // Khử trùng nếu cùng 1 đơn đề xuất có 2 thông báo "Trình duyệt" (1 bản mã cũ trước khi recode và 1 bản mã mới sau khi recode)
        if (isProposalSubmitNotice && realCode) {
          const submitKey = `${liveProp.id || realCode}`;
          if (emittedProposalSubmitKeys.has(submitKey)) {
            continue;
          }
          emittedProposalSubmitKeys.add(submitKey);
        }

        const steps: any[] = Array.isArray(liveProp.steps) ? liveProp.steps : [];
        const activeStepIdx =
          steps.findIndex((s) => s?.status === "PENDING_NOW") >= 0
            ? steps.findIndex((s) => s?.status === "PENDING_NOW")
            : Number(liveProp.currentStepIndex ?? 0);
        const activeStep = steps[activeStepIdx] ?? steps.find((s) => s?.status === "PENDING_NOW");
        const isStillPending = liveProp.status === "PENDING";
        const currentApprover = isStillPending ? activeStep?.approverName || undefined : undefined;

        syncedAssignee = currentApprover;
        if (syncedLink && realCode) {
          syncedLink.itemId = realCode;
        }
        syncedMetadata = {
          ...(syncedMetadata || {}),
          entityType: "proposal",
          proposalId: liveProp.id,
          code: realCode,
          status: liveProp.status,
          isPendingApproval: isStillPending,
          approverName: currentApprover,
          requesterName: liveProp.requesterName || undefined,
        };

        // Cập nhật dòng trạng thái cuối câu của thông báo "Trình duyệt" theo đúng tiến độ thực tế hiện tại của phiếu
        if (isProposalSubmitNotice) {
          if (liveProp.status === "APPROVED" || liveProp.status === "EXECUTED") {
            msgText = msgText.replace(
              /Đang chờ\s+[^.]+\s+phê duyệt\s*\(Bước\s*\d+\/\d+\)\.?/i,
              `Đã được phê duyệt hoàn tất.`
            );
          } else if (liveProp.status === "REJECTED") {
            msgText = msgText.replace(
              /Đang chờ\s+[^.]+\s+phê duyệt\s*\(Bước\s*\d+\/\d+\)\.?/i,
              `Đã từ chối phê duyệt.`
            );
          } else if (liveProp.status === "RETURNED") {
            msgText = msgText.replace(
              /Đang chờ\s+[^.]+\s+phê duyệt\s*\(Bước\s*\d+\/\d+\)\.?/i,
              `Đang chờ người trình bổ sung / chỉnh sửa.`
            );
          } else if (isStillPending && currentApprover) {
            msgText = msgText.replace(
              /Đang chờ\s+[^.]+\s+phê duyệt\s*\(Bước\s*\d+\/\d+\)\.?/i,
              `Đang chờ ${currentApprover} phê duyệt (Bước ${activeStepIdx + 1}/${steps.length || 1}).`
            );
          }
        }
      }

      const hasExplicitNamedRecipients =
        (Array.isArray(rawN.targetEmployeeNames) && rawN.targetEmployeeNames.length > 0) ||
        (Array.isArray(rawN.targetEmployeeIds) && rawN.targetEmployeeIds.length > 0);

      const isRoutinePlanOrDaily =
        evKey === "plan_weekly_submit" ||
        evKey === "daily_report_submitted" ||
        rawN.category === "plan" ||
        rawN.category === "daily" ||
        titleText.includes("Lịch Công Tác / Điều Phối Tuần Mới");

      if (evKey) {
        const mRule = resolveMatrixRule(evKey, storedMatrix, Array.isArray(rawN.targetRoles) ? rawN.targetRoles : []);
        if (!mRule.enabled) continue;
        const cleanedRoles = hasExplicitNamedRecipients
          ? []
          : isRoutinePlanOrDaily
          ? mRule.targetRoles.filter((r: string) => {
              const rl = String(r || "").toLowerCase();
              return rl !== "admin" && rl !== "director";
            })
          : mRule.targetRoles;
        feed.push({
          ...rawN,
          title: titleText,
          message: msgText,
          assignee: syncedAssignee,
          link: syncedLink,
          eventKey: evKey,
          metadata: syncedMetadata,
          targetRoles: cleanedRoles,
          targetEmployeeNames: Array.from(
            new Set([
              ...(Array.isArray(rawN.targetEmployeeNames) ? rawN.targetEmployeeNames : []),
              ...(hasExplicitNamedRecipients ? [] : mRule.targetEmployeeNames),
            ])
          ),
          targetEmployeeIds: Array.from(
            new Set([
              ...(Array.isArray(rawN.targetEmployeeIds) ? rawN.targetEmployeeIds : []),
              ...(hasExplicitNamedRecipients ? [] : mRule.targetEmployeeIds),
            ])
          ),
        });
      } else {
        const cleanedRoles = hasExplicitNamedRecipients
          ? []
          : isRoutinePlanOrDaily && Array.isArray(rawN.targetRoles)
          ? rawN.targetRoles.filter((r: string) => {
              const rl = String(r || "").toLowerCase();
              return rl !== "admin" && rl !== "director";
            })
          : rawN.targetRoles;
        feed.push({
          ...rawN,
          title: titleText,
          message: msgText,
          assignee: syncedAssignee,
          link: syncedLink,
          eventKey: evKey,
          metadata: syncedMetadata,
          targetRoles: cleanedRoles,
        });
      }
    }

    // 1. Factory core.notification entries (cross-dept outbox events)
    // Dọn vĩnh viễn các thông báo sai lệch hiệu suất mẻ Kit cũ (đã tắt cơ chế tự tính hiệu suất không đúng thực tế)
    const falseYieldNotifIds: string[] = [];
    for (const fn of factoryNotifRes.rows) {
      const rawTitleBody = `${fn.title || ""} ${fn.body || ""}`;
      if (/Hiệu suất mẻ Kit\s+.+\s+nằm ngoài giới hạn chuẩn/i.test(rawTitleBody)) {
        if (fn.id) falseYieldNotifIds.push(String(fn.id));
        continue;
      }
      const category = inferFactoryCategory(fn.type, fn.link);
      const evKey = factoryNoticeKey(fn.type);
      const defaultRoles = resolveDefaultFactoryRoles(fn.type, category);
      const mRule = resolveMatrixRule(evKey, storedMatrix, defaultRoles);
      if (!mRule.enabled) continue;

      const parsedLink = extractTabFromLinkUrl(fn.link);
      const isReadOwn = Number(fn.user_id) === meId && Boolean(fn.read_at);
      const adminAllowedByMatrix = mRule.targetRoles.includes("admin") || mRule.targetRoles.includes("director");
      const recipientName = String(fn.recipient_name || "").trim();
      const recipientOrgCode = String(fn.recipient_org_code || "").trim();
      const prOrgCode = String(fn.pr_org_code || "").trim();
      const prStatus = String(fn.pr_status || "").trim().toUpperCase();
      const ioOrgCode = String(fn.io_org_code || "").trim();

      // Kiểm tra thông báo nhà máy có thực sự thuộc phòng ban / vai trò được nhận của người nhận không
      // (Loại bỏ các thông báo cũ trong core.notification từng gửi nhầm sang phòng khác do dùng chung quyền xem hoặc chưa khóa phạm vi phòng)
      const textCombined = `${fn.title || ""} ${fn.body || ""}`.toLowerCase();
      const isDirectlyNamedInText =
        Boolean(recipientName) &&
        (textCombined.includes(recipientName.toLowerCase()) ||
          mRule.targetEmployeeNames.some((nm) => nm.toLowerCase() === recipientName.toLowerCase()));
      const isDeptScopedRecipient = ["P-RD", "P-KIT", "P-OLIGO", "P-DEVICE", "P-IT"].includes(recipientOrgCode);
      const isCrossDeptPrNotice =
        String(fn.entity_type || "").toLowerCase() === "purchase_request" &&
        isDeptScopedRecipient &&
        Boolean(prOrgCode) &&
        prOrgCode !== recipientOrgCode;
      const isCrossDeptOrderNotice =
        String(fn.entity_type || "").toLowerCase() === "internal_order" &&
        isDeptScopedRecipient &&
        Boolean(ioOrgCode) &&
        ioOrgCode !== recipientOrgCode;
      if (!isDirectlyNamedInText && (isCrossDeptPrNotice || isCrossDeptOrderNotice)) {
        continue;
      }

      const allowedDeptOrgCodes = new Set(
        TECHNICAL_MATRIX_ROLES.filter((r) => mRule.targetRoles.includes(r.code) && r.orgUnitCode).map((r) => r.orgUnitCode!)
      );
      const hasUnscopedMatrixRole = mRule.targetRoles.some((rc) => {
        if (rc === "admin" || rc === "director") return admin;
        const techRole = TECHNICAL_MATRIX_ROLES.find((r) => r.code === rc);
        return techRole ? !techRole.orgUnitCode : true;
      });
      const isRecipientInAllowedDept =
        !recipientOrgCode ||
        allowedDeptOrgCodes.size === 0 ||
        allowedDeptOrgCodes.has(recipientOrgCode) ||
        hasUnscopedMatrixRole ||
        isDirectlyNamedInText;

      if (!admin && !isRecipientInAllowedDept) {
        continue;
      }

      const includeRecipientAsPersonalTarget =
        Boolean(recipientName) &&
        isRecipientInAllowedDept &&
        (Number(fn.user_id) === meId || !admin || adminAllowedByMatrix || mRule.targetEmployeeNames.includes(recipientName));
      const isRowOwnedByCurrentUser = Number(fn.user_id) === meId;
      const targetEmpNames = Array.from(
        new Set([
          ...(recipientName ? [recipientName] : []),
          ...(isRowOwnedByCurrentUser && me.full_name ? [String(me.full_name).trim()] : []),
          ...(isRowOwnedByCurrentUser ? mRule.targetEmployeeNames : []),
        ].filter(Boolean))
      );

      const inferredFactory = inferFactoryDeepLink(fn.type, fn.entity_type, fn.title);
      const codeFromTitle = extractCodes(`${fn.title || ""} ${fn.body || ""}`)[0];
      const resolvedTab = parsedLink?.tab || inferredFactory.tab;
      const resolvedSubTab = parsedLink?.subTab || inferredFactory.subTab;
      const resolvedItemId = parsedLink?.itemId || fn.entity_id || codeFromTitle || undefined;

      // Kiểm tra trạng thái hiện tại của ELN / Đề xuất nếu thông báo cũ là thông báo chờ duyệt
      const liveElnStatus =
        (fn.entity_id && elnStatusByCode.get(String(fn.entity_id).toUpperCase())) ||
        (codeFromTitle && elnStatusByCode.get(String(codeFromTitle).toUpperCase())) ||
        "";
      const isElnAlreadyResolved =
        String(fn.entity_type || "").toLowerCase() === "rd_experiment" &&
        Boolean(liveElnStatus) &&
        liveElnStatus !== "SUBMITTED";
      const isPrAlreadyResolved =
        String(fn.entity_type || "").toLowerCase() === "purchase_request" &&
        Boolean(prStatus) &&
        ((String(fn.type || "").toUpperCase() === "PURCHASE_REQUEST_SUBMIT" && prStatus !== "SUBMITTED") ||
          (String(fn.type || "").toUpperCase() === "PURCHASE_REQUEST_ESCALATE" && prStatus !== "PENDING_BOD"));

      const isFactoryApprovalEvent =
        !isElnAlreadyResolved &&
        !isPrAlreadyResolved &&
        !includeRecipientAsPersonalTarget === false &&
        (/(?:RD_IDEA_SUBMIT|RD_IDEA_COMPLETE_EVALUATION|RD_PROJECT_GATE_SUBMIT|RD_EXPERIMENT_SUBMIT|RD_TECH_TRANSFER_SUBMIT|WORK_PLAN_SUBMIT|DEVICE_ECO_SUBMIT_APPROVAL|DEVICE_UNIT_TO_FQC|RD_SW_PROBLEM_FIX|RD_SW_VALIDATION_COMPLETE_PQ|KIT_BOM_SUBMIT_REVIEW|KIT_ROUTING_SUBMIT_REVIEW|KIT_PRODUCTION_STEP_COMPLETE_FOR_CHECK|KIT_IPC_GATE_REQUEST|KIT_PRODUCTION_ORDER_PASS_QC|QC_TEST_SUBMIT_RESULTS|NCR_PROPOSE|NCR_QA_APPROVE_CONCESSION|QMS_CONTROLLED_DOCUMENT_SUBMIT_REVIEW|PURCHASE_REQUEST_SUBMIT|PURCHASE_REQUEST_ESCALATE)$/i.test(
          String(fn.type || "")
        ) ||
          /chờ duyệt|chờ phê duyệt|chờ xem xét|chờ hội đồng xét duyệt|chờ tiếp nhận|chờ kiểm tra độc lập|chờ qa giải phóng|trình bgđ phê duyệt/i.test(
            `${fn.title || ""} ${fn.body || ""}`
          ));

      feed.push({
        id: `FN-${fn.id}`,
        title: fn.title,
        message: fn.body || fn.title,
        type: /REJECT|FAIL|HOLD|KILL|SHORTAGE|MISMATCH|CONFLICT/i.test(fn.type) ? "warning" : "info",
        category,
        eventKey: evKey,
        createdAt: toIso(fn.created_at),
        readBy: isReadOwn ? [...meReaderKeys] : [],
        sender: { name: "Hệ thống Nhà máy (ISO 13485)" },
        // Chỉ gán targetRoles cho bản ghi của chính user đang đăng nhập; bản ghi của user khác chỉ hiển thị khi chọn xem "Tất cả" hoặc chọn đích danh nhân sự đó
        targetRoles: isRowOwnedByCurrentUser ? mRule.targetRoles.filter((r: string) => r !== "admin" && r !== "director") : [],
        targetEmployeeNames: targetEmpNames.length > 0 ? targetEmpNames : undefined,
        targetEmployeeIds: isRowOwnedByCurrentUser && mRule.targetEmployeeIds.length > 0 ? mRule.targetEmployeeIds : undefined,
        assignee: isFactoryApprovalEvent && recipientName ? recipientName : undefined,
        targetId: fn.entity_id || codeFromTitle || fn.id,
        orderCode: codeFromTitle || undefined,
        metadata: {
          entityType: fn.entity_type || undefined,
          entityId: fn.entity_id || undefined,
          code: codeFromTitle || undefined,
          noticeType: fn.type || undefined,
          recipientUserId: fn.user_id,
          recipientName: recipientName || undefined,
          isPendingApproval: isFactoryApprovalEvent,
          approverName: isFactoryApprovalEvent && recipientName ? recipientName : undefined,
        },
        link: {
          tab: resolvedTab,
          subTab: resolvedSubTab,
          itemId: resolvedItemId,
        },
        linkUrl: fn.link || undefined,
      });
    }
    if (falseYieldNotifIds.length > 0) {
      void query(
        "DELETE FROM core.notification WHERE id = ANY($1::uuid[]) OR body ILIKE '%Hiệu suất mẻ Kit%nằm ngoài giới hạn chuẩn%'",
        [falseYieldNotifIds]
      ).catch(() => {});
    }

    // 2. Live Company Tasks
    for (const t of tasksRes.rows) {
      const codeUpper = String(t.task_code || "").toUpperCase();
      if (codeUpper && coveredCodes.has(codeUpper)) continue;
      const evKey = t.status === "DONE" ? "task_status_updated" : "task_assigned";
      const mRule = resolveMatrixRule(evKey, storedMatrix, t.status === "DONE" ? ["admin", "sales_head"] : ["admin"]);
      if (!mRule.enabled) continue;
      const assignees = splitNames(t.assignee_name);
      const statusLabel = TASK_STATUS_VI[t.status] || t.status;
      const taskTargetNames = Array.from(
        new Set([...assignees, ...(t.created_by_name ? [t.created_by_name] : []), ...mRule.targetEmployeeNames].filter(Boolean))
      );
      feed.push({
        id: `LIVE-TASK-${t.id}`,
        title: `💼 Công việc ${t.task_code || `#${t.id}`} [${statusLabel}]`,
        message: `${t.title}${assignees.length ? ` · Phụ trách: ${assignees.join(", ")}` : ""}${t.department ? ` (${t.department})` : ""}`,
        type: t.status === "DONE" ? "success" : "info",
        category: "task",
        eventKey: evKey,
        createdAt: toIso(t.updated_at || t.created_at),
        readBy: [],
        sender: { name: t.created_by_name || assignees[0] || "Điều hành công việc" },
        targetEmployeeNames: taskTargetNames,
        targetEmployeeIds: mRule.targetEmployeeIds.length > 0 ? mRule.targetEmployeeIds : undefined,
        assignee: assignees[0] || undefined,
        assignees,
        creator: t.created_by_name || undefined,
        recipientDept: t.department || undefined,
        targetRoles: taskTargetNames.length > 0 ? [] : mRule.targetRoles,
        taskId: t.task_code || String(t.id),
        link: { tab: "workspace", subTab: "tasks", itemId: t.task_code || String(t.id) },
      });
    }

    // 3. Live Cross-Dept Workflows
    for (const w of wfRes.rows) {
      const codeUpper = String(w.workflow_code || "").toUpperCase();
      if (codeUpper && coveredCodes.has(codeUpper)) continue;
      const mRule = resolveMatrixRule("workflow_cross_dept", storedMatrix, ["admin"]);
      if (!mRule.enabled) continue;
      const names = Array.from(new Set([...splitNames(w.assignee_name), ...splitNames(w.requester_name), ...mRule.targetEmployeeNames]));
      const statusLabel = WF_STATUS_VI[w.status] || w.status;
      feed.push({
        id: `LIVE-WF-${w.id}`,
        title: `🔁 Luân chuyển ${w.workflow_code || `#${w.id}`} [${statusLabel}]`,
        message: `${w.title}${w.requester_dept && w.target_dept ? ` (${w.requester_dept} → ${w.target_dept})` : ""}`,
        type: w.status === "COMPLETED" ? "success" : w.status === "REJECTED" ? "warning" : "info",
        category: "task",
        eventKey: "workflow_cross_dept",
        createdAt: toIso(w.updated_at || w.created_at),
        readBy: [],
        sender: { name: w.requester_name || "Quy trình phối hợp" },
        targetEmployeeNames: names,
        targetEmployeeIds: mRule.targetEmployeeIds.length > 0 ? mRule.targetEmployeeIds : undefined,
        assignee: splitNames(w.assignee_name)[0] || undefined,
        assignees: splitNames(w.assignee_name),
        creator: w.requester_name || undefined,
        recipientDept: w.target_dept || w.requester_dept || undefined,
        targetRoles: names.length > 0 ? [] : mRule.targetRoles,
        workflowId: w.id,
        workflowCode: w.workflow_code || undefined,
        link: { tab: "workspace", subTab: "workflows", itemId: w.workflow_code || String(w.id) },
      });
    }

    // 4. Live Proposals (workspace_proposals)
    const sortedProposals = [...proposalsList]
      .filter((p) => p && p.status && p.status !== "DRAFT" && p.status !== "WITHDRAWN")
      .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime())
      .slice(0, 40);
    for (const p of sortedProposals) {
      const code = String(p.proposalCode || p.id || "");
      if (code && coveredCodes.has(code.toUpperCase())) continue;
      const steps: any[] = Array.isArray(p.steps) ? p.steps : [];
      const activeStep = steps[Number(p.currentStepIndex ?? 0)] ?? steps.find((s) => s.status === "PENDING_NOW");
      const targetNames = Array.from(
        new Set([
          ...splitNames(p.requesterName),
          ...splitNames(activeStep?.approverName),
          ...splitNames(p.executorName),
          ...(Array.isArray(p.followers) ? p.followers : []),
        ])
      );
      const statusLabel = PROPOSAL_STATUS_VI[p.status] || p.status;
      const isPropPending = p.status === "PENDING";
      feed.push({
        id: `LIVE-PROP-${p.id || code}`,
        title: `📝 Đề xuất ${code} [${statusLabel}]`,
        message: `${p.title || p.templateName || "Phiếu đề xuất"}${activeStep?.approverName ? ` · Chờ duyệt: ${activeStep.approverName}` : ""}`,
        type: p.status === "APPROVED" || p.status === "EXECUTED" ? "success" : p.status === "REJECTED" ? "warning" : "info",
        category: "task",
        createdAt: toIso(p.updatedAt || p.createdAt),
        readBy: [],
        sender: { name: p.requesterName || "Đề xuất & Phê duyệt" },
        targetEmployeeNames: targetNames,
        assignee: activeStep?.approverName || undefined,
        creator: p.requesterName || undefined,
        recipientDept: activeStep?.dept || p.requesterDept || undefined,
        targetRoles: [],
        targetId: code || String(p.id),
        metadata: {
          entityType: "proposal",
          status: p.status,
          isPendingApproval: isPropPending,
          approverName: activeStep?.approverName || undefined,
          requesterName: p.requesterName || undefined,
        },
        link: { tab: "workspace", subTab: "proposals", itemId: code || String(p.id) },
      });
    }

    // 5. Live Daily Reports
    for (const d of dailyRes.rows) {
      const mRule = resolveMatrixRule("daily_report_submitted", storedMatrix, ["sales_head", "app_head"]);
      if (!mRule.enabled) continue;
      const cleanedDailyRoles = mRule.targetRoles.filter((r: string) => {
        const rl = String(r || "").toLowerCase();
        return rl !== "admin" && rl !== "director";
      });
      const ts = toIso(d.created_at, d.log_date ? `${String(d.log_date).slice(0, 10)}T17:00:00+07:00` : undefined);
      const preview = String(d.work_content || d.result || "Đã nộp báo cáo công việc ngày").slice(0, 140);
      feed.push({
        id: `LIVE-DAILY-${d.id}`,
        title: `🗒️ Nhật ký ngày ${String(d.log_date || "").slice(0, 10)} — ${d.employee_name || "Nhân sự"}`,
        message: `${preview}${d.department ? ` (${d.department})` : ""}`,
        type: "info",
        category: "daily",
        eventKey: "daily_report_submitted",
        createdAt: ts,
        readBy: [],
        sender: { name: d.employee_name || "Nhân viên" },
        targetEmployeeNames: Array.from(new Set([...(d.employee_name ? [d.employee_name] : []), ...mRule.targetEmployeeNames])),
        targetEmployeeIds: mRule.targetEmployeeIds.length > 0 ? mRule.targetEmployeeIds : undefined,
        creator: d.employee_name || undefined,
        recipientDept: d.department || undefined,
        targetRoles: cleanedDailyRoles,
        link: { tab: "workspace", subTab: "reports", itemId: String(d.id) },
      });
    }

    // 6. Recent Factory R&D / Software Projects & ELN
    for (const p of rdProjectsRes.rows) {
      const codeUpper = String(p.code || "").toUpperCase();
      if (codeUpper && coveredCodes.has(codeUpper)) continue;
      const isSw = p.target_domain === "SOFTWARE";
      const evKey = "factory_rd_idea_approve";
      const mRule = resolveMatrixRule(evKey, storedMatrix, [isSw ? "factory_device" : "factory_rd"]);
      if (!mRule.enabled) continue;
      feed.push({
        id: `LIVE-RD-PRJ-${p.id}`,
        title: `${isSw ? "💻 Dự án Phần mềm" : "🧬 Đề tài R&D"} ${p.code} (${p.current_stage})`,
        message: `${p.name}${p.leader_name ? ` · Chủ nhiệm: ${p.leader_name}` : ""} · TT: ${p.status}`,
        type: p.status === "TRANSFERRED" ? "success" : "info",
        category: isSw ? "factory_device" : "factory_rd",
        eventKey: evKey,
        createdAt: toIso(p.updated_at || p.created_at),
        readBy: [],
        sender: { name: p.leader_name || p.dept_name || "R&D" },
        targetEmployeeNames: Array.from(new Set([...(p.leader_name ? [p.leader_name] : []), ...mRule.targetEmployeeNames])),
        targetEmployeeIds: mRule.targetEmployeeIds.length > 0 ? mRule.targetEmployeeIds : undefined,
        recipientDept: p.dept_name || (isSw ? "Kỹ thuật – Thiết bị" : "Nghiên cứu R&D"),
        targetRoles: mRule.targetRoles,
        targetId: p.code,
        orderCode: p.code,
        metadata: { entityType: "rd_project", entityId: p.id, code: p.code },
        link: { tab: isSw ? "factory-it" : "factory-rd", subTab: "projects", itemId: p.id },
      });
    }

    for (const e of rdExpRes.rows) {
      const codeUpper = String(e.code || "").toUpperCase();
      if (codeUpper && coveredCodes.has(codeUpper)) continue;
      const evKey = e.status === "APPROVED" ? "factory_rd_experiment_approve" : e.status === "RETURNED" ? "factory_rd_experiment_return" : "factory_rd_experiment_submit";
      const mRule = resolveMatrixRule(evKey, storedMatrix, ["factory_rd"]);
      if (!mRule.enabled) continue;
      feed.push({
        id: `LIVE-RD-ELN-${e.id}`,
        title: `🧪 Nhật ký Thí nghiệm ELN ${e.code} [${e.status}]`,
        message: `${e.title}${e.performer_name ? ` · Thực hiện: ${e.performer_name}` : ""}`,
        type: e.status === "APPROVED" ? "success" : "info",
        category: "factory_rd",
        eventKey: evKey,
        createdAt: toIso(e.updated_at || e.created_at),
        readBy: [],
        sender: { name: e.performer_name || "Phòng R&D" },
        targetEmployeeNames: Array.from(new Set([...(e.performer_name ? [e.performer_name] : []), ...mRule.targetEmployeeNames])),
        targetEmployeeIds: mRule.targetEmployeeIds.length > 0 ? mRule.targetEmployeeIds : undefined,
        recipientDept: "Nghiên cứu R&D",
        targetRoles: mRule.targetRoles,
        targetId: e.id,
        orderCode: e.code,
        creator: e.performer_name || undefined,
        metadata: {
          entityType: "rd_experiment",
          entityId: e.id,
          code: e.code,
          status: e.status,
          isPendingApproval: e.status === "SUBMITTED",
          requesterName: e.performer_name || undefined,
        },
        link: { tab: "factory-rd", subTab: "eln", itemId: e.id },
      });
    }

    // 6b. Live Customer Incidents / Complaints (customer_incidents) -> tự động thông báo cho QA/QC & Quản lý Khối Kỹ thuật
    try {
      const recentIncidents = (
        await query(
          `SELECT id, incident_code, customer_name, organization, product_code, product_name, lot_number,
                  severity, current_step, status, reported_by, handled_by, updated_at, created_at
             FROM customer_incidents
            WHERE COALESCE(updated_at, created_at) >= NOW() - INTERVAL '30 days'
            ORDER BY COALESCE(updated_at, created_at) DESC
            LIMIT 25`
        )
      ).rows;
      for (const inc of recentIncidents) {
        const isDone = String(inc.current_step || "") === "Completed" || String(inc.status || "") === "RESOLVED";
        const stepLabel = isDone ? "Hoàn thành" : String(inc.current_step || "Step1");
        feed.push({
          id: `LIVE-CUST-INC-${inc.id}-${stepLabel}`,
          title: `🚨 Khiếu nại / Sự cố KH ${inc.incident_code} (${stepLabel})`,
          message: `${inc.organization || inc.customer_name} · SP: ${inc.product_code || "—"}${inc.lot_number ? ` · Lô: ${inc.lot_number}` : ""}${inc.handled_by ? ` · Phụ trách: ${inc.handled_by}` : ""}`,
          type: isDone ? "success" : String(inc.severity || "").toUpperCase() === "HIGH" || String(inc.severity || "").toUpperCase() === "CRITICAL" ? "error" : "warning",
          category: "factory_qms",
          eventKey: "customer_incident_update",
          createdAt: toIso(inc.updated_at || inc.created_at),
          readBy: [],
          sender: { name: inc.handled_by || inc.reported_by || "Kinh doanh / Application" },
          recipientDept: "QA/QC",
          targetRoles: [
            "admin",
            "director",
            "qa_lead",
            "qa_staff",
            "factory_manager",
            "kit_lead",
            "oligo_lead",
            "device_lead",
            "rd_lead",
            "factory_wh",
          ],
          targetId: String(inc.incident_code),
          orderCode: inc.incident_code,
          metadata: {
            entityType: "customer_incident",
            entityId: String(inc.incident_code),
            code: inc.incident_code,
            status: inc.status || inc.current_step,
          },
          link: { tab: "factory-qa", subTab: "customer_incidents", itemId: String(inc.incident_code) },
        });
      }
    } catch {
      // Ignore if customer_incidents table unavailable
    }

    // 7. Automatic Birthday Greeting & Upcoming Birthday Reminder Notifications (Vietnam Timezone)
    const vnNowStr = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const [vnYearStr, vnMonthStr, vnDayStr] = vnNowStr.split("-");
    const vnYear = Number(vnYearStr);
    const vnMonth = Number(vnMonthStr);
    const vnDay = Number(vnDayStr);
    const todayUtcMs = Date.UTC(vnYear, vnMonth - 1, vnDay);
    const ALL_COMPANY_ROLES = [
      "admin",
      "director",
      "hr_admin",
      "sales_head",
      "sales_rep",
      "app_head",
      "app_engineer",
      "warehouse_lead",
      "warehouse_staff",
      "procurement_lead",
      "procurement_staff",
      "accountant_head",
      "accountant",
      "legal_head",
      "legal_staff",
      "qa_qc_lead",
      "qa_qc",
      "rd_head",
      "rd_staff",
      "kit_head",
      "kit_staff",
      "oligo_head",
      "oligo_staff",
      "device_head",
      "device_staff",
      "factory_qa",
      "factory_rd",
      "factory_kit",
      "factory_oligo",
      "factory_device",
      "factory_wh",
      "factory_purchase",
      "factory_intake",
    ];

    for (const p of birthdaysRes.rows) {
      const dobStr = String(p.date_of_birth || "").slice(0, 10);
      const m = dobStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) continue;
      const bMonth = Number(m[2]);
      const bDay = Number(m[3]);
      let nextBdayUtcMs = Date.UTC(vnYear, bMonth - 1, bDay);
      if (nextBdayUtcMs < todayUtcMs) {
        nextBdayUtcMs = Date.UTC(vnYear + 1, bMonth - 1, bDay);
      }
      const daysUntil = Math.round((nextBdayUtcMs - todayUtcMs) / 86400000);
      const ddMm = `${String(bDay).padStart(2, "0")}/${String(bMonth).padStart(2, "0")}`;

      if (daysUntil === 0) {
        const mRule = resolveMatrixRule("hr_birthday_celebration", storedMatrix, ALL_COMPANY_ROLES);
        if (!mRule.enabled) continue;
        const targetNames = Array.from(
          new Set([
            ...(p.full_name ? [String(p.full_name).trim()] : []),
            ...(me.full_name ? [String(me.full_name).trim()] : []),
            ...mRule.targetEmployeeNames,
          ].filter(Boolean))
        );
        feed.push({
          id: `LIVE-BIRTHDAY-${vnYear}-${p.employee_code || p.id}`,
          title: `🎂 Chúc mừng sinh nhật ${p.full_name} (${ddMm})!`,
          message: `Hôm nay là sinh nhật của ${p.full_name} (${p.position || "Cán bộ nhân viên"} — ${p.department || "ABT"}). Chúc Anh/Chị tuổi mới thật nhiều sức khỏe, niềm vui và thành công rực rỡ cùng đại gia đình ABT! 🎉💐`,
          type: "success",
          category: "system",
          eventKey: "hr_birthday_celebration",
          createdAt: `${vnNowStr}T08:00:00+07:00`,
          readBy: [],
          sender: { name: "Hành Chính Nhân Sự & Văn Hóa ABT" },
          targetRoles: mRule.targetRoles,
          targetEmployeeNames: targetNames,
          targetEmployeeIds: mRule.targetEmployeeIds.length > 0 ? mRule.targetEmployeeIds : undefined,
          recipientDept: p.department || undefined,
          link: { tab: "chat" },
        });
      } else if (daysUntil >= 1 && daysUntil <= 3) {
        const mRule = resolveMatrixRule("hr_birthday_celebration", storedMatrix, ["admin", "hr_admin"]);
        if (!mRule.enabled) continue;
        feed.push({
          id: `LIVE-BIRTHDAY-UPCOMING-${vnYear}-${p.employee_code || p.id}`,
          title: `🎉 Sắp đến sinh nhật ${p.full_name} (${ddMm} — còn ${daysUntil} ngày)`,
          message: `Sinh nhật của ${p.full_name} (${p.position || "Chuyên viên"} — ${p.department || "ABT"}) vào ngày ${ddMm}/${vnYear}. Hãy chuẩn bị lời chúc mừng sinh nhật!`,
          type: "info",
          category: "system",
          eventKey: "hr_birthday_celebration",
          createdAt: `${vnNowStr}T07:30:00+07:00`,
          readBy: [],
          sender: { name: "Hành Chính Nhân Sự & Văn Hóa ABT" },
          targetRoles: mRule.targetRoles,
          targetEmployeeNames: mRule.targetEmployeeNames.length > 0 ? mRule.targetEmployeeNames : undefined,
          targetEmployeeIds: mRule.targetEmployeeIds.length > 0 ? mRule.targetEmployeeIds : undefined,
          recipientDept: p.department || undefined,
          link: { tab: "settings", subTab: "personnel" },
        });
      }
    }

    // Merge persisted read receipts onto every item, sort newest first, cap 250
    const seenIds = new Set<string>();
    const normalized = feed
      .filter((item) => {
        if (!item?.id || seenIds.has(item.id)) return false;
        seenIds.add(item.id);
        return true;
      })
      .map((item) => {
        const persistedReaders = Array.isArray(receipts[item.id]) ? receipts[item.id] : [];
        const mergedReaders = Array.from(
          new Set([...(Array.isArray(item.readBy) ? item.readBy : []), ...persistedReaders].filter(Boolean))
        );
        return { ...item, readBy: mergedReaders };
      })
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
      .slice(0, 250);

    return NextResponse.json({ notifications: normalized });
  } catch (error: any) {
    console.error("[Notifications Feed GET Error]:", error);
    return apiErrorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const me = await getAuthorizedUser(req);
    if (!me) return unauthorizedResponse();
    setAuditActor(me);
    const body = await req.json().catch(() => ({}));

    if (body?.action === "mark_read") {
      const ids: string[] = Array.isArray(body.ids)
        ? body.ids.map((x: unknown) => String(x || "").trim()).filter(Boolean).slice(0, 300)
        : [];
      if (ids.length === 0) return NextResponse.json({ ok: true });

      const rawReaderKeys: string[] = Array.isArray(body.readerKeys)
        ? body.readerKeys.map((x: unknown) => String(x || "").trim()).filter(Boolean)
        : [];
      const fallbackKeys = [(me as any).email, me.username, me.full_name]
        .map((s) => String(s || "").trim())
        .filter(Boolean);
      const readerKeys = Array.from(
        new Set(
          [...rawReaderKeys, ...fallbackKeys].filter(
            (k) => k && k !== "current_viewer" && k !== "mine_viewer"
          )
        )
      );

      await withTransaction(async (c) => {
        const curRes = await c.query(
          "SELECT data FROM app_storage WHERE key = 'notification_read_receipts' FOR UPDATE"
        );
        const cur: Record<string, string[]> =
          curRes.rows[0]?.data && typeof curRes.rows[0].data === "object" && !Array.isArray(curRes.rows[0].data)
            ? { ...curRes.rows[0].data }
            : {};

        for (const id of ids) {
          const prev = Array.isArray(cur[id])
            ? cur[id].filter((k) => k && k !== "current_viewer" && k !== "mine_viewer")
            : [];
          delete cur[id]; // Move to newest position in key order so LRU eviction never drops recently read items
          cur[id] = Array.from(new Set([...prev, ...readerKeys]));
        }

        // Keep at most 2000 newest receipt entries
        const keys = Object.keys(cur);
        if (keys.length > 2000) {
          for (const drop of keys.slice(0, keys.length - 2000)) {
            delete cur[drop];
          }
        }

        await c.query(
          `INSERT INTO app_storage (key, data, version, updated_at)
           VALUES ('notification_read_receipts', $1, 1, now())
           ON CONFLICT (key) DO UPDATE
             SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
          [JSON.stringify(cur)]
        );

        // Đồng thời cập nhật mảng readBy trên chính thông báo trong tbr_activity_notifications
        // để không bao giờ bị mất trạng thái đã đọc kể cả khi danh sách thông báo rất dài
        const actIdsSet = new Set(ids);
        const actRes = await c.query(
          "SELECT data FROM app_storage WHERE key = 'tbr_activity_notifications' FOR UPDATE"
        );
        const actList: any[] = Array.isArray(actRes.rows[0]?.data) ? actRes.rows[0].data : [];
        let actChanged = false;
        const nextActList = actList.map((n: any) => {
          if (!n || !actIdsSet.has(String(n.id || ""))) return n;
          const existingRead: string[] = Array.isArray(n.readBy)
            ? n.readBy.filter((k: string) => k && k !== "current_viewer" && k !== "mine_viewer")
            : [];
          const mergedRead = Array.from(new Set([...existingRead, ...readerKeys]));
          if (mergedRead.length !== existingRead.length) actChanged = true;
          return { ...n, readBy: mergedRead };
        });
        if (actChanged) {
          await c.query(
            `UPDATE app_storage
                SET data = $1::jsonb, version = COALESCE(version, 1) + 1, updated_at = now()
              WHERE key = 'tbr_activity_notifications'`,
            [JSON.stringify(nextActList)]
          );
        }
      });

      const factoryUuids = ids
        .filter((id) => id.startsWith("FN-"))
        .map((id) => id.slice(3))
        .filter((uuid) => /^[0-9a-f-]{36}$/i.test(uuid));
      if (factoryUuids.length > 0) {
        await withFactoryTx((tx) => markFactoryNotificationsRead(tx, Number(me.id), factoryUuids)).catch(() => {});
      }

      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
  } catch (error: any) {
    console.error("[Notifications Feed POST Error]:", error);
    return apiErrorResponse(error);
  }
}
