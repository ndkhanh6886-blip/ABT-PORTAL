import { itemIdentity } from "@/backend/services/storagePatch";
import type { AuthorizedUser } from "@/backend/services/authz";
import { isAdminUser } from "@/backend/services/authz";
import { canonicalDepartment, hasPermission, isDepartmentLeaderPosition } from "@/backend/services/permissions";
import { isSameWorkspaceDept, normalizeWorkspaceDept, sameStaffName } from "@/backend/services/workspaceTasks";

/**
 * Bảo vệ danh sách Đề xuất & Phê duyệt (app_storage "workspace_proposals").
 *
 * 11/2026: một trình duyệt có danh sách sai (chưa tải xong / bị thay bằng đơn dựng lại) đã gửi lệnh lưu làm XÓA toàn bộ
 * đơn thật trên máy chủ, và mã đơn sinh theo "số đơn trên trình duyệt + 1" cho ra 3 đơn cùng mã DXNP-2026-007.
 *  - Một lần lưu chỉ được xóa tối đa MAX_DELETES_PER_SAVE đơn (người dùng xóa từng đơn một); xóa nhiều hơn bị bỏ qua.
 *  - Ghi đè cả danh sách không được làm mất đơn đang có trên máy chủ.
 *  - Mã đơn trùng (cùng mã, khác đơn): đơn có sẵn trên máy chủ / lập trước giữ mã, đơn sau được cấp số kế tiếp.
 */
export const PROTECTED_PROPOSAL_KEY = "workspace_proposals";
export const MAX_DELETES_PER_SAVE = 1;

const CODE_RE = /^([A-Z]+)-(\d{4})-(\d+)$/;

/**
 * Bỏ các lệnh xóa ngầm định vượt giới hạn hoặc phát sinh từ lần lưu cập nhật danh sách thông thường:
 * - Khi trình duyệt lưu cập nhật đơn (patch có `upserts.length > 0`), tuyệt đối KHÔNG cho phép xóa đơn khác trong cùng lần lưu
 *   (tránh lỗi một tab đang giữ cache cũ thiếu 1 đơn mới của người khác vừa tạo lại vô tình gửi `deletes: [id_đơn_mới]`).
 * - Chỉ khi thao tác là xóa đơn tường minh (`upserts.length === 0` và `deletes.length === 1`) mới cho phép xóa tối đa 1 đơn.
 */
export function limitProposalDeletes(patch: { upserts?: any[]; deletes?: string[] }): number {
  const dels = Array.isArray(patch.deletes) ? patch.deletes : [];
  if (dels.length === 0) return 0;
  const ups = Array.isArray(patch.upserts) ? patch.upserts : [];
  if (ups.length > 0 || dels.length > MAX_DELETES_PER_SAVE) {
    patch.deletes = [];
    return dels.length;
  }
  return 0;
}

/** Ghi đè cả danh sách: giữ lại các đơn đang có trên máy chủ mà danh sách gửi lên không có. */
export function keepMissingProposals(current: any, incoming: any[]): { list: any[]; kept: number } {
  if (!Array.isArray(current) || current.length === 0) return { list: incoming, kept: 0 };
  const ids = new Set(incoming.map((p) => itemIdentity(p)).filter(Boolean) as string[]);
  const missing = current.filter((p: any) => {
    const id = itemIdentity(p);
    return id && !ids.has(id);
  });
  return { list: missing.length ? [...incoming, ...missing] : incoming, kept: missing.length };
}

const createdKey = (p: any) => String(p?.createdAt || "") + "|" + String(p?.id || "");

/**
 * Cấp lại mã cho đơn trùng mã. `existingIds`: các đơn đã có trên máy chủ trước lần lưu này (được ưu tiên giữ mã).
 * Trả về danh sách [mã cũ, mã mới, id] đã đổi.
 */
export function dedupeProposalCodes(list: any[], existingIds: Set<string> = new Set(), current: any = null): Array<[string, string, string]> {
  if (!Array.isArray(list)) return [];
  const maxSeq = new Map<string, number>();
  const byCode = new Map<string, any[]>();
  for (const p of list) {
    const code = String(p?.proposalCode || "").trim().toUpperCase();
    const m = CODE_RE.exec(code);
    if (!m) continue;
    const series = `${m[1]}-${m[2]}`;
    maxSeq.set(series, Math.max(maxSeq.get(series) || 0, Number(m[3])));
    const arr = byCode.get(code) || [];
    arr.push(p);
    byCode.set(code, arr);
  }
  // Mã máy chủ đang lưu cho từng đơn: trình duyệt chưa tải lại có thể gửi lại mã cũ (trùng) của đơn đã được cấp mã mới
  const serverCodeById = new Map<string, string>();
  for (const p of Array.isArray(current) ? current : []) {
    const id = itemIdentity(p);
    if (id) serverCodeById.set(String(id), String(p?.proposalCode || "").trim().toUpperCase());
  }
  const used = new Set(Array.from(byCode.keys()));
  const changes: Array<[string, string, string]> = [];
  for (const [code, items] of byCode) {
    if (items.length < 2) continue;
    const m = CODE_RE.exec(code)!;
    const series = `${m[1]}-${m[2]}`;
    const width = Math.max(3, m[3].length);
    // Giữ mã: đơn đã có trên máy chủ trước, rồi đơn lập sớm nhất
    const sorted = [...items].sort((a, b) => {
      const ea = existingIds.has(String(itemIdentity(a))) ? 0 : 1;
      const eb = existingIds.has(String(itemIdentity(b))) ? 0 : 1;
      return ea - eb || createdKey(a).localeCompare(createdKey(b));
    });
    for (const p of sorted.slice(1)) {
      const prevCode = serverCodeById.get(String(itemIdentity(p)));
      let newCode: string;
      if (prevCode && prevCode !== code && !used.has(prevCode)) {
        newCode = prevCode; // giữ mã máy chủ đã cấp cho đơn này
      } else {
        const next = (maxSeq.get(series) || 0) + 1;
        maxSeq.set(series, next);
        newCode = `${series}-${String(next).padStart(width, "0")}`;
      }
      used.add(newCode);
      const note = `Hệ thống cấp lại mã ${newCode} (mã ${code} bị trùng với đơn khác)`;
      p.proposalCode = newCode;
      p.auditLogs = [
        ...(Array.isArray(p.auditLogs) ? p.auditLogs : []),
        { time: new Date().toISOString(), actor: "Hệ thống", action: "Cấp lại mã đơn", detail: note },
      ];
      changes.push([code, newCode, String(p?.id || "")]);
    }
  }
  return changes;
}

const KNOWN_LEADERS_AND_DEPUTIES = [
  "Nguyễn Quốc Bảo",
  "Nguyễn Thanh Tùng",
  "Nguyễn Văn Hiếu",
  "Tô Khánh Nhựt",
  "Phan Thị Thảo Trinh",
  "Đoàn Hồng Sơn",
  "Huỳnh Thị Ngọc Huyền",
  "Trần Tài",
];

function isDirectorOrAdminActor(me: AuthorizedUser): boolean {
  if (isAdminUser(me)) return true;
  const r = String(me.role || "").toLowerCase();
  const d = String(me.department || "").toLowerCase();
  return r.includes("director") || r.includes("giám đốc") || d.includes("giám đốc") || d.includes("bod");
}

function isDeptLeaderActor(me: AuthorizedUser): boolean {
  if (isDirectorOrAdminActor(me)) return true;
  if (hasPermission(me, "workspace.approve_dept")) return true;
  const r = String(me.role || "").toLowerCase();
  if (
    isDepartmentLeaderPosition(r) ||
    r.includes("head") ||
    r.includes("lead") ||
    r.includes("manager") ||
    r.includes("trưởng phòng") ||
    r.includes("phó trưởng phòng") ||
    r.includes("phó phòng") ||
    r.includes("quản đốc")
  ) {
    return true;
  }
  const fullName = String(me.full_name || "").trim();
  return Boolean(fullName && KNOWN_LEADERS_AND_DEPUTIES.some((n) => sameStaffName(n, fullName)));
}

