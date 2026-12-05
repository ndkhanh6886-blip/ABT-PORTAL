import crypto from "crypto";
import { query, logAudit, withTransaction } from "@/backend/db/db";
import { todayVN } from "@/backend/services/dates";
import { hasPermission } from "@/backend/services/permissions";
import {
  INCIDENT_CATEGORIES,
  INCIDENT_SEVERITIES,
  INCIDENT_SLA_DAYS,
  CONTAINMENT_TYPES,
  CASE_STAGE_LABEL,
  caseDataOf,
  caseStageOf,
  legacyStepFor,
  type CaseCapa,
  type CaseEvent,
} from "@/shared/customerCare";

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
            customer_id, created_at, updated_at, verification, containment, capa_track, due_date, closed_at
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
         status, current_step, resolution_status, source, reported_by, reported_by_dept, due_date, case_history, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15::jsonb,'RECEIVED','Step1','Investigating',$16,$17,$18,
                 CURRENT_DATE + $19::int, $20::jsonb, NOW(),NOW())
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
        (INCIDENT_SLA_DAYS[severity] || INCIDENT_SLA_DAYS.MEDIUM).close,
        JSON.stringify([{ at: new Date().toISOString(), by: me, action: "Tiếp nhận khiếu nại", note: INCIDENT_CATEGORIES[category] }]),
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

/* ------------------------- Hồ sơ sự cố: các bước liên tục ------------------------- */

export const CASE_ACTIONS = [
  "take",
  "verify",
  "containment_add",
  "containment_confirm",
  "capa_save",
  "capa_verify",
  "close",
  "link",
] as const;
export type CaseAction = (typeof CASE_ACTIONS)[number];

const txt = (v: any, max = 4000) => String(v ?? "").trim().slice(0, max);
const jsonOf = (v: any, fallback: any) => {
  if (v && typeof v === "object") return v;
  try {
    return JSON.parse(String(v || ""));
  } catch {
    return fallback;
  }
};

/** Chi tiết một hồ sơ: phiếu + phiếu trả hàng (RMA) / thu hồi lô liên quan + số phiếu cùng lô / sản phẩm (xu hướng). */
export async function getIncidentCase(id: number) {
  const inc = (await query("SELECT * FROM customer_incidents WHERE id = $1", [Number(id)])).rows[0];
  if (!inc) throw new CareError(404, "Không tìm thấy hồ sơ sự cố");
  const links = jsonOf(inc.case_links, {});
  const rmaCodes: string[] = Array.isArray(links.rma) ? links.rma : [];
  const recallCodes: string[] = Array.isArray(links.recall) ? links.recall : [];
  const [rmas, recalls, same] = await Promise.all([
    query(
      `SELECT rma_code, order_code, customer_name, status, reason_category, created_at FROM rma_returns
        WHERE rma_code = ANY($1::text[])
           OR ($2 <> '' AND order_code = $2)
           OR LOWER(customer_name) = LOWER($3)
        ORDER BY (rma_code = ANY($1::text[])) DESC, id DESC LIMIT 20`,
      [rmaCodes, String(inc.order_code || ""), String(inc.customer_name || "")]
    ).catch(() => ({ rows: [] as any[] })),
    query(
      `SELECT recall_code, product_code, product_name, lot_number, status, severity, created_at FROM lot_recalls
        WHERE recall_code = ANY($1::text[]) OR ($2 <> '' AND lot_number = $2)
        ORDER BY (recall_code = ANY($1::text[])) DESC, id DESC LIMIT 20`,
      [recallCodes, String(inc.lot_number || "")]
    ).catch(() => ({ rows: [] as any[] })),
    query(
      `SELECT incident_code, customer_name, severity, current_step, created_at FROM customer_incidents
        WHERE id <> $1 AND (($2 <> '' AND lot_number = $2) OR ($3 <> '' AND product_code = $3))
        ORDER BY id DESC LIMIT 20`,
      [inc.id, String(inc.lot_number || "").trim(), String(inc.product_code || "").trim()]
    ).catch(() => ({ rows: [] as any[] })),
  ]);
  return {
    incident: inc,
    related: {
      rma: rmas.rows.map((r: any) => ({ ...r, linked: rmaCodes.includes(r.rma_code) })),
      recall: recalls.rows.map((r: any) => ({ ...r, linked: recallCodes.includes(r.recall_code) })),
      similar: same.rows,
    },
  };
}

function assertCan(user: any, perms: string[], msg: string) {
  if (!perms.some((p) => hasPermission(user, p))) throw new CareError(403, msg);
}

const NOW_SQL = Symbol("now");
const HANDLE_MSG = "Bước này do bộ phận xử lý sự cố (Application / QA) thực hiện.";

