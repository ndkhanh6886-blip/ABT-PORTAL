/**
 * Thí nghiệm & Đánh giá của Phòng Application & Kỹ thuật Lâm sàng (DB abt_portal).
 *
 * Một hồ sơ thí nghiệm gồm: đề cương (protocol), danh sách mẫu (kèm kết quả tham chiếu), kit / thiết bị / hóa chất dùng,
 * các lần chạy (mỗi lần một bảng kết quả theo mẫu + file xuất từ máy), kết luận / báo cáo và hai bước duyệt:
 *   Nháp → Chờ duyệt đề cương → Đang thực hiện → Chờ duyệt báo cáo → Hoàn thành  (Hủy ở các bước chưa hoàn thành).
 *
 * File này chỉ chứa logic thuần (không truy cập DB) để kiểm thử được; truy cập DB ở `appExperimentsDb.ts`.
 */

export type ExpAttachment = { name: string; url: string; size?: number; type?: string; sha256?: string };

export const EXP_TYPES = [
  { key: "KIT_CLINICAL", label: "Đánh giá kit trên mẫu lâm sàng" },
  { key: "METHOD_COMPARISON", label: "So sánh thiết bị / phương pháp" },
  { key: "SITE_VERIFICATION", label: "Xác nhận hiệu năng tại khách hàng" },
  { key: "COMPLAINT", label: "Kiểm chứng sự cố / khiếu nại" },
  { key: "DEMO", label: "Demo / thử nghiệm cho khách hàng" },
  { key: "OTHER", label: "Khác" },
] as const;
export type ExpType = (typeof EXP_TYPES)[number]["key"];

export const EXP_STATUSES = [
  { key: "DRAFT", label: "Nháp đề cương" },
  { key: "PROTOCOL_REVIEW", label: "Chờ duyệt đề cương" },
  { key: "IN_PROGRESS", label: "Đang thực hiện" },
  { key: "REPORT_REVIEW", label: "Chờ duyệt báo cáo" },
  { key: "COMPLETED", label: "Hoàn thành" },
  { key: "CANCELLED", label: "Đã hủy" },
] as const;
export type ExpStatus = (typeof EXP_STATUSES)[number]["key"];

export const ITEM_KINDS = [
  { key: "KIT_LOT", label: "Lô kit đánh giá" },
  { key: "REFERENCE", label: "Kit / phương pháp đối chiếu" },
  { key: "EQUIPMENT", label: "Thiết bị" },
  { key: "REAGENT", label: "Hóa chất / vật tư" },
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number]["key"];

export const VERDICTS = [
  { key: "PASS", label: "Đạt" },
  { key: "FAIL", label: "Không đạt" },
  { key: "CONDITIONAL", label: "Đạt có điều kiện" },
] as const;
export type Verdict = (typeof VERDICTS)[number]["key"];

/** Kết quả định tính đã chuẩn hóa. */
export type Qual = "POS" | "NEG" | "INVALID" | "";

export const labelOf = (list: readonly { key: string; label: string }[], key: string | null | undefined) =>
  list.find((x) => x.key === key)?.label || key || "";

// ---------------------------------------------------------------------------------------------------------------
// Bảng dữ liệu
// ---------------------------------------------------------------------------------------------------------------