function isGenericRoleApprover(label: any): boolean {
  const s = String(label || "").toLowerCase().normalize("NFC").trim();
  if (!s) return true;
  return (
    s === "trưởng bộ phận" ||
    s === "ban giám đốc" ||
    s === "kế toán trưởng" ||
    s === "kế toán viên" ||
    s === "nhân viên kế toán" ||
    s === "chuyên viên kế toán" ||
    s === "thủ quỹ" ||
    s === "hành chính nhân sự" ||
    s === "kế toán" ||
    s === "pháp chế" ||
    s.startsWith("trưởng phòng") ||
    s.startsWith("phó trưởng phòng") ||
    s.startsWith("trưởng bộ phận") ||
    s.startsWith("trưởng kho") ||
    s.startsWith("thủ kho") ||
    s.startsWith("trưởng cung ứng") ||
    s.startsWith("phụ trách")
  );
}

function isLeaveProposalItem(p: any): boolean {
  if (!p || typeof p !== "object") return false;
  const tid = String(p.templateId || "").toLowerCase();
  const code = String(p.proposalCode || "").toUpperCase();
  const tname = String(p.templateName || "").toLowerCase();
  return tid === "tmpl_leave_request" || code.startsWith("DXNP") || tname.includes("nghỉ phép");
}

export function resolveEffectiveProposalVisibility(p: any): "PRIVATE" | "DEPT" | "PUBLIC" {
  const vis = String(p?.visibility || "").toUpperCase();
  if (vis === "PRIVATE" || vis === "DEPT" || vis === "PUBLIC") return vis;
  const tid = String(p?.templateId || "").toLowerCase();
  const prefix = String(p?.proposalCode || "").split("-")[0].toUpperCase();
  const cat = String(p?.category || "").toUpperCase();

  if (tid === "tmpl_leave_request" || prefix === "DXNP") return "PUBLIC";
  if (cat === "EXECUTIVE" || tid === "tmpl_executive_memo" || prefix === "TTR") return "PUBLIC";
  if (tid === "tmpl_business_trip" || prefix === "DXCT") return "DEPT";
  if (cat === "TECHNICAL_OPS") return "DEPT";
  return "PRIVATE";
}

export function isActorDirectlyInProposalFlow(p: any, me: AuthorizedUser): boolean {
  if (!p || typeof p !== "object") return false;
  if (isDirectorOrAdminActor(me)) return true;
  const myName = String(me.full_name || me.username || "").trim();
  const myDept = String(me.department || "").trim();
  if (!myName) return false;

  if (sameStaffName(p.requesterName, myName)) return true;
  if (p.executorName && sameStaffName(p.executorName, myName)) return true;
  if (Array.isArray(p.followers) && p.followers.some((f: any) => sameStaffName(f, myName))) return true;

  const handover = String(p.formValues?.handoverStaff || p.formValues?.handover_person || "").trim();
  if (handover && sameStaffName(handover, myName)) return true;

  const companions = String(p.formValues?.companions || "").trim();
  if (
    companions &&
    companions
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .some((c) => sameStaffName(c, myName))
  ) {
    return true;
  }

  const isLeader = isDeptLeaderActor(me);
  if (
    isLeader &&
    myDept &&
    (isSameWorkspaceDept(p.requesterDept, myDept) ||
      (Boolean(canonicalDepartment(p.requesterDept)) &&
        canonicalDepartment(p.requesterDept) === canonicalDepartment(myDept)))
  ) {
    return true;
  }

  const steps = Array.isArray(p.steps) ? p.steps : [];
  for (const st of steps) {
    if (!st) continue;
    if (st.approverName && sameStaffName(st.approverName, myName)) return true;
    if (st.decidedBy && sameStaffName(st.decidedBy, myName)) return true;
    if (myDept && sameStaffName(st.approverName, myDept)) return true;
    if (myDept) {
      const sameStepDept =
        isSameWorkspaceDept(st.dept, myDept) ||
        (Boolean(canonicalDepartment(st.dept)) && canonicalDepartment(st.dept) === canonicalDepartment(myDept));
      if (sameStepDept) {
        const roleType = String(st.roleType || "").toUpperCase();
        if (isLeader && isGenericRoleApprover(st.approverName)) return true;
        if ((roleType === "REVIEWER" || roleType === "EXECUTOR") && isGenericRoleApprover(st.approverName)) {
          return true;
        }
      }
    }
  }

  return false;
}

function isFinanceOrOvertimeProposalItem(p: any): boolean {
  if (!p || typeof p !== "object") return false;
  const cat = String(p.category || "").toUpperCase();
  const tid = String(p.templateId || "").toLowerCase();
  const code = String(p.proposalCode || "").toUpperCase();
  return (
    cat === "FINANCE" ||
    tid === "tmpl_overtime_request" ||
    /^(?:DNTT|DNTU|QTHU|DNXHD|DKTC)-/.test(code)
  );
}

export function canActorSeeFullLeaveDetails(p: any, me: AuthorizedUser): boolean {
  if (isActorDirectlyInProposalFlow(p, me)) return true;
  const myDept = String(me.department || "").trim();
  const canonDept = canonicalDepartment(myDept);
  const normDept = normalizeWorkspaceDept(myDept);
  if (canonDept === "Hành chính" || normDept === "Hành Chính Nhân Sự" || normDept === "Kế Toán") {
    return true;
  }
  return false;
}

export function canActorViewProposal(p: any, me: AuthorizedUser): boolean {
  if (!p || typeof p !== "object") return false;
  if (isDirectorOrAdminActor(me)) return true;
  const myName = String(me.full_name || me.username || "").trim();
  if (String(p.status || "").toUpperCase() === "DRAFT") {
    return Boolean(myName && sameStaffName(p.requesterName, myName));
  }
  if (isActorDirectlyInProposalFlow(p, me)) return true;
  if (
    (isLeaveProposalItem(p) || isFinanceOrOvertimeProposalItem(p)) &&
    canActorSeeFullLeaveDetails(p, me)
  ) {
    return true;
  }
  const vis = resolveEffectiveProposalVisibility(p);
  if (vis === "PUBLIC") return true;
  if (vis === "DEPT") {
    const myDept = String(me.department || "").trim();
    if (!myDept) return false;
    return (
      isSameWorkspaceDept(p.requesterDept, myDept) ||
      (Boolean(canonicalDepartment(p.requesterDept)) &&
        canonicalDepartment(p.requesterDept) === canonicalDepartment(myDept))
    );
  }
  return false;
}

/**
 * Lọc danh sách `workspace_proposals` trước khi trả về từ `/api/storage`:
 * - Ẩn hoàn toàn các đề xuất `PRIVATE` / `DEPT` mà người đang đăng nhập không có quyền xem.
 * - Với Đơn xin nghỉ phép (`DXNP`) công khai lịch (`PUBLIC`), nếu người xem không nằm trong luồng duyệt / HCNS / Kế toán / BGĐ
 *   thì tự động ẩn lý do cá nhân (`summaryReason`) và tệp đính kèm riêng tư (`attachments`), vẫn giữ nguyên lịch ngày nghỉ & người bàn giao.
 */
export function filterReadableProposalsForUser(rawList: any, me: AuthorizedUser): any {
  if (!Array.isArray(rawList)) return rawList;
  if (isDirectorOrAdminActor(me)) return rawList;
  const out: any[] = [];
  for (const p of rawList) {
    if (!canActorViewProposal(p, me)) continue;
    if (isLeaveProposalItem(p) && !canActorSeeFullLeaveDetails(p, me)) {
      out.push({
        ...p,
        summaryReason: "🔒 Lý do xin nghỉ riêng tư (Đã ẩn bảo mật — chỉ hiển thị lịch ngày nghỉ & người nhận bàn giao)",
        attachments: [],
      });
    } else {
      out.push(p);
    }
  }
  return out;
}

/**
 * Khi một tài khoản nhận về đơn nghỉ phép đã bị che `summaryReason` / `attachments` và vô tình gửi patch lên,
 * giữ nguyên `summaryReason` và `attachments` gốc đang lưu trên máy chủ.
 */
