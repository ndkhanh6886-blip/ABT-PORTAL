import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse } from "@/backend/services/apiErrors";
import { query, logAudit, withTransaction, httpErrorStatus } from "@/backend/db/db";
import { getAuthorizedUser, isAdminUser, unauthorizedResponse, forbiddenResponse, setAuditActor, AuthorizedUser } from "@/backend/services/authz";
import { hasPermission } from "@/backend/services/permissions";
import { todayVN, nowVNDateTime } from "@/backend/services/dates";
import { getTaskAccess, sameStaffName, parseTaskFollowers, TASK_STATUSES, TASK_RELATED_TYPE_IDS } from "@/backend/services/workspaceTasks";

/** Người đang đăng nhập theo dạng getTaskAccess cần (quyền duyệt phòng ban = Trưởng / Phó phòng) */
function taskActor(me: AuthorizedUser) {
  return {
    username: me.username,
    full_name: me.full_name,
    role: hasPermission(me, "workspace.approve_dept") ? `${me.role || ""} manager` : me.role,
    department: me.department,
    isAdmin: isAdminUser(me),
  };
}
const TASK_STATUS_IDS = new Set(TASK_STATUSES.map(s => s.id));

const lower = (v: any) => String(v || "").trim().toLowerCase();

const FICTIONAL_ASSIGNEES = new Set([
  "phạm quốc tuấn",
  "lê kỹ thuật",
  "nguyễn văn a",
  "nguyễn văn nam",
  "trần thủ kho",
  "trần thị thảo",
  "đội vận chuyển"
]);

function cleanAssigneeName(name: any): string {
  const trimmed = String(name || "").trim();
  if (!trimmed) return "";
  if (FICTIONAL_ASSIGNEES.has(trimmed.toLowerCase())) return "";
  return trimmed;
}

/**
 * Chuẩn hóa chuỗi ngày hạn hoàn thành ("YYYY-MM-DD" hoặc "DD/MM/YYYY") về "YYYY-MM-DD",
 * đồng thời tự động sửa các năm bị lệch < 1970 (VD: "1202-11-29" do lỗi gõ đè ô ngày trước đây -> "2026-11-29").
 */
function normalizeTaskDeadlineIso(raw: any, fallbackYear?: number): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    if (isNaN(raw.getTime())) return null;
    const iso = raw.toISOString().slice(0, 10);
    return normalizeTaskDeadlineIso(iso, fallbackYear);
  }
  const s = String(raw).trim();
  if (!s) return null;
  const targetYear = fallbackYear && fallbackYear >= 2020 && fallbackYear <= 2100 ? fallbackYear : new Date().getFullYear();

  let yStr = "";
  let mStr = "";
  let dStr = "";

  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) {
    yStr = m[1];
    mStr = m[2].padStart(2, "0");
    dStr = m[3].padStart(2, "0");
  } else {
    m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/);
    if (m) {
      dStr = m[1].padStart(2, "0");
      mStr = m[2].padStart(2, "0");
      yStr = m[3].length === 2 ? String(2000 + Number(m[3])) : m[3];
    }
  }
  if (!yStr || !mStr || !dStr) return s.slice(0, 10);
  const yr = Number(yStr);
  const fixedYear = yr < 1970 || yr > 2100 ? String(targetYear) : yStr;
  return `${fixedYear}-${mStr}-${dStr}`;
}

