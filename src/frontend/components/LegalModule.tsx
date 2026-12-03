"use client";

import React, { useState, useMemo, useEffect, useRef } from "react";
import { printAttachmentFromViewer, printDomElementA4 } from "@/frontend/utils/safePrint";
import {
  Scale,
  ShieldCheck,
  FileText,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Plus,
  Search,
  Filter,
  Download,
  Eye,
  FileCheck,
  Building,
  Calendar,
  User,
  ExternalLink,
  ChevronRight,
  BookOpen,
  Award,
  AlertCircle,
  Briefcase,
  Layers,
  ArrowRight,
  Check,
  X,
  Paperclip,
  Upload,
  Printer,
  Trash2,
  ZoomIn,
  ZoomOut,
  Maximize2
} from "lucide-react";
import { Modal } from "@/frontend/components/Modal";
import { DirectFileViewer } from "@/frontend/components/DirectFileViewer";
import { useAuth } from "@/frontend/contexts/AuthContext";
import { useNotification } from "@/frontend/contexts/NotificationContext";
import { useCompanyConfig } from "@/frontend/utils/companyConfig";
import { uploadSingleFileSmart } from "@/frontend/components/AttachmentPicker";

export interface AttachedFile {
  id: string;
  name: string;
  size: string;
  type: string;
  dataUrl?: string;
  uploadedAt: string;
  note?: string;
  stageOrder?: number;
  uploadedBy?: string;
}

export type ContractWorkflowVariant = "SALES_VP" | "PURCHASE_KD_VP" | "PURCHASE_CU_NX";
export type ContractAbtRole = "BEN_BAN" | "BEN_MUA" | "BEN_CHO_MUON" | "BEN_THUE_GIA_CONG" | "HAI_BEN_HOP_TAC";

export interface ContractStageInstance {
  stageOrder: 1 | 2 | 3 | 4 | 5;
  stageCode: "STAGE_1_REQUEST" | "STAGE_2_DRAFT" | "STAGE_3_NEGOTIATE" | "STAGE_4_LEGAL_CONFIRM" | "STAGE_5_SIGNING";
  stageName: string;
  description: string;
  expectedHours: number;
  assigneeName: string;
  assigneeRoleLabel: string;
  status: "COMPLETED" | "IN_PROGRESS" | "WAITING" | "PAUSED" | "FAILED";
  startedAt?: string;
  dueAt?: string;
  completedAt?: string;
  completedBy?: string;
  note?: string;
}

export interface ContractStageHistoryEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  fromStage?: number;
  toStage?: number;
  note?: string;
}

export interface PartnerLegalInfo {
  legalName: string;
  taxCode: string;
  address: string;
  representativeName: string;
  representativeTitle: string;
  phone: string;
  email?: string;
  bankAccount?: string;
}

export interface HardcopyArchiveInfo {
  officialContractNumber: string;
  signedDate: string;
  effectiveDate?: string;
  hardcopyStatus: "CHUA_LUU_BAN_CUNG" | "DA_BAN_GIAO_PHAP_CHE" | "DA_LUU_KHO_HO_SO";
  receivedByLegalAt?: string;
  receivedByLegalStaff?: string;
  submittedByDeptStaff?: string;
  cabinetLocation?: string;
  archiveNote?: string;
}

export type ContractTypeOption =
  | "Bán hàng Bệnh Viện"
  | "Bán hàng: Tư nhân"
  | "Bán hàng: Công"
  | "Mua hàng Quốc Tế"
  | "Nhà cung cấp"
  | "Đại Lý Phân Phối"
  | "Hợp đồng Nguyên tắc"
  | "Hợp đồng Tài trợ"
  | "Hợp đồng Gia công"
  | "Hợp đồng Vận chuyển"
  | "Hợp đồng Ủy quyền"
  | "Hợp đồng Mượn / Đặt thiết bị"
  | "Thỏa thuận NDA"
  | "Thuê kho / Dịch vụ";

export const CONTRACT_TYPES_LIST: ContractTypeOption[] = [
  "Bán hàng Bệnh Viện",
  "Bán hàng: Tư nhân",
  "Bán hàng: Công",
  "Hợp đồng Nguyên tắc",
  "Đại Lý Phân Phối",
  "Hợp đồng Mượn / Đặt thiết bị",
  "Hợp đồng Tài trợ",
  "Mua hàng Quốc Tế",
  "Nhà cung cấp",
  "Hợp đồng Gia công",
  "Hợp đồng Vận chuyển",
  "Hợp đồng Ủy quyền",
  "Thỏa thuận NDA",
  "Thuê kho / Dịch vụ",
];

interface LegalContract {
  id: string;
  code: string;
  title: string;
  partnerName: string;
  type: ContractTypeOption;
  value: string;
  requester: string;
  department: string;
  submitDate: string;
  receivedAt?: string;
  feedbackDueDate?: string;
  status: "CHO_THAM_DINH" | "DANG_RA_SOAT" | "DA_THONG_QUA" | "CAN_SUA_DOI" | "TAM_DUNG" | "THAT_BAI";
  riskLevel: "THAP" | "TRUNG_BINH" | "CAO";
  riskNotes: string;
  expiryDate: string;
  assignedLawyer: string;
  // Mở rộng theo QT-NB-46
  workflowVariant?: ContractWorkflowVariant;
  abtRole?: ContractAbtRole;
  currentStageOrder?: 1 | 2 | 3 | 4 | 5 | 6; // 6 = Hoàn thành
  stages?: ContractStageInstance[];
  stageHistory?: ContractStageHistoryEntry[];
  partnerInfo?: PartnerLegalInfo;
  hardcopyArchive?: HardcopyArchiveInfo;
  pauseOrFailReason?: string;
  confidentiality?: "PUBLIC" | "DEPT_AND_LEGAL" | "STRICT_CONFIDENTIAL";
  allowedViewers?: string[];
  accessLogs?: Array<{ time: string; actor: string; action: string }>;
  attachments?: AttachedFile[];
  createdBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  deletedAt?: string;
  deletedBy?: string;
  contractContent?: string;
}

export interface OfficialDispatchOrLoaItem {
  id: string;
  code: string;
  processType: "QT_NB_47_GIAY_TO_PHAP_LY" | "QT_PKD_05_CONG_VAN_KHACH_HANG";
  docKind:
    | "Giấy ủy quyền bán hàng (LOA)"
    | "Giấy phép bán hàng / Lưu hành"
    | "Công văn gửi Khách hàng / Bệnh viện"
    | "Thông báo thay đổi / Đính chính kỹ thuật"
    | "Công văn giải trình / Phản hồi thầu"
    | "Hồ sơ pháp lý đối tác khác";
  title: string;
  recipientCustomer: string;
  partnerTaxCode?: string;
  partnerAddress?: string;
  requester: string;
  department: string;
  assignedLawyer: string;
  createdAt: string;
  dueAt: string;
  currentStep: 1 | 2 | 3 | 4; // 1: Yêu cầu, 2: Pháp chế thẩm định/soạn thảo, 3: Lãnh đạo ký & đóng dấu, 4: Phát hành & Lưu trữ
  status: "DANG_XU_LY" | "CAN_BO_SUNG" | "DA_BAN_HANH" | "TAM_DUNG" | "HUY_BO";
  officialDispatchNumber?: string;
  issuedDate?: string;
  hardcopyArchived?: boolean;
  summary: string;
  contentBody?: string;
  legalReviewNote?: string;
  attachments?: AttachedFile[];
  history?: Array<{ time: string; actor: string; action: string; note?: string }>;
  deletedAt?: string;
  deletedBy?: string;
}

export interface TenderDossier {
  id: string;
  code: string;
  hospitalName: string;
  packageName: string;
  bidValue: string;
  submissionDeadline: string;
  status: "CHUAN_BI_HO_SO" | "DANG_RA_SOAT" | "DAT_CHUAN" | "CAN_BO_SUNG";
  checklist: {
    circulationLicense: boolean;
    loaAuthorization: boolean;
    iso13485: boolean;
    financialReport: boolean;
    gdpGspColdChain: boolean;
  };
  notes: string;
  assignedLawyer: string;
  attachments?: AttachedFile[];
  createdBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  deletedAt?: string;
  deletedBy?: string;
}

export interface LegalDocument {
  id: string;
  code: string;
  title: string;
  category: "Nghị Định & Luật" | "Thông Tư Bộ Y Tế" | "Tiêu Chuẩn ISO/TCVN" | "Biểu Mẫu Chuẩn ABT" | "Hồ Sơ Pháp Lý";
  issuingBody: string;
  effectiveDate: string;
  status: "DANG_HIEU_LUC" | "HET_HIEU_LUC" | "BI_THAY_THE";
  summary: string;
  fullContent?: string;
  attachments?: AttachedFile[];
  createdBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  deletedAt?: string;
  deletedBy?: string;
}

export interface MedicalLicense {
  id: string;
  licenseNumber: string;
  productName: string;
  deviceClass: "Loại A" | "Loại B" | "Loại C" | "Loại D";
  manufacturer: string;
  origin: string;
  issueDate: string;
  expiryDate: string;
  status: "CON_HAN" | "SAP_HET_HAN" | "DA_GIA_HAN";
  agency: string;
  notes?: string;
  /** Link hồ sơ lưu hành trên cổng Bộ Y tế (dmec.moh.gov.vn / trang tra cứu) */
  mohUrl?: string;
  attachments?: AttachedFile[];
  createdBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  deletedAt?: string;
  deletedBy?: string;
}

export interface ViewerDocument {
  id: string;
  code: string;
  title: string;
  type: string;
  partnerOrAgency?: string;
  date?: string;
  summary?: string;
  articles?: { title: string; content: string }[];
  signLeft?: { title: string; name: string };
  signRight?: { title: string; name: string; note?: string };
  attachments?: AttachedFile[];
  createdBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  deletedAt?: string;
  deletedBy?: string;
}

export const QT_NB_46_STAGE_DEFS: Array<{
  stageOrder: 1 | 2 | 3 | 4 | 5;
  stageCode: ContractStageInstance["stageCode"];
  stageName: string;
  description: string;
  expectedHours: number;
  ownerType: "REQUESTER" | "LEGAL" | "SIGNING_COORDINATOR";
}> = [
  {
    stageOrder: 1,
    stageCode: "STAGE_1_REQUEST",
    stageName: "1. Yêu cầu hợp đồng",
    description: "Chọn loại hợp đồng, vai trò ABT, nhập thông tin pháp nhân đối tác & đính kèm dự thảo",
    expectedHours: 2,
    ownerType: "REQUESTER",
  },
  {
    stageOrder: 2,
    stageCode: "STAGE_2_DRAFT",
    stageName: "2. Dự thảo hợp đồng",
    description: "Pháp chế soạn thảo hoặc thẩm định, hiệu chỉnh điều khoản dự thảo hợp đồng",
    expectedHours: 48,
    ownerType: "LEGAL",
  },
  {
    stageOrder: 3,
    stageCode: "STAGE_3_NEGOTIATE",
    stageName: "3. Thống nhất hợp đồng",
    description: "Người đề xuất thương lượng và thống nhất nội dung điều khoản với đối tác",
    expectedHours: 168,
    ownerType: "REQUESTER",
  },
  {
    stageOrder: 4,
    stageCode: "STAGE_4_LEGAL_CONFIRM",
    stageName: "4. Xác nhận của Pháp chế",
    description: "Pháp chế rà soát và xác nhận pháp lý lần cuối trước khi trình ký",
    expectedHours: 24,
    ownerType: "LEGAL",
  },
  {
    stageOrder: 5,
    stageCode: "STAGE_5_SIGNING",
    stageName: "5. Trình ký hợp đồng",
    description: "Trình lãnh đạo ký kết, cấp số hợp đồng chính thức & bàn giao lưu trữ bản cứng",
    expectedHours: 168,
    ownerType: "SIGNING_COORDINATOR",
  },
];

export function inferVariantFromContractType(type: string, abtRole?: ContractAbtRole): ContractWorkflowVariant {
  if (abtRole === "BEN_MUA" || abtRole === "BEN_THUE_GIA_CONG") {
    if (type.includes("Gia công") || type.includes("Nhà cung cấp") || type.includes("Mua hàng")) {
      return "PURCHASE_CU_NX";
    }
    return "PURCHASE_KD_VP";
  }
  if (type === "Mua hàng Quốc Tế" || type === "Nhà cung cấp" || type === "Hợp đồng Gia công") {
    return "PURCHASE_CU_NX";
  }
  return "SALES_VP";
}

export function inferAbtRoleFromContractType(type: string): ContractAbtRole {
  if (type === "Mua hàng Quốc Tế" || type === "Nhà cung cấp" || type === "Thuê kho / Dịch vụ" || type === "Hợp đồng Vận chuyển") {
    return "BEN_MUA";
  }
  if (type === "Hợp đồng Gia công") return "BEN_THUE_GIA_CONG";
  if (type === "Hợp đồng Mượn / Đặt thiết bị") return "BEN_CHO_MUON";
  return "BEN_BAN";
}

export function buildContractStages(params: {
  requester: string;
  legalAssignee: string;
  signingCoordinator: string;
  activeStageOrder: 1 | 2 | 3 | 4 | 5 | 6;
  status: LegalContract["status"];
  baseIso?: string;
  existingStages?: ContractStageInstance[];
}): ContractStageInstance[] {
  const nowIso = params.baseIso || new Date().toISOString();
  return QT_NB_46_STAGE_DEFS.map((def) => {
    const prev = params.existingStages?.find((s) => s.stageOrder === def.stageOrder);
    const assigneeName =
      def.ownerType === "REQUESTER"
        ? params.requester || "Người đề xuất"
        : def.ownerType === "LEGAL"
        ? params.legalAssignee || "Pháp chế"
        : params.signingCoordinator || params.legalAssignee || "Pháp chế";
    const assigneeRoleLabel =
      def.ownerType === "REQUESTER"
        ? "Người đề xuất (Với đối tác)"
        : def.ownerType === "LEGAL"
        ? "Phụ trách Pháp chế"
        : "Điều phối trình ký & Lưu bản cứng";

    let stStatus: ContractStageInstance["status"] = "WAITING";
    if (params.activeStageOrder === 6 || params.status === "DA_THONG_QUA") {
      stStatus = "COMPLETED";
    } else if (def.stageOrder < params.activeStageOrder) {
      stStatus = "COMPLETED";
    } else if (def.stageOrder === params.activeStageOrder) {
      if (params.status === "TAM_DUNG") stStatus = "PAUSED";
      else if (params.status === "THAT_BAI") stStatus = "FAILED";
      else stStatus = "IN_PROGRESS";
    } else {
      stStatus = "WAITING";
    }

    const startedAt =
      prev?.startedAt ||
      (def.stageOrder <= params.activeStageOrder ? nowIso : undefined);
    const dueAt =
      prev?.dueAt ||
      (startedAt
        ? new Date(new Date(startedAt).getTime() + def.expectedHours * 3600 * 1000).toISOString()
        : undefined);
    const completedAt =
      stStatus === "COMPLETED" ? prev?.completedAt || nowIso : undefined;

    return {
      stageOrder: def.stageOrder,
      stageCode: def.stageCode,
      stageName: def.stageName,
      description: def.description,
      expectedHours: def.expectedHours,
      assigneeName,
      assigneeRoleLabel,
      status: stStatus,
      startedAt,
      dueAt,
      completedAt,
      completedBy: prev?.completedBy,
      note: prev?.note,
    };
  });
}

export function normalizeLegacyContract(
  c: LegalContract,
  vpLawyer: string,
  nxLawyer: string
): LegalContract {
  const variant: ContractWorkflowVariant =
    c.workflowVariant || inferVariantFromContractType(c.type, c.abtRole);
  const abtRole: ContractAbtRole =
    c.abtRole || inferAbtRoleFromContractType(c.type);
  const defaultLawyer = variant === "PURCHASE_CU_NX" ? nxLawyer : vpLawyer;
  const assignedLawyer =
    c.assignedLawyer && c.assignedLawyer !== "Chưa phân công"
      ? c.assignedLawyer
      : defaultLawyer;
  const signingCoordinator = variant === "PURCHASE_CU_NX" ? nxLawyer : vpLawyer;

  let currentStageOrder: 1 | 2 | 3 | 4 | 5 | 6 = c.currentStageOrder || 2;
  if (!c.currentStageOrder) {
    if (c.status === "DA_THONG_QUA") currentStageOrder = 6;
    else if (c.status === "CAN_SUA_DOI") currentStageOrder = 3;
    else if (c.status === "DANG_RA_SOAT") currentStageOrder = 2;
    else currentStageOrder = 2; // Vừa gửi yêu cầu xong (bước 1 hoàn tất) -> đang ở bước 2 Dự thảo Pháp chế
  }

  const stages = buildContractStages({
    requester: c.requester || "Người đề xuất",
    legalAssignee: assignedLawyer,
    signingCoordinator,
    activeStageOrder: currentStageOrder,
    status: c.status,
    baseIso: c.updatedAt || new Date().toISOString(),
    existingStages: c.stages,
  });

  const activeStage = stages.find((s) => s.stageOrder === currentStageOrder) || stages[stages.length - 1];
  const dueStr = activeStage?.dueAt
    ? new Date(activeStage.dueAt).toLocaleString("vi-VN", {
        timeZone: "Asia/Ho_Chi_Minh",
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      })
    : "";

  return {
    ...c,
    workflowVariant: variant,
    abtRole,
    assignedLawyer,
    currentStageOrder,
    stages,
    receivedAt: c.receivedAt || c.submitDate,
    feedbackDueDate: c.feedbackDueDate || dueStr,
    confidentiality: c.confidentiality || "DEPT_AND_LEGAL",
    partnerInfo: c.partnerInfo || {
      legalName: c.partnerName || "",
      taxCode: "",
      address: "",
      representativeName: "",
      representativeTitle: "Giám đốc",
      phone: "",
    },
    hardcopyArchive: c.hardcopyArchive || {
      officialContractNumber: c.status === "DA_THONG_QUA" ? `${c.code}/HĐKT-ABT` : "",
      signedDate: c.status === "DA_THONG_QUA" ? c.submitDate : "",
      hardcopyStatus: c.status === "DA_THONG_QUA" ? "DA_BAN_GIAO_PHAP_CHE" : "CHUA_LUU_BAN_CUNG",
      cabinetLocation: "",
    },
    stageHistory:
      Array.isArray(c.stageHistory) && c.stageHistory.length > 0
        ? c.stageHistory
        : [
            {
              id: `hist-init-${c.id}`,
              timestamp: c.submitDate,
              actor: c.requester || "Người đề xuất",
              action: "Khởi tạo yêu cầu thẩm định hợp đồng (Giai đoạn 1 → Giai đoạn 2)",
              fromStage: 1,
              toStage: 2,
              note: c.riskNotes,
            },
          ],
  };
}

export function evaluateContractSla(c: LegalContract): {
  state: "COMPLETED" | "PAUSED" | "FAILED" | "ON_TRACK" | "DUE_SOON" | "OVERDUE";
  label: string;
  badgeCls: string;
  hoursRemaining: number;
  activeStageName: string;
  activeAssignee: string;
  expectedHours: number;
} {
  const stageOrd = c.currentStageOrder || 2;
  const stages = c.stages || [];
  const activeStage = stages.find((s) => s.stageOrder === stageOrd);

  if (c.status === "DA_THONG_QUA" || stageOrd === 6) {
    return {
      state: "COMPLETED",
      label: "✓ Hoàn thành (5/5)",
      badgeCls: "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-800",
      hoursRemaining: 0,
      activeStageName: "Hoàn thành ký kết",
      activeAssignee: c.assignedLawyer,
      expectedHours: 0,
    };
  }
  if (c.status === "TAM_DUNG") {
    return {
      state: "PAUSED",
      label: "⏸ Đang tạm dừng",
      badgeCls: "bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-800",
      hoursRemaining: 0,
      activeStageName: activeStage?.stageName || `Giai đoạn ${stageOrd}`,
      activeAssignee: activeStage?.assigneeName || c.assignedLawyer,
      expectedHours: activeStage?.expectedHours || 48,
    };
  }
  if (c.status === "THAT_BAI") {
    return {
      state: "FAILED",
      label: "✕ Thất bại / Đã hủy",
      badgeCls: "bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/70 dark:text-rose-300 dark:border-rose-800",
      hoursRemaining: 0,
      activeStageName: activeStage?.stageName || `Giai đoạn ${stageOrd}`,
      activeAssignee: activeStage?.assigneeName || c.assignedLawyer,
      expectedHours: activeStage?.expectedHours || 48,
    };
  }

  const expectedHours = activeStage?.expectedHours || 48;
  const dueMs = activeStage?.dueAt ? new Date(activeStage.dueAt).getTime() : Date.now() + expectedHours * 3600 * 1000;
  const diffHours = Math.round(((dueMs - Date.now()) / 3600000) * 10) / 10;

  if (diffHours < 0) {
    const overH = Math.abs(Math.round(diffHours));
    return {
      state: "OVERDUE",
      label: `🚨 Quá hạn ${overH >= 24 ? `${Math.floor(overH / 24)} ngày ${overH % 24}h` : `${overH} giờ`}`,
      badgeCls: "bg-rose-600 text-white border-rose-700 shadow-xs animate-pulse",
      hoursRemaining: diffHours,
      activeStageName: activeStage?.stageName || `Giai đoạn ${stageOrd}`,
      activeAssignee: activeStage?.assigneeName || c.assignedLawyer,
      expectedHours,
    };
  }
  if (diffHours <= Math.min(12, expectedHours * 0.25)) {
    return {
      state: "DUE_SOON",
      label: `⏳ Sắp đến hạn (còn ${Math.max(1, Math.round(diffHours))}h / ${expectedHours}h)`,
      badgeCls: "bg-amber-100 text-amber-900 border-amber-400 dark:bg-amber-950/80 dark:text-amber-300 dark:border-amber-700",
      hoursRemaining: diffHours,
      activeStageName: activeStage?.stageName || `Giai đoạn ${stageOrd}`,
      activeAssignee: activeStage?.assigneeName || c.assignedLawyer,
      expectedHours,
    };
  }
  return {
    state: "ON_TRACK",
    label: `⏱ Còn ${diffHours >= 24 ? `${Math.floor(diffHours / 24)} ngày ${Math.round(diffHours % 24)}h` : `${Math.round(diffHours)}h`} (Kỳ vọng ${expectedHours}h)`,
    badgeCls: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800",
    hoursRemaining: diffHours,
    activeStageName: activeStage?.stageName || `Giai đoạn ${stageOrd}`,
    activeAssignee: activeStage?.assigneeName || c.assignedLawyer,
    expectedHours,
  };
}