export function preserveRedactedProposalFields(current: any, upserts: any[], me: AuthorizedUser): any[] {
  if (!Array.isArray(current) || !Array.isArray(upserts) || isDirectorOrAdminActor(me)) return upserts;
  const byId = new Map<string, any>();
  for (const item of current) {
    const id = itemIdentity(item);
    if (id !== null) byId.set(id, item);
  }
  return upserts.map((item) => {
    const prev = byId.get(itemIdentity(item) || "");
    if (!prev || !isLeaveProposalItem(prev) || canActorSeeFullLeaveDetails(prev, me)) return item;
    return {
      ...item,
      summaryReason: prev.summaryReason,
      attachments: prev.attachments,
    };
  });
}

/**
 * Kiểm tra người dùng `me` có thẩm quyền phê duyệt / từ chối / trả lại ở một bước (`step`) của đề xuất `proposal` hay không.
 */
export function canActorDecideProposalStep(proposal: any, step: any, me: AuthorizedUser): boolean {
  if (!proposal || !step || !me) return false;
  if (isDirectorOrAdminActor(me)) return true;

  const myName = String(me.full_name || me.username || "").trim();
  const myDept = String(me.department || "").trim();
  if (!myName) return false;

  // Người tạo đề xuất không được tự duyệt bước Trưởng bộ phận (DEPT_HEAD) cho chính đơn của mình
  if (String(step.roleType || "").toUpperCase() === "DEPT_HEAD" && sameStaffName(proposal.requesterName, myName)) {
    return false;
  }

  // 1. Khớp trực tiếp tên người duyệt được chỉ định trên bước
  if (step.approverName && !isGenericRoleApprover(step.approverName) && sameStaffName(step.approverName, myName)) {
    return true;
  }

  // 2. Bước dành cho Ban Giám Đốc (DIRECTOR) -> chỉ Ban Giám Đốc / Admin được duyệt (đã xử lý ở isDirectorOrAdminActor phía trên)
  if (String(step.roleType || "").toUpperCase() === "DIRECTOR" || isSameWorkspaceDept(step.dept, "Ban Giám Đốc")) {
    return isDirectorOrAdminActor(me);
  }

  // 3. Bước mang nhãn chức danh chung (VD: "Trưởng bộ phận", "Kế toán trưởng", "Hành Chính Nhân Sự") hoặc cùng phòng chuyên môn
  const stepTargetDept =
    !step.dept || String(step.dept).trim() === "Theo phòng người tạo"
      ? String(proposal.requesterDept || "")
      : String(step.dept);

  const sameDept =
    Boolean(myDept) &&
    (isSameWorkspaceDept(stepTargetDept, myDept) ||
      (Boolean(canonicalDepartment(stepTargetDept)) &&
        canonicalDepartment(stepTargetDept) === canonicalDepartment(myDept)));

  if (!sameDept) return false;

  if (String(step.roleType || "").toUpperCase() === "DEPT_HEAD") {
    return isDeptLeaderActor(me);
  }

  // Các bước REVIEWER / EXECUTOR (VD: Kế toán kiểm tra chứng từ, HCNS ghi nhận công phép, Kho xuất thực thi)
  if (isDeptLeaderActor(me)) return true;
  if (isGenericRoleApprover(step.approverName)) return true;

  return false;
}

/**
 * Kiểm soát toàn vẹn & phân quyền trên máy chủ đối với từng đề xuất / đơn nghỉ phép được gửi lên qua `/api/storage` (`workspace_proposals`):
 * 1. TẠO MỚI ĐỀ XUẤT (chưa có trên máy chủ):
 *    - Bắt buộc `requesterName` phải là tên của chính người đang đăng nhập (trừ Ban Giám Đốc / Admin).
 *    - Không cho phép nhân viên thường tự tạo đề xuất / đơn nghỉ phép với trạng thái `"APPROVED"` hoặc `"EXECUTED"` mà chưa qua quản lý duyệt:
 *      mọi bước duyệt mà người tạo không có thẩm quyền duyệt đều bị đưa về `"PENDING_NOW"` / `"WAITING"` và trạng thái tổng của đơn đưa về `"PENDING"` (hoặc `"DRAFT"`).
 * 2. CẬP NHẬT ĐỀ XUẤT ĐÃ CÓ TRÊN MÁY CHỦ:
 *    - Không cho phép sửa `requesterName` (chủ đơn) hay `createdAt`.
 *    - Nếu người gửi KHÔNG nằm trong luồng đề xuất (không phải chủ đơn, người duyệt, người thực thi, người theo dõi, quản lý phòng):
 *      từ chối mọi thay đổi, giữ nguyên bản ghi gốc trên máy chủ (`prev`).
 *    - Nếu sửa nội dung gốc của đơn (`title`, `totalAmount`, `summaryReason`, `formValues`, `lineItems`):
 *      chỉ chính chủ đơn (khi đơn đang ở `DRAFT` / `PENDING` / `RETURNED` / `WITHDRAWN`) hoặc Ban Giám Đốc / Admin mới được sửa.
 *      Người khác (kể cả người chỉ xem hoặc bình luận) hoặc đơn đã `APPROVED` / `EXECUTED` bị khóa nguyên nội dung gốc từ bản máy chủ (`prev`).
 *    - Nếu chuyển trạng thái bước duyệt sang `APPROVED` / `REJECTED` / `RETURNED` hoặc chuyển trạng thái tổng sang `APPROVED` / `REJECTED`:
 *      kiểm tra người đang đăng nhập có đúng thẩm quyền duyệt bước đó (`canActorDecideProposalStep`) hay không. Nếu không có quyền,
 *      khôi phục lại trạng thái bước duyệt và trạng thái tổng (`prev.status`, `prev.steps`, `prev.currentStepIndex`) từ bản máy chủ.
 * 3. XÓA ĐỀ XUẤT:
 *    - Chỉ chủ đơn (khi đơn chưa `APPROVED` / `EXECUTED`) hoặc Ban Giám Đốc / Admin mới được xóa đơn.
 */
