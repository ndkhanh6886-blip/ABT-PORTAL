/** Hằng số dùng chung (máy chủ + giao diện) của khu "Chăm sóc KH & Sự cố" (Khối Kinh doanh). */

export const INCIDENT_CATEGORIES: Record<string, string> = {
  PRODUCT_QUALITY: "Chất lượng sản phẩm / kết quả xét nghiệm",
  INSTRUMENT: "Thiết bị / máy móc",
  DELIVERY: "Giao hàng / bảo quản / chuỗi lạnh",
  DOCUMENT: "Chứng từ / hóa đơn / hồ sơ",
  SERVICE: "Thái độ phục vụ / hỗ trợ",
  OTHER: "Khác",
};

export const INCIDENT_SEVERITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;

export const INCIDENT_SEVERITY_LABEL: Record<string, string> = {
  LOW: "Thấp",
  MEDIUM: "Trung bình",
  HIGH: "Cao",
  CRITICAL: "Nghiêm trọng",
};

/** Các bước xử lý sự cố (current_step) như quy trình 6 bước ở phòng Application. */
export const INCIDENT_STEPS: Record<string, string> = {
  Step1: "Bước 1: Tiếp nhận",
  Step2: "Bước 2: Xác nhận",
  Step3: "Bước 3: Khai thác sâu",
  Step4: "Bước 4: Dự đoán nguyên nhân",
  Step5: "Bước 5: Thí nghiệm kiểm chứng",
  Step6: "Bước 6: Giải pháp & CAPA",
  Completed: "Đã hoàn thành",
};

export const INCIDENT_SOURCE_LABEL: Record<string, string> = {
  PORTAL: "Khách báo qua cổng",
  SALES: "Kinh doanh báo",
  APP: "Application báo",
};

/* ------------------------ Hồ sơ sự cố liền mạch (một quy trình) ------------------------ *
 * Theo ISO 13485 §8.2.2 / ISO 9001 §9.1.2 – §10.2: tiếp nhận → xác minh → (nếu là sự cố thật) hai nhánh song song:
 *   A. Làm khách hài lòng (biện pháp tức thời: đổi hàng, hỗ trợ kỹ thuật, bồi hoàn… → khách xác nhận hài lòng)
 *   B. Phân tích nguyên nhân gốc & CAPA (5 Why / Ishikawa → trả lời khách → khắc phục, phòng ngừa → kiểm tra hiệu lực)
 * → đóng khi cả hai nhánh hoàn tất. Phiếu cũ (chỉ có current_step Step1..Step6 / Completed) vẫn suy ra được giai đoạn.
 */

export type CaseStage = "RECEIVED" | "VERIFYING" | "IN_PROGRESS" | "READY_TO_CLOSE" | "CLOSED" | "CLOSED_INVALID";

export const CASE_STAGE_LABEL: Record<CaseStage, string> = {
  RECEIVED: "Chờ tiếp nhận xử lý",
  VERIFYING: "Đang xác minh",
  IN_PROGRESS: "Đang xử lý (2 nhánh)",
  READY_TO_CLOSE: "Chờ đóng hồ sơ",
  CLOSED: "Đã đóng",
  CLOSED_INVALID: "Đóng – không phải sự cố",
};

/** Biện pháp tức thời cho khách (nhánh A). */
export const CONTAINMENT_TYPES: Record<string, string> = {
  REPLACE: "Đổi hàng / gửi hàng thay thế",
  TECH_SUPPORT: "Hỗ trợ kỹ thuật tại chỗ / từ xa",
  RETRAIN: "Hướng dẫn / đào tạo lại quy trình",
  RETEST: "Chạy lại mẫu / kiểm tra đối chứng",
  RETURN: "Nhận hàng trả lại (RMA)",
  COMPENSATE: "Bồi hoàn / giảm trừ công nợ",
  APOLOGY: "Giải thích, xin lỗi khách",
  OTHER: "Khác",
};

/** Phương pháp phân tích nguyên nhân gốc (nhánh B). */
export const RCA_METHODS: Record<string, string> = {
  FIVE_WHY: "5 Why",
  ISHIKAWA: "Xương cá (Ishikawa 6M)",
  EIGHT_D: "8D",
  EXPERIMENT: "Thí nghiệm kiểm chứng",
};

export const ISHIKAWA_6M: Record<string, string> = {
  man: "Con người",
  machine: "Máy móc / thiết bị",
  material: "Nguyên vật liệu / lô",
  method: "Phương pháp / quy trình",
  measurement: "Đo lường / kiểm tra",
  environment: "Môi trường / bảo quản",
};

/** Hạn xử lý theo mức độ (ngày lịch): phản hồi xác minh và đóng hồ sơ. */
export const INCIDENT_SLA_DAYS: Record<string, { verify: number; close: number }> = {
  CRITICAL: { verify: 1, close: 15 },
  HIGH: { verify: 2, close: 30 },
  MEDIUM: { verify: 3, close: 45 },
  LOW: { verify: 5, close: 60 },
};