function formatDeadlineVN(isoOrRaw: any): string {
  const iso = normalizeTaskDeadlineIso(isoOrRaw);
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return String(isoOrRaw || "").trim();
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

function normalizeDeptKey(raw: any): string {
  const s = lower(raw);
  if (!s) return "";
  // 1. Phân biệt độc lập Kho Nhà Máy và Cung Ứng Kỹ Thuật (Khối Kỹ Thuật – Nhà Máy)
  if (
    s.includes("kho nhà máy") ||
    s.includes("kho kỹ thuật") ||
    s.includes("kho tổng nhà máy") ||
    s.includes("kho vật tư") ||
    s.includes("kho hóa chất") ||
    s === "p-wh" ||
    s === "factory_warehouse"
  ) {
    return "dept_factory_wh";
  }
  if (
    s.includes("cung ứng kỹ thuật") ||
    s.includes("cung ứng nhà máy") ||
    s.includes("cung ứng nvl") ||
    s.includes("mua hàng nhà máy") ||
    s.includes("mua hàng kỹ thuật") ||
    s.includes("mua sắm nvl") ||
    s === "p-pur" ||
    s === "factory_procurement"
  ) {
    return "dept_factory_proc";
  }
  // 2. Các phòng ban thuộc Khối Kỹ Thuật – Nhà Máy
  if (s.includes("đơn nội bộ") || s.includes("điều phối sản xuất") || s.includes("điều phối đơn")) return "dept_internal_order";
  if (s.includes("r&d") || s.includes("nghiên cứu") || s === "p-rd") return "dept_factory_rd";
  if (s.includes("sản xuất kit") || s.includes("sx kit") || s === "p-kit") return "dept_factory_kit";
  if (s.includes("oligo") || s === "p-oligo") return "dept_factory_oligo";
  if (s.includes("thiết bị") || s.includes("cơ điện") || s === "p-tb") return "dept_factory_device";
  if (s.includes("qa") || s.includes("qc") || s.includes("chất lượng") || s === "p-qaqc") return "dept_factory_qaqc";
  // 3. Các phòng ban thuộc Khối Kinh Doanh & Văn Phòng (Kho KD và Cung ứng KD độc lập với Nhà máy)
  if (s.includes("ứng dụng") || s.includes("application") || s === "app") return "dept_comm_app";
  if (s.includes("kho") || s.includes("vận hành") || s.includes("warehouse") || s.includes("giao nhận")) return "dept_comm_wh";
  if (s.includes("cung ứng") || s.includes("mua hàng") || s.includes("procurement")) return "dept_comm_proc";
  if (s.includes("kinh doanh") || s.includes("sales") || s.includes("marketing") || s === "pm") return "dept_comm_sales";
  if (s.includes("pháp chế") || s.includes("legal") || s.includes("tuân thủ")) return "dept_comm_legal";
  if (s.includes("kế toán") || s.includes("tài chính") || s.includes("account")) return "dept_comm_acc";
  if (s.includes("nhân sự") || s.includes("hành chính") || s === "hr") return "dept_comm_hr";
  if (s.includes("giám đốc") || s.includes("admin") || s.includes("bod")) return "dept_exec_bod";
  return s;
}

function isSameDepartment(a: any, b: any): boolean {
  const splitKeys = (raw: any): string[] =>
    String(raw || "")
      .split(/[,;\n]+/)
      .map((d) => normalizeDeptKey(d.trim()))
      .filter(Boolean);
  const listA = splitKeys(a);
  const listB = splitKeys(b);
  if (listA.length === 0 || listB.length === 0) return false;
  return listA.some((ka) => listB.some((kb) => ka === kb));
}

/** Purchase requests (PR) are workflow tickets too; their approval belongs to the procurement approvers. */
function isPurchaseRequest(wf: any) {
  return lower(wf?.workflow_code).startsWith("pr") || lower(wf?.workflow_type).includes("procurement");
}

function canApprovePurchaseRequest(me: AuthorizedUser) {
  return isAdminUser(me) || hasPermission(me, "procurement.approve_po");
}

/** Requester, assignee (ticket or current step), manager/template-manager, or a member of the involved department may act on a ticket. */
function canActOnWorkflow(me: AuthorizedUser, wf: any, step?: any) {
  if (isAdminUser(me)) return true;
  if (hasPermission(me, "workspace.manage_templates") || hasPermission(me, "workspace.approve_dept")) return true;
  const fullName = String(me.full_name || "").trim();
  if (fullName) {
    const candidateNames = [
      wf?.requester_name,
      ...String(wf?.assignee_name || "").split(/[,;\n]+/),
      ...String(step?.assignee_name || "").split(/[,;\n]+/),
      ...(Array.isArray(step?.assignees) ? step.assignees : [])
    ]
      .map((s) => String(s || "").trim())
      .filter(Boolean);
    if (candidateNames.some((cand) => sameStaffName(cand, fullName))) return true;
  }
  const dept = me.department;
  if (!dept) return false;
  const stepDepts = Array.isArray(wf?.steps)
    ? wf.steps.flatMap((s: any) => [s?.dept, ...(Array.isArray(s?.departments) ? s.departments : [])])
    : [];
  return [wf?.target_dept, wf?.requester_dept, step?.dept, ...stepDepts]
    .filter(Boolean)
    .some(d => isSameDepartment(d, dept));
}

const PR_DECISION_STATUSES = new Set(["APPROVED", "REJECTED", "CONVERTED", "PARTIAL_CONVERTED", "COMPLETED"]);
import { generateDocumentCode, generateTaskCode, isUniqueViolation } from "@/backend/services/codeGenerator";
import { NOT_PR_ROW_SQL } from "@/backend/services/prRows";
import { mergeProposalsIntoArchive } from "@/backend/services/proposalStoreGuard";

const DEFAULT_DB_WORKFLOW_TEMPLATES = [
  {
    code: "SALES_TO_APP",
    name: "Sales ──► Application: Yêu cầu Demo & Thử mẫu",
    source_dept: "Kinh Doanh",
    target_dept: "Application",
    icon: "FlaskConical",
    description: "Yêu cầu kỹ sư Application hỗ trợ chạy thử mẫu tại Lab ABT hoặc mang máy đi demo trực tiếp tại viện (Bộ phận Application sẽ tự phân công nhân sự phụ trách).",
    sla_days: 5,
    steps: [
      { step_index: 0, title: "Tiếp nhận & Thẩm định mẫu / Thiết bị", dept: "Application", assignee_name: "", sla_hours: 24, deliverables: "Xác nhận loại mẫu sinh học, hóa chất tương thích, phân công nhân sự & lịch Demo" },
      { step_index: 1, title: "Triển khai Demo & Chạy thử nghiệm thực tế", dept: "Application", assignee_name: "", sla_hours: 48, deliverables: "Biên bản chạy thực tế, dữ liệu huỳnh quang PCR/kết quả test" },
      { step_index: 2, title: "Báo cáo kỹ thuật & Nghiệm thu với Sales / Khách hàng", dept: "Kinh Doanh", assignee_name: "", sla_hours: 24, deliverables: "Biên bản bàn giao kết quả và xác nhận của khách hàng/BS" }
    ]
  },
  {
    code: "SALES_TO_WAREHOUSE",
    name: "Sales ──► Kho Kinh Doanh: Yêu cầu Soạn & Xuất kho giao hàng (SO)",
    source_dept: "Kinh Doanh",
    target_dept: "Kho & Vận Hành",
    icon: "Package",
    description: "Yêu cầu Kho Kinh Doanh (Thương Mại) kiểm tra số lô (Lot), hạn dùng (Exp), đóng gói lạnh và tạo phiếu xuất kho giao khách hàng.",
    sla_days: 2,
    steps: [
      { step_index: 0, title: "Thẩm định tồn Kho Kinh Doanh & Kiểm tra Lot/Hạn dùng", dept: "Kho & Vận Hành", assignee_name: "", sla_hours: 8, deliverables: "Phiếu kiểm kho xác nhận đủ số lượng & hạn sử dụng > 6 tháng" },
      { step_index: 1, title: "Đóng gói chuẩn lạnh & In phiếu xuất Kho Kinh Doanh", dept: "Kho & Vận Hành", assignee_name: "", sla_hours: 8, deliverables: "Thùng xốp gel đá/đá khô có dán tem niêm phong và phiếu xuất kho" },
      { step_index: 2, title: "Giao hàng & Thu hồi biên bản bàn giao (POD)", dept: "Kho & Vận Hành", assignee_name: "", sla_hours: 24, deliverables: "Biên bản giao nhận ký xác nhận kèm ảnh chụp tại phòng khám/lab" }
    ]
  },
  {
    code: "TO_PROCUREMENT",
    name: "Kho KD / Sales ──► Cung Ứng KD: Đề xuất mua hàng thương mại (PR KD)",
    source_dept: "Kho & Vận Hành",
    target_dept: "Cung Ứng",
    icon: "ShoppingCart",
    description: "Đề xuất phòng Cung Ứng Kinh Doanh đàm phán giá và tạo đơn mua hàng thương mại (PO Kinh Doanh) khi tồn kho thương mại chạm mức an toàn.",
    sla_days: 7,
    steps: [
      { step_index: 0, title: "Tiếp nhận đề xuất PR KD & Khảo sát nhà cung cấp thương mại", dept: "Cung Ứng", assignee_name: "", sla_hours: 24, deliverables: "Bảng đối chiếu báo giá tối thiểu 2 NCC và thời gian giao hàng (Lead-time)" },
      { step_index: 1, title: "Trình duyệt Ban Giám Đốc & Phát hành đơn PO Kinh Doanh", dept: "Ban Giám Đốc", assignee_name: "", sla_hours: 24, deliverables: "Đơn đặt hàng PO thương mại có chữ ký phê duyệt" },
      { step_index: 2, title: "Theo dõi hải quan / giao nhận & Nhập Kho Kinh Doanh", dept: "Kho & Vận Hành", assignee_name: "", sla_hours: 72, deliverables: "Biên bản kiểm tra CO/CQ và phiếu nhập Kho Kinh Doanh (GRN)" }
    ]
  },
  {
    code: "APP_TO_WAREHOUSE",
    name: "App ──► Kho Kinh Doanh: Đề nghị xuất vật tư & Mượn máy demo",
    source_dept: "Application",
    target_dept: "Kho & Vận Hành",
    icon: "FlaskConical",
    description: "Đề nghị Kho Kinh Doanh xuất kit test, hóa chất tiêu hao hoặc mượn máy demo mang đi công tác ngoại viện.",
    sla_days: 3,
    steps: [
      { step_index: 0, title: "Kiểm tra thiết bị & Phụ kiện đi kèm tại Kho Kinh Doanh", dept: "Kho & Vận Hành", assignee_name: "", sla_hours: 8, deliverables: "Checklist máy móc đủ dây nguồn, phụ kiện, vali chống sốc" },
      { step_index: 1, title: "Ký biên bản bàn giao mượn thiết bị demo", dept: "Application", assignee_name: "", sla_hours: 8, deliverables: "Phiếu mượn máy có chữ ký người mượn và thủ kho KD" },
      { step_index: 2, title: "Hoàn trả máy & Kiểm tra tình trạng nguyên vẹn", dept: "Kho & Vận Hành", assignee_name: "", sla_hours: 24, deliverables: "Biên bản nhận trả máy tại Kho Kinh Doanh, ghi nhận tình trạng hoạt động tốt" }
    ]
  },
  {
    code: "SALES_TO_LEGAL",
    name: "Sales ──► Pháp Chế: Thẩm định hợp đồng & Rà soát hồ sơ thầu",
    source_dept: "Kinh Doanh",
    target_dept: "Pháp Chế",
    icon: "ShieldCheck",
    description: "Yêu cầu bộ phận Pháp chế thẩm định các điều khoản hợp đồng kinh tế, đại lý phân phối hoặc hồ sơ pháp lý dự thầu bệnh viện.",
    sla_days: 3,
    steps: [
      { step_index: 0, title: "Tiếp nhận dự thảo hợp đồng & Kiểm tra tính pháp lý", dept: "Pháp Chế", assignee_name: "", sla_hours: 24, deliverables: "Biên bản thẩm tra pháp lý, rà soát điều khoản thanh toán, phạt vi phạm & bảo hành" },
      { step_index: 1, title: "Hiệu chỉnh điều khoản & Phản hồi cho Sales", dept: "Pháp Chế", assignee_name: "", sla_hours: 24, deliverables: "Bản hợp đồng hoàn chỉnh (redline track changes) đạt chuẩn pháp lý" },
      { step_index: 2, title: "Trình Ban Giám Đốc phê duyệt ký kết chính thức", dept: "Ban Giám Đốc", assignee_name: "", sla_hours: 24, deliverables: "Hợp đồng kinh tế có chữ ký số / con dấu pháp nhân công ty" }
    ]
  },
  {
    code: "SALES_TO_FACTORY_ORDER",
    name: "Kinh Doanh ──► Nhà Máy: Đặt sản xuất Đơn hàng Nội bộ (Kit / Oligo / Thiết bị)",
    source_dept: "Kinh Doanh",
    target_dept: "Đơn Nội Bộ",
    icon: "Factory",
    description: "Luồng liên khối Kinh Doanh ↔ Khối Kỹ Thuật: Tiếp nhận đơn đặt hàng nội bộ (PO KD → Nhà máy), điều phối lệnh SX Kit/Oligo/Thiết bị, kiểm định QA/QC và bàn giao thành phẩm từ Kho Nhà Máy sang Kho Kinh Doanh.",
    sla_days: 7,
    steps: [
      { step_index: 0, title: "Tiếp nhận Đơn Nội Bộ & Kiểm tra năng lực sản xuất / Tồn Kho Nhà Máy", dept: "Đơn Nội Bộ", assignee_name: "", sla_hours: 12, deliverables: "Xác nhận lịch giao cam kết và phát lệnh sản xuất về Phòng Kit / Oligo / Thiết bị" },
      { step_index: 1, title: "Tổ chức Sản xuất Lô Kit / Tổng hợp Oligo / Lắp ráp Thiết bị", dept: "Sản Xuất Kit", assignee_name: "", sla_hours: 72, deliverables: "Hoàn thành Hồ sơ lô điện tử (eBR) / Mẻ tổng hợp Oligo và chuyển mẫu chờ QC" },
      { step_index: 2, title: "Kiểm định Chất lượng (QC), Phê duyệt Xuất xưởng & Cấp COA", dept: "QA/QC", assignee_name: "", sla_hours: 24, deliverables: "Phiếu kết quả kiểm nghiệm đạt chuẩn ISO 13485 & Chứng nhận phân tích (COA)" },
      { step_index: 3, title: "Xuất Kho Nhà Máy & Bàn giao thành phẩm sang Kho Kinh Doanh", dept: "Kho Nhà Máy", assignee_name: "", sla_hours: 12, deliverables: "Phiếu xuất Kho Nhà Máy kèm COA bàn giao sang Kho Kinh Doanh ( hoặc giao thẳng)" }
    ]
  },
  {
    code: "FACTORY_TO_TECH_PROCUREMENT",
    name: "Kho Nhà Máy / SX ──► Cung Ứng Kỹ Thuật: Đề nghị mua NVL & Hóa chất SX (PR Nhà máy)",
    source_dept: "Kho Nhà Máy",
    target_dept: "Cung Ứng Kỹ Thuật",
    icon: "ShoppingCart",
    description: "Độc lập với Cung ứng Kinh doanh: Đề xuất Cung Ứng Kỹ Thuật mua sắm nguyên vật liệu, hóa chất tổng hợp Oligo, enzyme, cột tinh sạch, linh kiện thiết bị phục vụ R&D và Sản xuất.",
    sla_days: 10,
    steps: [
      { step_index: 0, title: "Thẩm định PR Nhà máy, Tìm NCC Kỹ thuật & Đối chiếu CoA/MSDS mẫu", dept: "Cung Ứng Kỹ Thuật", assignee_name: "", sla_hours: 24, deliverables: "Bảng chào giá NCC hóa chất/linh kiện kèm tài liệu kỹ thuật CoA/MSDS" },
      { step_index: 1, title: "Trình Ban Giám Đốc phê duyệt & Phát hành PO Kỹ thuật (Nhà máy)", dept: "Ban Giám Đốc", assignee_name: "", sla_hours: 24, deliverables: "Đơn đặt hàng PO Kỹ thuật đã phê duyệt" },
      { step_index: 2, title: "Tiếp nhận hàng về Kho Nhà Máy (Khu Biệt trữ Quarantine) & Lấy mẫu IQC", dept: "Kho Nhà Máy", assignee_name: "", sla_hours: 48, deliverables: "Biên bản tiếp nhận lô NVL trạng thái QUARANTINE và yêu cầu QA/QC kiểm tra đầu vào" },
      { step_index: 3, title: "Kiểm định IQC Đầu vào & Dán nhãn Released nhập Kho Nhà Máy", dept: "QA/QC", assignee_name: "", sla_hours: 24, deliverables: "Biên bản IQC Đạt (RELEASED) cho phép Kho Nhà Máy đưa vào cấp phát FEFO" }
    ]
  },
  {
    code: "FACTORY_WH_FEFO_ISSUE",
    name: "Sản Xuất / R&D ──► Kho Nhà Máy: Yêu cầu Cấp phát NVL & Hóa chất theo FEFO",
    source_dept: "Sản Xuất Kit",
    target_dept: "Kho Nhà Máy",
    icon: "Package",
    description: "Độc lập với Kho Kinh doanh: Các phòng Sản xuất Kit, Tổng hợp Oligo, R&D, Thiết bị yêu cầu Kho Nhà Máy xuất cấp phát hóa chất, enzyme, vật tư theo nguyên tắc FEFO (First Expired, First Out).",
    sla_days: 1,
    steps: [
      { step_index: 0, title: "Kiểm tra Lô NVL trạng thái RELEASED, Hạn dùng FEFO & Chu kỳ Rã đông", dept: "Kho Nhà Máy", assignee_name: "", sla_hours: 4, deliverables: "Danh sách mã lô (Lot) xuất theo đúng thứ tự FEFO, không vượt ngưỡng Freeze-Thaw" },
      { step_index: 1, title: "Soạn vật tư chuẩn nhiệt độ bảo quản (-20°C / 2-8°C) & Xuất Kho Nhà Máy", dept: "Kho Nhà Máy", assignee_name: "", sla_hours: 4, deliverables: "Phiếu xuất Kho Nhà Máy gắn mã Lệnh sản xuất / Đề tài R&D" },
      { step_index: 2, title: "Ký nhận bàn giao vật tư & Đối chiếu thực tế tại Phòng Sản xuất / Lab", dept: "Sản Xuất Kit", assignee_name: "", sla_hours: 4, deliverables: "Xác nhận đủ số lượng, đúng mã Lot trên Hồ sơ lô điện tử (eBR)" }
    ]
  },
  {
    code: "RND_TECH_TRANSFER",
    name: "Nghiên Cứu R&D ──► Sản Xuất & QA/QC: Chuyển giao Công nghệ & Hồ sơ DMR",
    source_dept: "Nghiên Cứu R&D",
    target_dept: "Sản Xuất Kit",
    icon: "FlaskConical",
    description: "Quy trình chuyển giao thiết kế (Design Transfer - ISO 13485 Mục 7.3) từ phòng Nghiên cứu R&D sang Sản xuất và QA/QC để đưa sản phẩm mới vào sản xuất thương mại.",
    sla_days: 7,
    steps: [
      { step_index: 0, title: "Đóng gói Hồ sơ DHF, Định mức BOM, Quy trình pha chế & Tiêu chuẩn QC", dept: "Nghiên Cứu R&D", assignee_name: "", sla_hours: 24, deliverables: "Bộ hồ sơ chuyển giao công nghệ (DMR dự thảo, SOP pha chế, Spec QC)" },
      { step_index: 1, title: "Thẩm định Hồ sơ Thiết kế (DHF/DMR) & Phê duyệt Tiêu chuẩn Kiểm nghiệm", dept: "QA/QC", assignee_name: "", sla_hours: 48, deliverables: "Biên bản thẩm định QA/QC & Ban hành SOP/TCCS chính thức" },
      { step_index: 2, title: "Sản xuất thử nghiệm Lô Pilot (3 lô thẩm định) & Nghiệm thu Chuyển giao", dept: "Sản Xuất Kit", assignee_name: "", sla_hours: 72, deliverables: "Báo cáo 3 lô Pilot đạt QC và Biên bản hoàn tất Design Transfer" }
    ]
  },
  {
    code: "LAB_TO_DEVICE_MAINT",
    name: "Phòng Lab / SX ──► Kỹ Thuật – Thiết Bị: Yêu cầu Hiệu chuẩn & Sửa chữa Máy móc",
    source_dept: "QA/QC",
    target_dept: "Kỹ Thuật – Thiết Bị",
    icon: "Wrench",
    description: "Yêu cầu phòng Kỹ Thuật – Thiết Bị kiểm tra, bảo trì định kỳ, hiệu chuẩn (Calibration) hoặc khắc phục sự cố máy Realtime PCR, máy tổng hợp Oligo, HPLC, tủ âm sâu.",
    sla_days: 3,
    steps: [
      { step_index: 0, title: "Tiếp nhận yêu cầu, Kiểm tra chẩn đoán lỗi & Tạm khóa thiết bị trên hệ thống", dept: "Kỹ Thuật – Thiết Bị", assignee_name: "", sla_hours: 8, deliverables: "Biên bản chẩn đoán kỹ thuật và phương án sửa chữa / hiệu chuẩn" },
      { step_index: 1, title: "Thực hiện Bảo trì / Sửa chữa / Hiệu chuẩn & Chạy тест chuẩn", dept: "Kỹ Thuật – Thiết Bị", assignee_name: "", sla_hours: 24, deliverables: "Biên bản hiệu chuẩn / bảo trì kỹ thuật và thông số vận hành đạt chuẩn" },
      { step_index: 2, title: "QA/QC nghiệm thu trạng thái thiết bị & Mở khóa đưa vào vận hành", dept: "QA/QC", assignee_name: "", sla_hours: 8, deliverables: "Tem hiệu chuẩn mới và xác nhận mở khóa thiết bị trên phần mềm" }
    ]
  }
];

let fictionalCleanupDone = false;
async function ensureFictionalAssigneesCleaned() {
  if (fictionalCleanupDone) return;
  fictionalCleanupDone = true;
  try {
    await query(`ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS followers JSONB DEFAULT '[]'::jsonb;`).catch(() => {});
    await query(`ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS default_followers JSONB DEFAULT '[]'::jsonb;`).catch(() => {});
    await query(`ALTER TABLE workflow_requests ADD COLUMN IF NOT EXISTS followers JSONB DEFAULT '[]'::jsonb;`).catch(() => {});
    await query(`
      DO $$
      DECLARE col record;
      BEGIN
        FOR col IN
          SELECT table_name, column_name FROM information_schema.columns
           WHERE table_schema = 'public'
             AND (
               (table_name = 'workflow_requests' AND column_name IN ('workflow_code', 'workflow_type', 'title', 'requester_name', 'requester_dept', 'assignee_name', 'target_dept', 'customer_name', 'product_info'))
               OR (table_name = 'company_tasks' AND column_name IN ('task_code', 'title', 'department', 'task_category', 'assignee_name', 'customer_name', 'related_workflow_code', 'created_by', 'created_by_name', 'related_type', 'related_ref'))
               OR (table_name = 'workflow_templates' AND column_name IN ('code', 'name', 'source_dept', 'target_dept', 'created_by'))
             )
             AND data_type = 'character varying'
        LOOP
          EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE TEXT', col.table_name, col.column_name);
        END LOOP;
      END $$;
    `).catch(() => {});

    // 1. Seed 10 built-in workflow templates if any are missing in workflow_templates table, and update legacy titles for Warehouse/Procurement clarity
    const existingCodesRes = await query(`SELECT code, name FROM workflow_templates`);
    const existingCodes = new Set(existingCodesRes.rows.map((r: any) => String(r.code || "").toUpperCase()));
    for (const def of DEFAULT_DB_WORKFLOW_TEMPLATES) {
      if (!existingCodes.has(def.code.toUpperCase())) {
        await query(
          `INSERT INTO workflow_templates (code, name, source_dept, target_dept, icon, description, sla_days, steps, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)`,
          [def.code, def.name, def.source_dept, def.target_dept, def.icon, def.description, def.sla_days, JSON.stringify(def.steps)]
        );
      } else if (["SALES_TO_WAREHOUSE", "TO_PROCUREMENT", "APP_TO_WAREHOUSE"].includes(def.code.toUpperCase())) {
        await query(
          `UPDATE workflow_templates SET name = $1, description = $2 WHERE UPPER(code) = $3`,
          [def.name, def.description, def.code.toUpperCase()]
        );
      }
    }

    // 2. Clean fictional assignees & repair any corrupted deadline years (< 1970, e.g. '1202-11-29' -> '2026-11-29')
    await query(
      `UPDATE company_tasks 
       SET assignee_name = '' 
       WHERE LOWER(TRIM(assignee_name)) IN ('phạm quốc tuấn', 'lê kỹ thuật', 'nguyễn văn a', 'nguyễn văn nam', 'trần thủ kho', 'trần thị thảo', 'đội vận chuyển')`
    );
    const curYearPrefix = String(new Date().getFullYear());
    await query(
      `UPDATE company_tasks
       SET deadline = ($1 || SUBSTRING(deadline::text FROM 5))::date
       WHERE deadline IS NOT NULL
         AND SUBSTRING(deadline::text FROM 1 FOR 4) ~ '^[0-9]{4}$'
         AND SUBSTRING(deadline::text FROM 1 FOR 4)::int < 1970`,
      [curYearPrefix]
    ).catch(async () => {
      // Fallback if deadline column is TEXT/VARCHAR instead of DATE
      await query(
        `UPDATE company_tasks
         SET deadline = $1 || SUBSTRING(deadline::text FROM 5)
         WHERE deadline IS NOT NULL
           AND SUBSTRING(deadline::text FROM 1 FOR 4) ~ '^[0-9]{4}$'
           AND SUBSTRING(deadline::text FROM 1 FOR 4)::int < 1970`,
        [curYearPrefix]
      ).catch(() => {});
    });
    await query(
      `UPDATE workflow_requests 
       SET assignee_name = '' 
       WHERE LOWER(TRIM(assignee_name)) IN ('phạm quốc tuấn', 'lê kỹ thuật', 'nguyễn văn a', 'nguyễn văn nam', 'trần thủ kho', 'trần thị thảo', 'đội vận chuyển')`
    );

    // 2b. Khôi phục Người giao gốc (Chủ nhiệm dự án) và gộp bản sao trùng khi Dự án được đổi mã (VD: DA-THAU-01 -> DTNS-01)
    try {
      const prjStorageRes = await query(`SELECT data FROM app_storage WHERE key = 'unified_thematic_projects' LIMIT 1`);
      const activeProjects: any[] = Array.isArray(prjStorageRes.rows[0]?.data) ? prjStorageRes.rows[0].data : [];
      const activeProjectIds = new Set(activeProjects.map((p: any) => String(p?.id || "").trim().toUpperCase()).filter(Boolean));

      // Dọn các công việc mồ côi của Dự án chuyên đề đã bị xóa khỏi `unified_thematic_projects`
      // (chỉ dọn task sinh từ dự án dạng `TSK-<PRJ_ID>-S<n>(-T<m>)` không thuộc phiếu phối hợp `workflow_requests`)
      if (prjStorageRes.rows.length > 0 && Array.isArray(prjStorageRes.rows[0]?.data)) {
        const wfCodeRows = (await query(`SELECT UPPER(workflow_code) AS code FROM workflow_requests`)).rows;
        const activeWfCodes = new Set(wfCodeRows.map((r: any) => String(r.code || "").trim()).filter(Boolean));
        const candidateProjTasks = (
          await query(
            `SELECT id, task_code, related_workflow_code
               FROM company_tasks
              WHERE COALESCE(related_workflow_code, '') <> ''
                AND UPPER(COALESCE(task_code, '')) ~ '^TSK-(?!WF).+-S[0-9]+(-T[0-9]+)?$'`
          )
        ).rows;
        const orphanIds = candidateProjTasks
          .filter((t: any) => {
            const rel = String(t.related_workflow_code || "").trim().toUpperCase();
            if (!rel || rel.startsWith("WF")) return false;
            return !activeProjectIds.has(rel) && !activeWfCodes.has(rel);
          })
          .map((t: any) => t.id);
        if (orphanIds.length > 0) {
          await query(`DELETE FROM company_tasks WHERE id = ANY($1::int[])`, [orphanIds]);
        }
      }

      for (const prj of activeProjects) {
        const prjId = String(prj?.id || "").trim();
        const prjIdUpper = prjId.toUpperCase();
        const prjLead = String(prj?.createdBy || prj?.lead || "").trim();
        if (!prjId || !prjLead) continue;

        // Nếu các công việc thuộc dự án này bị ghi đè created_by_name bởi người vào sửa mã dự án (khác với Chủ nhiệm dự án prj.lead),
        // khôi phục created_by_name về đúng Chủ nhiệm dự án / Người giao gốc của dự án
        const prjTasksRes = await query(
          `SELECT id, task_code, title, status, result, created_by_name
             FROM company_tasks
            WHERE UPPER(COALESCE(related_workflow_code, '')) = $1
               OR UPPER(COALESCE(task_code, '')) LIKE $2`,
          [prjIdUpper, `TSK-${prjIdUpper}-S%`]
        );

        for (const tRow of prjTasksRes.rows) {
          // Kiểm tra nếu có bản ghi anh em cùng mã dự án cũ (orphan) cho cùng Stage & Task suffix (VD: -S1-T2)
          const suffixMatch = String(tRow.task_code || "").match(/(-S\d+(?:-T\d+)?)$/i);
          let originalCreatorFromOldCopy = "";
          if (suffixMatch) {
            const suffixUpper = suffixMatch[1].toUpperCase();
            const stripPrefix = (s: string) => String(s || "").replace(/^\[[^\]]+\]\s*/, "").trim().toLowerCase();
            const cleanCurrentTitle = stripPrefix(tRow.title);
            const oldCopiesRes = await query(
              `SELECT id, task_code, title, status, result, created_by, created_by_name, related_workflow_code
                 FROM company_tasks
                WHERE id != $1
                  AND UPPER(COALESCE(task_code, '')) LIKE $2`,
              [tRow.id, `%${suffixUpper}`]
            );
            for (const oldRow of oldCopiesRes.rows) {
              const oldWfUpper = String(oldRow.related_workflow_code || "").trim().toUpperCase();
              const isOrphanProject = !oldWfUpper || !activeProjectIds.has(oldWfUpper);
              if (isOrphanProject && stripPrefix(oldRow.title) === cleanCurrentTitle) {
                if (oldRow.created_by_name && !originalCreatorFromOldCopy) {
                  originalCreatorFromOldCopy = oldRow.created_by_name;
                }
                // Xóa bản sao mang mã dự án cũ đã không còn tồn tại trong danh sách Dự án
                await query(`DELETE FROM company_tasks WHERE id = $1`, [oldRow.id]);
              }
            }
          }

          const targetCreator = originalCreatorFromOldCopy || prjLead;
          if (targetCreator && String(tRow.created_by_name || "").trim() !== targetCreator) {
            // Khôi phục tên người giao gốc của dự án
            await query(
              `UPDATE company_tasks SET created_by_name = $1 WHERE id = $2`,
              [targetCreator, tRow.id]
            );
          }
        }
      }
    } catch (prjCleanErr) {
      console.warn("Project rename task reconciliation warning:", prjCleanErr);
    }
    const wfRows = await query(`SELECT * FROM workflow_requests WHERE steps IS NOT NULL`);
    const doneTasksRes = await query(`SELECT task_code, related_workflow_code, result FROM company_tasks WHERE status = 'DONE' AND related_workflow_code IS NOT NULL`);
    const doneTasksByWf = new Map<string, Array<{ task_code: string; result: string }>>();
    for (const dt of doneTasksRes.rows) {
      const code = String(dt.related_workflow_code || "").trim();
      if (!code) continue;
      const arr = doneTasksByWf.get(code) || [];
      arr.push({ task_code: String(dt.task_code || "").trim(), result: String(dt.result || "").trim() });
      doneTasksByWf.set(code, arr);
    }

    for (const row of wfRows.rows) {
      if (Array.isArray(row.steps)) {
        let changed = false;
        let reconciledDoneStep = false;
        const wfCode = String(row.workflow_code || "").trim();
        const wfDoneTasks = doneTasksByWf.get(wfCode) || [];
        const currIdx = typeof row.current_step_index === "number" ? row.current_step_index : 0;
        let nextResultsSummary = String(row.results_summary || "").trim();

        const cleanedSteps = row.steps.map((s: any, idx: number) => {
          let nextStep = { ...s };
          const cleaned = cleanAssigneeName(nextStep?.assignee_name);
          if (cleaned !== (nextStep?.assignee_name || "")) {
            changed = true;
            nextStep.assignee_name = cleaned;
          }
          const expectedTaskCodes = idx === 0
            ? [`TSK-${wfCode}`, `TSK-${wfCode}-S1`]
            : [`TSK-${wfCode}-S${idx + 1}`];
          const matchedDoneTask = idx <= currIdx
            ? wfDoneTasks.find((t) => expectedTaskCodes.some((ec) => ec.toUpperCase() === t.task_code.toUpperCase()))
            : undefined;

          if (
            nextStep.status !== "COMPLETED" &&
            (nextStep.task_completed === true ||
              String(nextStep.deliverables_note || "").includes("Đã hoàn thành trên Bảng Công Việc") ||
              Boolean(matchedDoneTask))
          ) {
            changed = true;
            reconciledDoneStep = true;
            const stepNote = String(nextStep.deliverables_note || matchedDoneTask?.result || "Đã hoàn thành trên Bảng Công Việc").trim();
            nextStep = {
              ...nextStep,
              status: "COMPLETED",
              task_completed: true,
              completed_at: nextStep.completed_at || nowVNDateTime(),
              completed_by: nextStep.completed_by || nextStep.assignee_name || row.assignee_name || "Hệ Thống",
              deliverables_note: stepNote
            };
            const summaryTag = `[B${idx + 1} - ${nextStep.title || `Bước ${idx + 1}`}]`;
            if (stepNote && !nextResultsSummary.includes(summaryTag)) {
              nextResultsSummary = nextResultsSummary
                ? `${nextResultsSummary}\n${summaryTag}: ${stepNote}`
                : `${summaryTag}: ${stepNote}`;
            }
          }
          return nextStep;
        });

        if (reconciledDoneStep && cleanedSteps.length > 0 && !isPurchaseRequest(row)) {
          const nextPendingIdx = cleanedSteps.findIndex((st: any) => st?.status !== "COMPLETED");
          let nextCurrIdx = currIdx;
          let nextWfStatus = row.status;
          let nextTargetDept = row.target_dept;
          let nextAssigneeName = row.assignee_name;

          if (nextPendingIdx !== -1) {
            nextCurrIdx = nextPendingIdx;
            cleanedSteps[nextPendingIdx] = {
              ...cleanedSteps[nextPendingIdx],
              status: "IN_PROGRESS",
              started_at: cleanedSteps[nextPendingIdx].started_at || nowVNDateTime()
            };
            nextTargetDept = cleanedSteps[nextPendingIdx].dept || nextTargetDept;
            nextAssigneeName = cleanedSteps[nextPendingIdx].assignee_name || "";
            nextWfStatus = "IN_PROGRESS";

            const nextTaskCode = `TSK-${wfCode}-S${nextPendingIdx + 1}`;
            const existingNextTask = await query("SELECT id FROM company_tasks WHERE task_code = $1 LIMIT 1", [nextTaskCode]);
            if (existingNextTask.rows.length === 0) {
              const prevStepNote = cleanedSteps[Math.max(0, nextPendingIdx - 1)]?.deliverables_note || "Đã hoàn thành bước trước";
              await query(
                `INSERT INTO company_tasks (
                   task_code, title, department, task_category, assignee_name, customer_name,
                   priority, status, deadline, description, related_workflow_code, logs,
                   created_by_name
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             ON CONFLICT (task_code) DO NOTHING`,
                [
                  nextTaskCode,
                  `[Bước ${nextPendingIdx + 1}/${cleanedSteps.length}] ${cleanedSteps[nextPendingIdx].title} (${wfCode})`,
                  nextTargetDept,
                  "Phối hợp liên phòng ban",
                  nextAssigneeName,
                  row.customer_name || "",
                  row.priority || "MEDIUM",
                  "TODO",
                  row.due_date || null,
                  `Nhiệm vụ: ${cleanedSteps[nextPendingIdx].deliverables || cleanedSteps[nextPendingIdx].title}\nKết quả bước trước: ${prevStepNote}`,
                  wfCode,
                  JSON.stringify([{ time: nowVNDateTime(), action: `Tự động chuyển sang Bước ${nextPendingIdx + 1} sau khi hoàn thành trên Bảng Công Việc`, actor: "Hệ Thống" }]),
                  row.requester_name || "Hệ Thống"
                ]
              );
            }
          } else {
            nextCurrIdx = cleanedSteps.length - 1;
            nextWfStatus = "COMPLETED";
          }

          await query(
            `UPDATE workflow_requests
             SET steps = $1, current_step_index = $2, status = $3, target_dept = $4, assignee_name = $5,
                 results_summary = $6, updated_at = CURRENT_TIMESTAMP
             WHERE id = $7`,
            [
              JSON.stringify(cleanedSteps),
              nextCurrIdx,
              nextWfStatus,
              nextTargetDept,
              nextAssigneeName,
              nextResultsSummary,
              row.id
            ]
          );
        } else if (changed) {
          await query(`UPDATE workflow_requests SET steps = $1 WHERE id = $2`, [JSON.stringify(cleanedSteps), row.id]);
        }
      }
    }
    // Tự động đóng các Task của những bước đã nghiệm thu hoặc phiếu đã hoàn tất từ trước
    await query(`
      UPDATE company_tasks t
      SET status = 'DONE'
      FROM workflow_requests w
      WHERE t.related_workflow_code = w.workflow_code
        AND t.status != 'DONE'
        AND (
          w.status = 'COMPLETED'
          OR (
            COALESCE(w.current_step_index, 0) > 0
            AND t.task_code != ('TSK-' || w.workflow_code || '-S' || (COALESCE(w.current_step_index, 0) + 1)::text)
          )
        )
    `);
    const tmplRows = await query(`SELECT id, steps FROM workflow_templates WHERE steps IS NOT NULL`);
    for (const row of tmplRows.rows) {
      if (Array.isArray(row.steps)) {
        let changed = false;
        const cleanedSteps = row.steps.map((s: any) => {
          const cleaned = cleanAssigneeName(s?.assignee_name);
          if (cleaned !== (s?.assignee_name || "")) {
            changed = true;
            return { ...s, assignee_name: cleaned };
          }
          return s;
        });
        if (changed) {
          await query(`UPDATE workflow_templates SET steps = $1 WHERE id = $2`, [JSON.stringify(cleanedSteps), row.id]);
        }
      }
    }
  } catch (e) {
    console.warn("Could not clean fictional assignees or seed templates:", e);
  }
}