export function enforceProposalWriteGuards(current: any, incomingUpserts: any[], me: AuthorizedUser): any[] {
  if (!Array.isArray(incomingUpserts)) return incomingUpserts;
  const isBodOrAdmin = isDirectorOrAdminActor(me);
  const myName = String(me.full_name || me.username || "").trim();
  const myDept = String(me.department || "").trim();

  const currentById = new Map<string, any>();
  if (Array.isArray(current)) {
    for (const item of current) {
      const id = itemIdentity(item);
      if (id !== null) currentById.set(id, item);
    }
  }

  const sanitizedUpserts: any[] = [];

  for (const rawItem of incomingUpserts) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const id = itemIdentity(rawItem);
    const prev = id !== null ? currentById.get(id) : undefined;

    // TRƯỜNG HỢP 1: TẠO ĐỀ XUẤT MỚI
    if (!prev) {
      const item = { ...rawItem };
      // Chống mạo danh người khác tạo đề xuất
      if (!isBodOrAdmin && myName && !sameStaffName(item.requesterName, myName)) {
        item.requesterName = myName;
        if (myDept) item.requesterDept = myDept;
      }

      const rawSteps = Array.isArray(item.steps) ? item.steps : [];
      const wantedStatus = String(item.status || "PENDING").toUpperCase();

      // Nếu không phải Ban Giám Đốc / Admin thì không được tự tạo đơn ở trạng thái đã duyệt ("APPROVED" / "EXECUTED")
      if (!isBodOrAdmin && (wantedStatus === "APPROVED" || wantedStatus === "EXECUTED")) {
        const canSelfApproveAll =
          rawSteps.length > 0 && rawSteps.every((st: any) => canActorDecideProposalStep(item, st, me));
        if (!canSelfApproveAll) {
          console.warn(
            `[proposalGuard] Chặn ${me.username} (${myName}) tự tạo đề xuất mới ${item.proposalCode || item.id} ở trạng thái ${wantedStatus}; chuyển về PENDING.`
          );
          let firstPendingAssigned = false;
          item.steps = rawSteps.map((st: any) => {
            if (st?.status === "SKIPPED") return st;
            if (!firstPendingAssigned) {
              firstPendingAssigned = true;
              return { ...st, status: "PENDING_NOW", decidedAt: undefined, decidedBy: undefined };
            }
            return { ...st, status: "WAITING", decidedAt: undefined, decidedBy: undefined };
          });
          item.currentStepIndex = 0;
          item.status = "PENDING";
        }
      }
      sanitizedUpserts.push(item);
      continue;
    }

    // TRƯỜNG HỢP 2: CẬP NHẬT ĐỀ XUẤT ĐÃ CÓ TRÊN MÁY CHỦ
    const isOwner = Boolean(myName && sameStaffName(prev.requesterName, myName));
    const inFlow = isActorDirectlyInProposalFlow(prev, me);

    // Nếu chỉ là lần đồng bộ danh sách tự động từ trình duyệt của người khác (không phải chủ đơn, không duyệt mới, không bình luận mới)
    // hoặc người gửi không nằm trong luồng đề xuất -> giữ nguyên bản trên máy chủ để chống ghi đè chéo giữa các máy
    const prevCommentsLen = Array.isArray(prev.comments) ? prev.comments.length : 0;
    const nextCommentsLen = Array.isArray(rawItem.comments) ? rawItem.comments.length : 0;
    const hasNewComment = nextCommentsLen > prevCommentsLen;

    if (!isBodOrAdmin && !inFlow && !hasNewComment) {
      sanitizedUpserts.push(prev);
      continue;
    }

    let nextItem = {
      ...rawItem,
      // Khóa cứng thông tin người tạo và thời điểm tạo gốc
      requesterName: prev.requesterName,
      requesterDept: isOwner || isBodOrAdmin ? (rawItem.requesterDept || prev.requesterDept) : prev.requesterDept,
      createdAt: prev.createdAt || rawItem.createdAt,
    };

    const prevStatus = String(prev.status || "PENDING").toUpperCase();
    const nextStatus = String(nextItem.status || prevStatus).toUpperCase();
    const isAlreadyFinal = prevStatus === "APPROVED" || prevStatus === "EXECUTED";

    // Kiểm tra quyền sửa nội dung gốc của đề xuất (title, summaryReason, formValues, lineItems, totalAmount, neededByDate)
    const hasRicherLocalData =
      Boolean(prev.recoveredFromNotif) &&
      ((Array.isArray(rawItem.attachments) && rawItem.attachments.length > (Array.isArray(prev.attachments) ? prev.attachments.length : 0)) ||
        (Array.isArray(rawItem.lineItems) && rawItem.lineItems.length > (Array.isArray(prev.lineItems) ? prev.lineItems.length : 0)) ||
        (rawItem.formValues && typeof rawItem.formValues === "object" && Object.keys(rawItem.formValues).length > Object.keys(prev.formValues || {}).length));

    const canEditCoreContent =
      isBodOrAdmin ||
      hasRicherLocalData ||
      (isOwner && !isAlreadyFinal && ["DRAFT", "PENDING", "RETURNED", "WITHDRAWN"].includes(prevStatus));

    if (hasRicherLocalData) {
      delete (nextItem as any).recoveredFromNotif;
    }

    if (!canEditCoreContent) {
      nextItem = {
        ...nextItem,
        title: prev.title,
        templateId: prev.templateId,
        templateName: prev.templateName,
        category: prev.category,
        priority: prev.priority,
        neededByDate: prev.neededByDate,
        totalAmount: prev.totalAmount,
        currency: prev.currency,
        summaryReason: prev.summaryReason,
        formValues: prev.formValues,
        lineItems: prev.lineItems,
        attachments: prev.attachments,
        customerName: prev.customerName,
        supplierName: prev.supplierName,
        linkedRefCode: prev.linkedRefCode,
        visibility: prev.visibility,
      };
    }

    // Kiểm tra tính hợp lệ của việc chuyển trạng thái bước duyệt (steps) và trạng thái tổng (status)
    if (!isBodOrAdmin) {
      const prevSteps: any[] = Array.isArray(prev.steps) ? prev.steps : [];
      const nextSteps: any[] = Array.isArray(nextItem.steps) ? nextItem.steps : [];

      let unauthorizedDecision = false;
      for (let i = 0; i < nextSteps.length; i++) {
        const ns = nextSteps[i];
        const ps = prevSteps[i];
        if (!ns) continue;
        const psStatus = String(ps?.status || "WAITING").toUpperCase();
        const nsStatus = String(ns?.status || "WAITING").toUpperCase();
        if (psStatus !== nsStatus && ["APPROVED", "REJECTED", "RETURNED"].includes(nsStatus)) {
          if (!canActorDecideProposalStep(prev, ps || ns, me)) {
            unauthorizedDecision = true;
            break;
          }
        }
      }

      // Kiểm tra chuyển trạng thái tổng của đơn
      if (!unauthorizedDecision && prevStatus !== nextStatus) {
        if (nextStatus === "WITHDRAWN") {
          if (!isOwner || isAlreadyFinal) unauthorizedDecision = true;
        } else if (nextStatus === "APPROVED" || nextStatus === "REJECTED" || nextStatus === "RETURNED") {
          const canDecideAnyActive = prevSteps.some(
            (ps: any) =>
              (ps?.status === "PENDING_NOW" || ps?.status === "WAITING") && canActorDecideProposalStep(prev, ps, me)
          );
          if (!canDecideAnyActive) unauthorizedDecision = true;
        } else if (nextStatus === "EXECUTED") {
          const isExecutor =
            (prev.executorName && sameStaffName(prev.executorName, myName)) ||
            prevSteps.some((ps: any) => ps?.roleType === "EXECUTOR" && canActorDecideProposalStep(prev, ps, me)) ||
            isDeptLeaderActor(me);
          if (!isExecutor) unauthorizedDecision = true;
        } else if (nextStatus === "PENDING" && prevStatus === "RETURNED") {
          if (!isOwner) unauthorizedDecision = true;
        }
      }

      if (unauthorizedDecision) {
        console.warn(
          `[proposalGuard] Chặn ${me.username} (${myName}) thay đổi trạng thái duyệt trái phép trên đề xuất ${prev.proposalCode || prev.id} (${prevStatus} -> ${nextStatus}).`
        );
        nextItem = {
          ...nextItem,
          status: prev.status,
          steps: prev.steps,
          currentStepIndex: prev.currentStepIndex,
          executedAt: prev.executedAt,
          executionNote: prev.executionNote,
          executionAttachments: prev.executionAttachments,
        };
      }
    }

    sanitizedUpserts.push(nextItem);
  }

  return sanitizedUpserts;
}

/**
 * Chỉ cho phép chủ đơn (khi đơn chưa APPROVED / EXECUTED) hoặc Ban Giám Đốc / Admin xóa đề xuất.
 */
export function filterAuthorizedProposalDeletes(current: any, deleteIds: string[], me: AuthorizedUser): string[] {
  if (!Array.isArray(deleteIds) || deleteIds.length === 0) return [];
  if (isDirectorOrAdminActor(me)) return deleteIds;
  if (!Array.isArray(current)) return [];
  const myName = String(me.full_name || me.username || "").trim();
  if (!myName) return [];

  const currentById = new Map<string, any>();
  for (const item of current) {
    const id = itemIdentity(item);
    if (id !== null) currentById.set(id, item);
  }

  return deleteIds.filter((delId) => {
    const target = currentById.get(delId);
    if (!target) return false;
    const st = String(target.status || "").toUpperCase();
    if (st === "APPROVED" || st === "EXECUTED") return false;
    return sameStaffName(target.requesterName, myName);
  });
}

const NON_LEAVE_RECOVERY_CODE_RE =
  /\b((?:DNTT|DNTU|QTHU|DNXHD|DXCT|DXCK|DXCN|DXDM|DXKNM|DXHH|DXMS-KD|DXMS-KT|DXMS|TTR)-\d{4}-\d{2,5})\b/i;