export const APP_EXPERIMENT_DDL = `
  CREATE TABLE IF NOT EXISTS app_experiments (
    id SERIAL PRIMARY KEY,
    code VARCHAR(30) NOT NULL UNIQUE,
    title VARCHAR(300) NOT NULL,
    exp_type VARCHAR(30) NOT NULL,
    product_name VARCHAR(300),
    customer_id INT,
    customer_name VARCHAR(255),
    issue_id VARCHAR(100),
    objective TEXT NOT NULL DEFAULT '',
    scope TEXT,
    method TEXT,
    acceptance_criteria TEXT,
    sample_plan TEXT,
    protocol_refs TEXT,
    protocol_version INT NOT NULL DEFAULT 1,
    owner_name VARCHAR(150),
    members JSONB NOT NULL DEFAULT '[]'::jsonb,
    planned_start DATE,
    planned_end DATE,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    conclusion TEXT,
    verdict VARCHAR(20),
    recommendation TEXT,
    attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
    report_attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
    status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    protocol_submitted_by VARCHAR(150),
    protocol_submitted_at TIMESTAMPTZ,
    protocol_approved_by VARCHAR(150),
    protocol_approved_at TIMESTAMPTZ,
    report_submitted_by VARCHAR(150),
    report_submitted_at TIMESTAMPTZ,
    report_approved_by VARCHAR(150),
    report_approved_at TIMESTAMPTZ,
    return_reason TEXT,
    cancel_reason TEXT,
    created_by VARCHAR(150),
    created_by_username VARCHAR(100),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    version INT NOT NULL DEFAULT 1,
    CONSTRAINT app_experiments_status_chk CHECK (status IN ('DRAFT','PROTOCOL_REVIEW','IN_PROGRESS','REPORT_REVIEW','COMPLETED','CANCELLED'))
  );
  CREATE INDEX IF NOT EXISTS idx_app_experiments_status ON app_experiments (status);
  CREATE INDEX IF NOT EXISTS idx_app_experiments_issue ON app_experiments (issue_id) WHERE issue_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS app_experiment_samples (
    id SERIAL PRIMARY KEY,
    experiment_id INT NOT NULL REFERENCES app_experiments (id) ON DELETE CASCADE,
    seq INT NOT NULL,
    sample_code VARCHAR(100) NOT NULL,
    sample_type VARCHAR(150),
    source VARCHAR(255),
    collected_date DATE,
    ref_result VARCHAR(10),
    ref_value NUMERIC,
    note TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_app_experiment_samples_exp ON app_experiment_samples (experiment_id, seq);

  CREATE TABLE IF NOT EXISTS app_experiment_items (
    id SERIAL PRIMARY KEY,
    experiment_id INT NOT NULL REFERENCES app_experiments (id) ON DELETE CASCADE,
    seq INT NOT NULL,
    kind VARCHAR(20) NOT NULL,
    name VARCHAR(300) NOT NULL,
    lot_or_serial VARCHAR(150),
    expiry_date DATE,
    note TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_app_experiment_items_exp ON app_experiment_items (experiment_id, seq);

  CREATE TABLE IF NOT EXISTS app_experiment_runs (
    id SERIAL PRIMARY KEY,
    experiment_id INT NOT NULL REFERENCES app_experiments (id) ON DELETE CASCADE,
    run_no INT NOT NULL,
    run_date DATE,
    operator VARCHAR(150),
    equipment VARCHAR(300),
    conditions TEXT,
    value_label VARCHAR(60),
    is_valid BOOLEAN NOT NULL DEFAULT TRUE,
    invalid_reason TEXT,
    results JSONB NOT NULL DEFAULT '[]'::jsonb,
    note TEXT,
    attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by VARCHAR(150),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (experiment_id, run_no)
  );

  CREATE TABLE IF NOT EXISTS app_experiment_events (
    id SERIAL PRIMARY KEY,
    experiment_id INT NOT NULL REFERENCES app_experiments (id) ON DELETE CASCADE,
    action VARCHAR(40) NOT NULL,
    from_status VARCHAR(20),
    to_status VARCHAR(20),
    actor VARCHAR(150),
    note TEXT,
    at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_app_experiment_events_exp ON app_experiment_events (experiment_id, at);
`;

// ---------------------------------------------------------------------------------------------------------------
// Chuẩn hóa dữ liệu nhập
// ---------------------------------------------------------------------------------------------------------------

/** Lỗi nghiệp vụ có mã HTTP; API đổi sang HttpError trước khi gọi apiErrorResponse (giữ nguyên lời nhắn). */
export class ExpRuleError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "ExpRuleError";
  }
}