/**
 * Thực hiện một bước của hồ sơ sự cố. Ghi cả cột cũ (current_step, root_cause_conclusion…) để màn 6 bước của
 * Application và cổng khách hàng luôn thấy cùng một tiến độ.
 */
export async function advanceIncident(user: any, id: number, action: string, body: any) {
  if (!(CASE_ACTIONS as readonly string[]).includes(action)) throw new CareError(400, "Bước xử lý không hợp lệ");
  const me = actorName(user) || "Nhân sự";
  const now = new Date().toISOString();
  let auditMsg = "";

  const updated = await withTransaction(async (c) => {
    const inc = (await c.query("SELECT * FROM customer_incidents WHERE id = $1 FOR UPDATE", [Number(id)])).rows[0];
    if (!inc) throw new CareError(404, "Không tìm thấy hồ sơ sự cố");
    const stage = caseStageOf(inc);
    const data = caseDataOf(inc);
    const verification = { ...data.verification };
    const containment = { ...data.containment, actions: [...(data.containment.actions || [])] };
    const capa: CaseCapa = { ...data.capa };
    const links = jsonOf(inc.case_links, {});
    const history: CaseEvent[] = Array.isArray(jsonOf(inc.case_history, [])) ? [...jsonOf(inc.case_history, [])] : [];
    const set: Record<string, any> = {};
    const log = (a: string, note?: string) => history.push({ at: now, by: me, action: a, ...(note ? { note: note.slice(0, 500) } : {}) });
    const closed = stage === "CLOSED" || stage === "CLOSED_INVALID";
    if (closed && action !== "link") throw new CareError(409, "Hồ sơ đã đóng.");
    const requireOpenTracks = () => {
      if (verification.is_valid !== true) throw new CareError(409, "Cần xác minh đây là sự cố thật trước khi xử lý hai nhánh.");
    };

    switch (action) {
      case "take": {
        assertCan(user, ["care.incident.handle"], HANDLE_MSG);
        const assignee = txt(body.assigned_to, 100) || me;
        set.assigned_to = assignee;
        set.handled_by = me;
        if (String(inc.current_step || "Step1") === "Step1") set.current_step = "Step2";
        set.status = "INVESTIGATING";
        log("Nhận xử lý / phân công", `Phụ trách: ${assignee}`);
        auditMsg = `nhận xử lý (phụ trách ${assignee})`;
        break;
      }
      case "verify": {
        assertCan(user, ["care.incident.handle"], HANDLE_MSG);
        if (stage !== "RECEIVED" && stage !== "VERIFYING") throw new CareError(409, "Hồ sơ đã qua bước xác minh.");
        if (typeof body.is_valid !== "boolean") throw new CareError(400, "Chọn kết luận: có hay không phải sự cố.");
        const conclusion = txt(body.conclusion);
        if (!conclusion) throw new CareError(400, "Cần ghi kết luận xác minh (căn cứ, dữ liệu đã kiểm tra).");
        Object.assign(verification, { is_valid: body.is_valid, evidence: txt(body.evidence), conclusion, by: me, at: now });
        set.handled_by = me;
        if (!inc.assigned_to) set.assigned_to = me;
        if (body.is_valid === false) {
          const reply = txt(body.customer_reply);
          if (!reply) throw new CareError(400, "Không phải sự cố: cần ghi nội dung phản hồi cho khách trước khi đóng.");
          verification.customer_reply = reply;
          Object.assign(set, {
            current_step: "Completed",
            resolution_status: "Not an issue",
            status: "CLOSED_NOT_ISSUE",
            not_real_issue_reason: conclusion,
            final_customer_solution: reply,
            closed_at: NOW_SQL,
          });
          log("Xác minh: không phải sự cố → đóng hồ sơ", conclusion);
          auditMsg = "xác minh KHÔNG phải sự cố, đóng hồ sơ";
        } else {
          Object.assign(set, { current_step: "Step3", resolution_status: "Investigating", status: "INVESTIGATING" });
          if (!inc.due_date) {
            const days = (INCIDENT_SLA_DAYS[String(inc.severity)] || INCIDENT_SLA_DAYS.MEDIUM).close;
            set.due_date = new Date(Date.now() + days * 86400000).toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
          }
          if (!capa.owner) capa.owner = txt(inc.assigned_to, 100) || me;
          log("Xác minh: là sự cố thật → mở 2 nhánh (khách hàng | CAPA)", conclusion);
          auditMsg = "xác minh là sự cố thật, mở xử lý khách hàng và CAPA";
        }
        break;
      }
      case "containment_add": {
        assertCan(user, ["care.incident.report", "care.incident.handle"], "Bạn không có quyền ghi biện pháp xử lý cho khách.");
        requireOpenTracks();
        const type = CONTAINMENT_TYPES[String(body.type)] ? String(body.type) : "";
        const note = txt(body.note, 2000);
        if (!type || !note) throw new CareError(400, "Cần chọn biện pháp và mô tả đã làm gì cho khách.");
        const refCode = txt(body.ref_code, 100);
        containment.actions!.push({ type, note, ...(refCode ? { ref_code: refCode } : {}), by: me, at: now });
        if (containment.satisfied === false) containment.satisfied = null; // có biện pháp mới → chờ khách xác nhận lại
        log(`Nhánh khách hàng: ${CONTAINMENT_TYPES[type]}`, note);
        auditMsg = `ghi biện pháp cho khách: ${CONTAINMENT_TYPES[type]}`;
        break;
      }
      case "containment_confirm": {
        assertCan(user, ["care.incident.report", "care.incident.handle"], "Bạn không có quyền xác nhận mức hài lòng của khách.");
        requireOpenTracks();
        if (typeof body.satisfied !== "boolean") throw new CareError(400, "Chọn khách đã hài lòng hay chưa.");
        if (body.satisfied && !(containment.actions || []).length) throw new CareError(400, "Chưa có biện pháp nào đã làm cho khách.");
        const note = txt(body.note, 2000);
        if (!note) throw new CareError(400, "Ghi phản hồi của khách (ai xác nhận, qua kênh nào).");
        Object.assign(containment, { satisfied: body.satisfied, satisfaction_note: note, confirmed_by: me, confirmed_at: now });
        log(body.satisfied ? "Nhánh khách hàng: khách xác nhận hài lòng" : "Nhánh khách hàng: khách CHƯA hài lòng", note);
        auditMsg = body.satisfied ? "khách xác nhận hài lòng" : "khách chưa hài lòng";
        break;
      }
      case "capa_save": {
        assertCan(user, ["care.incident.handle"], HANDLE_MSG);
        requireOpenTracks();
        const f = body.capa || {};
        if (f.method !== undefined) capa.method = txt(f.method, 30);
        if (Array.isArray(f.five_why)) capa.five_why = f.five_why.slice(0, 7).map((x: any) => txt(x, 1000));
        if (f.ishikawa && typeof f.ishikawa === "object") {
          capa.ishikawa = Object.fromEntries(Object.entries(f.ishikawa).slice(0, 6).map(([k, v]) => [k.slice(0, 20), txt(v, 1000)]));
        }
        for (const k of ["root_cause", "customer_reply", "correction", "corrective", "preventive"] as const) {
          if (f[k] !== undefined) capa[k] = txt(f[k]);
        }
        if (f.owner !== undefined) capa.owner = txt(f.owner, 100);
        for (const k of ["due_date", "effectiveness_due"] as const) {
          if (f[k] !== undefined) capa[k] = /^\d{4}-\d{2}-\d{2}$/.test(String(f[k])) ? String(f[k]) : "";
        }
        // nội dung CAPA đổi → hiệu lực phải kiểm tra lại
        if (capa.effective === false || capa.effective === true) {
          if (["root_cause", "corrective", "preventive"].some((k) => f[k] !== undefined && f[k] !== (data.capa as any)[k])) capa.effective = null;
        }
        Object.assign(set, {
          root_cause_conclusion: capa.root_cause || null,
          corrective_actions: [capa.correction ? `Khắc phục tức thời (Correction): ${capa.correction}` : "", capa.corrective || ""].filter(Boolean).join("\n") || null,
          preventive_actions: capa.preventive || null,
          final_customer_solution: capa.customer_reply || inc.final_customer_solution || null,
          capa_action:
            [
              capa.customer_reply ? `Trả lời khách: ${capa.customer_reply}` : "",
              capa.correction ? `Correction: ${capa.correction}` : "",
              capa.corrective ? `Corrective action: ${capa.corrective}` : "",
              capa.preventive ? `Preventive action: ${capa.preventive}` : "",
            ]
              .filter(Boolean)
              .join("\n\n") || null,
        });
        log("Nhánh CAPA: cập nhật phân tích nguyên nhân / CAPA", capa.root_cause ? `Nguyên nhân: ${capa.root_cause}` : undefined);
        auditMsg = "cập nhật nguyên nhân gốc / CAPA";
        break;
      }
      case "capa_verify": {
        assertCan(user, ["care.incident.handle"], HANDLE_MSG);
        requireOpenTracks();
        if (!capa.root_cause) throw new CareError(400, "Chưa có kết luận nguyên nhân gốc.");
        if (!capa.corrective && !capa.preventive) throw new CareError(400, "Chưa có hành động khắc phục / phòng ngừa để kiểm tra hiệu lực.");
        if (typeof body.effective !== "boolean") throw new CareError(400, "Chọn CAPA có hiệu lực hay không.");
        const result = txt(body.result, 2000);
        if (!result) throw new CareError(400, "Ghi bằng chứng kiểm tra hiệu lực (theo dõi bao lâu, kết quả lô / khách sau đó).");
        Object.assign(capa, { effective: body.effective, effectiveness_result: result, verified_by: me, verified_at: now });
        log(body.effective ? "Nhánh CAPA: kiểm tra hiệu lực ĐẠT" : "Nhánh CAPA: hiệu lực KHÔNG đạt → làm lại CAPA", result);
        auditMsg = body.effective ? "CAPA có hiệu lực" : "CAPA không hiệu lực";
        break;
      }
      case "close": {
        assertCan(user, ["care.incident.handle"], HANDLE_MSG);
        if (stage !== "READY_TO_CLOSE") throw new CareError(409, "Chỉ đóng khi khách đã hài lòng và CAPA đã kiểm tra hiệu lực.");
        Object.assign(set, { current_step: "Completed", resolution_status: "Resolved", status: "RESOLVED", closed_at: NOW_SQL });
        log("Đóng hồ sơ sự cố", txt(body.note, 500) || undefined);
        auditMsg = "đóng hồ sơ";
        break;
      }
      case "link": {
        assertCan(user, ["care.incident.report", "care.incident.handle"], "Bạn không có quyền liên kết chứng từ cho hồ sơ này.");
        const kind = body.kind === "recall" ? "recall" : body.kind === "rma" ? "rma" : "";
        const code = txt(body.code, 100);
        if (!kind || !code) throw new CareError(400, "Thiếu loại hoặc mã chứng từ cần liên kết.");
        const exists = (
          await c.query(kind === "rma" ? "SELECT 1 FROM rma_returns WHERE rma_code = $1" : "SELECT 1 FROM lot_recalls WHERE recall_code = $1", [code])
        ).rows.length;
        if (!exists) throw new CareError(404, `Không tìm thấy ${kind === "rma" ? "phiếu trả hàng" : "phiếu thu hồi lô"} ${code}.`);
        const list: string[] = Array.isArray(links[kind]) ? links[kind] : [];
        const unlink = body.unlink === true;
        links[kind] = unlink ? list.filter((x) => x !== code) : Array.from(new Set([...list, code]));
        set.case_links = JSON.stringify(links);
        log(`${unlink ? "Bỏ liên kết" : "Liên kết"} ${kind === "rma" ? "phiếu trả hàng" : "thu hồi lô"} ${code}`);
        auditMsg = `${unlink ? "bỏ liên kết" : "liên kết"} ${code}`;
        break;
      }
    }

    const next = { ...inc, ...set, verification, containment, capa_track: capa };
    if (!set.current_step && action !== "take" && action !== "link") set.current_step = legacyStepFor(next);
    // chỉ ghi phần dữ liệu của bước vừa làm (không chép ngược dữ liệu suy ra từ phiếu cũ vào cột mới khi không cần)
    if (action === "verify") set.verification = JSON.stringify(verification);
    if (action.startsWith("containment_")) set.containment = JSON.stringify(containment);
    if (action === "verify" || action.startsWith("capa_")) set.capa_track = JSON.stringify(capa);
    set.case_history = JSON.stringify(history.slice(-200));
    const cols = Object.keys(set).filter((k) => set[k] !== NOW_SQL);
    const nowCols = Object.keys(set).filter((k) => set[k] === NOW_SQL);
    const jsonCols = new Set(["verification", "containment", "capa_track", "case_history", "case_links"]);
    const assignments = [
      ...cols.map((k, i) => `${k} = $${i + 2}${jsonCols.has(k) ? "::jsonb" : ""}`),
      ...nowCols.map((k) => `${k} = NOW()`),
      "updated_at = NOW()",
    ].join(", ");
    return (
      await c.query(`UPDATE customer_incidents SET ${assignments} WHERE id = $1 RETURNING *`, [inc.id, ...cols.map((k) => set[k])])
    ).rows[0];
  });

  await logAudit(
    "CUSTOMER_INCIDENT_STEP",
    "QUALITY_ALERT",
    `${me} — hồ sơ ${updated.incident_code} (${updated.customer_name}): ${auditMsg}. Giai đoạn: ${CASE_STAGE_LABEL[caseStageOf(updated)]}`
  );
  return updated;
}