function resolveTemplateMetaByCode(codeUpper: string): {
  templateId: string;
  templateName: string;
  category: "FINANCE" | "HR_ADMIN" | "COMMERCIAL" | "TECHNICAL_OPS" | "EXECUTIVE";
  defaultSteps: Array<{
    stepOrder: number;
    stepName: string;
    roleType: "DEPT_HEAD" | "REVIEWER" | "DIRECTOR" | "EXECUTOR";
    defaultDept: string;
    defaultApprover: string;
    slaHours: number;
    conditionMinAmount?: number;
  }>;
} {
  if (codeUpper.startsWith("DNTT-")) {
    return {
      templateId: "tmpl_payment_request",
      templateName: "Đề nghị Thanh toán (Payment Request)",
      category: "FINANCE",
      defaultSteps: [
        { stepOrder: 1, stepName: "Trưởng bộ phận xác nhận", roleType: "DEPT_HEAD", defaultDept: "Theo phòng người tạo", defaultApprover: "Trưởng bộ phận", slaHours: 4 },
        { stepOrder: 2, stepName: "Kế toán kiểm tra chứng từ & ngân sách", roleType: "REVIEWER", defaultDept: "Kế Toán", defaultApprover: "Kế toán trưởng", slaHours: 8 },
        { stepOrder: 3, stepName: "Ban Giám Đốc phê duyệt chi", roleType: "DIRECTOR", defaultDept: "Ban Giám Đốc", defaultApprover: "Ban Giám Đốc", slaHours: 12, conditionMinAmount: 5000000 },
      ],
    };
  }
  if (codeUpper.startsWith("DNTU-")) {
    return {
      templateId: "tmpl_cash_advance",
      templateName: "Đề nghị Tạm ứng (Cash Advance)",
      category: "FINANCE",
      defaultSteps: [
        { stepOrder: 1, stepName: "Trưởng bộ phận duyệt nhu cầu", roleType: "DEPT_HEAD", defaultDept: "Theo phòng người tạo", defaultApprover: "Trưởng bộ phận", slaHours: 4 },
        { stepOrder: 2, stepName: "Kế toán kiểm tra công nợ tạm ứng", roleType: "REVIEWER", defaultDept: "Kế Toán", defaultApprover: "Kế toán trưởng", slaHours: 4 },
        { stepOrder: 3, stepName: "Ban Giám Đốc phê duyệt", roleType: "DIRECTOR", defaultDept: "Ban Giám Đốc", defaultApprover: "Ban Giám Đốc", slaHours: 8 },
      ],
    };
  }
  if (codeUpper.startsWith("QTHU-")) {
    return {
      templateId: "tmpl_expense_settlement",
      templateName: "Đề nghị Hoàn ứng & Quyết toán chi phí",
      category: "FINANCE",
      defaultSteps: [
        { stepOrder: 1, stepName: "Trưởng bộ phận xác nhận thực tế", roleType: "DEPT_HEAD", defaultDept: "Theo phòng người tạo", defaultApprover: "Trưởng bộ phận", slaHours: 4 },
        { stepOrder: 2, stepName: "Kế toán hậu kiểm hóa đơn hợp lệ", roleType: "REVIEWER", defaultDept: "Kế Toán", defaultApprover: "Kế toán trưởng", slaHours: 12 },
        { stepOrder: 3, stepName: "Ban Giám Đốc duyệt quyết toán", roleType: "DIRECTOR", defaultDept: "Ban Giám Đốc", defaultApprover: "Ban Giám Đốc", slaHours: 8 },
      ],
    };
  }
  if (codeUpper.startsWith("DNXHD-")) {
    return {
      templateId: "tmpl_invoice_request",
      templateName: "Đề nghị Xuất hóa đơn (Invoice Request)",
      category: "FINANCE",
      defaultSteps: [
        { stepOrder: 1, stepName: "Trưởng bộ phận xác nhận", roleType: "DEPT_HEAD", defaultDept: "Theo phòng người tạo", defaultApprover: "Trưởng bộ phận", slaHours: 4 },
        { stepOrder: 2, stepName: "Kế toán kiểm tra & xuất hóa đơn", roleType: "REVIEWER", defaultDept: "Kế Toán", defaultApprover: "Kế toán trưởng", slaHours: 8 },
      ],
    };
  }
  if (codeUpper.startsWith("DXCT-")) {
    return {
      templateId: "tmpl_business_trip",
      templateName: "Đề xuất Đi công tác & Lịch trình làm việc",
      category: "HR_ADMIN",
      defaultSteps: [
        { stepOrder: 1, stepName: "Trưởng bộ phận duyệt lịch trình", roleType: "DEPT_HEAD", defaultDept: "Theo phòng người tạo", defaultApprover: "Trưởng bộ phận", slaHours: 4 },
        { stepOrder: 2, stepName: "Kế toán rà soát định mức công tác phí", roleType: "REVIEWER", defaultDept: "Kế Toán", defaultApprover: "Kế toán trưởng", slaHours: 4 },
        { stepOrder: 3, stepName: "Ban Giám Đốc phê duyệt công lệnh", roleType: "DIRECTOR", defaultDept: "Ban Giám Đốc", defaultApprover: "Ban Giám Đốc", slaHours: 8 },
      ],
    };
  }
  if (codeUpper.startsWith("DXCK-")) {
    return {
      templateId: "tmpl_special_discount",
      templateName: "Đề xuất Giá bán đặc biệt / Chiết khấu / Hàng tặng",
      category: "COMMERCIAL",
      defaultSteps: [
        { stepOrder: 1, stepName: "Trưởng bộ phận Kinh doanh thẩm định", roleType: "DEPT_HEAD", defaultDept: "Kinh Doanh", defaultApprover: "Huỳnh Thị Ngọc Huyền", slaHours: 4 },
        { stepOrder: 2, stepName: "Kế toán kiểm tra biên lợi nhuận (Margin)", roleType: "REVIEWER", defaultDept: "Kế Toán", defaultApprover: "Kế toán trưởng", slaHours: 4 },
        { stepOrder: 3, stepName: "Ban Giám Đốc phê duyệt chính sách giá", roleType: "DIRECTOR", defaultDept: "Ban Giám Đốc", defaultApprover: "Đỗ Ngọc Diễm Trúc", slaHours: 4 },
      ],
    };
  }
  if (codeUpper.startsWith("DXCN-")) {
    return {
      templateId: "tmpl_credit_extension",
      templateName: "Đề xuất Cấp / Nới hạn mức công nợ & Gia hạn thanh toán",
      category: "COMMERCIAL",
      defaultSteps: [
        { stepOrder: 1, stepName: "Kế toán công nợ đối chiếu tuổi nợ", roleType: "REVIEWER", defaultDept: "Kế Toán", defaultApprover: "Kế toán trưởng", slaHours: 4 },
        { stepOrder: 2, stepName: "Ban Giám Đốc phê duyệt ngoại lệ công nợ", roleType: "DIRECTOR", defaultDept: "Ban Giám Đốc", defaultApprover: "Đỗ Ngọc Diễm Trúc", slaHours: 8 },
      ],
    };
  }
  if (codeUpper.startsWith("DXKNM-")) {
    return {
      templateId: "tmpl_factory_fefo_special_issue",
      templateName: "Đề xuất Xuất Kho Nhà Máy: Cấp phát Thành phẩm, NVL/Hóa chất & Mẫu thử",
      category: "TECHNICAL_OPS",
      defaultSteps: [
        { stepOrder: 1, stepName: "Trưởng bộ phận duyệt nhu cầu", roleType: "DEPT_HEAD", defaultDept: "Theo phòng người tạo", defaultApprover: "Trưởng bộ phận", slaHours: 4 },
        { stepOrder: 2, stepName: "Kiểm tra tồn kho: Xác nhận giao hàng (nếu có sẵn) hoặc Tạo lệnh sản xuất (nếu chưa có)", roleType: "EXECUTOR", defaultDept: "Sản Xuất Kit", defaultApprover: "Đoàn Hồng Sơn", slaHours: 4 },
      ],
    };
  }
  if (codeUpper.startsWith("TTR-")) {
    return {
      templateId: "tmpl_executive_memo",
      templateName: "Tờ trình Ban Giám Đốc (Chủ trương / Chuyển giao Công nghệ / Dự án)",
      category: "EXECUTIVE",
      defaultSteps: [
        { stepOrder: 1, stepName: "Trưởng bộ phận trình duyệt", roleType: "DEPT_HEAD", defaultDept: "Theo phòng người tạo", defaultApprover: "Trưởng bộ phận", slaHours: 8 },
        { stepOrder: 2, stepName: "Ban Giám Đốc phê duyệt chủ trương", roleType: "DIRECTOR", defaultDept: "Ban Giám Đốc", defaultApprover: "Ban Giám Đốc", slaHours: 16 },
      ],
    };
  }
  return {
    templateId: codeUpper.startsWith("DXMS-KT-") ? "tmpl_factory_nvl_procurement" : "tmpl_capex_procurement",
    templateName: codeUpper.startsWith("DXMS-KT-")
      ? "Đề xuất Cung Ứng Kỹ Thuật: Mua sắm NVL, Hóa chất SX, Linh kiện & Hiệu chuẩn"
      : "Đề xuất Cung Ứng Kinh Doanh: Mua sắm Hàng thương mại, VPP & Dịch vụ",
    category: "TECHNICAL_OPS",
    defaultSteps: [
      { stepOrder: 1, stepName: "Trưởng bộ phận duyệt nhu cầu", roleType: "DEPT_HEAD", defaultDept: "Theo phòng người tạo", defaultApprover: "Trưởng bộ phận", slaHours: 4 },
      { stepOrder: 2, stepName: "Cung Ứng thẩm định giá & NCC", roleType: "REVIEWER", defaultDept: "Cung Ứng", defaultApprover: "Trưởng bộ phận Cung Ứng KD", slaHours: 8 },
      { stepOrder: 3, stepName: "Ban Giám Đốc phê duyệt ngân sách mua", roleType: "DIRECTOR", defaultDept: "Ban Giám Đốc", defaultApprover: "Ban Giám Đốc", slaHours: 12 },
    ],
  };
}

