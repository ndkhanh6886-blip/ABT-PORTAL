import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse } from "@/backend/services/apiErrors";
import { query, logAudit, withTransaction, httpErrorStatus, HttpError } from "@/backend/db/db";
import { getAuthorizedUser, getCatalogAccess, isAdminUser, unauthorizedResponse, forbiddenResponse, setAuditActor } from "@/backend/services/authz";
import { canWriteCatalog, filterCatalogForRead } from "@/shared/catalogPriceAccess";
import { applyStoragePatch, StoragePatch, itemIdentity, mergeConcurrentItemArrays } from "@/backend/services/storagePatch";
import { enforceApprovalGuards } from "@/backend/services/approvalGuard";
import { hasPermission } from "@/backend/services/permissions";
import { stripCostFields } from "@/backend/services/costVisibility";
import { CATALOG_KEY, readCatalog, catalogVersion, applyCatalogPatch, replaceCatalog, type CatalogRejectedChange } from "@/backend/services/catalogStore";
import { EMBEDDED_FILE_KEYS, externalizeDataUrls } from "@/backend/services/externalizeDataUrls";
import { describeAttachmentChanges, type AttachmentAuditEntry } from "@/backend/services/legalAttachmentAudit";
import {
  PROTECTED_PROPOSAL_KEY,
  limitProposalDeletes,
  keepMissingProposals,
  dedupeProposalCodes,
  filterReadableProposalsForUser,
  preserveRedactedProposalFields,
  enforceProposalWriteGuards,
  filterAuthorizedProposalDeletes,
  recoverMissingNonLeaveProposals,
  mergeProposalsIntoArchive,
} from "@/backend/services/proposalStoreGuard";
import type { AuthorizedUser } from "@/backend/services/authz";
import { syncCatalogSuppliersAndProducts } from "@/backend/services/supplierCatalogSync";
import { withoutDeletedOrders } from "@/backend/services/deletedOrders";
import { dedupeWeeklyScheduleList } from "@/backend/services/workspaceTasks";
import {
  PROTECTED_WEEKLY_SCHEDULE_KEY,
  WEEKLY_SCHEDULE_ARCHIVE_KEY,
  DELETED_WEEKLY_SCHEDULE_KEY,
  filterAuthorizedWeeklyScheduleDeletes,
  limitWeeklyScheduleDeletes,
  keepMissingWeeklySchedules,
  mergeWeeklySchedulesIntoArchive,
  recoverWipedWeeklySchedulesFromNotifications,
} from "@/backend/services/weeklyScheduleStoreGuard";

/** Keys holding secrets or per-user permissions: readable / writable by administrators only. */
function isSensitiveKey(key: string) {
  return key === "zalo_gateway_config" || key.startsWith("user_permissions_") || key === "session_secret";
}

/**
 * Who may read / write each app_storage collection: the permission of the module that owns it.
 * null = any signed-in user, [] = administrators only.
 */
type KeyPolicy = { read: string[] | null; write: string[] | null };
function keyPolicy(key: string): KeyPolicy {
  if (isSensitiveKey(key)) return { read: [], write: [] };
  if (
    key.startsWith("personnel_") ||
    key.startsWith("integrity_") ||
    key.startsWith("migration_") ||
    key.startsWith("report_") ||
    key.startsWith("deleted_")
  ) {
    return { read: null, write: [] };
  }
  if (key.startsWith("legal_")) {
    return {
      read: ["legal.view", "sales.view", "procurement.view", "finance.view"],
      write: ["legal.view", "legal.approve", "sales.view", "procurement.view"],
    };
  }
  if (key === "lab_app_tasks") return { read: ["application.view", "sales.view"], write: ["application.view", "sales.view"] };
  if (key === "shared_app_requests") return { read: ["sales.view", "application.view"], write: ["sales.view", "application.view"] };
  if (key.startsWith("lab_app_") || key.startsWith("app_")) return { read: ["application.view"], write: ["application.view"] };
  if (key === "org_department_positions" || key === "org_position_assignments" || key === "system_notification_matrix") {
    return { read: null, write: ["settings.view"] };
  }
  if (key === "sales_company_config") return { read: null, write: ["settings.view", "sales.approve_discount"] };
  // Danh sách phương thức thanh toán (chi tiền NCC / thu tiền): ai cũng đọc, chỉ Quản trị viên sửa
  if (key === "finance_payment_methods") return { read: null, write: ["settings.view"] };
  // Danh mục sản phẩm thương mại dùng chung giữa Kinh doanh, Kho, Cung ứng & Application
  if (key === "sales_commercial_products") {
    return {
      read: ["sales.view", "warehouse.view", "procurement.view", "application.view", "legal.view", "finance.view"],
      write: ["sales.view", "sales.create", "sales.edit", "warehouse.view", "warehouse.inbound", "procurement.view", "procurement.create_pr"],
    };
  }
  if (key === "customer_industry_groups" || key.startsWith("sales_")) return { read: ["sales.view"], write: ["sales.view"] };
  // Bảng việc / lịch / thông báo dùng chung toàn công ty: mọi nhân viên đã đăng nhập
  if (key.startsWith("unified_") || key === "tbr_activity_notifications") return { read: null, write: null };
  if (key === "tbr_rfid_tags_list") return { read: null, write: ["warehouse.view"] };
  // Đề xuất & phê duyệt (tờ trình, đơn nghỉ phép DXNP...) và biểu mẫu đề xuất / quy trình dùng chung:
  // Trước đây rơi vào mặc định "chỉ Quản trị viên ghi": đơn hoặc biểu mẫu của nhân viên bị từ chối lưu trên server.
  if (key === "workspace_proposals" || key === "workspace_proposal_templates" || key === "workspace_custom_workflow_templates") {
    return { read: null, write: null };
  }
  // Quỹ ngày phép năm còn lại do phòng Hành chính - Nhân sự quản lý: mọi nhân viên đọc, Nhân sự / Quản trị viên ghi
  if (key === "workspace_hr_leave_quotas") {
    return { read: null, write: ["settings.view", "hr.manage", "hr.view"] };
  }
  // Danh mục phân loại công việc: mọi người đọc, Quản trị viên sửa
  if (key === "workspace_task_categories") return { read: null, write: ["settings.view"] };
  // Khối dữ liệu chưa khai báo quyền: ai cũng đọc được nhưng chỉ Quản trị viên được ghi
  // (trước đây mọi nhân viên đều ghi đè được toàn bộ khối)
  return { read: null, write: [] };
}