export type CaseVerification = {
  is_valid?: boolean | null;
  evidence?: string;
  conclusion?: string;
  customer_reply?: string;
  by?: string;
  at?: string;
};
export type ContainmentAction = { type: string; note?: string; ref_code?: string; by?: string; at?: string };
export type CaseContainment = {
  actions?: ContainmentAction[];
  satisfied?: boolean | null;
  satisfaction_note?: string;
  confirmed_by?: string;
  confirmed_at?: string;
};
export type CaseCapa = {
  method?: string;
  five_why?: string[];
  ishikawa?: Record<string, string>;
  root_cause?: string;
  customer_reply?: string;
  correction?: string;
  corrective?: string;
  preventive?: string;
  owner?: string;
  due_date?: string;
  effectiveness_due?: string;
  effectiveness_result?: string;
  effective?: boolean | null;
  verified_by?: string;
  verified_at?: string;
};
export type CaseEvent = { at: string; by: string; action: string; note?: string };

const obj = (v: any) => {
  if (v && typeof v === "object" && !Array.isArray(v)) return v;
  if (typeof v === "string" && v.trim().startsWith("{")) {
    try {
      return JSON.parse(v);
    } catch {
      return {};
    }
  }
  return {};
};

const LEGACY_DEEP_STEPS = ["Step3", "Step4", "Step5", "Step6"];

/** Đọc dữ liệu hồ sơ (cột JSONB mới, rơi về cột cũ của màn 6 bước khi phiếu có từ trước). */
export function caseDataOf(inc: any): { verification: CaseVerification; containment: CaseContainment; capa: CaseCapa } {
  const verification: CaseVerification = { ...obj(inc?.verification) };
  const containment: CaseContainment = { ...obj(inc?.containment) };
  const capa: CaseCapa = { ...obj(inc?.capa_track) };
  const step = String(inc?.current_step || "Step1");
  const notIssue = inc?.resolution_status === "Not an issue";
  if (verification.is_valid == null) {
    if (notIssue) verification.is_valid = false;
    else if (LEGACY_DEEP_STEPS.includes(step) || step === "Completed") verification.is_valid = true;
  }
  if (!verification.conclusion && inc?.not_real_issue_reason) verification.conclusion = inc.not_real_issue_reason;
  capa.root_cause = capa.root_cause || inc?.root_cause_conclusion || "";
  capa.corrective = capa.corrective || inc?.corrective_actions || "";
  capa.preventive = capa.preventive || inc?.preventive_actions || "";
  capa.customer_reply = capa.customer_reply || inc?.final_customer_solution || "";
  // Phiếu cũ đã đóng ở màn 6 bước: coi như hai nhánh đã xong (không có dữ liệu riêng để tách)
  if (step === "Completed" && !notIssue) {
    if (containment.satisfied == null) containment.satisfied = true;
    if (capa.effective == null) capa.effective = true;
  }
  return { verification, containment, capa };
}

export function containmentDone(c: CaseContainment) {
  return c.satisfied === true;
}
export function capaDone(c: CaseCapa) {
  return c.effective === true && !!String(c.root_cause || "").trim();
}

/** Giai đoạn hiện tại của hồ sơ, suy ra từ dữ liệu (không lưu riêng để màn 6 bước cũ vẫn ghi được song song). */
export function caseStageOf(inc: any): CaseStage {
  const step = String(inc?.current_step || "Step1");
  if (step === "Completed") return inc?.resolution_status === "Not an issue" ? "CLOSED_INVALID" : "CLOSED";
  const { verification, containment, capa } = caseDataOf(inc);
  if (verification.is_valid === false) return "VERIFYING"; // đã kết luận không phải sự cố nhưng chưa đóng
  if (verification.is_valid === true) return containmentDone(containment) && capaDone(capa) ? "READY_TO_CLOSE" : "IN_PROGRESS";
  if (step === "Step2" || inc?.assigned_to || inc?.handled_by) return "VERIFYING";
  return "RECEIVED";
}

/** Bước hiển thị của màn 6 bước cũ tương ứng tiến độ nhánh CAPA (để hai màn luôn khớp nhau). */
export function legacyStepFor(inc: any): string {
  const stage = caseStageOf(inc);
  if (stage === "CLOSED" || stage === "CLOSED_INVALID") return "Completed";
  if (stage === "RECEIVED") return "Step1";
  if (stage === "VERIFYING") return "Step2";
  const { capa } = caseDataOf(inc);
  const cur = String(inc?.current_step || "");
  let target = "Step3";
  if (capa.root_cause) target = "Step4";
  if (capa.corrective || capa.preventive || capa.correction) target = "Step6";
  // không kéo lùi bước mà người dùng đã đi tới ở màn 6 bước
  return LEGACY_DEEP_STEPS.indexOf(cur) > LEGACY_DEEP_STEPS.indexOf(target) ? cur : target;
}

const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Hạn của bước đang chờ: xác minh (theo ngày tạo) hoặc đóng hồ sơ (due_date lưu sẵn, hoặc tính theo mức độ). */
export function caseDeadline(inc: any): { kind: "verify" | "close"; date: string } | null {
  const stage = caseStageOf(inc);
  if (stage === "CLOSED" || stage === "CLOSED_INVALID") return null;
  const createdAt = inc?.created_at ? new Date(inc.created_at) : new Date();
  const created = (Number.isNaN(createdAt.getTime()) ? new Date() : createdAt).toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
  const sla = INCIDENT_SLA_DAYS[String(inc?.severity || "MEDIUM")] || INCIDENT_SLA_DAYS.MEDIUM;
  if (stage === "RECEIVED" || stage === "VERIFYING") return { kind: "verify", date: addDays(created, sla.verify) };
  const due = inc?.due_date ? String(inc.due_date).slice(0, 10) : addDays(created, sla.close);
  return { kind: "close", date: due };
}