function formatTimeForRecoveredProposal(raw: any): string {
  if (!raw) {
    const d = new Date();
    const vn = new Date(d.getTime() + 7 * 3600_000);
    return `${vn.toISOString().slice(0, 10)} ${vn.toISOString().slice(11, 16)}`;
  }
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s)) return s.slice(0, 16);
  const ms = Date.parse(s);
  if (!Number.isNaN(ms)) {
    const vn = new Date(ms + 7 * 3600_000);
    return `${vn.toISOString().slice(0, 10)} ${vn.toISOString().slice(11, 16)}`;
  }
  return s;
}

function isRicherProposal(candidate: any, base: any): boolean {
  if (!candidate || typeof candidate !== "object") return false;
  if (!base || typeof base !== "object") return true;
  if (base.recoveredFromNotif && !candidate.recoveredFromNotif) return true;
  const candAtts = Array.isArray(candidate.attachments) ? candidate.attachments.length : 0;
  const baseAtts = Array.isArray(base.attachments) ? base.attachments.length : 0;
  const candLines = Array.isArray(candidate.lineItems) ? candidate.lineItems.length : 0;
  const baseLines = Array.isArray(base.lineItems) ? base.lineItems.length : 0;
  const candFv = candidate.formValues && typeof candidate.formValues === "object" ? Object.keys(candidate.formValues).length : 0;
  const baseFv = base.formValues && typeof base.formValues === "object" ? Object.keys(base.formValues).length : 0;
  return candAtts > baseAtts || candLines > baseLines || candFv > baseFv;
}

/**
 * Cập nhật kho lưu trữ dự phòng `workspace_proposals_archive` trên máy chủ (luôn giữ bản giàu dữ liệu nhất của mỗi đề xuất,
 * chỉ loại bỏ những đề xuất đã được người dùng chủ động bấm Xóa trong `deleted_workspace_proposals`).
 */
export function mergeProposalsIntoArchive(currentArchive: any, activeList: any[], deletedList: any = []): any[] {
  const deletedSet = new Set<string>();
  if (Array.isArray(deletedList)) {
    for (const d of deletedList) {
      if (typeof d === "string" && d.trim()) deletedSet.add(d.trim().toUpperCase());
      else if (d && typeof d === "object") {
        if (d.id) deletedSet.add(String(d.id).trim().toUpperCase());
        if (d.code) deletedSet.add(String(d.code).trim().toUpperCase());
      }
    }
  }

  const byId = new Map<string, any>();
  const byCode = new Map<string, string>();

  const ingest = (item: any) => {
    if (!item || typeof item !== "object") return;
    const id = String(itemIdentity(item) || "").trim();
    const code = String(item.proposalCode || "").trim().toUpperCase();
    if (!id && !code) return;
    if ((id && deletedSet.has(id.toUpperCase())) || (code && deletedSet.has(code))) return;

    const key = id || code;
    const existingKey = (id && byId.has(id) ? id : undefined) || (code && byCode.get(code));
    if (existingKey && byId.has(existingKey)) {
      const prev = byId.get(existingKey);
      if (isRicherProposal(item, prev)) {
        byId.set(existingKey, { ...prev, ...item, recoveredFromNotif: undefined });
      } else {
        byId.set(existingKey, {
          ...item,
          formValues: Object.keys(item.formValues || {}).length >= Object.keys(prev.formValues || {}).length ? item.formValues : prev.formValues,
          lineItems: (Array.isArray(item.lineItems) ? item.lineItems.length : 0) >= (Array.isArray(prev.lineItems) ? prev.lineItems.length : 0) ? item.lineItems : prev.lineItems,
          attachments: (Array.isArray(item.attachments) ? item.attachments.length : 0) >= (Array.isArray(prev.attachments) ? prev.attachments.length : 0) ? item.attachments : prev.attachments,
          recoveredFromNotif: prev.recoveredFromNotif && item.recoveredFromNotif ? true : undefined,
        });
      }
      if (code) byCode.set(code, existingKey);
    } else {
      byId.set(key, item);
      if (code) byCode.set(code, key);
    }
  };

  if (Array.isArray(currentArchive)) {
    for (const a of currentArchive) ingest(a);
  }
  if (Array.isArray(activeList)) {
    for (const p of activeList) ingest(p);
  }

  return Array.from(byId.values());
}

/**
 * Tự động khôi phục các Đề xuất (Thanh toán DNTT, Tạm ứng DNTU, Quyết toán QTHU, Xuất HĐ DNXHD, Công tác DXCT, Mua sắm DXMS...)
 * bị thiếu trong `workspace_proposals` (do tab khác lưu đè 1 phần tử từ cache cũ) từ:
 * 1. Kho lưu trữ `workspace_proposals_archive` trên máy chủ.
 * 2. Lịch sử thông báo trình duyệt `tbr_activity_notifications` + Tin nhắn trình duyệt `chat_messages` + Cấu hình mẫu `workspace_proposal_templates`.
 * Tuyệt đối KHÔNG tự dựng lại Đơn xin nghỉ phép (`DXNP`, `TBNP`) hay Tăng ca (`DKTC`) từ thông báo để không ảnh hưởng bảng chấm công.
 */