export const LegalModule: React.FC = () => {
  const companyConfig = useCompanyConfig();
  const { user, can } = useAuth();
  const { notifyActivity } = useNotification();
  // Sửa / xóa: Pháp chế (quyền legal.approve, admin) mọi hồ sơ; người tạo chỉ hồ sơ của mình khi chưa thẩm định xong
  const myName = String((user as any)?.full_name || (user as any)?.name || "").trim();
  const myRole = String((user as any)?.role || "").toLowerCase();
  const myDept = String((user as any)?.department || "").toLowerCase();
  const isDirectorOrAdmin =
    myRole === "admin" ||
    myRole === "director" ||
    myDept.includes("giám đốc") ||
    myDept.includes("bod");
  const isLegalStaffOrManager =
    isDirectorOrAdmin ||
    Boolean(can && (can("legal.approve") || can("legal.view"))) ||
    myDept.includes("pháp chế") ||
    myDept.includes("legal") ||
    myName.toLowerCase().includes("thương") ||
    myName.toLowerCase().includes("lý ngọc băng");
  const isLegalManager = isDirectorOrAdmin || Boolean(can && can("legal.approve")) || myDept.includes("pháp chế");
  const canModify = (item: any, stillOpen: boolean) =>
    isLegalManager ||
    isLegalStaffOrManager ||
    (stillOpen && Boolean(myName) && (item?.createdBy === myName || item?.requester === myName));
  const [editing, setEditing] = useState<{ kind: "contract" | "tender" | "license" | "doc" | "dispatch"; id: string } | null>(null);
  // Hồ sơ đã xóa (xóa mềm) được giữ lại khi lưu, không hiển thị
  const deletedRef = useRef<Record<"contracts" | "licenses" | "docs" | "tenders" | "dispatches", any[]>>({
    contracts: [],
    licenses: [],
    docs: [],
    tenders: [],
    dispatches: [],
  });
  const splitDeleted = (key: "contracts" | "licenses" | "docs" | "tenders" | "dispatches", arr: any[]) => {
    deletedRef.current[key] = arr.filter((x: any) => x?.deletedAt);
    return arr.filter((x: any) => !x?.deletedAt);
  };
  const [activeTab, setActiveTab] = useState<"contracts" | "dispatches" | "tenders" | "licenses" | "compliance">("contracts");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [variantFilter, setVariantFilter] = useState<"all" | ContractWorkflowVariant>("all");
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [hardcopyFilter, setHardcopyFilter] = useState<string>("all");
  const [selectedContract, setSelectedContract] = useState<LegalContract | null>(null);
  const [isContractModalOpen, setIsContractModalOpen] = useState(false);
  const [isNewContractModalOpen, setIsNewContractModalOpen] = useState(false);
  const [isNewLicenseModalOpen, setIsNewLicenseModalOpen] = useState(false);
  const [notification, setNotification] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Stage transition & editor states inside Contract Review Modal
  const [stageTransitionNote, setStageTransitionNote] = useState("");
  const [pauseOrFailReasonInput, setPauseOrFailReasonInput] = useState("");
  const [showPauseFailPrompt, setShowPauseFailPrompt] = useState<"PAUSED" | "FAILED" | null>(null);
  const [isEditingContractDraftInline, setIsEditingContractDraftInline] = useState(false);
  const [inlineDraftContent, setInlineDraftContent] = useState("");
  const excelImportInputRef = useRef<HTMLInputElement | null>(null);

  // Tab 5: Công văn gửi khách hàng (QT-PKD-05) & Thẩm định Giấy tờ / Ủy quyền LOA (QT-NB-47)
  const [dispatches, setDispatches] = useState<OfficialDispatchOrLoaItem[]>([]);
  const [dispatchSearchQuery, setDispatchSearchQuery] = useState("");
  const [dispatchTypeFilter, setDispatchTypeFilter] = useState<string>("all");
  const [isNewDispatchModalOpen, setIsNewDispatchModalOpen] = useState(false);
  const [selectedDispatch, setSelectedDispatch] = useState<OfficialDispatchOrLoaItem | null>(null);
  const [isDispatchDetailModalOpen, setIsDispatchDetailModalOpen] = useState(false);
  const [dispatchDecisionNote, setDispatchDecisionNote] = useState("");
  // Đang tải tệp đính kèm hồ sơ công văn: "form" = form tạo / sửa, "detail" = cửa sổ thẩm định
  const [dispatchUploading, setDispatchUploading] = useState<"form" | "detail" | null>(null);

  // Danh sách nhân sự & đối tác (Khách hàng / Nhà cung cấp) để chọn nhanh thông tin pháp nhân
  const [allPersonnelList, setAllPersonnelList] = useState<any[]>([]);
  const [knownPartnersList, setKnownPartnersList] = useState<Array<{
    name: string;
    taxCode: string;
    address: string;
    representative: string;
    title: string;
    phone: string;
    kind: "KH" | "NCC";
  }>>([]);

  // Cấu hình 2 đầu mối Phụ trách Pháp chế theo mục 6 đề nghị:
  // - Bán hàng & Mua hàng KD (Văn phòng - VP): Thương
  // - Mua hàng Cung ứng & Sản xuất (Nhà xưởng - NX): Lý Ngọc Băng
  const [legalAssigneesConfig, setLegalAssigneesConfig] = useState<{
    vpSalesLawyer: string;
    nxPurchaseLawyer: string;
  }>({
    vpSalesLawyer: "Thương (Pháp chế Văn phòng)",
    nxPurchaseLawyer: "Lý Ngọc Băng (Pháp chế Nhà xưởng)",
  });
  const [isConfigAssigneeModalOpen, setIsConfigAssigneeModalOpen] = useState(false);

  // In-App Document Viewer State
  const [isViewerModalOpen, setIsViewerModalOpen] = useState(false);
  const [viewerDoc, setViewerDoc] = useState<ViewerDocument | null>(null);
  const [viewingContract, setViewingContract] = useState<LegalContract | null>(null);
  const [activeDocTab, setActiveDocTab] = useState<string>("standard_contract");
  const [viewerZoom, setViewerZoom] = useState<number>(100);

  // Contracts Mock Data with Attached Files
  const [contracts, setContracts] = useState<LegalContract[]>([]);

  // Medical Device Licenses with Attachments
  const [licenses, setLicenses] = useState<MedicalLicense[]>([]);

  // Tenders State
  const [tenders, setTenders] = useState<TenderDossier[]>([]);

  // Legal Documents & Standard Form Templates State
  const [legalDocuments, setLegalDocuments] = useState<LegalDocument[]>([]);

  // Modals & Filter States
  const [docCategoryFilter, setDocCategoryFilter] = useState("all");
  const [docSearchQuery, setDocSearchQuery] = useState("");
  const [isNewDocModalOpen, setIsNewDocModalOpen] = useState(false);

  const [tenderSearchQuery, setTenderSearchQuery] = useState("");
  const [tenderStatusFilter, setTenderStatusFilter] = useState("all");
  const [isNewTenderModalOpen, setIsNewTenderModalOpen] = useState(false);
  const [selectedTender, setSelectedTender] = useState<TenderDossier | null>(null);
  const [isTenderModalOpen, setIsTenderModalOpen] = useState(false);

  // Phụ trách pháp chế: lấy từ cấu hình lưu trên server + danh sách nhân sự (VP: Thương, NX: Lý Ngọc Băng)
  const [legalLead, setLegalLead] = useState<{ name: string; code: string } | null>(null);
  useEffect(() => {
    const loadLegalLeadAndPartners = async () => {
      try {
        const res = await fetch("/api/settings?action=overview");
        if (!res.ok) return;
        const data = await res.json();
        const norm = (v: any) => String(v || "").toLowerCase();
        const pList = Array.isArray(data.personnel) ? data.personnel.filter((p: any) => p?.full_name && p.status !== "INACTIVE") : [];
        setAllPersonnelList(pList);

        const legalStaff = pList.filter((p: any) => norm(p.department).includes("pháp chế") || norm(p.department).includes("legal"));
        const isHead = (p: any) => ["trưởng", "head", "giám đốc", "manager"].some(k => norm(p.position).includes(k));
        const lead = legalStaff.find(isHead) || legalStaff[0];
        if (lead) setLegalLead({ name: String(lead.full_name).trim(), code: String(lead.employee_code || "").trim() });

        const foundThuong = pList.find((p: any) => norm(p.full_name).includes("thương"));
        const foundBang = pList.find((p: any) => norm(p.full_name).includes("lý ngọc băng") || norm(p.full_name).includes("ngọc băng"));
        setLegalAssigneesConfig((prev) => ({
          vpSalesLawyer:
            prev.vpSalesLawyer && !prev.vpSalesLawyer.startsWith("Thương (")
              ? prev.vpSalesLawyer
              : foundThuong
              ? String(foundThuong.full_name).trim()
              : prev.vpSalesLawyer,
          nxPurchaseLawyer:
            prev.nxPurchaseLawyer && !prev.nxPurchaseLawyer.startsWith("Lý Ngọc Băng (")
              ? prev.nxPurchaseLawyer
              : foundBang
              ? String(foundBang.full_name).trim()
              : "Lý Ngọc Băng",
        }));
      } catch (err) {
        console.error("Failed to load legal lead:", err);
      }

      // Tải danh sách Khách hàng & Nhà cung cấp để chọn nhanh thông tin pháp nhân
      try {
        const [salesRes, procRes] = await Promise.all([
          fetch("/api/sales?action=overview").catch(() => null),
          fetch("/api/procurement?action=overview").catch(() => null),
        ]);
        const partners: Array<{
          name: string;
          taxCode: string;
          address: string;
          representative: string;
          title: string;
          phone: string;
          kind: "KH" | "NCC";
        }> = [];
        const seenNames = new Set<string>();
        if (salesRes && salesRes.ok) {
          const sData = await salesRes.json().catch(() => ({}));
          for (const c of Array.isArray(sData?.customers) ? sData.customers : []) {
            const nm = String(c?.name || c?.customer_name || "").trim();
            if (!nm || seenNames.has(nm.toLowerCase())) continue;
            seenNames.add(nm.toLowerCase());
            partners.push({
              name: nm,
              taxCode: String(c?.tax_code || c?.taxCode || "").trim(),
              address: String(c?.address || "").trim(),
              representative: String(c?.contact_person || c?.representative || "").trim(),
              title: String(c?.position || "Giám đốc").trim(),
              phone: String(c?.phone || "").trim(),
              kind: "KH",
            });
          }
        }
        if (procRes && procRes.ok) {
          const pData = await procRes.json().catch(() => ({}));
          for (const s of Array.isArray(pData?.suppliers) ? pData.suppliers : []) {
            const nm = String(s?.name || s?.supplier_name || "").trim();
            if (!nm || seenNames.has(nm.toLowerCase())) continue;
            seenNames.add(nm.toLowerCase());
            partners.push({
              name: nm,
              taxCode: String(s?.tax_code || s?.taxCode || "").trim(),
              address: String(s?.address || "").trim(),
              representative: String(s?.contact_person || s?.representative || "").trim(),
              title: String(s?.position || "Giám đốc").trim(),
              phone: String(s?.phone || "").trim(),
              kind: "NCC",
            });
          }
        }
        if (partners.length > 0) setKnownPartnersList(partners);
      } catch {}
    };
    loadLegalLeadAndPartners();
  }, []);
  const legalLeadName = legalLead?.name || legalAssigneesConfig.vpSalesLawyer || "Pháp chế";

  const getDefaultContractForm = () => ({
    code: `HD-ABT-${Date.now().toString().slice(-4)}`,
    title: "",
    partnerName: "",
    type: "Bán hàng Bệnh Viện" as ContractTypeOption,
    workflowVariant: "SALES_VP" as ContractWorkflowVariant,
    abtRole: "BEN_BAN" as ContractAbtRole,
    value: "",
    requester: user?.full_name || user?.name || "",
    department: user?.department || "Kinh Doanh",
    assignedLawyer: legalAssigneesConfig.vpSalesLawyer,
    receivedAt: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
    feedbackDueDate: "",
    riskNotes: "",
    riskLevel: "THAP" as LegalContract["riskLevel"],
    expiryDate: "",
    confidentiality: "DEPT_AND_LEGAL" as "PUBLIC" | "DEPT_AND_LEGAL" | "STRICT_CONFIDENTIAL",
    partnerInfo: {
      legalName: "",
      taxCode: "",
      address: "",
      representativeName: "",
      representativeTitle: "Giám đốc",
      phone: "",
      email: "",
    },
    hardcopyArchive: {
      officialContractNumber: "",
      signedDate: "",
      hardcopyStatus: "CHUA_LUU_BAN_CUNG" as HardcopyArchiveInfo["hardcopyStatus"],
      cabinetLocation: "",
    },
    attachments: [] as AttachedFile[],
  });

  // New Document Form
  const [newDocForm, setNewDocForm] = useState({
    code: "",
    title: "",
    category: "Nghị Định & Luật" as LegalDocument["category"],
    issuingBody: "",
    effectiveDate: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
    summary: "",
    attachments: [] as AttachedFile[]
  });

  // New Tender Form
  const [newTenderForm, setNewTenderForm] = useState({
    code: `THAU-ABT-${Date.now().toString().slice(-4)}`,
    hospitalName: "",
    packageName: "",
    bidValue: "",
    submissionDeadline: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
    assignedLawyer: legalLeadName,
    notes: "",
    checklist: {
      circulationLicense: false,
      loaAuthorization: false,
      iso13485: false,
      financialReport: false,
      gdpGspColdChain: false
    },
    attachments: [] as AttachedFile[]
  });

  // New License Form
  const [newLicenseForm, setNewLicenseForm] = useState({
    licenseNumber: "",
    productName: "",
    deviceClass: "Loại C" as MedicalLicense["deviceClass"],
    manufacturer: "",
    origin: "",
    agency: "Bộ Y Tế - Cục Cơ Sở Hạ Tầng & Thiết Bị Y Tế",
    issueDate: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
    expiryDate: "",
    notes: "",
    mohUrl: "",
    attachments: [] as AttachedFile[]
  });

  // Form state for new contract
  const [newContractForm, setNewContractForm] = useState(getDefaultContractForm);

  // Form state for QT-NB-47 & QT-PKD-05 (Công văn khách hàng & Giấy ủy quyền / Pháp lý giấy tờ)
  const getDefaultDispatchForm = () => ({
    code: `CV-ABT-${Date.now().toString().slice(-4)}`,
    processType: "QT_PKD_05_CONG_VAN_KHACH_HANG" as OfficialDispatchOrLoaItem["processType"],
    docKind: "Công văn gửi Khách hàng / Bệnh viện" as OfficialDispatchOrLoaItem["docKind"],
    title: "",
    recipientCustomer: "",
    partnerTaxCode: "",
    partnerAddress: "",
    requester: user?.full_name || user?.name || "",
    department: user?.department || "Kinh Doanh",
    assignedLawyer: legalAssigneesConfig.vpSalesLawyer,
    dueAt: new Date(Date.now() + 24 * 3600 * 1000).toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
    officialDispatchNumber: "",
    summary: "",
    contentBody: "",
    attachments: [] as AttachedFile[],
  });
  const [newDispatchForm, setNewDispatchForm] = useState(getDefaultDispatchForm);

  // Chuẩn hóa toàn bộ danh sách hợp đồng theo QT-NB-46 5 giai đoạn
  const normalizedContracts = useMemo(() => {
    return contracts.map((c) =>
      normalizeLegacyContract(c, legalAssigneesConfig.vpSalesLawyer, legalAssigneesConfig.nxPurchaseLawyer)
    );
  }, [contracts, legalAssigneesConfig.vpSalesLawyer, legalAssigneesConfig.nxPurchaseLawyer]);

  // Kiểm tra quyền xem hợp đồng theo độ mật (Mục 5 đề nghị)
  const canViewContract = (c: LegalContract): boolean => {
    if (isDirectorOrAdmin || isLegalStaffOrManager) return true;
    const myNorm = myName.toLowerCase();
    const isOwnerOrAssignee =
      Boolean(myNorm) &&
      (String(c.requester || "").toLowerCase().includes(myNorm) ||
        String(c.createdBy || "").toLowerCase().includes(myNorm) ||
        String(c.assignedLawyer || "").toLowerCase().includes(myNorm) ||
        (Array.isArray(c.allowedViewers) && c.allowedViewers.some((v) => String(v || "").toLowerCase().includes(myNorm))));
    if (isOwnerOrAssignee) return true;
    if (c.confidentiality === "STRICT_CONFIDENTIAL") return false;
    if (c.confidentiality === "DEPT_AND_LEGAL") {
      return Boolean(myDept && String(c.department || "").toLowerCase().includes(myDept));
    }
    return true;
  };

  // Filtered contracts
  const filteredContracts = useMemo(() => {
    return normalizedContracts.filter(c => {
      if (!canViewContract(c)) return false;
      const q = searchQuery.toLowerCase();
      const matchSearch =
        !searchQuery ||
        c.title.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        c.partnerName.toLowerCase().includes(q) ||
        c.requester.toLowerCase().includes(q) ||
        String(c.partnerInfo?.taxCode || "").toLowerCase().includes(q) ||
        String(c.hardcopyArchive?.officialContractNumber || "").toLowerCase().includes(q);
      const matchStatus = statusFilter === "all" || c.status === statusFilter;
      const matchVariant = variantFilter === "all" || c.workflowVariant === variantFilter;
      const matchStage =
        stageFilter === "all" ||
        (stageFilter === "OVERDUE"
          ? evaluateContractSla(c).state === "OVERDUE"
          : String(c.currentStageOrder || 2) === stageFilter);
      const matchHardcopy =
        hardcopyFilter === "all" ||
        (c.hardcopyArchive?.hardcopyStatus || "CHUA_LUU_BAN_CUNG") === hardcopyFilter;
      return matchSearch && matchStatus && matchVariant && matchStage && matchHardcopy;
    });
  }, [normalizedContracts, searchQuery, statusFilter, variantFilter, stageFilter, hardcopyFilter, myName, myDept, isDirectorOrAdmin, isLegalStaffOrManager]);

  // Tính toán KPI thực tế từ dữ liệu (thay cho số cố định 100%)
  const liveLegalKpis = useMemo(() => {
    const total = normalizedContracts.length;
    let waitingLegal = 0;
    let overdueCount = 0;
    let dueSoonCount = 0;
    let onTrackOrDone = 0;
    let hardcopyPending = 0;
    let hardcopyArchived = 0;

    for (const c of normalizedContracts) {
      const sla = evaluateContractSla(c);
      const stageOrd = c.currentStageOrder || 2;
      if ((stageOrd === 2 || stageOrd === 4) && c.status !== "DA_THONG_QUA" && c.status !== "THAT_BAI" && c.status !== "TAM_DUNG") {
        waitingLegal++;
      }
      if (sla.state === "OVERDUE") overdueCount++;
      else if (sla.state === "DUE_SOON") dueSoonCount++;
      else if (sla.state === "ON_TRACK" || sla.state === "COMPLETED") onTrackOrDone++;

      if (c.hardcopyArchive?.hardcopyStatus === "DA_BAN_GIAO_PHAP_CHE" || c.hardcopyArchive?.hardcopyStatus === "DA_LUU_KHO_HO_SO") {
        hardcopyArchived++;
      } else if (c.status === "DA_THONG_QUA" || stageOrd >= 5) {
        hardcopyPending++;
      }
    }

    const activeOrCompleted = normalizedContracts.filter((c) => c.status !== "THAT_BAI").length;
    const slaComplianceRate =
      activeOrCompleted > 0
        ? Math.max(0, Math.min(100, Math.round(((activeOrCompleted - overdueCount) / activeOrCompleted) * 100)))
        : 100;

    return {
      total,
      waitingLegal,
      overdueCount,
      dueSoonCount,
      onTrackOrDone,
      hardcopyPending,
      hardcopyArchived,
      slaComplianceRate,
    };
  }, [normalizedContracts]);

  // Filtered legal documents
  const filteredDocs = useMemo(() => {
    return legalDocuments.filter(d => {
      const matchCategory = docCategoryFilter === "all" || d.category === docCategoryFilter;
      const matchSearch =
        !docSearchQuery ||
        d.title.toLowerCase().includes(docSearchQuery.toLowerCase()) ||
        d.code.toLowerCase().includes(docSearchQuery.toLowerCase()) ||
        d.issuingBody.toLowerCase().includes(docSearchQuery.toLowerCase()) ||
        d.summary.toLowerCase().includes(docSearchQuery.toLowerCase());
      return matchCategory && matchSearch;
    });
  }, [legalDocuments, docCategoryFilter, docSearchQuery]);

  // Filtered tenders
  const filteredTenders = useMemo(() => {
    return tenders.filter(t => {
      const matchStatus = tenderStatusFilter === "all" || t.status === tenderStatusFilter;
      const matchSearch =
        !tenderSearchQuery ||
        t.packageName.toLowerCase().includes(tenderSearchQuery.toLowerCase()) ||
        t.hospitalName.toLowerCase().includes(tenderSearchQuery.toLowerCase()) ||
        t.code.toLowerCase().includes(tenderSearchQuery.toLowerCase());
      return matchStatus && matchSearch;
    });
  }, [tenders, tenderStatusFilter, tenderSearchQuery]);

  const [factoryBridge, setFactoryBridge] = useState<{
    products: any[];
    dhf_projects: any[];
    dmr_revisions: any[];
    coas: any[];
    controlled_docs: any[];
  }>({
    products: [],
    dhf_projects: [],
    dmr_revisions: [],
    coas: [],
    controlled_docs: [],
  });

  // Synchronize legal data with PostgreSQL backend via /api/storage & /api/factory/legal-bridge
  useEffect(() => {
    const fetchLegalData = async () => {
      try {
        try {
          const fbRes = await fetch("/api/factory/legal-bridge");
          if (fbRes.ok) {
            const fbData = await fbRes.json();
            setFactoryBridge({
              products: fbData.products || [],
              dhf_projects: fbData.dhf_projects || [],
              dmr_revisions: fbData.dmr_revisions || [],
              coas: fbData.coas || [],
              controlled_docs: fbData.controlled_docs || [],
            });
          }
        } catch {}

        const [contractsRes, licensesRes, docsRes, tendersRes, dispatchesRes, configRes] = await Promise.all([
          fetch("/api/storage?key=legal_contracts"),
          fetch("/api/storage?key=legal_licenses"),
          fetch("/api/storage?key=legal_documents"),
          fetch("/api/storage?key=legal_tenders"),
          fetch("/api/storage?key=legal_dispatches"),
          fetch("/api/storage?key=legal_config"),
        ]);
        const contractsData = await contractsRes.json().catch(() => ({}));
        const licensesData = await licensesRes.json().catch(() => ({}));
        const docsData = await docsRes.json().catch(() => ({}));
        const tendersData = await tendersRes.json().catch(() => ({}));
        const dispatchesData = await dispatchesRes.json().catch(() => ({}));
        const configData = await configRes.json().catch(() => ({}));

        if (configData && configData.data && typeof configData.data === "object") {
          setLegalAssigneesConfig((prev) => ({
            vpSalesLawyer: configData.data.vpSalesLawyer || prev.vpSalesLawyer,
            nxPurchaseLawyer: configData.data.nxPurchaseLawyer || prev.nxPurchaseLawyer,
          }));
        }
        if (contractsData && Array.isArray(contractsData.data) && contractsData.data.length > 0) {
          setContracts(splitDeleted("contracts", contractsData.data));
        }
        if (licensesData && Array.isArray(licensesData.data) && licensesData.data.length > 0) {
          setLicenses(splitDeleted("licenses", licensesData.data));
        }
        if (docsData && Array.isArray(docsData.data) && docsData.data.length > 0) {
          setLegalDocuments(splitDeleted("docs", docsData.data));
        }
        if (tendersData && Array.isArray(tendersData.data) && tendersData.data.length > 0) {
          setTenders(splitDeleted("tenders", tendersData.data));
        }
        if (dispatchesData && Array.isArray(dispatchesData.data) && dispatchesData.data.length > 0) {
          setDispatches(splitDeleted("dispatches", dispatchesData.data));
        }
      } catch (e) {
        console.error("Failed to load legal data:", e);
      }
    };
    fetchLegalData();
  }, []);

  const saveLegalConfig = async (nextCfg: { vpSalesLawyer: string; nxPurchaseLawyer: string }) => {
    setLegalAssigneesConfig(nextCfg);
    try {
      await fetch("/api/storage?key=legal_config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "legal_config", data: nextCfg }),
      });
      showToast("success", "Đã lưu phân công Phụ trách Pháp chế Văn phòng & Nhà xưởng!");
    } catch {
      showToast("error", "Không thể lưu cấu hình phân công Pháp chế!");
    }
  };

  const saveDispatches = async (newList: OfficialDispatchOrLoaItem[]) => {
    setDispatches(newList);
    try {
      const res = await fetch("/api/storage?key=legal_dispatches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "legal_dispatches", data: [...newList, ...deletedRef.current.dispatches] }),
      });
      if (!res.ok) throw new Error("Lưu dữ liệu thất bại");
    } catch (e) {
      console.error("Failed to save legal dispatches:", e);
      showToast("error", "Không thể lưu hồ sơ công văn / giấy ủy quyền lên máy chủ!");
    }
  };

  const saveContracts = async (newContracts: LegalContract[]) => {
    setContracts(newContracts);
    try {
      const res = await fetch("/api/storage?key=legal_contracts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "legal_contracts", data: [...newContracts, ...deletedRef.current.contracts] })
      });
      if (!res.ok) throw new Error("Lưu dữ liệu thất bại");
    } catch (e) {
      console.error("Failed to save contracts to backend:", e);
      showToast("error", "Không thể lưu dữ liệu hợp đồng lên máy chủ!");
    }
  };

  const saveLicenses = async (newLicenses: MedicalLicense[]) => {
    setLicenses(newLicenses);
    try {
      const res = await fetch("/api/storage?key=legal_licenses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "legal_licenses", data: [...newLicenses, ...deletedRef.current.licenses] })
      });
      if (!res.ok) throw new Error("Lưu dữ liệu thất bại");
    } catch (e) {
      console.error("Failed to save licenses to backend:", e);
      showToast("error", "Không thể lưu dữ liệu giấy phép lưu hành lên máy chủ!");
    }
  };

  const saveLegalDocuments = async (newDocs: LegalDocument[]) => {
    setLegalDocuments(newDocs);
    try {
      const res = await fetch("/api/storage?key=legal_documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "legal_documents", data: [...newDocs, ...deletedRef.current.docs] })
      });
      if (!res.ok) throw new Error("Lưu dữ liệu thất bại");
    } catch (e) {
      console.error("Failed to save legal documents to backend:", e);
      showToast("error", "Không thể lưu hồ sơ pháp lý lên máy chủ!");
    }
  };

  const saveTenders = async (newTenders: TenderDossier[]) => {
    setTenders(newTenders);
    try {
      const res = await fetch("/api/storage?key=legal_tenders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "legal_tenders", data: [...newTenders, ...deletedRef.current.tenders] })
      });
      if (!res.ok) throw new Error("Lưu dữ liệu thất bại");
    } catch (e) {
      console.error("Failed to save tenders to backend:", e);
      showToast("error", "Không thể lưu hồ sơ thầu lên máy chủ!");
    }
  };

  const softDelete = (kind: "contract" | "tender" | "license" | "doc" | "dispatch", id: string, label: string) => {
    if (!confirm(`Xóa ${label}? Hồ sơ được ẩn khỏi danh sách (vẫn lưu lại để tra cứu khi cần).`)) return;
    const stamp = { deletedAt: new Date().toISOString(), deletedBy: myName || "Người dùng" };
    if (kind === "contract") {
      const item = contracts.find(x => x.id === id); if (!item) return;
      deletedRef.current.contracts = [...deletedRef.current.contracts, { ...item, ...stamp }];
      saveContracts(contracts.filter(x => x.id !== id));
    } else if (kind === "tender") {
      const item = tenders.find(x => x.id === id); if (!item) return;
      deletedRef.current.tenders = [...deletedRef.current.tenders, { ...item, ...stamp }];
      saveTenders(tenders.filter(x => x.id !== id));
    } else if (kind === "license") {
      const item = licenses.find(x => x.id === id); if (!item) return;
      deletedRef.current.licenses = [...deletedRef.current.licenses, { ...item, ...stamp }];
      saveLicenses(licenses.filter(x => x.id !== id));
    } else if (kind === "dispatch") {
      const item = dispatches.find(x => x.id === id); if (!item) return;
      deletedRef.current.dispatches = [...deletedRef.current.dispatches, { ...item, ...stamp }];
      saveDispatches(dispatches.filter(x => x.id !== id));
    } else {
      const item = legalDocuments.find(x => x.id === id); if (!item) return;
      deletedRef.current.docs = [...deletedRef.current.docs, { ...item, ...stamp }];
      saveLegalDocuments(legalDocuments.filter(x => x.id !== id));
    }
    showToast("success", `Đã xóa ${label}.`);
  };

  const openEditContract = (rawC: LegalContract) => {
    const c = normalizeLegacyContract(rawC, legalAssigneesConfig.vpSalesLawyer, legalAssigneesConfig.nxPurchaseLawyer);
    setNewContractForm({
      code: c.code,
      title: c.title,
      partnerName: c.partnerName,
      type: c.type,
      workflowVariant: c.workflowVariant || "SALES_VP",
      abtRole: c.abtRole || "BEN_BAN",
      value: c.value,
      requester: c.requester,
      department: c.department,
      assignedLawyer: c.assignedLawyer,
      receivedAt: c.receivedAt || c.submitDate,
      feedbackDueDate: c.feedbackDueDate || "",
      riskNotes: c.riskNotes,
      riskLevel: c.riskLevel,
      expiryDate: c.expiryDate,
      confidentiality: c.confidentiality || "DEPT_AND_LEGAL",
      partnerInfo: {
        legalName: c.partnerInfo?.legalName || c.partnerName || "",
        taxCode: c.partnerInfo?.taxCode || "",
        address: c.partnerInfo?.address || "",
        representativeName: c.partnerInfo?.representativeName || "",
        representativeTitle: c.partnerInfo?.representativeTitle || "Giám đốc",
        phone: c.partnerInfo?.phone || "",
        email: c.partnerInfo?.email || "",
      },
      hardcopyArchive: {
        officialContractNumber: c.hardcopyArchive?.officialContractNumber || "",
        signedDate: c.hardcopyArchive?.signedDate || "",
        hardcopyStatus: c.hardcopyArchive?.hardcopyStatus || "CHUA_LUU_BAN_CUNG",
        cabinetLocation: c.hardcopyArchive?.cabinetLocation || "",
      },
      attachments: c.attachments || [],
    });
    setEditing({ kind: "contract", id: c.id });
    setIsNewContractModalOpen(true);
  };
  const openEditTender = (t: TenderDossier) => {
    setNewTenderForm({
      code: t.code, hospitalName: t.hospitalName, packageName: t.packageName, bidValue: t.bidValue,
      submissionDeadline: t.submissionDeadline, assignedLawyer: t.assignedLawyer, notes: t.notes,
      checklist: { ...t.checklist }, attachments: t.attachments || []
    });
    setEditing({ kind: "tender", id: t.id });
    setIsNewTenderModalOpen(true);
  };
  const openEditLicense = (l: MedicalLicense) => {
    setNewLicenseForm({
      licenseNumber: l.licenseNumber, productName: l.productName, deviceClass: l.deviceClass,
      manufacturer: l.manufacturer, origin: l.origin, agency: l.agency, issueDate: l.issueDate,
      expiryDate: l.expiryDate, notes: l.notes || "", mohUrl: l.mohUrl || "", attachments: l.attachments || []
    });
    setEditing({ kind: "license", id: l.id });
    setIsNewLicenseModalOpen(true);
  };
  const openEditDoc = (d: LegalDocument) => {
    setNewDocForm({
      code: d.code, title: d.title, category: d.category, issuingBody: d.issuingBody,
      effectiveDate: d.effectiveDate, summary: d.summary, attachments: d.attachments || []
    });
    setEditing({ kind: "doc", id: d.id });
    setIsNewDocModalOpen(true);
  };
  const openEditDispatch = (item: OfficialDispatchOrLoaItem) => {
    setNewDispatchForm({
      code: item.code,
      processType: item.processType,
      docKind: item.docKind,
      title: item.title,
      recipientCustomer: item.recipientCustomer,
      partnerTaxCode: item.partnerTaxCode || "",
      partnerAddress: item.partnerAddress || "",
      requester: item.requester,
      department: item.department,
      assignedLawyer: item.assignedLawyer,
      dueAt: item.dueAt,
      officialDispatchNumber: item.officialDispatchNumber || "",
      summary: item.summary,
      contentBody: item.contentBody || "",
      attachments: item.attachments || [],
    });
    setEditing({ kind: "dispatch", id: item.id });
    setIsNewDispatchModalOpen(true);
  };
  // Đóng form đang sửa: trả form về trống để lần "Tạo mới" sau không mang dữ liệu cũ
  const closeEditor = (kind: "contract" | "tender" | "license" | "doc" | "dispatch") => {
    if (kind === "contract") setIsNewContractModalOpen(false);
    if (kind === "tender") setIsNewTenderModalOpen(false);
    if (kind === "license") setIsNewLicenseModalOpen(false);
    if (kind === "doc") setIsNewDocModalOpen(false);
    if (kind === "dispatch") setIsNewDispatchModalOpen(false);
    if (editing?.kind !== kind) return;
    setEditing(null);
    if (kind === "contract") setNewContractForm(getDefaultContractForm());
    if (kind === "tender") setNewTenderForm({ code: `THAU-ABT-${Date.now().toString().slice(-4)}`, hospitalName: "", packageName: "", bidValue: "", submissionDeadline: "", assignedLawyer: legalLeadName, notes: "", checklist: { circulationLicense: false, loaAuthorization: false, iso13485: false, financialReport: false, gdpGspColdChain: false }, attachments: [] });
    if (kind === "license") setNewLicenseForm({ licenseNumber: "", productName: "", deviceClass: "Loại C", manufacturer: "", origin: "", agency: "Bộ Y Tế - Cục Cơ Sở Hạ Tầng & Thiết Bị Y Tế", issueDate: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }), expiryDate: "", notes: "", mohUrl: "", attachments: [] });
    if (kind === "doc") setNewDocForm({ code: "", title: "", category: "Nghị Định & Luật", issuingBody: "", effectiveDate: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }), summary: "", attachments: [] });
    if (kind === "dispatch") setNewDispatchForm(getDefaultDispatchForm());
  };
  const editStamp = () => ({ updatedAt: new Date().toISOString(), updatedBy: myName || "Người dùng" });

  const showToast = (type: "success" | "error", text: string) => {
    setNotification({ type, text });
    setTimeout(() => setNotification(null), 3500);
  };

  // Ghi nhận nhật ký truy cập hợp đồng nhạy cảm (Mục 5 đề nghị)
  const recordContractAccess = (c: LegalContract, actionLabel: string) => {
    const nowStr = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const actor = myName || "Người dùng";
    const prevLogs = Array.isArray(c.accessLogs) ? c.accessLogs : [];
    const nextLogs = [{ time: nowStr, actor, action: actionLabel }, ...prevLogs].slice(0, 40);
    setContracts((prev) => prev.map((item) => (item.id === c.id ? { ...item, accessLogs: nextLogs } : item)));
  };

  // Chuyển giai đoạn trong quy trình 5 bước QT-NB-46 (có ghi nhận thời điểm, người thực hiện, SLA giai đoạn kế tiếp & bắn thông báo chuông)
  const handleAdvanceOrReturnStage = (
    rawContract: LegalContract,
    targetStageOrder: 1 | 2 | 3 | 4 | 5 | 6,
    customActionNote?: string
  ) => {
    const c = normalizeLegacyContract(rawContract, legalAssigneesConfig.vpSalesLawyer, legalAssigneesConfig.nxPurchaseLawyer);
    const nowIso = new Date().toISOString();
    const nowVN = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const prevOrder = c.currentStageOrder || 2;
    const noteText = (customActionNote !== undefined ? customActionNote : stageTransitionNote).trim();

    let nextStatus: LegalContract["status"] = "DANG_RA_SOAT";
    if (targetStageOrder === 6) nextStatus = "DA_THONG_QUA";
    else if (targetStageOrder === 2 || targetStageOrder === 4) nextStatus = "CHO_THAM_DINH";
    else if (targetStageOrder === 3 && prevOrder > 3) nextStatus = "CAN_SUA_DOI";
    else nextStatus = "DANG_RA_SOAT";

    const signingCoordinator =
      c.workflowVariant === "PURCHASE_CU_NX"
        ? legalAssigneesConfig.nxPurchaseLawyer
        : legalAssigneesConfig.vpSalesLawyer;

    const updatedExistingStages = (c.stages || []).map((st) => {
      if (st.stageOrder === prevOrder && targetStageOrder > prevOrder) {
        return {
          ...st,
          status: "COMPLETED" as const,
          completedAt: nowIso,
          completedBy: myName || "Người thực hiện",
          note: noteText || st.note,
        };
      }
      if (st.stageOrder === targetStageOrder && targetStageOrder <= 5) {
        const dueIso = new Date(Date.now() + st.expectedHours * 3600 * 1000).toISOString();
        return {
          ...st,
          status: "IN_PROGRESS" as const,
          startedAt: nowIso,
          dueAt: dueIso,
          note: noteText || st.note,
        };
      }
      return st;
    });

    const nextStages = buildContractStages({
      requester: c.requester,
      legalAssignee: c.assignedLawyer,
      signingCoordinator,
      activeStageOrder: targetStageOrder,
      status: nextStatus,
      baseIso: nowIso,
      existingStages: updatedExistingStages,
    });

    const targetDef = QT_NB_46_STAGE_DEFS.find((d) => d.stageOrder === targetStageOrder);
    const nextActiveStage = nextStages.find((s) => s.stageOrder === targetStageOrder);
    const actionLabel =
      targetStageOrder === 6
        ? "Hoàn thành quy trình thẩm định & Ký kết hợp đồng (5/5)"
        : targetStageOrder > prevOrder
        ? `Chuyển giai đoạn ${prevOrder} → Giai đoạn ${targetStageOrder}: ${targetDef?.stageName || ""}`
        : `Yêu cầu điều chỉnh / Quay lại Giai đoạn ${targetStageOrder}: ${targetDef?.stageName || ""}`;

    const newHist: ContractStageHistoryEntry = {
      id: `hist-${Date.now()}`,
      timestamp: nowVN,
      actor: myName || "Pháp chế",
      action: actionLabel,
      fromStage: prevOrder,
      toStage: targetStageOrder,
      note: noteText || undefined,
    };

    const updatedContract: LegalContract = {
      ...c,
      currentStageOrder: targetStageOrder,
      status: nextStatus,
      stages: nextStages,
      stageHistory: [newHist, ...(c.stageHistory || [])],
      riskNotes: noteText ? `${noteText}` : c.riskNotes,
      pauseOrFailReason: undefined,
      feedbackDueDate: nextActiveStage?.dueAt
        ? new Date(nextActiveStage.dueAt).toLocaleString("vi-VN", {
            timeZone: "Asia/Ho_Chi_Minh",
            hour: "2-digit",
            minute: "2-digit",
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
          })
        : c.feedbackDueDate,
      ...editStamp(),
    };

    const nextList = normalizedContracts.map((item) => (item.id === c.id ? updatedContract : item));
    saveContracts(nextList);
    setSelectedContract(updatedContract);
    setStageTransitionNote("");

    // Gửi thông báo Chuông cho người phụ trách giai đoạn kế tiếp
    const recipient =
      targetStageOrder === 6
        ? c.requester
        : nextActiveStage?.assigneeName || c.assignedLawyer;
    const notifyTargets = Array.from(new Set([recipient, c.requester, c.assignedLawyer].filter((n) => n && n !== myName)));
    if (notifyTargets.length > 0) {
      notifyActivity({
        title:
          targetStageOrder === 6
            ? `✅ Hoàn thành Hợp đồng [${c.code}]`
            : `⚖️ Hợp đồng [${c.code}] → ${targetDef?.stageName || `Giai đoạn ${targetStageOrder}`}`,
        message: `${myName || "Pháp chế"} đã cập nhật hợp đồng "${c.title}" (${c.partnerName}): ${actionLabel}.${
          nextActiveStage ? ` Người thực hiện: ${nextActiveStage.assigneeName} (SLA kỳ vọng: ${nextActiveStage.expectedHours} giờ).` : ""
        }${noteText ? ` Ghi chú: "${noteText}"` : ""}`,
        type: targetStageOrder === 6 ? "success" : "info",
        category: "task",
        sender: { name: myName || "Pháp chế" },
        targetEmployeeNames: notifyTargets,
        assignee: nextActiveStage?.assigneeName || undefined,
        link: { tab: "legal", subTab: "contracts", itemId: c.code },
      });
    }

    showToast("success", `Đã cập nhật: ${actionLabel}`);
  };

  // Tạm dừng hoặc Đánh dấu Thất bại / Hủy hợp đồng ở mọi giai đoạn kèm lý do (Mục 2 đề nghị)
  const handlePauseOrFailContract = (
    rawContract: LegalContract,
    mode: "PAUSED" | "FAILED" | "RESUME",
    reason?: string
  ) => {
    const c = normalizeLegacyContract(rawContract, legalAssigneesConfig.vpSalesLawyer, legalAssigneesConfig.nxPurchaseLawyer);
    const cleanReason = (reason !== undefined ? reason : pauseOrFailReasonInput).trim();
    if ((mode === "PAUSED" || mode === "FAILED") && !cleanReason) {
      showToast("error", `Vui lòng nhập lý do ${mode === "PAUSED" ? "tạm dừng" : "đánh dấu thất bại / hủy"} hợp đồng!`);
      return;
    }
    const nowVN = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const nextStatus: LegalContract["status"] =
      mode === "PAUSED"
        ? "TAM_DUNG"
        : mode === "FAILED"
        ? "THAT_BAI"
        : c.currentStageOrder === 2 || c.currentStageOrder === 4
        ? "CHO_THAM_DINH"
        : "DANG_RA_SOAT";

    const signingCoordinator =
      c.workflowVariant === "PURCHASE_CU_NX"
        ? legalAssigneesConfig.nxPurchaseLawyer
        : legalAssigneesConfig.vpSalesLawyer;

    const nextStages = buildContractStages({
      requester: c.requester,
      legalAssignee: c.assignedLawyer,
      signingCoordinator,
      activeStageOrder: c.currentStageOrder || 2,
      status: nextStatus,
      existingStages: c.stages,
    });

    const actionText =
      mode === "PAUSED"
        ? `⏸ Tạm dừng xử lý hợp đồng tại Giai đoạn ${c.currentStageOrder || 2}`
        : mode === "FAILED"
        ? `✕ Đánh dấu THẤT BẠI / HỦY hợp đồng tại Giai đoạn ${c.currentStageOrder || 2}`
        : `▶ Tiếp tục xử lý hợp đồng tại Giai đoạn ${c.currentStageOrder || 2}`;

    const updatedContract: LegalContract = {
      ...c,
      status: nextStatus,
      stages: nextStages,
      pauseOrFailReason: mode === "RESUME" ? undefined : cleanReason,
      stageHistory: [
        {
          id: `hist-${Date.now()}`,
          timestamp: nowVN,
          actor: myName || "Pháp chế",
          action: actionText,
          fromStage: c.currentStageOrder,
          toStage: c.currentStageOrder,
          note: cleanReason || undefined,
        },
        ...(c.stageHistory || []),
      ],
      ...editStamp(),
    };

    const nextList = normalizedContracts.map((item) => (item.id === c.id ? updatedContract : item));
    saveContracts(nextList);
    setSelectedContract(updatedContract);
    setShowPauseFailPrompt(null);
    setPauseOrFailReasonInput("");

    const notifyTargets = Array.from(new Set([c.requester, c.assignedLawyer].filter((n) => n && n !== myName)));
    if (notifyTargets.length > 0) {
      notifyActivity({
        title: `${mode === "FAILED" ? "🚨 Hợp đồng Thất bại / Hủy" : mode === "PAUSED" ? "⏸ Hợp đồng Tạm dừng" : "▶ Tiếp tục Hợp đồng"} [${c.code}]`,
        message: `${myName || "Pháp chế"}: ${actionText} đối với hợp đồng "${c.title}" (${c.partnerName}).${cleanReason ? ` Lý do: ${cleanReason}` : ""}`,
        type: mode === "FAILED" ? "warning" : "info",
        category: "task",
        sender: { name: myName || "Pháp chế" },
        targetEmployeeNames: notifyTargets,
        link: { tab: "legal", subTab: "contracts", itemId: c.code },
      });
    }

    showToast("success", `${actionText} thành công!`);
  };

  // Cập nhật thông tin Số hợp đồng chính thức & Bàn giao lưu trữ bản cứng (Mục 8 đề nghị)
  const handleUpdateHardcopyArchive = (
    rawContract: LegalContract,
    patch: Partial<HardcopyArchiveInfo>
  ) => {
    const c = normalizeLegacyContract(rawContract, legalAssigneesConfig.vpSalesLawyer, legalAssigneesConfig.nxPurchaseLawyer);
    const nowVN = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const nextArchive: HardcopyArchiveInfo = {
      officialContractNumber: patch.officialContractNumber ?? c.hardcopyArchive?.officialContractNumber ?? "",
      signedDate: patch.signedDate ?? c.hardcopyArchive?.signedDate ?? "",
      effectiveDate: patch.effectiveDate ?? c.hardcopyArchive?.effectiveDate ?? "",
      hardcopyStatus: patch.hardcopyStatus ?? c.hardcopyArchive?.hardcopyStatus ?? "CHUA_LUU_BAN_CUNG",
      cabinetLocation: patch.cabinetLocation ?? c.hardcopyArchive?.cabinetLocation ?? "",
      archiveNote: patch.archiveNote ?? c.hardcopyArchive?.archiveNote ?? "",
      receivedByLegalAt:
        patch.hardcopyStatus && patch.hardcopyStatus !== "CHUA_LUU_BAN_CUNG"
          ? c.hardcopyArchive?.receivedByLegalAt || nowVN
          : c.hardcopyArchive?.receivedByLegalAt,
      receivedByLegalStaff:
        patch.hardcopyStatus && patch.hardcopyStatus !== "CHUA_LUU_BAN_CUNG"
          ? myName || c.assignedLawyer
          : c.hardcopyArchive?.receivedByLegalStaff,
    };
    const updated: LegalContract = {
      ...c,
      hardcopyArchive: nextArchive,
      stageHistory: [
        {
          id: `hist-hc-${Date.now()}`,
          timestamp: nowVN,
          actor: myName || "Pháp chế",
          action: `Cập nhật sổ số hợp đồng & bản cứng: ${nextArchive.officialContractNumber || c.code} (${
            nextArchive.hardcopyStatus === "DA_LUU_KHO_HO_SO"
              ? "Đã lưu tủ hồ sơ Pháp chế"
              : nextArchive.hardcopyStatus === "DA_BAN_GIAO_PHAP_CHE"
              ? "Đã nhận bản cứng có dấu đỏ"
              : "Chưa nộp bản cứng"
          })`,
          note: nextArchive.cabinetLocation ? `Vị trí lưu: ${nextArchive.cabinetLocation}` : undefined,
        },
        ...(c.stageHistory || []),
      ],
      ...editStamp(),
    };
    const nextList = normalizedContracts.map((item) => (item.id === c.id ? updated : item));
    saveContracts(nextList);
    setSelectedContract(updated);
    showToast("success", "Đã cập nhật sổ số hợp đồng & trạng thái lưu trữ bản cứng!");
  };

  // Tải thêm phiên bản tệp dự thảo hợp đồng trực tiếp ngay tại màn hình xử lý giai đoạn (Mục 7 đề nghị)
  const handleStageFileUpload = async (e: React.ChangeEvent<HTMLInputElement>, targetContract: LegalContract) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const fileList = Array.from(files);
    e.target.value = "";
    const newAtts: AttachedFile[] = [];
    for (const file of fileList) {
      const sizeStr =
        file.size > 1024 * 1024
          ? `${(file.size / (1024 * 1024)).toFixed(2)} MB`
          : `${Math.round(file.size / 1024)} KB`;
      const up = await uploadSingleFileSmart(file).catch(() => null);
      if (!up || !up.success || !up.url) {
        showToast("error", `Không thể tải lên tệp "${file.name}"!`);
        continue;
      }
      newAtts.push({
        id: `att-stg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        name: file.name,
        size: sizeStr,
        type: file.type || "application/pdf",
        dataUrl: up.url,
        uploadedAt: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
        stageOrder: targetContract.currentStageOrder || 2,
        uploadedBy: myName || "Pháp chế",
        note: `Bản dự thảo / tài liệu Giai đoạn ${targetContract.currentStageOrder || 2} (${myName || "Pháp chế"})`,
      });
    }
    if (newAtts.length > 0) {
      const nowVN = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
      const updated: LegalContract = {
        ...targetContract,
        attachments: [...newAtts, ...(targetContract.attachments || [])],
        stageHistory: [
          {
            id: `hist-file-${Date.now()}`,
            timestamp: nowVN,
            actor: myName || "Pháp chế",
            action: `Đính kèm ${newAtts.length} phiên bản dự thảo mới tại Giai đoạn ${targetContract.currentStageOrder || 2}: ${newAtts.map((a) => a.name).join(", ")}`,
          },
          ...(targetContract.stageHistory || []),
        ],
        ...editStamp(),
      };
      const nextList = normalizedContracts.map((item) => (item.id === targetContract.id ? updated : item));
      saveContracts(nextList);
      setSelectedContract(updated);
      showToast("success", `Đã tải lên ${newAtts.length} tệp dự thảo vào giai đoạn hiện tại!`);
    }
  };

  // Xuất văn bản Hợp đồng / Công văn ra file Word (.doc chuẩn HTML/Word) để tải về chỉnh sửa hoặc in ấn (Mục 7 đề nghị)
  const handleDownloadAsWordDoc = (docInfo: {
    code: string;
    title: string;
    type: string;
    partnerName: string;
    partnerInfo?: PartnerLegalInfo;
    value?: string;
    summary: string;
    customContent?: string;
  }) => {
    const compName = companyConfig.companyName || "CÔNG TY TNHH GIẢI PHÁP Y SINH ABT";
    const compTax = companyConfig.companyTaxCode || "0314892288";
    const compAddr = companyConfig.companyAddress || "51 Đường số 26, Phường An Lạc, TP. Hồ Chí Minh";
    const compRep = companyConfig.companyRepresentative || "TS. Bùi Thái Bình";
    const compRole = companyConfig.companyRepresentativeRole || "Tổng Giám Đốc";
    const pInfo = docInfo.partnerInfo;

    const htmlContent = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${docInfo.code} - ${docInfo.title}</title>
<style>
  body { font-family: "Times New Roman", Times, serif; font-size: 13pt; line-height: 1.5; color: #000; margin: 2cm; }
  .header { text-align: center; font-weight: bold; }
  .title { text-align: center; font-size: 16pt; font-weight: bold; margin-top: 18pt; text-transform: uppercase; }
  .code { text-align: center; font-style: italic; margin-bottom: 16pt; }
  .section-title { font-weight: bold; text-transform: uppercase; margin-top: 14pt; margin-bottom: 6pt; }
  .party-box { margin-bottom: 12pt; }
  table.sign { width: 100%; margin-top: 32pt; text-align: center; font-weight: bold; }
</style>
</head>
<body>
  <div class="header">
    <div>CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
    <div><u>Độc lập - Tự do - Hạnh phúc</u></div>
  </div>
  <div class="title">${docInfo.title}</div>
  <div class="code">Số: ${docInfo.code} — Loại: ${docInfo.type}</div>

  <div class="party-box">
    <div class="section-title">BÊN A (ĐƠN VỊ ABT): ${compName}</div>
    <div>- Mã số thuế: ${compTax}</div>
    <div>- Địa chỉ trụ sở: ${compAddr}</div>
    <div>- Đại diện pháp luật: ${compRep} — Chức vụ: ${compRole}</div>
  </div>

  <div class="party-box">
    <div class="section-title">BÊN B (ĐỐI TÁC): ${pInfo?.legalName || docInfo.partnerName}</div>
    <div>- Mã số thuế: ${pInfo?.taxCode || ".................................................."}</div>
    <div>- Địa chỉ trụ sở: ${pInfo?.address || ".................................................."}</div>
    <div>- Người đại diện: ${pInfo?.representativeName || "...................................."} — Chức vụ: ${pInfo?.representativeTitle || "......................"}</div>
    <div>- Điện thoại liên hệ: ${pInfo?.phone || "...................................."}</div>
  </div>

  ${docInfo.value ? `<div><strong>Giá trị hợp đồng:</strong> ${docInfo.value}</div>` : ""}

  <div class="section-title">NỘI DUNG &amp; ĐIỀU KHOẢN HỢP ĐỒNG / VĂN BẢN</div>
  <div style="white-space: pre-line;">${
    docInfo.customContent ||
    `${docInfo.summary}\n\nĐIỀU 1: PHẠM VI CUNG CẤP & TIÊU CHUẨN CHẤT LƯỢNG\nCác sản phẩm thiết bị y tế và sinh phẩm chẩn đoán IVD đảm bảo đạt tiêu chuẩn ISO 13485:2016, đầy đủ số lưu hành Bộ Y Tế và COA xuất xưởng.\n\nĐIỀU 2: GIÁ TRỊ & PHƯƠNG THỨC THANH TOÁN\nThanh toán theo thỏa thuận hợp đồng và hóa đơn GTGT hợp lệ.\n\nĐIỀU 3: ĐIỀU KHOẢN CHUNG\nHợp đồng được lập thành 04 bản có giá trị pháp lý như nhau, mỗi bên giữ 02 bản.`
  }</div>

  <table class="sign">
    <tr>
      <td style="width:50%">ĐẠI DIỆN ĐỐI TÁC<br/><i>(Ký, ghi rõ họ tên &amp; đóng dấu)</i><br/><br/><br/><br/>${pInfo?.representativeName || docInfo.partnerName}</td>
      <td style="width:50%">ĐẠI DIỆN ${compName}<br/><i>(Ký, ghi rõ họ tên &amp; đóng dấu)</i><br/><br/><br/><br/>${compRep}</td>
    </tr>
  </table>
</body>
</html>`;

    const blob = new Blob(["\ufeff", htmlContent], { type: "application/msword;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${docInfo.code.replace(/[^a-zA-Z0-9_-]/g, "_")}_${docInfo.partnerName.slice(0, 30).replace(/\s+/g, "_")}.doc`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("success", `Đã tải về tệp Word (${docInfo.code}.doc) để chỉnh sửa hoặc in ấn!`);
  };

  // Xuất toàn bộ Sổ Hợp Đồng & Lưu trữ bản cứng ra file Excel/CSV (Mục 4 & 8 đề nghị - thay thế Google Sheet)
  const handleExportContractsExcel = () => {
    const headers = [
      "Mã Job / Dự thảo",
      "Số Hợp Đồng Chính Thức",
      "Luồng Quy Trình (QT-NB-46)",
      "Vai Trò ABT",
      "Loại Hợp Đồng",
      "Tiêu Đề Hợp Đồng",
      "Tên Pháp Nhân Đối Tác",
      "Mã Số Thuế Đối Tác",
      "Địa Chỉ Đối Tác",
      "Người Đại Diện Đối Tác",
      "Chức Vụ Đại Diện",
      "Điện Thoại Đối Tác",
      "Giá Trị Hợp Đồng",
      "Người Đề Xuất",
      "Bộ Phận",
      "Phụ Trách Pháp Chế",
      "Giai Đoạn Hiện Tại",
      "Trạng Thái",
      "Ngày Nhận",
      "Hạn Trả Ý Kiến (SLA)",
      "Ngày Ký Chính Thức",
      "Hạn Hiệu Lực",
      "Trạng Thái Bản Cứng",
      "Vị Trí Lưu Tủ Hồ Sơ",
      "Ghi Chú Rủi Ro / Lý Do",
    ];
    const esc = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = normalizedContracts.map((c) => {
      const sla = evaluateContractSla(c);
      return [
        c.code,
        c.hardcopyArchive?.officialContractNumber || "",
        c.workflowVariant === "PURCHASE_CU_NX" ? "Mua hàng Cung ứng (NX)" : c.workflowVariant === "PURCHASE_KD_VP" ? "Mua hàng KD (VP)" : "Bán hàng (VP)",
        c.abtRole === "BEN_MUA" ? "Bên Mua" : c.abtRole === "BEN_CHO_MUON" ? "Bên Cho mượn" : c.abtRole === "BEN_THUE_GIA_CONG" ? "Bên Thuê gia công" : "Bên Bán",
        c.type,
        c.title,
        c.partnerInfo?.legalName || c.partnerName,
        c.partnerInfo?.taxCode || "",
        c.partnerInfo?.address || "",
        c.partnerInfo?.representativeName || "",
        c.partnerInfo?.representativeTitle || "",
        c.partnerInfo?.phone || "",
        c.value,
        c.requester,
        c.department,
        c.assignedLawyer,
        sla.activeStageName,
        c.status,
        c.receivedAt || c.submitDate,
        c.feedbackDueDate || "",
        c.hardcopyArchive?.signedDate || "",
        c.expiryDate || "",
        c.hardcopyArchive?.hardcopyStatus === "DA_LUU_KHO_HO_SO"
          ? "Đã lưu kho hồ sơ"
          : c.hardcopyArchive?.hardcopyStatus === "DA_BAN_GIAO_PHAP_CHE"
          ? "Đã bàn giao bản cứng"
          : "Chưa nộp bản cứng",
        c.hardcopyArchive?.cabinetLocation || "",
        c.pauseOrFailReason || c.riskNotes || "",
      ].map(esc).join(",");
    });
    const csv = "\ufeff" + [headers.map(esc).join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `So_Hop_Dong_Phap_Che_ABT_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("success", `Đã xuất Sổ Hợp Đồng Pháp Chế (${normalizedContracts.length} hồ sơ) ra file Excel (.csv)!`);
  };

  // Nhập lịch sử Job từ Base / Google Sheet (CSV/TSV) vào hệ thống (Mục 4 & 8 đề nghị)
  const handleImportContractsFromCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length < 2) {
        showToast("error", "File nhập không có dòng dữ liệu nào!");
        return;
      }
      const parseCsvLine = (line: string): string[] => {
        const res: string[] = [];
        let cur = "";
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
              cur += '"';
              i++;
            } else {
              inQuotes = !inQuotes;
            }
          } else if ((ch === "," || ch === "\t") && !inQuotes) {
            res.push(cur.trim());
            cur = "";
          } else {
            cur += ch;
          }
        }
        res.push(cur.trim());
        return res;
      };

      const imported: LegalContract[] = [];
      for (let idx = 1; idx < lines.length; idx++) {
        const cols = parseCsvLine(lines[idx]);
        if (cols.length < 3) continue;
        const code = cols[0] || `BASE-HD-${Date.now().toString().slice(-4)}-${idx}`;
        const officialNo = cols[1] || "";
        const variantStr = (cols[2] || "").toLowerCase();
        const variant: ContractWorkflowVariant = variantStr.includes("nx") || variantStr.includes("cung ứng")
          ? "PURCHASE_CU_NX"
          : variantStr.includes("mua")
          ? "PURCHASE_KD_VP"
          : "SALES_VP";
        const abtRole: ContractAbtRole = (cols[3] || "").toLowerCase().includes("mua") ? "BEN_MUA" : "BEN_BAN";
        const cType = (CONTRACT_TYPES_LIST.find((t) => t.toLowerCase() === (cols[4] || "").toLowerCase()) || "Bán hàng Bệnh Viện") as ContractTypeOption;
        const title = cols[5] || cols[1] || `Hợp đồng nhập từ Base/Sheet #${idx}`;
        const partnerName = cols[6] || "Đối tác";
        const taxCode = cols[7] || "";
        const addr = cols[8] || "";
        const repName = cols[9] || "";
        const repTitle = cols[10] || "Giám đốc";
        const phone = cols[11] || "";
        const val = cols[12] || "Theo hợp đồng";
        const requester = cols[13] || myName || "Kinh Doanh";
        const dept = cols[14] || "Kinh Doanh";
        const lawyer = cols[15] || (variant === "PURCHASE_CU_NX" ? legalAssigneesConfig.nxPurchaseLawyer : legalAssigneesConfig.vpSalesLawyer);
        const submitDate = cols[18] || new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
        const signedDate = cols[20] || submitDate;
        const expiryDate = cols[21] || "";
        const hcStatusRaw = (cols[22] || "").toLowerCase();
        const hcStatus: HardcopyArchiveInfo["hardcopyStatus"] = hcStatusRaw.includes("kho")
          ? "DA_LUU_KHO_HO_SO"
          : hcStatusRaw.includes("bàn giao") || hcStatusRaw.includes("đã")
          ? "DA_BAN_GIAO_PHAP_CHE"
          : "CHUA_LUU_BAN_CUNG";

        const rawItem: LegalContract = {
          id: `HD-IMP-${Date.now()}-${idx}`,
          code,
          title,
          partnerName,
          type: cType,
          workflowVariant: variant,
          abtRole,
          value: val,
          requester,
          department: dept,
          submitDate,
          receivedAt: submitDate,
          status: "DA_THONG_QUA",
          currentStageOrder: 6,
          riskLevel: "THAP",
          riskNotes: cols[24] || "Hồ sơ lịch sử nhập từ Base / Google Sheet Pháp chế.",
          expiryDate,
          assignedLawyer: lawyer,
          partnerInfo: {
            legalName: partnerName,
            taxCode,
            address: addr,
            representativeName: repName,
            representativeTitle: repTitle,
            phone,
          },
          hardcopyArchive: {
            officialContractNumber: officialNo || code,
            signedDate,
            hardcopyStatus: hcStatus,
            cabinetLocation: cols[23] || "",
          },
          createdBy: myName || "Import Base",
        };
        imported.push(normalizeLegacyContract(rawItem, legalAssigneesConfig.vpSalesLawyer, legalAssigneesConfig.nxPurchaseLawyer));
      }

      if (imported.length === 0) {
        showToast("error", "Không đọc được bản ghi hợp lệ từ file CSV!");
        return;
      }
      const merged = [...imported, ...normalizedContracts];
      saveContracts(merged);
      showToast("success", `Đã nhập thành công ${imported.length} hồ sơ hợp đồng từ Base / Google Sheet!`);
    } catch {
      showToast("error", "Lỗi đọc file CSV! Vui lòng dùng định dạng CSV UTF-8 (có thể tải mẫu từ nút Xuất Excel).");
    }
  };

  const handleUpdateStatus = (contractId: string, newStatus: LegalContract["status"]) => {
    const target = normalizedContracts.find((c) => c.id === contractId);
    if (!target) return;
    if (newStatus === "DA_THONG_QUA") {
      handleAdvanceOrReturnStage(target, 6, "Phê duyệt pháp lý & Hoàn thành hợp đồng");
    } else if (newStatus === "CAN_SUA_DOI") {
      handleAdvanceOrReturnStage(target, 3, "Yêu cầu rà soát / sửa đổi điều khoản hợp đồng");
    } else {
      const updated = normalizedContracts.map(c => (c.id === contractId ? { ...c, status: newStatus } : c));
      saveContracts(updated);
      showToast("success", `Đã cập nhật trạng thái hợp đồng thành công!`);
    }
    setIsContractModalOpen(false);
  };

  // Handle uploading files in contract request modal
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const fileList = Array.from(files);
    let uploadedCount = 0;

    for (const file of fileList) {
      const sizeStr =
        file.size > 1024 * 1024
          ? `${(file.size / (1024 * 1024)).toFixed(2)} MB`
          : `${Math.round(file.size / 1024)} KB`;

      try {
        const data = await uploadSingleFileSmart(file);
        if (data.success && data.url) {
          const attached: AttachedFile = {
            id: `att-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            name: file.name,
            size: sizeStr,
            type: file.type || "application/pdf",
            dataUrl: data.url,
            uploadedAt: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
            note: "File đính kèm tải lên máy chủ"
          };
          setNewContractForm(prev => ({
            ...prev,
            attachments: [...prev.attachments, attached]
          }));
          uploadedCount++;
          continue;
        }
      } catch (err) {
        console.warn("Server upload failed, checking small file fallback:", err);
      }

      // Không lưu tệp nhúng base64 vào hợp đồng khi tải lỗi: tệp nhúng làm dữ liệu Pháp lý phình hàng chục MB
      showToast("error", `Không thể tải lên tệp "${file.name}" lên máy chủ!`);
    }

    if (uploadedCount > 0) {
      showToast("success", `Đã tải lên ${uploadedCount} file đính kèm thành công!`);
    }
  };

  const handleRemoveAttachment = (id: string) => {
    setNewContractForm(prev => ({
      ...prev,
      attachments: prev.attachments.filter(f => f.id !== id)
    }));
  };


  const handleOpenDocViewer = (
    doc: {
      id: string;
      code: string;
      title: string;
      type: string;
      partnerOrAgency?: string;
      date?: string;
      summary?: string;
      articles?: { title: string; content: string }[];
      signLeft?: { title: string; name: string };
      signRight?: { title: string; name: string; note?: string };
      attachments?: AttachedFile[];
    },
    tabKey: string = "standard_contract"
  ) => {
    setViewerDoc({
      id: doc.id,
      code: doc.code,
      title: doc.title,
      type: doc.type,
      partnerOrAgency: doc.partnerOrAgency,
      date: doc.date,
      summary: doc.summary,
      articles: doc.articles,
      signLeft: doc.signLeft,
      signRight: doc.signRight,
      attachments: doc.attachments || []
    });
    setActiveDocTab(tabKey);
    setViewerZoom(100);
    setIsViewerModalOpen(true);
  };

  const handleOpenViewer = (contract: LegalContract, tabKey: string = "standard_contract") => {
    setViewingContract(contract);
    handleOpenDocViewer(
      {
        id: contract.id,
        code: contract.code,
        title: contract.title,
        type: contract.type,
        partnerOrAgency: contract.partnerName,
        date: contract.submitDate,
        summary: contract.riskNotes,
        attachments: contract.attachments || []
      },
      tabKey
    );
  };

  const handleDocFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const fileList = Array.from(files);
    e.target.value = "";
    // Tệp lưu trên máy chủ (thư mục uploads), hồ sơ chỉ giữ đường dẫn. Trước đây tệp được nhúng base64 vào hồ sơ:
    // 3 hồ sơ thầu đã nặng 22 MB và phải tải về mỗi lần mở tab Pháp lý.
    (async () => {
      let ok = 0;
      for (const file of fileList) {
        const up = await uploadSingleFileSmart(file).catch(() => null);
        if (!up || !up.success || !up.url) {
          showToast("error", `Không thể tải lên tệp "${file.name}" lên máy chủ!`);
          continue;
        }
        const attached: AttachedFile = {
          id: `att-doc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          name: file.name,
          size:
            file.size > 1024 * 1024
              ? `${(file.size / (1024 * 1024)).toFixed(2)} MB`
              : `${Math.round(file.size / 1024)} KB`,
          type: file.type || "application/pdf",
          dataUrl: up.url,
          uploadedAt: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
          note: "Văn bản pháp luật / biểu mẫu tải lên từ máy tính"
        };
        setNewDocForm(prev => ({
          ...prev,
          attachments: [...prev.attachments, attached]
        }));
        ok++;
      }
      if (ok > 0) showToast("success", `Đã tải lên ${ok} tệp văn bản pháp luật!`);
    })();
  };

  const handleCreateDocument = (e: React.FormEvent) => {
    e.preventDefault();
    if (editing?.kind === "doc") {
      saveLegalDocuments(legalDocuments.map(d => d.id === editing.id ? {
        ...d, code: newDocForm.code, title: newDocForm.title, category: newDocForm.category,
        issuingBody: newDocForm.issuingBody, effectiveDate: newDocForm.effectiveDate, summary: newDocForm.summary,
        attachments: newDocForm.attachments, ...editStamp()
      } : d));
      closeEditor("doc");
      showToast("success", `Đã cập nhật văn bản ${newDocForm.code}.`);
      return;
    }
    const created: LegalDocument = {
      id: `DOC-${Date.now()}`,
      code: newDocForm.code,
      title: newDocForm.title,
      category: newDocForm.category,
      issuingBody: newDocForm.issuingBody || "Cơ quan quản lý",
      effectiveDate: newDocForm.effectiveDate || new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
      status: "DANG_HIEU_LUC",
      summary: newDocForm.summary || "Văn bản quy phạm pháp luật / Biểu mẫu ban hành.",
      attachments: newDocForm.attachments,
      createdBy: myName || undefined
    };
    const updated = [created, ...legalDocuments];
    saveLegalDocuments(updated);
    setIsNewDocModalOpen(false);
    setNewDocForm({
      code: "",
      title: "",
      category: "Nghị Định & Luật",
      issuingBody: "",
      effectiveDate: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
      summary: "",
      attachments: []
    });
    showToast("success", `Đã đăng tải thành công văn bản pháp luật ${created.code}!`);
  };

  const handleDeleteDocument = (id: string) => softDelete("doc", id, "văn bản pháp luật này");

  const handleTenderFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const fileList = Array.from(files);
    e.target.value = "";
    // Tệp lưu trên máy chủ (thư mục uploads), hồ sơ chỉ giữ đường dẫn. Trước đây tệp được nhúng base64 vào hồ sơ:
    // 3 hồ sơ thầu đã nặng 22 MB và phải tải về mỗi lần mở tab Pháp lý.
    (async () => {
      let ok = 0;
      for (const file of fileList) {
        const up = await uploadSingleFileSmart(file).catch(() => null);
        if (!up || !up.success || !up.url) {
          showToast("error", `Không thể tải lên tệp "${file.name}" lên máy chủ!`);
          continue;
        }
        const attached: AttachedFile = {
          id: `att-tnd-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          name: file.name,
          size:
            file.size > 1024 * 1024
              ? `${(file.size / (1024 * 1024)).toFixed(2)} MB`
              : `${Math.round(file.size / 1024)} KB`,
          type: file.type || "application/pdf",
          dataUrl: up.url,
          uploadedAt: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
          note: "Hồ sơ dự thầu tải lên"
        };
        setNewTenderForm(prev => ({
          ...prev,
          attachments: [...prev.attachments, attached]
        }));
        ok++;
      }
      if (ok > 0) showToast("success", `Đã đính kèm ${ok} tài liệu hồ sơ thầu!`);
    })();
  };

  const handleCreateTender = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTenderForm.submissionDeadline.trim()) {
      showToast("error", "Vui lòng nhập hạn nộp hồ sơ thầu.");
      return;
    }
    if (editing?.kind === "tender") {
      saveTenders(tenders.map(t => t.id === editing.id ? {
        ...t, code: newTenderForm.code, hospitalName: newTenderForm.hospitalName, packageName: newTenderForm.packageName,
        bidValue: newTenderForm.bidValue, submissionDeadline: newTenderForm.submissionDeadline,
        assignedLawyer: newTenderForm.assignedLawyer, notes: newTenderForm.notes, checklist: newTenderForm.checklist,
        attachments: newTenderForm.attachments,
        status: t.status === "CAN_BO_SUNG" ? "DANG_RA_SOAT" : t.status,
        ...editStamp()
      } : t));
      closeEditor("tender");
      showToast("success", `Đã cập nhật hồ sơ thầu ${newTenderForm.code}.`);
      return;
    }
    const created: TenderDossier = {
      id: `TENDER-${Date.now()}`,
      code: newTenderForm.code,
      hospitalName: newTenderForm.hospitalName,
      packageName: newTenderForm.packageName,
      bidValue: newTenderForm.bidValue || "Theo hồ sơ mời thầu",
      submissionDeadline: newTenderForm.submissionDeadline,
      status: "DANG_RA_SOAT",
      checklist: newTenderForm.checklist,
      notes: newTenderForm.notes || "Hồ sơ thầu khởi tạo chờ rà soát pháp chế.",
      assignedLawyer: newTenderForm.assignedLawyer,
      attachments: newTenderForm.attachments,
      createdBy: myName || undefined
    };
    const updated = [created, ...tenders];
    saveTenders(updated);
    setIsNewTenderModalOpen(false);
    setNewTenderForm({
      code: `THAU-ABT-${Date.now().toString().slice(-4)}`,
      hospitalName: "",
      packageName: "",
      bidValue: "",
      submissionDeadline: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
      assignedLawyer: legalLeadName,
      notes: "",
      checklist: {
        circulationLicense: false,
        loaAuthorization: false,
        iso13485: false,
        financialReport: false,
        gdpGspColdChain: false
      },
      attachments: []
    });
    showToast("success", `Đã khởi tạo hồ sơ thầu ${created.code} thành công!`);
  };

  const handleUpdateTenderStatus = (id: string, newStatus: TenderDossier["status"]) => {
    const updated = tenders.map(t => (t.id === id ? { ...t, status: newStatus } : t));
    saveTenders(updated);
    showToast("success", "Đã cập nhật trạng thái hồ sơ thầu.");
    setIsTenderModalOpen(false);
  };

  const handleLicenseFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const fileList = Array.from(files);
    e.target.value = "";
    // Tệp lưu trên máy chủ (thư mục uploads), hồ sơ chỉ giữ đường dẫn. Trước đây tệp được nhúng base64 vào hồ sơ:
    // 3 hồ sơ thầu đã nặng 22 MB và phải tải về mỗi lần mở tab Pháp lý.
    (async () => {
      let ok = 0;
      for (const file of fileList) {
        const up = await uploadSingleFileSmart(file).catch(() => null);
        if (!up || !up.success || !up.url) {
          showToast("error", `Không thể tải lên tệp "${file.name}" lên máy chủ!`);
          continue;
        }
        const attached: AttachedFile = {
          id: `att-lic-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          name: file.name,
          size:
            file.size > 1024 * 1024
              ? `${(file.size / (1024 * 1024)).toFixed(2)} MB`
              : `${Math.round(file.size / 1024)} KB`,
          type: file.type || "application/pdf",
          dataUrl: up.url,
          uploadedAt: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
          note: "Bản scan số lưu hành / Giấy CFS"
        };
        setNewLicenseForm(prev => ({
          ...prev,
          attachments: [...prev.attachments, attached]
        }));
        ok++;
      }
      if (ok > 0) showToast("success", `Đã tải lên ${ok} tệp giấy phép lưu hành!`);
    })();
  };

  const handleCreateLicense = (e: React.FormEvent) => {
    e.preventDefault();
    // Số lưu hành / hạn hiệu lực phải lấy từ giấy phép thật (trước đây form tự điền số và hạn giả)
    if (!newLicenseForm.licenseNumber.trim() || !newLicenseForm.expiryDate.trim()) {
      showToast("error", "Vui lòng nhập đúng Số lưu hành và Ngày hết hạn theo giấy phép của Bộ Y Tế.");
      return;
    }
    const mohUrl = String(newLicenseForm.mohUrl || "").trim();
    if (mohUrl && !/^https?:\/\//i.test(mohUrl)) {
      showToast("error", "Link hồ sơ trên cổng Bộ Y tế phải bắt đầu bằng http:// hoặc https://");
      return;
    }
    if (editing?.kind === "license") {
      saveLicenses(licenses.map(l => l.id === editing.id ? {
        ...l, licenseNumber: newLicenseForm.licenseNumber, productName: newLicenseForm.productName,
        deviceClass: newLicenseForm.deviceClass, manufacturer: newLicenseForm.manufacturer, origin: newLicenseForm.origin,
        agency: newLicenseForm.agency, issueDate: newLicenseForm.issueDate, expiryDate: newLicenseForm.expiryDate,
        notes: newLicenseForm.notes, mohUrl: mohUrl || undefined, attachments: newLicenseForm.attachments, ...editStamp()
      } : l));
      closeEditor("license");
      showToast("success", `Đã cập nhật giấy phép ${newLicenseForm.licenseNumber}.`);
      return;
    }
    const created: MedicalLicense = {
      id: `LIC-${Date.now()}`,
      licenseNumber: newLicenseForm.licenseNumber,
      productName: newLicenseForm.productName,
      deviceClass: newLicenseForm.deviceClass,
      manufacturer: newLicenseForm.manufacturer || "ABT Diagnostics",
      origin: newLicenseForm.origin || "Việt Nam",
      agency: newLicenseForm.agency,
      issueDate: newLicenseForm.issueDate,
      expiryDate: newLicenseForm.expiryDate,
      status: "CON_HAN",
      notes: newLicenseForm.notes,
      mohUrl: mohUrl || undefined,
      attachments: newLicenseForm.attachments,
      createdBy: myName || undefined
    };
    const updated = [created, ...licenses];
    saveLicenses(updated);
    setIsNewLicenseModalOpen(false);
    setNewLicenseForm({
      licenseNumber: "",
      productName: "",
      deviceClass: "Loại C",
      manufacturer: "",
      origin: "",
      agency: "Bộ Y Tế - Cục Cơ Sở Hạ Tầng & Thiết Bị Y Tế",
      issueDate: new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
      expiryDate: "",
      notes: "",
      mohUrl: "",
      attachments: []
    });
    showToast("success", `Đã đăng ký số lưu hành ${created.licenseNumber} thành công!`);
  };

  const handleCreateContract = (e: React.FormEvent) => {
    e.preventDefault();
    const nowIso = new Date().toISOString();
    const nowVN = new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const nowFullVN = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const variant = newContractForm.workflowVariant || inferVariantFromContractType(newContractForm.type, newContractForm.abtRole);
    const abtRole = newContractForm.abtRole || inferAbtRoleFromContractType(newContractForm.type);
    const autoLawyer =
      newContractForm.assignedLawyer ||
      (variant === "PURCHASE_CU_NX" ? legalAssigneesConfig.nxPurchaseLawyer : legalAssigneesConfig.vpSalesLawyer);
    const signingCoordinator =
      variant === "PURCHASE_CU_NX" ? legalAssigneesConfig.nxPurchaseLawyer : legalAssigneesConfig.vpSalesLawyer;

    if (editing?.kind === "contract") {
      const updatedList = normalizedContracts.map(c => {
        if (c.id !== editing.id) return c;
        const nextStatus = c.status === "CAN_SUA_DOI" ? "CHO_THAM_DINH" : c.status;
        const nextStageOrd = c.status === "CAN_SUA_DOI" ? 2 : (c.currentStageOrder || 2);
        const nextStages = buildContractStages({
          requester: newContractForm.requester || c.requester,
          legalAssignee: autoLawyer,
          signingCoordinator,
          activeStageOrder: nextStageOrd,
          status: nextStatus,
          existingStages: c.stages,
        });
        return {
          ...c,
          code: newContractForm.code,
          title: newContractForm.title,
          partnerName: newContractForm.partnerName || newContractForm.partnerInfo.legalName,
          type: newContractForm.type,
          workflowVariant: variant,
          abtRole,
          value: newContractForm.value || c.value,
          requester: newContractForm.requester || c.requester,
          department: newContractForm.department || c.department,
          assignedLawyer: autoLawyer,
          receivedAt: newContractForm.receivedAt || c.receivedAt || c.submitDate,
          feedbackDueDate: newContractForm.feedbackDueDate || c.feedbackDueDate,
          riskNotes: newContractForm.riskNotes,
          riskLevel: newContractForm.riskLevel,
          expiryDate: newContractForm.expiryDate,
          confidentiality: newContractForm.confidentiality,
          partnerInfo: {
            ...newContractForm.partnerInfo,
            legalName: newContractForm.partnerInfo.legalName || newContractForm.partnerName,
          },
          hardcopyArchive: {
            ...c.hardcopyArchive,
            ...newContractForm.hardcopyArchive,
          },
          attachments: newContractForm.attachments,
          status: nextStatus,
          currentStageOrder: nextStageOrd,
          stages: nextStages,
          stageHistory: [
            {
              id: `hist-edit-${Date.now()}`,
              timestamp: nowFullVN,
              actor: myName || "Người đề xuất",
              action: `Cập nhật thông tin hồ sơ hợp đồng ${newContractForm.code}`,
              fromStage: c.currentStageOrder,
              toStage: nextStageOrd,
              note: newContractForm.riskNotes,
            },
            ...(c.stageHistory || []),
          ],
          ...editStamp(),
        };
      });
      saveContracts(updatedList);
      closeEditor("contract");
      showToast("success", `Đã cập nhật yêu cầu thẩm định ${newContractForm.code}.`);
      return;
    }

    const stages = buildContractStages({
      requester: newContractForm.requester || myName || "Người đề xuất",
      legalAssignee: autoLawyer,
      signingCoordinator,
      activeStageOrder: 2,
      status: "CHO_THAM_DINH",
      baseIso: nowIso,
    });
    const stage2Due = stages.find((s) => s.stageOrder === 2)?.dueAt;
    const autoFeedbackDue =
      newContractForm.feedbackDueDate ||
      (stage2Due
        ? new Date(stage2Due).toLocaleString("vi-VN", {
            timeZone: "Asia/Ho_Chi_Minh",
            hour: "2-digit",
            minute: "2-digit",
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
          })
        : "");

    const created: LegalContract = {
      id: `HD-${Date.now()}`,
      code: newContractForm.code,
      title: newContractForm.title,
      partnerName: newContractForm.partnerName || newContractForm.partnerInfo.legalName,
      type: newContractForm.type,
      workflowVariant: variant,
      abtRole,
      value: newContractForm.value || "Đang thỏa thuận",
      requester: newContractForm.requester || myName || "Kinh Doanh",
      department: newContractForm.department || user?.department || "Kinh Doanh",
      submitDate: nowVN,
      receivedAt: newContractForm.receivedAt || nowVN,
      feedbackDueDate: autoFeedbackDue,
      status: "CHO_THAM_DINH",
      currentStageOrder: 2,
      stages,
      stageHistory: [
        {
          id: `hist-new-${Date.now()}`,
          timestamp: nowFullVN,
          actor: newContractForm.requester || myName || "Người đề xuất",
          action: `Hoàn tất Giai đoạn 1 (Yêu cầu hợp đồng) → Chuyển Giai đoạn 2 (Dự thảo hợp đồng - Kỳ vọng 48 giờ) cho ${autoLawyer}`,
          fromStage: 1,
          toStage: 2,
          note: newContractForm.riskNotes || "Gửi yêu cầu thẩm định pháp lý hợp đồng mới",
        },
      ],
      riskLevel: newContractForm.riskLevel,
      riskNotes: newContractForm.riskNotes || "Đã gửi thông tin pháp nhân & dự thảo chờ Pháp chế thẩm định (Giai đoạn 2 - SLA 48 giờ).",
      expiryDate: newContractForm.expiryDate,
      assignedLawyer: autoLawyer,
      confidentiality: newContractForm.confidentiality,
      partnerInfo: {
        ...newContractForm.partnerInfo,
        legalName: newContractForm.partnerInfo.legalName || newContractForm.partnerName,
      },
      hardcopyArchive: {
        officialContractNumber: newContractForm.hardcopyArchive.officialContractNumber || "",
        signedDate: newContractForm.hardcopyArchive.signedDate || "",
        hardcopyStatus: newContractForm.hardcopyArchive.hardcopyStatus || "CHUA_LUU_BAN_CUNG",
        cabinetLocation: newContractForm.hardcopyArchive.cabinetLocation || "",
      },
      attachments: newContractForm.attachments,
      createdBy: myName || undefined,
    };

    const updated = [created, ...normalizedContracts];
    saveContracts(updated);
    setIsNewContractModalOpen(false);
    setNewContractForm(getDefaultContractForm());

    if (autoLawyer && autoLawyer !== myName) {
      notifyActivity({
        title: `⚖️ Yêu cầu thẩm định Hợp đồng mới [${created.code}]`,
        message: `${created.requester} (${created.department}) vừa gửi yêu cầu thẩm định hợp đồng "${created.title}" với đối tác ${created.partnerName}. Đang ở Giai đoạn 2: Dự thảo hợp đồng (Phụ trách: ${autoLawyer} • Kỳ vọng 48 giờ).`,
        type: "info",
        category: "task",
        sender: { name: created.requester },
        targetEmployeeNames: [autoLawyer],
        assignee: autoLawyer,
        link: { tab: "legal", subTab: "contracts", itemId: created.code },
      });
    }

    showToast("success", `Đã gửi yêu cầu thẩm định hợp đồng ${created.code} (Phân công: ${autoLawyer})!`);
  };

  // Tạo hoặc Cập nhật Công văn gửi Khách hàng (QT-PKD-05) / Thẩm định Giấy tờ & Ủy quyền LOA (QT-NB-47)
  const handleCreateDispatch = (e: React.FormEvent) => {
    e.preventDefault();
    const nowVN = new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const nowFullVN = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    if (editing?.kind === "dispatch") {
      const updated = dispatches.map((d) =>
        d.id === editing.id
          ? {
              ...d,
              code: newDispatchForm.code,
              processType: newDispatchForm.processType,
              docKind: newDispatchForm.docKind,
              title: newDispatchForm.title,
              recipientCustomer: newDispatchForm.recipientCustomer,
              partnerTaxCode: newDispatchForm.partnerTaxCode,
              partnerAddress: newDispatchForm.partnerAddress,
              requester: newDispatchForm.requester,
              department: newDispatchForm.department,
              assignedLawyer: newDispatchForm.assignedLawyer,
              dueAt: newDispatchForm.dueAt,
              officialDispatchNumber: newDispatchForm.officialDispatchNumber,
              summary: newDispatchForm.summary,
              contentBody: newDispatchForm.contentBody,
              attachments: newDispatchForm.attachments,
              status: d.status === "CAN_BO_SUNG" ? ("DANG_XU_LY" as const) : d.status,
              history: [
                ...attachmentHistoryEntries(d.attachments, newDispatchForm.attachments, myName || "Người đề xuất", nowFullVN),
                {
                  time: nowFullVN,
                  actor: myName || "Người đề xuất",
                  action: `Cập nhật hồ sơ ${newDispatchForm.code}`,
                },
                ...(d.history || []),
              ],
            }
          : d
      );
      saveDispatches(updated);
      closeEditor("dispatch");
      showToast("success", `Đã cập nhật hồ sơ ${newDispatchForm.code}!`);
      return;
    }

    const created: OfficialDispatchOrLoaItem = {
      id: `DISP-${Date.now()}`,
      code: newDispatchForm.code,
      processType: newDispatchForm.processType,
      docKind: newDispatchForm.docKind,
      title: newDispatchForm.title,
      recipientCustomer: newDispatchForm.recipientCustomer,
      partnerTaxCode: newDispatchForm.partnerTaxCode,
      partnerAddress: newDispatchForm.partnerAddress,
      requester: newDispatchForm.requester || myName || "Kinh Doanh",
      department: newDispatchForm.department || user?.department || "Kinh Doanh",
      assignedLawyer: newDispatchForm.assignedLawyer || legalAssigneesConfig.vpSalesLawyer,
      createdAt: nowVN,
      dueAt: newDispatchForm.dueAt || nowVN,
      currentStep: 2,
      status: "DANG_XU_LY",
      officialDispatchNumber: newDispatchForm.officialDispatchNumber,
      summary: newDispatchForm.summary,
      contentBody: newDispatchForm.contentBody,
      attachments: newDispatchForm.attachments,
      history: [
        ...attachmentHistoryEntries([], newDispatchForm.attachments, myName || newDispatchForm.requester || "Người đề xuất", nowFullVN),
        {
          time: nowFullVN,
          actor: newDispatchForm.requester || myName || "Người đề xuất",
          action: "Bước 1: Gửi yêu cầu thẩm định → Chuyển Bước 2: Pháp chế thẩm định & rà soát pháp lý",
          note: newDispatchForm.summary,
        },
      ],
    };
    const updated = [created, ...dispatches];
    saveDispatches(updated);
    setIsNewDispatchModalOpen(false);
    setNewDispatchForm(getDefaultDispatchForm());

    if (created.assignedLawyer && created.assignedLawyer !== myName) {
      notifyActivity({
        title: `📨 Yêu cầu thẩm định ${created.docKind} [${created.code}]`,
        message: `${created.requester} (${created.department}) vừa gửi yêu cầu thẩm định "${created.title}" gửi tới ${created.recipientCustomer}. Phụ trách Pháp chế: ${created.assignedLawyer}.`,
        type: "info",
        category: "task",
        sender: { name: created.requester },
        targetEmployeeNames: [created.assignedLawyer],
        assignee: created.assignedLawyer,
        link: { tab: "legal", subTab: "dispatches", itemId: created.code },
      });
    }

    showToast("success", `Đã gửi yêu cầu thẩm định ${created.docKind} [${created.code}]!`);
  };

  // ===== Tệp đính kèm yêu cầu thẩm định công văn / giấy tờ pháp lý (QT-PKD-05 / QT-NB-47) =====
  // Dùng chung cơ chế tải tệp /api/upload (tự chia mảnh tệp lớn); hồ sơ chỉ lưu đường dẫn tệp, không nhúng base64.
  const DISPATCH_ATTACH_ACCEPT = ".pdf,.doc,.docx,.png,.jpg,.jpeg,.webp,.heic,.heif,.tif,.tiff,.bmp,.gif";
  const DISPATCH_ATTACH_EXT = /\.(pdf|docx?|png|jpe?g|webp|hei[cf]|tiff?|bmp|gif)$/i;

  const uploadDispatchFiles = async (files: FileList | null, where: "form" | "detail"): Promise<AttachedFile[]> => {
    const list = Array.from(files || []);
    if (list.length === 0) return [];
    setDispatchUploading(where);
    const out: AttachedFile[] = [];
    try {
      for (const file of list) {
        if (!DISPATCH_ATTACH_EXT.test(file.name)) {
          showToast("error", `Tệp "${file.name}" không đúng định dạng. Chỉ nhận PDF, Word (.doc, .docx) hoặc ảnh.`);
          continue;
        }
        const up = await uploadSingleFileSmart(file).catch(() => null);
        if (!up || !up.success || !up.url) {
          showToast("error", up?.error || `Không thể tải lên tệp "${file.name}" lên máy chủ!`);
          continue;
        }
        out.push({
          id: `att-disp-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          name: file.name,
          size:
            file.size > 1024 * 1024
              ? `${(file.size / (1024 * 1024)).toFixed(2)} MB`
              : `${Math.max(1, Math.round(file.size / 1024))} KB`,
          type: up.type || file.type || "application/octet-stream",
          dataUrl: up.url,
          uploadedAt: new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
          uploadedBy: myName || undefined,
        });
      }
    } finally {
      setDispatchUploading(null);
    }
    return out;
  };

  const handleDispatchFormFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const added = await uploadDispatchFiles(input.files, "form");
    input.value = "";
    if (added.length === 0) return;
    setNewDispatchForm((prev) => ({ ...prev, attachments: [...(prev.attachments || []), ...added] }));
    showToast("success", `Đã tải lên ${added.length} tệp đính kèm.`);
  };

  /** Dòng nhật ký hồ sơ khi danh sách tệp đính kèm thay đổi (thêm / gỡ). */
  const attachmentHistoryEntries = (
    before: AttachedFile[] | undefined,
    after: AttachedFile[] | undefined,
    actor: string,
    time: string
  ): NonNullable<OfficialDispatchOrLoaItem["history"]> => {
    const beforeIds = new Set((before || []).map((f) => f.id));
    const afterIds = new Set((after || []).map((f) => f.id));
    const added = (after || []).filter((f) => !beforeIds.has(f.id));
    const removed = (before || []).filter((f) => !afterIds.has(f.id));
    const entries: NonNullable<OfficialDispatchOrLoaItem["history"]> = [];
    if (added.length) entries.push({ time, actor, action: `Đính kèm ${added.length} tệp`, note: added.map((f) => f.name).join(", ") });
    if (removed.length) entries.push({ time, actor, action: `Gỡ ${removed.length} tệp đính kèm`, note: removed.map((f) => f.name).join(", ") });
    return entries;
  };

  // Thêm / gỡ tệp ngay trong cửa sổ thẩm định: người đề xuất (khi hồ sơ chưa ban hành) và Pháp chế
  const canEditDispatchFiles = (item: OfficialDispatchOrLoaItem) => canModify(item, item.status !== "DA_BAN_HANH");

  const saveDispatchAttachments = (item: OfficialDispatchOrLoaItem, nextAttachments: AttachedFile[]) => {
    const nowFullVN = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const entries = attachmentHistoryEntries(item.attachments, nextAttachments, myName || "Người dùng", nowFullVN);
    if (entries.length === 0) return;
    const updated: OfficialDispatchOrLoaItem = {
      ...item,
      attachments: nextAttachments,
      history: [...entries, ...(item.history || [])],
    };
    saveDispatches(dispatches.map((d) => (d.id === item.id ? updated : d)));
    setSelectedDispatch(updated);
  };

  const handleDetailDispatchFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const item = selectedDispatch;
    if (!item || !canEditDispatchFiles(item)) {
      input.value = "";
      return;
    }
    const added = await uploadDispatchFiles(input.files, "detail");
    input.value = "";
    if (added.length === 0) return;
    // Lấy bản mới nhất trong danh sách (có thể vừa được cập nhật trong lúc tải tệp)
    const latest = dispatches.find((d) => d.id === item.id) || item;
    saveDispatchAttachments(latest, [...(latest.attachments || []), ...added]);
    showToast("success", `Đã đính kèm ${added.length} tệp vào hồ sơ ${item.code}.`);
  };

  const handleRemoveDispatchFile = (item: OfficialDispatchOrLoaItem, file: AttachedFile) => {
    if (!canEditDispatchFiles(item)) return;
    if (!window.confirm(`Gỡ tệp "${file.name}" khỏi hồ sơ ${item.code}?`)) return;
    saveDispatchAttachments(item, (item.attachments || []).filter((f) => f.id !== file.id));
    showToast("success", `Đã gỡ tệp "${file.name}".`);
  };

  const renderDispatchFileRow = (file: AttachedFile, onRemove?: () => void) => {
    const url = file.dataUrl || "";
    const ext = (file.name.split(".").pop() || "").toUpperCase().slice(0, 4) || "TỆP";
    return (
      <div
        key={file.id}
        className="flex items-center justify-between gap-2 p-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs"
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-9 h-7 rounded bg-teal-100 dark:bg-teal-950 text-teal-700 dark:text-teal-300 font-bold text-[10px] flex items-center justify-center shrink-0">
            {ext}
          </div>
          <div className="min-w-0">
            <div className="font-bold text-slate-800 dark:text-slate-200 truncate text-[11px]" title={file.name}>
              {file.name}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
              {file.size}
              {file.uploadedBy ? ` • ${file.uploadedBy}` : ""}
              {file.uploadedAt ? ` • ${file.uploadedAt}` : ""}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {url && (
            <>
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="p-1.5 rounded-lg text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/50"
                title={`Xem: ${file.name}`}
                aria-label={`Xem ${file.name}`}
              >
                <Eye className="w-3.5 h-3.5" />
              </a>
              <a
                href={url}
                download={file.name}
                className="p-1.5 rounded-lg text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50"
                title={`Tải về: ${file.name}`}
                aria-label={`Tải về ${file.name}`}
              >
                <Download className="w-3.5 h-3.5" />
              </a>
            </>
          )}
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg cursor-pointer"
              title={`Gỡ tệp ${file.name}`}
              aria-label={`Gỡ tệp ${file.name}`}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    );
  };

  const handleAdvanceDispatchStep = (
    item: OfficialDispatchOrLoaItem,
    nextStep: 1 | 2 | 3 | 4,
    nextStatus: OfficialDispatchOrLoaItem["status"],
    actionLabel: string
  ) => {
    const nowFullVN = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const nowVN = new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const note = dispatchDecisionNote.trim();
    const updated: OfficialDispatchOrLoaItem = {
      ...item,
      currentStep: nextStep,
      status: nextStatus,
      issuedDate: nextStatus === "DA_BAN_HANH" ? item.issuedDate || nowVN : item.issuedDate,
      officialDispatchNumber:
        nextStatus === "DA_BAN_HANH" && !item.officialDispatchNumber
          ? `${item.code}/CV-ABT`
          : item.officialDispatchNumber,
      legalReviewNote: note || item.legalReviewNote,
      history: [
        {
          time: nowFullVN,
          actor: myName || "Pháp chế",
          action: actionLabel,
          note: note || undefined,
        },
        ...(item.history || []),
      ],
    };
    const nextList = dispatches.map((d) => (d.id === item.id ? updated : d));
    saveDispatches(nextList);
    setSelectedDispatch(updated);
    setDispatchDecisionNote("");
    showToast("success", `Đã cập nhật: ${actionLabel}`);
  };

  return (
    <div className="space-y-6 animate-fadeIn pb-12">
      {/* Toast Notification */}
      {notification && (
        <div
          className={`fixed top-4 right-4 z-50 px-4 py-3 rounded-2xl shadow-xl border flex items-center gap-3 text-xs font-bold ${
            notification.type === "success"
              ? "bg-emerald-50 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700"
              : "bg-rose-50 dark:bg-rose-950 text-rose-800 dark:text-rose-200 border-rose-300 dark:border-rose-700"
          }`}
        >
          {notification.type === "success" ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <AlertCircle className="w-4 h-4 text-rose-600" />}
          <span>{notification.text}</span>
        </div>
      )}

      {/* Module Header - Standardized Compact Layout */}
      <div className="bg-gradient-to-r from-emerald-50 via-teal-50/50 to-slate-50 dark:from-emerald-950 dark:via-slate-900 dark:to-slate-900 text-slate-900 dark:text-white rounded-2xl p-4 sm:p-5 shadow-xs border border-emerald-200 dark:border-emerald-800/40 relative overflow-hidden">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Scale className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <h1 className="text-lg sm:text-xl font-black tracking-tight text-slate-900 dark:text-white uppercase">
                BỘ PHẬN PHÁP CHẾ &amp; TUÂN THỦ (LEGAL)
              </h1>
              <span className="hidden sm:inline-block font-mono text-[10px] font-black px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/30 uppercase">
                LEGAL &amp; COMPLIANCE
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 max-w-3xl">
              Thẩm định pháp lý hợp đồng mua bán thiết bị y tế &amp; sinh phẩm IVD, rà soát hồ sơ mời thầu bệnh viện và kiểm soát số lưu hành Bộ Y Tế.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
            <div
              onClick={() => isLegalStaffOrManager && setIsConfigAssigneeModalOpen(true)}
              className={`px-3 py-1.5 rounded-xl bg-white/80 dark:bg-white/10 border border-emerald-200 dark:border-white/10 text-left shadow-2xs ${
                isLegalStaffOrManager ? "cursor-pointer hover:border-emerald-400" : ""
              }`}
              title="Nhấn để phân công đầu mối Pháp chế Văn phòng (Bán hàng) & Pháp chế Nhà xưởng (Mua hàng)"
            >
              <div className="text-[10px] text-slate-500 dark:text-slate-400 font-bold uppercase flex items-center justify-between gap-2">
                <span>Phụ trách Pháp chế (VP &amp; NX)</span>
                {isLegalStaffOrManager && <span className="text-[9px] text-emerald-600 dark:text-emerald-400 underline">Phân công</span>}
              </div>
              <div className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300 flex flex-wrap items-center gap-2 mt-0.5">
                <span className="inline-flex items-center gap-1">
                  <User className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                  <span>VP (Bán): <strong>{legalAssigneesConfig.vpSalesLawyer}</strong></span>
                </span>
                <span className="text-slate-300 dark:text-slate-600">|</span>
                <span className="inline-flex items-center gap-1 text-teal-800 dark:text-teal-300">
                  <span>NX (Mua): <strong>{legalAssigneesConfig.nxPurchaseLawyer}</strong></span>
                </span>
              </div>
            </div>

            <button
              onClick={() => setIsNewContractModalOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold rounded-xl text-xs shadow-sm shadow-emerald-600/20 transition-all cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Yêu Cầu Thẩm Định Hợp Đồng</span>
            </button>
          </div>
        </div>

        {/* Top KPI Summary Cards - Computed 100% from Live Data */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-4 pt-4 border-t border-emerald-200 dark:border-emerald-800/40">
          <div className="bg-white/80 dark:bg-white/5 rounded-xl p-3 border border-emerald-100 dark:border-white/5 shadow-2xs">
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">Tổng Hợp Đồng &amp; Bản Cứng</div>
            <div className="text-lg font-black text-slate-900 dark:text-white mt-0.5">{liveLegalKpis.total} hợp đồng</div>
            <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-medium">
              Đã lưu bản cứng: <strong>{liveLegalKpis.hardcopyArchived}</strong> • Chờ nộp bản cứng: <strong>{liveLegalKpis.hardcopyPending}</strong>
            </div>
          </div>

          <div className="bg-white/80 dark:bg-white/5 rounded-xl p-3 border border-emerald-100 dark:border-white/5 shadow-2xs">
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">Đang Ở Bước Pháp Chế (GĐ 2 &amp; 4)</div>
            <div className="text-lg font-black text-amber-700 dark:text-amber-400 mt-0.5">
              {liveLegalKpis.waitingLegal} hồ sơ chờ xử lý
            </div>
            <div className="text-[10px] text-amber-700/90 dark:text-amber-400/80 font-medium">
              SLA kỳ vọng: GĐ2 (48h) • GĐ4 (24h) • Sắp đến hạn: <strong>{liveLegalKpis.dueSoonCount}</strong>
            </div>
          </div>

          <div className="bg-white/80 dark:bg-white/5 rounded-xl p-3 border border-emerald-100 dark:border-white/5 shadow-2xs">
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">Số Lưu Hành &amp; Công Văn / LOA</div>
            <div className="text-lg font-black text-emerald-700 dark:text-emerald-400 mt-0.5">
              {licenses.length} số lưu hành • {dispatches.length} CV/LOA
            </div>
            <div className="text-[10px] text-slate-600 dark:text-slate-300 font-medium">QT-NB-47 &amp; QT-PKD-05 • NĐ 98/2021/NĐ-CP</div>
          </div>

          <div className="bg-white/80 dark:bg-white/5 rounded-xl p-3 border border-emerald-100 dark:border-white/5 shadow-2xs">
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">Tỷ Lệ Đúng Hạn SLA Thực Tế</div>
            <div className={`text-lg font-black mt-0.5 ${liveLegalKpis.overdueCount > 0 ? "text-rose-600 dark:text-rose-400" : "text-teal-700 dark:text-cyan-400"}`}>
              {liveLegalKpis.slaComplianceRate}% Đúng Hạn
            </div>
            <div className="text-[10px] font-medium">
              {liveLegalKpis.overdueCount > 0 ? (
                <span className="text-rose-600 dark:text-rose-400 font-bold">
                  🚨 Có {liveLegalKpis.overdueCount} hồ sơ đang quá hạn SLA!
                </span>
              ) : (
                <span className="text-teal-700/90 dark:text-cyan-300">
                  100% hồ sơ trong hạn SLA quy trình 5 bước
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Navigation Sub-Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 bg-white dark:bg-slate-900 p-1.5 rounded-xl border border-slate-200 dark:border-slate-800 shadow-2xs">
        <button
          onClick={() => setActiveTab("contracts")}
          className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
            activeTab === "contracts"
              ? "bg-emerald-600 text-white shadow-xs shadow-emerald-600/20"
              : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <FileText className="w-3.5 h-3.5 shrink-0" />
          <span>1. Thẩm Định &amp; Ban Hành Hợp Đồng 5 Bước ({filteredContracts.length})</span>
        </button>

        <button
          onClick={() => setActiveTab("dispatches")}
          className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
            activeTab === "dispatches"
              ? "bg-emerald-600 text-white shadow-xs shadow-emerald-600/20"
              : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <FileCheck className="w-3.5 h-3.5 shrink-0" />
          <span>2. Công Văn Khách Hàng &amp; Giấy Tờ Pháp Lý / LOA ({dispatches.length})</span>
        </button>

        <button
          onClick={() => setActiveTab("tenders")}
          className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
            activeTab === "tenders"
              ? "bg-emerald-600 text-white shadow-xs shadow-emerald-600/20"
              : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <Briefcase className="w-3.5 h-3.5 shrink-0" />
          <span>3. Hồ Sơ Pháp Lý Đấu Thầu Y Tế ({tenders.length})</span>
        </button>

        <button
          onClick={() => setActiveTab("licenses")}
          className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
            activeTab === "licenses"
              ? "bg-emerald-600 text-white shadow-xs shadow-emerald-600/20"
              : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <Award className="w-3.5 h-3.5 shrink-0" />
          <span>4. Giấy Phép Lưu Hành &amp; Công Bố IVD ({licenses.length})</span>
        </button>

        <button
          onClick={() => setActiveTab("compliance")}
          className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
            activeTab === "compliance"
              ? "bg-emerald-600 text-white shadow-xs shadow-emerald-600/20"
              : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <ShieldCheck className="w-4 h-4" />
          <span>5. Quy Chuẩn Tuân Thủ &amp; Biểu Mẫu Chuẩn</span>
        </button>
      </div>

      {/* 🔗 LIVE FACTORY TECHNICAL & QUALITY BRIDGE (ISO 13485 • DHF/DMR • COA • SOP) */}
      <div className="bg-gradient-to-r from-emerald-950/90 via-teal-950/90 to-slate-900 rounded-2xl border border-emerald-800/60 p-4 text-white shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wide text-emerald-300">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>Liên Thông Hồ Sơ Kỹ Thuật &amp; Chất Lượng Nhà Máy (ISO 13485 • DHF/DMR • COA)</span>
            </div>
            <p className="text-[11px] text-slate-300 mt-0.5">
              Dữ liệu thời gian thực từ Khối Kỹ Thuật phục vụ đăng ký Số lưu hành Bộ Y Tế, thẩm định Hợp đồng và chuẩn bị Hồ sơ Đấu thầu Y tế.
            </p>
          </div>
          <div className="flex items-center flex-wrap gap-2">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent("tbr-navigate", { detail: { tab: "factory-rd" } }))}
              className="px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-sky-200 text-[11px] font-bold cursor-pointer transition-colors"
            >
              🧬 Đề tài &amp; Hồ sơ DHF R&D ({factoryBridge.dhf_projects.length}) ↗
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent("tbr-navigate", { detail: { tab: "factory-kit" } }))}
              className="px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/30 text-emerald-200 text-[11px] font-bold cursor-pointer transition-colors"
            >
              🧪 Sản phẩm Kit &amp; COA ({factoryBridge.products.length} SP • {factoryBridge.coas.length} COA) ↗
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent("tbr-navigate", { detail: { tab: "factory-device" } }))}
              className="px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/30 text-amber-200 text-[11px] font-bold cursor-pointer transition-colors"
            >
              ⚙️ Hồ sơ Thiết bị DMR ({factoryBridge.dmr_revisions.length}) ↗
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent("tbr-navigate", { detail: { tab: "factory-qa" } }))}
              className="px-3 py-1.5 rounded-xl bg-teal-500/15 hover:bg-teal-500/25 border border-teal-400/30 text-teal-200 text-[11px] font-bold cursor-pointer transition-colors"
            >
              🛡️ Tài liệu SOP ISO 13485 ({factoryBridge.controlled_docs.length}) ↗
            </button>
          </div>
        </div>
      </div>

      {/* TAB 1: CONTRACTS (QT-NB-46 5-STAGE WORKFLOW) */}
      {activeTab === "contracts" && (
        <div className="space-y-4">
          {/* Visual 5-Stage Process Banner (QT-NB-46) */}
          <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-emerald-200 dark:border-emerald-900/60 shadow-2xs space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-mono text-[10px] font-black">
                  QT-NB-46
                </span>
                <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white uppercase">
                  Quy Trình Thẩm Định &amp; Ban Hành Hợp Đồng 5 Giai Đoạn Chuẩn Hóa
                </h3>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <input
                  ref={excelImportInputRef}
                  type="file"
                  accept=".csv,.txt"
                  onChange={handleImportContractsFromCsv}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => excelImportInputRef.current?.click()}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                  title="Nhập lịch sử job hợp đồng từ Base hoặc file Google Sheet (.CSV)"
                >
                  <Upload className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Nhập Lịch Sử Base / Sheet (.CSV)</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportContractsExcel}
                  className="px-2.5 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                  title="Xuất toàn bộ Sổ Hợp Đồng, Số HĐ chính thức & Trạng thái lưu bản cứng ra Excel"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Xuất Sổ Hợp Đồng &amp; Bản Cứng (Excel)</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              {QT_NB_46_STAGE_DEFS.map((st) => {
                const countInStage = normalizedContracts.filter(
                  (c) => (c.currentStageOrder || 2) === st.stageOrder && c.status !== "DA_THONG_QUA" && c.status !== "THAT_BAI"
                ).length;
                const isSelected = stageFilter === String(st.stageOrder);
                return (
                  <button
                    key={st.stageOrder}
                    type="button"
                    onClick={() => setStageFilter(isSelected ? "all" : String(st.stageOrder))}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected
                        ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
                        : "bg-slate-50/80 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 hover:border-emerald-400"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className={`text-[11px] font-black ${isSelected ? "text-white" : "text-slate-900 dark:text-white"}`}>
                        {st.stageName}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                          isSelected
                            ? "bg-white text-emerald-700"
                            : countInStage > 0
                            ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                            : "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {countInStage}
                      </span>
                    </div>
                    <div className={`text-[10px] mt-1 font-medium ${isSelected ? "text-emerald-100" : "text-slate-500 dark:text-slate-400"}`}>
                      Kỳ vọng: <strong>{st.expectedHours} giờ</strong> •{" "}
                      {st.ownerType === "REQUESTER"
                        ? "Người đề xuất"
                        : st.ownerType === "LEGAL"
                        ? "Pháp chế"
                        : "VP: Thương / NX: Băng"}
                    </div>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setStageFilter(stageFilter === "6" ? "all" : "6")}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  stageFilter === "6"
                    ? "bg-emerald-700 text-white border-emerald-700 shadow-sm"
                    : "bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 hover:border-emerald-400"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className={`text-[11px] font-black ${stageFilter === "6" ? "text-white" : "text-emerald-900 dark:text-emerald-300"}`}>
                    ✓ Hoàn thành (5/5)
                  </span>
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-200 dark:bg-emerald-900 text-emerald-900 dark:text-emerald-200">
                    {normalizedContracts.filter((c) => c.currentStageOrder === 6 || c.status === "DA_THONG_QUA").length}
                  </span>
                </div>
                <div className={`text-[10px] mt-1 font-medium ${stageFilter === "6" ? "text-emerald-100" : "text-emerald-700 dark:text-emerald-400"}`}>
                  Đã ký &amp; theo dõi bản cứng
                </div>
              </button>
            </div>
          </div>

          {/* Filters Bar */}
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-2.5 bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm theo mã job, số HĐ chính thức, tên đối tác, MST, nội dung, người đề xuất..."
                className="w-full pl-9 pr-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={variantFilter}
                onChange={(e) => setVariantFilter(e.target.value as any)}
                className="px-2.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white font-semibold"
              >
                <option value="all">-- Tất cả biến thể (Bán / Mua) --</option>
                <option value="SALES_VP">1. Bán hàng (VP - {legalAssigneesConfig.vpSalesLawyer})</option>
                <option value="PURCHASE_KD_VP">2. Mua hàng Kinh doanh (VP - {legalAssigneesConfig.vpSalesLawyer})</option>
                <option value="PURCHASE_CU_NX">3. Mua hàng Cung ứng / SX (NX - {legalAssigneesConfig.nxPurchaseLawyer})</option>
              </select>

              <select
                value={stageFilter}
                onChange={(e) => setStageFilter(e.target.value)}
                className="px-2.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white font-semibold"
              >
                <option value="all">-- Tất cả giai đoạn &amp; SLA --</option>
                <option value="1">GĐ 1: Yêu cầu hợp đồng (2h)</option>
                <option value="2">GĐ 2: Dự thảo hợp đồng - Pháp chế (48h)</option>
                <option value="3">GĐ 3: Thống nhất với đối tác (168h)</option>
                <option value="4">GĐ 4: Xác nhận cuối của Pháp chế (24h)</option>
                <option value="5">GĐ 5: Trình ký hợp đồng (168h)</option>
                <option value="6">✓ Đã hoàn thành ký kết</option>
                <option value="OVERDUE">🚨 Đang quá hạn SLA</option>
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-2.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
              >
                <option value="all">-- Trạng thái --</option>
                <option value="CHO_THAM_DINH">Chờ Pháp chế xử lý</option>
                <option value="DANG_RA_SOAT">Đang thương lượng / Trình ký</option>
                <option value="CAN_SUA_DOI">Cần sửa đổi điều khoản</option>
                <option value="DA_THONG_QUA">Hoàn thành</option>
                <option value="TAM_DUNG">⏸ Tạm dừng</option>
                <option value="THAT_BAI">✕ Thất bại / Đã hủy</option>
              </select>

              <select
                value={hardcopyFilter}
                onChange={(e) => setHardcopyFilter(e.target.value)}
                className="px-2.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
              >
                <option value="all">-- Bản cứng --</option>
                <option value="CHUA_LUU_BAN_CUNG">⏳ Chưa nộp bản cứng</option>
                <option value="DA_BAN_GIAO_PHAP_CHE">📥 Đã bàn giao Pháp chế</option>
                <option value="DA_LUU_KHO_HO_SO">🗄️ Đã lưu kho hồ sơ</option>
              </select>

              <button
                onClick={() => setIsNewContractModalOpen(true)}
                className="flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Tạo Yêu Cầu Hợp Đồng
              </button>
            </div>
          </div>

          {/* Contracts Table */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 font-bold border-b border-slate-200 dark:border-slate-800">
                    <th className="py-3 px-3">Mã Job / Số HĐ</th>
                    <th className="py-3 px-3">Tên Hợp Đồng &amp; Luồng</th>
                    <th className="py-3 px-3">Pháp Nhân Đối Tác</th>
                    <th className="py-3 px-3">Tiến Trình 5 Bước (QT-NB-46)</th>
                    <th className="py-3 px-3">Người Phụ Trách &amp; Hạn SLA</th>
                    <th className="py-3 px-3 text-center">Bản Cứng</th>
                    <th className="py-3 px-3 text-right">Thao Tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredContracts.map((c) => {
                    const sla = evaluateContractSla(c);
                    const curOrd = c.currentStageOrder || 2;
                    const hc = c.hardcopyArchive?.hardcopyStatus || "CHUA_LUU_BAN_CUNG";
                    const variantBadge =
                      c.workflowVariant === "PURCHASE_CU_NX"
                        ? { label: "Mua hàng Cung ứng (NX)", cls: "bg-teal-100 text-teal-800 dark:bg-teal-950/70 dark:text-teal-300" }
                        : c.workflowVariant === "PURCHASE_KD_VP"
                        ? { label: "Mua hàng KD (VP)", cls: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300" }
                        : { label: "Bán hàng (VP)", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300" };

                    return (
                      <tr
                        key={c.id}
                        className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors ${
                          sla.state === "OVERDUE" ? "bg-rose-50/40 dark:bg-rose-950/20" : ""
                        }`}
                      >
                        <td className="py-3 px-3 align-top">
                          <div className="font-mono font-bold text-slate-900 dark:text-white">{c.code}</div>
                          {c.hardcopyArchive?.officialContractNumber && (
                            <div className="font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                              Số HĐ: {c.hardcopyArchive.officialContractNumber}
                            </div>
                          )}
                          <div className="mt-1 flex items-center gap-1 flex-wrap">
                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${variantBadge.cls}`}>
                              {variantBadge.label}
                            </span>
                            {c.confidentiality === "STRICT_CONFIDENTIAL" && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                                🔒 Mật
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-3 align-top max-w-xs">
                          <div className="font-bold text-slate-900 dark:text-white leading-snug">{c.title}</div>
                          <div className="text-[10px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-semibold text-slate-700 dark:text-slate-300">
                              {c.type}
                            </span>
                            <span>•</span>
                            <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{c.value}</span>
                          </div>
                          <div className="text-[10px] text-slate-400 mt-0.5">
                            Đề xuất: <strong className="text-slate-600 dark:text-slate-300">{c.requester}</strong> ({c.department}) • Nhận: {c.receivedAt || c.submitDate}
                          </div>
                          {c.attachments && c.attachments.length > 0 && (
                            <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-300 text-[10px] font-semibold border border-blue-200 dark:border-blue-900">
                                <Paperclip className="w-2.5 h-2.5" />
                                {c.attachments.length} tệp dự thảo
                              </span>
                              {c.attachments[0]?.dataUrl && (
                                <a
                                  href={c.attachments[0].dataUrl}
                                  download={c.attachments[0].name}
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold border border-emerald-200 dark:border-emerald-800"
                                  title={`Tải ngay: ${c.attachments[0].name}`}
                                >
                                  <Download className="w-2.5 h-2.5" /> Tải file
                                </a>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 align-top">
                          <div className="font-bold text-slate-800 dark:text-slate-200">{c.partnerInfo?.legalName || c.partnerName}</div>
                          {c.partnerInfo?.taxCode && (
                            <div className="text-[10px] font-mono text-slate-500">MST: {c.partnerInfo.taxCode}</div>
                          )}
                          {c.partnerInfo?.representativeName && (
                            <div className="text-[10px] text-slate-500">
                              ĐD: {c.partnerInfo.representativeName} ({c.partnerInfo.representativeTitle || "Đại diện"})
                            </div>
                          )}
                          <div className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                            ABT là: {c.abtRole === "BEN_MUA" ? "Bên Mua" : c.abtRole === "BEN_CHO_MUON" ? "Bên Cho mượn" : c.abtRole === "BEN_THUE_GIA_CONG" ? "Bên Thuê gia công" : "Bên Bán"}
                          </div>
                        </td>

                        <td className="py-3 px-3 align-top min-w-[210px]">
                          <div className="flex items-center gap-1 mb-1">
                            {[1, 2, 3, 4, 5].map((stepNo) => {
                              const isDone = curOrd === 6 || c.status === "DA_THONG_QUA" || stepNo < curOrd;
                              const isCurrent = curOrd !== 6 && c.status !== "DA_THONG_QUA" && stepNo === curOrd;
                              return (
                                <div
                                  key={stepNo}
                                  className={`h-2 flex-1 rounded-full transition-all ${
                                    isDone
                                      ? "bg-emerald-500"
                                      : isCurrent
                                      ? c.status === "THAT_BAI"
                                        ? "bg-rose-600"
                                        : c.status === "TAM_DUNG"
                                        ? "bg-amber-500"
                                        : sla.state === "OVERDUE"
                                        ? "bg-rose-500 animate-pulse"
                                        : "bg-blue-600"
                                      : "bg-slate-200 dark:bg-slate-700"
                                  }`}
                                  title={QT_NB_46_STAGE_DEFS[stepNo - 1]?.stageName}
                                />
                              );
                            })}
                          </div>
                          <div className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                            {sla.activeStageName}
                          </div>
                          {c.pauseOrFailReason && (
                            <div className="text-[10px] text-rose-600 dark:text-rose-400 font-semibold mt-0.5 line-clamp-1">
                              Lý do: {c.pauseOrFailReason}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 align-top">
                          <div className="text-[11px] font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1">
                            <User className="w-3 h-3 text-emerald-600 shrink-0" />
                            <span>{sla.activeAssignee}</span>
                          </div>
                          <div className="text-[10px] text-slate-400">
                            Pháp chế: {c.assignedLawyer}
                          </div>
                          <div className="mt-1">
                            <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold border ${sla.badgeCls}`}>
                              {sla.label}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-3 align-top text-center">
                          <span
                            className={`inline-block px-2 py-0.5 rounded-lg text-[10px] font-bold border ${
                              hc === "DA_LUU_KHO_HO_SO"
                                ? "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-300"
                                : hc === "DA_BAN_GIAO_PHAP_CHE"
                                ? "bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-950 dark:text-blue-300"
                                : "bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400"
                            }`}
                          >
                            {hc === "DA_LUU_KHO_HO_SO"
                              ? "🗄️ Đã lưu tủ"
                              : hc === "DA_BAN_GIAO_PHAP_CHE"
                              ? "📥 Đã nộp bản cứng"
                              : "⏳ Chưa nộp"}
                          </span>
                          {c.hardcopyArchive?.cabinetLocation && (
                            <div className="text-[9px] text-slate-400 mt-0.5">{c.hardcopyArchive.cabinetLocation}</div>
                          )}
                        </td>

                        <td className="py-3 px-3 align-top text-right">
                          <div className="flex items-center justify-end gap-1.5 flex-wrap">
                            <button
                              onClick={() => {
                                recordContractAccess(c, "Mở trình đọc & soạn thảo hợp đồng");
                                handleOpenViewer(c, c.attachments?.[0]?.id || "standard_contract");
                              }}
                              className="flex items-center gap-1 px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-900/60 rounded-lg text-[11px] font-bold transition-all cursor-pointer border border-blue-200 dark:border-blue-800"
                              title="Xem trực tiếp, chỉnh sửa nội dung hoặc tải file Word/PDF"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Xem / Tải</span>
                            </button>
                            <button
                              onClick={() => {
                                recordContractAccess(c, "Mở điều phối 5 giai đoạn hợp đồng");
                                setSelectedContract(c);
                                setShowPauseFailPrompt(null);
                                setIsContractModalOpen(true);
                              }}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[11px] font-bold transition-all cursor-pointer shadow-2xs"
                            >
                              Xử Lý GĐ ({curOrd === 6 ? "5/5" : `${curOrd}/5`})
                            </button>
                            {canModify(c, c.status !== "DA_THONG_QUA") && (
                              <>
                                <button onClick={() => openEditContract(c)} className="px-2 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer bg-sky-50 text-sky-700 hover:bg-sky-100 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-900/60 border border-sky-200 dark:border-sky-800" title="Sửa thông tin pháp nhân & hợp đồng">
                                  Sửa
                                </button>
                                <button onClick={() => softDelete("contract", c.id, `hợp đồng ${c.code}`)} className="p-1.5 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-slate-400 hover:text-rose-600 rounded-lg transition-colors cursor-pointer" title="Xóa yêu cầu">
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2 (NEW): CÔNG VĂN GỬI KHÁCH HÀNG (QT-PKD-05) & THẨM ĐỊNH GIẤY TỜ PHÁP LÝ / LOA (QT-NB-47) */}
      {activeTab === "dispatches" && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-300 font-mono text-[10px] font-black">
                  QT-NB-47 &amp; QT-PKD-05
                </span>
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Thẩm Định Công Văn Gửi Khách Hàng, Giấy Ủy Quyền (LOA) &amp; Giấy Phép Bán Hàng
                </h3>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Quy trình 4 bước: (1) Bộ phận gửi yêu cầu → (2) Pháp chế thẩm định / soạn thảo → (3) Trình Ban Giám Đốc ký &amp; đóng dấu → (4) Cấp số &amp; Phát hành cho Khách hàng.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setNewDispatchForm(getDefaultDispatchForm());
                setIsNewDispatchModalOpen(true);
              }}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+ Tạo Yêu Cầu Công Văn / Giấy Ủy Quyền (LOA)</span>
            </button>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3 rounded-2xl border border-slate-200 dark:border-slate-800">
            <div className="relative flex-1 w-full">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={dispatchSearchQuery}
                onChange={(e) => setDispatchSearchQuery(e.target.value)}
                placeholder="Tìm theo mã, số công văn/LOA, tên bệnh viện/khách hàng, người đề xuất..."
                className="w-full pl-9 pr-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
              />
            </div>
            <select
              value={dispatchTypeFilter}
              onChange={(e) => setDispatchTypeFilter(e.target.value)}
              className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white font-semibold"
            >
              <option value="all">-- Tất cả quy trình (QT-NB-47 &amp; QT-PKD-05) --</option>
              <option value="QT_PKD_05_CONG_VAN_KHACH_HANG">QT-PKD-05: Thông báo &amp; Công văn gửi Khách hàng</option>
              <option value="QT_NB_47_GIAY_TO_PHAP_LY">QT-NB-47: Thẩm định Giấy phép bán hàng &amp; Giấy ủy quyền (LOA)</option>
            </select>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 font-bold border-b border-slate-200 dark:border-slate-800">
                    <th className="py-3 px-4">Mã / Số Văn Bản</th>
                    <th className="py-3 px-4">Quy Trình &amp; Loại Văn Bản</th>
                    <th className="py-3 px-4">Tiêu Đề &amp; Trích Yếu</th>
                    <th className="py-3 px-4">Khách Hàng / Đơn Vị Nhận</th>
                    <th className="py-3 px-4">Tiến Độ 4 Bước</th>
                    <th className="py-3 px-4">Phụ Trách Pháp Chế</th>
                    <th className="py-3 px-4 text-right">Thao Tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {dispatches
                    .filter((d) => {
                      const matchType = dispatchTypeFilter === "all" || d.processType === dispatchTypeFilter;
                      const q = dispatchSearchQuery.toLowerCase();
                      const matchQ =
                        !q ||
                        d.code.toLowerCase().includes(q) ||
                        d.title.toLowerCase().includes(q) ||
                        d.recipientCustomer.toLowerCase().includes(q) ||
                        d.requester.toLowerCase().includes(q) ||
                        String(d.officialDispatchNumber || "").toLowerCase().includes(q);
                      return matchType && matchQ;
                    })
                    .map((d) => {
                      const stepNames = [
                        "1. Yêu cầu",
                        "2. Pháp chế thẩm định",
                        "3. Trình ký & Đóng dấu",
                        "4. Đã ban hành",
                      ];
                      return (
                        <tr key={d.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-3 px-4 font-mono font-bold text-slate-900 dark:text-white">
                            <div>{d.code}</div>
                            {d.officialDispatchNumber && (
                              <div className="text-[10px] text-emerald-700 dark:text-emerald-400">
                                Số: {d.officialDispatchNumber}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                d.processType === "QT_NB_47_GIAY_TO_PHAP_LY"
                                  ? "bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300"
                                  : "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300"
                              }`}
                            >
                              {d.processType === "QT_NB_47_GIAY_TO_PHAP_LY" ? "QT-NB-47" : "QT-PKD-05"}
                            </span>
                            <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mt-0.5">
                              {d.docKind}
                            </div>
                          </td>
                          <td className="py-3 px-4 max-w-xs">
                            <div className="font-bold text-slate-900 dark:text-white">{d.title}</div>
                            <div className="text-[10px] text-slate-500 line-clamp-1">{d.summary}</div>
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              Người đề xuất: {d.requester} ({d.department}) • Hạn: {d.dueAt}
                            </div>
                            {(d.attachments || []).length > 0 && (
                              <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 text-[10px] font-bold">
                                <Paperclip className="w-3 h-3" /> {(d.attachments || []).length} tệp đính kèm
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 font-semibold text-slate-800 dark:text-slate-200">
                            {d.recipientCustomer}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1 mb-1">
                              {[1, 2, 3, 4].map((s) => (
                                <div
                                  key={s}
                                  className={`h-1.5 w-7 rounded-full ${
                                    d.status === "DA_BAN_HANH" || s < d.currentStep
                                      ? "bg-emerald-500"
                                      : s === d.currentStep
                                      ? "bg-blue-600"
                                      : "bg-slate-200 dark:bg-slate-700"
                                  }`}
                                />
                              ))}
                            </div>
                            <div className="text-[10px] font-bold text-slate-700 dark:text-slate-300">
                              {stepNames[(d.currentStep || 2) - 1]}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-slate-700 dark:text-slate-300 font-semibold">
                            {d.assignedLawyer}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                onClick={() =>
                                  handleDownloadAsWordDoc({
                                    code: d.officialDispatchNumber || d.code,
                                    title: d.title,
                                    type: d.docKind,
                                    partnerName: d.recipientCustomer,
                                    summary: d.summary,
                                    customContent: d.contentBody,
                                  })
                                }
                                className="px-2 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 text-[11px] font-bold border border-blue-200 dark:border-blue-800 cursor-pointer flex items-center gap-1"
                                title="Tải về file Word (.doc) chuẩn thể thức công văn / giấy ủy quyền"
                              >
                                <Download className="w-3 h-3" /> Word
                              </button>
                              <button
                                onClick={() => {
                                  setSelectedDispatch(d);
                                  setIsDispatchDetailModalOpen(true);
                                }}
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer"
                              >
                                Thẩm Định
                              </button>
                              {canModify(d, d.status !== "DA_BAN_HANH") && (
                                <>
                                  <button
                                    onClick={() => openEditDispatch(d)}
                                    className="px-2 py-1 rounded-lg bg-sky-50 text-sky-700 border border-sky-200 text-[11px] font-bold cursor-pointer"
                                  >
                                    Sửa
                                  </button>
                                  <button
                                    onClick={() => softDelete("dispatch", d.id, `hồ sơ ${d.code}`)}
                                    className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  {dispatches.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400 text-xs">
                        Chưa có yêu cầu thẩm định Công văn khách hàng (QT-PKD-05) hoặc Giấy ủy quyền / Giấy phép bán hàng (QT-NB-47). Nhấn nút <strong>"+ Tạo Yêu Cầu Công Văn / Giấy Ủy Quyền (LOA)"</strong> ở góc phải để bắt đầu.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: TENDERS */}
      {activeTab === "tenders" && (
        <div className="space-y-4">
          {/* Filters Bar */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs">
            <div className="relative flex-1 w-full">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={tenderSearchQuery}
                onChange={(e) => setTenderSearchQuery(e.target.value)}
                placeholder="Tìm gói thầu theo tên bệnh viện, tên gói thầu, mã thầu..."
                className="w-full pl-9 pr-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <select
                value={tenderStatusFilter}
                onChange={(e) => setTenderStatusFilter(e.target.value)}
                className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
              >
                <option value="all">-- Tất cả trạng thái thầu --</option>
                <option value="DAT_CHUAN">Đạt chuẩn 100%</option>
                <option value="DANG_RA_SOAT">Đang rà soát</option>
                <option value="CAN_BO_SUNG">Cần bổ sung hồ sơ</option>
                <option value="CHUAN_BI_HO_SO">Chuẩn bị hồ sơ</option>
              </select>

              <button
                onClick={() => setIsNewTenderModalOpen(true)}
                className="flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Tạo Hồ Sơ Thầu
              </button>
            </div>
          </div>

          {/* Tender Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredTenders.map((t) => {
              const statusBadge = {
                DAT_CHUAN: { label: "Đạt chuẩn 100%", bg: "bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-400 dark:border-emerald-800" },
                DANG_RA_SOAT: { label: "Đang rà soát", bg: "bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-950/60 dark:text-blue-400 dark:border-blue-800" },
                CAN_BO_SUNG: { label: "Cần bổ sung", bg: "bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-400 dark:border-rose-800" },
                CHUAN_BI_HO_SO: { label: "Đang soạn thảo", bg: "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-400 dark:border-amber-800" }
              }[t.status];

              return (
                <div
                  key={t.id}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-2xs space-y-4 hover:border-emerald-500/40 transition-all"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-xs text-emerald-600 dark:text-emerald-400">
                          {t.code}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${statusBadge.bg}`}>
                          {statusBadge.label}
                        </span>
                      </div>
                      <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-1">
                        {t.packageName}
                      </h4>
                      <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                        <Building className="w-3.5 h-3.5 text-slate-400" />
                        <span>{t.hospitalName}</span>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-[10px] text-slate-400 font-semibold uppercase">Giá trị gói thầu</div>
                      <div className="text-xs font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                        {t.bidValue}
                      </div>
                    </div>
                  </div>

                  {/* Checklist criteria */}
                  <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                      Bộ Tiêu Chuẩn Pháp Lý Bắt Buộc (Luật Đấu Thầu 2023):
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                      <div className={`flex items-center gap-1.5 ${t.checklist.circulationLicense ? "text-emerald-600 dark:text-emerald-400 font-medium" : "text-slate-400"}`}>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Số lưu hành BYT</span>
                      </div>
                      <div className={`flex items-center gap-1.5 ${t.checklist.loaAuthorization ? "text-emerald-600 dark:text-emerald-400 font-medium" : "text-rose-500 font-medium"}`}>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Ủy quyền hãng (LOA)</span>
                      </div>
                      <div className={`flex items-center gap-1.5 ${t.checklist.iso13485 ? "text-emerald-600 dark:text-emerald-400 font-medium" : "text-slate-400"}`}>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Chứng chỉ ISO 13485</span>
                      </div>
                      <div className={`flex items-center gap-1.5 ${t.checklist.gdpGspColdChain ? "text-emerald-600 dark:text-emerald-400 font-medium" : "text-amber-500 font-medium"}`}>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Cam kết Cold Chain</span>
                      </div>
                    </div>
                  </div>

                  <p className="text-[11px] text-slate-500 bg-slate-50 dark:bg-slate-800/60 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700">
                    {t.notes}
                  </p>

                  {/* Footer & Actions */}
                  <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                    <div className="text-[10px] text-slate-400 flex items-center gap-2">
                      <span>Hạn nộp: <strong className="text-slate-700 dark:text-slate-300">{t.submissionDeadline}</strong></span>
                      <span>•</span>
                      <span className="flex items-center gap-1 text-blue-600 dark:text-blue-400">
                        <Paperclip className="w-3 h-3" />
                        {t.attachments?.length || 0} tệp đính kèm
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() =>
                          handleOpenDocViewer(
                            {
                              id: t.id,
                              code: t.code,
                              title: t.packageName,
                              type: "Hồ Sơ Đấu Thầu Y Tế",
                              partnerOrAgency: t.hospitalName,
                              date: t.submissionDeadline,
                              summary: t.notes,
                              attachments: t.attachments || []
                            },
                            t.attachments?.[0]?.id || "standard_contract"
                          )
                        }
                        className="flex items-center gap-1 px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-900/60 rounded-lg text-[11px] font-bold transition-all cursor-pointer border border-blue-200 dark:border-blue-800"
                        title="Xem toàn bộ tài liệu hồ sơ thầu trực tiếp không cần tải về"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Xem Hồ Sơ</span>
                      </button>

                      <button
                        onClick={() => {
                          setSelectedTender(t);
                          setIsTenderModalOpen(true);
                        }}
                        className="px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-emerald-50 hover:text-emerald-600 dark:hover:bg-emerald-950/40 dark:hover:text-emerald-400 text-slate-700 dark:text-slate-300 rounded-lg text-[11px] font-bold transition-all cursor-pointer"
                      >
                        Thẩm Định Thầu
                      </button>
                      {canModify(t, t.status !== "DAT_CHUAN") && (
                        <>
                          <button onClick={() => openEditTender(t)} className="px-2 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer bg-sky-50 text-sky-700 hover:bg-sky-100 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-900/60 border border-sky-200 dark:border-sky-800" title="Sửa hồ sơ thầu">
                            Sửa
                          </button>
                          <button onClick={() => softDelete("tender", t.id, `hồ sơ thầu ${t.code}`)} className="p-1.5 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-slate-400 hover:text-rose-600 rounded-lg transition-colors cursor-pointer" title="Xóa hồ sơ thầu">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: LICENSES */}
      {activeTab === "licenses" && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Award className="w-4 h-4 text-emerald-600" />
                Danh Mục Số Lưu Hành &amp; Công Bố Tiêu Chuẩn Trang Thiết Bị Y Tế
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Quản lý số đăng ký lưu hành, công bố tiêu chuẩn áp dụng IVD loại A, B, C, D theo Nghị định 98/2021/NĐ-CP
              </p>
            </div>

            <button
              onClick={() => setIsNewLicenseModalOpen(true)}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-md shadow-emerald-600/20 shrink-0"
            >
              <Plus className="w-3.5 h-3.5" /> + Đăng Ký Số Lưu Hành Mới
            </button>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 font-bold border-b border-slate-200 dark:border-slate-800">
                    <th className="py-3 px-4">Số Công Bố / Lưu Hành</th>
                    <th className="py-3 px-4">Tên Sản Phẩm Sinh Phẩm / Thiết Bị</th>
                    <th className="py-3 px-4">Phân Loại Rủi Ro</th>
                    <th className="py-3 px-4">Nhà Sản Xuất &amp; Xuất Xứ</th>
                    <th className="py-3 px-4">Cơ Quan Cấp</th>
                    <th className="py-3 px-4">Hạn Hiệu Lực</th>
                    <th className="py-3 px-4 text-center">Tình Trạng</th>
                    <th className="py-3 px-4 text-center">Tài Liệu / Thao Tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {licenses.map((lic) => (
                    <tr key={lic.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4 font-mono font-bold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                        {lic.licenseNumber}
                        {lic.mohUrl && (
                          <a
                            href={lic.mohUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-0.5 flex items-center gap-1 font-sans font-semibold text-[10px] text-blue-600 dark:text-blue-400 hover:underline"
                            title={lic.mohUrl}
                          >
                            <ExternalLink className="w-3 h-3" /> Hồ sơ trên cổng BYT
                          </a>
                        )}
                      </td>
                      <td className="py-3 px-4 font-bold text-slate-900 dark:text-white max-w-xs">
                        <div>{lic.productName}</div>
                        {lic.notes && <div className="text-[10px] text-slate-400 font-normal mt-0.5 truncate">{lic.notes}</div>}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-md bg-purple-100 dark:bg-purple-950 text-purple-700 dark:text-purple-300 font-bold text-[10px]">
                          {lic.deviceClass}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                        <div className="font-medium text-slate-800 dark:text-slate-200">{lic.manufacturer}</div>
                        <div className="text-[10px] text-slate-400">Xuất xứ: {lic.origin}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400 max-w-[140px] truncate" title={lic.agency}>
                        {lic.agency}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {lic.expiryDate}
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            lic.status === "CON_HAN"
                              ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400"
                              : "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400"
                          }`}
                        >
                          {lic.status === "CON_HAN" ? "Còn hiệu lực" : "Sắp hết hạn (<90 ngày)"}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() =>
                              handleOpenDocViewer(
                                {
                                  id: lic.id,
                                  code: lic.licenseNumber,
                                  title: `Giấy Phép Lưu Hành: ${lic.productName}`,
                                  type: `Công Bố Trang Thiết Bị Y Tế - ${lic.deviceClass}`,
                                  partnerOrAgency: lic.agency,
                                  date: `Hiệu lực: ${lic.issueDate} - ${lic.expiryDate}`,
                                  summary: `${lic.notes || ""} • Nhà sản xuất: ${lic.manufacturer} (${lic.origin}) • Cơ quan thẩm quyền: ${lic.agency}`,
                                  attachments: lic.attachments || []
                                },
                                lic.attachments?.[0]?.id || "standard_contract"
                              )
                            }
                            className="flex items-center gap-1 px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-900/60 rounded-lg text-[11px] font-bold transition-all cursor-pointer border border-emerald-200 dark:border-emerald-800"
                            title="Xem chi tiết và file scan giấy chứng nhận lưu hành"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Xem Giấy Phép</span>
                            {lic.attachments && lic.attachments.length > 0 && (
                              <span className="ml-0.5 px-1 bg-emerald-200 dark:bg-emerald-800 rounded text-[11px]">
                                {lic.attachments.length}
                              </span>
                            )}
                          </button>
                          {canModify(lic, true) && (
                            <>
                              <button onClick={() => openEditLicense(lic)} className="px-2 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer bg-sky-50 text-sky-700 hover:bg-sky-100 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-900/60 border border-sky-200 dark:border-sky-800" title="Sửa giấy phép">
                                Sửa
                              </button>
                              <button onClick={() => softDelete("license", lic.id, `giấy phép ${lic.licenseNumber}`)} className="p-1.5 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-slate-400 hover:text-rose-600 rounded-lg transition-colors cursor-pointer" title="Xóa giấy phép">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: COMPLIANCE & LEGAL DOCUMENTS LIBRARY */}
      {activeTab === "compliance" && (
        <div className="space-y-6">
          {/* Header & Upload Action */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-teal-600" />
                Thư Viện Văn Bản Pháp Quy &amp; Biểu Mẫu Chuẩn Hóa Y Tế
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Tra cứu, tải lên văn bản luật, nghị định Bộ Y Tế, tiêu chuẩn ISO 13485 và các biểu mẫu hợp đồng mẫu ABT
              </p>
            </div>

            <button
              onClick={() => setIsNewDocModalOpen(true)}
              className="px-3.5 py-2 bg-teal-600 hover:bg-teal-500 text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-md shadow-teal-600/20 shrink-0"
            >
              <Upload className="w-3.5 h-3.5" /> + Tải Lên Văn Bản / Biểu Mẫu
            </button>
          </div>

          {/* Search & Category Filter Toolbar */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={docSearchQuery}
                onChange={(e) => setDocSearchQuery(e.target.value)}
                placeholder="Tìm theo số hiệu (98/2021, 22/2023), từ khóa tiêu đề, cơ quan ban hành..."
                className="w-full pl-9 pr-4 py-2 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-teal-500/20"
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
              {[
                { id: "all", label: "Tất Cả" },
                { id: "Nghị Định & Luật", label: "Nghị Định & Luật" },
                { id: "Thông Tư Bộ Y Tế", label: "Thông Tư BYT" },
                { id: "Tiêu Chuẩn ISO/TCVN", label: "ISO / TCVN" },
                { id: "Biểu Mẫu Chuẩn ABT", label: "Biểu Mẫu ABT" },
                { id: "Hồ Sơ Pháp Lý", label: "Hồ Sơ Pháp Lý" }
              ].map((cat) => (
                <button
                  key={cat.id}
                  onClick={() => setDocCategoryFilter(cat.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
                    docCategoryFilter === cat.id
                      ? "bg-teal-600 text-white shadow-xs"
                      : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700"
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

          {/* Legal Documents Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredDocs.map((doc) => {
              const categoryColor =
                doc.category === "Nghị Định & Luật"
                  ? "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 border-blue-200 dark:border-blue-800"
                  : doc.category === "Thông Tư Bộ Y Tế"
                  ? "bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300 border-teal-200 dark:border-teal-800"
                  : doc.category === "Tiêu Chuẩn ISO/TCVN"
                  ? "bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300 border-purple-200 dark:border-purple-800"
                  : doc.category === "Hồ Sơ Pháp Lý"
                  ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 border-amber-200 dark:border-amber-800"
                  : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800";

              return (
                <div
                  key={doc.id}
                  className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs hover:shadow-md transition-all flex flex-col justify-between space-y-4"
                >
                  <div className="space-y-2.5">
                    {/* Header Chips */}
                    <div className="flex items-center justify-between gap-2">
                      <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${categoryColor}`}>
                        {doc.category}
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono">
                        Hiệu lực: {doc.effectiveDate}
                      </span>
                    </div>

                    {/* Code & Title */}
                    <div>
                      <div className="font-mono text-xs font-bold text-teal-700 dark:text-teal-400">
                        {doc.code}
                      </div>
                      <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-0.5 leading-snug">
                        {doc.title}
                      </h4>
                    </div>

                    {/* Summary */}
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed line-clamp-3">
                      {doc.summary}
                    </p>

                    {/* Issuing Agency */}
                    <div className="text-[11px] text-slate-500 flex items-center gap-1.5 pt-1">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">Cơ quan ban hành:</span>
                      <span>{doc.issuingBody}</span>
                    </div>
                  </div>

                  {/* Attachments & Action Buttons */}
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs text-slate-500">
                      <Paperclip className="w-3.5 h-3.5 text-teal-600" />
                      <span className="text-[11px] font-medium">
                        {doc.attachments?.length || 0} tệp đính kèm
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() =>
                          handleOpenDocViewer(
                            {
                              id: doc.id,
                              code: doc.code,
                              title: doc.title,
                              type: doc.category,
                              partnerOrAgency: doc.issuingBody,
                              date: `Hiệu lực: ${doc.effectiveDate}`,
                              summary: doc.summary,
                              attachments: doc.attachments || []
                            },
                            doc.attachments?.[0]?.id || "standard_contract"
                          )
                        }
                        className="flex items-center gap-1 px-3 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300 dark:hover:bg-teal-900/60 rounded-xl text-xs font-bold transition-all cursor-pointer border border-teal-200 dark:border-teal-800"
                        title="Đọc toàn bộ văn bản hoặc tệp đính kèm trực tiếp không cần tải về"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Đọc Trực Tiếp</span>
                      </button>

                      {doc.attachments && doc.attachments.length > 0 && doc.attachments[0].dataUrl && (
                        <a
                          href={doc.attachments[0].dataUrl}
                          download={doc.attachments[0].name}
                          className="p-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 rounded-xl text-xs transition-colors cursor-pointer"
                          title="Tải tệp về máy"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                      )}

                      {canModify(doc, true) && (
                        <>
                          <button onClick={() => openEditDoc(doc)} className="px-2 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer bg-sky-50 text-sky-700 hover:bg-sky-100 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-900/60 border border-sky-200 dark:border-sky-800" title="Sửa văn bản">
                            Sửa
                          </button>
                          <button
                            onClick={() => handleDeleteDocument(doc.id)}
                            className="p-1.5 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-slate-400 hover:text-rose-600 rounded-xl text-xs transition-colors cursor-pointer"
                            title="Xóa văn bản"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {filteredDocs.length === 0 && (
            <div className="text-center py-12 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
              <BookOpen className="w-10 h-10 text-slate-400 mx-auto" />
              <div className="text-xs text-slate-500 font-medium">
                Không tìm thấy văn bản pháp luật hoặc biểu mẫu nào phù hợp.
              </div>
              <button
                onClick={() => {
                  setDocSearchQuery("");
                  setDocCategoryFilter("all");
                }}
                className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold hover:bg-slate-200 cursor-pointer"
              >
                Đặt lại bộ lọc
              </button>
            </div>
          )}

          {/* Standard Compliance Checklist SOP */}
          <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs space-y-4">
            <h4 className="font-bold text-slate-900 dark:text-white text-sm flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
              Quy Trình Thẩm Định Pháp Lý Bắt Buộc Chuẩn Hóa ABT (Standard Legal SOP)
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600 dark:text-slate-400">
              <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1">
                <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded-full bg-emerald-100 text-emerald-700 font-bold flex items-center justify-center text-[10px]">1</span>
                  Tư cách pháp nhân đối tác
                </div>
                <p className="text-[11px] leading-relaxed">
                  Xác minh mã số thuế, GPKD, người đại diện theo pháp luật hoặc giấy ủy quyền ký kết hợp đồng hợp lệ.
                </p>
              </div>

              <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1">
                <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded-full bg-emerald-100 text-emerald-700 font-bold flex items-center justify-center text-[10px]">2</span>
                  Điều khoản thanh toán &amp; phạt
                </div>
                <p className="text-[11px] leading-relaxed">
                  Mức phạt tối đa không vượt quá 8% giá trị phần nghĩa vụ bị vi phạm theo Điều 301 Luật Thương mại 2005.
                </p>
              </div>

              <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1">
                <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded-full bg-emerald-100 text-emerald-700 font-bold flex items-center justify-center text-[10px]">3</span>
                  Cold Chain &amp; Bảo hành IVD
                </div>
                <p className="text-[11px] leading-relaxed">
                  Cam kết đổi mới 1:1 nếu hư hại nhiệt độ bảo quản trong vận chuyển lạnh hoặc sai lệch kết quả kiểm định COA.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: CONTRACT 5-STAGE WORKFLOW, SLA, HARDCOPY ARCHIVE & LEGAL APPROVAL (QT-NB-46) */}
      {isContractModalOpen && selectedContract && (() => {
        const curContract = normalizeLegacyContract(
          selectedContract,
          legalAssigneesConfig.vpSalesLawyer,
          legalAssigneesConfig.nxPurchaseLawyer
        );
        const slaInfo = evaluateContractSla(curContract);
        const curOrd = curContract.currentStageOrder || 2;
        const stagesList = curContract.stages || [];

        return (
          <Modal
            isOpen={isContractModalOpen}
            onClose={() => {
              setIsContractModalOpen(false);
              setShowPauseFailPrompt(null);
              setIsEditingContractDraftInline(false);
            }}
            title={`Điều Phối & Thẩm Định Hợp Đồng (QT-NB-46): ${curContract.code}`}
            size="4xl"
          >
            <div className="space-y-4">
              {/* Top Info & SLA Banner */}
              <div className="p-4 bg-slate-50 dark:bg-slate-800/80 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2.5 py-0.5 rounded-md font-mono text-xs font-black bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                      {curContract.code}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">
                      {curContract.type}
                    </span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300">
                      ABT là: {curContract.abtRole === "BEN_MUA" ? "Bên Mua" : curContract.abtRole === "BEN_CHO_MUON" ? "Bên Cho mượn" : curContract.abtRole === "BEN_THUE_GIA_CONG" ? "Bên Thuê gia công" : "Bên Bán"}
                    </span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300">
                      Luồng: {curContract.workflowVariant === "PURCHASE_CU_NX" ? "Mua hàng Cung ứng (NX)" : curContract.workflowVariant === "PURCHASE_KD_VP" ? "Mua hàng KD (VP)" : "Bán hàng (VP)"}
                    </span>
                  </div>
                  <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${slaInfo.badgeCls}`}>
                    {slaInfo.label}
                  </span>
                </div>

                <div className="text-sm font-black text-slate-900 dark:text-white">{curContract.title}</div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs pt-1 border-t border-slate-200/80 dark:border-slate-700">
                  <div>
                    <span className="text-slate-400 text-[10px] uppercase font-bold">Người đề xuất:</span>
                    <div className="font-bold text-slate-800 dark:text-slate-200">{curContract.requester} ({curContract.department})</div>
                  </div>
                  <div>
                    <span className="text-slate-400 text-[10px] uppercase font-bold">Phụ trách Pháp chế:</span>
                    <div className="font-bold text-emerald-700 dark:text-emerald-400">{curContract.assignedLawyer}</div>
                  </div>
                  <div>
                    <span className="text-slate-400 text-[10px] uppercase font-bold">Giá trị hợp đồng:</span>
                    <div className="font-bold font-mono text-slate-900 dark:text-white">{curContract.value}</div>
                  </div>
                  <div>
                    <span className="text-slate-400 text-[10px] uppercase font-bold">Ngày nhận / Hạn trả ý kiến:</span>
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                      {curContract.receivedAt || curContract.submitDate} → <span className="text-amber-700 dark:text-amber-400">{curContract.feedbackDueDate || "Theo SLA"}</span>
                    </div>
                  </div>
                </div>

                {/* Bảng thông tin pháp nhân đối tác (Mục 3 đề nghị) */}
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs space-y-1.5">
                  <div className="text-[10px] font-black uppercase text-slate-500 flex items-center justify-between">
                    <span>🏢 Thông Tin Pháp Nhân Đối Tác Ký Kết</span>
                    {curContract.partnerInfo?.taxCode && (
                      <span className="font-mono text-emerald-700 dark:text-emerald-400">MST: {curContract.partnerInfo.taxCode}</span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                    <div>
                      <span className="text-slate-400">Tên pháp nhân:</span>{" "}
                      <strong className="text-slate-900 dark:text-white">{curContract.partnerInfo?.legalName || curContract.partnerName}</strong>
                    </div>
                    <div>
                      <span className="text-slate-400">Người đại diện:</span>{" "}
                      <strong className="text-slate-800 dark:text-slate-200">
                        {curContract.partnerInfo?.representativeName || "Chưa cập nhật"}{" "}
                        {curContract.partnerInfo?.representativeTitle ? `(${curContract.partnerInfo.representativeTitle})` : ""}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-400">Điện thoại:</span>{" "}
                      <strong className="font-mono text-slate-800 dark:text-slate-200">{curContract.partnerInfo?.phone || "—"}</strong>
                    </div>
                    {curContract.partnerInfo?.address && (
                      <div className="sm:col-span-3">
                        <span className="text-slate-400">Địa chỉ trụ sở:</span>{" "}
                        <span className="text-slate-700 dark:text-slate-300">{curContract.partnerInfo.address}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* 5-Stage Interactive Stepper (QT-NB-46) */}
              <div className="p-4 bg-white dark:bg-slate-900 rounded-2xl border border-emerald-200 dark:border-emerald-900/60 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-xs font-black uppercase text-slate-900 dark:text-white flex items-center gap-2">
                    <Layers className="w-4 h-4 text-emerald-600" />
                    <span>Tiến Trình 5 Giai Đoạn Thẩm Định &amp; Ban Hành Hợp Đồng (QT-NB-46)</span>
                  </div>
                  <span className="text-[11px] font-bold text-slate-500">
                    Giai đoạn hiện tại:{" "}
                    <strong className="text-emerald-700 dark:text-emerald-400">
                      {curOrd === 6 ? "✓ Hoàn thành (5/5)" : `Bước ${curOrd}/5 — ${slaInfo.activeStageName}`}
                    </strong>
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                  {stagesList.map((st) => {
                    const isDone = curOrd === 6 || curContract.status === "DA_THONG_QUA" || st.stageOrder < curOrd;
                    const isCurrent = curOrd !== 6 && curContract.status !== "DA_THONG_QUA" && st.stageOrder === curOrd;
                    return (
                      <div
                        key={st.stageOrder}
                        onClick={() => handleAdvanceOrReturnStage(curContract, st.stageOrder, `Chuyển trực tiếp sang ${st.stageName}`)}
                        title={`Nhấn để chuyển sang ${st.stageName}`}
                        className={`p-2.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between ${
                          isDone
                            ? "bg-emerald-50/80 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800"
                            : isCurrent
                            ? curContract.status === "THAT_BAI"
                              ? "bg-rose-50 dark:bg-rose-950/60 border-2 border-rose-500"
                              : curContract.status === "TAM_DUNG"
                              ? "bg-amber-50 dark:bg-amber-950/60 border-2 border-amber-500"
                              : "bg-blue-50/90 dark:bg-blue-950/60 border-2 border-blue-500 shadow-xs"
                            : "bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 opacity-75 hover:opacity-100"
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-black text-slate-900 dark:text-white">{st.stageName}</span>
                            {isDone && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                            {isCurrent && <Clock className="w-3.5 h-3.5 text-blue-600 shrink-0 animate-spin" />}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">{st.description}</div>
                        </div>
                        <div className="pt-2 mt-2 border-t border-slate-200/60 dark:border-slate-700/60 text-[10px] space-y-0.5">
                          <div className="font-bold text-slate-800 dark:text-slate-200 truncate">👤 {st.assigneeName}</div>
                          <div className="text-slate-500">⏱ Kỳ vọng: <strong>{st.expectedHours} giờ</strong></div>
                          {st.completedAt && isDone && (
                            <div className="text-emerald-700 dark:text-emerald-400 font-semibold">
                              ✓ Xong: {new Date(st.completedAt).toLocaleDateString("vi-VN")}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Ghi chú chuyển bước & Các nút điều khiển chuyển giai đoạn / Tạm dừng / Thất bại */}
                <div className="pt-2 space-y-2.5">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={stageTransitionNote}
                      onChange={(e) => setStageTransitionNote(e.target.value)}
                      placeholder="Nhập ý kiến thẩm định của Pháp chế / Ghi chú kết quả thương lượng trước khi chuyển giai đoạn..."
                      className="flex-1 px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                    />
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {curOrd > 1 && curOrd <= 5 && (
                        <button
                          type="button"
                          onClick={() => handleAdvanceOrReturnStage(curContract, (curOrd - 1) as any)}
                          className="px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800 text-xs font-bold cursor-pointer"
                        >
                          ↩ Trả về GĐ {curOrd - 1}
                        </button>
                      )}
                      {curOrd < 5 && curContract.status !== "DA_THONG_QUA" && (
                        <button
                          type="button"
                          onClick={() => handleAdvanceOrReturnStage(curContract, (curOrd + 1) as any)}
                          className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-xs cursor-pointer flex items-center gap-1"
                        >
                          <span>Chuyển GĐ {curOrd + 1}: {QT_NB_46_STAGE_DEFS[curOrd]?.stageName.split(".")[1]}</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {curContract.status !== "DA_THONG_QUA" && (
                        <button
                          type="button"
                          onClick={() => handleAdvanceOrReturnStage(curContract, 6)}
                          className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-xs cursor-pointer flex items-center gap-1"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Hoàn Thành Ký Kết (5/5)</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Nút Tạm dừng / Thất bại / Tiếp tục (Mục 2 đề nghị) */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      {curContract.status === "TAM_DUNG" || curContract.status === "THAT_BAI" ? (
                        <button
                          type="button"
                          onClick={() => handlePauseOrFailContract(curContract, "RESUME")}
                          className="px-3 py-1.5 rounded-xl bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 text-xs font-bold cursor-pointer"
                        >
                          ▶ Tiếp Tục Xử Lý Hợp Đồng
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setShowPauseFailPrompt(showPauseFailPrompt === "PAUSED" ? null : "PAUSED")}
                            className="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 text-xs font-bold cursor-pointer"
                          >
                            ⏸ Tạm dừng hợp đồng
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowPauseFailPrompt(showPauseFailPrompt === "FAILED" ? null : "FAILED")}
                            className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-xs font-bold cursor-pointer"
                          >
                            ✕ Đánh dấu Thất bại / Hủy
                          </button>
                        </>
                      )}
                    </div>

                    {/* Chọn đổi nhanh người phụ trách Pháp chế ngay trong modal */}
                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="text-slate-500 font-semibold">Phụ trách Pháp chế:</span>
                      <select
                        value={curContract.assignedLawyer}
                        onChange={(e) => {
                          const newLawyer = e.target.value;
                          const updated: LegalContract = {
                            ...curContract,
                            assignedLawyer: newLawyer,
                            stages: buildContractStages({
                              requester: curContract.requester,
                              legalAssignee: newLawyer,
                              signingCoordinator: newLawyer,
                              activeStageOrder: curOrd,
                              status: curContract.status,
                              existingStages: curContract.stages,
                            }),
                            ...editStamp(),
                          };
                          saveContracts(normalizedContracts.map((item) => (item.id === curContract.id ? updated : item)));
                          setSelectedContract(updated);
                          showToast("success", `Đã phân công ${newLawyer} phụ trách hợp đồng!`);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-emerald-800 dark:text-emerald-300"
                      >
                        <option value={legalAssigneesConfig.vpSalesLawyer}>VP (Bán): {legalAssigneesConfig.vpSalesLawyer}</option>
                        <option value={legalAssigneesConfig.nxPurchaseLawyer}>NX (Mua): {legalAssigneesConfig.nxPurchaseLawyer}</option>
                        {allPersonnelList.map((p: any) => (
                          <option key={p.id || p.full_name} value={p.full_name}>
                            {p.full_name} ({p.department})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {showPauseFailPrompt && (
                    <div className="p-3 rounded-xl bg-rose-50/80 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <input
                        type="text"
                        value={pauseOrFailReasonInput}
                        onChange={(e) => setPauseOrFailReasonInput(e.target.value)}
                        placeholder={
                          showPauseFailPrompt === "PAUSED"
                            ? "Nhập lý do tạm dừng (VD: Chờ đối tác xin ý kiến hội đồng / Tạm hoãn giao hàng)..."
                            : "Nhập lý do thất bại / hủy hợp đồng (VD: Không thống nhất được điều khoản phạt / Khách hủy đơn)..."
                        }
                        className="flex-1 px-3 py-1.5 bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-700 rounded-lg text-xs text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => handlePauseOrFailContract(curContract, showPauseFailPrompt)}
                        className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer shrink-0"
                      >
                        Xác nhận {showPauseFailPrompt === "PAUSED" ? "Tạm dừng" : "Thất bại / Hủy"}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Sổ Cấp Số Hợp Đồng Chính Thức & Theo Dõi Bản Cứng (Mục 8 đề nghị - thay thế Google Sheet) */}
              <div className="p-4 bg-emerald-50/60 dark:bg-emerald-950/25 rounded-2xl border border-emerald-200 dark:border-emerald-800/70 space-y-3">
                <div className="text-xs font-black uppercase text-emerald-900 dark:text-emerald-300 flex items-center justify-between">
                  <span>🗄️ Sổ Cấp Số Hợp Đồng Chính Thức &amp; Xác Nhận Lưu Trữ Bản Cứng</span>
                  <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                    Thay thế file theo dõi Google Sheet rời rạc
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
                  <div>
                    <label className="text-[10px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Số Hợp Đồng Chính Thức
                    </label>
                    <input
                      type="text"
                      defaultValue={curContract.hardcopyArchive?.officialContractNumber || ""}
                      onBlur={(e) =>
                        handleUpdateHardcopyArchive(curContract, { officialContractNumber: e.target.value.trim() })
                      }
                      placeholder="VD: 45/2026/HĐKT-ABT"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 font-mono font-bold text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Ngày Ký Kết Chính Thức
                    </label>
                    <input
                      type="text"
                      defaultValue={curContract.hardcopyArchive?.signedDate || ""}
                      onBlur={(e) => handleUpdateHardcopyArchive(curContract, { signedDate: e.target.value.trim() })}
                      placeholder="dd/mm/yyyy"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Trạng Thái Bản Cứng Có Dấu Đỏ
                    </label>
                    <select
                      value={curContract.hardcopyArchive?.hardcopyStatus || "CHUA_LUU_BAN_CUNG"}
                      onChange={(e) =>
                        handleUpdateHardcopyArchive(curContract, { hardcopyStatus: e.target.value as any })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-bold text-xs"
                    >
                      <option value="CHUA_LUU_BAN_CUNG">⏳ Chưa nộp bản cứng</option>
                      <option value="DA_BAN_GIAO_PHAP_CHE">📥 Bộ phận đã bàn giao Pháp chế</option>
                      <option value="DA_LUU_KHO_HO_SO">🗄️ Đã lưu tủ hồ sơ Pháp chế</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Vị Trí Tủ / Bìa Hồ Sơ Lưu Trữ
                    </label>
                    <input
                      type="text"
                      defaultValue={curContract.hardcopyArchive?.cabinetLocation || ""}
                      onBlur={(e) =>
                        handleUpdateHardcopyArchive(curContract, { cabinetLocation: e.target.value.trim() })
                      }
                      placeholder="VD: Tủ PC-02 • Ngăn Hợp đồng 2026"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Direct Document Viewer, Download & Stage File Versioning Section (Mục 7 đề nghị) */}
              <div className="p-4 bg-gradient-to-br from-blue-50/70 to-indigo-50/50 dark:from-blue-950/30 dark:to-indigo-950/20 rounded-2xl border border-blue-200/80 dark:border-blue-900/50 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                    <Paperclip className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span>Các Phiên Bản Dự Thảo &amp; Biểu Mẫu Hợp Đồng Đính Kèm ({curContract.attachments?.length || 0} tệp)</span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <label className="flex items-center gap-1 px-3 py-1.5 bg-white dark:bg-slate-900 hover:bg-emerald-50 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 rounded-xl text-xs font-bold cursor-pointer shadow-2xs">
                      <Upload className="w-3.5 h-3.5" />
                      <span>+ Tải lên bản sửa đổi (GĐ {curOrd > 5 ? 5 : curOrd})</span>
                      <input
                        type="file"
                        multiple
                        accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg"
                        onChange={(e) => handleStageFileUpload(e, curContract)}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setInlineDraftContent(
                          curContract.contractContent ||
                            `${curContract.riskNotes}\n\nĐIỀU 1: HÀNG HÓA & TIÊU CHUẨN CHẤT LƯỢNG\nCung cấp theo đúng danh mục báo giá đính kèm, đạt chuẩn ISO 13485:2016.\n\nĐIỀU 2: GIÁ TRỊ & THANH TOÁN\nTổng giá trị hợp đồng: ${curContract.value}.\n\nĐIỀU 3: HIỆU LỰC HỢP ĐỒNG\nHiệu lực đến ngày: ${curContract.expiryDate || "31/12/2026"}.`
                        );
                        setIsEditingContractDraftInline(!isEditingContractDraftInline);
                      }}
                      className="px-3 py-1.5 bg-amber-100 hover:bg-amber-200 dark:bg-amber-950 text-amber-900 dark:text-amber-300 rounded-xl text-xs font-bold cursor-pointer"
                    >
                      ✏️ Soạn / Chỉnh sửa điều khoản trực tiếp
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleDownloadAsWordDoc({
                          code: curContract.hardcopyArchive?.officialContractNumber || curContract.code,
                          title: curContract.title,
                          type: curContract.type,
                          partnerName: curContract.partnerName,
                          partnerInfo: curContract.partnerInfo,
                          value: curContract.value,
                          summary: curContract.riskNotes,
                          customContent: curContract.contractContent,
                        })
                      }
                      className="flex items-center gap-1 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold cursor-pointer shadow-2xs"
                      title="Tải biểu mẫu hợp đồng chuẩn ra file Word (.doc) để sửa trên Microsoft Word"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Tải File Word (.DOC)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenViewer(curContract, curContract.attachments?.[0]?.id || "standard_contract")}
                      className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold shadow-2xs cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Mở Trình Đọc A4</span>
                    </button>
                  </div>
                </div>

                {isEditingContractDraftInline && (
                  <div className="p-3 bg-white dark:bg-slate-900 rounded-xl border border-amber-300 dark:border-amber-700 space-y-2">
                    <div className="flex items-center justify-between text-xs font-bold text-amber-900 dark:text-amber-300">
                      <span>Soạn thảo &amp; Điều chỉnh trực tiếp nội dung điều khoản hợp đồng trên hệ thống:</span>
                      <button
                        type="button"
                        onClick={() => {
                          const nowFullVN = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
                          const updated: LegalContract = {
                            ...curContract,
                            contractContent: inlineDraftContent,
                            stageHistory: [
                              {
                                id: `hist-draft-${Date.now()}`,
                                timestamp: nowFullVN,
                                actor: myName || "Pháp chế",
                                action: `Cập nhật nội dung điều khoản dự thảo trực tiếp trên hệ thống (Giai đoạn ${curOrd})`,
                              },
                              ...(curContract.stageHistory || []),
                            ],
                            ...editStamp(),
                          };
                          saveContracts(normalizedContracts.map((item) => (item.id === curContract.id ? updated : item)));
                          setSelectedContract(updated);
                          setIsEditingContractDraftInline(false);
                          showToast("success", "Đã lưu nội dung điều khoản hợp đồng!");
                        }}
                        className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
                      >
                        ✓ Lưu nội dung hợp đồng
                      </button>
                    </div>
                    <textarea
                      value={inlineDraftContent}
                      onChange={(e) => setInlineDraftContent(e.target.value)}
                      rows={6}
                      className="w-full p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                )}

                {/* Attachment chips with both Direct View and Direct Download */}
                {curContract.attachments && curContract.attachments.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    {curContract.attachments.map((file) => (
                      <div
                        key={file.id}
                        className="group flex items-center justify-between p-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl hover:border-blue-400 transition-all"
                      >
                        <div
                          onClick={() => handleOpenViewer(curContract, file.id)}
                          className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer"
                        >
                          <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold text-[10px] shrink-0">
                            {file.stageOrder ? `GĐ${file.stageOrder}` : "FILE"}
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate group-hover:text-blue-600">
                              {file.name}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {file.size} • {file.uploadedAt} {file.uploadedBy ? `• ${file.uploadedBy}` : ""}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleOpenViewer(curContract, file.id)}
                            className="text-[10px] font-bold text-blue-600 dark:text-blue-400 px-2 py-1 rounded bg-blue-50 dark:bg-blue-950/50 hover:bg-blue-100 cursor-pointer"
                          >
                            Xem
                          </button>
                          {file.dataUrl ? (
                            <a
                              href={file.dataUrl}
                              download={file.name}
                              className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 px-2 py-1 rounded bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 flex items-center gap-0.5"
                              title="Tải tệp đính kèm về máy"
                            >
                              <Download className="w-3 h-3" /> Tải
                            </a>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                handleDownloadAsWordDoc({
                                  code: curContract.code,
                                  title: curContract.title,
                                  type: curContract.type,
                                  partnerName: curContract.partnerName,
                                  partnerInfo: curContract.partnerInfo,
                                  value: curContract.value,
                                  summary: file.note || curContract.riskNotes,
                                  customContent: curContract.contractContent,
                                })
                              }
                              className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 px-2 py-1 rounded bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 flex items-center gap-0.5 cursor-pointer"
                            >
                              <Download className="w-3 h-3" /> Tải bản Word
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-slate-500 italic">
                    Chưa có tệp đính kèm riêng — Bạn có thể nhấn <strong>"Tải File Word (.DOC)"</strong> để tải mẫu hợp đồng chuẩn đã điền sẵn thông tin pháp nhân, hoặc nhấn <strong>"+ Tải lên bản sửa đổi"</strong> để đính kèm file từ máy tính.
                  </div>
                )}
              </div>

              {/* Nhật ký chuyển giai đoạn & Nhật ký truy cập (Mục 1 & Mục 5 đề nghị) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-2">
                  <div className="text-[11px] font-black uppercase text-slate-700 dark:text-slate-300">
                    📜 Nhật Ký Luân Chuyển 5 Giai Đoạn ({curContract.stageHistory?.length || 0})
                  </div>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto text-[11px]">
                    {(curContract.stageHistory || []).map((h) => (
                      <div key={h.id} className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800">
                        <div className="flex items-center justify-between text-[10px] text-slate-400">
                          <strong className="text-emerald-700 dark:text-emerald-400">{h.actor}</strong>
                          <span>{h.timestamp}</span>
                        </div>
                        <div className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5">{h.action}</div>
                        {h.note && <div className="text-slate-500 italic mt-0.5">"{h.note}"</div>}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-black uppercase text-slate-700 dark:text-slate-300">
                      🔒 Phân Quyền Bảo Mật &amp; Nhật Ký Truy Cập
                    </span>
                    <select
                      value={curContract.confidentiality || "DEPT_AND_LEGAL"}
                      onChange={(e) => {
                        const nextConf = e.target.value as any;
                        const updated = { ...curContract, confidentiality: nextConf, ...editStamp() };
                        saveContracts(normalizedContracts.map((item) => (item.id === curContract.id ? updated : item)));
                        setSelectedContract(updated);
                        showToast("success", "Đã cập nhật cấp độ bảo mật hợp đồng!");
                      }}
                      className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10px] font-bold"
                    >
                      <option value="PUBLIC">Công khai nội bộ</option>
                      <option value="DEPT_AND_LEGAL">Bộ phận đề xuất &amp; Pháp chế</option>
                      <option value="STRICT_CONFIDENTIAL">🔒 Bảo mật cao (Chỉ Người tạo, Pháp chế &amp; BGĐ)</option>
                    </select>
                  </div>
                  <div className="space-y-1 max-h-40 overflow-y-auto text-[10px] text-slate-500">
                    {(curContract.accessLogs || []).length === 0 ? (
                      <div className="italic">Đã ghi nhận phiên truy cập của {myName || "bạn"}.</div>
                    ) : (
                      (curContract.accessLogs || []).map((log, i) => (
                        <div key={i} className="flex items-center justify-between py-1 border-b border-slate-200/50 dark:border-slate-800">
                          <span>
                            <strong className="text-slate-700 dark:text-slate-300">{log.actor}</strong>: {log.action}
                          </span>
                          <span className="font-mono text-[9px]">{log.time}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          </Modal>
        );
      })()}

      {/* MODAL: CREATE / EDIT CONTRACT REQUEST (WITH PARTNER LEGAL ENTITY & VARIANT AUTO-ASSIGN) */}
      {isNewContractModalOpen && (
        <Modal
          isOpen={isNewContractModalOpen}
          onClose={() => closeEditor("contract")}
          title={editing?.kind === "contract" ? "Cập Nhật Hồ Sơ Hợp Đồng (QT-NB-46)" : "Khởi Tạo Yêu Cầu Hợp Đồng Mới (Giai đoạn 1/5 - QT-NB-46)"}
          size="4xl"
        >
          <form onSubmit={handleCreateContract} className="space-y-4">
            {/* Row 1: Luồng quy trình (Bán hàng VP / Mua hàng KD / Mua hàng Cung ứng NX) & Vai trò ABT */}
            <div className="p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/70 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-emerald-950 dark:text-emerald-200">
                  1. Biến Thể Quy Trình (QT-NB-46) *
                </label>
                <select
                  value={newContractForm.workflowVariant}
                  onChange={(e) => {
                    const v = e.target.value as ContractWorkflowVariant;
                    const autoLawyer =
                      v === "PURCHASE_CU_NX" ? legalAssigneesConfig.nxPurchaseLawyer : legalAssigneesConfig.vpSalesLawyer;
                    const autoRole: ContractAbtRole = v === "SALES_VP" ? "BEN_BAN" : "BEN_MUA";
                    setNewContractForm((prev) => ({
                      ...prev,
                      workflowVariant: v,
                      abtRole: autoRole,
                      assignedLawyer: autoLawyer,
                    }));
                  }}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 rounded-xl text-xs font-bold text-slate-900 dark:text-white"
                >
                  <option value="SALES_VP">Bán hàng (Pháp chế VP - {legalAssigneesConfig.vpSalesLawyer})</option>
                  <option value="PURCHASE_KD_VP">Mua hàng Kinh doanh (Pháp chế VP - {legalAssigneesConfig.vpSalesLawyer})</option>
                  <option value="PURCHASE_CU_NX">Mua hàng Cung ứng / SX (Pháp chế NX - {legalAssigneesConfig.nxPurchaseLawyer})</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-emerald-950 dark:text-emerald-200">
                  2. Trong Hợp Đồng Này ABT Là Bên Nào? *
                </label>
                <select
                  value={newContractForm.abtRole}
                  onChange={(e) => {
                    const role = e.target.value as ContractAbtRole;
                    const nextVariant =
                      role === "BEN_MUA" || role === "BEN_THUE_GIA_CONG"
                        ? newContractForm.workflowVariant === "SALES_VP"
                          ? "PURCHASE_CU_NX"
                          : newContractForm.workflowVariant
                        : "SALES_VP";
                    const autoLawyer =
                      nextVariant === "PURCHASE_CU_NX"
                        ? legalAssigneesConfig.nxPurchaseLawyer
                        : legalAssigneesConfig.vpSalesLawyer;
                    setNewContractForm((prev) => ({
                      ...prev,
                      abtRole: role,
                      workflowVariant: nextVariant,
                      assignedLawyer: autoLawyer,
                    }));
                  }}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 rounded-xl text-xs font-bold text-slate-900 dark:text-white"
                >
                  <option value="BEN_BAN">ABT là Bên Bán / Bên Cung cấp</option>
                  <option value="BEN_MUA">ABT là Bên Mua / Bên Đặt hàng</option>
                  <option value="BEN_CHO_MUON">ABT là Bên Đặt máy / Cho mượn thiết bị</option>
                  <option value="BEN_THUE_GIA_CONG">ABT là Bên Thuê gia công / OEM</option>
                  <option value="HAI_BEN_HOP_TAC">Hai Bên Hợp tác / NDA / Tài trợ</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-emerald-950 dark:text-emerald-200">
                  3. Phụ Trách Pháp Chế (Tự động phân công)
                </label>
                <input
                  type="text"
                  value={newContractForm.assignedLawyer}
                  onChange={(e) => setNewContractForm({ ...newContractForm, assignedLawyer: e.target.value })}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 rounded-xl text-xs font-bold text-emerald-800 dark:text-emerald-300"
                />
              </div>
            </div>

            {/* Row 2: Mã dự thảo, Loại hợp đồng mở rộng, Tiêu đề, Giá trị */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Mã Job / Dự Thảo Hợp Đồng</label>
                <input
                  type="text"
                  value={newContractForm.code}
                  onChange={(e) => setNewContractForm({ ...newContractForm, code: e.target.value })}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Loại Hợp Đồng (Đã mở rộng) *</label>
                <select
                  value={newContractForm.type}
                  onChange={(e) => {
                    const t = e.target.value as ContractTypeOption;
                    const v = inferVariantFromContractType(t);
                    const r = inferAbtRoleFromContractType(t);
                    const law = v === "PURCHASE_CU_NX" ? legalAssigneesConfig.nxPurchaseLawyer : legalAssigneesConfig.vpSalesLawyer;
                    setNewContractForm((prev) => ({
                      ...prev,
                      type: t,
                      workflowVariant: v,
                      abtRole: r,
                      assignedLawyer: law,
                    }));
                  }}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-900 dark:text-white"
                >
                  {CONTRACT_TYPES_LIST.map((ct) => (
                    <option key={ct} value={ct}>
                      {ct}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Giá Trị Dự Kiến</label>
                <input
                  type="text"
                  value={newContractForm.value}
                  onChange={(e) => setNewContractForm({ ...newContractForm, value: e.target.value })}
                  placeholder="VD: 3.500.000.000 VNĐ"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Tiêu Đề / Nội Dung Chính Hợp Đồng *</label>
              <input
                type="text"
                value={newContractForm.title}
                onChange={(e) => setNewContractForm({ ...newContractForm, title: e.target.value })}
                placeholder="VD: Hợp đồng nguyên tắc cung cấp Hóa chất & Sinh phẩm chẩn đoán IVD năm 2026"
                className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                required
              />
            </div>

            {/* BẢNG THÔNG TIN PHÁP NHÂN ĐỐI TÁC ĐẦU VÀO (Mục 3 đề nghị) */}
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-xs font-black uppercase text-slate-800 dark:text-slate-200">
                  🏢 Bảng Thông Tin Pháp Nhân Đối Tác (Cơ sở để Pháp chế thẩm định &amp; soạn dự thảo)
                </span>
                {knownPartnersList.length > 0 && (
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      const picked = knownPartnersList.find((p) => p.name === e.target.value);
                      if (!picked) return;
                      setNewContractForm((prev) => ({
                        ...prev,
                        partnerName: picked.name,
                        partnerInfo: {
                          ...prev.partnerInfo,
                          legalName: picked.name,
                          taxCode: picked.taxCode || prev.partnerInfo.taxCode,
                          address: picked.address || prev.partnerInfo.address,
                          representativeName: picked.representative || prev.partnerInfo.representativeName,
                          representativeTitle: picked.title || prev.partnerInfo.representativeTitle,
                          phone: picked.phone || prev.partnerInfo.phone,
                        },
                      }));
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 text-[11px] font-bold text-emerald-800 dark:text-emerald-300"
                  >
                    <option value="">⚡ Chọn nhanh từ Danh mục Khách hàng / NCC...</option>
                    {knownPartnersList.map((kp, i) => (
                      <option key={i} value={kp.name}>
                        [{kp.kind}] {kp.name} {kp.taxCode ? `(MST: ${kp.taxCode})` : ""}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2 space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Tên Pháp Nhân Đối Tác Đầy Đủ *</label>
                  <input
                    type="text"
                    value={newContractForm.partnerName}
                    onChange={(e) =>
                      setNewContractForm({
                        ...newContractForm,
                        partnerName: e.target.value,
                        partnerInfo: { ...newContractForm.partnerInfo, legalName: e.target.value },
                      })
                    }
                    placeholder="VD: Bệnh Viện Chợ Rẫy hoặc Công ty TNHH Thiết Bị Y Tế..."
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Mã Số Thuế (MST)</label>
                  <input
                    type="text"
                    value={newContractForm.partnerInfo.taxCode}
                    onChange={(e) =>
                      setNewContractForm({
                        ...newContractForm,
                        partnerInfo: { ...newContractForm.partnerInfo, taxCode: e.target.value },
                      })
                    }
                    placeholder="VD: 0301234567"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Địa Chỉ Trụ Sở Pháp Nhân</label>
                <input
                  type="text"
                  value={newContractForm.partnerInfo.address}
                  onChange={(e) =>
                    setNewContractForm({
                      ...newContractForm,
                      partnerInfo: { ...newContractForm.partnerInfo, address: e.target.value },
                    })
                  }
                  placeholder="Số nhà, đường, phường/xã, quận/huyện, tỉnh/thành phố theo GPKD..."
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Người Đại Diện Ký Kết</label>
                  <input
                    type="text"
                    value={newContractForm.partnerInfo.representativeName}
                    onChange={(e) =>
                      setNewContractForm({
                        ...newContractForm,
                        partnerInfo: { ...newContractForm.partnerInfo, representativeName: e.target.value },
                      })
                    }
                    placeholder="Họ và tên người đại diện"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Chức Vụ</label>
                  <input
                    type="text"
                    value={newContractForm.partnerInfo.representativeTitle}
                    onChange={(e) =>
                      setNewContractForm({
                        ...newContractForm,
                        partnerInfo: { ...newContractForm.partnerInfo, representativeTitle: e.target.value },
                      })
                    }
                    placeholder="Giám đốc / Tổng Giám đốc / Theo GUQ..."
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Điện Thoại Liên Hệ</label>
                  <input
                    type="text"
                    value={newContractForm.partnerInfo.phone}
                    onChange={(e) =>
                      setNewContractForm({
                        ...newContractForm,
                        partnerInfo: { ...newContractForm.partnerInfo, phone: e.target.value },
                      })
                    }
                    placeholder="Số điện thoại đối tác"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>
            </div>

            {/* Ngày nhận, Hạn trả ý kiến, Người đề xuất, Độ mật */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Người Đề Xuất</label>
                <input
                  type="text"
                  value={newContractForm.requester}
                  onChange={(e) => setNewContractForm({ ...newContractForm, requester: e.target.value })}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Ngày Nhận Hồ Sơ</label>
                <input
                  type="text"
                  value={newContractForm.receivedAt}
                  onChange={(e) => setNewContractForm({ ...newContractForm, receivedAt: e.target.value })}
                  placeholder="dd/mm/yyyy"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Hạn Trả Ý Kiến (Mặc định +48h)</label>
                <input
                  type="text"
                  value={newContractForm.feedbackDueDate}
                  onChange={(e) => setNewContractForm({ ...newContractForm, feedbackDueDate: e.target.value })}
                  placeholder="Tự tính +48h nếu để trống"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Phân Quyền Bảo Mật</label>
                <select
                  value={newContractForm.confidentiality}
                  onChange={(e) => setNewContractForm({ ...newContractForm, confidentiality: e.target.value as any })}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                >
                  <option value="DEPT_AND_LEGAL">Bộ phận &amp; Pháp chế</option>
                  <option value="STRICT_CONFIDENTIAL">🔒 Bảo mật cao (HĐ nhạy cảm)</option>
                  <option value="PUBLIC">Công khai nội bộ</option>
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">Yêu Cầu Soạn Thảo / Ghi Chú Rủi Ro Cần Pháp Chế Lưu Ý</label>
              <textarea
                value={newContractForm.riskNotes}
                onChange={(e) => setNewContractForm({ ...newContractForm, riskNotes: e.target.value })}
                rows={2}
                placeholder="Ghi rõ điều khoản thanh toán, bảo lãnh thầu, phạt chậm giao hàng, điều kiện đặt máy cần Pháp chế soạn hoặc thẩm định..."
                className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white resize-none"
              />
            </div>

            {/* FILE ATTACHMENTS DROPZONE & PREVIEW SECTION */}
            <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Paperclip className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Đính Kèm Dự Thảo Hợp Đồng / GPKD / Hồ Sơ Đầu Vào (PDF, Word, Excel, Ảnh Scan)</span>
                </label>
              </div>

              <label className="flex flex-col items-center justify-center p-4 border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-emerald-500 rounded-2xl cursor-pointer bg-slate-50 dark:bg-slate-800/40 hover:bg-emerald-50/30 transition-all">
                <Upload className="w-6 h-6 text-slate-400 mb-1" />
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Nhấp hoặc kéo thả file dự thảo hợp đồng vào đây
                </span>
                <span className="text-[10px] text-slate-400 mt-0.5">
                  Hỗ trợ .PDF, .DOCX, .XLSX, .PNG, .JPG (Xem trực tiếp &amp; tải về máy 1 chạm)
                </span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.zip,.rar,.7z"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>

              {newContractForm.attachments.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[10px] font-bold text-slate-500 uppercase">
                    Đã đính kèm ({newContractForm.attachments.length} tệp tin):
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto">
                    {newContractForm.attachments.map((file) => (
                      <div
                        key={file.id}
                        className="flex items-center justify-between p-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs shadow-2xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-8 h-7 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-bold text-[11px] flex items-center justify-center shrink-0">
                            FILE
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-slate-800 dark:text-slate-200 truncate text-[11px]">
                              {file.name}
                            </div>
                            <div className="text-[11px] text-slate-400">{file.size}</div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveAttachment(file.id)}
                          className="p-1 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => closeEditor("contract")}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-bold rounded-xl text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl text-xs shadow-md shadow-emerald-600/20 cursor-pointer"
              >
                {editing?.kind === "contract" ? "Lưu thay đổi hồ sơ" : "Gửi Yêu Cầu Sang GĐ 2 (Dự thảo Pháp chế - SLA 48h)"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* MODAL: PHÂN CÔNG PHỤ TRÁCH PHÁP CHẾ VĂN PHÒNG (BÁN HÀNG) & NHÀ XƯỞNG (MUA HÀNG) - MỤC 6 ĐỀ NGHỊ */}
      {isConfigAssigneeModalOpen && (
        <Modal
          isOpen={isConfigAssigneeModalOpen}
          onClose={() => setIsConfigAssigneeModalOpen(false)}
          title="Phân Công Đầu Mối Phụ Trách Pháp Chế (Văn Phòng & Nhà Xưởng)"
          size="lg"
        >
          <div className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-400">
              Hệ thống tự động gán người thực thi cho <strong>Giai đoạn 2 (Dự thảo HĐ - 48h)</strong>, <strong>Giai đoạn 4 (Xác nhận cuối - 24h)</strong> và <strong>Giai đoạn 5 (Trình ký - 168h)</strong> theo luồng Bán hàng (Văn phòng) hoặc Mua hàng (Nhà xưởng):
            </p>
            <div className="space-y-3">
              <div>
                <label className="font-bold text-slate-800 dark:text-slate-200 block mb-1">
                  1. Phụ trách Pháp chế Văn phòng (Bán hàng &amp; Mua hàng Kinh doanh - VP):
                </label>
                <input
                  type="text"
                  list="legal-staff-datalist"
                  value={legalAssigneesConfig.vpSalesLawyer}
                  onChange={(e) =>
                    setLegalAssigneesConfig((prev) => ({ ...prev, vpSalesLawyer: e.target.value }))
                  }
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-emerald-800 dark:text-emerald-300"
                />
              </div>
              <div>
                <label className="font-bold text-slate-800 dark:text-slate-200 block mb-1">
                  2. Phụ trách Pháp chế Nhà xưởng (Mua hàng Cung ứng &amp; Sản xuất - NX):
                </label>
                <input
                  type="text"
                  list="legal-staff-datalist"
                  value={legalAssigneesConfig.nxPurchaseLawyer}
                  onChange={(e) =>
                    setLegalAssigneesConfig((prev) => ({ ...prev, nxPurchaseLawyer: e.target.value }))
                  }
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-teal-800 dark:text-teal-300"
                />
              </div>
              <datalist id="legal-staff-datalist">
                <option value="Thương" />
                <option value="Lý Ngọc Băng" />
                {allPersonnelList.map((p: any) => (
                  <option key={p.id || p.full_name} value={p.full_name} />
                ))}
              </datalist>
            </div>
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsConfigAssigneeModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-bold cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="button"
                onClick={async () => {
                  await saveLegalConfig(legalAssigneesConfig);
                  setIsConfigAssigneeModalOpen(false);
                }}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"
              >
                Lưu Phân Công
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* MODAL: TẠO / SỬA CÔNG VĂN KHÁCH HÀNG (QT-PKD-05) & GIẤY TỜ PHÁP LÝ / LOA (QT-NB-47) */}
      {isNewDispatchModalOpen && (
        <Modal
          isOpen={isNewDispatchModalOpen}
          onClose={() => closeEditor("dispatch")}
          title={
            editing?.kind === "dispatch"
              ? "Cập Nhật Hồ Sơ Công Văn / Giấy Tờ Pháp Lý"
              : "Tạo Yêu Cầu Thẩm Định Công Văn Khách Hàng (QT-PKD-05) / Giấy Tờ Pháp Lý (QT-NB-47)"
          }
          size="3xl"
        >
          <form onSubmit={handleCreateDispatch} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Quy Trình Áp Dụng *</label>
                <select
                  value={newDispatchForm.processType}
                  onChange={(e) => {
                    const pt = e.target.value as OfficialDispatchOrLoaItem["processType"];
                    setNewDispatchForm((prev) => ({
                      ...prev,
                      processType: pt,
                      docKind:
                        pt === "QT_NB_47_GIAY_TO_PHAP_LY"
                          ? "Giấy ủy quyền bán hàng (LOA)"
                          : "Công văn gửi Khách hàng / Bệnh viện",
                    }));
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold"
                >
                  <option value="QT_PKD_05_CONG_VAN_KHACH_HANG">QT-PKD-05: Thông báo &amp; Công văn gửi Khách hàng</option>
                  <option value="QT_NB_47_GIAY_TO_PHAP_LY">QT-NB-47: Thẩm định Giấy phép bán hàng &amp; Ủy quyền (LOA)</option>
                </select>
              </div>
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Loại Văn Bản *</label>
                <select
                  value={newDispatchForm.docKind}
                  onChange={(e) => setNewDispatchForm({ ...newDispatchForm, docKind: e.target.value as any })}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold"
                >
                  <option value="Công văn gửi Khách hàng / Bệnh viện">Công văn gửi Khách hàng / Bệnh viện</option>
                  <option value="Thông báo thay đổi / Đính chính kỹ thuật">Thông báo thay đổi / Đính chính kỹ thuật</option>
                  <option value="Công văn giải trình / Phản hồi thầu">Công văn giải trình / Phản hồi thầu</option>
                  <option value="Giấy ủy quyền bán hàng (LOA)">Giấy ủy quyền bán hàng (LOA)</option>
                  <option value="Giấy phép bán hàng / Lưu hành">Giấy phép bán hàng / Lưu hành</option>
                  <option value="Hồ sơ pháp lý đối tác khác">Hồ sơ pháp lý đối tác khác</option>
                </select>
              </div>
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Mã Hồ Sơ</label>
                <input
                  type="text"
                  value={newDispatchForm.code}
                  onChange={(e) => setNewDispatchForm({ ...newDispatchForm, code: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Tiêu Đề Công Văn / Giấy Ủy Quyền *</label>
                <input
                  type="text"
                  value={newDispatchForm.title}
                  onChange={(e) => setNewDispatchForm({ ...newDispatchForm, title: e.target.value })}
                  placeholder="VD: Công văn thông báo quy cách đóng gói mới / Giấy ủy quyền dự thầu BV..."
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                  required
                />
              </div>
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Kính Gửi (Khách Hàng / Bệnh Viện / Đối Tác) *</label>
                <input
                  type="text"
                  value={newDispatchForm.recipientCustomer}
                  onChange={(e) => setNewDispatchForm({ ...newDispatchForm, recipientCustomer: e.target.value })}
                  placeholder="VD: Bệnh viện Đại học Y Dược TP.HCM"
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Người Đề Xuất</label>
                <input
                  type="text"
                  value={newDispatchForm.requester}
                  onChange={(e) => setNewDispatchForm({ ...newDispatchForm, requester: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                />
              </div>
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Phụ Trách Pháp Chế</label>
                <input
                  type="text"
                  list="legal-staff-datalist"
                  value={newDispatchForm.assignedLawyer}
                  onChange={(e) => setNewDispatchForm({ ...newDispatchForm, assignedLawyer: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-emerald-700 dark:text-emerald-400"
                />
              </div>
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Hạn Cần Ban Hành</label>
                <input
                  type="text"
                  value={newDispatchForm.dueAt}
                  onChange={(e) => setNewDispatchForm({ ...newDispatchForm, dueAt: e.target.value })}
                  placeholder="dd/mm/yyyy"
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono"
                />
              </div>
            </div>

            <div>
              <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Lý Do &amp; Trích Yếu Nội Dung Cần Thẩm Định *</label>
              <textarea
                value={newDispatchForm.summary}
                onChange={(e) => setNewDispatchForm({ ...newDispatchForm, summary: e.target.value })}
                rows={2}
                placeholder="Tóm tắt mục đích phát hành công văn hoặc phạm vi ủy quyền..."
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                required
              />
            </div>

            <div>
              <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Nội Dung Toàn Văn Dự Thảo (Có thể xuất trực tiếp ra file Word .DOC)</label>
              <textarea
                value={newDispatchForm.contentBody}
                onChange={(e) => setNewDispatchForm({ ...newDispatchForm, contentBody: e.target.value })}
                rows={4}
                placeholder="Nhập nội dung chi tiết công văn / điều khoản giấy ủy quyền..."
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono"
              />
            </div>

            <div className="space-y-2">
              <label className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5 text-teal-600" />
                <span>Tệp Đính Kèm (Công văn / giấy tờ cần thẩm định)</span>
              </label>
              <label
                className={`flex flex-col items-center justify-center p-4 border-2 border-dashed rounded-2xl transition-all ${
                  dispatchUploading === "form"
                    ? "border-teal-400 bg-teal-50/40 dark:bg-teal-950/20 cursor-wait"
                    : "border-slate-300 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-800/40 cursor-pointer"
                }`}
              >
                <Upload className="w-6 h-6 text-slate-400 mb-1" />
                <span className="font-bold text-slate-700 dark:text-slate-300">
                  {dispatchUploading === "form" ? "Đang tải tệp lên máy chủ..." : "Nhấp để chọn tệp (chọn được nhiều tệp)"}
                </span>
                <span className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">PDF, Word (.doc, .docx), ảnh chụp / scan (.jpg, .png...)</span>
                <input
                  type="file"
                  multiple
                  accept={DISPATCH_ATTACH_ACCEPT}
                  onChange={handleDispatchFormFiles}
                  disabled={dispatchUploading === "form"}
                  className="hidden"
                />
              </label>
              {(newDispatchForm.attachments || []).length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase">
                    Tệp đính kèm ({newDispatchForm.attachments.length}):
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto">
                    {newDispatchForm.attachments.map((file) =>
                      renderDispatchFileRow(file, () =>
                        setNewDispatchForm((prev) => ({
                          ...prev,
                          attachments: prev.attachments.filter((f) => f.id !== file.id),
                        }))
                      )
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => closeEditor("dispatch")}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 font-bold cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={dispatchUploading === "form"}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer disabled:opacity-60 disabled:cursor-wait"
              >
                {editing?.kind === "dispatch" ? "Lưu thay đổi" : "Gửi Pháp Chế Thẩm Định"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* MODAL: XỬ LÝ & PHÊ DUYỆT CÔNG VĂN / GIẤY ỦY QUYỀN (QT-NB-47 & QT-PKD-05) */}
      {isDispatchDetailModalOpen && selectedDispatch && (
        <Modal
          isOpen={isDispatchDetailModalOpen}
          onClose={() => setIsDispatchDetailModalOpen(false)}
          title={`Thẩm Định & Ban Hành (${selectedDispatch.processType === "QT_NB_47_GIAY_TO_PHAP_LY" ? "QT-NB-47" : "QT-PKD-05"}): ${selectedDispatch.code}`}
          size="3xl"
        >
          <div className="space-y-4 text-xs">
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">{selectedDispatch.code}</span>
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-bold text-[10px]">
                  {selectedDispatch.docKind}
                </span>
              </div>
              <div className="text-sm font-black text-slate-900 dark:text-white">{selectedDispatch.title}</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                <div><span className="text-slate-400">Kính gửi:</span> <strong>{selectedDispatch.recipientCustomer}</strong></div>
                <div><span className="text-slate-400">Người đề xuất:</span> <strong>{selectedDispatch.requester} ({selectedDispatch.department})</strong></div>
                <div><span className="text-slate-400">Pháp chế:</span> <strong className="text-emerald-700 dark:text-emerald-400">{selectedDispatch.assignedLawyer}</strong></div>
              </div>
              <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                <div className="font-bold text-slate-700 dark:text-slate-300">Trích yếu &amp; Nội dung:</div>
                <div className="text-slate-600 dark:text-slate-300 mt-0.5 whitespace-pre-line">
                  {selectedDispatch.contentBody || selectedDispatch.summary}
                </div>
              </div>
            </div>

            <div className="p-3 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Paperclip className="w-3.5 h-3.5 text-teal-600" />
                  Tệp đính kèm ({(selectedDispatch.attachments || []).length})
                </div>
                {canEditDispatchFiles(selectedDispatch) && (
                  <label
                    className={`px-2.5 py-1 rounded-lg border font-bold flex items-center gap-1 ${
                      dispatchUploading === "detail"
                        ? "border-teal-300 text-teal-600 cursor-wait"
                        : "border-teal-300 dark:border-teal-800 text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 cursor-pointer"
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {dispatchUploading === "detail" ? "Đang tải..." : "Thêm tệp"}
                    <input
                      type="file"
                      multiple
                      accept={DISPATCH_ATTACH_ACCEPT}
                      onChange={handleDetailDispatchFiles}
                      disabled={dispatchUploading === "detail"}
                      className="hidden"
                    />
                  </label>
                )}
              </div>
              {(selectedDispatch.attachments || []).length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(selectedDispatch.attachments || []).map((file) =>
                    renderDispatchFileRow(
                      file,
                      canEditDispatchFiles(selectedDispatch) ? () => handleRemoveDispatchFile(selectedDispatch, file) : undefined
                    )
                  )}
                </div>
              ) : (
                <div className="text-slate-500 dark:text-slate-400">Chưa có tệp đính kèm.</div>
              )}
            </div>

            <div className="grid grid-cols-4 gap-2">
              {[
                { step: 1, name: "1. Yêu cầu thẩm định" },
                { step: 2, name: "2. Pháp chế rà soát" },
                { step: 3, name: "3. Trình ký & Đóng dấu" },
                { step: 4, name: "4. Cấp số & Phát hành" },
              ].map((st) => (
                <div
                  key={st.step}
                  className={`p-2.5 rounded-xl border text-center font-bold ${
                    selectedDispatch.status === "DA_BAN_HANH" || st.step < selectedDispatch.currentStep
                      ? "bg-emerald-50 border-emerald-300 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                      : st.step === selectedDispatch.currentStep
                      ? "bg-blue-50 border-2 border-blue-500 text-blue-800 dark:bg-blue-950/60 dark:text-blue-200"
                      : "bg-slate-50 border-slate-200 text-slate-400 dark:bg-slate-800/40"
                  }`}
                >
                  {st.name}
                </div>
              ))}
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={dispatchDecisionNote}
                onChange={(e) => setDispatchDecisionNote(e.target.value)}
                placeholder="Nhập ý kiến thẩm định pháp lý / Số công văn chính thức..."
                className="flex-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
              />
              <button
                type="button"
                onClick={() =>
                  handleDownloadAsWordDoc({
                    code: selectedDispatch.officialDispatchNumber || selectedDispatch.code,
                    title: selectedDispatch.title,
                    type: selectedDispatch.docKind,
                    partnerName: selectedDispatch.recipientCustomer,
                    summary: selectedDispatch.summary,
                    customContent: selectedDispatch.contentBody,
                  })
                }
                className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" /> Tải File Word (.DOC)
              </button>
            </div>

            {(selectedDispatch.history || []).length > 0 && (
              <details className="rounded-2xl border border-slate-200 dark:border-slate-700 p-3">
                <summary className="font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                  Nhật ký xử lý hồ sơ ({(selectedDispatch.history || []).length})
                </summary>
                <ul className="mt-2 space-y-1.5 max-h-48 overflow-y-auto">
                  {(selectedDispatch.history || []).map((h, i) => (
                    <li key={`${h.time}-${i}`} className="text-[11px] text-slate-600 dark:text-slate-300">
                      <span className="font-mono text-slate-500 dark:text-slate-400">{h.time}</span> •{" "}
                      <strong>{h.actor}</strong>: {h.action}
                      {h.note ? <span className="text-slate-500 dark:text-slate-400"> — {h.note}</span> : null}
                    </li>
                  ))}
                </ul>
              </details>
            )}

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() =>
                  handleAdvanceDispatchStep(
                    selectedDispatch,
                    1,
                    "CAN_BO_SUNG",
                    "Yêu cầu người đề xuất bổ sung / chỉnh sửa thông tin"
                  )
                }
                className="px-3 py-2 rounded-xl bg-amber-50 text-amber-800 border border-amber-300 font-bold cursor-pointer"
              >
                ↩ Yêu Cầu Bổ Sung
              </button>
              <div className="flex items-center gap-2">
                {selectedDispatch.currentStep < 3 && (
                  <button
                    type="button"
                    onClick={() =>
                      handleAdvanceDispatchStep(
                        selectedDispatch,
                        3,
                        "DANG_XU_LY",
                        "Pháp chế xác nhận đạt chuẩn → Chuyển Bước 3: Trình lãnh đạo ký & đóng dấu"
                      )
                    }
                    className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer"
                  >
                    Xác Nhận Pháp Lý → Trình Ký (Bước 3)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    handleAdvanceDispatchStep(
                      selectedDispatch,
                      4,
                      "DA_BAN_HANH",
                      "Hoàn tất ký đóng dấu & Ban hành chính thức cho Khách hàng"
                    )
                  }
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer flex items-center gap-1"
                >
                  <Check className="w-4 h-4" /> Ban Hành &amp; Cấp Số (Bước 4/4)
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* MODAL: UPLOAD LEGAL DOCUMENT / STANDARD FORM */}
      {isNewDocModalOpen && (
        <Modal
          isOpen={isNewDocModalOpen}
          onClose={() => closeEditor("doc")}
          title={editing?.kind === "doc" ? "Sửa hồ sơ (lưu lại thay đổi)" : "Tải Lên Văn Bản Pháp Quy & Biểu Mẫu Chuẩn Hóa"}
          size="2xl"
        >
          <form onSubmit={handleCreateDocument} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Số Hiệu Văn Bản / Mã Biểu Mẫu
                </label>
                <input
                  type="text"
                  value={newDocForm.code}
                  onChange={(e) => setNewDocForm({ ...newDocForm, code: e.target.value })}
                  placeholder="ví dụ: 98/2021/NĐ-CP hoặc BM-HD-01"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Phân Loại Văn Bản
                </label>
                <select
                  value={newDocForm.category}
                  onChange={(e) =>
                    setNewDocForm({
                      ...newDocForm,
                      category: e.target.value as LegalDocument["category"]
                    })
                  }
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                >
                  <option value="Nghị Định &amp; Luật">Nghị Định &amp; Luật</option>
                  <option value="Thông Tư Bộ Y Tế">Thông Tư Bộ Y Tế</option>
                  <option value="Tiêu Chuẩn ISO/TCVN">Tiêu Chuẩn ISO / TCVN</option>
                  <option value="Biểu Mẫu Chuẩn ABT">Biểu Mẫu Chuẩn ABT</option>
                  <option value="Hồ Sơ Pháp Lý">Hồ Sơ Pháp Lý</option>
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Tiêu Đề / Tên Văn Bản Đầy Đủ
              </label>
              <input
                type="text"
                value={newDocForm.title}
                onChange={(e) => setNewDocForm({ ...newDocForm, title: e.target.value })}
                placeholder="ví dụ: Nghị định Quản lý trang thiết bị y tế hoặc Biểu mẫu HĐ mua sắm IVD"
                className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Cơ Quan Ban Hành / Ban Hành Bởi
                </label>
                <input
                  type="text"
                  value={newDocForm.issuingBody}
                  onChange={(e) => setNewDocForm({ ...newDocForm, issuingBody: e.target.value })}
                  placeholder="ví dụ: Chính Phủ, Bộ Y Tế hoặc Ban Pháp Chế ABT"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Ngày Ban Hành / Có Hiệu Lực
                </label>
                <input
                  type="text"
                  value={newDocForm.effectiveDate}
                  onChange={(e) => setNewDocForm({ ...newDocForm, effectiveDate: e.target.value })}
                  placeholder="dd/mm/yyyy"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white font-mono"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Trích Yếu / Tóm Tắt Quy Định Áp Dụng
              </label>
              <textarea
                value={newDocForm.summary}
                onChange={(e) => setNewDocForm({ ...newDocForm, summary: e.target.value })}
                rows={3}
                placeholder="Tóm tắt phạm vi điều chỉnh, các điều khoản trọng tâm liên quan đến thiết bị IVD, quy chuẩn chất lượng hoặc lưu ý áp dụng..."
                className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white resize-none"
              />
            </div>

            {/* File Upload Dropzone for Legal Documents */}
            <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5 text-teal-600" />
                <span>Đính Kèm Tệp Toàn Văn (PDF, Word DOCX, Bản Scan)</span>
              </label>

              <label className="flex flex-col items-center justify-center p-4 border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-teal-500 dark:hover:border-teal-500 rounded-2xl cursor-pointer bg-slate-50 dark:bg-slate-800/40 hover:bg-teal-50/20 transition-all">
                <Upload className="w-6 h-6 text-slate-400 mb-1" />
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Nhấp hoặc kéo thả tệp văn bản vào đây
                </span>
                <span className="text-[10px] text-slate-400 mt-0.5">
                  Hỗ trợ tệp .PDF, .DOC, .DOCX, hình ảnh scan (Có thể đọc trực tiếp trong hệ thống không cần tải về)
                </span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.zip,.rar,.7z"
                  onChange={handleDocFileUpload}
                  className="hidden"
                />
              </label>

              {newDocForm.attachments.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[10px] font-bold text-slate-500 uppercase">
                    Tệp đính kèm ({newDocForm.attachments.length}):
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-36 overflow-y-auto">
                    {newDocForm.attachments.map((file) => (
                      <div
                        key={file.id}
                        className="flex items-center justify-between p-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-8 h-7 rounded bg-teal-100 dark:bg-teal-950 text-teal-700 dark:text-teal-300 font-bold text-[11px] flex items-center justify-center shrink-0">
                            DOC
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-slate-800 dark:text-slate-200 truncate text-[11px]">
                              {file.name}
                            </div>
                            <div className="text-[11px] text-slate-400">{file.size}</div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setNewDocForm((prev) => ({
                              ...prev,
                              attachments: prev.attachments.filter((f) => f.id !== file.id)
                            }))
                          }
                          className="p-1 text-slate-400 hover:text-rose-600 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsNewDocModalOpen(false)}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-bold rounded-xl text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-2 bg-teal-600 hover:bg-teal-500 text-white font-bold rounded-xl text-xs shadow-md shadow-teal-600/20 cursor-pointer"
              >
                {editing?.kind === "doc" ? "Lưu thay đổi" : "Lưu & Xuất Bản Văn Bản"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* MODAL: CREATE NEW TENDER DOSSIER */}
      {isNewTenderModalOpen && (
        <Modal
          isOpen={isNewTenderModalOpen}
          onClose={() => closeEditor("tender")}
          title={editing?.kind === "tender" ? "Sửa hồ sơ (lưu lại thay đổi)" : "Khởi Tạo Hồ Sơ Pháp Lý Đấu Thầu Y Tế"}
          size="2xl"
        >
          <form onSubmit={handleCreateTender} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Mã Hồ Sơ Thầu
                </label>
                <input
                  type="text"
                  value={newTenderForm.code}
                  onChange={(e) => setNewTenderForm({ ...newTenderForm, code: e.target.value })}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Hạn Chót Nộp Hồ Sơ
                </label>
                <input
                  type="text"
                  value={newTenderForm.submissionDeadline}
                  onChange={(e) => setNewTenderForm({ ...newTenderForm, submissionDeadline: e.target.value })}
                  placeholder="dd/mm/yyyy"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                  required
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Bệnh Viện / Cơ Sở Y Tế Mời Thầu
              </label>
              <input
                type="text"
                value={newTenderForm.hospitalName}
                onChange={(e) => setNewTenderForm({ ...newTenderForm, hospitalName: e.target.value })}
                placeholder="ví dụ: Bệnh Viện Quân Y 175 hoặc Bệnh Viện Chợ Rẫy"
                className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                required
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Tên Gói Thầu &amp; Phạm Vi Cung Cấp
              </label>
              <input
                type="text"
                value={newTenderForm.packageName}
                onChange={(e) => setNewTenderForm({ ...newTenderForm, packageName: e.target.value })}
                placeholder="ví dụ: Gói thầu mua sắm Hóa chất sinh học phân tử &amp; Hệ thống xét nghiệm PCR năm 2026"
                className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Giá Dự Thầu Dự Kiến
                </label>
                <input
                  type="text"
                  value={newTenderForm.bidValue}
                  onChange={(e) => setNewTenderForm({ ...newTenderForm, bidValue: e.target.value })}
                  placeholder="ví dụ: 5.200.000.000 VNĐ"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Luật Sư / Chuyên Viên Rà Soát
                </label>
                <input
                  type="text"
                  value={newTenderForm.assignedLawyer}
                  onChange={(e) => setNewTenderForm({ ...newTenderForm, assignedLawyer: e.target.value })}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>

            {/* Checklist Pre-selection */}
            <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 block">
                  Tiêu Chí Pháp Lý Bắt Buộc (Luật Đấu Thầu 22/2023):
                </label>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {factoryBridge.coas.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const c = factoryBridge.coas[0];
                        setNewTenderForm(prev => ({
                          ...prev,
                          checklist: { ...prev.checklist, iso13485: true, gdpGspColdChain: true },
                          notes: `${prev.notes ? prev.notes + "\n" : ""}[Đính kèm COA Nhà máy] ${c.code} (Lô ${c.lot_code} — ${c.item_name})`,
                        }));
                        showToast("success", `Đã trích xuất & đính kèm COA ${c.code} từ Phòng QA/QC!`);
                      }}
                      className="px-2 py-0.5 rounded-lg bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold cursor-pointer"
                    >
                      + Đính kèm COA xuất xưởng ({factoryBridge.coas[0].code})
                    </button>
                  )}
                  {factoryBridge.controlled_docs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const doc = factoryBridge.controlled_docs[0];
                        setNewTenderForm(prev => ({
                          ...prev,
                          checklist: { ...prev.checklist, circulationLicense: true, iso13485: true },
                          notes: `${prev.notes ? prev.notes + "\n" : ""}[Hồ sơ QMS ISO 13485] ${doc.code} v${doc.doc_version}: ${doc.title}`,
                        }));
                        showToast("success", `Đã liên kết tài liệu ISO 13485 (${doc.code}) từ Khối Kỹ Thuật!`);
                      }}
                      className="px-2 py-0.5 rounded-lg bg-teal-100 hover:bg-teal-200 dark:bg-teal-950 text-teal-700 dark:text-teal-300 text-[10px] font-bold cursor-pointer"
                    >
                      + Gắn Hồ sơ ISO 13485 ({factoryBridge.controlled_docs[0].code})
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                {[
                  { key: "circulationLicense", label: "1. Giấy phép lưu hành Bộ Y Tế" },
                  { key: "loaAuthorization", label: "2. Thư ủy quyền hãng (LOA)" },
                  { key: "iso13485", label: "3. Chứng chỉ ISO 13485:2016" },
                  { key: "financialReport", label: "4. Báo cáo tài chính đã kiểm toán" },
                  { key: "gdpGspColdChain", label: "5. Cam kết Cold Chain &amp; GDP/GSP" }
                ].map((item) => (
                  <label key={item.key} className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={(newTenderForm.checklist as any)[item.key]}
                      onChange={(e) =>
                        setNewTenderForm({
                          ...newTenderForm,
                          checklist: {
                            ...newTenderForm.checklist,
                            [item.key]: e.target.checked
                          }
                        })
                      }
                      className="rounded text-blue-600 focus:ring-blue-500"
                    />
                    <span className="text-[11px] text-slate-700 dark:text-slate-300">{item.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* File Upload Dropzone for Tender Dossier */}
            <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5 text-blue-600" />
                <span>Đính Kèm Tài Liệu Hồ Sơ Thầu (HSMT, LOA, ISO, Scan Đóng Dấu)</span>
              </label>

              <label className="flex flex-col items-center justify-center p-4 border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-500 rounded-2xl cursor-pointer bg-slate-50 dark:bg-slate-800/40 hover:bg-blue-50/20 transition-all">
                <Upload className="w-6 h-6 text-slate-400 mb-1" />
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Nhấp hoặc kéo thả file hồ sơ dự thầu vào đây
                </span>
                <span className="text-[10px] text-slate-400 mt-0.5">
                  Hỗ trợ .PDF, .DOCX, .XLSX (Đọc trực tiếp trong ứng dụng không cần tải về)
                </span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.zip,.rar,.7z"
                  onChange={handleTenderFileUpload}
                  className="hidden"
                />
              </label>

              {newTenderForm.attachments.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[10px] font-bold text-slate-500 uppercase">
                    Tệp đính kèm ({newTenderForm.attachments.length}):
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-36 overflow-y-auto">
                    {newTenderForm.attachments.map((file) => (
                      <div
                        key={file.id}
                        className="flex items-center justify-between p-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-8 h-7 rounded bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 font-bold text-[11px] flex items-center justify-center shrink-0">
                            FILE
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-slate-800 dark:text-slate-200 truncate text-[11px]">
                              {file.name}
                            </div>
                            <div className="text-[11px] text-slate-400">{file.size}</div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setNewTenderForm((prev) => ({
                              ...prev,
                              attachments: prev.attachments.filter((f) => f.id !== file.id)
                            }))
                          }
                          className="p-1 text-slate-400 hover:text-rose-600 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsNewTenderModalOpen(false)}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-bold rounded-xl text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-xl text-xs shadow-md shadow-blue-600/20 cursor-pointer"
              >
                {editing?.kind === "tender" ? "Lưu thay đổi" : "Tạo Hồ Sơ Thầu"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* MODAL: TENDER EVALUATION MODAL */}
      {isTenderModalOpen && selectedTender && (
        <Modal
          isOpen={isTenderModalOpen}
          onClose={() => setIsTenderModalOpen(false)}
          title={`Thẩm Định Hồ Sơ Đấu Thầu: ${selectedTender.code}`}
          size="2xl"
        >
          <div className="space-y-4">
            <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="text-xs font-mono font-bold text-blue-600">{selectedTender.code}</div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">
                {selectedTender.packageName}
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs pt-1 text-slate-600 dark:text-slate-400">
                <div>
                  <span className="text-slate-400">Bên mời thầu:</span>{" "}
                  <strong className="text-slate-800 dark:text-slate-200">{selectedTender.hospitalName}</strong>
                </div>
                <div>
                  <span className="text-slate-400">Giá trị dự thầu:</span>{" "}
                  <strong className="text-emerald-600 font-mono">{selectedTender.bidValue}</strong>
                </div>
                <div>
                  <span className="text-slate-400">Hạn chót nộp:</span>{" "}
                  <strong className="text-slate-800 dark:text-slate-200">{selectedTender.submissionDeadline}</strong>
                </div>
                <div>
                  <span className="text-slate-400">Luật sư phụ trách:</span>{" "}
                  <strong className="text-slate-800 dark:text-slate-200">{selectedTender.assignedLawyer}</strong>
                </div>
              </div>
            </div>

            {/* Checklist evaluation */}
            <div className="p-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                Kết Quả Rà Soát 5 Tiêu Chí Pháp Lý
              </div>
              <div className="space-y-2">
                {[
                  { key: "circulationLicense", label: "Giấy phép lưu hành Bộ Y Tế", ok: selectedTender.checklist.circulationLicense },
                  { key: "loaAuthorization", label: "Thư ủy quyền bán hàng từ hãng (LOA)", ok: selectedTender.checklist.loaAuthorization },
                  { key: "iso13485", label: "Chứng chỉ hệ thống chất lượng ISO 13485:2016", ok: selectedTender.checklist.iso13485 },
                  { key: "financialReport", label: "Báo cáo tài chính kiểm toán 3 năm", ok: selectedTender.checklist.financialReport },
                  { key: "gdpGspColdChain", label: "Quy trình bảo quản chuỗi lạnh Cold Chain", ok: selectedTender.checklist.gdpGspColdChain }
                ].map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center justify-between p-2 rounded-xl bg-slate-50 dark:bg-slate-800/50 text-xs"
                  >
                    <span className="text-slate-700 dark:text-slate-300 font-medium">{item.label}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        item.ok
                          ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400"
                          : "bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-400"
                      }`}
                    >
                      {item.ok ? "✓ Đạt yêu cầu" : "✗ Chưa đạt / Cần bổ sung"}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Attachments Section */}
            <div className="p-3 bg-blue-50/50 dark:bg-blue-950/20 rounded-xl border border-blue-200 dark:border-blue-900 flex items-center justify-between">
              <div className="text-xs text-blue-900 dark:text-blue-300 font-medium flex items-center gap-1.5">
                <Paperclip className="w-4 h-4 text-blue-600" />
                <span>{selectedTender.attachments?.length || 0} tệp tài liệu trong hồ sơ thầu</span>
              </div>
              <button
                type="button"
                onClick={() =>
                  handleOpenDocViewer(
                    {
                      id: selectedTender.id,
                      code: selectedTender.code,
                      title: selectedTender.packageName,
                      type: "Hồ Sơ Đấu Thầu Y Tế",
                      partnerOrAgency: selectedTender.hospitalName,
                      date: selectedTender.submissionDeadline,
                      summary: selectedTender.notes,
                      attachments: selectedTender.attachments || []
                    },
                    selectedTender.attachments?.[0]?.id || "standard_contract"
                  )
                }
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Đọc Hồ Sơ Trực Tiếp</span>
              </button>
            </div>

            {/* Actions */}
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => handleUpdateTenderStatus(selectedTender.id, "CAN_BO_SUNG")}
                className="px-3.5 py-2 bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300 hover:bg-amber-100 rounded-xl text-xs font-bold cursor-pointer"
              >
                Yêu Cầu Bổ Sung Hồ Sơ
              </button>

              <button
                type="button"
                onClick={() => handleUpdateTenderStatus(selectedTender.id, "DAT_CHUAN")}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl text-xs shadow-md shadow-emerald-600/30 flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>Phê Duyệt Đạt Chuẩn Pháp Lý Dự Thầu</span>
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* MODAL: ADD MEDICAL LICENSE WITH FILE UPLOAD */}
      {isNewLicenseModalOpen && (
        <Modal
          isOpen={isNewLicenseModalOpen}
          onClose={() => closeEditor("license")}
          title={editing?.kind === "license" ? "Sửa hồ sơ (lưu lại thay đổi)" : "Đăng Ký Hồ Sơ Giấy Phép Lưu Hành Mới"}
          size="2xl"
        >
          <form onSubmit={handleCreateLicense} className="space-y-4">
            {factoryBridge.products.length > 0 && (
              <div className="p-2.5 rounded-xl bg-teal-50/70 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-teal-800 dark:text-teal-300">
                  🏭 Chọn nhanh Sản phẩm Kit / Thiết bị từ Danh mục Nhà máy ABT:
                </span>
                <select
                  defaultValue=""
                  onChange={(e) => {
                    const code = e.target.value;
                    if (!code) return;
                    const prod = factoryBridge.products.find((p: any) => p.code === code);
                    if (prod) {
                      setNewLicenseForm(prev => ({
                        ...prev,
                        productName: `${prod.name} (${prod.code})`,
                        deviceClass: prod.item_type === "DEVICE" ? "Loại B" : "Loại C",
                        manufacturer: "Công ty TNHH Giải pháp Y sinh ABT (Nhà máy ISO 13485)",
                        origin: "Việt Nam",
                        notes: `Liên kết mã sản phẩm nhà máy: ${prod.code} (${prod.item_type}) — Bảo quản: ${prod.storage_temp || "Tiêu chuẩn"}`,
                      }));
                    }
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-teal-300 dark:border-teal-700 text-xs text-slate-900 dark:text-white font-semibold"
                >
                  <option value="">-- Chọn Kit / Máy từ Khối Kỹ Thuật --</option>
                  {factoryBridge.products.map((p: any) => (
                    <option key={p.id} value={p.code}>
                      [{p.item_type}] {p.code} — {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Số Công Bố / Số Lưu Hành
                </label>
                <input
                  type="text"
                  value={newLicenseForm.licenseNumber}
                  onChange={(e) => setNewLicenseForm({ ...newLicenseForm, licenseNumber: e.target.value })}
                  placeholder="ví dụ: 240001234/PCBB-BYT"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Phân Loại Rủi Ro IVD
                </label>
                <select
                  value={newLicenseForm.deviceClass}
                  onChange={(e) =>
                    setNewLicenseForm({
                      ...newLicenseForm,
                      deviceClass: e.target.value as MedicalLicense["deviceClass"]
                    })
                  }
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                >
                  <option value="Loại A">Loại A (Rủi ro rất thấp - Công bố SYT)</option>
                  <option value="Loại B">Loại B (Rủi ro thấp - Công bố SYT)</option>
                  <option value="Loại C">Loại C (Rủi ro trung bình - Cấp phép BYT)</option>
                  <option value="Loại D">Loại D (Rủi ro cao - Cấp phép BYT)</option>
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Tên Thiết Bị / Sinh Phẩm Chẩn Đoán IVD
              </label>
              <input
                type="text"
                value={newLicenseForm.productName}
                onChange={(e) => setNewLicenseForm({ ...newLicenseForm, productName: e.target.value })}
                placeholder="ví dụ: Hệ thống xét nghiệm Real-time PCR tự động ABT-9600"
                className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Nhà Sản Xuất
                </label>
                <input
                  type="text"
                  value={newLicenseForm.manufacturer}
                  onChange={(e) => setNewLicenseForm({ ...newLicenseForm, manufacturer: e.target.value })}
                  placeholder="ví dụ: ABT Diagnostics Lab Inc."
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Xuất Xứ (Quốc Gia)
                </label>
                <input
                  type="text"
                  value={newLicenseForm.origin}
                  onChange={(e) => setNewLicenseForm({ ...newLicenseForm, origin: e.target.value })}
                  placeholder="ví dụ: Đức / Mỹ / Việt Nam"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Cơ Quan Cấp Phép
                </label>
                <input
                  type="text"
                  value={newLicenseForm.agency}
                  onChange={(e) => setNewLicenseForm({ ...newLicenseForm, agency: e.target.value })}
                  placeholder="Bộ Y Tế / Sở Y Tế TP.HCM"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  Hạn Hiệu Lực
                </label>
                <input
                  type="text"
                  value={newLicenseForm.expiryDate}
                  onChange={(e) => setNewLicenseForm({ ...newLicenseForm, expiryDate: e.target.value })}
                  placeholder="dd/mm/yyyy"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <ExternalLink className="w-3.5 h-3.5 text-blue-600" />
                <span>Link hồ sơ lưu hành trên cổng Bộ Y tế</span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="url"
                  value={newLicenseForm.mohUrl}
                  onChange={(e) => setNewLicenseForm({ ...newLicenseForm, mohUrl: e.target.value })}
                  placeholder="Dán link trang hồ sơ, ví dụ: https://dmec.moh.gov.vn/..."
                  className="flex-1 px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white"
                />
                {/^https?:\/\//i.test(String(newLicenseForm.mohUrl || "").trim()) && (
                  <a
                    href={String(newLicenseForm.mohUrl).trim()}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 px-3 py-2 rounded-xl text-xs font-bold bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 hover:bg-blue-100"
                    title="Mở link để kiểm tra"
                  >
                    Mở thử ↗
                  </a>
                )}
              </div>
            </div>

            {/* File Upload Dropzone for License Certificate */}
            <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5 text-emerald-600" />
                <span>Đính Kèm Bản Scan Giấy Phép Lưu Hành / CFS Hợp Pháp Hóa</span>
              </label>

              <label className="flex flex-col items-center justify-center p-4 border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-emerald-500 rounded-2xl cursor-pointer bg-slate-50 dark:bg-slate-800/40 hover:bg-emerald-50/20 transition-all">
                <Upload className="w-6 h-6 text-slate-400 mb-1" />
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Nhấp hoặc kéo thả file scan giấy phép vào đây
                </span>
                <span className="text-[10px] text-slate-400 mt-0.5">
                  Hỗ trợ .PDF, .DOC, .DOCX, ảnh scan .PNG, .JPG (Đọc trực tiếp trong ứng dụng không cần tải về)
                </span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.zip,.rar,.7z"
                  onChange={handleLicenseFileUpload}
                  className="hidden"
                />
              </label>

              {newLicenseForm.attachments.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[10px] font-bold text-slate-500 uppercase">
                    Tệp đính kèm ({newLicenseForm.attachments.length}):
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-36 overflow-y-auto">
                    {newLicenseForm.attachments.map((file) => (
                      <div
                        key={file.id}
                        className="flex items-center justify-between p-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-8 h-7 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-bold text-[11px] flex items-center justify-center shrink-0">
                            LIC
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-slate-800 dark:text-slate-200 truncate text-[11px]">
                              {file.name}
                            </div>
                            <div className="text-[11px] text-slate-400">{file.size}</div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setNewLicenseForm((prev) => ({
                              ...prev,
                              attachments: prev.attachments.filter((f) => f.id !== file.id)
                            }))
                          }
                          className="p-1 text-slate-400 hover:text-rose-600 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsNewLicenseModalOpen(false)}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-bold rounded-xl text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl text-xs shadow-md shadow-emerald-600/20 cursor-pointer"
              >
                {editing?.kind === "license" ? "Lưu thay đổi" : "Đăng Ký Lưu Hành"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* MODAL: UNIVERSAL IN-APP DIRECT DOCUMENT & CONTRACT VIEWER */}
      {isViewerModalOpen && (viewerDoc || viewingContract) && (() => {
        const docToView = viewerDoc || {
          id: viewingContract!.id,
          code: viewingContract!.code,
          title: viewingContract!.title,
          type: viewingContract!.type,
          partnerOrAgency: viewingContract!.partnerName,
          date: viewingContract!.submitDate,
          summary: viewingContract!.riskNotes,
          attachments: viewingContract!.attachments || []
        };

        const isContractType =
          docToView.type.includes("Hợp đồng") ||
          docToView.type.includes("Bán hàng") ||
          docToView.type.includes("Mua hàng") ||
          docToView.type.includes("Đại Lý") ||
          docToView.type.includes("NDA");

        return (
          <Modal
            isOpen={isViewerModalOpen}
            onClose={() => setIsViewerModalOpen(false)}
            title={`Trình Đọc Văn Bản Số Hóa Trực Tiếp: ${docToView.code} - ${docToView.title}`}
            size="6xl"
          >
            <div className="space-y-4">
              {/* Top Toolbar */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 bg-slate-800/80 rounded-2xl border border-white/10">
                {/* Document Tabs */}
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
                  <button
                    type="button"
                    onClick={() => setActiveDocTab("standard_contract")}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer ${
                      activeDocTab === "standard_contract"
                        ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/30"
                        : "text-slate-300 hover:bg-white/10"
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>
                      {isContractType
                        ? "Văn Bản Hợp Đồng Chuẩn Hóa (A4)"
                        : "Trích Yếu Toàn Văn Số Hóa (A4)"}
                    </span>
                  </button>

                  {docToView.attachments?.map((att) => (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => setActiveDocTab(att.id)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer ${
                        activeDocTab === att.id
                          ? "bg-blue-600 text-white shadow-md shadow-blue-600/30"
                          : "text-slate-300 hover:bg-white/10"
                      }`}
                    >
                      <Paperclip className="w-3.5 h-3.5" />
                      <span className="max-w-[170px] truncate">{att.name}</span>
                    </button>
                  ))}
                </div>

                {/* View Tools */}
                <div className="flex items-center gap-2 shrink-0 self-end md:self-auto">
                  <div className="flex items-center bg-white/5 rounded-xl p-0.5 border border-white/10">
                    <button
                      type="button"
                      onClick={() => setViewerZoom((z) => Math.max(70, z - 10))}
                      className="p-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-lg cursor-pointer transition-colors"
                      title="Thu nhỏ"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-xs font-mono font-bold text-slate-200 px-2 min-w-[45px] text-center">
                      {viewerZoom}%
                    </span>
                    <button
                      type="button"
                      onClick={() => setViewerZoom((z) => Math.min(140, z + 10))}
                      className="p-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-lg cursor-pointer transition-colors"
                      title="Phóng to"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      handleDownloadAsWordDoc({
                        code: docToView.code,
                        title: docToView.title,
                        type: docToView.type,
                        partnerName: docToView.partnerOrAgency || "Đối tác",
                        partnerInfo: viewingContract?.partnerInfo,
                        value: viewingContract?.value,
                        summary: docToView.summary || "",
                        customContent: viewingContract?.contractContent,
                      })
                    }
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
                    title="Tải văn bản này về máy dưới dạng file Word (.DOC) để chỉnh sửa hoặc lưu trữ"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Tải Word (.DOC)</span>
                  </button>

                  {activeDocTab !== "standard_contract" && (() => {
                    const activeAtt = docToView.attachments?.find((a) => a.id === activeDocTab);
                    return activeAtt?.dataUrl ? (
                      <a
                        href={activeAtt.dataUrl}
                        download={activeAtt.name}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
                        title="Tải tệp đính kèm gốc về máy"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Tải Tệp Gốc</span>
                      </a>
                    ) : null;
                  })()}

                  <button
                    type="button"
                    onClick={() => {
                      if (activeDocTab === "standard_contract") {
                        printDomElementA4(
                          "legal-standard-contract-paper",
                          `${docToView.code} - ${docToView.title}`,
                          "portrait"
                        );
                        return;
                      }
                      const activeAtt = docToView.attachments?.find((a) => a.id === activeDocTab);
                      if (activeAtt?.dataUrl) {
                        const lowerName = (activeAtt.name || "").toLowerCase();
                        const lowerMime = (activeAtt.type || "").toLowerCase();
                        const lowerUrl = activeAtt.dataUrl.toLowerCase();
                        const isPdf =
                          lowerName.endsWith(".pdf") ||
                          lowerMime.includes("pdf") ||
                          lowerUrl.includes("application/pdf");
                        const isImg =
                          lowerMime.startsWith("image/") ||
                          /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(lowerName) ||
                          lowerUrl.startsWith("data:image/");
                        printAttachmentFromViewer({
                          url: activeAtt.dataUrl,
                          name: activeAtt.name,
                          isPdf,
                          isImg,
                          fallbackContainerId: "legal-attached-doc-paper",
                        });
                        return;
                      }
                      printDomElementA4(
                        "legal-attached-doc-paper",
                        `${docToView.code} - ${activeAtt?.name || docToView.title}`,
                        "portrait"
                      );
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
                    title="In văn bản / chứng từ trực tiếp (A4)"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">In Văn Bản</span>
                  </button>

                  {viewingContract && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsViewerModalOpen(false);
                        setSelectedContract(viewingContract);
                        setIsContractModalOpen(true);
                      }}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-600/30 transition-all cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Xử Lý 5 Bước</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Document Content View */}
              {activeDocTab === "standard_contract" ? (
                <div className="overflow-x-auto max-h-[75vh] overflow-y-auto p-2 bg-slate-950/40 rounded-2xl border border-white/5 custom-scrollbar">
                  <div
                    style={{ transform: `scale(${viewerZoom / 100})`, transformOrigin: "top center" }}
                    className="transition-transform duration-200"
                  >
                    <div
                      id="legal-standard-contract-paper"
                      className="max-w-4xl mx-auto bg-white text-slate-900 p-8 sm:p-14 rounded-2xl shadow-2xl border border-slate-200 space-y-6 font-sans select-text"
                    >
                      {/* Official Vietnamese Header */}
                      <div className="text-center space-y-1">
                        <div className="text-xs sm:text-sm font-bold tracking-wider uppercase text-slate-900">
                          CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM
                        </div>
                        <div className="text-xs sm:text-sm font-bold underline underline-offset-4 text-slate-900">
                          Độc lập - Tự do - Hạnh phúc
                        </div>
                        <div className="text-[10px] sm:text-xs text-slate-500 pt-1">***</div>
                      </div>

                      {/* Document Title */}
                      <div className="text-center pt-2 space-y-1">
                        <h2 className="text-base sm:text-xl font-bold uppercase tracking-tight text-slate-900">
                          {docToView.title}
                        </h2>
                        <div className="text-xs font-mono font-bold text-slate-600">
                          Số hiệu / Mã: {docToView.code} • Phân loại: {docToView.type} • Thời gian: {docToView.date || "2026"}
                        </div>
                      </div>

                      {/* Legal Basis */}
                      <div className="text-[11px] italic text-slate-600 space-y-0.5 border-l-2 border-slate-300 pl-3 py-1">
                        <div>- Căn cứ Bộ luật Dân sự số 91/2015/QH13 đã được Quốc hội nước CHXHCN Việt Nam thông qua;</div>
                        <div>- Căn cứ Luật Thương mại số 36/2005/QH11 và Luật Đấu thầu số 22/2023/QH15;</div>
                        <div>- Căn cứ Nghị định số 98/2021/NĐ-CP &amp; 07/2023/NĐ-CP của Chính phủ về Quản lý trang thiết bị y tế;</div>
                        <div>- Căn cứ Hệ thống quản lý chất lượng thiết bị y tế tiêu chuẩn ISO 13485:2016.</div>
                      </div>

                      {/* Specific Entity / Parties Info */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs bg-slate-50 p-4 rounded-xl border border-slate-200 font-sans">
                        <div className="space-y-1">
                          <div className="font-bold text-emerald-800 uppercase border-b border-emerald-200 pb-1">
                            ĐƠN VỊ ĐỀ XUẤT / CUNG ỨNG:
                          </div>
                          <div className="font-bold text-slate-900">
                            {companyConfig.companyName || "CÔNG TY CỔ PHẦN CÔNG NGHỆ SINH HỌC & THIẾT BỊ Y TẾ ABT"}
                          </div>
                          <div><span className="text-slate-500">Mã số thuế:</span> {companyConfig.companyTaxCode || "0314892288"}</div>
                          <div><span className="text-slate-500">Địa chỉ:</span> {companyConfig.companyAddress || "51 Đường số 26, Phường An Lạc, TP. HCM"}</div>
                          <div><span className="text-slate-500">Đại diện pháp luật:</span> {companyConfig.companyRepresentative ? `${companyConfig.companyRepresentative} - ${companyConfig.companyRepresentativeRole || "Đại diện"}` : "TS. Bùi Thái Bình - Tổng Giám Đốc"}</div>
                        </div>

                        <div className="space-y-1">
                          <div className="font-bold text-blue-800 uppercase border-b border-blue-200 pb-1">
                            ĐƠN VỊ LIÊN QUAN / CƠ QUAN THẨM QUYỀN:
                          </div>
                          <div className="font-bold text-slate-900">{docToView.partnerOrAgency || "Cơ quan có thẩm quyền"}</div>
                          <div><span className="text-slate-500">Hạng mục tài liệu:</span> {docToView.type}</div>
                          <div><span className="text-slate-500">Ngày hiệu lực:</span> {docToView.date || "2026"}</div>
                          <div><span className="text-slate-500">Tình trạng văn bản:</span> <strong className="text-emerald-700">Đã kiểm duyệt pháp lý</strong></div>
                        </div>
                      </div>

                      {/* Summary & Specific Articles */}
                      <div className="space-y-3.5 text-xs leading-relaxed text-slate-800">
                        <div>
                          <strong className="text-slate-900 text-sm">NỘI DUNG TRÍCH YẾU &amp; PHẠM VI ÁP DỤNG:</strong>
                          <p className="mt-1 text-slate-700 bg-amber-50/60 p-3 rounded-xl border border-amber-200 text-xs">
                            {docToView.summary || "Toàn bộ tài liệu quy chuẩn pháp lý và hồ sơ số hóa đã được Ban Pháp Chế ABT kiểm tra tính hợp lệ và tuân thủ các quy định hiện hành của Bộ Y Tế."}
                          </p>
                        </div>

                        <div>
                          <strong className="text-slate-900">ĐIỀU 1: TIÊU CHUẨN KỸ THUẬT &amp; CÔNG BỐ SẢN PHẨM TRANG THIẾT BỊ Y TẾ</strong>
                          <p className="mt-0.5 text-slate-700">
                            Các sản phẩm sinh phẩm chẩn đoán in vitro (IVD) và hệ thống máy xét nghiệm PCR/ELISA phải bảo đảm 100% có đầy đủ số công bố tiêu chuẩn áp dụng hoặc số lưu hành còn hạn, chứng chỉ CFS hợp pháp hóa lãnh sự, CO/CQ từ nhà sản xuất đạt chứng nhận ISO 13485.
                          </p>
                        </div>

                        <div>
                          <strong className="text-slate-900">ĐIỀU 2: ĐIỀU KIỆN LƯU KHO VÀ CHUỖI CUNG ỨNG LẠNH (COLD CHAIN)</strong>
                          <p className="mt-0.5 text-slate-700">
                            Sinh phẩm và hóa chất xét nghiệm phải được vận chuyển, lưu kho theo tiêu chuẩn thực hành tốt bảo quản thuốc/thiết bị y tế (GSP), kiểm soát nhiệt độ nghiêm ngặt ở 2°C - 8°C hoặc -20°C có chip ghi dữ liệu nhiệt độ điện tử tự động và tem RFID kiểm định.
                          </p>
                        </div>

                        <div>
                          <strong className="text-slate-900">ĐIỀU 3: BẢO MẬT DỮ LIỆU &amp; CAM KẾT PHÁP LÝ</strong>
                          <p className="mt-0.5 text-slate-700">
                            Các Bên cam kết tuân thủ đầy đủ các điều khoản bảo mật dữ liệu y tế, sở hữu trí tuệ công nghệ xét nghiệm và trách nhiệm pháp lý theo đúng quy định của Luật Đấu thầu số 22/2023/QH15 và Nghị định 98/2021/NĐ-CP.
                          </p>
                        </div>
                      </div>

                      {/* Signature & Digital Seals Section */}
                      <div className="pt-8 border-t border-slate-300 font-sans">
                        <div className="grid grid-cols-2 gap-8 text-center text-xs">
                          <div className="space-y-2">
                            <div className="font-bold text-slate-900 uppercase">
                              {isContractType ? "ĐẠI DIỆN ĐỐI TÁC / KHÁCH HÀNG" : "CƠ QUAN / ĐƠN VỊ LIÊN KẾT"}
                            </div>
                            <div className="text-[11px] text-slate-500 italic">(Xác nhận điện tử)</div>
                            <div className="h-24 flex items-center justify-center">
                              <span className="text-slate-400 italic text-xs">[Đã xác nhận &amp; Lưu trữ hệ thống]</span>
                            </div>
                            <div className="font-bold text-slate-800">{docToView.partnerOrAgency}</div>
                          </div>

                          <div className="space-y-2">
                            <div className="font-bold text-slate-900 uppercase">ĐẠI DIỆN PHÁP LÝ ({companyConfig.companyName ? companyConfig.companyName.toUpperCase() : "BÊN BÁN"})</div>
                            <div className="text-[11px] text-slate-500 italic">(Ký điện tử &amp; Đóng dấu số)</div>
                            <div className="h-24 flex flex-col items-center justify-center relative">
                              <div className="w-28 h-28 rounded-full border-2 border-dashed border-rose-600/80 p-1 flex flex-col items-center justify-center text-rose-600 rotate-[-8deg] bg-rose-50/20 shadow-xs">
                                <span className="text-[7.5px] font-black uppercase text-center leading-tight">
                                  {companyConfig.companyName ? companyConfig.companyName.toUpperCase() : "CÔNG TY CP CÔNG NGHỆ ABT"}
                                </span>
                                <span className="text-[11px] font-black my-0.5">★ ★ ★</span>
                                <span className="text-[8.5px] font-bold text-center">ĐÃ KÝ SỐ</span>
                              </div>
                            </div>
                            <div className="font-bold text-slate-800">
                              {companyConfig.companyRepresentative ? `${companyConfig.companyRepresentative.toUpperCase()} (${companyConfig.companyRepresentativeRole || "Đại diện"})` : "TS. BÙI THÁI BÌNH (Tổng Giám Đốc)"}
                            </div>
                            <div className="text-[10px] text-emerald-700 font-semibold">
                              ✓ Thẩm định pháp chế: Ban Pháp Chế &amp; Đấu Thầu
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                /* Attached File View (Direct In-App Preview) */
                <div
                  id="legal-attached-doc-paper"
                  className="max-h-[75vh] overflow-y-auto p-4 bg-slate-950/60 rounded-2xl border border-white/5 custom-scrollbar"
                >
                  {(() => {
                    const currentFile = docToView.attachments?.find((a) => a.id === activeDocTab);
                    if (!currentFile) {
                      return (
                        <div className="text-center py-12 text-slate-400 text-xs">
                          Không tìm thấy tệp tin được yêu cầu.
                        </div>
                      );
                    }

                    // If user uploaded a real file with dataUrl (PDF, Image, Word .DOCX/.DOC, Excel .XLSX/.CSV, Text)
                    if (currentFile.dataUrl) {
                      return (
                        <DirectFileViewer
                          url={currentFile.dataUrl}
                          name={currentFile.name}
                          mimeType={currentFile.type}
                          sizeLabel={currentFile.size}
                          uploadedAtLabel={currentFile.uploadedAt}
                          zoom={viewerZoom}
                        />
                      );
                    }

                    // Preloaded / authentic attached file reader canvas
                    return (
                      <div className="max-w-4xl mx-auto space-y-4">
                        <div className="flex items-center justify-between p-3 bg-white/5 rounded-xl border border-white/10 text-xs">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg bg-rose-500/20 text-rose-400 font-bold flex items-center justify-center text-xs">
                              DOC
                            </div>
                            <div>
                              <div className="font-bold text-white">{currentFile.name}</div>
                              <div className="text-[11px] text-slate-400">
                                Dung lượng: {currentFile.size} • Ngày tải lên: {currentFile.uploadedAt}
                              </div>
                            </div>
                          </div>
                          <span className="px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-[10px] border border-emerald-500/30">
                            Bản Lưu Trữ Pháp Lý Đã Chứng Thực
                          </span>
                        </div>

                        {/* Document Viewer Frame */}
                        <div className="bg-white text-slate-900 p-8 sm:p-12 rounded-2xl shadow-2xl border border-slate-300 space-y-6">
                          <div className="flex items-center justify-between border-b pb-4">
                            <div className="flex items-center gap-3">
                              <div className="w-10 h-10 rounded-xl bg-teal-600 text-white font-black flex items-center justify-center text-base">
                                {companyConfig.companyName?.slice(0, 3)?.toUpperCase() || "ABT"}
                              </div>
                              <div>
                                <div className="font-bold text-slate-900 text-sm">{companyConfig.companyName || "ABT SCIENTIFIC"}</div>
                                <div className="text-[11px] text-slate-500">Kho Tài Liệu Pháp Lý &amp; Hồ Sơ Thầu Số Hóa</div>
                              </div>
                            </div>
                            <div className="text-right text-xs">
                              <div className="font-mono font-bold text-slate-700">{docToView.code}</div>
                              <div className="text-[10px] text-slate-400">Mã tệp: {currentFile.id}</div>
                            </div>
                          </div>

                          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-1">
                            <div className="font-bold text-slate-800">Trích lục nội dung tệp tin đính kèm:</div>
                            <div className="text-slate-600">
                              {currentFile.note ||
                                `Tài liệu đính kèm số hóa liên kết trực tiếp với ${docToView.code} phục vụ công tác rà soát tuân thủ và phê duyệt hồ sơ.`}
                            </div>
                          </div>

                          <div className="space-y-3 text-xs leading-relaxed text-slate-700 border-t pt-4">
                            <div className="font-bold text-slate-900 text-sm">NỘI DUNG TÀI LIỆU SỐ HÓA:</div>
                            <p>
                              Tài liệu này được lưu trữ tập trung trên hệ thống cơ sở dữ liệu ABT Portal và liên kết với mã hồ sơ <strong>{docToView.code}</strong>.
                            </p>
                            <ul className="list-disc pl-5 space-y-1">
                              <li>Tiêu đề văn bản: <strong>{docToView.title}</strong></li>
                              <li>Phân loại: <strong>{docToView.type}</strong></li>
                              <li>Cơ quan / Đơn vị thẩm quyền: <strong>{docToView.partnerOrAgency}</strong></li>
                              <li>Tình trạng hiệu lực: <strong>Đang có hiệu lực thi hành</strong></li>
                            </ul>
                            <div className="p-3 bg-teal-50 text-teal-800 rounded-xl border border-teal-200 text-xs font-medium">
                              ✓ Toàn bộ chữ ký số, chứng chỉ ISO 13485 và số lưu hành thiết bị y tế đi kèm đã được rà soát đối chiếu đồng bộ với Cổng Dịch Vụ Công Bộ Y Tế.
                            </div>
                          </div>

                          <div className="pt-6 border-t flex items-center justify-between text-xs text-slate-400">
                            <span>Trang 1 / 1 (Bản xem trực tiếp trên hệ thống ABT Portal)</span>
                            <span className="font-mono">ABT-LEGAL-SECURED-2026</span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          </Modal>
        );
      })()}
    </div>
  );
};