let autoProposalStepReconciled = false;
async function reconcileCompletedAutoProposalSteps() {
  if (autoProposalStepReconciled) return;
  autoProposalStepReconciled = true;
  try {
    const res = await query(
      `SELECT id, workflow_code, status, current_step_index, steps, logs
         FROM workflow_requests
        WHERE steps::text LIKE '%auto_proposal_code%'`
    );
    for (const wf of res.rows) {
      const steps: any[] = Array.isArray(wf.steps) ? wf.steps : [];
      let wfChanged = false;
      const doneAutoStepIndices: number[] = [];
      for (let i = 0; i < steps.length; i++) {
        const st = steps[i];
        if (st && st.auto_proposal_code && st.status !== "COMPLETED") {
          steps[i] = {
            ...st,
            status: "COMPLETED",
            completed_at: st.completed_at || nowVNDateTime(),
            completed_by: st.completed_by || "Hệ Thống Stage-Gate",
            result:
              st.result ||
              st.deliverables_note ||
              `⚡ Đã tự động tạo & gửi Đề xuất [${st.auto_proposal_code}] cho ${st.tech_director_name || st.auto_proposal_approver || "PGĐ Kỹ thuật"} phê duyệt`,
          };
          wfChanged = true;
          doneAutoStepIndices.push(i);
        } else if (st && st.auto_proposal_code && st.status === "COMPLETED") {
          doneAutoStepIndices.push(i);
        }
      }
      if (doneAutoStepIndices.length === 0) continue;

      const lastAutoIdx = doneAutoStepIndices[doneAutoStepIndices.length - 1];
      const allDone = steps.every((s: any) => s?.status === "COMPLETED");
      let nextStatus = wf.status;
      let nextStepIdx = Number(wf.current_step_index ?? 0);
      if (allDone && wf.status !== "COMPLETED") {
        nextStatus = "COMPLETED";
        nextStepIdx = Math.max(0, steps.length - 1);
        wfChanged = true;
      } else if (!allDone && steps[nextStepIdx]?.status === "COMPLETED") {
        const nextPending = steps.findIndex((s: any, idx: number) => idx > lastAutoIdx && s?.status !== "COMPLETED");
        if (nextPending >= 0) {
          steps[nextPending] = { ...steps[nextPending], status: "IN_PROGRESS" };
          nextStepIdx = nextPending;
          wfChanged = true;
        }
      }

      if (wfChanged) {
        await query(
          `UPDATE workflow_requests
              SET steps = $1::jsonb, current_step_index = $2, status = $3, updated_at = CURRENT_TIMESTAMP
            WHERE id = $4`,
          [JSON.stringify(steps), nextStepIdx, nextStatus, wf.id]
        );
      }

      for (const idx of doneAutoStepIndices) {
        const taskCode = idx === 0 ? `TSK-${wf.workflow_code}` : `TSK-${wf.workflow_code}-S${idx + 1}`;
        const propCode = steps[idx]?.auto_proposal_code || "";
        const doneNote = `⚡ Đã tự động tạo & gửi Đề xuất [${propCode}] cho PGĐ Kỹ thuật phê duyệt`;
        await query(
          `UPDATE company_tasks
              SET status = 'DONE',
                  result = CASE WHEN COALESCE(result, '') = '' THEN $1 ELSE result END
            WHERE related_workflow_code = $2 AND task_code = $3 AND status != 'DONE'`,
          [doneNote, wf.workflow_code, taskCode]
        );
      }
      if (nextStatus === "COMPLETED") {
        await query(
          `UPDATE company_tasks SET status = 'DONE' WHERE related_workflow_code = $1 AND status != 'DONE'`,
          [wf.workflow_code]
        );
      }
    }
  } catch (err: any) {
    autoProposalStepReconciled = false;
    console.warn("[workflows] reconcileCompletedAutoProposalSteps warning:", err?.message || err);
  }
}