export function recoverMissingNonLeaveProposals(opts: {
  currentList: any;
  archiveList?: any;
  deletedList?: any;
  notificationsList?: any;
  templatesList?: any;
  chatRows?: Array<{ sender_name?: string; sender_dept?: string; content?: string; created_at?: any }>;
}): { list: any[]; recoveredCount: number } {
  const baseList: any[] = Array.isArray(opts.currentList) ? [...opts.currentList] : [];
  const deletedSet = new Set<string>();
  if (Array.isArray(opts.deletedList)) {
    for (const d of opts.deletedList) {
      if (typeof d === "string" && d.trim()) deletedSet.add(d.trim().toUpperCase());
      else if (d && typeof d === "object") {
        if (d.id) deletedSet.add(String(d.id).trim().toUpperCase());
        if (d.code) deletedSet.add(String(d.code).trim().toUpperCase());
      }
    }
  }

  const existingIds = new Set<string>();
  const existingCodes = new Set<string>();
  const idxByCode = new Map<string, number>();
  const idxById = new Map<string, number>();

  baseList.forEach((p, idx) => {
    if (!p || typeof p !== "object") return;
    const id = String(itemIdentity(p) || "").trim();
    const code = String(p.proposalCode || "").trim().toUpperCase();
    if (id) {
      existingIds.add(id.toUpperCase());
      idxById.set(id.toUpperCase(), idx);
    }
    if (code) {
      existingCodes.add(code);
      idxByCode.set(code, idx);
    }
  });

  let recoveredCount = 0;

  // 1. Khôi phục hoặc làm giàu từ `workspace_proposals_archive`
  if (Array.isArray(opts.archiveList)) {
    for (const arch of opts.archiveList) {
      if (!arch || typeof arch !== "object") continue;
      const idUpper = String(itemIdentity(arch) || "").trim().toUpperCase();
      const codeUpper = String(arch.proposalCode || "").trim().toUpperCase();
      if (!idUpper && !codeUpper) continue;
      if ((idUpper && deletedSet.has(idUpper)) || (codeUpper && deletedSet.has(codeUpper))) continue;

      const matchedIdx =
        (idUpper && idxById.has(idUpper) ? idxById.get(idUpper) : undefined) ??
        (codeUpper && idxByCode.has(codeUpper) ? idxByCode.get(codeUpper) : undefined);

      if (matchedIdx !== undefined) {
        const cur = baseList[matchedIdx];
        if (isRicherProposal(arch, cur)) {
          baseList[matchedIdx] = {
            ...arch,
            ...cur,
            formValues: Object.keys(cur.formValues || {}).length >= Object.keys(arch.formValues || {}).length ? cur.formValues : arch.formValues,
            lineItems: (Array.isArray(cur.lineItems) ? cur.lineItems.length : 0) >= (Array.isArray(arch.lineItems) ? arch.lineItems.length : 0) ? cur.lineItems : arch.lineItems,
            attachments: (Array.isArray(cur.attachments) ? cur.attachments.length : 0) >= (Array.isArray(arch.attachments) ? arch.attachments.length : 0) ? cur.attachments : arch.attachments,
            recoveredFromNotif: undefined,
          };
          recoveredCount++;
        }
      } else {
        baseList.unshift(arch);
        if (idUpper) existingIds.add(idUpper);
        if (codeUpper) existingCodes.add(codeUpper);
        recoveredCount++;
      }
    }
  }

  // 2. Khôi phục các đề xuất không phải nghỉ phép (DNTT, DNTU, QTHU, DNXHD, DXCT, DXMS...) từ thông báo Chuông & tin nhắn Chat
  type CandidateInfo = {
    code: string;
    id?: string;
    title?: string;
    requesterName?: string;
    requesterDept?: string;
    totalAmount?: number;
    summaryReason?: string;
    neededByDate?: string;
    createdAt?: string;
    priority?: "NORMAL" | "HIGH" | "URGENT";
    firstApprover?: string;
    currentApprover?: string;
    approvedStepsCount: number;
    totalStepsHint?: number;
    finalStatus?: "PENDING" | "APPROVED" | "RETURNED" | "REJECTED" | "EXECUTED";
  };

  const candidates = new Map<string, CandidateInfo>();
  const getOrInitCand = (codeUpper: string): CandidateInfo => {
    let c = candidates.get(codeUpper);
    if (!c) {
      c = { code: codeUpper, approvedStepsCount: 0 };
      candidates.set(codeUpper, c);
    }
    return c;
  };

  const notifs = Array.isArray(opts.notificationsList) ? [...opts.notificationsList].reverse() : [];
  for (const n of notifs) {
    if (!n || typeof n !== "object") continue;
    const titleStr = String(n.title || "").trim();
    const msgStr = String(n.message || "").trim();
    const rawCode = String(n?.metadata?.code || n?.orderCode || n?.link?.itemId || "").trim();
    const combined = `${rawCode} ${titleStr} ${msgStr}`;
    const m = NON_LEAVE_RECOVERY_CODE_RE.exec(rawCode) || NON_LEAVE_RECOVERY_CODE_RE.exec(combined);
    if (!m) continue;

    const codeUpper = m[1].toUpperCase();
    const propId = String(n?.metadata?.proposalId || n?.targetId || "").trim();
    const propIdUpper = propId.toUpperCase();

    if (deletedSet.has(codeUpper) || (propIdUpper && deletedSet.has(propIdUpper))) continue;
    if (existingCodes.has(codeUpper) || (propIdUpper && existingIds.has(propIdUpper))) continue;

    const cand = getOrInitCand(codeUpper);
    if (propId && propId.startsWith("PROP-") && !cand.id) {
      cand.id = propId;
    }

    const subMatch = msgStr.match(/^([^(\n]+?)\s*\(([^)]+)\)\s*vừa trình duyệt\s+"([^"]+)"/i);
    if (subMatch) {
      cand.requesterName = cand.requesterName || subMatch[1].trim();
      cand.requesterDept = cand.requesterDept || subMatch[2].trim();
      cand.title = cand.title || subMatch[3].trim();
    }
    if (!cand.requesterName && (n?.metadata?.requesterName || n?.creator)) {
      cand.requesterName = String(n?.metadata?.requesterName || n?.creator).trim();
    }
    if (!cand.title) {
      const qMatch = msgStr.match(/vừa trình duyệt\s+"([^"]+)"/i) || msgStr.match(/đề xuất\s+"([^"]+)"/i);
      if (qMatch) cand.title = qMatch[1].trim();
    }

    const amtMatch = msgStr.match(/Số tiền:\s*([0-9.,]+)/i);
    if (amtMatch) {
      const parsedAmt = Number(amtMatch[1].replace(/[.,]/g, ""));
      if (parsedAmt > 0) cand.totalAmount = parsedAmt;
    }

    const waitMatch = msgStr.match(/Đang chờ\s+(.+?)\s+phê duyệt\s*\(Bước\s*(\d+)\/(\d+)\)/i);
    if (waitMatch) {
      const approver = waitMatch[1].trim();
      const stepNum = Number(waitMatch[2]) || 1;
      const totalNum = Number(waitMatch[3]) || undefined;
      if (stepNum === 1 && !cand.firstApprover) cand.firstApprover = approver;
      cand.currentApprover = approver;
      if (stepNum > 1) cand.approvedStepsCount = Math.max(cand.approvedStepsCount, stepNum - 1);
      if (totalNum) cand.totalStepsHint = totalNum;
    } else if (n?.metadata?.approverName && !cand.firstApprover) {
      cand.firstApprover = String(n.metadata.approverName).trim();
    }

    if (!cand.createdAt && (n.timestamp || n.createdAt)) {
      cand.createdAt = formatTimeForRecoveredProposal(n.timestamp || n.createdAt);
    }
    if (n.type === "warning" && !cand.priority) {
      cand.priority = "URGENT";
    }

    if (/ĐÃ PHÊ DUYỆT HOÀN TẤT/i.test(titleStr)) {
      cand.finalStatus = "APPROVED";
    } else if (/Yêu cầu bổ sung/i.test(titleStr)) {
      cand.finalStatus = "RETURNED";
    } else if (/Từ chối phê duyệt/i.test(titleStr)) {
      cand.finalStatus = "REJECTED";
    } else if (/Đã xác nhận thực thi/i.test(titleStr)) {
      cand.finalStatus = "EXECUTED";
    }
  }

  const chatRows = Array.isArray(opts.chatRows) ? opts.chatRows : [];
  for (const row of chatRows) {
    const content = String(row?.content || "").trim();
    if (!content) continue;
    const m = NON_LEAVE_RECOVERY_CODE_RE.exec(content);
    if (!m) continue;
    const codeUpper = m[1].toUpperCase();
    if (deletedSet.has(codeUpper) || existingCodes.has(codeUpper)) continue;

    const cand = getOrInitCand(codeUpper);
    const tMatch = content.match(/\[ĐỀ XUẤT CẦN DUYỆT\]\s*[A-Z0-9-]+\s*:\s*([^\n]+)/i);
    if (tMatch && !cand.title) {
      cand.title = tMatch[1].trim();
    }
    const sMatch = content.match(/👤\s*Người gửi:\s*([^\n]+)/i);
    if (sMatch && !cand.requesterName) {
      cand.requesterName = sMatch[1].trim();
    } else if (!cand.requesterName && row?.sender_name) {
      cand.requesterName = String(row.sender_name).trim();
    }
    if (!cand.requesterDept && row?.sender_dept) {
      cand.requesterDept = String(row.sender_dept).trim();
    }
    const dMatch = content.match(/📅\s*Thời hạn:\s*(\d{2})\/(\d{2})\/(\d{4})/i);
    if (dMatch && !cand.neededByDate) {
      cand.neededByDate = `${dMatch[3]}-${dMatch[2]}-${dMatch[1]}`;
    }
    if (/KHẨN CẤP/i.test(content)) {
      cand.priority = "URGENT";
    }
    const aMatch = content.match(/Số tiền:\s*([0-9.,]+)/i);
    if (aMatch && !cand.totalAmount) {
      const parsedAmt = Number(aMatch[1].replace(/[.,]/g, ""));
      if (parsedAmt > 0) cand.totalAmount = parsedAmt;
    }
    const rMatch = content.match(/Lý do:\s*([\s\S]+)$/i);
    if (rMatch && !cand.summaryReason) {
      cand.summaryReason = rMatch[1].trim();
    }
    if (!cand.createdAt && row?.created_at) {
      cand.createdAt = formatTimeForRecoveredProposal(row.created_at);
    }
  }

  const savedTemplates = Array.isArray(opts.templatesList) ? opts.templatesList : [];

  for (const cand of candidates.values()) {
    if (!cand.title || !cand.requesterName) continue;
    if (cand.id && existingIds.has(cand.id.toUpperCase())) continue;
    if (existingCodes.has(cand.code)) continue;

    const fallbackMeta = resolveTemplateMetaByCode(cand.code);
    const matchedTmpl = savedTemplates.find(
      (t: any) =>
        t &&
        (t.id === fallbackMeta.templateId ||
          String(t.codePrefix || "").trim().toUpperCase() === cand.code.split("-")[0])
    );

    const reqName = cand.requesterName;
    const reqDept =
      cand.requesterDept ||
      (sameStaffName(reqName, "Huỳnh Thị Ngọc Huyền") ? "Kinh Doanh" : "Kinh Doanh");
    const amount = cand.totalAmount || 0;
    const rawDefaultSteps =
      Array.isArray(matchedTmpl?.defaultSteps) && matchedTmpl.defaultSteps.length > 0
        ? matchedTmpl.defaultSteps
        : fallbackMeta.defaultSteps;

    const filteredTmplSteps = rawDefaultSteps.filter((st: any) => {
      if (st.conditionMinAmount && amount > 0 && amount < st.conditionMinAmount && (!cand.totalStepsHint || rawDefaultSteps.length > cand.totalStepsHint)) {
        return false;
      }
      return true;
    });
    const baseSteps = filteredTmplSteps.length > 0 ? filteredTmplSteps : rawDefaultSteps;

    const reqIsLeader = KNOWN_LEADERS_AND_DEPUTIES.some((n) => sameStaffName(n, reqName));
    let builtSteps = baseSteps.map((st: any, idx: number) => {
      const rawDept = st.defaultDept === "Theo phòng người tạo" ? reqDept : (st.defaultDept || reqDept);
      let stepDept = rawDept;
      let stepApprover = st.defaultApprover || "Trưởng bộ phận";
      let stepRoleType = st.roleType || "REVIEWER";
      let stepName = st.stepName || `Bước ${idx + 1}`;

      if (idx === 0 && cand.firstApprover) {
        stepApprover = cand.firstApprover;
        if (
          sameStaffName(stepApprover, "Đỗ Ngọc Diễm Trúc") ||
          sameStaffName(stepApprover, "Nguyễn Duy Khánh") ||
          sameStaffName(stepApprover, "Nguyễn Văn Tùng")
        ) {
          stepDept = "Ban Giám Đốc";
          stepRoleType = "DIRECTOR";
        }
      } else if (stepRoleType === "DEPT_HEAD" && reqIsLeader) {
        stepDept = "Ban Giám Đốc";
        stepRoleType = "DIRECTOR";
        stepApprover = "Đỗ Ngọc Diễm Trúc";
        stepName = `PGĐ Kinh doanh — ${stepName}`;
      } else if (stepApprover === "Ban Giám Đốc") {
        stepApprover = "Đỗ Ngọc Diễm Trúc";
      }

      return {
        stepOrder: idx + 1,
        stepName,
        roleType: stepRoleType,
        dept: stepDept,
        approverName: stepApprover,
        status: "WAITING",
        slaHours: Number(st.slaHours) || 8,
        allowAttachment: st.allowAttachment ?? true,
        requireAttachment: Boolean(st.requireAttachment),
        attachmentLabel: st.attachmentLabel || "",
      };
    });

    // Khử bước DIRECTOR trùng liên tiếp (VD Bước 1 nâng cấp lên Đỗ Ngọc Diễm Trúc và bước cuối cũng là Đỗ Ngọc Diễm Trúc khi chỉ có 2 bước)
    if (
      builtSteps.length >= 2 &&
      cand.totalStepsHint &&
      builtSteps.length > cand.totalStepsHint
    ) {
      const deduped: any[] = [];
      for (const st of builtSteps) {
        const prev = deduped[deduped.length - 1];
        if (prev && prev.roleType === "DIRECTOR" && st.roleType === "DIRECTOR" && sameStaffName(prev.approverName, st.approverName)) {
          continue;
        }
        deduped.push(st);
      }
      builtSteps = deduped.map((st, idx) => ({ ...st, stepOrder: idx + 1 }));
    }

    const finalStatus = cand.finalStatus || "PENDING";
    const activeIdx = Math.min(cand.approvedStepsCount || 0, Math.max(0, builtSteps.length - 1));
    builtSteps = builtSteps.map((st: any, idx: number) => {
      if (finalStatus === "APPROVED" || finalStatus === "EXECUTED") {
        return { ...st, status: "APPROVED" };
      }
      if (idx < activeIdx) {
        return { ...st, status: "APPROVED" };
      }
      if (idx === activeIdx) {
        return {
          ...st,
          approverName: cand.currentApprover || st.approverName,
          status: finalStatus === "RETURNED" ? "RETURNED" : finalStatus === "REJECTED" ? "REJECTED" : "PENDING_NOW",
        };
      }
      return { ...st, status: "WAITING" };
    });

    const createdStr = cand.createdAt || formatTimeForRecoveredProposal(null);
    const neededStr = cand.neededByDate || createdStr.slice(0, 10);
    const recoveredProposal = {
      id: cand.id || `PROP-REC-${cand.code}`,
      proposalCode: cand.code,
      templateId: matchedTmpl?.id || fallbackMeta.templateId,
      templateName: matchedTmpl?.name || fallbackMeta.templateName,
      category: matchedTmpl?.category || fallbackMeta.category,
      title: cand.title,
      priority: cand.priority || "HIGH",
      requesterName: reqName,
      requesterDept: reqDept,
      createdAt: createdStr,
      updatedAt: createdStr,
      neededByDate: neededStr,
      totalAmount: amount,
      currency: "VNĐ",
      summaryReason: cand.summaryReason || cand.title,
      formValues: {},
      lineItems: [],
      steps: builtSteps,
      currentStepIndex: activeIdx,
      status: finalStatus,
      visibility: matchedTmpl?.defaultVisibility || "PRIVATE",
      followers: Array.isArray(matchedTmpl?.defaultFollowers) ? matchedTmpl.defaultFollowers : [],
      executorName: builtSteps[builtSteps.length - 1]?.approverName || "",
      linkedRefCode: "",
      customerName: "",
      supplierName: "",
      attachments: [],
      comments: [],
      recoveredFromNotif: true,
      auditLogs: [
        {
          time: createdStr,
          actor: reqName,
          action: "Khởi tạo & Trình phê duyệt đề xuất",
          detail: `Trình Bước 1: ${builtSteps[0]?.stepName || "Phê duyệt"} (${builtSteps[0]?.approverName || ""})`,
        },
      ],
    };

    baseList.unshift(recoveredProposal);
    existingCodes.add(cand.code);
    if (recoveredProposal.id) existingIds.add(String(recoveredProposal.id).toUpperCase());
    recoveredCount++;
  }

  return { list: baseList, recoveredCount };
}