function isHrDepartmentUser(me: AuthorizedUser): boolean {
  const raw = `${me.department || ""} ${me.role || ""}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
  return /(nhan\s*su|hanh\s*chinh|hc\s*-?\s*ns|\bhr\b|ke\s*toan)/i.test(raw);
}

function allowedBy(me: AuthorizedUser, perms: string[] | null, key?: string) {
  if (perms === null) return true;
  if (isAdminUser(me)) return true;
  if (key === "workspace_hr_leave_quotas" && isHrDepartmentUser(me)) return true;
  return perms.some(k => hasPermission(me, k));
}

/** Nhật ký kiểm toán thêm / gỡ tệp đính kèm hồ sơ Pháp chế (không làm hỏng lần lưu nếu ghi nhật ký lỗi). */
async function logAttachmentAudit(entries: AttachmentAuditEntry[], me: AuthorizedUser) {
  for (const e of entries) {
    await logAudit(e.action, "LEGAL", e.details, me.username, me.full_name).catch(() => {});
  }
}

function mergeAnnouncementReadReceipts(current: any, incoming: any): any {
  if (!Array.isArray(current) || !Array.isArray(incoming)) return incoming;
  const curById = new Map<string, any>();
  for (const item of current) {
    const id = itemIdentity(item);
    if (id) curById.set(String(id), item);
  }
  const normName = (v: unknown) =>
    String(v || "")
      .normalize("NFC")
      .trim()
      .toLowerCase();
  return incoming.map((inc: any) => {
    const id = itemIdentity(inc);
    const prev = id ? curById.get(String(id)) : null;
    if (!prev || typeof prev !== "object") return inc;

    const ackMap = new Map<string, any>();
    for (const a of Array.isArray(prev.acknowledgedBy) ? prev.acknowledgedBy : []) {
      const k = normName(a?.name || a);
      if (k && !ackMap.has(k)) ackMap.set(k, a);
    }
    for (const a of Array.isArray(inc.acknowledgedBy) ? inc.acknowledgedBy : []) {
      const k = normName(a?.name || a);
      if (k && !ackMap.has(k)) ackMap.set(k, a);
    }

    const cmtMap = new Map<string, any>();
    for (const cm of Array.isArray(prev.comments) ? prev.comments : []) {
      const k = String(cm?.id || `${normName(cm?.author)}|${cm?.time || ""}|${cm?.text || ""}`);
      if (k && !cmtMap.has(k)) cmtMap.set(k, cm);
    }
    for (const cm of Array.isArray(inc.comments) ? inc.comments : []) {
      const k = String(cm?.id || `${normName(cm?.author)}|${cm?.time || ""}|${cm?.text || ""}`);
      if (k && !cmtMap.has(k)) cmtMap.set(k, cm);
    }

    return {
      ...inc,
      acknowledgedBy: Array.from(ackMap.values()),
      ...(Array.isArray(prev.comments) || Array.isArray(inc.comments) ? { comments: Array.from(cmtMap.values()) } : {}),
    };
  });
}

/** Danh sách được phép xóa nhiều trong một lần (VD: "Xóa tất cả thông báo"). */
const BULK_DELETE_ALLOWED_KEYS = new Set(["tbr_activity_notifications"]);

/** Collections that carry purchase / cost prices (hidden from users without "warehouse.view_cost_price"). */
const COST_BEARING_KEYS = new Set(["sales_commercial_products"]);
function canSeeCost(me: AuthorizedUser) {
  return isAdminUser(me) || hasPermission(me, "warehouse.view_cost_price");
}
function readableData(me: AuthorizedUser, key: string, data: any) {
  if (key === PROTECTED_PROPOSAL_KEY) {
    return filterReadableProposalsForUser(data, me);
  }
  if (key === CATALOG_KEY) {
    // Danh mục sản phẩm: chỉ trả về các nấc giá người dùng được xem
    const access = getCatalogAccess(me);
    const filtered = filterCatalogForRead(data, access);
    return access.viewTiers.includes("cost") ? filtered : stripCostFields(filtered);
  }
  return COST_BEARING_KEYS.has(key) && !canSeeCost(me) ? stripCostFields(data) : data;
}
/** Đọc / ghi khối dữ liệu: Danh mục sản phẩm theo quyền catalog.*, các khối khác theo keyPolicy. */
function canReadKey(me: AuthorizedUser, key: string): boolean {
  if (key === CATALOG_KEY) return getCatalogAccess(me).readData;
  return allowedBy(me, keyPolicy(key).read);
}
function canWriteKey(me: AuthorizedUser, key: string): boolean {
  if (key === CATALOG_KEY) return canWriteCatalog(getCatalogAccess(me));
  return allowedBy(me, keyPolicy(key).write, key);
}
/** A user who cannot see costs saves items without them: keep the stored cost fields. */
function keepStoredCosts(current: any, upserts: any[]): any[] {
  if (!Array.isArray(current)) return upserts;
  const byId = new Map<string, any>();
  for (const item of current) {
    const id = itemIdentity(item);
    if (id !== null) byId.set(id, item);
  }
  return upserts.map(item => {
    const prev = byId.get(itemIdentity(item) || "");
    if (!prev || !item || typeof item !== "object") return item;
    const merged = { ...item };
    for (const k of ["cost_price", "costPrice", "unit_cost", "unitCost", "purchase_price", "purchasePrice"]) {
      if (prev[k] !== undefined && merged[k] === undefined) merged[k] = prev[k];
    }
    return merged;
  });
}


/** Bỏ extra_data lồng bên trong từng hợp đồng (bản sao cũ của chính hợp đồng, phình theo mỗi vòng đồng bộ). */
function stripNestedContractExtra(list: any): any {
  if (!Array.isArray(list)) return list;
  return list.map((c: any) => {
    if (!c || typeof c !== "object" || !("extra_data" in c)) return c;
    const { extra_data: _nested, ...flat } = c;
    void _nested;
    return flat;
  });
}

async function syncSalesContractsTable(rawList: any) {
  if (!Array.isArray(rawList) || rawList.length === 0) return;
  try {
    const delRes = await query("SELECT data FROM app_storage WHERE key = 'deleted_sales_contracts'");
    const deletedSet = new Set<string>(
      (Array.isArray(delRes.rows[0]?.data) ? delRes.rows[0].data : [])
        .map((x: any) => String(x || '').trim().toUpperCase())
        .filter(Boolean)
    );
    for (const c of rawList) {
      const code = String(c?.contract_code || c?.id || '').trim();
      if (!code || deletedSet.has(code.toUpperCase())) continue;
      const custName = String(c?.customerName || c?.customer_name || 'Khách hàng').trim();
      const repName = String(c?.salesRepName || c?.sales_rep_name || '').trim();
      const title = String(c?.contractTitle || c?.title || 'Hợp đồng kinh tế').trim();
      const totalVal = Number(c?.totalAmount ?? c?.total_value ?? 0) || 0;
      const statusRaw = String(c?.status || 'DRAFT').toUpperCase();
      const dbStatus = (statusRaw === 'SIGNED' || statusRaw === 'ACTIVE' || statusRaw === 'APPROVED') ? 'ACTIVE' : statusRaw;
      const itemsJson = typeof c?.items === 'string' ? c.items : JSON.stringify(c?.items || []);
      const filesJson = typeof c?.contract_files === 'string' ? c.contract_files : JSON.stringify(c?.contract_files || []);
      await query(
        `INSERT INTO sales_contracts (contract_code, customer_name, sales_rep_name, title, total_value, status, items, contract_files, extra_data)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb)
         ON CONFLICT (contract_code) DO UPDATE SET
           customer_name = EXCLUDED.customer_name,
           sales_rep_name = CASE WHEN EXCLUDED.sales_rep_name <> '' THEN EXCLUDED.sales_rep_name ELSE sales_contracts.sales_rep_name END,
           title = EXCLUDED.title,
           total_value = EXCLUDED.total_value,
           status = EXCLUDED.status,
           items = CASE WHEN jsonb_array_length(EXCLUDED.items) > 0 THEN EXCLUDED.items ELSE sales_contracts.items END,
           contract_files = CASE WHEN jsonb_array_length(EXCLUDED.contract_files) > 0 THEN EXCLUDED.contract_files ELSE sales_contracts.contract_files END,
           extra_data = COALESCE(sales_contracts.extra_data, '{}'::jsonb) || EXCLUDED.extra_data`,
        // extra_data chỉ giữ các trường của hợp đồng, bỏ extra_data lồng bên trong (tránh mỗi lần lưu lồng thêm 1 lớp)
        [code, custName, repName, title, totalVal, dbStatus, itemsJson, filesJson, JSON.stringify((({ extra_data: _nested, ...flat }: any) => flat)(c || {}))]
      );
    }
  } catch (err) {
    console.warn('[Storage API] Failed to sync sales_contracts to relational table:', err);
  }
}

let lastProposalRecoveryCheckAt = 0;
let proposalRecoveryInFlight: Promise<void> | null = null;

let lastScheduleRecoveryCheckAt = 0;
let scheduleRecoveryInFlight: Promise<void> | null = null;

/**
 * Kiểm tra nền (tối đa 5 phút/lần) xem có nhân sự nào bị mất hàng loạt lịch công tác tuần (do lỗi cache cũ)
 * mà nhật ký thông báo `tbr_activity_notifications` vẫn còn ghi nhận trong 72h gần nhất để khôi phục tự động.
 */
function triggerBackgroundWeeklyScheduleRecovery(currentList: any) {
  if (!Array.isArray(currentList)) return;
  const now = Date.now();
  if (scheduleRecoveryInFlight || now - lastScheduleRecoveryCheckAt < 5 * 60 * 1000) return;
  lastScheduleRecoveryCheckAt = now;
  scheduleRecoveryInFlight = (async () => {
    try {
      await withTransaction(async (c) => {
        const aux = await c.query(
          `SELECT key, data FROM app_storage
            WHERE key IN ($1, $2, $3, 'tbr_activity_notifications') FOR UPDATE`,
          [PROTECTED_WEEKLY_SCHEDULE_KEY, WEEKLY_SCHEDULE_ARCHIVE_KEY, DELETED_WEEKLY_SCHEDULE_KEY]
        );
        let live: any[] = [];
        let arch: any[] = [];
        let delLog: any[] = [];
        let notifs: any[] = [];
        for (const r of aux.rows) {
          if (r.key === PROTECTED_WEEKLY_SCHEDULE_KEY && Array.isArray(r.data)) live = r.data;
          else if (r.key === WEEKLY_SCHEDULE_ARCHIVE_KEY && Array.isArray(r.data)) arch = r.data;
          else if (r.key === DELETED_WEEKLY_SCHEDULE_KEY && Array.isArray(r.data)) delLog = r.data;
          else if (r.key === "tbr_activity_notifications" && Array.isArray(r.data)) notifs = r.data;
        }
        const rec = recoverWipedWeeklySchedulesFromNotifications(live, notifs, delLog);
        if (rec.recoveredCount > 0) {
          await c.query(
            `INSERT INTO app_storage (key, data, version, updated_at)
             VALUES ($1, $2::jsonb, 1, now())
             ON CONFLICT (key) DO UPDATE
               SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
            [PROTECTED_WEEKLY_SCHEDULE_KEY, JSON.stringify(rec.list)]
          );
          const nextArch = mergeWeeklySchedulesIntoArchive(arch, rec.list, delLog);
          await c.query(
            `INSERT INTO app_storage (key, data, version, updated_at)
             VALUES ($1, $2::jsonb, 1, now())
             ON CONFLICT (key) DO UPDATE
               SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
            [WEEKLY_SCHEDULE_ARCHIVE_KEY, JSON.stringify(nextArch)]
          );
          await logAudit(
            "RECOVER",
            "STORAGE",
            `${PROTECTED_WEEKLY_SCHEDULE_KEY}: tự động khôi phục ${rec.recoveredCount} lịch công tác tuần bị mất từ nhật ký thông báo.`,
            "system",
            "Hệ thống"
          ).catch(() => {});
        }
      });
    } catch (err) {
      console.warn("[Storage API] Background weekly schedule recovery warning:", err);
    } finally {
      scheduleRecoveryInFlight = null;
    }
  })();
}

function triggerBackgroundProposalRecovery(rawProposals: any): void {
  const now = Date.now();
  if (proposalRecoveryInFlight || now - lastProposalRecoveryCheckAt < 120_000) {
    return;
  }
  lastProposalRecoveryCheckAt = now;
  const currentList = Array.isArray(rawProposals) ? rawProposals : [];
  proposalRecoveryInFlight = (async () => {
    try {
      const [auxStorageRes, chatRes] = await Promise.all([
        query(
          "SELECT key, data FROM app_storage WHERE key = ANY($1::text[])",
          [["workspace_proposals_archive", "deleted_workspace_proposals", "tbr_activity_notifications", "workspace_proposal_templates"]]
        ),
        query(
          "SELECT sender_name, sender_dept, content, created_at FROM chat_messages WHERE content LIKE '%[ĐỀ XUẤT CẦN DUYỆT]%' ORDER BY id DESC LIMIT 120"
        ).catch(() => ({ rows: [] as any[] })),
      ]);
      const auxMap: Record<string, any> = {};
      for (const r of auxStorageRes.rows) {
        auxMap[r.key] = r.data;
      }
      const { list, recoveredCount } = recoverMissingNonLeaveProposals({
        currentList,
        archiveList: auxMap.workspace_proposals_archive,
        deletedList: auxMap.deleted_workspace_proposals,
        notificationsList: auxMap.tbr_activity_notifications,
        templatesList: auxMap.workspace_proposal_templates,
        chatRows: chatRes.rows,
      });
      if (recoveredCount > 0) {
        const nextArchive = mergeProposalsIntoArchive(
          auxMap.workspace_proposals_archive,
          list,
          auxMap.deleted_workspace_proposals
        );
        await query(
          `INSERT INTO app_storage (key, data, version, updated_at)
           VALUES ('workspace_proposals', $1::jsonb, 1, now())
           ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
          [JSON.stringify(list)]
        ).catch(() => {});
        await query(
          `INSERT INTO app_storage (key, data, version, updated_at)
           VALUES ('workspace_proposals_archive', $1::jsonb, 1, now())
           ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
          [JSON.stringify(nextArchive)]
        ).catch(() => {});
      }
    } catch (err) {
      console.warn("[Storage API] triggerBackgroundProposalRecovery warning:", err);
    } finally {
      proposalRecoveryInFlight = null;
    }
  })();
}

export async function GET(request: NextRequest) {
  try {
    const me = await getAuthorizedUser(request);
    setAuditActor(me);
    if (!me) return unauthorizedResponse();
    const { searchParams } = new URL(request.url);
    const key = searchParams.get("key");
    const keysParam = searchParams.get("keys");
    const all = searchParams.get("all") === "true";

    if (all || keysParam) {
      const keys = keysParam ? keysParam.split(",").map(k => k.trim()).filter(Boolean) : null;
      const res = keys
        ? await query("SELECT key, data, version FROM app_storage WHERE key = ANY($1::text[])", [keys])
        : await query("SELECT key, data, version FROM app_storage");
      const result: Record<string, any> = {};
      const versions: Record<string, number> = {};
      for (const row of res.rows) {
        if (row.key === CATALOG_KEY) continue; // danh mục đọc từ bảng catalog_items bên dưới
        if (!allowedBy(me, keyPolicy(row.key).read)) continue;
        let rowData = row.data;
        if (row.key === PROTECTED_WEEKLY_SCHEDULE_KEY && Array.isArray(rowData)) {
          triggerBackgroundWeeklyScheduleRecovery(rowData);
          const cleaned = dedupeWeeklyScheduleList(rowData);
          if (cleaned.length !== rowData.length) {
            rowData = cleaned;
            query("UPDATE app_storage SET data = $1::jsonb, updated_at = now() WHERE key = 'unified_weekly_schedule'", [
              JSON.stringify(cleaned),
            ]).catch(() => {});
          }
        } else if (row.key === PROTECTED_PROPOSAL_KEY) {
          triggerBackgroundProposalRecovery(rowData);
        }
        result[row.key] = readableData(me, row.key, rowData);
        versions[row.key] = row.version || 1;
      }
      if ((!keys || keys.includes(CATALOG_KEY)) && canReadKey(me, CATALOG_KEY)) {
        result[CATALOG_KEY] = readableData(me, CATALOG_KEY, await readCatalog());
        versions[CATALOG_KEY] = await catalogVersion();
      }
      return NextResponse.json({ data: result, versions });
    }

    if (!key) {
      return NextResponse.json({ error: "Key is required" }, { status: 400 });
    }

    if (!canReadKey(me, key)) return forbiddenResponse();
    if (key === CATALOG_KEY) {
      return NextResponse.json({ data: readableData(me, key, await readCatalog()), version: await catalogVersion() });
    }
    const res = await query("SELECT data, version FROM app_storage WHERE key = $1", [key]);
    if (res.rows.length === 0) {
      return NextResponse.json({ data: null, version: 0 });
    }

    let singleRowData = res.rows[0].data;
    if (key === PROTECTED_WEEKLY_SCHEDULE_KEY && Array.isArray(singleRowData)) {
      triggerBackgroundWeeklyScheduleRecovery(singleRowData);
      const cleaned = dedupeWeeklyScheduleList(singleRowData);
      if (cleaned.length !== singleRowData.length) {
        singleRowData = cleaned;
        await query("UPDATE app_storage SET data = $1::jsonb, updated_at = now() WHERE key = 'unified_weekly_schedule'", [
          JSON.stringify(cleaned),
        ]).catch(() => {});
      }
    } else if (key === PROTECTED_PROPOSAL_KEY) {
      triggerBackgroundProposalRecovery(singleRowData);
    }

    return NextResponse.json({ data: readableData(me, key, singleRowData), version: res.rows[0].version || 1 });
  } catch (error: any) {
    console.error("[Storage API GET Error]:", error);
    return apiErrorResponse(error);
  }
}

/**
 * Two write modes:
 *  - `{ key, patch }`: item-level merge applied atomically on the latest server copy (no lost updates
 *    between users). This is what the client sync layer (frontend/utils/storageSync.ts) sends.
 *  - `{ key, data, expectedVersion? }`: full replace. With `expectedVersion` it is rejected with 409
 *    when someone else saved in between (optimistic concurrency).
 */
export async function POST(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const urlKey = searchParams.get("key");
    const body = await request.json();

    const isEnvelope = body && typeof body === "object" && !Array.isArray(body) && ("key" in body || "patch" in body || "data" in body);
    const key = (isEnvelope && body.key) ? body.key : urlKey;
    if (!key) {
      return NextResponse.json({ error: "Key is required" }, { status: 400 });
    }

    const me = await getAuthorizedUser(request);
    setAuditActor(me);
    if (!me) return unauthorizedResponse();
    if (!canWriteKey(me, key)) {
      console.warn(`[storage] Từ chối ghi khối "${key}" của ${me.username}: không có quyền.`);
      return forbiddenResponse(`Bạn không có quyền sửa dữ liệu này (${key}).`);
    }
    const hideCost = COST_BEARING_KEYS.has(key) && !canSeeCost(me);
    const upsertOnly = request.headers.get("x-storage-upsert-only") === "1";

    // Danh mục sản phẩm: ghi từng dòng vào catalog_items (không ghi lại cả khối)
    if (key === CATALOG_KEY) {
      const conflicts: string[] = [];
      // Quyền theo từng nấc giá: thay đổi ở nấc / thông tin không được sửa không được áp dụng (báo lại qua
      // `rejected`), nấc bị ẩn giữ giá trị đang lưu; phần được phép vẫn lưu.
      const access = getCatalogAccess(me);
      const rejected: CatalogRejectedChange[] = [];
      const version = await withTransaction(async (c) => {
        if (isEnvelope && body.patch && typeof body.patch === "object") {
          await applyCatalogPatch(c, body.patch as StoragePatch, access, { conflicts, source: "catalog", rejected });
        } else {
          const data = isEnvelope ? body.data : body;
          if (!Array.isArray(data)) throw new HttpError(400, "Danh mục sản phẩm phải là danh sách");
          // ghi đè cả danh sách chỉ được xóa mã khi được sửa thông tin và xem đủ giá vốn (như trước); nếu không chỉ thêm / sửa
          await replaceCatalog(c, data, access.editInfo && access.viewTiers.includes("cost"), access, rejected);
        }
        return catalogVersion(c);
      });
      await syncCatalogSuppliersAndProducts();
      if (rejected.length) {
        console.warn(`[storage] Danh mục: bỏ ${rejected.length} thay đổi trái quyền của ${me.username}:`, rejected.map((r) => `${r.code}[${r.fields.join(",")}]`).join(" "));
      }
      return NextResponse.json({
        success: true,
        version,
        ...(conflicts.length ? { conflicts } : {}),
        ...(rejected.length ? { rejected, rejectedMessage: rejected[0].reason } : {}),
      });
    }

    if (isEnvelope && body.patch && typeof body.patch === "object") {
      const result = await withTransaction(async (c) => {
        const cur = await c.query("SELECT data, version FROM app_storage WHERE key = $1 FOR UPDATE", [key]);
        let current = cur.rows[0]?.data ?? null;
        if (key === "unified_weekly_schedule" && Array.isArray(current)) {
          current = dedupeWeeklyScheduleList(current);
        }
        const patch = body.patch as StoragePatch;
        let droppedDeletes = 0;
        if (patch.kind === "array") {
          patch.upserts = await enforceApprovalGuards(key, current, patch.upserts || [], me);
          // Đơn đã xóa không được thêm lại (tab mở từ trước vẫn giữ đơn trong bộ nhớ)
          if (key === "sales_factory_orders") {
            const { items, dropped } = await withoutDeletedOrders(c, patch.upserts || []);
            patch.upserts = items;
            if (dropped.length) console.warn(`[storage] Bỏ ${dropped.length} đơn đã xóa khỏi lần lưu của ${me.username}: ${dropped.join(", ")}`);
          }
          if (hideCost) patch.upserts = keepStoredCosts(current, patch.upserts);
          // Danh sách đơn từ: kiểm tra quyền sở hữu / quyền phê duyệt từng đơn và không cho xóa hàng loạt
          if (key === PROTECTED_PROPOSAL_KEY) {
            patch.upserts = preserveRedactedProposalFields(current, patch.upserts || [], me);
            patch.upserts = enforceProposalWriteGuards(current, patch.upserts || [], me);
            patch.deletes = filterAuthorizedProposalDeletes(current, patch.deletes || [], me);
            droppedDeletes = limitProposalDeletes(patch);
            if (Array.isArray(patch.deletes) && patch.deletes.length > 0 && Array.isArray(current)) {
              const delRes = await c.query("SELECT data FROM app_storage WHERE key = 'deleted_workspace_proposals'");
              const delList: any[] = Array.isArray(delRes.rows[0]?.data) ? [...delRes.rows[0].data] : [];
              for (const delId of patch.deletes) {
                const found = current.find((p: any) => String(itemIdentity(p)) === String(delId));
                delList.push({
                  id: String(delId),
                  code: String(found?.proposalCode || "").trim().toUpperCase(),
                  deletedAt: new Date().toISOString(),
                  deletedBy: me.username,
                });
              }
              await c.query(
                `INSERT INTO app_storage (key, data, version, updated_at)
                 VALUES ('deleted_workspace_proposals', $1::jsonb, 1, now())
                 ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
                [JSON.stringify(delList)]
              );
            }
          }
          // Lịch công tác & Lịch họp tuần: chặn xóa ngầm từ tab cũ/cache lệch phiên bản, chỉ cho phép xóa tường minh tối đa 1 mục của chính chủ/quản lý
          else if (key === PROTECTED_WEEKLY_SCHEDULE_KEY) {
            const authDel = filterAuthorizedWeeklyScheduleDeletes(current, patch.deletes || [], me);
            patch.deletes = authDel.allowed;
            const limitedDel = limitWeeklyScheduleDeletes(patch, upsertOnly);
            droppedDeletes = authDel.rejected + limitedDel;
            if (Array.isArray(patch.deletes) && patch.deletes.length > 0 && Array.isArray(current)) {
              const delRes = await c.query("SELECT data FROM app_storage WHERE key = $1", [DELETED_WEEKLY_SCHEDULE_KEY]);
              const delList: any[] = Array.isArray(delRes.rows[0]?.data) ? [...delRes.rows[0].data] : [];
              for (const delId of patch.deletes) {
                const found = current.find((s: any) => String(itemIdentity(s)) === String(delId));
                const sig = found
                  ? `${String(found.date || "").slice(0, 10)}|${String(found.time || "").trim()}|${String(found.actor || "").trim().toLowerCase()}|${String(found.title || "").trim().toLowerCase()}|${String(found.location || "").trim().toLowerCase()}`
                  : "";
                delList.push({
                  id: String(delId),
                  sig,
                  deletedAt: new Date().toISOString(),
                  deletedBy: me.username,
                });
              }
              await c.query(
                `INSERT INTO app_storage (key, data, version, updated_at)
                 VALUES ($1, $2::jsonb, 1, now())
                 ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
                [DELETED_WEEKLY_SCHEDULE_KEY, JSON.stringify(delList.slice(-1000))]
              );
            }
          }
          // Một lần lưu không được xóa ngầm hàng loạt (thường do tab cũ / dữ liệu tải lỗi)
          else if (!BULK_DELETE_ALLOWED_KEYS.has(key) && Array.isArray(current) && current.length >= 6) {
            if (upsertOnly) {
              patch.deletes = [];
            } else {
              const currentIds = new Set(current.map((item: any) => itemIdentity(item)).filter(Boolean) as string[]);
              const effectiveDels = Array.isArray(patch.deletes)
                ? patch.deletes.filter((delKey) => currentIds.has(String(delKey))).length
                : 0;
              if (effectiveDels >= 5 && effectiveDels >= current.length * 0.25) {
                await logAudit(
                  "GUARD", "STORAGE",
                  `${key}: chặn lần lưu xóa ${effectiveDels}/${current.length} bản ghi.`,
                  me.username, me.full_name
                ).catch(() => {});
                throw new HttpError(409, `Lần lưu này sẽ xóa ${effectiveDels}/${current.length} bản ghi nên đã bị chặn. Vui lòng tải lại trang rồi thao tác lại.`);
              }
            }
          }
        }
        let next = applyStoragePatch(current, patch);
        if (key === "unified_announcements" && Array.isArray(next)) {
          next = mergeAnnouncementReadReceipts(current, next);
        }
        if (key === PROTECTED_WEEKLY_SCHEDULE_KEY && Array.isArray(next)) {
          next = dedupeWeeklyScheduleList(next);
          const archAux = await c.query(
            "SELECT key, data FROM app_storage WHERE key IN ($1, $2)",
            [WEEKLY_SCHEDULE_ARCHIVE_KEY, DELETED_WEEKLY_SCHEDULE_KEY]
          );
          let curArch: any = [];
          let curDel: any = [];
          for (const r of archAux.rows) {
            if (r.key === WEEKLY_SCHEDULE_ARCHIVE_KEY) curArch = r.data;
            if (r.key === DELETED_WEEKLY_SCHEDULE_KEY) curDel = r.data;
          }
          const nextArch = mergeWeeklySchedulesIntoArchive(curArch, next, curDel);
          await c.query(
            `INSERT INTO app_storage (key, data, version, updated_at)
             VALUES ($1, $2::jsonb, 1, now())
             ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
            [WEEKLY_SCHEDULE_ARCHIVE_KEY, JSON.stringify(nextArch)]
          );
        }
        if (key === "sales_contracts") next = stripNestedContractExtra(next);
        if (EMBEDDED_FILE_KEYS.has(key)) next = externalizeDataUrls(next).value;
        let recoded: Array<[string, string, string]> = [];
        if (key === PROTECTED_PROPOSAL_KEY && Array.isArray(next)) {
          const existingIds = new Set((Array.isArray(current) ? current : []).map((p: any) => String(itemIdentity(p))));
          recoded = dedupeProposalCodes(next, existingIds, current);
          const archAux = await c.query(
            "SELECT key, data FROM app_storage WHERE key IN ('workspace_proposals_archive', 'deleted_workspace_proposals')"
          );
          let curArch: any = [];
          let curDel: any = [];
          for (const r of archAux.rows) {
            if (r.key === "workspace_proposals_archive") curArch = r.data;
            if (r.key === "deleted_workspace_proposals") curDel = r.data;
          }
          const nextArch = mergeProposalsIntoArchive(curArch, next, curDel);
          await c.query(
            `INSERT INTO app_storage (key, data, version, updated_at)
             VALUES ('workspace_proposals_archive', $1::jsonb, 1, now())
             ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
            [JSON.stringify(nextArch)]
          );
        }
        if (droppedDeletes > 0 || recoded.length > 0) {
          await logAudit(
            "GUARD", "STORAGE",
            `${key}: ${droppedDeletes > 0 ? `giữ lại ${droppedDeletes} đơn mới trên máy chủ (bỏ lệnh xóa hàng loạt từ bộ nhớ cũ). ` : ""}${recoded.map(([a, b]) => `cấp lại mã ${a} -> ${b}`).join(", ")}`,
            me.username, me.full_name
          ).catch(() => {});
        }
        // Khi trình duyệt gửi kèm >1 lệnh xóa (thường do tab đó đang giữ danh sách cũ thiếu đơn mới của người khác):
        // limitProposalDeletes(patch) đã tự động giữ lại toàn bộ các đơn đó (patch.deletes = []), và phần upserts (duyệt đơn / thêm đơn mới) vẫn được lưu an toàn!
        const up = await c.query(
          `INSERT INTO app_storage (key, data, version, updated_at)
           VALUES ($1, $2, 1, now())
           ON CONFLICT (key) DO UPDATE
           SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()
           RETURNING version`,
          [key, JSON.stringify(next)]
        );
        const attachmentAudit = describeAttachmentChanges(key, current, next);
        return { version: up.rows[0]?.version || 1, next, recoded, attachmentAudit };
      });
      await logAttachmentAudit(result.attachmentAudit, me);
      if (key === "sales_commercial_products") {
        await syncCatalogSuppliersAndProducts();
      } else if (key === "sales_contracts") {
        await syncSalesContractsTable(result.next);
      }
      // Mã đề xuất bị trùng đã được cấp lại: báo về để màn hình cập nhật và thông báo người lập
      const recodedOut = (result.recoded || []).map(([from, to, id]) => ({ from, to, id }));
      return NextResponse.json({ success: true, version: result.version, ...(recodedOut.length ? { recoded: recodedOut } : {}) });
    }

    let proposalRecoded: Array<[string, string, string]> = [];
    let data = isEnvelope ? body.data : body;
    if (hideCost) return forbiddenResponse("Không thể ghi đè toàn bộ danh mục có giá vốn.");
    if (Array.isArray(data)) {
      const cur = await query("SELECT data FROM app_storage WHERE key = $1", [key]);
      if (key === PROTECTED_PROPOSAL_KEY) {
        // Ghi đè cả danh sách đơn từ: kiểm tra quyền sở hữu & quyền phê duyệt từng đơn, không làm mất đơn đang có, và không để trùng mã
        const curList = cur.rows[0]?.data ?? null;
        const restoredIncoming = preserveRedactedProposalFields(curList, data, me);
        const guardedIncoming = enforceProposalWriteGuards(curList, restoredIncoming, me);
        const { list, kept } = keepMissingProposals(curList, guardedIncoming);
        const existingIds = new Set((Array.isArray(curList) ? curList : []).map((p: any) => String(itemIdentity(p))));
        const recoded = dedupeProposalCodes(list, existingIds, curList);
        proposalRecoded = recoded;
        data = list;
        if (kept > 0 || recoded.length > 0) {
          await logAudit(
            "GUARD", "STORAGE",
            `${key}: ${kept > 0 ? `giữ lại ${kept} đơn bị thiếu trong lần ghi đè. ` : ""}${recoded.map(([a, b]) => `cấp lại mã ${a} -> ${b}`).join(", ")}`,
            me.username, me.full_name
          ).catch(() => {});
        }
      } else if (key === PROTECTED_WEEKLY_SCHEDULE_KEY) {
        const curList = cur.rows[0]?.data ?? null;
        const { list, kept } = keepMissingWeeklySchedules(curList, data);
        data = dedupeWeeklyScheduleList(list);
        if (kept > 0) {
          await logAudit(
            "GUARD", "STORAGE",
            `${key}: giữ lại ${kept} lịch công tác tuần bị thiếu trong lần ghi đè.`,
            me.username, me.full_name
          ).catch(() => {});
        }
      } else if (key === "unified_announcements") {
        const curList = cur.rows[0]?.data ?? null;
        data = mergeAnnouncementReadReceipts(curList, data);
      }
    }
    if (data === undefined) {
      return NextResponse.json({ error: "Data is required" }, { status: 400 });
    }
    if (key === "sales_contracts") data = stripNestedContractExtra(data);
    if (key === "unified_weekly_schedule" && Array.isArray(data)) data = dedupeWeeklyScheduleList(data);
    if (EMBEDDED_FILE_KEYS.has(key)) data = externalizeDataUrls(data).value;

    // Optimistic Concurrency Control (OCC): Check version if provided
    const expectedVersion = (isEnvelope ? (body.expectedVersion ?? body.version) : undefined)
      ?? (searchParams.get("version") ? parseInt(searchParams.get("version")!) : undefined);
    const ev = (expectedVersion !== undefined && expectedVersion !== null && !isNaN(Number(expectedVersion)))
      ? Number(expectedVersion)
      : null;

    const cur = await query("SELECT data, version FROM app_storage WHERE key = $1", [key]);
    const stored = cur.rows[0]?.data ?? null;
    const storedHasData = Array.isArray(stored) ? stored.length > 0 : (stored !== null && typeof stored === "object" && Object.keys(stored).length > 0);
    // Ghi đè NGUYÊN khối đang có dữ liệu mà không nêu phiên bản đã đọc: có thể xóa mất dữ liệu người khác vừa lưu
    if (ev === null && storedHasData && !isAdminUser(me)) {
      return NextResponse.json({
        error: "Dữ liệu này đã có trên máy chủ. Vui lòng tải lại trang trước khi lưu để không ghi đè thay đổi của người khác.",
        conflict: true,
        currentVersion: cur.rows[0]?.version || 1
      }, { status: 409 });
    }
    if (Array.isArray(data)) {
      if (Array.isArray(stored) && (key === "unified_announcements" || key === PROTECTED_PROPOSAL_KEY)) {
        const storedById = new Map<string, any>();
        for (const item of stored) {
          const id = itemIdentity(item);
          if (id) storedById.set(id, item);
        }
        data = data.map((item: any) => {
          const id = itemIdentity(item);
          const prev = id ? storedById.get(id) : undefined;
          return prev ? mergeConcurrentItemArrays(prev, item) : item;
        });
      }
      data = await enforceApprovalGuards(key, stored, data, me);
      if (key === "sales_factory_orders") {
        const { items, dropped } = await withoutDeletedOrders({ query }, data);
        data = items;
        if (dropped.length) console.warn(`[storage] Bỏ ${dropped.length} đơn đã xóa khỏi lần ghi đè của ${me.username}: ${dropped.join(", ")}`);
      }
    }

    // Ghi đè cả khối mà không kèm phiên bản: không cho một lần lưu làm mất quá nửa danh sách đang có
    // (tab cũ / dữ liệu rỗng do lỗi tải từng có thể xóa sạch cả khối). Kèm đúng phiên bản thì vẫn được ghi.
    if (ev === null && Array.isArray(data)) {
      const curRes = await query(
        "SELECT CASE WHEN jsonb_typeof(data) = 'array' THEN jsonb_array_length(data) ELSE 0 END AS n FROM app_storage WHERE key = $1",
        [key]
      );
      const curLen = Number(curRes.rows[0]?.n) || 0;
      if (curLen >= 10 && data.length < curLen * 0.5) {
        await logAudit(
          "GUARD", "STORAGE",
          `${key}: chặn lần ghi đè làm giảm ${curLen} -> ${data.length} bản ghi (không kèm phiên bản dữ liệu).`,
          me.username, me.full_name
        ).catch(() => {});
        return NextResponse.json({
          error: `Lần lưu này sẽ xóa ${curLen - data.length}/${curLen} bản ghi nên đã bị chặn. Vui lòng tải lại trang rồi thao tác lại.`,
          conflict: true
        }, { status: 409 });
      }
    }

    const updateRes = await query(
      `INSERT INTO app_storage (key, data, version, updated_at)
       VALUES ($1, $2, 1, now())
       ON CONFLICT (key) DO UPDATE
       SET data = EXCLUDED.data,
           version = COALESCE(app_storage.version, 1) + 1,
           updated_at = now()
       WHERE $3::int IS NULL OR COALESCE(app_storage.version, 1) = $3::int
       RETURNING version`,
      [key, JSON.stringify(data), ev]
    );

    if (updateRes.rowCount === 0) {
      const cur = await query("SELECT version FROM app_storage WHERE key = $1", [key]);
      const currentVersion = cur.rows[0]?.version || 1;
      return NextResponse.json({
        error: "Dữ liệu vừa được người khác cập nhật! Vui lòng tải lại trang để thấy dữ liệu mới nhất trước khi chỉnh sửa.",
        conflict: true,
        currentVersion
      }, { status: 409 });
    }

    if (key === "sales_commercial_products") {
      await syncCatalogSuppliersAndProducts();
    } else if (key === "sales_contracts") {
      await syncSalesContractsTable(data);
    }

    await logAttachmentAudit(describeAttachmentChanges(key, stored, data), me);

    const newVersion = updateRes.rows[0]?.version || 1;
    return NextResponse.json({ success: true, version: newVersion, ...(proposalRecoded.length ? { recoded: proposalRecoded.map(([from, to, id]) => ({ from, to, id })) } : {}) });
  } catch (error: any) {
    console.error("[Storage API POST Error]:", error);
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const me = await getAuthorizedUser(request);
    setAuditActor(me);
    if (!me) return unauthorizedResponse();
    if (!isAdminUser(me)) return forbiddenResponse("Chỉ Quản trị viên mới được xóa toàn bộ một khối dữ liệu.");

    const { searchParams } = new URL(request.url);
    const key = searchParams.get("key");
    if (!key) {
      return NextResponse.json({ error: "Key is required" }, { status: 400 });
    }

    await query("DELETE FROM app_storage WHERE key = $1", [key]);
    await logAudit("DELETE", "STORAGE", `Xóa khối dữ liệu ${key}`, me.username, me.full_name);
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("[Storage API DELETE Error]:", error);
    return apiErrorResponse(error);
  }
}
