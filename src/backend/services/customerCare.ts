import crypto from "crypto";
import { query, logAudit } from "@/backend/db/db";
import { todayVN } from "@/backend/services/dates";
import { hasPermission } from "@/backend/services/permissions";
import { INCIDENT_CATEGORIES, INCIDENT_SEVERITIES } from "@/shared/customerCare";

export { INCIDENT_CATEGORIES, INCIDENT_SEVERITIES, INCIDENT_STEPS } from "@/shared/customerCare";

/**
 * Khu "Chăm sóc KH & Sự cố" (Khối Kinh doanh): nhật ký chăm sóc kỹ thuật (APP) và chăm sóc khách hàng (Kinh doanh)
 * dùng chung bảng tech_care_logs (phân biệt bằng care_kind), và một danh sách khiếu nại / sự cố duy nhất
 * (customer_incidents) cho mọi nguồn báo: khách tự báo qua cổng, sale báo, Application báo.
 */

export type CareKind = "TECH" | "SALES";
export const CARE_KINDS: CareKind[] = ["TECH", "SALES"];

export const CARE_KIND_PERMISSION: Record<CareKind, string> = {
  TECH: "care.tech.manage",
  SALES: "care.sales.manage",
};

export const CARE_KIND_LABEL: Record<CareKind, string> = {
  TECH: "Chăm sóc kỹ thuật",
  SALES: "Chăm sóc khách hàng",
};

export class CareError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "CareError";
  }
}

export function parseCareKind(v: unknown): CareKind {
  const k = String(v || "").toUpperCase();
  if (k === "TECH" || k === "SALES") return k;
  throw new CareError(400, "Loại nhật ký chăm sóc không hợp lệ");
}

const isoDate = (v: any) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);
const actorName = (user: any) => String(user?.full_name || user?.name || user?.username || "").trim();

export function assertCareManage(user: any, kind: CareKind) {
  if (!hasPermission(user, CARE_KIND_PERMISSION[kind])) {
    throw new CareError(403, `Bạn không có quyền ghi nhật ký ${CARE_KIND_LABEL[kind].toLowerCase()}.`);
  }
}

export async function listCare(kind: CareKind, f: { customer?: string; type?: string; performer?: string }) {
  const customer = String(f.customer || "").trim();
  const type = String(f.type || "").trim();
  const performer = String(f.performer || "").trim();
  const logs = await query(
    `SELECT * FROM tech_care_logs
      WHERE care_kind = $1
        AND ($2 = '' OR LOWER(customer_name) LIKE '%' || LOWER($2) || '%')
        AND ($3 = '' OR activity_type = $3)
        AND ($4 = '' OR LOWER(performed_by) = LOWER($4))
      ORDER BY activity_date DESC, id DESC LIMIT 500`,
    [kind, customer, type, performer]
  );
  const due = await query(
    `SELECT * FROM tech_care_logs
      WHERE care_kind = $1 AND followup_done = FALSE AND next_followup_date IS NOT NULL AND next_followup_date <= CURRENT_DATE + 7
        AND ($2 = '' OR LOWER(performed_by) = LOWER($2))
      ORDER BY next_followup_date ASC LIMIT 200`,
    [kind, performer]
  );
  return { logs: logs.rows, due: due.rows };
}

export async function saveCare(user: any, kind: CareKind, body: any) {
  assertCareManage(user, kind);
  const me = actorName(user);
  const id = Number(body?.id) || null;
  const customerName = String(body?.customer_name || "").trim();
  const content = String(body?.content || "").trim();
  const type = String(body?.activity_type || "").trim();
  if (!customerName || !content || !type) throw new CareError(400, "Cần có khách hàng, loại hoạt động và nội dung");
  const activityDate = isoDate(body.activity_date) || todayVN();
  const followup = isoDate(body.next_followup_date);
  if (followup && followup < activityDate) throw new CareError(400, "Ngày hẹn chăm sóc tiếp phải sau ngày thực hiện");
  const sat = Number(body.satisfaction);
  const params = [
    Number(body.customer_id) || null, customerName, String(body.contact_name || "").trim() || null, type,
    activityDate, content, sat >= 1 && sat <= 5 ? sat : null,
    String(body.performed_by || "").trim() || me, JSON.stringify(Array.isArray(body.attachments) ? body.attachments : []),
    followup, String(body.next_followup_note || "").trim() || null,
  ];
  let row;
  if (id) {
    row = (
      await query(
        `UPDATE tech_care_logs SET customer_id=$1, customer_name=$2, contact_name=$3, activity_type=$4, activity_date=$5, content=$6,
                satisfaction=$7, performed_by=$8, attachments=$9::jsonb, next_followup_date=$10, next_followup_note=$11, updated_at=NOW()
          WHERE id=$12 AND care_kind=$13 RETURNING *`,
        [...params, id, kind]
      )
    ).rows[0];
    if (!row) throw new CareError(404, "Không tìm thấy nhật ký");
  } else {
    row = (
      await query(
        `INSERT INTO tech_care_logs (customer_id, customer_name, contact_name, activity_type, activity_date, content, satisfaction,
                performed_by, attachments, next_followup_date, next_followup_note, created_by, care_kind)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13) RETURNING *`,
        [...params, me, kind]
      )
    ).rows[0];
  }
  // ghi nhận lần chăm sóc này là thực hiện lịch hẹn của nhật ký trước
  if (Number(body.completes_followup_of)) {
    await query("UPDATE tech_care_logs SET followup_done = TRUE, updated_at = NOW() WHERE id = $1 AND care_kind = $2", [Number(body.completes_followup_of), kind]);
  }
  await logAudit(
    id ? "UPDATE" : "CREATE",
    kind === "TECH" ? "TECH_CARE" : "CUSTOMER_CARE",
    `${CARE_KIND_LABEL[kind]} ${customerName}: ${type} (${activityDate})`
  );
  return row;
}