const str = (v: unknown, max: number): string => String(v ?? "").trim().slice(0, max);
const optStr = (v: unknown, max: number): string | null => str(v, max) || null;
const isoDate = (v: unknown): string | null => {
  const s = String(v ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const num = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

export const MAX_ATTACHMENTS = 30;
export const MAX_SAMPLES = 1000;
export const MAX_ITEMS = 100;

export function sanitizeAttachments(raw: unknown, max = MAX_ATTACHMENTS): ExpAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: ExpAttachment[] = [];
  for (const a of raw.slice(0, max)) {
    if (!a || typeof a !== "object") continue;
    const o = a as Record<string, unknown>;
    const url = String(o.url || "");
    if (!url.startsWith("/api/upload?file=")) continue;
    const att: ExpAttachment = { name: str(o.name, 255) || "tep-dinh-kem", url: url.slice(0, 1000) };
    if (Number(o.size) > 0) att.size = Number(o.size);
    if (o.type) att.type = str(o.type, 120);
    if (o.sha256) att.sha256 = String(o.sha256).replace(/[^a-f0-9]/gi, "").slice(0, 64);
    out.push(att);
  }
  return out;
}

/** "Dương", "+", "POS", "Detected", "Phát hiện"… → POS; "Âm", "-", "NEG", "Not detected"… → NEG. */
export function parseQualitative(v: unknown): Qual {
  const s = String(v ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d");
  if (!s) return "";
  if (["invalid", "khong hop le", "inv", "loi", "error", "x"].includes(s)) return "INVALID";
  if (["neg", "negative", "am", "am tinh", "-", "not detected", "khong phat hien", "nd", "0"].includes(s)) return "NEG";
  if (["pos", "positive", "duong", "duong tinh", "+", "detected", "phat hien", "1"].includes(s)) return "POS";
  return "";
}

export type HeaderInput = {
  title: string;
  exp_type: ExpType;
  product_name: string | null;
  customer_id: number | null;
  customer_name: string | null;
  issue_id: string | null;
  objective: string;
  scope: string | null;
  method: string | null;
  acceptance_criteria: string | null;
  sample_plan: string | null;
  protocol_refs: string | null;
  owner_name: string | null;
  members: string[];
  planned_start: string | null;
  planned_end: string | null;
  attachments: ExpAttachment[];
};

export const PROTOCOL_FIELDS = [
  "title",
  "exp_type",
  "product_name",
  "customer_id",
  "customer_name",
  "objective",
  "scope",
  "method",
  "acceptance_criteria",
  "sample_plan",
  "protocol_refs",
] as const;
export const PLANNING_FIELDS = ["owner_name", "members", "planned_start", "planned_end", "attachments"] as const;
export const REPORT_FIELDS = ["conclusion", "verdict", "recommendation", "report_attachments"] as const;

/** Chuẩn hóa các trường của hồ sơ có trong `raw` (bỏ qua trường không gửi). */
export function sanitizeHeaderPatch(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(raw, k);
  if (has("title")) out.title = str(raw.title, 300);
  if (has("exp_type")) {
    const t = String(raw.exp_type || "");
    if (!EXP_TYPES.some((x) => x.key === t)) throw new ExpRuleError(400, "Loại thí nghiệm không hợp lệ.");
    out.exp_type = t;
  }
  for (const [k, max] of [
    ["product_name", 300],
    ["customer_name", 255],
    ["issue_id", 100],
    ["owner_name", 150],
  ] as const) {
    if (has(k)) out[k] = optStr(raw[k], max);
  }
  if (has("customer_id")) out.customer_id = Number(raw.customer_id) > 0 ? Math.floor(Number(raw.customer_id)) : null;
  if (has("objective")) out.objective = str(raw.objective, 5000);
  for (const k of ["scope", "method", "acceptance_criteria", "sample_plan", "protocol_refs", "conclusion", "recommendation"]) {
    if (has(k)) out[k] = optStr(raw[k], 10000);
  }
  if (has("members")) {
    const list = Array.isArray(raw.members) ? raw.members : String(raw.members ?? "").split(/[,;\n]/);
    out.members = Array.from(new Set(list.map((m) => str(m, 150)).filter(Boolean))).slice(0, 30);
  }
  if (has("planned_start")) out.planned_start = isoDate(raw.planned_start);
  if (has("planned_end")) out.planned_end = isoDate(raw.planned_end);
  if (out.planned_start && out.planned_end && String(out.planned_end) < String(out.planned_start)) {
    throw new ExpRuleError(400, "Ngày kết thúc dự kiến phải sau ngày bắt đầu.");
  }
  if (has("verdict")) {
    const v = String(raw.verdict || "");
    if (v && !VERDICTS.some((x) => x.key === v)) throw new ExpRuleError(400, "Kết quả đánh giá không hợp lệ.");
    out.verdict = v || null;
  }
  if (has("attachments")) out.attachments = sanitizeAttachments(raw.attachments);
  if (has("report_attachments")) out.report_attachments = sanitizeAttachments(raw.report_attachments);
  return out;
}

/** Trường nào được sửa ở trạng thái nào: đề cương chỉ sửa khi Nháp; kết luận / báo cáo khi Đang thực hiện. */
export function editableFields(status: ExpStatus): Set<string> {
  if (status === "DRAFT") return new Set<string>([...PROTOCOL_FIELDS, ...PLANNING_FIELDS, "issue_id"]);
  if (status === "IN_PROGRESS") return new Set<string>([...PLANNING_FIELDS, ...REPORT_FIELDS]);
  return new Set();
}

export function assertEditable(status: ExpStatus, patch: Record<string, unknown>) {
  const allowed = editableFields(status);
  const blocked = Object.keys(patch).filter((k) => !allowed.has(k));
  if (blocked.length === 0) return;
  if (status === "IN_PROGRESS" && blocked.some((k) => (PROTOCOL_FIELDS as readonly string[]).includes(k))) {
    throw new ExpRuleError(409, "Đề cương đã được duyệt, không sửa trực tiếp được. Muốn đổi đề cương, người duyệt trả lại về Nháp.");
  }
  if (status === "DRAFT") throw new ExpRuleError(409, "Kết luận / báo cáo chỉ nhập sau khi đề cương được duyệt.");
  throw new ExpRuleError(409, `Hồ sơ đang ở trạng thái "${labelOf(EXP_STATUSES, status)}", không sửa được.`);
}

export const samplesEditable = (s: ExpStatus) => s === "DRAFT" || s === "IN_PROGRESS";
export const itemsEditable = samplesEditable;
export const runsEditable = (s: ExpStatus) => s === "IN_PROGRESS";

export type SampleInput = {
  sample_code: string;
  sample_type: string | null;
  source: string | null;
  collected_date: string | null;
  ref_result: Qual | null;
  ref_value: number | null;
  note: string | null;
};

export function sanitizeSamples(raw: unknown): SampleInput[] {
  if (!Array.isArray(raw)) throw new ExpRuleError(400, "Danh sách mẫu không hợp lệ.");
  if (raw.length > MAX_SAMPLES) throw new ExpRuleError(400, `Tối đa ${MAX_SAMPLES} mẫu một thí nghiệm.`);
  const out: SampleInput[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const o = (r ?? {}) as Record<string, unknown>;
    const code = str(o.sample_code, 100);
    if (!code) continue;
    const key = code.toLowerCase();
    if (seen.has(key)) throw new ExpRuleError(400, `Mã mẫu "${code}" bị trùng.`);
    seen.add(key);
    const ref = parseQualitative(o.ref_result);
    out.push({
      sample_code: code,
      sample_type: optStr(o.sample_type, 150),
      source: optStr(o.source, 255),
      collected_date: isoDate(o.collected_date),
      ref_result: ref === "POS" || ref === "NEG" ? ref : null,
      ref_value: num(o.ref_value),
      note: optStr(o.note, 2000),
    });
  }
  return out;
}

export type ItemInput = { kind: ItemKind; name: string; lot_or_serial: string | null; expiry_date: string | null; note: string | null };

export function sanitizeItems(raw: unknown): ItemInput[] {
  if (!Array.isArray(raw)) throw new ExpRuleError(400, "Danh sách kit / thiết bị không hợp lệ.");
  if (raw.length > MAX_ITEMS) throw new ExpRuleError(400, `Tối đa ${MAX_ITEMS} dòng kit / thiết bị.`);
  const out: ItemInput[] = [];
  for (const r of raw) {
    const o = (r ?? {}) as Record<string, unknown>;
    const name = str(o.name, 300);
    if (!name) continue;
    const kind = String(o.kind || "");
    if (!ITEM_KINDS.some((k) => k.key === kind)) throw new ExpRuleError(400, `Loại của "${name}" không hợp lệ.`);
    out.push({ kind: kind as ItemKind, name, lot_or_serial: optStr(o.lot_or_serial, 150), expiry_date: isoDate(o.expiry_date), note: optStr(o.note, 2000) });
  }
  return out;
}

export type ResultRow = { sample_code: string; value: number | null; result: Qual; note: string };

export type RunInput = {
  run_date: string | null;
  operator: string | null;
  equipment: string | null;
  conditions: string | null;
  value_label: string | null;
  is_valid: boolean;
  invalid_reason: string | null;
  results: ResultRow[];
  note: string | null;
  attachments: ExpAttachment[];
};

export function sanitizeRun(raw: unknown, knownSamples: string[]): RunInput {
  const o = (raw ?? {}) as Record<string, unknown>;
  const known = new Map(knownSamples.map((c) => [c.toLowerCase(), c]));
  const rows: ResultRow[] = [];
  const list = Array.isArray(o.results) ? o.results : [];
  if (list.length > MAX_SAMPLES * 5) throw new ExpRuleError(400, "Bảng kết quả quá dài.");
  const unknown: string[] = [];
  for (const r of list) {
    const x = (r ?? {}) as Record<string, unknown>;
    const code = str(x.sample_code, 100);
    const value = num(x.value);
    const result = parseQualitative(x.result);
    const note = str(x.note, 1000);
    if (!code) {
      if (value !== null || result || note) throw new ExpRuleError(400, "Mỗi dòng kết quả cần có mã mẫu.");
      continue;
    }
    if (String(x.result ?? "").trim() && !result) throw new ExpRuleError(400, `Kết quả "${String(x.result)}" của mẫu ${code} không đọc được (dùng Dương / Âm / Không hợp lệ).`);
    const canonical = known.get(code.toLowerCase());
    if (!canonical) unknown.push(code);
    rows.push({ sample_code: canonical || code, value, result, note });
  }
  if (unknown.length) {
    throw new ExpRuleError(400, `Mẫu chưa có trong danh sách mẫu của thí nghiệm: ${Array.from(new Set(unknown)).slice(0, 10).join(", ")}.`);
  }
  const isValid = o.is_valid !== false;
  const invalidReason = optStr(o.invalid_reason, 2000);
  if (!isValid && !invalidReason) throw new ExpRuleError(400, "Ghi lý do lần chạy không hợp lệ.");
  return {
    run_date: isoDate(o.run_date),
    operator: optStr(o.operator, 150),
    equipment: optStr(o.equipment, 300),
    conditions: optStr(o.conditions, 4000),
    value_label: optStr(o.value_label, 60),
    is_valid: isValid,
    invalid_reason: isValid ? null : invalidReason,
    results: rows,
    note: optStr(o.note, 4000),
    attachments: sanitizeAttachments(o.attachments),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Quy trình duyệt
// ---------------------------------------------------------------------------------------------------------------

export type ExpAction =
  | "submit_protocol"
  | "approve_protocol"
  | "return_protocol"
  | "submit_report"
  | "approve_report"
  | "return_report"
  | "withdraw"
  | "cancel"
  | "reopen";

export const ACTION_LABELS: Record<ExpAction, string> = {
  submit_protocol: "Gửi duyệt đề cương",
  approve_protocol: "Duyệt đề cương",
  return_protocol: "Trả lại đề cương",
  submit_report: "Gửi duyệt báo cáo",
  approve_report: "Duyệt báo cáo",
  return_report: "Trả lại báo cáo",
  withdraw: "Thu hồi",
  cancel: "Hủy thí nghiệm",
  reopen: "Mở lại hồ sơ",
};

export type ExpActor = { name: string; username: string; canEdit: boolean; canApprove: boolean; isAdmin: boolean };

export type ExpSnapshot = {
  status: ExpStatus;
  title?: string | null;
  objective?: string | null;
  method?: string | null;
  acceptance_criteria?: string | null;
  conclusion?: string | null;
  verdict?: string | null;
  created_by?: string | null;
  created_by_username?: string | null;
  protocol_submitted_by?: string | null;
  report_submitted_by?: string | null;
  sampleCount: number;
  validRunsWithResults: number;
};

type Rule = { from: ExpStatus[]; to: ExpStatus | "PREVIOUS"; who: "editor" | "approver"; reason?: boolean };

const RULES: Record<ExpAction, Rule> = {
  submit_protocol: { from: ["DRAFT"], to: "PROTOCOL_REVIEW", who: "editor" },
  approve_protocol: { from: ["PROTOCOL_REVIEW"], to: "IN_PROGRESS", who: "approver" },
  return_protocol: { from: ["PROTOCOL_REVIEW"], to: "DRAFT", who: "approver", reason: true },
  submit_report: { from: ["IN_PROGRESS"], to: "REPORT_REVIEW", who: "editor" },
  approve_report: { from: ["REPORT_REVIEW"], to: "COMPLETED", who: "approver" },
  return_report: { from: ["REPORT_REVIEW"], to: "IN_PROGRESS", who: "approver", reason: true },
  withdraw: { from: ["PROTOCOL_REVIEW", "REPORT_REVIEW"], to: "PREVIOUS", who: "editor", reason: true },
  cancel: { from: ["DRAFT", "PROTOCOL_REVIEW", "IN_PROGRESS", "REPORT_REVIEW"], to: "CANCELLED", who: "editor", reason: true },
  reopen: { from: ["COMPLETED"], to: "IN_PROGRESS", who: "approver", reason: true },
};

const sameName = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Kiểm tra một bước duyệt; trả về trạng thái mới hoặc ném lỗi có lời nhắn cho người dùng. */
export function planTransition(exp: ExpSnapshot, action: ExpAction, actor: ExpActor, reason?: string | null): ExpStatus {
  const rule = RULES[action];
  if (!rule) throw new ExpRuleError(400, "Thao tác không hợp lệ.");
  if (!rule.from.includes(exp.status)) {
    throw new ExpRuleError(409, `Không thể "${ACTION_LABELS[action]}" khi hồ sơ đang ở trạng thái "${labelOf(EXP_STATUSES, exp.status)}".`);
  }
  if (rule.who === "editor" && !actor.canEdit) throw new ExpRuleError(403, "Bạn không có quyền lập / sửa thí nghiệm của Phòng App.");
  if (rule.who === "approver" && !actor.canApprove) throw new ExpRuleError(403, "Chỉ Trưởng phòng App (quyền duyệt) mới được thực hiện bước này.");
  if (rule.reason && !String(reason ?? "").trim()) throw new ExpRuleError(400, `Ghi lý do để ${ACTION_LABELS[action].toLowerCase()}.`);

  if (action === "submit_protocol") {
    const missing: string[] = [];
    if (!String(exp.title ?? "").trim()) missing.push("tên thí nghiệm");
    if (!String(exp.objective ?? "").trim()) missing.push("mục tiêu");
    if (!String(exp.method ?? "").trim()) missing.push("phương pháp");
    if (!String(exp.acceptance_criteria ?? "").trim()) missing.push("tiêu chí chấp nhận");
    if (missing.length) throw new ExpRuleError(400, `Đề cương còn thiếu: ${missing.join(", ")}.`);
  }
  if (action === "submit_report") {
    if (exp.validRunsWithResults < 1) throw new ExpRuleError(400, "Cần ít nhất một lần chạy hợp lệ có kết quả trước khi gửi duyệt báo cáo.");
    if (!String(exp.conclusion ?? "").trim()) throw new ExpRuleError(400, "Nhập kết luận trước khi gửi duyệt báo cáo.");
    if (!exp.verdict) throw new ExpRuleError(400, "Chọn kết quả đánh giá (Đạt / Không đạt / Đạt có điều kiện) trước khi gửi duyệt.");
  }
  if (action === "approve_protocol" || action === "approve_report") {
    const submitter = action === "approve_protocol" ? exp.protocol_submitted_by : exp.report_submitted_by;
    if (sameName(actor.name, submitter) || sameName(actor.name, exp.created_by) || sameName(actor.username, exp.created_by_username)) {
      throw new ExpRuleError(403, "Người duyệt phải khác người lập / gửi duyệt hồ sơ.");
    }
  }
  if (rule.to === "PREVIOUS") return exp.status === "PROTOCOL_REVIEW" ? "DRAFT" : "IN_PROGRESS";
  return rule.to;
}

/** Các thao tác người dùng được thấy ở trạng thái hiện tại (giao diện dùng để hiện nút). */
export function allowedActions(status: ExpStatus, actor: Pick<ExpActor, "canEdit" | "canApprove">): ExpAction[] {
  return (Object.keys(RULES) as ExpAction[]).filter((a) => {
    const r = RULES[a];
    if (!r.from.includes(status)) return false;
    return r.who === "editor" ? actor.canEdit : actor.canApprove;
  });
}

/** Cột cần cập nhật kèm khi chuyển trạng thái. */
export function transitionPatch(action: ExpAction, actorName: string, reason: string | null, now: Date): Record<string, unknown> {
  switch (action) {
    case "submit_protocol":
      return { protocol_submitted_by: actorName, protocol_submitted_at: now, return_reason: null };
    case "approve_protocol":
      return { protocol_approved_by: actorName, protocol_approved_at: now, started_at: now };
    case "return_protocol":
      return { return_reason: reason, protocol_submitted_by: null, protocol_submitted_at: null };
    case "submit_report":
      return { report_submitted_by: actorName, report_submitted_at: now, return_reason: null };
    case "approve_report":
      return { report_approved_by: actorName, report_approved_at: now, finished_at: now };
    case "return_report":
      return { return_reason: reason, report_submitted_by: null, report_submitted_at: null };
    case "cancel":
      return { cancel_reason: reason };
    case "reopen":
      return { report_approved_by: null, report_approved_at: null, report_submitted_by: null, report_submitted_at: null, finished_at: null, return_reason: reason };
    case "withdraw":
      return {};
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Thống kê
// ---------------------------------------------------------------------------------------------------------------

export type Ratio = { num: number; den: number; value: number | null; low: number | null; high: number | null };

/** Tỷ lệ kèm khoảng tin cậy 95% Wilson. */
export function wilson(num: number, den: number): Ratio {
  if (den <= 0) return { num, den, value: null, low: null, high: null };
  const z = 1.959964;
  const p = num / den;
  const denom = 1 + (z * z) / den;
  const center = (p + (z * z) / (2 * den)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / den + (z * z) / (4 * den * den))) / denom;
  return { num, den, value: p, low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

export type Concordance = {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  invalid: number;
  noReference: number;
  sensitivity: Ratio;
  specificity: Ratio;
  ppv: Ratio;
  npv: Ratio;
  agreement: Ratio;
  kappa: number | null;
};

export type RepeatRow = { sample_code: string; n: number; mean: number; sd: number | null; cv: number | null; min: number; max: number };

export type ExperimentStats = { concordance: Concordance | null; repeatability: RepeatRow[]; validRuns: number; totalRuns: number; resultRows: number };

type StatSample = { sample_code: string; ref_result?: string | null };
type StatRun = { is_valid: boolean; results: { sample_code: string; value?: number | null; result?: string | null }[] };

/**
 * Bảng 2x2 (kit đánh giá so với kết quả tham chiếu của mẫu) trên mọi dòng kết quả định tính của các lần chạy hợp lệ,
 * và độ lặp lại (trung bình, SD, CV%) của giá trị định lượng theo từng mẫu (gộp các lần chạy hợp lệ và các lặp lại trong lần chạy).
 */
export function computeStats(samples: StatSample[], runs: StatRun[]): ExperimentStats {
  const ref = new Map(samples.map((s) => [s.sample_code.toLowerCase(), parseQualitative(s.ref_result)]));
  let tp = 0,
    fp = 0,
    fn = 0,
    tn = 0,
    invalid = 0,
    noReference = 0,
    qualRows = 0,
    resultRows = 0;
  const values = new Map<string, { code: string; xs: number[] }>();
  const valid = runs.filter((r) => r.is_valid);
  for (const run of valid) {
    for (const row of run.results || []) {
      resultRows++;
      const key = String(row.sample_code || "").toLowerCase();
      const v = row.value;
      if (typeof v === "number" && Number.isFinite(v)) {
        const cur = values.get(key) || { code: row.sample_code, xs: [] };
        cur.xs.push(v);
        values.set(key, cur);
      }
      const q = parseQualitative(row.result);
      if (!q) continue;
      qualRows++;
      if (q === "INVALID") {
        invalid++;
        continue;
      }
      const r = ref.get(key);
      if (r !== "POS" && r !== "NEG") {
        noReference++;
        continue;
      }
      if (q === "POS" && r === "POS") tp++;
      else if (q === "POS" && r === "NEG") fp++;
      else if (q === "NEG" && r === "POS") fn++;
      else tn++;
    }
  }
  const n = tp + fp + fn + tn;
  let kappa: number | null = null;
  if (n > 0) {
    const po = (tp + tn) / n;
    const pe = ((tp + fp) * (tp + fn) + (fn + tn) * (fp + tn)) / (n * n);
    kappa = pe >= 1 ? (po >= 1 ? 1 : null) : (po - pe) / (1 - pe);
  }
  const concordance: Concordance | null =
    qualRows === 0
      ? null
      : {
          tp,
          fp,
          fn,
          tn,
          invalid,
          noReference,
          sensitivity: wilson(tp, tp + fn),
          specificity: wilson(tn, tn + fp),
          ppv: wilson(tp, tp + fp),
          npv: wilson(tn, tn + fn),
          agreement: wilson(tp + tn, n),
          kappa,
        };

  const repeatability: RepeatRow[] = [];
  for (const { code, xs } of values.values()) {
    if (xs.length < 2) continue;
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (xs.length - 1));
    repeatability.push({
      sample_code: code,
      n: xs.length,
      mean,
      sd,
      cv: mean !== 0 ? (sd / Math.abs(mean)) * 100 : null,
      min: Math.min(...xs),
      max: Math.max(...xs),
    });
  }
  repeatability.sort((a, b) => a.sample_code.localeCompare(b.sample_code, "vi", { numeric: true }));
  return { concordance, repeatability, validRuns: valid.length, totalRuns: runs.length, resultRows };
}

/** Mã hồ sơ: APP-EXP2612-001 (năm-tháng theo giờ Việt Nam, số thứ tự trong tháng). */
export function experimentCode(prefixYm: string, seq: number): string {
  return `APP-EXP${prefixYm}-${String(seq).padStart(3, "0")}`;
}

/**
 * Dán bảng từ Excel: mỗi dòng "mã mẫu<TAB>giá trị<TAB>kết quả<TAB>ghi chú" (dòng tiêu đề tự bỏ qua).
 */
export function parsePastedResults(text: string): ResultRow[] {
  const out: ResultRow[] = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = line.split(/\t|;/).map((c) => c.trim());
    const [code, value, result, note] = cells;
    if (!code) continue;
    const v = num(value);
    const q = parseQualitative(result);
    // dòng tiêu đề: không có số và không đọc được kết quả
    if (out.length === 0 && v === null && !q && /m[aã]|sample|code/i.test(code)) continue;
    out.push({ sample_code: code, value: v, result: q, note: note || "" });
  }
  return out;
}