export async function GET(req: NextRequest) {
  try {
    // Phiên phải còn hiệu lực (tài khoản chưa bị khóa, mật khẩu chưa đổi): proxy chỉ kiểm tra chữ ký cookie
    const authUser = await getAuthorizedUser(req);
    if (!authUser) return unauthorizedResponse();
    setAuditActor(authUser);
    await ensureFictionalAssigneesCleaned();
    await reconcileCompletedAutoProposalSteps();
    const { searchParams } = new URL(req.url);
    const action = searchParams.get("action") || "overview";

    if (action === "overview") {
      const [workflows, tasks, daily, customers, products, personnel, users, templates, recentOrders] = await Promise.all([
        // PR (đề xuất mua hàng) chỉ nằm ở Cung ứng, không hiện trong Quy trình phối hợp
        query(`SELECT * FROM workflow_requests WHERE ${NOT_PR_ROW_SQL} ORDER BY id DESC`),
        query("SELECT * FROM company_tasks ORDER BY id DESC"),
        query("SELECT * FROM company_daily_logs ORDER BY log_date DESC, id DESC LIMIT 100"),
        query("SELECT id, customer_code, name, address, phone, email, contact_person, contacts, classification, region, province FROM sales_customers ORDER BY name ASC"),
        query("SELECT code, name, category, unit, standard_price FROM products ORDER BY name ASC"),
        query("SELECT id, employee_code, full_name, department, position, email, phone FROM personnel ORDER BY full_name ASC"),
        query("SELECT id, username, full_name, department, role, email, permissions FROM users ORDER BY full_name ASC"),
        query("SELECT * FROM workflow_templates WHERE is_active = TRUE ORDER BY id ASC"),
        // Đơn bán gần đây cho ô "Liên quan tới: Đơn hàng" (chỉ mã đơn + khách hàng)
        query("SELECT order_code, customer_name FROM sales_orders ORDER BY id DESC LIMIT 500").catch((err: any) => {
          console.error("[workflows] Không đọc được danh sách đơn hàng:", err?.message || err);
          return { rows: [] as any[] };
        })
      ]);

      return NextResponse.json({
        workflows: workflows.rows,
        tasks: tasks.rows,
        daily: daily.rows,
        customers: customers.rows,
        products: products.rows,
        personnel: personnel.rows,
        users: users.rows,
        templates: templates.rows,
        orders: recentOrders.rows,
        currentUserPermissions: authUser.permissions || {}
      });
    }

    if (action === "templates") {
      const res = await query("SELECT * FROM workflow_templates WHERE is_active = TRUE ORDER BY id ASC");
      return NextResponse.json({ templates: res.rows });
    }

    if (action === "workflows") {
      const res = await query(`SELECT * FROM workflow_requests WHERE ${NOT_PR_ROW_SQL} ORDER BY id DESC`);
      return NextResponse.json({ workflows: res.rows });
    }

    if (action === "tasks") {
      const res = await query("SELECT * FROM company_tasks ORDER BY id DESC");
      return NextResponse.json({ tasks: res.rows });
    }

    return NextResponse.json({ error: "Hành động không hợp lệ" }, { status: 400 });
  } catch (error: any) {
    console.error("Workflow API GET Error:", error);
    return apiErrorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const action = searchParams.get("action");
    const body = await req.json();

    const me = await getAuthorizedUser(req);
    if (!me) return unauthorizedResponse();
    setAuditActor(me);
    if (body && typeof body === "object" && !Array.isArray(body)) {
      // Người thực hiện luôn là người đang đăng nhập (giao diện từng tự khai tên)
      body.actor = me.full_name || me.username;
    }

    // 1. Single Task Create / Update
    if (action === "task") {
      // Phân quyền: chỉ người tạo / Trưởng phòng của phòng đó / BGĐ sửa được toàn bộ; người được giao được cập nhật tiến độ & gia hạn/đổi hạn chót
      if (body.id) {
        const existingTask = (await query("SELECT * FROM company_tasks WHERE id = $1", [body.id])).rows[0];
        if (!existingTask) return NextResponse.json({ error: "Không tìm thấy công việc" }, { status: 404 });
        const access = getTaskAccess(taskActor(me), existingTask);
        if (access === "view") {
          return forbiddenResponse("Bạn chỉ được xem công việc này (không phải người tạo, người được giao hoặc quản lý phòng ban).");
        }
        if (access === "progress") {
          // Người được giao: giữ nguyên nội dung giao việc gốc, nhưng cho phép cập nhật trạng thái, hạn chót (deadline), kết quả, đính kèm, trao đổi, người theo dõi
          for (const k of ["title", "department", "task_category", "assignee_name", "customer_name", "priority", "description", "related_type", "related_ref"]) {
            body[k] = existingTask[k];
          }
          if (body.deadline === undefined || body.deadline === null || body.deadline === "") {
            body.deadline = existingTask.deadline;
          }
          if (body.followers === undefined) {
            body.followers = existingTask.followers;
          }
        }
      }
      if (body.deadline) {
        body.deadline = normalizeTaskDeadlineIso(body.deadline);
      }
      // Người sửa không đổi trạng thái (vẫn là trạng thái lúc mở form) mà việc đã được người khác cập nhật tiến độ trong lúc đó:
      // giữ trạng thái mới trong CSDL, không ghi đè bằng bản form cũ.
      if (body.id && body.base_status) {
        const cur = (await query("SELECT status FROM company_tasks WHERE id = $1", [body.id])).rows[0];
        if (cur && String(cur.status) !== String(body.base_status) && String(body.status || "") === String(body.base_status)) {
          body.status = cur.status;
        }
      }
      if (body.status && !TASK_STATUS_IDS.has(String(body.status))) {
        return NextResponse.json({ error: `Trạng thái công việc không hợp lệ: ${body.status}` }, { status: 400 });
      }
      const relatedType = body.related_type && TASK_RELATED_TYPE_IDS.has(String(body.related_type)) ? String(body.related_type) : null;
      const relatedRef = relatedType ? String(body.related_ref || "").trim().slice(0, 255) || null : null;
      const normalizedFollowers = parseTaskFollowers(body.followers);
      const {
        id,
        task_code,
        title,
        department,
        task_category,
        assignee_name,
        customer_name,
        priority,
        status,
        deadline,
        description,
        related_workflow_code,
        logs,
        result,
        attachments,
        created_by_name: requestedCreatedByName,
        created_by: requestedCreatedBy
      } = body;

      // Báo cáo kết quả của công việc thuộc một phiếu phối hợp: đăng vào "Trao đổi nội bộ" của phiếu để bên yêu cầu thấy
      const prevTask = id ? (await query("SELECT task_code, title, assignee_name, status, deadline, priority, department, result, attachments, logs, related_workflow_code, followers, created_by, created_by_name FROM company_tasks WHERE id = $1", [id])).rows[0] : null;
      // Lịch sử thay đổi tự động (ai đổi gì, lúc nào): luôn lấy prevTask.logs từ CSDL làm gốc, rồi gộp thêm các comment mới từ client
      let mergedLogs: any[] = [];
      if (prevTask) {
        const dbLogs: any[] = Array.isArray(prevTask.logs) ? prevTask.logs : [];
        const clientLogs: any[] = Array.isArray(logs) ? logs : [];
        mergedLogs = [...dbLogs];
        for (const cl of clientLogs) {
          if (!cl) continue;
          const isDup = mergedLogs.some(
            (dl) => dl && dl.time === cl.time && dl.type === cl.type && dl.text === cl.text
          );
          if (!isDup) mergedLogs.push(cl);
        }

        const actorDisplay = me.full_name || me.username || "Nhân viên";
        const prevDeadlineIso = normalizeTaskDeadlineIso(prevTask.deadline);
        const nextDeadlineIso = normalizeTaskDeadlineIso(deadline);
        const nowStr = nowVNDateTime();

        if (nextDeadlineIso && prevDeadlineIso !== nextDeadlineIso) {
          const oldVN = prevDeadlineIso ? formatDeadlineVN(prevDeadlineIso) : "Chưa đặt";
          const newVN = formatDeadlineVN(nextDeadlineIso);
          mergedLogs.push({
            time: nowStr,
            author: actorDisplay,
            type: "change",
            field: "deadline",
            oldDeadline: prevDeadlineIso || "",
            newDeadline: nextDeadlineIso,
            text: `📅 Đã thay đổi hạn hoàn thành: ${oldVN} → ${newVN}`
          });
        }

        const label: Record<string, string> = { title: "Tiêu đề", assignee_name: "Người phụ trách", status: "Trạng thái", priority: "Ưu tiên", department: "Phòng ban" };
        const next: Record<string, any> = { title, assignee_name, status, priority, department };
        const fmt = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").trim());
        const otherChanges = Object.keys(label)
          .filter(k => next[k] !== undefined && fmt(prevTask[k]) !== fmt(next[k]))
          .map(k => `${label[k]}: "${fmt(prevTask[k])}" → "${fmt(next[k])}"`);
        if (otherChanges.length) {
          mergedLogs.push({ time: nowStr, author: actorDisplay, type: "change", text: otherChanges.join("; ") });
        }
      } else {
        mergedLogs = Array.isArray(logs) ? logs : [];
      }
      const postReportToWorkflow = async (taskCode: string | null) => {
        const wfCode = String(related_workflow_code || prevTask?.related_workflow_code || "").trim();
        const text = String(result || "").trim();
        const effectiveTaskCode = String(taskCode || prevTask?.task_code || "").trim();
        const actorName = me.full_name || me.username || assignee_name || "Nhân viên";

        // 1. Đẩy báo cáo kết quả vào luồng Trao đổi nội bộ của Phiếu phối hợp
        if (wfCode && text && text !== String(prevTask?.result || "").trim()) {
          const prevAtt: any[] = Array.isArray(prevTask?.attachments) ? prevTask.attachments : [];
          const seen = new Set(prevAtt.map((a: any) => String(a?.url || a?.name || "")));
          const newAtt = (Array.isArray(attachments) ? attachments : []).filter((a: any) => !seen.has(String(a?.url || a?.name || "")));
          const comment = {
            author: actorName,
            time: nowVNDateTime(),
            text,
            attachments: newAtt,
            source: "task",
            task_code: effectiveTaskCode || null
          };
          await query(
            `UPDATE workflow_requests SET comments = COALESCE(comments, '[]'::jsonb) || $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE workflow_code = $2`,
            [JSON.stringify([comment]), wfCode]
          );
        }

        // 2. Đồng bộ trạng thái Task (IN_PROGRESS / DONE) ngược về Phiếu phối hợp (workflow_requests)
        if (wfCode && status && (!prevTask || prevTask.status !== status || (text && text !== String(prevTask?.result || "").trim()))) {
          const wfRes = await query("SELECT * FROM workflow_requests WHERE workflow_code = $1 LIMIT 1", [wfCode]);
          if (wfRes.rows.length > 0) {
            const wfRow = wfRes.rows[0];
            const wfSteps = Array.isArray(wfRow.steps) ? [...wfRow.steps] : [];
            const currIdx = typeof wfRow.current_step_index === "number" ? wfRow.current_step_index : 0;
            const stepMatch = effectiveTaskCode.match(/-S(\d+)$/i);
            const targetStepIdx = stepMatch ? Math.max(0, Number(stepMatch[1]) - 1) : currIdx;
            const wfLogs = Array.isArray(wfRow.logs) ? [...wfRow.logs] : [];
            let nextWfStatus = wfRow.status;
            let nextCurrentStepIndex = currIdx;
            let nextTargetDept = wfRow.target_dept;
            let nextAssigneeName = wfRow.assignee_name;
            let nextResultsSummary = String(wfRow.results_summary || "").trim();

            if (status === "IN_PROGRESS") {
              if (nextWfStatus === "PENDING") nextWfStatus = "IN_PROGRESS";
              if (wfSteps[targetStepIdx] && wfSteps[targetStepIdx].status === "PENDING") {
                wfSteps[targetStepIdx] = {
                  ...wfSteps[targetStepIdx],
                  status: "IN_PROGRESS",
                  started_at: wfSteps[targetStepIdx].started_at || nowVNDateTime()
                };
              }
            } else if (status === "DONE") {
              const stepNote = text || wfSteps[targetStepIdx]?.deliverables_note || "Đã hoàn thành trên Bảng Công Việc";
              const completedStepTitle = wfSteps[targetStepIdx]?.title || `Bước ${targetStepIdx + 1}`;
              if (wfSteps[targetStepIdx]) {
                wfSteps[targetStepIdx] = {
                  ...wfSteps[targetStepIdx],
                  status: "COMPLETED",
                  task_completed: true,
                  completed_at: wfSteps[targetStepIdx].completed_at || nowVNDateTime(),
                  completed_by: wfSteps[targetStepIdx].completed_by || actorName,
                  deliverables_note: stepNote
                };
              }
              if (!isPurchaseRequest(wfRow) && stepNote) {
                const summaryTag = wfSteps.length > 0
                  ? `[B${targetStepIdx + 1} - ${completedStepTitle}]`
                  : `[${effectiveTaskCode || "Task"}]`;
                if (!nextResultsSummary.includes(summaryTag)) {
                  nextResultsSummary = nextResultsSummary
                    ? `${nextResultsSummary}\n${summaryTag}: ${stepNote}`
                    : `${summaryTag}: ${stepNote}`;
                }
              }

              if (wfSteps.length > 0 && !isPurchaseRequest(wfRow)) {
                const nextPendingIdx = wfSteps.findIndex((st: any) => st?.status !== "COMPLETED");
                if (nextPendingIdx !== -1) {
                  nextCurrentStepIndex = nextPendingIdx;
                  wfSteps[nextPendingIdx] = {
                    ...wfSteps[nextPendingIdx],
                    status: "IN_PROGRESS",
                    started_at: wfSteps[nextPendingIdx].started_at || nowVNDateTime()
                  };
                  nextTargetDept = wfSteps[nextPendingIdx].dept || nextTargetDept;
                  nextAssigneeName = wfSteps[nextPendingIdx].assignee_name || "";
                  nextWfStatus = "IN_PROGRESS";

                  if (prevTask?.status !== "DONE") {
                    wfLogs.push({
                      time: nowVNDateTime(),
                      action: `[Bảng Công Việc → Tự động hoàn thành Bước ${targetStepIdx + 1}: ${completedStepTitle}] ➔ Chuyển sang Bước ${nextPendingIdx + 1}: ${wfSteps[nextPendingIdx].title || `Bước ${nextPendingIdx + 1}`} (${nextAssigneeName || "Chờ phân công"} - ${nextTargetDept})`,
                      actor: actorName
                    });
                  }

                  const nextTaskCode = `TSK-${wfCode}-S${nextPendingIdx + 1}`;
                  const existingNextTask = await query("SELECT id FROM company_tasks WHERE task_code = $1 LIMIT 1", [nextTaskCode]);
                  if (existingNextTask.rows.length > 0) {
                    await query(
                      `UPDATE company_tasks
                       SET title = $1, department = $2, assignee_name = $3,
                           status = CASE WHEN status = 'DONE' THEN status ELSE 'TODO' END,
                           description = $4,
                           logs = COALESCE(logs, '[]'::jsonb) || $5::jsonb
                       WHERE id = $6`,
                      [
                        `[Bước ${nextPendingIdx + 1}/${wfSteps.length}] ${wfSteps[nextPendingIdx].title} (${wfCode})`,
                        nextTargetDept,
                        nextAssigneeName,
                        `Nhiệm vụ: ${wfSteps[nextPendingIdx].deliverables || wfSteps[nextPendingIdx].title}\nKết quả bước trước: ${stepNote}`,
                        JSON.stringify([{ time: nowVNDateTime(), action: `Tự động kích hoạt Bước ${nextPendingIdx + 1} sau khi hoàn thành Bước ${targetStepIdx + 1} trên Bảng Công Việc`, actor: actorName }]),
                        existingNextTask.rows[0].id
                      ]
                    );
                  } else {
                    await query(
                      `INSERT INTO company_tasks (
                         task_code, title, department, task_category, assignee_name, customer_name,
                         priority, status, deadline, description, related_workflow_code, logs,
                         created_by, created_by_name, followers
                       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
             ON CONFLICT (task_code) DO NOTHING`,
                      [
                        nextTaskCode,
                        `[Bước ${nextPendingIdx + 1}/${wfSteps.length}] ${wfSteps[nextPendingIdx].title} (${wfCode})`,
                        nextTargetDept,
                        "Phối hợp liên phòng ban",
                        nextAssigneeName,
                        wfRow.customer_name || "",
                        wfRow.priority || "MEDIUM",
                        "TODO",
                        wfRow.due_date || null,
                        `Nhiệm vụ: ${wfSteps[nextPendingIdx].deliverables || wfSteps[nextPendingIdx].title}\nKết quả bước trước: ${stepNote}`,
                        wfCode,
                        JSON.stringify([{ time: nowVNDateTime(), action: `Tự động chuyển giao từ Bước ${targetStepIdx + 1} (hoàn thành trên Bảng Công Việc)`, actor: actorName }]),
                        me.username || null,
                        wfRow.requester_name || actorName,
                        JSON.stringify(parseTaskFollowers(wfRow.followers))
                      ]
                    );
                  }
                } else {
                  nextCurrentStepIndex = wfSteps.length - 1;
                  nextWfStatus = "COMPLETED";
                  if (prevTask?.status !== "DONE") {
                    wfLogs.push({
                      time: nowVNDateTime(),
                      action: `[Bảng Công Việc → Tự động hoàn thành Bước ${targetStepIdx + 1}: ${completedStepTitle}] ➔ Hoàn tất toàn bộ quy trình (${wfSteps.length} bước)!`,
                      actor: actorName
                    });
                  }
                }
              } else {
                if (prevTask?.status !== "DONE") {
                  wfLogs.push({
                    time: nowVNDateTime(),
                    action: `[Bảng Công Việc]: ${actorName} đã hoàn thành công việc ${effectiveTaskCode || ""}${text ? ` — Kết quả: ${text}` : ""}`,
                    actor: actorName
                  });
                }
                // Nếu quy trình 1 bước (không cấu hình nhiều bước) và không phải PR cần quyền duyệt riêng -> hoàn tất phiếu
                if (wfSteps.length === 0 && !isPurchaseRequest(wfRow) && nextWfStatus !== "COMPLETED") {
                  nextWfStatus = "COMPLETED";
                } else if (nextWfStatus === "PENDING") {
                  nextWfStatus = "IN_PROGRESS";
                }
              }
            }

            await query(
              `UPDATE workflow_requests
               SET status = $1, steps = $2, logs = $3,
                   current_step_index = $4, target_dept = $5, assignee_name = $6,
                   results_summary = $7,
                   updated_at = CURRENT_TIMESTAMP
               WHERE id = $8`,
              [
                nextWfStatus,
                JSON.stringify(wfSteps),
                JSON.stringify(wfLogs),
                nextCurrentStepIndex,
                nextTargetDept,
                nextAssigneeName,
                nextResultsSummary,
                wfRow.id
              ]
            );
          }
        }

        // 3. Đồng bộ trạng thái, kết quả & file đính kèm của Task ngược về Dự án / Kế hoạch chuyên đề (unified_thematic_projects trong app_storage)
        const prjCodeMatch = effectiveTaskCode.match(/^TSK-(.+)-S(\d+)(?:-T(\d+))?$/i);
        const prjIdCandidate = prjCodeMatch ? prjCodeMatch[1] : wfCode;
        if (prjIdCandidate && (status || text !== undefined || attachments !== undefined)) {
          try {
            const stRes = await query("SELECT data FROM app_storage WHERE key = 'unified_thematic_projects' LIMIT 1");
            const rawProjects = stRes.rows[0]?.data;
            const projects = typeof rawProjects === "string" ? JSON.parse(rawProjects) : rawProjects;
            if (Array.isArray(projects)) {
              let changed = false;
              const mappedSubStatus = status === "DONE" ? "completed" : status === "IN_PROGRESS" ? "in_progress" : "pending";
              const safeAtts = Array.isArray(attachments) ? attachments : undefined;
              const updatedProjects = projects.map((p: any) => {
                if (String(p.id).toUpperCase() !== String(prjIdCandidate).toUpperCase()) return p;
                const stages = Array.isArray(p.stages) ? [...p.stages] : [];
                if (prjCodeMatch) {
                  const stgIdx = Math.max(0, Number(prjCodeMatch[2]) - 1);
                  const subTaskIdx = prjCodeMatch[3] ? Math.max(0, Number(prjCodeMatch[3]) - 1) : null;
                  if (stages[stgIdx]) {
                    const curStage = { ...stages[stgIdx] };
                    const curTasks = Array.isArray(curStage.tasks) ? [...curStage.tasks] : [];
                    if (subTaskIdx !== null && curTasks[subTaskIdx]) {
                      const prevSub = curTasks[subTaskIdx];
                      const nextSub = {
                        ...prevSub,
                        ...(status ? { status: mappedSubStatus } : {}),
                        ...(text ? { result: text } : {}),
                        ...(safeAtts ? { attachments: safeAtts } : {})
                      };
                      if (JSON.stringify(nextSub) !== JSON.stringify(prevSub)) {
                        curTasks[subTaskIdx] = nextSub;
                        curStage.tasks = curTasks;
                        changed = true;
                      }
                      const allSubDone = curTasks.length > 0 && curTasks.every((t: any) => t.status === "completed");
                      const anySubActive = curTasks.some((t: any) => t.status === "completed" || t.status === "in_progress");
                      const derivedStageStatus = allSubDone ? "completed" : anySubActive ? "in_progress" : "pending";
                      if (curStage.status !== derivedStageStatus) {
                        curStage.status = derivedStageStatus;
                        changed = true;
                      }
                    } else if (status && curStage.status !== mappedSubStatus) {
                      curStage.status = mappedSubStatus;
                      changed = true;
                    }
                    stages[stgIdx] = curStage;
                  }
                }
                const allDone = stages.length > 0 && stages.every((s: any) => s.status === "completed");
                const anyActive = stages.some((s: any) => s.status === "completed" || s.status === "in_progress");
                const nextPrjStatus = allDone ? "Completed" : (anyActive && p.status === "Planning" ? "Active" : p.status);
                if (nextPrjStatus !== p.status) changed = true;
                return { ...p, stages, status: nextPrjStatus };
              });
              if (changed) {
                await query(
                  `UPDATE app_storage SET data = $1::jsonb, version = COALESCE(version, 1) + 1, updated_at = CURRENT_TIMESTAMP WHERE key = 'unified_thematic_projects'`,
                  [JSON.stringify(updatedProjects)]
                );
              }
            }
          } catch {}
        }
      };

      if (id) {
        const nextTaskCode = String(task_code || prevTask?.task_code || "").trim() || null;
        const preservedCreatedBy = prevTask?.created_by || requestedCreatedBy || me.username;
        const preservedCreatedByName = prevTask?.created_by_name || requestedCreatedByName || me.full_name || me.username;
        await query(
          `UPDATE company_tasks
           SET title=$1, department=$2, task_category=$3, assignee_name=$4, customer_name=$5,
               priority=$6, status=$7, deadline=$8, description=$9, related_workflow_code=COALESCE($10, related_workflow_code),
               logs=$11, result=$12, attachments=$13, related_type=$15, related_ref=$16, followers=$17::jsonb,
               task_code=COALESCE($18, task_code),
               created_by=COALESCE($19, created_by),
               created_by_name=COALESCE($20, created_by_name)
           WHERE id=$14`,
          [
            title,
            department || "Kinh Doanh",
            task_category || "Chung",
            assignee_name || "",
            customer_name || "",
            priority || "MEDIUM",
            status || "TODO",
            deadline || null,
            description || "",
            related_workflow_code || null,
            JSON.stringify(mergedLogs),
            result || "",
            JSON.stringify(attachments || []),
            id,
            relatedType,
            relatedRef,
            JSON.stringify(normalizedFollowers),
            nextTaskCode,
            preservedCreatedBy,
            preservedCreatedByName
          ]
        );
        await postReportToWorkflow(nextTaskCode || prevTask?.task_code || null);
        const renamed = prevTask && String(prevTask.title || "").trim() !== String(title || "").trim();
        await logAudit("UPDATE", "TASKS", `Cập nhật công việc ${nextTaskCode || prevTask?.task_code || ""}: ${renamed ? `"${prevTask.title}" → ` : ""}${title} (${department})${prevTask && String(prevTask.assignee_name || "") !== String(assignee_name || "") ? ` [phụ trách: ${prevTask.assignee_name || "-"} → ${assignee_name || "-"}]` : ""}`);
      } else {
        // Chặn tạo trùng: cùng người tạo, cùng tiêu đề, cùng người phụ trách vừa tạo trong 60 giây (bấm Lưu 2 lần / mạng chậm
        // gửi lại) -> trả về việc đã có, không tạo thêm. Tạo lại có chủ đích sau đó vẫn được.
        const effectiveCreatorUsername = String(requestedCreatedBy || me.username || "").trim();
        const effectiveCreatorName = String(requestedCreatedByName || me.full_name || me.username || "").trim();
        const dup = (await query(
          `SELECT task_code FROM company_tasks
            WHERE created_by = $1
              AND LOWER(TRIM(title)) = LOWER(TRIM($2))
              AND COALESCE(TRIM(assignee_name), '') = COALESCE(TRIM($3), '')
              AND created_at > CURRENT_TIMESTAMP - INTERVAL '60 seconds'
            ORDER BY id DESC LIMIT 1`,
          [effectiveCreatorUsername, String(title || ""), String(assignee_name || "")]
        )).rows[0];
        if (dup) {
          return NextResponse.json({ success: true, duplicate: true, task: { task_code: dup.task_code } });
        }
        // Mã do màn hình gửi (vd. TSK-PRJ-…-S1 của giai đoạn dự án) là mã cố định: nếu đã có thì trả về việc đó,
        // không tạo bản thứ hai. Mã tự cấp lấy từ bộ đếm của máy chủ (không dùng giờ hệ thống → không trùng).
        const requestedCode = String(task_code || "").trim();
        const taskCodeExists = async (c: string) => (await query("SELECT 1 FROM company_tasks WHERE task_code = $1 LIMIT 1", [c])).rows.length > 0;
        if (requestedCode && (await taskCodeExists(requestedCode))) {
          return NextResponse.json({ success: true, duplicate: true, task: { task_code: requestedCode } });
        }
        const code = requestedCode || (await generateTaskCode(taskCodeExists));
        try {
        await query(
          `INSERT INTO company_tasks (
             task_code, title, department, task_category, assignee_name, customer_name,
             priority, status, deadline, description, related_workflow_code, logs, result, attachments,
             created_by, created_by_name, related_type, related_ref, followers
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb)`,
          [
            code,
            title,
            department || "Kinh Doanh",
            task_category || "Chung",
            assignee_name || "",
            customer_name || "",
            priority || "MEDIUM",
            status || "TODO",
            deadline || null,
            description || "",
            related_workflow_code || null,
            JSON.stringify(logs || []),
            result || "",
            JSON.stringify(attachments || []),
            effectiveCreatorUsername,
            effectiveCreatorName,
            relatedType,
            relatedRef,
            JSON.stringify(normalizedFollowers)
          ]
        );
        } catch (e) {
          // hai lần lưu cùng một mã cố định gần như cùng lúc: ràng buộc duy nhất chặn bản thứ hai
          if (isUniqueViolation(e)) return NextResponse.json({ success: true, duplicate: true, task: { task_code: code } });
          throw e;
        }
        await postReportToWorkflow(code);
        await logAudit("CREATE", "TASKS", `Tạo mới công việc: ${code} - ${title} (${department})`);
        return NextResponse.json({ success: true, task: { task_code: code } });
      }

      return NextResponse.json({ success: true });
    }

    // 1a. Cập nhật danh sách Người theo dõi (Followers — Chỉ theo dõi, không duyệt) của Công việc
    if (action === "task_followers") {
      const { id, followers } = body;
      if (!id) {
        return NextResponse.json({ error: "Thiếu mã định danh công việc" }, { status: 400 });
      }
      const taskRes = await query("SELECT * FROM company_tasks WHERE id = $1 LIMIT 1", [id]);
      if (taskRes.rows.length === 0) {
        return NextResponse.json({ error: "Không tìm thấy công việc" }, { status: 404 });
      }
      const taskRow = taskRes.rows[0];
      const nextFollowers = parseTaskFollowers(followers);
      const actorName = me.full_name || me.username || "Nhân viên";
      const prevLogs: any[] = Array.isArray(taskRow.logs) ? [...taskRow.logs] : [];
      prevLogs.push({
        time: nowVNDateTime(),
        author: actorName,
        type: "change",
        text: `Cập nhật Người theo dõi (chỉ xem): ${nextFollowers.length > 0 ? nextFollowers.join(", ") : "Không có"}`
      });
      await query(
        `UPDATE company_tasks SET followers = $1::jsonb, logs = $2 WHERE id = $3`,
        [JSON.stringify(nextFollowers), JSON.stringify(prevLogs), id]
      );
      await logAudit(
        "UPDATE",
        "TASKS",
        `Cập nhật người theo dõi công việc ${taskRow.task_code || id}: ${nextFollowers.join(", ") || "Trống"}`
      );
      return NextResponse.json({
        success: true,
        followers: nextFollowers,
        logs: prevLogs
      });
    }

    // 1b. Comment / Directive on Task (Trao đổi & Chỉ đạo trực tiếp trong Công việc)
    if (action === "task_comment") {
      const { id, text, role_type, reopen_status, attachments } = body;
      const cleanText = String(text || "").trim();
      if (!id || !cleanText) {
        return NextResponse.json({ error: "Vui lòng nhập nội dung trao đổi / chỉ đạo" }, { status: 400 });
      }
      const taskRes = await query("SELECT * FROM company_tasks WHERE id = $1 LIMIT 1", [id]);
      if (taskRes.rows.length === 0) {
        return NextResponse.json({ error: "Không tìm thấy công việc" }, { status: 404 });
      }
      const taskRow = taskRes.rows[0];
      const actorName = me.full_name || me.username || body.author || "Nhân viên";
      const isManagerOrAdmin = isAdminUser(me) || hasPermission(me, "workspace.approve_dept");
      const effectiveRole = role_type || (isManagerOrAdmin ? "directive" : "comment");

      const currentLogs: any[] = Array.isArray(taskRow.logs) ? [...taskRow.logs] : [];
      const commentEntry = {
        type: "comment",
        role: effectiveRole,
        author: actorName,
        time: nowVNDateTime(),
        text: cleanText,
        attachments: Array.isArray(attachments) ? attachments : []
      };
      currentLogs.push(commentEntry);

      if (reopen_status && (getTaskAccess(taskActor(me), taskRow) === "view" || !TASK_STATUS_IDS.has(String(reopen_status)))) {
        return forbiddenResponse("Bạn không có quyền đổi trạng thái công việc này.");
      }
      const nextStatus = reopen_status || taskRow.status;
      if (reopen_status && reopen_status !== taskRow.status) {
        currentLogs.push({
          time: nowVNDateTime(),
          author: actorName,
          type: "change",
          text: `Chỉ đạo triển khai tiếp — Trạng thái: "${taskRow.status}" → "${reopen_status}"`
        });
      }

      await query(
        `UPDATE company_tasks SET logs = $1, status = $2 WHERE id = $3`,
        [JSON.stringify(currentLogs), nextStatus, id]
      );

      let wfComments: any = null;
      if (taskRow.related_workflow_code) {
        const wfComment = {
          author: actorName,
          time: commentEntry.time,
          text: effectiveRole === "directive" ? `[Chỉ đạo CV ${taskRow.task_code || ""}]: ${cleanText}` : cleanText,
          attachments: commentEntry.attachments,
          source: "task",
          task_code: taskRow.task_code || null
        };
        const wfUpdate = await query(
          `UPDATE workflow_requests
           SET comments = COALESCE(comments, '[]'::jsonb) || $1::jsonb,
               updated_at = CURRENT_TIMESTAMP
           WHERE workflow_code = $2
           RETURNING comments`,
          [JSON.stringify([wfComment]), taskRow.related_workflow_code]
        );
        if (wfUpdate.rows.length > 0) {
          wfComments = wfUpdate.rows[0].comments;
        }
      }

      await logAudit(
        "COMMENT",
        "TASKS",
        `${effectiveRole === "directive" ? "Chỉ đạo" : "Trao đổi"} trên công việc ${taskRow.task_code || id}: "${cleanText.slice(0, 80)}"`
      );

      return NextResponse.json({
        success: true,
        logs: currentLogs,
        status: nextStatus,
        wfComments
      });
    }

    // 2. Batch Import Tasks From Excel
    if (action === "batch_tasks_excel") {
      const { items } = body;
      if (!Array.isArray(items) || items.length === 0) {
        return NextResponse.json({ error: "Dữ liệu danh sách rỗng" }, { status: 400 });
      }

      let insertedCount = 0;
      const skippedCodes: string[] = [];
      for (const item of items) {
        const excelCodeExists = async (c: string) => (await query("SELECT 1 FROM company_tasks WHERE task_code = $1 LIMIT 1", [c])).rows.length > 0;
        const code = String(item.task_code || "").trim() || (await generateTaskCode(excelCodeExists));
        const ins = await query(
          `INSERT INTO company_tasks (
             task_code, title, department, task_category, assignee_name, customer_name,
             priority, status, deadline, description, logs
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (task_code) DO NOTHING`,
          [
            code,
            item.title || "Công việc từ Excel",
            item.department || "Kinh Doanh",
            item.task_category || "Nhập từ Excel",
            item.assignee_name || "",
            item.customer_name || "",
            item.priority || "MEDIUM",
            item.status || "TODO",
            item.deadline || null,
            item.description || "",
            JSON.stringify([{ time: nowVNDateTime(), action: "Nhập khẩu từ file Excel", actor: "Hệ Thống" }])
          ]
        );
        if ((ins.rowCount ?? 0) > 0) insertedCount++;
        else skippedCodes.push(code);
      }

      await logAudit("IMPORT_EXCEL", "TASKS", `Nhập thành công ${insertedCount} công việc từ file Excel${skippedCodes.length ? ` (bỏ qua ${skippedCodes.length} mã đã có: ${skippedCodes.slice(0, 10).join(", ")})` : ""}`);
      return NextResponse.json({ success: true, count: insertedCount, skipped: skippedCodes });
    }

    // 3. Workflow Request Create / Update
    if (action === "workflow") {
      const {
        id,
        workflow_code,
        workflow_type,
        title,
        priority,
        status,
        requester_name,
        requester_dept,
        assignee_name,
        target_dept,
        customer_name,
        product_info,
        due_date,
        description,
        results_summary,
        attachments,
        comments,
        logs,
        steps,
        current_step_index
      } = body;

      if (id) {
        const existingRes = await query("SELECT * FROM workflow_requests WHERE id = $1", [id]);
        if (existingRes.rows.length === 0) {
          return NextResponse.json({ error: "Không tìm thấy phiếu quy trình" }, { status: 404 });
        }
        const existing = existingRes.rows[0];
        if (!canActOnWorkflow(me, existing)) {
          return forbiddenResponse("Bạn không có quyền chỉnh sửa phiếu quy trình này.");
        }
        const isRollback = Boolean(body.force_rollback);

        // FSM Monotonic Guards
        const WF_STATUS_HIERARCHY: Record<string, number> = {
          "PENDING": 0,
          "IN_PROGRESS": 1,
          "COMPLETED": 2,
          "CANCELLED": 99,
          "REJECTED": 99
        };

        let safeStepIndex = typeof current_step_index === "number" ? current_step_index : (existing.current_step_index || 0);
        let safeStatus = status || existing.status || "PENDING";
        
        if (!isRollback) {
          const oldIdx = typeof existing.current_step_index === "number" ? existing.current_step_index : 0;
          if (safeStepIndex < oldIdx) {
            safeStepIndex = oldIdx; // Bảo vệ: Không để form sửa lùi bước hiện tại
          }
          const currLevel = WF_STATUS_HIERARCHY[existing.status?.toUpperCase()] ?? 0;
          const nextLevel = WF_STATUS_HIERARCHY[safeStatus?.toUpperCase()] ?? 0;
          if (nextLevel < currLevel && safeStatus?.toUpperCase() !== "CANCELLED" && safeStatus?.toUpperCase() !== "REJECTED") {
            safeStatus = existing.status; // Giữ trạng thái tiến độ cao nhất
          }
        }

        if (
          isPurchaseRequest(existing) &&
          PR_DECISION_STATUSES.has(String(safeStatus || "").toUpperCase()) &&
          String(safeStatus || "").toUpperCase() !== String(existing.status || "").toUpperCase() &&
          !canApprovePurchaseRequest(me)
        ) {
          return forbiddenResponse("Chỉ Trưởng bộ phận Cung ứng / Ban Giám Đốc mới được duyệt / kết thúc đề xuất mua hàng (PR).");
        }

        // Merge steps safely so already completed steps retain completed_at and deliverables unless explicitly edited
        let safeSteps = Array.isArray(steps) && steps.length > 0 ? steps : (existing.steps || []);
        if (Array.isArray(existing.steps) && Array.isArray(safeSteps)) {
          safeSteps = safeSteps.map((st: any, idx: number) => {
            const oldSt = existing.steps[idx];
            const preservedStartedAt = st.started_at || oldSt?.started_at || (idx === safeStepIndex ? nowVNDateTime() : undefined);
            if (!isRollback && oldSt && oldSt.status === "COMPLETED" && st.status !== "COMPLETED") {
              return { 
                ...st, 
                started_at: preservedStartedAt,
                status: "COMPLETED", 
                completed_at: oldSt.completed_at || st.completed_at, 
                completed_by: oldSt.completed_by || st.completed_by, 
                deliverables_note: st.deliverables_note || oldSt.deliverables_note 
              };
            }
            return {
              ...st,
              ...(preservedStartedAt ? { started_at: preservedStartedAt } : {}),
              ...(oldSt?.completed_at && !st.completed_at ? { completed_at: oldSt.completed_at } : {}),
              ...(oldSt?.last_reminded_at && !st.last_reminded_at ? { last_reminded_at: oldSt.last_reminded_at } : {})
            };
          });
        }

        if (safeSteps.length > 0) {
          safeStepIndex = Math.min(Math.max(0, safeStepIndex), safeSteps.length - 1);
        } else {
          safeStepIndex = 0;
        }

        const activeStep = safeSteps.length > 0 ? (safeSteps[safeStepIndex] || safeSteps[0]) : null;
        const effectiveTargetDept = activeStep?.dept || target_dept || existing.target_dept || "Application";
        const effectiveAssignee = activeStep && activeStep.assignee_name !== undefined
          ? cleanAssigneeName(activeStep.assignee_name)
          : (assignee_name !== undefined ? cleanAssigneeName(assignee_name) : (existing.assignee_name || ""));

        const safeComments = Array.isArray(comments) ? comments : (existing.comments || []);
        const safeAttachments = Array.isArray(attachments) ? attachments : (existing.attachments || []);
        const safeResultsSummary = results_summary !== undefined && results_summary !== "" ? results_summary : (existing.results_summary || "");
        const safeFollowers = body.followers !== undefined ? parseTaskFollowers(body.followers) : parseTaskFollowers(existing.followers);

        const prevLogs: any[] = Array.isArray(existing.logs) ? existing.logs : [];
        const mergedWfLogs: any[] = Array.isArray(logs) && logs.length >= prevLogs.length ? [...logs] : [...prevLogs];
        const actorName = me.full_name || me.username || "Nhân viên";
        mergedWfLogs.push({
          time: nowVNDateTime(),
          action: `[Chỉnh sửa thông tin phiếu]: ${actorName} đã cập nhật thông tin phiếu phối hợp / các bước & SLA`,
          actor: actorName
        });

        await query(
          `UPDATE workflow_requests 
           SET title=$1, priority=$2, status=$3, requester_name=$4, requester_dept=$5,
               assignee_name=$6, target_dept=$7, customer_name=$8, product_info=$9,
               due_date=$10, description=$11, results_summary=$12, attachments=$13,
               comments=$14, logs=$15, steps=$16, current_step_index=$17, followers=$18::jsonb, updated_at=CURRENT_TIMESTAMP
           WHERE id=$19`,
          [
            title || existing.title,
            priority || existing.priority || "MEDIUM",
            safeStatus,
            requester_name || existing.requester_name || "",
            requester_dept || existing.requester_dept || "",
            effectiveAssignee,
            effectiveTargetDept,
            customer_name !== undefined ? customer_name : (existing.customer_name || ""),
            product_info !== undefined ? product_info : (existing.product_info || ""),
            due_date || existing.due_date || null,
            description !== undefined ? description : (existing.description || ""),
            safeResultsSummary,
            JSON.stringify(safeAttachments),
            JSON.stringify(safeComments),
            JSON.stringify(mergedWfLogs),
            JSON.stringify(safeSteps),
            safeStepIndex,
            JSON.stringify(safeFollowers),
            id
          ]
        );

        // Đồng bộ thông tin vừa chỉnh sửa sang Công việc (company_tasks) đang gắn với phiếu quy trình này
        if (existing.workflow_code) {
          const syncedTaskTitle = safeSteps.length > 0 && activeStep
            ? `[Bước ${safeStepIndex + 1}/${safeSteps.length}: ${activeStep.title}] ${title || existing.title}`
            : `[Phối hợp từ ${requester_dept || existing.requester_dept}] ${title || existing.title}`;
          const syncedTaskDesc = `Yêu cầu từ: ${requester_name || existing.requester_name} (${requester_dept || existing.requester_dept})\nSản phẩm: ${product_info !== undefined ? product_info : (existing.product_info || "")}\nNội dung: ${description !== undefined ? description : (existing.description || "")}${activeStep?.deliverables ? `\nYêu cầu kết quả bước ${safeStepIndex + 1}: ${activeStep.deliverables}` : ""}`;

          await query(
            `UPDATE company_tasks
             SET title = $1,
                 department = $2,
                 assignee_name = $3,
                 customer_name = $4,
                 priority = $5,
                 deadline = $6,
                 description = $7,
                 followers = $8::jsonb
             WHERE related_workflow_code = $9 AND status != 'DONE'`,
            [
              syncedTaskTitle,
              effectiveTargetDept,
              effectiveAssignee,
              customer_name !== undefined ? customer_name : (existing.customer_name || ""),
              priority || existing.priority || "MEDIUM",
              due_date || existing.due_date || null,
              syncedTaskDesc,
              JSON.stringify(safeFollowers),
              existing.workflow_code
            ]
          );
        }

        await logAudit("UPDATE", "WORKFLOW", `Cập nhật phiếu quy trình ${existing.workflow_code}: ${title} (${effectiveTargetDept}) [Bước: ${safeStepIndex + 1}]`);
      } else {
        const isProcReq =
          workflow_type === "TO_PROCUREMENT" ||
          workflow_type === "PURCHASE_REQUEST" ||
          String(workflow_code || "").toUpperCase().startsWith("PR");
        if (isProcReq && !String(product_info || "").trim() && !String(results_summary || "").trim()) {
          return NextResponse.json(
            {
              error:
                "Không thể tạo đề xuất mua hàng (PR): Vui lòng chọn sản phẩm cụ thể (có Mã sản xuất & Tên hàng) từ Bảng mã sản xuất tại ô 'Sản phẩm / Thiết bị'!"
            },
            { status: 400 }
          );
        }
        const subTag = workflow_type === "SALES_TO_APP" ? "APP" : (workflow_type === "TO_PROCUREMENT" ? "PROC" : (workflow_type === "SALES_TO_WAREHOUSE" ? "WH" : "REQ"));
        const requestedWfCode = String(workflow_code || "").trim();
        if (requestedWfCode && (await query("SELECT 1 FROM workflow_requests WHERE workflow_code = $1 LIMIT 1", [requestedWfCode])).rows.length > 0) {
          return NextResponse.json({ error: `Mã phiếu ${requestedWfCode} đã tồn tại — không tạo phiếu trùng mã.` }, { status: 409 });
        }
        const code = requestedWfCode || await generateDocumentCode({
          docType: "WF",
          customPrefix: subTag,
          tagMode: "GENERAL"
        });

        const initialLogs = logs && logs.length > 0 ? logs : [
          {
            time: nowVNDateTime(),
            action: `Khởi tạo quy trình từ ${requester_dept || "Nội bộ"} sang ${target_dept}`,
            actor: requester_name || "Nhân viên"
          }
        ];

        // Format steps if provided
        let formattedSteps = Array.isArray(steps) ? steps : [];
        const isCreatorApp = isAdminUser(me) || isSameDepartment(me.department, "Application");
        let finalAssignee = cleanAssigneeName(assignee_name);
        if (workflow_type === "SALES_TO_APP" && !isCreatorApp) {
          finalAssignee = "";
        }
        let finalTargetDept = target_dept || "Application";
        if (formattedSteps.length > 0) {
          formattedSteps = formattedSteps.map((s: any, idx: number) => {
            const stepDept = s.dept || finalTargetDept;
            let stepAssignee = cleanAssigneeName(s.assignee_name);
            if (isSameDepartment(stepDept, "Application") && workflow_type === "SALES_TO_APP" && !isCreatorApp) {
              stepAssignee = "";
            }
            return {
              ...s,
              dept: stepDept,
              assignee_name: stepAssignee,
              step_index: idx,
              status: idx === 0 ? "IN_PROGRESS" : (s.status || "PENDING"),
              ...(idx === 0 ? { started_at: s.started_at || nowVNDateTime() } : {})
            };
          });
          finalAssignee = formattedSteps[0].assignee_name || "";
          if (formattedSteps[0].dept) finalTargetDept = formattedSteps[0].dept;
        }

        const initialWfStatus =
          status && status !== "PENDING"
            ? status
            : formattedSteps.length > 0 || Boolean(finalAssignee)
            ? "IN_PROGRESS"
            : status || "PENDING";
        const initialFollowers = parseTaskFollowers(body.followers);

        let wfInsertRes;
        try {
        wfInsertRes = await query(
          `INSERT INTO workflow_requests (
             workflow_code, workflow_type, title, priority, status,
             requester_name, requester_dept, assignee_name, target_dept,
             customer_name, product_info, due_date, description, results_summary,
             attachments, comments, logs, steps, current_step_index, followers
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20::jsonb)
           RETURNING id`,
          [
            code,
            workflow_type || "GENERAL",
            title,
            priority || "MEDIUM",
            initialWfStatus,
            requester_name || "",
            requester_dept || "",
            finalAssignee,
            finalTargetDept,
            customer_name || "",
            product_info || "",
            due_date || null,
            description || "",
            results_summary || "",
            JSON.stringify(attachments || []),
            JSON.stringify(comments || []),
            JSON.stringify(initialLogs),
            JSON.stringify(formattedSteps),
            0,
            JSON.stringify(initialFollowers)
          ]
        );
        } catch (e) {
          if (isUniqueViolation(e)) {
            return NextResponse.json({ error: `Mã phiếu ${code} đã tồn tại — không tạo phiếu trùng mã.` }, { status: 409 });
          }
          throw e;
        }
        const createdWfId = wfInsertRes.rows[0]?.id;

        // Auto-create task for target department / initial step
        const autoTaskCode = `TSK-${code}`;
        const taskTitle = formattedSteps.length > 0
          ? `[Bước 1/${formattedSteps.length}: ${formattedSteps[0].title}] ${title}`
          : `[Phối hợp từ ${requester_dept}] ${title}`;

        await query(
          `INSERT INTO company_tasks (
             task_code, title, department, task_category, assignee_name, customer_name,
             priority, status, deadline, description, related_workflow_code, logs,
             created_by, created_by_name, followers
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
             ON CONFLICT (task_code) DO NOTHING`,
          [
            autoTaskCode,
            taskTitle,
            finalTargetDept,
            workflow_type === "SALES_TO_APP" ? "Demo máy & Thiết bị tại viện" :
            workflow_type === "SALES_TO_WAREHOUSE" ? "Soạn hàng & Đóng gói phiếu xuất" :
            workflow_type === "TO_PROCUREMENT" ? "Đàm phán & Mua hàng NCC" : "Phối hợp liên phòng ban",
            finalAssignee,
            customer_name || "",
            priority || "MEDIUM",
            "TODO",
            due_date || null,
            `Yêu cầu từ: ${requester_name} (${requester_dept})\nSản phẩm: ${product_info}\nNội dung: ${description}${formattedSteps.length > 0 ? `\nYêu cầu kết quả bước 1: ${formattedSteps[0].deliverables || 'N/A'}` : ''}`,
            code,
            JSON.stringify([{ time: nowVNDateTime(), action: `Tiếp nhận yêu cầu liên phòng ban ${code}`, actor: requester_name || "Hệ Thống" }]),
            me.username || null,
            requester_name || me.full_name || me.username || null,
            JSON.stringify(initialFollowers)
          ]
        );

        await logAudit("CREATE", "WORKFLOW", `Khởi tạo quy trình liên phòng ban ${code}: ${title}`);
        return NextResponse.json({ success: true, id: createdWfId, workflow_code: code });
      }

      return NextResponse.json({ success: true });
    }

    // 3a2. Assign / Self-Assign Workflow Step & Linked Task (Dành cho bộ phận tiếp nhận như Application tự phân công)
    if (action === "assign_workflow") {
      return await withTransaction(async (c) => {
        const { id, assignee_name, step_index, actor } = body;
        const cleanAssignee = cleanAssigneeName(assignee_name);
        if (!cleanAssignee) {
          return NextResponse.json({ error: "Vui lòng chọn nhân sự phụ trách" }, { status: 400 });
        }
        const res = await c.query("SELECT * FROM workflow_requests WHERE id = $1 FOR UPDATE", [id]);
        if (res.rows.length === 0) {
          return NextResponse.json({ error: "Không tìm thấy phiếu phối hợp" }, { status: 404 });
        }
        const wf = res.rows[0];
        const steps = Array.isArray(wf.steps) ? [...wf.steps] : [];
        const currentIdx = typeof wf.current_step_index === "number" ? wf.current_step_index : 0;
        const targetIdx = typeof step_index === "number" ? step_index : currentIdx;
        const targetStep = steps[targetIdx];

        if (!canActOnWorkflow(me, wf, targetStep)) {
          return NextResponse.json({ error: "Bạn không thuộc bộ phận phụ trách phiếu này để phân công." }, { status: 403 });
        }

        const stepDept = targetStep?.dept || wf.target_dept;
        if (steps.length > 0 && steps[targetIdx]) {
          steps[targetIdx] = { ...steps[targetIdx], assignee_name: cleanAssignee };
          // Nếu đang phân công cho bước hiện tại và các bước tiếp theo cùng thuộc bộ phận này chưa có người nhận -> gán luôn để đồng bộ
          for (let i = targetIdx + 1; i < steps.length; i++) {
            if (!cleanAssigneeName(steps[i]?.assignee_name) && isSameDepartment(steps[i]?.dept, stepDept)) {
              steps[i] = { ...steps[i], assignee_name: cleanAssignee };
            }
          }
        }

        const newTicketAssignee = targetIdx === currentIdx ? cleanAssignee : (wf.assignee_name || cleanAssignee);
        const newStatus = wf.status === "PENDING" ? "IN_PROGRESS" : wf.status;
        const currentLogs = Array.isArray(wf.logs) ? [...wf.logs] : [];
        currentLogs.push({
          time: nowVNDateTime(),
          action: `[Phân công nhân sự]: Đã phân công ${cleanAssignee} phụ trách ${targetStep ? `Bước ${targetIdx + 1} (${targetStep.title})` : "phiếu phối hợp"}`,
          actor: actor || me.full_name || "Trưởng bộ phận"
        });

        await c.query(
          `UPDATE workflow_requests
           SET assignee_name = $1, steps = $2, status = $3, logs = $4, updated_at = CURRENT_TIMESTAMP
           WHERE id = $5`,
          [newTicketAssignee, JSON.stringify(steps), newStatus, JSON.stringify(currentLogs), id]
        );

        // Đồng bộ ngay người phụ trách sang bảng công việc (company_tasks)
        if (targetIdx === currentIdx) {
          await c.query(
            `UPDATE company_tasks
             SET assignee_name = $1
             WHERE related_workflow_code = $2 AND status != 'DONE'`,
            [cleanAssignee, wf.workflow_code]
          );
        }

        await logAudit("ASSIGN", "WORKFLOW", `Phân công ${cleanAssignee} phụ trách phiếu ${wf.workflow_code}`);
        return NextResponse.json({
          success: true,
          assignee_name: newTicketAssignee,
          steps,
          status: newStatus,
          logs: currentLogs
        });
      });
    }

    // 3b. Advance Workflow Step (Stage-Gate handoff)
    if (action === "advance_step") {
      return await withTransaction(async (c) => {
      const { id, step_index, step_result, attachments, actor, next_assignee_name } = body;
      const res = await c.query("SELECT * FROM workflow_requests WHERE id = $1 FOR UPDATE", [id]);
      if (res.rows.length === 0) return NextResponse.json({ error: "Không tìm thấy phiếu" }, { status: 404 });
      const wf = res.rows[0];
      if (!canActOnWorkflow(me, wf, (Array.isArray(wf.steps) ? wf.steps : [])[typeof wf.current_step_index === "number" ? wf.current_step_index : 0])) {
        return NextResponse.json({ error: "Bạn không phụ trách bước hiện tại của phiếu này." }, { status: 403 });
      }
      // Chỉ được nghiệm thu đúng bước đang thực hiện (bấm trùng / giao diện cũ không làm nhảy bước)
      if (typeof step_index === "number" && step_index !== (typeof wf.current_step_index === "number" ? wf.current_step_index : 0)) {
        return NextResponse.json({ error: "Bước này đã được xử lý hoặc phiếu vừa được người khác cập nhật. Vui lòng tải lại." }, { status: 409 });
      }
      let steps = Array.isArray(wf.steps) ? wf.steps : [];
      if (steps.length === 0) {
        return NextResponse.json({ error: "Phiếu này không có cấu hình quy trình nhiều bước" }, { status: 400 });
      }

      const currentIdx = typeof step_index === "number" ? step_index : (wf.current_step_index || 0);
      if (!steps[currentIdx]) {
        return NextResponse.json({ error: "Bước không hợp lệ" }, { status: 400 });
      }

      // Complete current step
      steps[currentIdx].status = "COMPLETED";
      steps[currentIdx].completed_at = nowVNDateTime();
      steps[currentIdx].completed_by = actor || wf.assignee_name || "Nhân viên";
      steps[currentIdx].deliverables_note = step_result || steps[currentIdx].deliverables_note || "";
      if (attachments && attachments.length > 0) {
        steps[currentIdx].attachments = [...(steps[currentIdx].attachments || []), ...attachments];
      }

      const currentLogs = wf.logs || [];
      const nextIdx = currentIdx + 1;
      const hasNextStep = nextIdx < steps.length;

      let newStatus = wf.status;
      let newTargetDept = wf.target_dept;
      let newAssigneeName = wf.assignee_name;
      let newCurrentStepIndex = currentIdx;
      let generatedAutoProposal: any = null;

      if (hasNextStep) {
        newCurrentStepIndex = nextIdx;
        steps[nextIdx].status = "IN_PROGRESS";
        steps[nextIdx].started_at = nowVNDateTime();
        if (next_assignee_name) {
          steps[nextIdx].assignee_name = next_assignee_name;
        }
        newTargetDept = steps[nextIdx].dept || newTargetDept;
        newAssigneeName = steps[nextIdx].assignee_name || newAssigneeName;
        newStatus = "IN_PROGRESS";

        const nextStepTitle = String(steps[nextIdx].title || "");
        const shouldAutoProposeTechDirector =
          steps[nextIdx].step_type === "AUTO_PROPOSE_TECH_DIRECTOR" ||
          steps[nextIdx].step_type === "AUTO_SUBMIT_PROPOSAL" ||
          Boolean(steps[nextIdx].auto_propose_tech_director) ||
          Boolean(steps[nextIdx].auto_proposal_approver) ||
          /(tạo\s*đề\s*xuất\s*cho|gửi\s*đề\s*xuất\s*cho|गởi\s*đề\s*xuất\s*cho|tự\s*động\s*gửi\s*đề\s*xuất|đề\s*xuất\s*cho\s*pgđ|trình\s*pgđ\s*kỹ\s*thuật|chuyển\s*pgđ\s*kỹ\s*thuật)/i.test(
            nextStepTitle
          );

        if (shouldAutoProposeTechDirector) {
          // 1. Resolve target Approver from step config, handoff modal body, step assignee, or PGĐ Kỹ thuật lookup
          const configuredStepApprover = String(
            steps[nextIdx].auto_proposal_approver ||
              steps[nextIdx].tech_director_name ||
              ""
          ).trim();
          const bodyApprover = String(body.tech_director_name || "").trim();
          const stepAssignee = String(
            next_assignee_name || steps[nextIdx].assignee_name || ""
          )
            .split(",")[0]
            .trim();
          const mentionsTechDirector = /(pgđ\s*kỹ\s*thuật|phó\s*giám\s*đốc\s*kỹ\s*thuật)/i.test(
            nextStepTitle
          );

          let techDirectorName =
            bodyApprover ||
            configuredStepApprover ||
            (!mentionsTechDirector && stepAssignee ? stepAssignee : "");
          let techDirectorDept = String(steps[nextIdx].dept || "Ban Giám Đốc").trim();

          if (techDirectorName) {
            const pLookup = await c.query(
              `SELECT full_name, department FROM personnel WHERE lower(trim(full_name)) = lower(trim($1)) LIMIT 1`,
              [techDirectorName]
            );
            if (pLookup.rows.length > 0 && pLookup.rows[0].department) {
              techDirectorDept = String(pLookup.rows[0].department).trim();
            }
          } else {
            const tdRes = await c.query(
              `SELECT full_name, department, position
                 FROM personnel
                WHERE COALESCE(status, 'ACTIVE') != 'INACTIVE'
                  AND (
                    position ~* '(pgđ|phó\\s*giám\\s*đốc|giám\\s*đốc).*kỹ\\s*thuật'
                    OR full_name ~* 'Nguyễn\\s+Quốc\\s+Bảo'
                  )
                ORDER BY
                  (position ~* '(pgđ|phó\\s*giám\\s*đốc).*kỹ\\s*thuật') DESC,
                  (full_name ~* 'Nguyễn\\s+Quốc\\s+Bảo') DESC,
                  id ASC
                LIMIT 1`
            );
            if (tdRes.rows.length > 0) {
              techDirectorName = String(tdRes.rows[0].full_name || "").trim();
              techDirectorDept = String(tdRes.rows[0].department || "Ban Giám Đốc").trim();
            } else {
              techDirectorName = stepAssignee || "Nguyễn Quốc Bảo";
              techDirectorDept = String(steps[nextIdx].dept || "Nghiên Cứu R&D").trim();
            }
          }

          // Resolve configured proposal template metadata
          const rawTplCode = String(steps[nextIdx].proposal_template_code || "TTr")
            .trim()
            .toUpperCase();
          const AUTO_TPL_MAP: Record<
            string,
            { templateId: string; codePrefix: string; templateName: string; category: string }
          > = {
            TTR: {
              templateId: "tmpl_executive_memo",
              codePrefix: "TTr",
              templateName: "Tờ trình Ban Giám Đốc / Phê duyệt Chủ trương & Kỹ thuật",
              category: "EXECUTIVE",
            },
            DXKNM: {
              templateId: "tmpl_factory_fefo_special_issue",
              codePrefix: "DXKNM",
              templateName: "Đề xuất Xuất Kho Nhà Máy: Cấp phát Thành phẩm, NVL/Hóa chất & Mẫu thử",
              category: "TECHNICAL_OPS",
            },
            DXDM: {
              templateId: "tmpl_demo_sample_issue",
              codePrefix: "DXDM",
              templateName: "Đề xuất Xuất Kho Kinh Doanh: Mẫu thử (Sample) / Mượn máy Demo",
              category: "TECHNICAL_OPS",
            },
            "DXMS-KT": {
              templateId: "tmpl_factory_nvl_procurement",
              codePrefix: "DXMS-KT",
              templateName: "Đề xuất Cung Ứng Kỹ Thuật: Mua sắm NVL, Hóa chất SX & Linh kiện",
              category: "TECHNICAL_OPS",
            },
            DXM: {
              templateId: "tmpl_factory_nvl_procurement",
              codePrefix: "DXMS-KT",
              templateName: "Đề xuất Mua sắm Vật tư / Thiết bị",
              category: "TECHNICAL_OPS",
            },
            "DXMS-KD": {
              templateId: "tmpl_capex_procurement",
              codePrefix: "DXMS-KD",
              templateName: "Đề xuất Cung Ứng Kinh Doanh: Mua sắm Hàng thương mại & Dịch vụ",
              category: "TECHNICAL_OPS",
            },
            DXCK: {
              templateId: "tmpl_special_discount",
              codePrefix: "DXCK",
              templateName: "Đề xuất Giá bán đặc biệt / Chiết khấu / Hàng tặng",
              category: "COMMERCIAL",
            },
            DNTT: {
              templateId: "tmpl_payment_request",
              codePrefix: "DNTT",
              templateName: "Đề nghị Thanh toán (Payment Request)",
              category: "FINANCE",
            },
            DNTU: {
              templateId: "tmpl_cash_advance",
              codePrefix: "DNTU",
              templateName: "Đề nghị Tạm ứng (Cash Advance)",
              category: "FINANCE",
            },
            QT: {
              templateId: "tmpl_expense_settlement",
              codePrefix: "QTHU",
              templateName: "Đề nghị Hoàn ứng & Quyết toán chi phí",
              category: "FINANCE",
            },
          };
          const tplMeta = AUTO_TPL_MAP[rawTplCode] || AUTO_TPL_MAP.TTR;

          // 2. Load existing workspace_proposals from app_storage
          // app_storage lưu JSON ở cột `data` (không có cột `value`).
          const propStoreRes = await c.query(
            "SELECT data FROM app_storage WHERE key = 'workspace_proposals' FOR UPDATE"
          );
          const currentProposals: any[] = Array.isArray(propStoreRes.rows[0]?.data)
            ? propStoreRes.rows[0].data
            : [];
          const propAuxRes = await c.query(
            "SELECT key, data FROM app_storage WHERE key IN ('workspace_proposals_archive', 'deleted_workspace_proposals')"
          );
          let proposalArchive: any = [];
          let deletedProposals: any = [];
          for (const r of propAuxRes.rows) {
            if (r.key === "workspace_proposals_archive") proposalArchive = r.data;
            if (r.key === "deleted_workspace_proposals") deletedProposals = r.data;
          }

          const existingAutoProp = currentProposals.find(
            (p: any) =>
              p &&
              String(p.linkedRefCode || "") === String(wf.workflow_code || "") &&
              String(p.formValues?.autoStepIndex ?? "") === String(nextIdx)
          );

          if (existingAutoProp) {
            generatedAutoProposal = existingAutoProp;
          } else {
            const yearStr = String(new Date().getFullYear());
            const escapedPrefix = tplMeta.codePrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const codeRegex = new RegExp(`^${escapedPrefix}-\\d{4}-(\\d+)$`, "i");
            let maxSeq = 0;
            // Lấy số thứ tự lớn nhất trên cả danh sách hiện hành lẫn kho lưu trữ, tránh cấp trùng mã đã từng dùng.
            const archiveList: any[] = Array.isArray(proposalArchive) ? proposalArchive : [];
            for (const p of [...currentProposals, ...archiveList]) {
              const m = String(p?.proposalCode || "").match(codeRegex);
              if (m) {
                const n = parseInt(m[1], 10);
                if (n > maxSeq) maxSeq = n;
              }
            }
            const nextSeqStr = String(maxSeq + 1).padStart(3, "0");
            const proposalCode = `${tplMeta.codePrefix}-${yearStr}-${nextSeqStr}`;
            const nowStr = nowVNDateTime();
            const requesterForProp =
              steps[nextIdx].assignee_name ||
              wf.requester_name ||
              actor ||
              me.full_name ||
              "Phòng Application";
            const requesterDeptForProp = steps[nextIdx].dept || wf.requester_dept || "Application";

            // Build step-by-step history summary from Step 1 .. currentIdx
            const completedStepsSummary = steps
              .slice(0, currentIdx + 1)
              .map((st: any, idx: number) => {
                const stNote =
                  idx === currentIdx
                    ? step_result || st.deliverables_note || "Đã phê duyệt"
                    : st.deliverables_note || "Đã hoàn tất";
                const stActor =
                  idx === currentIdx
                    ? actor || st.assignee_name || st.dept || ""
                    : st.completed_by || st.assignee_name || st.dept || "";
                return `• Bước ${idx + 1} (${st.title}${stActor ? ` — ${stActor}` : ""}): ${stNote}`;
              })
              .join("\n");

            const combinedAtts = [...(wf.attachments || []), ...(attachments || [])];
            const followersList = Array.from(
              new Set(
                [
                  wf.requester_name,
                  steps[nextIdx].assignee_name,
                  actor,
                  ...parseTaskFollowers(wf.followers),
                ]
                  .map((x) => String(x || "").trim())
                  .filter(Boolean)
              )
            );

            const newProposal = {
              id: `prop-auto-${wf.workflow_code}-s${nextIdx + 1}-${Date.now()}`,
              proposalCode,
              templateId: tplMeta.templateId,
              templateName: `${tplMeta.templateName} (Tự động từ quy trình)`,
              category: tplMeta.category,
              title: `[${wf.workflow_code}] ${wf.title}`,
              priority:
                wf.priority === "CRITICAL"
                  ? "URGENT"
                  : wf.priority === "HIGH"
                  ? "HIGH"
                  : "NORMAL",
              requesterName: requesterForProp,
              requesterDept: requesterDeptForProp,
              createdAt: nowStr,
              updatedAt: nowStr,
              neededByDate: wf.due_date ? String(wf.due_date).slice(0, 10) : nowStr.slice(0, 10),
              totalAmount: 0,
              currency: "VNĐ",
              summaryReason: [
                `Đề xuất tự động khởi tạo từ Bước ${nextIdx + 1} (${steps[nextIdx].title}) của quy trình [${wf.workflow_code}] "${wf.title}" ngay sau khi Bước ${currentIdx + 1} (${steps[currentIdx].title}) hoàn tất / phê duyệt.`,
                wf.customer_name ? `• Khách hàng / Đơn vị: ${wf.customer_name}` : "",
                wf.product_info ? `• Sản phẩm / Thiết bị: ${wf.product_info}` : "",
                wf.description ? `• Nội dung yêu cầu gốc:\n${wf.description}` : "",
                `• Tiến trình & Kết quả thẩm định / phê duyệt các bước trước:\n${completedStepsSummary}`,
              ]
                .filter(Boolean)
                .join("\n\n"),
              formValues: {
                backgroundBasis: `Căn cứ Phiếu phối hợp [${wf.workflow_code}] "${wf.title}" (Khách hàng: ${wf.customer_name || "Nội bộ ABT"} · Sản phẩm: ${wf.product_info || "—"}) đã hoàn tất thẩm định/phê duyệt tại Bước ${currentIdx + 1} (${steps[currentIdx].title} — ${actor || steps[currentIdx].assignee_name || ""}).`,
                proposedSolution: `Trình ${techDirectorName} (${techDirectorDept}) xem xét phê duyệt và chỉ đạo thực hiện theo nội dung Bước ${nextIdx + 1}: "${steps[nextIdx].title}".`,
                expectedImpact: step_result || steps[nextIdx].deliverables || `Triển khai theo quy trình phối hợp ${wf.workflow_code}.`,
                factoryIssueType: "Cấp phát phục vụ công tác chuyên môn phòng ban khác",
                batchOrProjectRef: wf.workflow_code,
                autoWorkflowId: wf.id,
                autoWorkflowCode: wf.workflow_code,
                autoStepIndex: nextIdx,
              },
              lineItems: [],
              steps: [
                {
                  stepOrder: 1,
                  stepName: `Phê duyệt Đề xuất (${steps[nextIdx].title})`,
                  roleType: "DIRECTOR",
                  dept: techDirectorDept,
                  approverName: techDirectorName,
                  status: "PENDING_NOW",
                  slaHours: Number(steps[nextIdx].sla_hours) || 24,
                },
              ],
              currentStepIndex: 0,
              status: "PENDING",
              visibility: "PRIVATE",
              sharedDepts: Array.from(
                new Set(
                  [
                    wf.requester_dept,
                    requesterDeptForProp,
                    techDirectorDept,
                    "Application",
                    "Nghiên Cứu R&D",
                    "Sản Xuất Kit",
                    "Ban Giám Đốc",
                  ].filter(Boolean)
                )
              ),
              followers: followersList,
              executorName: requesterForProp,
              linkedRefCode: wf.workflow_code,
              customerName: wf.customer_name || "",
              attachments: combinedAtts,
              comments: [],
              auditLogs: [
                {
                  time: nowStr,
                  actor: actor || "Hệ Thống Stage-Gate",
                  action: "TỰ ĐỘNG KHỞI TẠO & GỬI ĐỀ XUẤT PHÊ DUYỆT",
                  detail: `Tự động tạo Đề xuất [${proposalCode}] gửi ${techDirectorName} (${techDirectorDept}) ngay khi Bước ${currentIdx + 1} (${steps[currentIdx].title}) hoàn tất.`,
                },
              ],
            };

            const nextProposals = [newProposal, ...currentProposals];
            await c.query(
              `INSERT INTO app_storage (key, data, version, updated_at)
               VALUES ('workspace_proposals', $1::jsonb, 1, now())
               ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
              [JSON.stringify(nextProposals)]
            );
            // Kho lưu trữ dự phòng là một khóa trong app_storage (giống /api/storage), không phải bảng riêng.
            const nextArchive = mergeProposalsIntoArchive(proposalArchive, nextProposals, deletedProposals);
            await c.query(
              `INSERT INTO app_storage (key, data, version, updated_at)
               VALUES ('workspace_proposals_archive', $1::jsonb, 1, now())
               ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, version = COALESCE(app_storage.version, 1) + 1, updated_at = now()`,
              [JSON.stringify(nextArchive)]
            );
            generatedAutoProposal = newProposal;
          }

          if (generatedAutoProposal) {
            const autoDoneNote = `⚡ Đã tự động tạo & gửi Đề xuất [${generatedAutoProposal.proposalCode}] cho ${techDirectorName} phê duyệt`;
            steps[nextIdx].auto_proposal_id = generatedAutoProposal.id;
            steps[nextIdx].auto_proposal_code = generatedAutoProposal.proposalCode;
            steps[nextIdx].tech_director_name = techDirectorName;
            steps[nextIdx].auto_proposal_approver = techDirectorName;
            steps[nextIdx].deliverables_note = autoDoneNote;
            // Bước tạo đề xuất tự động đã hoàn thành ngay khi hệ thống phát hành Đề xuất trình PGĐ Kỹ thuật
            steps[nextIdx].status = "COMPLETED";
            steps[nextIdx].completed_at = nowVNDateTime();
            steps[nextIdx].completed_by = actor || "Hệ Thống Stage-Gate";
            steps[nextIdx].result = autoDoneNote;
          }
        }

        currentLogs.push({
          time: nowVNDateTime(),
          action: generatedAutoProposal
            ? `[Nghiệm thu Bước ${currentIdx + 1}: ${steps[currentIdx].title}] ➔ Tự động hoàn tất Bước ${nextIdx + 1} (${steps[nextIdx].title}) & gửi Đề xuất [${generatedAutoProposal.proposalCode}] đến ${steps[nextIdx].tech_director_name} phê duyệt`
            : `[Nghiệm thu Bước ${currentIdx + 1}: ${steps[currentIdx].title}] ➔ Bàn giao sang Bước ${nextIdx + 1}: ${steps[nextIdx].title} (${newAssigneeName} - ${newTargetDept})`,
          actor: actor || "Hệ Thống"
        });

        // Đóng các Task thuộc bước vừa hoàn thành trước khi sinh Task cho bước kế tiếp
        const prevStepTaskCode = currentIdx === 0 ? `TSK-${wf.workflow_code}` : `TSK-${wf.workflow_code}-S${currentIdx + 1}`;
        await c.query(
          `UPDATE company_tasks
           SET status = 'DONE',
               result = CASE WHEN COALESCE(result, '') = '' THEN $1 ELSE result END,
               logs = COALESCE(logs, '[]'::jsonb) || $2::jsonb
           WHERE related_workflow_code = $3 AND (task_code = $4 OR status != 'DONE')`,
          [
            step_result || `Đã nghiệm thu Bước ${currentIdx + 1}: ${steps[currentIdx].title}`,
            JSON.stringify([{ time: nowVNDateTime(), action: `Hoàn tất & nghiệm thu Bước ${currentIdx + 1} (${steps[currentIdx].title})`, actor: actor || "Hệ Thống" }]),
            wf.workflow_code,
            prevStepTaskCode
          ]
        );

        // Nếu Bước nextIdx là bước Tự động tạo Đề xuất và đã tạo xong Đề xuất:
        // - Không sinh công việc TODO dư thừa cho bước này nữa.
        // - Nếu còn bước sau (nextIdx + 1 < steps.length) -> chuyển thẳng sang bước đó; nếu là bước cuối -> hoàn tất toàn bộ quy trình!
        let taskStepIdxToOpen: number | null = nextIdx;
        if (generatedAutoProposal) {
          const autoStepTaskCode = `TSK-${wf.workflow_code}-S${nextIdx + 1}`;
          await c.query(
            `UPDATE company_tasks
                SET status = 'DONE',
                    result = CASE WHEN COALESCE(result, '') = '' THEN $1 ELSE result END
              WHERE related_workflow_code = $2 AND task_code = $3`,
            [steps[nextIdx].result || `Đã tự động gửi Đề xuất [${generatedAutoProposal.proposalCode}]`, wf.workflow_code, autoStepTaskCode]
          );
          if (nextIdx + 1 < steps.length) {
            const afterIdx = nextIdx + 1;
            steps[afterIdx].status = "IN_PROGRESS";
            newCurrentStepIndex = afterIdx;
            newTargetDept = steps[afterIdx].dept || wf.target_dept;
            newAssigneeName = steps[afterIdx].assignee_name || wf.assignee_name;
            taskStepIdxToOpen = afterIdx;
          } else {
            newStatus = "COMPLETED";
            taskStepIdxToOpen = null;
            currentLogs.push({
              time: nowVNDateTime(),
              action: `[Tự động hoàn tất Bước ${nextIdx + 1}/${steps.length}] Đã gửi Đề xuất [${generatedAutoProposal.proposalCode}] trình ${steps[nextIdx].tech_director_name || "PGĐ Kỹ thuật"} ➔ Hoàn tất toàn bộ quy trình!`,
              actor: actor || "Hệ Thống Stage-Gate",
            });
            await c.query("UPDATE company_tasks SET status = 'DONE' WHERE related_workflow_code = $1", [wf.workflow_code]);
          }
        }

        // Create or update task for the active next step (if workflow is not yet completed)
        if (taskStepIdxToOpen !== null) {
          const nextTaskCode = `TSK-${wf.workflow_code}-S${taskStepIdxToOpen + 1}`;
          const existingNextTask = await c.query("SELECT id FROM company_tasks WHERE task_code = $1 LIMIT 1", [nextTaskCode]);
          if (existingNextTask.rows.length > 0) {
            await c.query(
              `UPDATE company_tasks
               SET title = $1, department = $2, assignee_name = $3, status = 'TODO',
                   description = $4,
                   logs = COALESCE(logs, '[]'::jsonb) || $5::jsonb
               WHERE id = $6`,
              [
                `[Bước ${taskStepIdxToOpen + 1}/${steps.length}] ${steps[taskStepIdxToOpen].title} (${wf.workflow_code})`,
                newTargetDept,
                newAssigneeName,
                `Nhiệm vụ: ${steps[taskStepIdxToOpen].deliverables || steps[taskStepIdxToOpen].title}\nKết quả bước trước: ${step_result || "Đã nghiệm thu"}`,
                JSON.stringify([{ time: nowVNDateTime(), action: `Kích hoạt lại Bước ${taskStepIdxToOpen + 1} sau nghiệm thu Bước ${currentIdx + 1}`, actor: actor || "Hệ Thống" }]),
                existingNextTask.rows[0].id
              ]
            );
          } else {
            await c.query(
              `INSERT INTO company_tasks (
                 task_code, title, department, task_category, assignee_name, customer_name,
                 priority, status, deadline, description, related_workflow_code, logs,
                 created_by, created_by_name, followers
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
               ON CONFLICT (task_code) DO NOTHING`,
              [
                nextTaskCode,
                `[Bước ${taskStepIdxToOpen + 1}/${steps.length}] ${steps[taskStepIdxToOpen].title} (${wf.workflow_code})`,
                newTargetDept,
                "Phối hợp liên phòng ban",
                newAssigneeName,
                wf.customer_name || "",
                wf.priority || "MEDIUM",
                "TODO",
                wf.due_date || null,
                `Nhiệm vụ: ${steps[taskStepIdxToOpen].deliverables || steps[taskStepIdxToOpen].title}\nKết quả bước trước: ${step_result || "Đã nghiệm thu"}`,
                wf.workflow_code,
                JSON.stringify([{ time: nowVNDateTime(), action: `Tiếp nhận chuyển giao từ Bước ${currentIdx + 1}`, actor: actor || "Hệ Thống" }]),
                me.username || null,
                wf.requester_name || actor || me.full_name || me.username || null,
                JSON.stringify(parseTaskFollowers(wf.followers))
              ]
            );
          }
        }
      } else {
        // All steps completed
        if (isPurchaseRequest(wf) && !canApprovePurchaseRequest(me)) {
          return NextResponse.json({ error: "Chỉ Trưởng bộ phận Cung ứng / Ban Giám Đốc mới được hoàn tất / duyệt đề xuất mua hàng (PR)." }, { status: 403 });
        }
        newStatus = "COMPLETED";
        currentLogs.push({
          time: nowVNDateTime(),
          action: `[Nghiệm thu Bước ${currentIdx + 1}: ${steps[currentIdx].title}] ➔ Hoàn tất toàn bộ chuỗi quy trình (${steps.length} bước)!`,
          actor: actor || "Hệ Thống"
        });
        await c.query("UPDATE company_tasks SET status = 'DONE' WHERE related_workflow_code = $1", [wf.workflow_code]);
      }

      // Collect attachments into ticket attachments
      const combinedAttachments = [...(wf.attachments || []), ...(attachments || [])];
      const combinedResultsSummary = step_result 
        ? (wf.results_summary ? `${wf.results_summary}\n[B${currentIdx + 1} - ${steps[currentIdx].title}]: ${step_result}` : `[B${currentIdx + 1} - ${steps[currentIdx].title}]: ${step_result}`)
        : wf.results_summary;

      await c.query(
        `UPDATE workflow_requests 
         SET steps = $1, current_step_index = $2, status = $3, target_dept = $4, assignee_name = $5,
             logs = $6, results_summary = $7, attachments = $8, updated_at = CURRENT_TIMESTAMP
         WHERE id = $9`,
        [
          JSON.stringify(steps),
          newCurrentStepIndex,
          newStatus,
          newTargetDept,
          newAssigneeName,
          JSON.stringify(currentLogs),
          combinedResultsSummary,
          JSON.stringify(combinedAttachments),
          id
        ]
      );

      await logAudit("ADVANCE_STEP", "WORKFLOW", `Chuyển bước quy trình ${wf.workflow_code} sang bước ${newCurrentStepIndex + 1}`);
      return NextResponse.json({
        success: true,
        steps,
        current_step_index: newCurrentStepIndex,
        status: newStatus,
        auto_proposal: generatedAutoProposal,
      });
          });
}

    // 3b2. Controlled Rollback Step (Lùi bước có kiểm soát, có lý do và ghi nhận nhật ký)
    if (action === "rollback_step") {
      return await withTransaction(async (c) => {
      const { id, rollback_reason, actor } = body;
      if (!rollback_reason || !rollback_reason.trim()) {
        return NextResponse.json({ error: "Vui lòng nhập rõ lý do trả hồ sơ / lùi bước quy trình!" }, { status: 400 });
      }
      const res = await c.query("SELECT * FROM workflow_requests WHERE id = $1 FOR UPDATE", [id]);
      if (res.rows.length === 0) return NextResponse.json({ error: "Không tìm thấy phiếu" }, { status: 404 });
      const wf = res.rows[0];
      if (!canActOnWorkflow(me, wf, (Array.isArray(wf.steps) ? wf.steps : [])[typeof wf.current_step_index === "number" ? wf.current_step_index : 0])) {
        return NextResponse.json({ error: "Bạn không phụ trách bước hiện tại của phiếu này." }, { status: 403 });
      }
      const steps = Array.isArray(wf.steps) ? wf.steps : [];
      const currentIdx = typeof wf.current_step_index === "number" ? wf.current_step_index : 0;

      if (currentIdx <= 0) {
        return NextResponse.json({ error: "Quy trình đang ở bước đầu tiên, không thể lùi bước thêm!" }, { status: 400 });
      }

      const prevIdx = currentIdx - 1;
      if (steps[currentIdx]) {
        steps[currentIdx].status = "PENDING";
      }
      if (steps[prevIdx]) {
        steps[prevIdx].status = "IN_PROGRESS";
        steps[prevIdx].started_at = nowVNDateTime();
        steps[prevIdx].return_reason = rollback_reason;
        steps[prevIdx].returned_at = nowVNDateTime();
        steps[prevIdx].returned_by = actor || "Quản trị viên";
      }

      const currentLogs = wf.logs || [];
      currentLogs.push({
        time: nowVNDateTime(),
        action: `[LÙI BƯỚC / TRẢ HỒ SƠ]: Trả từ Bước ${currentIdx + 1} (${steps[currentIdx]?.title || ''}) về Bước ${prevIdx + 1} (${steps[prevIdx]?.title || ''}). Lý do: ${rollback_reason}`,
        actor: actor || "Quản trị viên"
      });

      const newTargetDept = steps[prevIdx]?.dept || wf.target_dept;
      const newAssigneeName = steps[prevIdx]?.assignee_name || wf.assignee_name;

      await c.query(
        `UPDATE workflow_requests 
         SET steps = $1, current_step_index = $2, status = 'IN_PROGRESS', 
             target_dept = $3, assignee_name = $4, logs = $5, updated_at = CURRENT_TIMESTAMP
         WHERE id = $6`,
        [JSON.stringify(steps), prevIdx, newTargetDept, newAssigneeName, JSON.stringify(currentLogs), id]
      );

      // Đồng bộ Bảng Công Việc khi lùi bước: mở lại Task của bước trước về IN_PROGRESS và thu hồi Task bước bị lùi
      const prevTaskCode = prevIdx === 0 ? `TSK-${wf.workflow_code}` : `TSK-${wf.workflow_code}-S${prevIdx + 1}`;
      const currTaskCode = `TSK-${wf.workflow_code}-S${currentIdx + 1}`;
      await c.query(
        `DELETE FROM company_tasks WHERE task_code = $1 AND COALESCE(result, '') = '' AND status != 'DONE'`,
        [currTaskCode]
      );
      await c.query(
        `UPDATE company_tasks
         SET status = 'IN_PROGRESS',
             logs = COALESCE(logs, '[]'::jsonb) || $1::jsonb
         WHERE related_workflow_code = $2 AND task_code = $3`,
        [
          JSON.stringify([{ time: nowVNDateTime(), action: `[Lùi bước từ Bước ${currentIdx + 1}]: ${rollback_reason}`, actor: actor || "Quản trị viên" }]),
          wf.workflow_code,
          prevTaskCode
        ]
      );

      await logAudit("ROLLBACK_STEP", "WORKFLOW", `Lùi bước phiếu ${wf.workflow_code} từ B${currentIdx + 1} về B${prevIdx + 1}. Lý do: ${rollback_reason}`);
      return NextResponse.json({ success: true, current_step_index: prevIdx, status: "IN_PROGRESS", steps });
          });
}

    // 3b3. Cập nhật danh sách Người theo dõi (Followers — Chỉ theo dõi tiến độ) của Phiếu quy trình phối hợp
    if (action === "workflow_followers") {
      const { id, followers } = body;
      if (!id) {
        return NextResponse.json({ error: "Thiếu mã định danh phiếu quy trình" }, { status: 400 });
      }
      const wfRes = await query("SELECT * FROM workflow_requests WHERE id = $1 LIMIT 1", [id]);
      if (wfRes.rows.length === 0) {
        return NextResponse.json({ error: "Không tìm thấy phiếu quy trình phối hợp" }, { status: 404 });
      }
      const wfRow = wfRes.rows[0];
      const nextFollowers = parseTaskFollowers(followers);
      const actorName = me.full_name || me.username || "Nhân viên";
      const prevLogs: any[] = Array.isArray(wfRow.logs) ? [...wfRow.logs] : [];
      prevLogs.push({
        time: nowVNDateTime(),
        action: `[Cập nhật Người theo dõi]: ${nextFollowers.length > 0 ? nextFollowers.join(", ") : "Không có"}`,
        actor: actorName
      });
      await query(
        `UPDATE workflow_requests SET followers = $1::jsonb, logs = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
        [JSON.stringify(nextFollowers), JSON.stringify(prevLogs), id]
      );
      if (wfRow.workflow_code) {
        await query(
          `UPDATE company_tasks SET followers = $1::jsonb WHERE related_workflow_code = $2 AND status != 'DONE'`,
          [JSON.stringify(nextFollowers), wfRow.workflow_code]
        );
      }
      await logAudit(
        "UPDATE",
        "WORKFLOW",
        `Cập nhật người theo dõi phiếu quy trình ${wfRow.workflow_code || id}: ${nextFollowers.join(", ") || "Trống"}`
      );
      return NextResponse.json({
        success: true,
        followers: nextFollowers,
        logs: prevLogs
      });
    }

    // 3c. Workflow Template Create / Update
    if (action === "template") {
      if (!isAdminUser(me) && !hasPermission(me, "workspace.manage_templates")) {
        return forbiddenResponse("Bạn chưa có quyền \"Quản lý quy trình phối hợp mẫu\". Nhờ Quản trị viên cấp quyền (Cấu hình → Phân quyền).");
      }
      const { id, code, name, source_dept, target_dept, icon, description, sla_days, steps } = body;
      if (!name || !source_dept || !target_dept) {
        return NextResponse.json({ error: "Vui lòng nhập đầy đủ Tên quy trình, Phòng ban nguồn và Phòng ban đích" }, { status: 400 });
      }

      const tCode = code || `WF-TMP-${Date.now().toString().slice(-6)}`;
      const normalizedDefaultFollowers = parseTaskFollowers(body.default_followers ?? body.defaultFollowers);
      if (id && !isNaN(Number(id))) {
        await query(
          `UPDATE workflow_templates 
           SET code=$1, name=$2, source_dept=$3, target_dept=$4, icon=$5, description=$6, sla_days=$7, steps=$8, default_followers=$9::jsonb, updated_at=CURRENT_TIMESTAMP
           WHERE id=$10`,
          [tCode, name, source_dept, target_dept, icon || "ArrowRight", description || "", sla_days || 3, JSON.stringify(steps || []), JSON.stringify(normalizedDefaultFollowers), Number(id)]
        );
        await logAudit("UPDATE", "WORKFLOW_TEMPLATE", `Cập nhật mẫu quy trình: ${name}`);
      } else {
        const existingByCode = await query("SELECT id FROM workflow_templates WHERE UPPER(code) = UPPER($1) LIMIT 1", [tCode]);
        if (existingByCode.rows.length > 0) {
          await query(
            `UPDATE workflow_templates 
             SET name=$1, source_dept=$2, target_dept=$3, icon=$4, description=$5, sla_days=$6, steps=$7, default_followers=$8::jsonb, is_active=TRUE, updated_at=CURRENT_TIMESTAMP
             WHERE id=$9`,
            [name, source_dept, target_dept, icon || "ArrowRight", description || "", sla_days || 3, JSON.stringify(steps || []), JSON.stringify(normalizedDefaultFollowers), existingByCode.rows[0].id]
          );
          await logAudit("UPDATE", "WORKFLOW_TEMPLATE", `Cập nhật mẫu quy trình chuẩn: ${name}`);
        } else {
          await query(
            `INSERT INTO workflow_templates (code, name, source_dept, target_dept, icon, description, sla_days, steps, default_followers)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
            [tCode, name, source_dept, target_dept, icon || "ArrowRight", description || "", sla_days || 3, JSON.stringify(steps || []), JSON.stringify(normalizedDefaultFollowers)]
          );
          await logAudit("CREATE", "WORKFLOW_TEMPLATE", `Tạo mới mẫu quy trình: ${name} (${source_dept} ➔ ${target_dept})`);
        }
      }

      const updatedTemplates = await query("SELECT * FROM workflow_templates WHERE is_active = TRUE ORDER BY id ASC");
      return NextResponse.json({ success: true, templates: updatedTemplates.rows });
    }

    // 3d. Delete Workflow Template
    if (action === "delete_template") {
      if (!isAdminUser(me) && !hasPermission(me, "workspace.manage_templates")) {
        return forbiddenResponse("Bạn chưa có quyền \"Quản lý quy trình phối hợp mẫu\".");
      }
      const { id } = body;
      await query(
        "DELETE FROM workflow_templates WHERE id = $1 AND UPPER(code) NOT IN ('SALES_TO_APP', 'SALES_TO_WAREHOUSE', 'TO_PROCUREMENT', 'APP_TO_WAREHOUSE', 'SALES_TO_LEGAL')",
        [id]
      );
      await logAudit("DELETE", "WORKFLOW_TEMPLATE", `Xóa mẫu quy trình id: ${id}`);
      const updatedTemplates = await query("SELECT * FROM workflow_templates WHERE is_active = TRUE ORDER BY id ASC");
      return NextResponse.json({ success: true, templates: updatedTemplates.rows });
    }

    // 4. Comment on workflow
    if (action === "workflow_comment") {
      const { id, author, text, attachments } = body;
      const newComment = {
        author: me.full_name || me.username || author || "Nhân viên",
        time: nowVNDateTime(),
        text,
        attachments: attachments || []
      };
      const res = await query(
        `UPDATE workflow_requests
         SET comments = COALESCE(comments, '[]'::jsonb) || $1::jsonb,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2
         RETURNING comments`,
        [JSON.stringify([newComment]), id]
      );
      if (res.rows.length === 0) return NextResponse.json({ error: "Không tìm thấy phiếu" }, { status: 404 });

      return NextResponse.json({ success: true, comments: res.rows[0].comments });
    }

    // 4b. Send SLA / Deadline Reminder on Workflow Step (Đôn đốc & Nhắc việc SLA / Hạn chót)
    if (action === "remind_workflow") {
      const { id, step_index, sla_status_text, custom_note } = body;
      const wfRes = await query("SELECT * FROM workflow_requests WHERE id = $1 LIMIT 1", [id]);
      if (wfRes.rows.length === 0) {
        return NextResponse.json({ error: "Không tìm thấy phiếu phối hợp" }, { status: 404 });
      }
      const wf = wfRes.rows[0];
      const actorName = me.full_name || me.username || body.actor || "Quản lý";
      const steps = Array.isArray(wf.steps) ? [...wf.steps] : [];
      const currIdx = typeof step_index === "number"
        ? step_index
        : (typeof wf.current_step_index === "number" ? wf.current_step_index : 0);
      const activeStep = steps[currIdx];
      const stepTitle = activeStep?.title || wf.title || `Bước ${currIdx + 1}`;
      const stepDept = activeStep?.dept || wf.target_dept || "Bộ phận xử lý";
      const stepAssignee = cleanAssigneeName(activeStep?.assignee_name || wf.assignee_name);
      const targetLabel = stepAssignee ? `${stepAssignee} (${stepDept})` : `Bộ phận ${stepDept} (chưa phân công nhân sự)`;
      const nowStr = nowVNDateTime();

      if (steps[currIdx]) {
        steps[currIdx] = {
          ...steps[currIdx],
          last_reminded_at: nowStr,
          last_reminded_by: actorName,
          remind_count: (Number(steps[currIdx].remind_count) || 0) + 1
        };
      }

      const remindMessage = [
        `🔔 [ĐÔN ĐỐC TIẾN ĐỘ / SLA — ${steps.length > 0 ? `BƯỚC ${currIdx + 1}/${steps.length}: ${stepTitle}` : "PHIẾU PHỐI HỢP"}]`,
        sla_status_text ? `⏰ Tình trạng thời hạn: ${sla_status_text}` : "",
        `👉 Đầu mối nhận nhắc việc: ${targetLabel}`,
        activeStep?.deliverables ? `📋 Yêu cầu kết quả bàn giao: ${activeStep.deliverables}` : "",
        custom_note ? `💬 Chỉ đạo / Lời nhắn: ${custom_note}` : "Đề nghị khẩn trương phân công / xử lý và cập nhật biên bản kết quả đúng cam kết SLA."
      ].filter(Boolean).join("\n");

      const newComment = {
        author: actorName,
        time: nowStr,
        text: remindMessage,
        source: "sla_reminder",
        attachments: []
      };

      const currentLogs = Array.isArray(wf.logs) ? [...wf.logs] : [];
      currentLogs.push({
        time: nowStr,
        action: `[🔔 Đôn đốc / Nhắc việc SLA]: ${actorName} đã gửi nhắc nhở xử lý ${steps.length > 0 ? `Bước ${currIdx + 1} (${stepTitle})` : "phiếu"} tới ${targetLabel}${sla_status_text ? ` [${sla_status_text}]` : ""}`,
        actor: actorName
      });

      const updateRes = await query(
        `UPDATE workflow_requests
         SET steps = $1,
             comments = COALESCE(comments, '[]'::jsonb) || $2::jsonb,
             logs = $3,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $4
         RETURNING comments, logs, steps`,
        [JSON.stringify(steps), JSON.stringify([newComment]), JSON.stringify(currentLogs), id]
      );

      if (wf.workflow_code) {
        const taskRemindLog = {
          time: nowStr,
          author: actorName,
          type: "comment",
          role: "directive",
          text: remindMessage,
          attachments: []
        };
        await query(
          `UPDATE company_tasks
           SET logs = COALESCE(logs, '[]'::jsonb) || $1::jsonb
           WHERE related_workflow_code = $2 AND status != 'DONE'`,
          [JSON.stringify([taskRemindLog]), wf.workflow_code]
        );
      }

      await logAudit("REMIND", "WORKFLOW", `Đôn đốc tiến độ / SLA phiếu ${wf.workflow_code} (${targetLabel})`);
      return NextResponse.json({
        success: true,
        comments: updateRes.rows[0]?.comments || [],
        logs: updateRes.rows[0]?.logs || currentLogs,
        steps: updateRes.rows[0]?.steps || steps,
        remindedAt: nowStr,
        targetLabel,
        stepAssignee,
        stepDept
      });
    }

    // 5. Update workflow status
    if (action === "workflow_status") {
      return await withTransaction(async (c) => {
      const { id, status, actor, note, results_summary, attachments } = body;
      const res = await c.query("SELECT * FROM workflow_requests WHERE id = $1 FOR UPDATE", [id]);
      if (res.rows.length === 0) return NextResponse.json({ error: "Không tìm thấy phiếu" }, { status: 404 });
      const wfRow = res.rows[0];
      if (!canActOnWorkflow(me, wfRow)) {
        return NextResponse.json({ error: "Bạn không có quyền cập nhật phiếu này." }, { status: 403 });
      }
      if (isPurchaseRequest(wfRow) && PR_DECISION_STATUSES.has(String(status || "").toUpperCase()) && !canApprovePurchaseRequest(me)) {
        return NextResponse.json({ error: "Chỉ Trưởng bộ phận Cung ứng / Ban Giám Đốc mới được duyệt / kết thúc đề xuất mua hàng (PR)." }, { status: 403 });
      }

      const currentLogs = res.rows[0].logs || [];
      currentLogs.push({
        time: nowVNDateTime(),
        action: `Chuyển trạng thái sang [${status}]: ${note || ""}`,
        actor: actor || "Hệ Thống"
      });

      await c.query(
        "UPDATE workflow_requests SET status = $1, logs = $2, results_summary = COALESCE($3, results_summary), attachments = COALESCE($4, attachments), updated_at = CURRENT_TIMESTAMP WHERE id = $5",
        [status, JSON.stringify(currentLogs), isPurchaseRequest(wfRow) ? null : (results_summary || null), attachments ? JSON.stringify(attachments) : null, id]
      );

      // Also update related task if any
      const wfCode = res.rows[0].workflow_code;
      const taskStatus = 
        status === "COMPLETED" ? "DONE" :
        status === "IN_PROGRESS" ? "IN_PROGRESS" :
        status === "REVIEW" ? "IN_PROGRESS" : "TODO";
      
      await c.query("UPDATE company_tasks SET status = $1 WHERE related_workflow_code = $2", [taskStatus, wfCode]);

      await logAudit("UPDATE_STATUS", "WORKFLOW", `Cập nhật trạng thái phiếu ${wfCode} thành ${status}`);
      return NextResponse.json({ success: true });
          });
}

    // 5b. Record Workflow Result & Attachments
    if (action === "record_result") {
      return await withTransaction(async (c) => {
      const { id, results_summary, attachments, status, actor, note } = body;
      const res = await c.query("SELECT * FROM workflow_requests WHERE id = $1 FOR UPDATE", [id]);
      if (res.rows.length === 0) return NextResponse.json({ error: "Không tìm thấy phiếu" }, { status: 404 });
      const wfRow = res.rows[0];
      if (!canActOnWorkflow(me, wfRow)) {
        return NextResponse.json({ error: "Bạn không có quyền cập nhật phiếu này." }, { status: 403 });
      }
      if (isPurchaseRequest(wfRow) && PR_DECISION_STATUSES.has(String(status || "").toUpperCase()) && !canApprovePurchaseRequest(me)) {
        return NextResponse.json({ error: "Chỉ Trưởng bộ phận Cung ứng / Ban Giám Đốc mới được duyệt / kết thúc đề xuất mua hàng (PR)." }, { status: 403 });
      }

      const currentLogs = res.rows[0].logs || [];
      const newStatus = status || res.rows[0].status;
      currentLogs.push({
        time: nowVNDateTime(),
        action: note || `Ghi nhận kết quả & hồ sơ đính kèm (Trạng thái: ${newStatus})`,
        actor: actor || "Hệ Thống"
      });

      await c.query(
        `UPDATE workflow_requests 
         SET results_summary = COALESCE($1, results_summary),
             attachments = COALESCE($2, attachments),
             status = $3,
             logs = $4,
             updated_at = CURRENT_TIMESTAMP 
         WHERE id = $5`,
        [
          // Với phiếu PR, results_summary chứa danh sách mặt hàng / liên kết PO -> không ghi đè
          results_summary !== undefined && !isPurchaseRequest(wfRow) ? results_summary : null,
          attachments ? JSON.stringify(attachments) : null,
          newStatus,
          JSON.stringify(currentLogs),
          id
        ]
      );

      const wfCode = res.rows[0].workflow_code;
      const taskStatus = 
        newStatus === "COMPLETED" ? "DONE" :
        newStatus === "IN_PROGRESS" ? "IN_PROGRESS" :
        newStatus === "REVIEW" ? "IN_PROGRESS" : "TODO";
      
      await c.query("UPDATE company_tasks SET status = $1 WHERE related_workflow_code = $2", [taskStatus, wfCode]);

      await logAudit("RECORD_RESULT", "WORKFLOW", `Ghi nhận kết quả phiếu ${wfCode}`);
      return NextResponse.json({ success: true });
          });
}

    // 6. Daily Log Create / Update
    if (action === "daily") {
      const {
        id,
        log_date,
        department,
        employee_name,
        work_content,
        result,
        issues,
        next_day_plan,
        related_task_code,
        plan_items,
        manager_feedback,
        manager_name,
        manager_feedback_at,
        staff_feedback,
        staff_feedback_at,
        performance_rating,
        work_hours,
        proportionality_score
      } = body;

      const syncDailyPlanItemsToTasks = async (items: any[], logDateStr: string, empName: string) => {
        if (!Array.isArray(items) || items.length === 0) return;
        for (const item of items) {
          const tId = item?.task_id ? Number(item.task_id) : null;
          const tCode = item?.task_code ? String(item.task_code).trim() : "";
          if (!tId && !tCode) continue;
          const itemStatus = String(item.status || "").toLowerCase();
          const itemResult = String(item.result || "").trim();
          const itemIssues = String(item.issues || "").trim();
          if (itemStatus !== "completed" && itemStatus !== "partial" && !itemResult && !itemIssues) continue;

          const nextTaskStatus = itemStatus === "completed" ? "DONE" : "IN_PROGRESS";
          const logEntry = {
            time: nowVNDateTime(),
            author: empName || me.full_name || "Nhân viên",
            type: "daily_sync",
            text: `[Nhật ký Daily ${logDateStr}] ${itemStatus === "completed" ? "Hoàn thành (100%)" : "Thực hiện một phần"}${itemResult ? ` — Kết quả: ${itemResult}` : ""}${itemIssues ? ` — Vướng mắc: ${itemIssues}` : ""}`
          };

          if (tId && !isNaN(tId)) {
            await query(
              `UPDATE company_tasks
               SET status = CASE WHEN $1 = 'DONE' THEN 'DONE' WHEN status = 'TODO' THEN 'IN_PROGRESS' ELSE status END,
                   result = CASE WHEN $2 != '' THEN $2 ELSE result END,
                   logs = COALESCE(logs, '[]'::jsonb) || $3::jsonb
               WHERE id = $4`,
              [nextTaskStatus, itemResult, JSON.stringify([logEntry]), tId]
            );
          } else if (tCode) {
            await query(
              `UPDATE company_tasks
               SET status = CASE WHEN $1 = 'DONE' THEN 'DONE' WHEN status = 'TODO' THEN 'IN_PROGRESS' ELSE status END,
                   result = CASE WHEN $2 != '' THEN $2 ELSE result END,
                   logs = COALESCE(logs, '[]'::jsonb) || $3::jsonb
               WHERE task_code = $4`,
              [nextTaskStatus, itemResult, JSON.stringify([logEntry]), tCode]
            );
          }
        }
      };

      if (id) {
        await query(
          `UPDATE company_daily_logs
           SET work_content = $1, result = $2, issues = $3, next_day_plan = $4,
               plan_items = $5, manager_feedback = $6, manager_name = $7, manager_feedback_at = $8,
               staff_feedback = $9, staff_feedback_at = $10, performance_rating = $11,
               work_hours = $12, proportionality_score = $13
           WHERE id = $14`,
          [
            work_content,
            result || "",
            issues || "",
            next_day_plan || "",
            JSON.stringify(plan_items || []),
            manager_feedback || null,
            manager_name || null,
            manager_feedback_at || null,
            staff_feedback || null,
            staff_feedback_at || null,
            performance_rating || null,
            work_hours || 8,
            proportionality_score || null,
            id
          ]
        );
        await syncDailyPlanItemsToTasks(plan_items || [], log_date || todayVN(), employee_name);
        await logAudit("UPDATE", "DAILY_LOG", `Cập nhật nhật ký ngày: ${employee_name} (${department})`);
        return NextResponse.json({ success: true });
      }

      await query(
        `INSERT INTO company_daily_logs (
          log_date, department, employee_name, work_content, result, issues, 
          next_day_plan, related_task_code, plan_items, manager_feedback, 
          manager_name, manager_feedback_at, staff_feedback, staff_feedback_at, 
          performance_rating, work_hours, proportionality_score
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          log_date || todayVN(),
          department || "Kinh Doanh",
          employee_name,
          work_content,
          result || "",
          issues || "",
          next_day_plan || "",
          related_task_code || null,
          JSON.stringify(plan_items || []),
          manager_feedback || null,
          manager_name || null,
          manager_feedback_at || null,
          staff_feedback || null,
          staff_feedback_at || null,
          performance_rating || null,
          work_hours || 8,
          proportionality_score || null
        ]
      );
      await syncDailyPlanItemsToTasks(plan_items || [], log_date || todayVN(), employee_name);
      await logAudit("CREATE", "DAILY_LOG", `Báo cáo nhật ký ngày ${log_date}: ${employee_name} (${department})`);
      return NextResponse.json({ success: true });
    }

    // 6b. Daily Feedback from Manager or Staff
    if (action === "daily_feedback") {
      const { id, type, text, author } = body;
      if (type === "manager") {
        await query(
          `UPDATE company_daily_logs 
           SET manager_feedback = $1, manager_name = $2, manager_feedback_at = CURRENT_TIMESTAMP 
           WHERE id = $3`,
          [text, author || "Quản lý", id]
        );
        await logAudit("FEEDBACK", "DAILY_LOG", `Quản lý ${author} chỉ đạo nhật ký #${id}`);
      } else {
        await query(
          `UPDATE company_daily_logs 
           SET staff_feedback = $1, staff_feedback_at = CURRENT_TIMESTAMP 
           WHERE id = $2`,
          [text, id]
        );
        await logAudit("FEEDBACK", "DAILY_LOG", `Nhân viên phản hồi chỉ đạo nhật ký #${id}`);
      }
      return NextResponse.json({ success: true });
    }

    // 7. Delete Task (and optionally cancel/delete linked workflow if created by mistake)
    if (action === "delete_task") {
      const { id, cancel_workflow_code, delete_workflow } = body;
      const actor = taskActor(me);
      if (id) {
        const target = (await query("SELECT * FROM company_tasks WHERE id = $1", [id])).rows[0];
        if (target && getTaskAccess(actor, target) !== "full") {
          return forbiddenResponse("Chỉ người tạo, Trưởng / Phó phòng hoặc Ban Giám Đốc mới được xóa công việc này.");
        }
      }
      if (cancel_workflow_code) {
        const wf = (await query("SELECT requester_name FROM workflow_requests WHERE workflow_code = $1", [cancel_workflow_code])).rows[0];
        const canCancelWf = actor.isAdmin || hasPermission(me, "workspace.approve_dept") || (wf && sameStaffName(wf.requester_name, me.full_name));
        if (!canCancelWf) {
          return forbiddenResponse("Chỉ người lập phiếu, Trưởng / Phó phòng hoặc Ban Giám Đốc mới được hủy / xóa phiếu phối hợp.");
        }
        await query("DELETE FROM company_tasks WHERE related_workflow_code = $1", [cancel_workflow_code]);
        if (delete_workflow) {
          await query("DELETE FROM workflow_requests WHERE workflow_code = $1", [cancel_workflow_code]);
          await logAudit("DELETE", "WORKFLOW", `Xóa phiếu phối hợp tạo nhầm: ${cancel_workflow_code}`);
        } else {
          await query("UPDATE workflow_requests SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP WHERE workflow_code = $1", [cancel_workflow_code]);
          await logAudit("CANCEL", "WORKFLOW", `Hủy phiếu phối hợp: ${cancel_workflow_code}`);
        }
      }
      if (id) {
        await query("DELETE FROM company_tasks WHERE id = $1", [id]);
        await logAudit("DELETE", "TASKS", `Xóa / hủy công việc #${id}`);
      }
      return NextResponse.json({ success: true });
    }

    // 7b. Xóa hẳn một phiếu phối hợp đã khởi tạo (cùng các công việc liên quan): Admin / Trưởng bộ phận / người lập phiếu
    if (action === "delete_workflow") {
      const wfId = Number(body.id);
      const wfCodeIn = String(body.workflow_code || "").trim();
      if (!wfId && !wfCodeIn) return NextResponse.json({ error: "Thiếu mã phiếu cần xóa" }, { status: 400 });
      const found = wfId
        ? await query("SELECT id, workflow_code, requester_name FROM workflow_requests WHERE id = $1", [wfId])
        : await query("SELECT id, workflow_code, requester_name FROM workflow_requests WHERE workflow_code = $1", [wfCodeIn]);
      if (found.rows.length === 0) return NextResponse.json({ error: "Không tìm thấy phiếu" }, { status: 404 });
      const row = found.rows[0];
      const isCreator = Boolean(me.full_name) && lower(row.requester_name) === lower(me.full_name);
      const canDelete = isAdminUser(me) || hasPermission(me, "workspace.approve_dept") || hasPermission(me, "workspace.manage_templates") || isCreator;
      if (!canDelete) {
        return forbiddenResponse("Chỉ Quản trị viên, Trưởng bộ phận hoặc người lập phiếu mới được xóa phiếu phối hợp.");
      }
      await query("DELETE FROM company_tasks WHERE related_workflow_code = $1", [row.workflow_code]);
      await query("DELETE FROM workflow_requests WHERE id = $1", [row.id]);
      await logAudit("DELETE", "WORKFLOW", `Xóa phiếu phối hợp ${row.workflow_code}`);
      return NextResponse.json({ success: true });
    }

    // 7c. Xóa toàn bộ công việc liên kết trên Bảng Công Việc khi xóa một Dự án chuyên đề (`unified_thematic_projects`)
    if (action === "delete_project_tasks") {
      const projectId = String(body.project_id || "").trim();
      if (!projectId) return NextResponse.json({ error: "Thiếu mã dự án cần xóa công việc" }, { status: 400 });
      const prjUpper = projectId.toUpperCase();
      const delRes = await query(
        `DELETE FROM company_tasks
          WHERE UPPER(COALESCE(related_workflow_code, '')) = $1
             OR UPPER(COALESCE(task_code, '')) LIKE $2`,
        [prjUpper, `TSK-${prjUpper}-S%`]
      );
      await logAudit("DELETE", "TASKS", `Xóa ${delRes.rowCount ?? 0} công việc thuộc dự án đã xóa ${projectId}`);
      return NextResponse.json({ success: true, deleted_count: delRes.rowCount ?? 0 });
    }

    return NextResponse.json({ error: "Hành động POST không hợp lệ" }, { status: 400 });
  } catch (error: any) {
    console.error("Workflow API POST Error:", error);
    return apiErrorResponse(error);
  }
}