export async function markFollowupDone(user: any, kind: CareKind, id: number) {
  assertCareManage(user, kind);
  await query("UPDATE tech_care_logs SET followup_done = TRUE, updated_at = NOW() WHERE id = $1 AND care_kind = $2", [Number(id), kind]);
}

export async function deleteCare(user: any, kind: CareKind, id: number) {
  assertCareManage(user, kind);
  const row = (await query("DELETE FROM tech_care_logs WHERE id = $1 AND care_kind = $2 RETURNING customer_name, activity_type", [Number(id), kind])).rows[0];
  if (row) await logAudit("DELETE", kind === "TECH" ? "TECH_CARE" : "CUSTOMER_CARE", `Xóa nhật ký ${CARE_KIND_LABEL[kind].toLowerCase()} ${row.customer_name}: ${row.activity_type}`);
}

/* ---------------------------- Khiếu nại & sự cố ---------------------------- */

/** Nguồn báo theo phòng của người báo: Application báo → APP, còn lại (Kinh doanh, phòng khác được cấp quyền) → SALES. */
export function incidentSourceOf(user: any): "SALES" | "APP" {
  const dept = String(user?.department || "").toLowerCase();
  return /application|ứng dụng|\bapp\b/.test(dept) ? "APP" : "SALES";
}

/** `state`: "open" = đang xử lý, "done" = đã hoàn thành, khác = tất cả. */
export async function listIncidents(f: { state?: string; customer?: string; reporter?: string }) {
  const state = f.state === "open" || f.state === "done" ? f.state : "";
  const customer = String(f.customer || "").trim();
  const reporter = String(f.reporter || "").trim();
  const res = await query(
    `SELECT id, incident_code, customer_name, customer_phone, organization, order_code, product_code, product_name, lot_number,
            incident_category, incident_categories, severity, patient_impact, instrument_model, description, attachments,
            status, current_step, resolution_status, handled_by, assigned_to, root_cause_conclusion, final_customer_solution,
            corrective_actions, preventive_actions, not_real_issue_reason, capa_action, source, reported_by, reported_by_dept,
            customer_id, created_at, updated_at
       FROM customer_incidents
      WHERE ($1 = ''
             OR ($1 = 'done' AND COALESCE(current_step, '') = 'Completed')
             OR ($1 = 'open' AND COALESCE(current_step, '') <> 'Completed'))
        AND ($2 = '' OR LOWER(customer_name) LIKE '%' || LOWER($2) || '%' OR LOWER(COALESCE(organization, '')) LIKE '%' || LOWER($2) || '%')
        AND ($3 = '' OR LOWER(COALESCE(reported_by, '')) = LOWER($3))
      ORDER BY id DESC LIMIT 300`,
    [state, customer, reporter]
  );
  return res.rows;
}

export async function reportIncident(user: any, body: any) {
  if (!hasPermission(user, "care.incident.report")) throw new CareError(403, "Bạn không có quyền báo khiếu nại / sự cố.");
  const customerName = String(body?.customer_name || "").trim();
  const description = String(body?.description || "").trim();
  if (!customerName || !description) throw new CareError(400, "Cần nhập khách hàng và mô tả sự cố");
  const category = INCIDENT_CATEGORIES[String(body?.incident_category || "")] ? String(body.incident_category) : "OTHER";
  const severity = (INCIDENT_SEVERITIES as readonly string[]).includes(String(body?.severity)) ? String(body.severity) : "MEDIUM";
  const me = actorName(user);
  const source = incidentSourceOf(user);
  const year = new Date().getFullYear();
  const suffix = crypto.randomBytes(6).toString("base64url").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 8).padEnd(8, "X");
  const code = `INC-${year}-${suffix}`;
  const row = (
    await query(
      `INSERT INTO customer_incidents (
         incident_code, customer_id, customer_name, customer_phone, organization, order_code, product_code, product_name, lot_number,
         incident_category, incident_categories, severity, instrument_model, description, attachments,
         status, current_step, resolution_status, source, reported_by, reported_by_dept, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15::jsonb,'RECEIVED','Step1','Investigating',$16,$17,$18,NOW(),NOW())
       RETURNING *`,
      [
        code,
        Number(body.customer_id) || null,
        customerName,
        String(body.customer_phone || "").trim(),
        String(body.organization || "").trim() || customerName,
        String(body.order_code || "").trim(),
        String(body.product_code || "").trim(),
        String(body.product_name || "").trim(),
        String(body.lot_number || "").trim(),
        category,
        JSON.stringify([category]),
        severity,
        String(body.instrument_model || "").trim(),
        description,
        JSON.stringify(Array.isArray(body.attachments) ? body.attachments : []),
        source,
        me,
        String(user?.department || "").trim() || null,
      ]
    )
  ).rows[0];
  await logAudit(
    "CUSTOMER_INCIDENT_REPORTED",
    "QUALITY_ALERT",
    `${me || "Nhân sự"} (${source === "APP" ? "Application" : "Kinh doanh"}) báo sự cố ${code} cho ${customerName}: ${INCIDENT_CATEGORIES[category]}, mức độ ${severity}${row?.lot_number ? `, lô ${row.lot_number}` : ""}`
  );
  return row;
}
