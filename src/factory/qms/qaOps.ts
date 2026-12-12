import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { authorize, SYSTEM_ACTOR, type AuthzActor } from "../core/authz";
import { writeAudit } from "../core/audit";
import { vnToday, addDays } from "../core/dates";
import { FactoryError, invalid, notFound } from "../core/errors";
import { nextNumber } from "../core/numbering";
import { insertRecord, parseInput } from "../core/records";
import { isPlaceholderUom } from "../master/service";
import { insertSignature, recordHash, type SignatureCredential } from "../core/signature";
import { listPortalActivePersonnel } from "../core/hrDirectory";
import { notifyUsers } from "../core/notifications";
import { listDepartmentStaffForKitAndQa } from "../kit/ordersEbr";
import { raiseDeviation } from "./incidents";
import { createQcTest, getQcTest, registerQcSubject, runTransition } from "./qcTests";
import { syncDeviceModelsWithSpecItems } from "./specs";
import { createStockDocument, stockDocumentMachine } from "../inv/documents";
import {
  normalizeQcFormsConfig,
  resolveCoaTemplate,
  suggestCoaTemplateKey,
  type CoaCustomFields,
  type HrQcPersonnelInput,
  type QcFormsConfig,
} from "../../frontend/factory/qcSignatures";
import "./permissions";
import { internalQcPrepLotSql } from "../prep/internalQc";
import { awaitingSupplyReceiptLotSql } from "../purchase/internalSupply";

const QC_FORMS_SETTING_KEY = "qms.qc_forms_config";

export async function listHrQaPersonnel(): Promise<HrQcPersonnelInput[]> {
  const all = await listPortalActivePersonnel();
  if (!all) return [];
  return all
    .filter(
      (p) =>
        p.canonical_dept === "QA" ||
        /qc|qa|chất lượng/i.test(`${p.department} ${p.position}`)
    )
    .map((p) => ({
      employee_code: p.employee_code,
      full_name: p.full_name,
      position: p.position,
      email: p.email,
    }));
}

export async function loadQcFormsConfig(
  tx: Tx
): Promise<{ coaTemplate: any; qcFormsConfig: QcFormsConfig; qaPersonnel: HrQcPersonnelInput[] }> {
  const coaTplRow = (await tx.query("SELECT * FROM qms.coa_template_config WHERE id = 1")).rows[0] ?? null;
  let formsSettingVal: Partial<QcFormsConfig> | null = null;
  try {
    const settingRow = (await tx.query("SELECT value FROM core.setting WHERE key = $1", [QC_FORMS_SETTING_KEY])).rows[0];
    if (settingRow?.value && typeof settingRow.value === "object") {
      formsSettingVal = settingRow.value as Partial<QcFormsConfig>;
    }
  } catch {
    // core.setting may be minimal in stripped unit test DBs
  }
  const qaPersonnel = await listHrQaPersonnel();
  const qcFormsConfig = normalizeQcFormsConfig(coaTplRow, formsSettingVal, qaPersonnel);
  const coaTemplate = coaTplRow ?? {
    company_name: `${qcFormsConfig.company_name_vi} — ${qcFormsConfig.company_name_en}`,
    document_title: `${qcFormsConfig.coa.title_bi_main} / ${qcFormsConfig.coa.title_bi_sub}`,
    iso_subtitle: qcFormsConfig.iso_badge_vi,
    address_line: qcFormsConfig.address_vi,
    footer_statement: qcFormsConfig.footer_note,
    approver_title: `${qcFormsConfig.manager_label_vi} / ${qcFormsConfig.manager_label_en}`,
    results_display_mode: qcFormsConfig.coa.results_mode,
    default_coa_parameters: qcFormsConfig.coa.custom_summary_rows,
  };
  return { coaTemplate, qcFormsConfig, qaPersonnel };
}

registerQcSubject("LOT", {
  label: async (tx, id) => {
    const l = (
      await tx.query(
        "SELECT l.code, i.code AS item_code, i.name AS item_name FROM inv.lot l JOIN master.item i ON i.id = l.item_id WHERE l.id = $1",
        [id]
      )
    ).rows[0];
    return l ? `lô ${l.code} (${l.item_code} — ${l.item_name})` : `lô ${id}`;
  },
  onReviewed: async (tx, actor, test) => {
    if (test.overall_result === "PASS") {
      await issueCoaFromQcTest(tx, actor, { test_id: test.id });
    }
  },
});

let qaOpsSchemaEnsured = false;

export async function ensureQaOpsSchema(tx: Tx): Promise<void> {
  if (qaOpsSchemaEnsured) return;
  await tx.query("INSERT INTO qms.coa_template_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING");
  await tx.query("SAVEPOINT sp_ensure_qa_assignee_cols");
  try {
    await tx.query(`
      ALTER TABLE qms.qc_test
        ADD COLUMN IF NOT EXISTS qa_assignee_id integer,
        ADD COLUMN IF NOT EXISTS qa_assignee_name text;
      ALTER TABLE inv.lot
        ADD COLUMN IF NOT EXISTS qa_assignee_id integer,
        ADD COLUMN IF NOT EXISTS qa_assignee_name text;
      ALTER TABLE device.device_unit
        ADD COLUMN IF NOT EXISTS qa_assignee_name text;
    `);
    await tx.query("RELEASE SAVEPOINT sp_ensure_qa_assignee_cols");
  } catch {
    await tx.query("ROLLBACK TO SAVEPOINT sp_ensure_qa_assignee_cols").catch(() => {});
  }
  qaOpsSchemaEnsured = true;
}

/**
 * Returns the Unified QC Reception Queue & Overview:
 * - Lots awaiting QC sampling or testing (`QUARANTINE` / `PENDING_QC`), classified into:
 *   - `IQC` (Raw Materials, Reagents, Components, Consumables)
 *   - `IPQC` (Semi-finished Mixes, Buffers, Preparations)
 *   - `FQC` (Finished Kits, Oligo, Devices)
 * - Reference Standards & Control Panels summary
 * - QC Analytical Methods & Validation library
 * - QC Retention Samples & Stability schedule
 */
export async function getQaOpsDashboard(tx: Tx, actor: AuthzActor) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.view");

  // 1. Unified QC Reception Queue (all lots in QUARANTINE or PENDING_QC, plus recently released lots)
  const queueLots = (
    await tx.query(
      `SELECT l.id AS lot_id,
              l.code AS lot_code,
              l.status AS lot_status,
              l.origin,
              l.mfr_lot_no,
              l.received_date::text AS received_date,
              l.expiry_date::text AS expiry_date,
              l.version AS lot_version,
              i.id AS item_id,
              i.code AS item_code,
              i.name AS item_name,
              i.item_type,
              i.base_uom,
              COALESCE((
                SELECT SUM(sb.qty_on_hand)
                  FROM inv.stock_balance sb
                 WHERE sb.lot_id = l.id
              ), 0)::float AS qty_on_hand,
              (
                SELECT string_agg(DISTINCT w.code || '·' || loc.code, ', ')
                  FROM inv.stock_balance sb
                  JOIN master.location loc ON loc.id = sb.location_id
                  JOIN master.warehouse w ON w.id = loc.warehouse_id
                 WHERE sb.lot_id = l.id AND sb.qty_on_hand > 0
              ) AS warehouse_locations,
              (
                SELECT s.code
                  FROM qms.qc_spec s
                 WHERE s.item_id = i.id AND s.status = 'EFFECTIVE'
                 ORDER BY s.spec_version DESC LIMIT 1
              ) AS effective_spec_code,
              (
                SELECT t.id
                  FROM qms.qc_test t
                 WHERE (t.entity_type = 'LOT' AND t.entity_id = l.id)
                    OR EXISTS (
                      SELECT 1 FROM kit.production_order po
                       WHERE po.lot_id = l.id
                         AND (po.qc_test_id = t.id OR (t.entity_type = 'PRODUCTION_ORDER' AND t.entity_id = po.id))
                    )
                 ORDER BY t.created_at DESC LIMIT 1
              ) AS latest_test_id,
              (
                SELECT t.code
                  FROM qms.qc_test t
                 WHERE (t.entity_type = 'LOT' AND t.entity_id = l.id)
                    OR EXISTS (
                      SELECT 1 FROM kit.production_order po
                       WHERE po.lot_id = l.id
                         AND (po.qc_test_id = t.id OR (t.entity_type = 'PRODUCTION_ORDER' AND t.entity_id = po.id))
                    )
                 ORDER BY t.created_at DESC LIMIT 1
              ) AS latest_test_code,
              (
                SELECT t.status
                  FROM qms.qc_test t
                 WHERE (t.entity_type = 'LOT' AND t.entity_id = l.id)
                    OR EXISTS (
                      SELECT 1 FROM kit.production_order po
                       WHERE po.lot_id = l.id
                         AND (po.qc_test_id = t.id OR (t.entity_type = 'PRODUCTION_ORDER' AND t.entity_id = po.id))
                    )
                 ORDER BY t.created_at DESC LIMIT 1
              ) AS latest_test_status,
              (
                SELECT t.overall_result
                  FROM qms.qc_test t
                 WHERE (t.entity_type = 'LOT' AND t.entity_id = l.id)
                    OR EXISTS (
                      SELECT 1 FROM kit.production_order po
                       WHERE po.lot_id = l.id
                         AND (po.qc_test_id = t.id OR (t.entity_type = 'PRODUCTION_ORDER' AND t.entity_id = po.id))
                    )
                 ORDER BY t.created_at DESC LIMIT 1
              ) AS latest_test_result,
              (
                SELECT c.code
                  FROM kit.coa_certificate c
                 WHERE c.lot_id = l.id
                 ORDER BY c.issued_at DESC LIMIT 1
              ) AS issued_coa_code,
              l.qa_assignee_id,
              COALESCE(
                NULLIF(trim(l.qa_assignee_name), ''),
                (
                  SELECT NULLIF(trim(po.qa_assignee_name), '')
                    FROM kit.production_order po
                   WHERE po.lot_id = l.id
                   ORDER BY po.created_at DESC LIMIT 1
                ),
                (
                  SELECT COALESCE(NULLIF(trim(t.qa_assignee_name), ''), up.display_name)
                    FROM qms.qc_test t
                    LEFT JOIN core.user_profile up ON up.user_id = COALESCE(t.qa_assignee_id, t.analyst_id)
                   WHERE (t.entity_type = 'LOT' AND t.entity_id = l.id)
                      OR EXISTS (
                        SELECT 1 FROM kit.production_order po
                         WHERE po.lot_id = l.id
                           AND (po.qc_test_id = t.id OR (t.entity_type = 'PRODUCTION_ORDER' AND t.entity_id = po.id))
                      )
                   ORDER BY t.created_at DESC LIMIT 1
                )
              ) AS qa_assignee_name
         FROM inv.lot l
         JOIN master.item i ON i.id = l.item_id
        WHERE l.status IN ('QUARANTINE', 'PENDING_QC')
          AND NOT ${internalQcPrepLotSql("l")}
          AND NOT ${awaitingSupplyReceiptLotSql("l")}
          AND NOT EXISTS (
            SELECT 1 FROM kit.production_order po
             WHERE po.lot_id = l.id
               AND l.origin_entity_type = 'KIT_ORDER'
               AND po.status IN ('DRAFT', 'CANCELLED')
          )
        ORDER BY CASE WHEN l.status = 'QUARANTINE' THEN 0 ELSE 1 END, l.created_at DESC
        LIMIT 120`
    )
  ).rows.map((r) => {
    let qc_category: "IQC" | "IPQC" | "FQC" = "IQC";
    if (r.item_type === "SEMI_FINISHED" || r.origin === "PREPARATION") {
      qc_category = "IPQC";
    } else if (["FINISHED_KIT", "DEVICE"].includes(r.item_type) || ["PRODUCTION", "SYNTHESIS"].includes(r.origin)) {
      qc_category = "FQC";
    }
    return { ...r, queue_entity_type: "LOT" as const, qc_category };
  });

  // 1b. Also include Device Serials currently waiting in FQC (device.device_unit.status = 'FQC') in the 1-Stop Reception Queue
  let queueDevices: any[] = [];
  await tx.query("SAVEPOINT sp_queue_devices");
  try {
    await tx.query(
      `UPDATE qms.qc_test t
          SET status = 'PLANNED',
              updated_at = now()
         FROM device.device_unit du
        WHERE t.entity_type = 'DEVICE_UNIT'
          AND t.entity_id = du.id
          AND t.status = 'CANCELLED'
          AND du.status = 'FQC'
          AND du.fqc_passed IS NOT TRUE
          AND t.updated_at < now() - interval '45 seconds'
          AND NOT EXISTS (
            SELECT 1 FROM qms.qc_test t2
             WHERE t2.entity_type = 'DEVICE_UNIT'
               AND t2.entity_id = du.id
               AND t2.status <> 'CANCELLED'
          )`
    );
    queueDevices = (
      await tx.query(
        `SELECT du.id AS lot_id,
                du.id AS unit_id,
                du.serial_no AS lot_code,
                'PENDING_QC'::text AS lot_status,
                'DEVICE_ORDER'::text AS origin,
                dord.code AS mfr_lot_no,
                du.created_at::date::text AS received_date,
                NULL::text AS expiry_date,
                du.version AS lot_version,
                dm.item_id,
                dm.code AS item_code,
                (dm.name || CASE WHEN drev.revision IS NOT NULL THEN ' (Rev ' || drev.revision || ')' ELSE '' END) AS item_name,
                'DEVICE'::text AS item_type,
                'máy'::text AS base_uom,
                1::float AS qty_on_hand,
                w.code AS warehouse_locations,
                qt.spec_code AS effective_spec_code,
                qt.id AS latest_test_id,
                qt.code AS latest_test_code,
                qt.status AS latest_test_status,
                qt.overall_result AS latest_test_result,
                NULL::text AS issued_coa_code,
                COALESCE(qt.qa_assignee_id, du.fqc_assignee_id, qt.analyst_id) AS qa_assignee_id,
                COALESCE(
                  NULLIF(trim(qt.qa_assignee_name), ''),
                  NULLIF(trim(du.qa_assignee_name), ''),
                  qa_up.display_name
                ) AS qa_assignee_name
           FROM device.device_unit du
           JOIN device.device_order dord ON dord.id = du.order_id
           JOIN device.device_model dm ON dm.id = du.model_id
           LEFT JOIN device.model_revision drev ON drev.id = du.model_revision_id
           LEFT JOIN master.warehouse w ON w.id = dord.warehouse_id
           LEFT JOIN LATERAL (
             SELECT t.id, t.code, t.status, t.overall_result, t.analyst_id, t.qa_assignee_id, t.qa_assignee_name, s.code AS spec_code
               FROM qms.qc_test t
               LEFT JOIN qms.qc_spec s ON s.id = t.spec_id
              WHERE (t.id = du.fqc_test_id OR (t.entity_type = 'DEVICE_UNIT' AND t.entity_id = du.id))
                AND t.status <> 'CANCELLED'
              ORDER BY (t.id = du.fqc_test_id) DESC, t.created_at DESC
              LIMIT 1
           ) qt ON true
           LEFT JOIN core.user_profile qa_up ON qa_up.user_id = COALESCE(qt.qa_assignee_id, du.fqc_assignee_id, qt.analyst_id)
          WHERE du.status = 'FQC'
            AND du.fqc_passed IS NOT TRUE
          ORDER BY du.updated_at DESC, du.serial_no ASC
          LIMIT 60`
      )
    ).rows.map((r) => ({
      ...r,
      queue_entity_type: "DEVICE_UNIT" as const,
      qc_category: "FQC" as const,
    }));
    await tx.query("RELEASE SAVEPOINT sp_queue_devices");
  } catch {
    await tx.query("ROLLBACK TO SAVEPOINT sp_queue_devices").catch(() => {});
  }

  // 2. Reference Standards
  const standards = (
    await tx.query(
      `SELECT rs.*,
              (SELECT count(*)::int FROM qms.reference_standard_usage u WHERE u.standard_id = rs.id) AS usage_count
         FROM qms.reference_standard rs
        ORDER BY rs.status ASC, rs.code ASC`
    )
  ).rows;

  // 3. Recent Reference Standard Usages
  const standardUsages = (
    await tx.query(
      `SELECT u.*,
              rs.code AS standard_code,
              rs.name AS standard_name,
              rs.standard_type,
              rs.target_metric,
              rs.lower_limit,
              rs.upper_limit,
              rs.unit,
              t.code AS test_code,
              up.display_name AS user_name
         FROM qms.reference_standard_usage u
         JOIN qms.reference_standard rs ON rs.id = u.standard_id
         LEFT JOIN qms.qc_test t ON t.id = u.test_id
         LEFT JOIN core.user_profile up ON up.user_id = u.used_by
        ORDER BY u.used_at DESC
        LIMIT 100`
    )
  ).rows;

  // 4. QC Analytical Methods
  const methods = (
    await tx.query(
      `SELECT m.*, up.display_name AS approved_by_name
         FROM qms.qc_method m
         LEFT JOIN core.user_profile up ON up.user_id = m.approved_by
        ORDER BY m.code ASC, m.version_no DESC`
    )
  ).rows;

  // 5. Retention Samples & Stability
  const retentionSamples = (
    await tx.query(
      `SELECT r.*,
              l.code AS lot_code,
              l.expiry_date::text AS lot_expiry_date,
              i.code AS item_code,
              i.name AS item_name
         FROM qms.retention_sample r
         JOIN master.item i ON i.id = r.item_id
         LEFT JOIN inv.lot l ON l.id = r.lot_id
        ORDER BY r.retained_date DESC, r.code DESC`
    )
  ).rows;

  // 6. All active lots (including RELEASED) for proactive QC test creation (IQC / IPQC / FQC / STABILITY)
  const allLots = (
    await tx.query(
      `SELECT l.id AS lot_id,
              l.code AS lot_code,
              l.status AS lot_status,
              l.origin,
              i.code AS item_code,
              i.name AS item_name,
              i.item_type,
              i.base_uom
         FROM inv.lot l
         JOIN master.item i ON i.id = l.item_id
        WHERE l.status IN ('QUARANTINE', 'PENDING_QC', 'RELEASED')
          AND NOT ${internalQcPrepLotSql("l")}
          AND NOT ${awaitingSupplyReceiptLotSql("l")}
          AND NOT EXISTS (
            SELECT 1 FROM kit.production_order po
             WHERE po.lot_id = l.id
               AND l.origin_entity_type = 'KIT_ORDER'
               AND po.status IN ('DRAFT', 'CANCELLED')
          )
        ORDER BY CASE WHEN l.status IN ('QUARANTINE', 'PENDING_QC') THEN 0 ELSE 1 END, l.created_at DESC
        LIMIT 150`
    )
  ).rows;

  // 7. Official COAs issued by QA/QC and mapped across Production & Sales
  const issuedCoas = (
    await tx.query(
      `SELECT c.*,
              po.code AS order_code,
              io.kd_po_code AS kd_po_code,
              po.actual_ph::float AS actual_ph,
              COALESCE(po.is_demo, false) AS is_demo,
              po.demo_specification AS demo_specification,
              COALESCE(b.tccs_code, b_item.tccs_code) AS tccs_code,
              COALESCE(b.specification, b_item.specification) AS bom_specification,
              COALESCE(b.storage_condition, b_item.storage_condition) AS bom_storage_condition,
              COALESCE(b.shelf_life_months, b_item.shelf_life_months) AS shelf_life_months,
              i.storage_condition AS item_storage_condition,
              rv.display_name AS reviewer_name,
              (c.superseded_by_id IS NOT NULL OR EXISTS (SELECT 1 FROM kit.coa_certificate child WHERE child.amended_from_id = c.id)) AS is_superseded
         FROM kit.coa_certificate c
         LEFT JOIN kit.production_order po ON po.id = c.production_order_id
         LEFT JOIN intake.internal_order_line iol ON iol.id = po.internal_order_line_id
         LEFT JOIN intake.internal_order io ON io.id = iol.order_id
         LEFT JOIN inv.lot l ON l.id = c.lot_id
         LEFT JOIN master.item i ON i.id = l.item_id
         LEFT JOIN kit.bom b ON b.id = po.bom_id
         LEFT JOIN LATERAL (
           SELECT b2.tccs_code, b2.specification, b2.storage_condition, b2.shelf_life_months
             FROM kit.bom b2
            WHERE b2.product_item_id = l.item_id
            ORDER BY (b2.status = 'EFFECTIVE') DESC, b2.bom_version DESC
            LIMIT 1
         ) b_item ON po.bom_id IS NULL AND l.item_id IS NOT NULL
         LEFT JOIN qms.qc_test qt ON qt.id = c.qc_test_id
         LEFT JOIN core.user_profile rv ON rv.user_id = qt.reviewer_id
        ORDER BY c.issued_at DESC, c.revision_no DESC
        LIMIT 100`
    )
  ).rows;

  // 8. Global COA & QC Report Template Configuration
  const { coaTemplate, qcFormsConfig, qaPersonnel } = await loadQcFormsConfig(tx);
  const { qa_staff } = await listDepartmentStaffForKitAndQa(tx).catch(() => ({ qa_staff: [] }));

  return {
    reception_queue: [...queueLots, ...queueDevices],
    all_lots: allLots,
    standards,
    standard_usages: standardUsages,
    methods,
    retention_samples: retentionSamples,
    issued_coas: issuedCoas,
    coa_template: coaTemplate,
    qc_forms_config: qcFormsConfig,
    qa_personnel: qaPersonnel,
    qa_staff,
  };
}

/**
 * Ensures an EFFECTIVE `qms.qc_spec` exists for `item_id` so QC reception never fails with "No effective spec".
 */
async function ensureEffectiveSpecForItem(
  tx: Tx,
  actor: AuthzActor,
  itemId: string,
  testKind: "IQC" | "IPQC" | "FQC" | "RELEASE" | "STABILITY"
): Promise<{ id: string; code: string }> {
  const appliesOrder = testKind === "IQC" ? ["RECEIPT", "ITEM", "PRODUCT"] : ["PRODUCT", "ITEM", "RECEIPT"];
  for (const ap of appliesOrder) {
    const found = (
      await tx.query(
        `SELECT s.id, s.code
           FROM qms.qc_spec s
          WHERE (s.item_id = $1 OR EXISTS (SELECT 1 FROM qms.qc_spec_item si WHERE si.spec_id = s.id AND si.item_id = $1))
            AND s.applies_to = $2
            AND s.status = 'EFFECTIVE'
          ORDER BY s.spec_version DESC LIMIT 1`,
        [itemId, ap]
      )
    ).rows[0];
    if (found) return found;
  }

  const item = (await tx.query("SELECT id, code, name, item_type FROM master.item WHERE id = $1", [itemId])).rows[0];
  if (!item) throw notFound("vật tư / sản phẩm");

  const appliesTo = testKind === "IQC" ? "RECEIPT" : item.item_type === "FINISHED_KIT" ? "PRODUCT" : "ITEM";
  const specCode = await nextNumber(tx, "QC_SPEC");
  const spec = (
    await tx.query(
      `INSERT INTO qms.qc_spec
         (code, spec_version, name, applies_to, item_id, status, effective_at, notes, created_by, updated_by)
       VALUES ($1, 1, $2, $3, $4, 'EFFECTIVE', now(), $5, $6, $6)
       RETURNING id, code`,
      [
        specCode,
        `Tiêu chuẩn ${testKind} — ${item.code} ${item.name}`,
        appliesTo,
        item.id,
        `Tiêu chuẩn kiểm định tự động kích hoạt khi tiếp nhận mẫu ${testKind}`,
        actor.userId,
      ]
    )
  ).rows[0];

  const defaultParams =
    item.item_type === "FINISHED_KIT"
      ? [
          { seq: 1, name: "Ngoại quan, Quy cách đóng gói & Tem nhãn hộp Kit", method: "MTH-VIS-001 (Kiểm tra ngoại quan)", unit: null, value_type: "PASS_FAIL", min: null, max: null, target: "Đạt" },
          { seq: 2, name: "Tín hiệu Chứng dương chuẩn (Positive Control Ct)", method: "MTH-PCR-001 (Real-time qPCR)", unit: "Ct", value_type: "NUMERIC", min: 24, max: 30, target: null },
          { seq: 3, name: "Chứng âm (Negative Control / NTC) không lên tín hiệu", method: "MTH-PCR-001 (Real-time qPCR)", unit: null, value_type: "PASS_FAIL", min: null, max: null, target: "Đạt" },
          { seq: 4, name: "Giới hạn phát hiện (LoD 95% trên Panel chuẩn)", method: "MTH-PCR-001 (Real-time qPCR)", unit: "copies/rxn", value_type: "NUMERIC", min: 1, max: 20, target: null },
        ]
      : item.item_type === "SEMI_FINISHED"
        ? [
            { seq: 1, name: "Độ trong suốt & Đồng nhất dung dịch bán thành phẩm", method: "Kiểm tra cảm quan", unit: null, value_type: "PASS_FAIL", min: null, max: null, target: "Đạt" },
            { seq: 2, name: "Giá trị pH dung dịch ở 25°C", method: "MTH-PHY-001 (Đo pH chuẩn)", unit: "pH", value_type: "NUMERIC", min: 8.0, max: 8.6, target: null },
            { seq: 3, name: "Hoạt tính khuếch đại thử nghiệm trên mẫu chuẩn", method: "MTH-PCR-001 (Real-time qPCR)", unit: "Ct", value_type: "NUMERIC", min: 24, max: 30, target: null },
          ]
        : [
            { seq: 1, name: "Ngoại quan bao bì, niêm phong & Điều kiện nhiệt độ vận chuyển", method: "SOP-IQC-01 (Kiểm tra đầu vào)", unit: null, value_type: "PASS_FAIL", min: null, max: null, target: "Đạt" },
            { seq: 2, name: "Đối chiếu Giấy chứng nhận phân tích (COA) của Nhà sản xuất & Hạn dùng", method: "SOP-IQC-01 (Đối chiếu hồ sơ)", unit: null, value_type: "PASS_FAIL", min: null, max: null, target: "Đạt" },
            { seq: 3, name: "Kiểm tra chức năng / Độ tinh khiết đầu vào", method: "SOP-IQC-02 (Thử nghiệm đầu vào)", unit: null, value_type: "PASS_FAIL", min: null, max: null, target: "Đạt" },
          ];

  for (const p of defaultParams) {
    await tx.query(
      `INSERT INTO qms.qc_spec_parameter
         (spec_id, seq, name, method, unit, value_type, lower_limit, upper_limit, target, is_critical)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)`,
      [spec.id, p.seq, p.name, p.method, p.unit, p.value_type, p.min, p.max, p.target]
    );
  }

  return spec;
}

const receiveLotQcSchema = z.object({
  lot_id: z.string().uuid().optional(),
  unit_id: z.string().uuid().optional().nullable(),
  test_kind: z.enum(["IQC", "IPQC", "FQC", "RELEASE", "STABILITY"]).optional(),
  spec_id: z.string().uuid().optional().nullable(),
  qa_assignee_id: z.coerce.number().int().optional().nullable(),
  qa_assignee_name: z.string().trim().max(200).optional().nullable(),
});

/**
 * 1-Click QC Reception from `QA/QC` tab:
 * - Ensures an effective QC Specification exists for the lot's item
 * - Transitions the lot from `QUARANTINE` to `PENDING_QC` if needed
 * - Creates and returns the `qms.qc_test`
 */
/** Guards against receiving QC tests or releasing pre-allocated lots of DRAFT/CANCELLED Kit orders. */
async function assertLotNotDraftKitOrder(
  tx: Tx,
  lot: { id: string; code: string; origin_entity_type?: string | null },
  actionLabel: string
) {
  if (lot.origin_entity_type !== "KIT_ORDER") return;
  const draftPo = await tx.query(
    "SELECT code FROM kit.production_order WHERE lot_id = $1 AND status IN ('DRAFT', 'CANCELLED') LIMIT 1",
    [lot.id]
  );
  if (draftPo.rowCount) {
    throw invalid(
      `Lô ${lot.code} thuộc Lệnh sản xuất ${draftPo.rows[0].code} đang ở trạng thái Bản nháp hoặc Đã hủy — chưa thể ${actionLabel}.`
    );
  }
}

export async function receiveAndCreateQcTest(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.analyze");
  const d = parseInput(receiveLotQcSchema, input);

  // Branch A: Receiving / opening an FQC test for a Device Unit (Serial)
  if (d.unit_id) {
    const unit = (
      await tx.query(
        `SELECT du.*, dm.code AS model_code, dm.name AS model_name, dm.item_id, dm.fqc_spec_id
           FROM device.device_unit du
           JOIN device.device_model dm ON dm.id = du.model_id
          WHERE du.id = $1 FOR UPDATE`,
        [d.unit_id]
      )
    ).rows[0];
    if (!unit) throw notFound("thiết bị (serial)");
    const assigneeId = d.qa_assignee_id ?? unit.fqc_assignee_id ?? null;
    const assigneeName = d.qa_assignee_name?.trim() || unit.qa_assignee_name || null;
    if (assigneeId || assigneeName) {
      await tx.query(
        "UPDATE device.device_unit SET fqc_assignee_id = COALESCE($2, fqc_assignee_id), qa_assignee_name = COALESCE($3, qa_assignee_name) WHERE id = $1",
        [unit.id, assigneeId, assigneeName]
      );
    }
    const existingUnitTest = (
      await tx.query(
        `SELECT id, code, status, overall_result FROM qms.qc_test
          WHERE (id = $1 OR (entity_type = 'DEVICE_UNIT' AND entity_id = $2))
          ORDER BY (status <> 'CANCELLED') DESC, created_at DESC LIMIT 1`,
        [unit.fqc_test_id, unit.id]
      )
    ).rows[0];
    if (existingUnitTest && existingUnitTest.status !== "REVIEWED") {
      if (existingUnitTest.status === "CANCELLED") {
        await tx.query("UPDATE qms.qc_test SET status = 'PLANNED', overall_result = NULL, updated_at = now() WHERE id = $1", [existingUnitTest.id]);
      }
      await tx.query(
        `UPDATE device.device_unit
            SET status = CASE WHEN status = 'QA_PASSED' THEN 'FQC' ELSE status END,
                fqc_passed = false,
                fqc_test_id = $2,
                qa_released_by = CASE WHEN status = 'QA_PASSED' THEN NULL ELSE qa_released_by END,
                qa_released_at = CASE WHEN status = 'QA_PASSED' THEN NULL ELSE qa_released_at END,
                updated_at = now()
          WHERE id = $1`,
        [unit.id, existingUnitTest.id]
      );
      if (assigneeId || assigneeName) {
        await tx.query(
          "UPDATE qms.qc_test SET qa_assignee_id = COALESCE($2, qa_assignee_id), qa_assignee_name = COALESCE($3, qa_assignee_name), analyst_id = COALESCE($2, analyst_id) WHERE id = $1",
          [existingUnitTest.id, assigneeId, assigneeName]
        );
      }
      return { test_id: existingUnitTest.id, test_code: existingUnitTest.code, lot_code: unit.serial_no };
    }
    let specId = d.spec_id || unit.fqc_spec_id;
    if (!specId && unit.item_id) {
      specId = (await ensureEffectiveSpecForItem(tx, actor, unit.item_id, "FQC")).id;
    }
    if (!specId) {
      const anyEff = (await tx.query("SELECT id FROM qms.qc_spec WHERE status = 'EFFECTIVE' ORDER BY updated_at DESC LIMIT 1")).rows[0];
      specId = anyEff?.id;
    }
    if (!specId) throw invalid("Chưa có tiêu chuẩn QC hiệu lực để tạo phiếu FQC.");
    const newTest = await createQcTest(tx, actor, {
      entity_type: "DEVICE_UNIT",
      entity_id: unit.id,
      spec_id: specId,
      test_kind: "FQC",
    });
    await tx.query(
      `UPDATE device.device_unit
          SET status = CASE WHEN status = 'QA_PASSED' THEN 'FQC' ELSE status END,
              fqc_passed = false,
              fqc_test_id = $2,
              fqc_summary = NULL,
              qa_released_by = CASE WHEN status = 'QA_PASSED' THEN NULL ELSE qa_released_by END,
              qa_released_at = CASE WHEN status = 'QA_PASSED' THEN NULL ELSE qa_released_at END,
              updated_at = now()
        WHERE id = $1`,
      [unit.id, newTest.id]
    );
    if (assigneeId || assigneeName) {
      await tx.query(
        "UPDATE qms.qc_test SET qa_assignee_id = $2, qa_assignee_name = $3, analyst_id = COALESCE($2, analyst_id) WHERE id = $1",
        [newTest.id, assigneeId, assigneeName]
      );
    }
    return { test_id: newTest.id, test_code: newTest.code, lot_code: unit.serial_no };
  }

  if (!d.lot_id) throw invalid("Vui lòng chọn lô hàng hoặc thiết bị cần tiếp nhận QC.");

  const lot = (
    await tx.query(
      `SELECT l.*, i.code AS item_code, i.name AS item_name, i.item_type
         FROM inv.lot l
         JOIN master.item i ON i.id = l.item_id
        WHERE l.id = $1 FOR UPDATE`,
      [d.lot_id]
    )
  ).rows[0];
  if (!lot) throw notFound("lô hàng");

  await assertLotNotDraftKitOrder(tx, lot, "tiếp nhận và lập phiếu QC");
  // Hóa chất tự pha của phòng Oligo: phòng Oligo tự QC nội bộ, không lập phiếu IPQC tại phòng QC.
  const internalPrep = (await tx.query(`SELECT ${internalQcPrepLotSql("l")} AS internal FROM inv.lot l WHERE l.id = $1`, [lot.id])).rows[0];
  if (internalPrep?.internal) {
    throw invalid(
      `Lô ${lot.code} là hóa chất tự pha của phòng Oligo — phòng Oligo tự QC nội bộ (bấm "Xác nhận QC" ở Nhật ký pha chế), không lập phiếu QC tại phòng QC.`
    );
  }

  const assigneeId = d.qa_assignee_id ?? lot.qa_assignee_id ?? null;
  const assigneeName = d.qa_assignee_name?.trim() || lot.qa_assignee_name || null;
  if (assigneeId || assigneeName) {
    await tx.query(
      "UPDATE inv.lot SET qa_assignee_id = COALESCE($2, qa_assignee_id), qa_assignee_name = COALESCE($3, qa_assignee_name) WHERE id = $1",
      [lot.id, assigneeId, assigneeName]
    );
    if (assigneeName) {
      await tx.query(
        "UPDATE kit.production_order SET qa_assignee_name = COALESCE($2, qa_assignee_name) WHERE lot_id = $1",
        [lot.id, assigneeName]
      );
    }
  }

  // Check if an open test already exists for this lot (either LOT or linked PRODUCTION_ORDER)
  const existingOpen = (
    await tx.query(
      `SELECT t.id, t.code, t.status FROM qms.qc_test t
        WHERE (
          (t.entity_type = 'LOT' AND t.entity_id = $1)
          OR EXISTS (
            SELECT 1 FROM kit.production_order po
             WHERE po.lot_id = $1
               AND (po.qc_test_id = t.id OR (t.entity_type = 'PRODUCTION_ORDER' AND t.entity_id = po.id))
          )
        )
        AND t.status IN ('PLANNED', 'IN_PROGRESS', 'RESULTS_ENTERED')
        ORDER BY t.created_at DESC LIMIT 1`,
      [lot.id]
    )
  ).rows[0];
  if (existingOpen) {
    if (lot.status === "QUARANTINE") {
      await tx.query("UPDATE inv.lot SET status = 'PENDING_QC', version = version + 1, updated_at = now() WHERE id = $1", [lot.id]);
    }
    return { test_id: existingOpen.id, test_code: existingOpen.code, lot_code: lot.code, already_open: true };
  }

  const autoKind: "IQC" | "IPQC" | "FQC" | "RELEASE" | "STABILITY" =
    d.test_kind ??
    (lot.item_type === "SEMI_FINISHED" || lot.origin === "PREPARATION"
      ? "IPQC"
      : ["FINISHED_KIT", "DEVICE"].includes(lot.item_type) || lot.origin === "PRODUCTION"
        ? "FQC"
        : "IQC");

  let spec: { id: string; code: string };
  if (d.spec_id) {
    const chosen = (await tx.query("SELECT id, code FROM qms.qc_spec WHERE id = $1", [d.spec_id])).rows[0];
    if (!chosen) throw notFound("tiêu chuẩn QC đã chọn");
    spec = chosen;
  } else {
    spec = await ensureEffectiveSpecForItem(tx, actor, lot.item_id, autoKind);
  }

  if (lot.status === "QUARANTINE") {
    await tx.query(
      "UPDATE inv.lot SET status = 'PENDING_QC', version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1",
      [lot.id, actor.userId]
    );
  }

  const test = await createQcTest(tx, actor, {
    entity_type: "LOT",
    entity_id: lot.id,
    spec_id: spec.id,
    test_kind: autoKind,
  });

  if (assigneeId || assigneeName) {
    await tx.query(
      "UPDATE qms.qc_test SET qa_assignee_id = $2, qa_assignee_name = $3, analyst_id = COALESCE($2, analyst_id) WHERE id = $1",
      [test.id, assigneeId, assigneeName]
    );
    if (assigneeId && assigneeId !== actor.userId) {
      await notifyUsers(tx, [assigneeId], {
        type: "QC_TEST_ASSIGNED",
        title: `🛡️ [Phân công QC] Bạn được giao phụ trách phiếu ${test.code} (${autoKind} — Lô ${lot.code})`,
        body: `Lô ${lot.code} (${lot.item_code} — ${lot.item_name}) đã được tiếp nhận tại Trung tâm QC Một Cửa và phân công bạn phụ trách.`,
        entityType: "qc_test",
        entityId: test.id,
        link: "/?tab=factory-qa",
        sourceKey: `qc_test_assigned_${test.id}_${assigneeId}`,
      });
    }
  }

  // Also link to kit.production_order if one exists for this lot and has no qc_test_id
  await tx.query(
    `UPDATE kit.production_order
        SET qc_test_id = COALESCE(qc_test_id, $2),
            qa_assignee_name = COALESCE($3, qa_assignee_name),
            updated_at = now()
      WHERE lot_id = $1`,
    [lot.id, test.id, assigneeName]
  );

  return { test_id: test.id, test_code: test.code, lot_code: lot.code, spec_code: spec.code };
}

const assignQcStaffSchema = z.object({
  test_id: z.string().uuid().optional().nullable(),
  lot_id: z.string().uuid().optional().nullable(),
  unit_id: z.string().uuid().optional().nullable(),
  qa_assignee_id: z.coerce.number().int().optional().nullable(),
  qa_assignee_name: z.string().trim().max(200).optional().nullable(),
});

export async function assignQcStaff(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.view");
  const d = parseInput(assignQcStaffSchema, input);

  const { qa_staff } = await listDepartmentStaffForKitAndQa(tx).catch(() => ({ qa_staff: [] }));
  let assigneeId = d.qa_assignee_id ?? null;
  let assigneeName = d.qa_assignee_name?.trim() || null;

  if (assigneeId && !assigneeName) {
    const matched = qa_staff.find((s) => Number(s.user_id) === Number(assigneeId));
    if (matched) assigneeName = matched.label;
    else {
      const up = (await tx.query("SELECT display_name FROM core.user_profile WHERE user_id = $1", [assigneeId])).rows[0];
      if (up?.display_name) assigneeName = String(up.display_name);
    }
  } else if (assigneeName && !assigneeId) {
    const matched = qa_staff.find((s) => s.label === assigneeName || s.display_name === assigneeName || s.full_name === assigneeName);
    if (matched) assigneeId = matched.user_id;
  }

  let targetLabel = "";
  let targetEntityId = d.test_id || d.lot_id || d.unit_id || "";

  if (d.test_id) {
    const test = (
      await tx.query(
        `SELECT t.*, COALESCE(l.code, du.serial_no) AS subj_code, COALESCE(i.code, dm.code) AS item_code
           FROM qms.qc_test t
           LEFT JOIN inv.lot l ON t.entity_type = 'LOT' AND l.id = t.entity_id
           LEFT JOIN master.item i ON i.id = l.item_id
           LEFT JOIN device.device_unit du ON t.entity_type = 'DEVICE_UNIT' AND du.id = t.entity_id
           LEFT JOIN device.device_model dm ON dm.id = du.model_id
          WHERE t.id = $1`,
        [d.test_id]
      )
    ).rows[0];
    if (!test) throw notFound("phiếu QC");
    targetLabel = `Phiếu ${test.code} (${test.test_kind}${test.subj_code ? ` · ${test.subj_code}` : ""}${test.item_code ? ` · ${test.item_code}` : ""})`;
    await tx.query(
      `UPDATE qms.qc_test
          SET qa_assignee_id = $2,
              qa_assignee_name = $3,
              analyst_id = CASE WHEN status IN ('PLANNED', 'IN_PROGRESS') AND $2::int IS NOT NULL THEN $2::int ELSE analyst_id END,
              updated_at = now(),
              updated_by = $4
        WHERE id = $1`,
      [test.id, assigneeId, assigneeName, actor.userId]
    );
    if (test.entity_type === "LOT") {
      await tx.query("UPDATE inv.lot SET qa_assignee_id = $2, qa_assignee_name = $3 WHERE id = $1", [test.entity_id, assigneeId, assigneeName]);
      await tx.query("UPDATE kit.production_order SET qa_assignee_name = $2 WHERE lot_id = $1", [test.entity_id, assigneeName]);
    } else if (test.entity_type === "DEVICE_UNIT") {
      await tx.query("UPDATE device.device_unit SET fqc_assignee_id = $2, qa_assignee_name = $3 WHERE id = $1", [test.entity_id, assigneeId, assigneeName]);
    } else if (test.entity_type === "PRODUCTION_ORDER") {
      await tx.query("UPDATE kit.production_order SET qa_assignee_name = $2 WHERE id = $1", [test.entity_id, assigneeName]);
    }
  }

  if (d.lot_id) {
    const lot = (
      await tx.query("SELECT l.id, l.code, i.code AS item_code, i.name AS item_name FROM inv.lot l JOIN master.item i ON i.id = l.item_id WHERE l.id = $1", [d.lot_id])
    ).rows[0];
    if (lot) {
      if (!targetLabel) targetLabel = `Lô ${lot.code} (${lot.item_code} — ${lot.item_name})`;
      await tx.query("UPDATE inv.lot SET qa_assignee_id = $2, qa_assignee_name = $3 WHERE id = $1", [lot.id, assigneeId, assigneeName]);
      await tx.query("UPDATE kit.production_order SET qa_assignee_name = $2 WHERE lot_id = $1", [lot.id, assigneeName]);
      await tx.query(
        `UPDATE qms.qc_test
            SET qa_assignee_id = $2,
                qa_assignee_name = $3,
                analyst_id = CASE WHEN status IN ('PLANNED', 'IN_PROGRESS') AND $2::int IS NOT NULL THEN $2::int ELSE analyst_id END,
                updated_at = now()
          WHERE entity_type = 'LOT' AND entity_id = $1 AND status NOT IN ('REVIEWED', 'CANCELLED')`,
        [lot.id, assigneeId, assigneeName]
      );
    }
  }

  if (d.unit_id) {
    const unit = (
      await tx.query(
        "SELECT du.id, du.serial_no, du.fqc_test_id, dm.code AS model_code FROM device.device_unit du JOIN device.device_model dm ON dm.id = du.model_id WHERE du.id = $1",
        [d.unit_id]
      )
    ).rows[0];
    if (unit) {
      if (!targetLabel) targetLabel = `Thiết bị Serial ${unit.serial_no} (${unit.model_code})`;
      await tx.query("UPDATE device.device_unit SET fqc_assignee_id = $2, qa_assignee_name = $3 WHERE id = $1", [unit.id, assigneeId, assigneeName]);
      await tx.query(
        `UPDATE qms.qc_test
            SET qa_assignee_id = $2,
                qa_assignee_name = $3,
                analyst_id = CASE WHEN status IN ('PLANNED', 'IN_PROGRESS') AND $2::int IS NOT NULL THEN $2::int ELSE analyst_id END,
                updated_at = now()
          WHERE (id = $4 OR (entity_type = 'DEVICE_UNIT' AND entity_id = $1))
            AND status NOT IN ('REVIEWED', 'CANCELLED')`,
        [unit.id, assigneeId, assigneeName, unit.fqc_test_id]
      );
    }
  }

  if (assigneeId && targetLabel) {
    await notifyUsers(tx, [assigneeId], {
      type: "QC_STAFF_ASSIGNED",
      title: `🛡️ [Phân công QA/QC] Bạn được phân công phụ trách QC: ${targetLabel}`,
      body: `Phòng QA/QC đã phân công ${assigneeName || "bạn"} phụ trách kiểm nghiệm chất lượng cho ${targetLabel}.`,
      entityType: d.test_id ? "qc_test" : d.unit_id ? "device_unit" : "lot",
      entityId: targetEntityId,
      link: "/?tab=factory-qa",
      sourceKey: `qc_staff_assigned_${targetEntityId}_${assigneeId}_${Date.now()}`,
    });
  }

  return { ok: true, qa_assignee_id: assigneeId, qa_assignee_name: assigneeName };
}

export async function reopenCancelledQcTest(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.analyze");
  const d = parseInput(z.object({ test_id: z.string().uuid() }), input);
  const test = (await tx.query("SELECT * FROM qms.qc_test WHERE id = $1 FOR UPDATE", [d.test_id])).rows[0];
  if (!test) throw notFound("phiếu QC");
  const nextStatus = test.status === "REVIEWED" ? "IN_PROGRESS" : "PLANNED";
  await tx.query(
    `UPDATE qms.qc_test
        SET status = $3,
            overall_result = NULL,
            reviewer_id = NULL,
            reviewed_at = NULL,
            version = version + 1,
            updated_at = now(),
            updated_by = $2
      WHERE id = $1`,
    [test.id, actor.userId, nextStatus]
  );
  if (test.entity_type === "DEVICE_UNIT") {
    const unitRow = (
      await tx.query(
        `UPDATE device.device_unit
            SET status = CASE WHEN status = 'QA_PASSED' THEN 'FQC' ELSE status END,
                fqc_passed = false,
                fqc_test_id = $2,
                fqc_summary = NULL,
                qa_released_by = CASE WHEN status = 'QA_PASSED' THEN NULL ELSE qa_released_by END,
                qa_released_at = CASE WHEN status = 'QA_PASSED' THEN NULL ELSE qa_released_at END,
                version = version + 1,
                updated_at = now()
          WHERE id = $1
          RETURNING order_id`,
        [test.entity_id, test.id]
      )
    ).rows[0];
    if (unitRow?.order_id) {
      await tx.query(
        `UPDATE device.device_order
            SET status = 'QC_TESTING',
                version = version + 1,
                updated_at = now()
          WHERE id = $1 AND status = 'READY'`,
        [unitRow.order_id]
      );
    }
  }
  await writeAudit(tx, actor, {
    entityType: "qc_test",
    entityId: test.id,
    action: "reopen",
    changes: { status: [test.status, nextStatus] },
  });
  return getQcTest(tx, test.id);
}

/** Trimmed non-empty values only, keys sorted — so key order or blank fields never count as a change. */
function normalizeCoaCustomFields(cf: Record<string, unknown> | null | undefined): string {
  const entries = Object.entries(cf ?? {})
    .map(([k, v]) => [k, v == null ? "" : String(v).trim()] as const)
    .filter(([, v]) => v !== "")
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

/**
 * Whether re-issuing a COA with `requested` custom fields changes what the current revision holds.
 * The new revision stores `{ ...existing, ...requested }`, so that merge is what must be compared — comparing
 * `requested` alone against the merged fields of the last revision made every re-click append another revision.
 */
export function coaCustomFieldsWouldChange(
  existing: Record<string, unknown> | null | undefined,
  requested: Record<string, unknown> | null | undefined
): boolean {
  return normalizeCoaCustomFields({ ...(existing ?? {}), ...(requested ?? {}) }) !== normalizeCoaCustomFields(existing);
}

const coaCustomFieldsSchema = z
  .object({
    contract_no: z.string().trim().max(160).optional().nullable(),
    oem_partner: z.string().trim().max(160).optional().nullable(),
    volume: z.string().trim().max(120).optional().nullable(),
    concentration: z.string().trim().max(120).optional().nullable(),
    sequence: z.string().trim().max(2000).optional().nullable(),
    ct_standard: z.string().trim().max(160).optional().nullable(),
    kit_tccs_code: z.string().trim().max(120).optional().nullable(),
    supplier_lot_no: z.string().trim().max(120).optional().nullable(),
  })
  .optional()
  .nullable();

const issueCoaFromTestSchema = z.object({
  test_id: z.string().uuid(),
  qc_summary: z.string().trim().max(500).optional().nullable(),
  template_key: z.string().trim().max(60).optional().nullable(),
  custom_fields: coaCustomFieldsSchema,
});

/**
 * Issues an official, immutable Certificate of Analysis (`kit.coa_certificate`) directly from an approved QC Test
 * at the QA/QC department (`Tab QA/QC`), capturing:
 * - Official QC Spec parameters, methods, limits, and actual QC measured results (`qms.qc_test_result`)
 * - Reference Standards / Control Panels evaluated in the run (`qms.reference_standard_usage`)
 * - QA/QC Analyst & Reviewer electronic approval metadata
 * And automatically maps (`ánh xạ`) the issued COA to the linked Kit Production Order & Lot.
 */
export async function issueCoaFromQcTest(
  tx: Tx,
  actor: AuthzActor,
  input: unknown,
  opts?: { signerAuthenticated?: boolean; requireSignature?: boolean; credential?: SignatureCredential }
) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.review");
  if (opts?.requireSignature && !opts?.signerAuthenticated) {
    throw new FactoryError(
      422,
      "SIGNATURE_REQUIRED",
      "Bắt buộc xác thực chữ ký điện tử (PIN hoặc Mật khẩu) khi cấp COA chính thức (21 CFR Part 11)."
    );
  }
  const d = parseInput(issueCoaFromTestSchema, input);

  const test = (
    await tx.query(
      `SELECT t.*, s.code AS spec_code, s.spec_version, s.name AS spec_name,
              an.display_name AS analyst_name, rv.display_name AS reviewer_name
         FROM qms.qc_test t
         JOIN qms.qc_spec s ON s.id = t.spec_id
         LEFT JOIN core.user_profile an ON an.user_id = t.analyst_id
         LEFT JOIN core.user_profile rv ON rv.user_id = t.reviewer_id
        WHERE t.id = $1`,
      [d.test_id]
    )
  ).rows[0];
  if (!test) throw notFound("phiếu kiểm nghiệm QC");
  if (test.status !== "REVIEWED" || test.overall_result !== "PASS") {
    throw invalid("Chỉ được cấp COA chính thức khi Phiếu kiểm nghiệm QC đã được Duyệt (REVIEWED) với kết quả ĐẠT (PASS).");
  }

  // Resolve linked Production Order and Lot
  let order: any = null;
  let lot: any = null;

  if (test.entity_type === "PRODUCTION_ORDER") {
    order = (
      await tx.query("SELECT * FROM kit.production_order WHERE id = $1 FOR UPDATE", [test.entity_id])
    ).rows[0];
    if (order?.lot_id) {
      lot = (
        await tx.query(
          `SELECT l.*, i.code AS item_code, i.name AS item_name, i.item_type, i.base_uom
             FROM inv.lot l JOIN master.item i ON i.id = l.item_id
            WHERE l.id = $1`,
          [order.lot_id]
        )
      ).rows[0];
    }
  } else if (test.entity_type === "LOT") {
    lot = (
      await tx.query(
        `SELECT l.*, i.code AS item_code, i.name AS item_name, i.item_type, i.base_uom
           FROM inv.lot l JOIN master.item i ON i.id = l.item_id
          WHERE l.id = $1`,
        [test.entity_id]
      )
    ).rows[0];
    if (lot) {
      order = (
        await tx.query(
          "SELECT * FROM kit.production_order WHERE lot_id = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
          [lot.id]
        )
      ).rows[0];
    }
  }

  if (!lot) {
    throw invalid("Phiếu QC này chưa gắn với Lô hàng (inv.lot) để cấp phát COA lô.");
  }

  // Check if COA was already issued for this lot or test (since kit.coa_certificate is append-only)
  const existingCoa = (
    await tx.query(
      `SELECT * FROM kit.coa_certificate
        WHERE qc_test_id = $1 OR lot_id = $2 OR ($3::uuid IS NOT NULL AND production_order_id = $3)
        ORDER BY issued_at DESC LIMIT 1`,
      [test.id, lot.id, order?.id ?? null]
    )
  ).rows[0];

  if (existingCoa) {
    // Ensure the production order is linked and marked QC passed if still in PENDING_QC
    if (order) {
      await tx.query(
        `UPDATE kit.production_order
            SET qc_test_id = COALESCE(qc_test_id, $2),
                qc_passed = true,
                qc_summary = COALESCE($3, qc_summary, $4),
                status = CASE WHEN status = 'PENDING_QC' THEN 'PENDING_RELEASE' ELSE status END,
                good_qty = COALESCE(NULLIF(good_qty, 0), planned_qty),
                updated_at = now()
          WHERE id = $1`,
        [order.id, test.id, d.qc_summary ?? null, `Đạt QC & Đã cấp COA ${existingCoa.code} từ phiếu ${test.code}`]
      );
    }

    // If caller explicitly supplied a different template_key or non-empty custom_fields compared to the auto-issued COA,
    // automatically append a new revision (-R2) with those template & custom fields (append-only, preserving history).
    const requestedTplKey = d.template_key ? String(d.template_key).trim().toUpperCase() : null;
    const rawReqCf = d.custom_fields ?? {};
    const hasCustomFieldInput = Object.values(rawReqCf).some((v) => v != null && String(v).trim() !== "");
    const existingTplKey = String(existingCoa.template_key || "STANDARD").trim().toUpperCase();
    const tplChanged = Boolean(requestedTplKey && requestedTplKey !== existingTplKey);
    const cfChanged = hasCustomFieldInput && coaCustomFieldsWouldChange(existingCoa.custom_fields, rawReqCf);

    if (tplChanged || cfChanged) {
      const mfgStr = String(existingCoa.mfg_date ?? order?.mfg_date ?? lot.mfg_date ?? vnToday()).slice(0, 10);
      const expStr = String(existingCoa.expiry_date ?? order?.expiry_date ?? lot.expiry_date ?? addDays(vnToday(), 365)).slice(0, 10);
      const amended = await updateCoaCertificate(
        tx,
        actor,
        {
          id: existingCoa.id,
          code: existingCoa.code,
          product_code: existingCoa.product_code,
          product_name: existingCoa.product_name,
          lot_code: existingCoa.lot_code,
          mfg_date: mfgStr,
          expiry_date: expStr,
          tests_per_kit: Number(existingCoa.tests_per_kit ?? 0),
          good_qty: Number(existingCoa.good_qty ?? 1),
          uom: existingCoa.uom || "KIT",
          spec_code: existingCoa.spec_code ?? null,
          qc_summary: d.qc_summary ?? existingCoa.qc_summary ?? null,
          analyst_name: existingCoa.analyst_name ?? null,
          issued_by_name: existingCoa.issued_by_name || actor.name || "Trưởng phòng QA/QC",
          custom_notes: existingCoa.custom_notes ?? null,
          template_key: requestedTplKey || existingTplKey,
          custom_fields: { ...(existingCoa.custom_fields ?? {}), ...rawReqCf },
          reason: `Áp dụng mẫu COA ${requestedTplKey || existingTplKey} và thông tin đặc thù khi cấp COA chính thức`,
          qc_results_snapshot: Array.isArray(existingCoa.qc_results_snapshot) ? existingCoa.qc_results_snapshot : [],
        },
        opts
      );
      return { coa: amended, already_issued: false };
    }

    return { coa: (await loadEnrichedCoaById(tx, existingCoa.id)) ?? existingCoa, already_issued: true };
  }

  // Gather actual QC Test Parameters & Results evaluated by QA/QC
  const qcParamRows = (
    await tx.query(
      `SELECT p.seq,
              p.name AS parameter_name,
              p.method,
              p.unit,
              p.value_type,
              p.lower_limit::float AS lower_limit,
              p.upper_limit::float AS upper_limit,
              p.target,
              p.is_critical,
              r.value_numeric::float AS value_numeric,
              r.observed_numeric::float AS observed_numeric,
              r.value_text,
              r.passed
         FROM qms.qc_spec_parameter p
         LEFT JOIN qms.qc_result r ON r.parameter_id = p.id AND r.test_id = $1
        WHERE p.spec_id = $2
        ORDER BY p.seq ASC`,
      [test.id, test.spec_id]
    )
  ).rows.map((p) => {
    const specLimit =
      p.value_type === "NUMERIC"
        ? [
            p.lower_limit != null ? `≥ ${p.lower_limit}` : null,
            p.upper_limit != null ? `≤ ${p.upper_limit}` : null,
          ]
            .filter(Boolean)
            .join(" và ") + (p.unit ? ` ${p.unit}` : "")
        : p.value_type === "PASS_FAIL"
          ? "Đạt tiêu chuẩn / Conforms"
          : p.target ?? "Đạt";

    const observedValue =
      p.value_numeric != null
        ? `${p.value_numeric}${p.unit ? ` ${p.unit}` : ""}${
            p.observed_numeric != null ? ` (đo: ${p.observed_numeric})` : ""
          }`
        : p.value_text === "PASS"
          ? "Đạt / Pass"
          : p.value_text === "FAIL"
            ? "Không đạt / Fail"
            : p.value_text ?? "Đạt / Pass";

    return {
      seq: p.seq,
      source: "QC_TEST",
      parameter_name: p.parameter_name,
      method: p.method ?? "SOP-QC",
      spec_limit: specLimit || "Đạt",
      observed_value: observedValue,
      passed: p.passed ?? true,
      // Backward-compatible fields for any legacy renderer
      step_code: `QC-${String(p.seq).padStart(2, "0")}`,
      step_name: `${p.parameter_name} (${p.method ?? "SOP-QC"})`,
      param_values: {
        "Yêu cầu": specLimit || "Đạt",
        "Kết quả QC": observedValue,
      },
    };
  });

  let testsPerKit = 0;
  let tccsCode: string | null = null;
  let packRows: any[] = [];
  if (order?.bom_id) {
    const bomRow = (await tx.query("SELECT tests_per_kit, tccs_code FROM kit.bom WHERE id = $1", [order.bom_id])).rows[0];
    if (bomRow?.tests_per_kit) testsPerKit = Number(bomRow.tests_per_kit);
    if (bomRow?.tccs_code) tccsCode = String(bomRow.tccs_code).trim() || null;
    packRows = (
      await tx.query("SELECT * FROM kit.kit_packaging WHERE bom_id = $1 ORDER BY box_no, id", [order.bom_id])
    ).rows;
  } else {
    const bomItemRow = (
      await tx.query(
        "SELECT tests_per_kit, tccs_code FROM kit.bom WHERE product_item_id = $1 ORDER BY (status = 'EFFECTIVE') DESC, bom_version DESC LIMIT 1",
        [lot.item_id]
      )
    ).rows[0];
    if (bomItemRow?.tccs_code) tccsCode = String(bomItemRow.tccs_code).trim() || null;
    if (bomItemRow?.tests_per_kit) testsPerKit = Number(bomItemRow.tests_per_kit);
    else if (String(lot.base_uom ?? "").toUpperCase() === "KIT") testsPerKit = 50;
  }
  if (order?.is_demo && order?.demo_specification) {
    const demoTests = parseDemoTestsFromSpec(order.demo_specification);
    if (demoTests != null && demoTests > 0) testsPerKit = demoTests;
  }

  // Gather COA template config & resolve selected or auto-suggested COA template variant
  const { qcFormsConfig } = await loadQcFormsConfig(tx);
  const autoKey = suggestCoaTemplateKey(qcFormsConfig, {
    item_code: lot.item_code,
    item_name: lot.item_name,
    item_type: lot.item_type,
    test_kind: test.test_kind,
    has_production_order: Boolean(order),
  });
  const resolvedTpl = resolveCoaTemplate(qcFormsConfig, d.template_key || autoKey);
  const displayMode: string = resolvedTpl.results_mode ?? qcFormsConfig.coa.results_mode ?? "TCCS_CONFORMANCE";
  const tplDefaultParams =
    resolvedTpl.custom_summary_rows?.length > 0 ? resolvedTpl.custom_summary_rows : qcFormsConfig.coa.custom_summary_rows;

  const rawCf = d.custom_fields ?? {};
  const customFields: CoaCustomFields = {};
  for (const k of [
    "contract_no",
    "oem_partner",
    "volume",
    "concentration",
    "sequence",
    "ct_standard",
    "kit_tccs_code",
    "supplier_lot_no",
  ] as const) {
    const v = rawCf[k];
    if (v != null && String(v).trim() !== "") {
      customFields[k] = String(v).trim();
    }
  }
  if (resolvedTpl.category === "OEM") {
    if (!customFields.oem_partner && resolvedTpl.oem_partner_name) customFields.oem_partner = resolvedTpl.oem_partner_name;
    if (!customFields.contract_no && resolvedTpl.default_contract_no) customFields.contract_no = resolvedTpl.default_contract_no;
  }
  if (resolvedTpl.show_raw_material_lot && !customFields.supplier_lot_no && lot.mfr_lot_no) {
    customFields.supplier_lot_no = String(lot.mfr_lot_no);
  }
  if (customFields.kit_tccs_code) {
    tccsCode = customFields.kit_tccs_code;
  }

  let finalCoaResults = qcParamRows;
  if (displayMode === "TCCS_CONFORMANCE") {
    const resolvedTccs = resolvedTpl.hide_tccs ? "" : tccsCode || test.spec_code || "";
    const tccsSpecText = resolvedTccs
      ? resolvedTpl.tccs_spec_template_vi.replace(/\{TCCS\}/g, resolvedTccs)
      : resolvedTpl.tccs_spec_fallback_vi;
    const isPass = test.overall_result !== "FAIL";
    finalCoaResults = [
      {
        seq: 1,
        source: "COA_TCCS",
        parameter_name: resolvedTpl.tccs_param_vi,
        method: resolvedTpl.tccs_method_vi,
        spec_limit: tccsSpecText,
        observed_value: isPass ? "ĐẠT (PASS)" : "KHÔNG ĐẠT (FAIL)",
        passed: isPass,
        step_code: "COA-01",
        step_name: resolvedTpl.tccs_param_vi,
        param_values: {
          "Yêu cầu": tccsSpecText,
          "Kết quả QC": isPass ? "ĐẠT (PASS)" : "KHÔNG ĐẠT (FAIL)",
        },
      },
    ];
  } else if (displayMode === "SUMMARY_TEMPLATE" && tplDefaultParams.length > 0) {
    finalCoaResults = tplDefaultParams.map((p: any, idx: number) => ({
      seq: p.seq ?? idx + 1,
      source: "COA_TEMPLATE",
      parameter_name: p.parameter_name,
      method: p.method || "TCCS / SOP-QC",
      spec_limit: p.spec_limit || "Đạt tiêu chuẩn / Conforms",
      observed_value: p.observed_value || "Đạt tiêu chuẩn / Conforms",
      passed: p.passed !== false,
      step_code: `COA-${String(idx + 1).padStart(2, "0")}`,
      step_name: p.parameter_name,
      param_values: {
        "Yêu cầu": p.spec_limit || "Đạt tiêu chuẩn / Conforms",
        "Kết quả QC": p.observed_value || "Đạt tiêu chuẩn / Conforms",
      },
    }));
  } else if (displayMode === "CONFORMS_ONLY") {
    finalCoaResults = qcParamRows.map((p) => ({
      ...p,
      spec_limit: "Đạt tiêu chuẩn nhà sản xuất / Conforms",
      observed_value: p.passed === false ? "Không đạt / Fail" : "Đạt tiêu chuẩn / Conforms",
      param_values: {
        "Yêu cầu": "Đạt tiêu chuẩn nhà sản xuất / Conforms",
        "Kết quả QC": p.passed === false ? "Không đạt / Fail" : "Đạt tiêu chuẩn / Conforms",
      },
    }));
  }
  const stdUsages = (
    await tx.query(
      `SELECT rs.code AS standard_code,
              rs.name AS standard_name,
              rs.lot_no,
              rs.target_metric,
              rs.lower_limit::float AS lower_limit,
              rs.upper_limit::float AS upper_limit,
              rs.unit,
              u.measured_value::float AS measured_value,
              u.measured_text,
              u.passed
         FROM qms.reference_standard_usage u
         JOIN qms.reference_standard rs ON rs.id = u.standard_id
        WHERE u.test_id = $1
        ORDER BY u.used_at ASC`,
      [test.id]
    )
  ).rows;

  const ohRow = (
    await tx.query("SELECT COALESCE(SUM(qty_on_hand), 0)::float AS qty FROM inv.stock_balance WHERE lot_id = $1", [lot.id])
  ).rows[0];
  const goodQty = Number(order?.good_qty || order?.planned_qty || ohRow?.qty || 1);
  const uom = order?.uom || lot.base_uom || "KIT";
  const mfgDate = order?.mfg_date ?? lot.mfg_date ?? vnToday();
  const expiryDate = order?.expiry_date ?? lot.expiry_date ?? addDays(vnToday(), 365);

  const issuerProfile = (
    await tx.query("SELECT display_name FROM core.user_profile WHERE user_id = $1", [test.reviewer_id ?? actor.userId])
  ).rows[0];
  const issuedByName = test.reviewer_name ?? issuerProfile?.display_name ?? actor.name ?? "Trưởng phòng QA/QC";
  const coaCode = await nextNumber(tx, "KIT_COA");
  const summaryText =
    d.qc_summary?.trim() ||
    `Đạt tiêu chuẩn kiểm nghiệm chất lượng theo phiếu QC ${test.code} (${test.spec_code} v${test.spec_version})`;
  // Append custom fields as synthetic parameters in snapshot if template uses DETAILED_QC / SUMMARY_TEMPLATE and user entered them
  const extraSnapshotRows: any[] = [];
  if (customFields.volume) {
    extraSnapshotRows.push({
      seq: finalCoaResults.length + extraSnapshotRows.length + 1,
      source: "COA_CUSTOM",
      parameter_name: "Thể tích / Volume",
      method: "Kiểm tra định lượng / Quantitative Check",
      spec_limit: customFields.volume,
      observed_value: customFields.volume,
      passed: true,
      step_code: "COA-VOL",
      step_name: "Thể tích / Volume",
      param_values: { "Yêu cầu": customFields.volume, "Kết quả QC": customFields.volume },
    });
  }
  if (customFields.concentration) {
    extraSnapshotRows.push({
      seq: finalCoaResults.length + extraSnapshotRows.length + 1,
      source: "COA_CUSTOM",
      parameter_name: "Nồng độ / Concentration",
      method: "Đo quang / Spectrophotometry (SOP-QC)",
      spec_limit: customFields.concentration,
      observed_value: customFields.concentration,
      passed: true,
      step_code: "COA-CONC",
      step_name: "Nồng độ / Concentration",
      param_values: { "Yêu cầu": customFields.concentration, "Kết quả QC": customFields.concentration },
    });
  }
  if (customFields.ct_standard) {
    extraSnapshotRows.push({
      seq: finalCoaResults.length + extraSnapshotRows.length + 1,
      source: "COA_CUSTOM",
      parameter_name: "Tiêu chuẩn Ct (Chứng dương / Positive Control)",
      method: "Real-time qPCR (SOP-QC)",
      spec_limit: customFields.ct_standard,
      observed_value: customFields.ct_standard,
      passed: true,
      step_code: "COA-CT",
      step_name: "Tiêu chuẩn Ct",
      param_values: { "Yêu cầu": customFields.ct_standard, "Kết quả QC": customFields.ct_standard },
    });
  }
  if (extraSnapshotRows.length > 0 && displayMode !== "TCCS_CONFORMANCE") {
    finalCoaResults = [...finalCoaResults, ...extraSnapshotRows];
  }

  const coaPayloadHash = recordHash({
    code: coaCode,
    lot_id: lot.id,
    production_order_id: order?.id ?? null,
    qc_test_id: test.id,
    spec_code: test.spec_code,
    spec_version: test.spec_version,
    product_code: lot.item_code,
    product_name: lot.item_name,
    lot_code: lot.code,
    mfg_date: mfgDate,
    expiry_date: expiryDate,
    tests_per_kit: testsPerKit,
    good_qty: goodQty,
    uom,
    qc_summary: summaryText,
    template_key: resolvedTpl.key,
    custom_fields: customFields,
    qc_results_snapshot: finalCoaResults,
    standard_usages_snapshot: stdUsages,
    packaging_snapshot: packRows,
    issued_by: test.reviewer_id ?? actor.userId,
  });

  const coa = (
    await tx.query(
      `INSERT INTO kit.coa_certificate
         (code, lot_id, production_order_id, qc_test_id, qc_test_code, spec_code, spec_version,
          product_code, product_name, lot_code, mfg_date, expiry_date,
          tests_per_kit, good_qty, uom, qc_summary,
          qc_results_snapshot, standard_usages_snapshot, packaging_snapshot,
          analyst_name, issued_by, issued_by_name, template_key, custom_fields, sha256_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18::jsonb, $19::jsonb, $20, $21, $22, $23, $24::jsonb, $25)
       RETURNING *`,
      [
        coaCode,
        lot.id,
        order?.id ?? null,
        test.id,
        test.code,
        test.spec_code,
        test.spec_version,
        lot.item_code,
        lot.item_name,
        lot.code,
        mfgDate,
        expiryDate,
        testsPerKit,
        goodQty,
        uom,
        summaryText,
        JSON.stringify(finalCoaResults),
        JSON.stringify(stdUsages),
        JSON.stringify(packRows),
        test.analyst_name ?? null,
        test.reviewer_id ?? actor.userId,
        issuedByName,
        resolvedTpl.key,
        JSON.stringify(customFields),
        coaPayloadHash,
      ]
    )
  ).rows[0];

  if (opts?.signerAuthenticated) {
    await insertSignature(tx, actor, {
      entityType: "coa_certificate",
      entityId: coa.id,
      entityVersion: Number(coa.revision_no ?? 1),
      meaning: "APPROVED",
      record: {
        code: coa.code,
        lot_code: coa.lot_code,
        qc_test_code: coa.qc_test_code,
        sha256_hash: coaPayloadHash,
      },
      method: opts.credential?.method ?? "PIN",
      reason: summaryText,
    });
  }

  if (order) {
    await tx.query(
      `UPDATE kit.production_order
          SET qc_test_id = $2,
              qc_passed = true,
              qc_summary = $3,
              good_qty = $4,
              status = CASE WHEN status = 'PENDING_QC' THEN 'PENDING_RELEASE' ELSE status END,
              version = version + 1,
              updated_at = now()
        WHERE id = $1`,
      [order.id, test.id, summaryText, goodQty]
    );
  }

  await writeAudit(tx, actor, {
    entityType: "coa_certificate",
    entityId: coa.id,
    action: "issue_coa_from_qc",
    changes: { coa_code: [null, coa.code], qc_test_code: [null, test.code], lot_code: [null, lot.code] },
  });

  return { coa: (await loadEnrichedCoaById(tx, coa.id)) ?? coa, already_issued: false };
}

const releaseFromTestSchema = z.object({
  test_id: z.string().uuid(),
  auto_putaway: z.boolean().default(true),
  retain_sample_qty: z.coerce.number().min(0).default(0),
  template_key: z.string().trim().max(60).optional().nullable(),
  custom_fields: coaCustomFieldsSchema,
});

/**
 * Releases the linked Lot (`PENDING_QC` -> `RELEASED`) directly from the QC Test screen once the test passed,
 * optionally transfers stock from Quarantine (`BT`) to Active Shelf (`A1`), and logs a Retention Sample if requested.
 */
export async function releaseLotFromQcTest(
  tx: Tx,
  actor: AuthzActor,
  input: unknown,
  opts?: { signerAuthenticated?: boolean; requireSignature?: boolean; credential?: SignatureCredential }
) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.review");
  if (opts?.requireSignature && !opts?.signerAuthenticated) {
    throw new FactoryError(
      422,
      "SIGNATURE_REQUIRED",
      "Bắt buộc xác thực chữ ký điện tử (PIN hoặc Mật khẩu) khi giải phóng lô (21 CFR Part 11)."
    );
  }
  const d = parseInput(releaseFromTestSchema, input);

  const test = (
    await tx.query("SELECT * FROM qms.qc_test WHERE id = $1", [d.test_id])
  ).rows[0];
  if (!test) throw notFound("phiếu QC");
  if (!["LOT", "PRODUCTION_ORDER"].includes(test.entity_type)) {
    throw invalid("Chỉ áp dụng giải phóng lô & cấp COA cho phiếu QC của Lô hàng (LOT) hoặc Lệnh sản xuất (PRODUCTION_ORDER).");
  }
  if (test.status !== "REVIEWED" || test.overall_result !== "PASS") {
    throw invalid("Phiếu QC phải được duyệt với kết quả ĐẠT (PASS) trước khi giải phóng lô & cấp COA.");
  }
  if (test.analyst_id != null && test.analyst_id === actor.userId) {
    throw invalid("Người giải phóng lô phải khác người kiểm nghiệm phiếu QC này (SoD).");
  }

  let lotId: string | null = test.entity_type === "LOT" ? test.entity_id : null;
  if (test.entity_type === "PRODUCTION_ORDER") {
    const po = (await tx.query("SELECT lot_id FROM kit.production_order WHERE id = $1", [test.entity_id])).rows[0];
    lotId = po?.lot_id ?? null;
  }
  if (!lotId) throw notFound("lô hàng gắn với phiếu QC");

  const openNcr = await tx.query(
    `SELECT code FROM qms.ncr
      WHERE lot_id = $1
        AND status <> 'CLOSED'
        AND NOT (disposition = 'USE_AS_IS' AND status = 'APPROVED')
      LIMIT 1`,
    [lotId]
  );
  if (openNcr.rowCount) {
    throw invalid("Lô đang có phiếu Sai lệch / NCR chưa đóng. Phải hoàn tất điều tra OOS và đóng NCR trước khi giải phóng lô.");
  }
  const openDev = await tx.query("SELECT code FROM qms.deviation WHERE entity_type = 'LOT' AND entity_id = $1 AND status <> 'CLOSED' LIMIT 1", [lotId]);
  if (openDev.rowCount) {
    throw invalid("Lô đang có phiếu Sai lệch / NCR chưa đóng. Phải hoàn tất điều tra OOS và đóng NCR trước khi giải phóng lô.");
  }

  const lot = (
    await tx.query(
      `SELECT l.*, i.code AS item_code, i.name AS item_name, i.item_type, i.base_uom
         FROM inv.lot l
         JOIN master.item i ON i.id = l.item_id
        WHERE l.id = $1 FOR UPDATE`,
      [lotId]
    )
  ).rows[0];
  if (!lot) throw notFound("lô hàng");

  await assertLotNotDraftKitOrder(tx, lot, "giải phóng lô");

  if (lot.status !== "RELEASED") {
    await tx.query(
      "UPDATE inv.lot SET status = 'RELEASED', version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1",
      [lot.id, actor.userId]
    );
    await writeAudit(tx, actor, {
      entityType: "lot",
      entityId: lot.id,
      action: "release_from_qc",
      changes: { status: [lot.status, "RELEASED"], test_code: [null, test.code] },
    });
    if (opts?.signerAuthenticated) {
      await insertSignature(tx, actor, {
        entityType: "lot",
        entityId: lot.id,
        entityVersion: Number(lot.version ?? 1) + 1,
        meaning: "RELEASED",
        record: { lot_code: lot.code, qc_test_code: test.code, status: "RELEASED" },
        method: opts.credential?.method ?? "PIN",
        reason: `Giải phóng lô từ phiếu QC ${test.code}`,
      });
    }
  }

  // Optional automatic Put-Away from Quarantine location (BT) to Active location (A1) in the same warehouse
  let putawayCount = 0;
  if (d.auto_putaway) {
    const qBalances = (
      await tx.query(
        `SELECT loc.warehouse_id, sb.location_id AS from_loc_id, sb.qty_on_hand::float AS qty
           FROM inv.stock_balance sb
           JOIN master.location loc ON loc.id = sb.location_id
          WHERE sb.lot_id = $1 AND loc.is_quarantine = true AND sb.qty_on_hand > 0`,
        [lot.id]
      )
    ).rows;

    for (const b of qBalances) {
      const shelfLoc = (
        await tx.query(
          "SELECT id FROM master.location WHERE warehouse_id = $1 AND is_quarantine = false AND status = 'ACTIVE' ORDER BY code LIMIT 1",
          [b.warehouse_id]
        )
      ).rows[0];
      if (shelfLoc && b.qty > 0) {
        const moveDoc = await createStockDocument(
          tx,
          actor,
          {
            doc_type: "TRANSFER",
            reason_code: "PUTAWAY",
            warehouse_id: b.warehouse_id,
            source_entity_type: "QC_TEST",
            source_entity_id: test.id,
            notes: `Tự động chuyển kệ chính sau khi duyệt đạt QC (${test.code})`,
            lines: [
              {
                item_id: lot.item_id,
                lot_id: lot.id,
                from_location_id: b.from_loc_id,
                to_location_id: shelfLoc.id,
                qty: b.qty,
                uom: lot.base_uom,
              },
            ],
          },
          { trusted: true }
        );
        await runTransition(tx, stockDocumentMachine, actor, { id: moveDoc.id, action: "post", expectedVersion: moveDoc.version }, { trusted: true });
        putawayCount++;
      }
    }
  }

  // Optional Retention Sample creation
  let retentionCode: string | null = null;
  if (d.retain_sample_qty > 0) {
    retentionCode = `RET-${lot.code}`;
    const cat =
      lot.item_type === "FINISHED_KIT"
        ? "FINISHED_KIT"
        : lot.item_type === "SEMI_FINISHED"
          ? "SEMI_FINISHED"
          : "RAW_MATERIAL";
    const retainUntil = lot.expiry_date ? addDays(String(lot.expiry_date).slice(0, 10), 365) : addDays(vnToday(), 730);
    await tx.query(
      `INSERT INTO qms.retention_sample
         (code, lot_id, item_id, sample_category, qty_retained, uom, storage_temp, storage_location, retained_date, retain_until_date, notes, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, '-20°C', 'KHO-QA · Tủ Mẫu Lưu R1', CURRENT_DATE, $7, $8, $9, $9)
       ON CONFLICT (code) DO UPDATE SET qty_retained = EXCLUDED.qty_retained`,
      [
        retentionCode,
        lot.id,
        lot.item_id,
        cat,
        d.retain_sample_qty,
        lot.base_uom,
        retainUntil,
        `Trích mẫu lưu khi giải phóng lô từ phiếu QC ${test.code}`,
        actor.userId,
      ]
    );
  }

  // Automatically issue official COA from QC test and map to Kit/Lot
  const coaRes = await issueCoaFromQcTest(
    tx,
    actor,
    { test_id: test.id, template_key: d.template_key ?? null, custom_fields: d.custom_fields ?? null },
    opts
  );

  return {
    lot_code: lot.code,
    lot_status: "RELEASED",
    putaway_executed: putawayCount > 0,
    retention_code: retentionCode,
    coa_code: coaRes.coa?.code ?? null,
  };
}

const referenceStandardSchema = z.object({
  id: z.string().uuid().optional().nullable(),
  code: z.string().trim().min(2).max(40).optional(),
  name: z.string().trim().min(3, "Nhập tên Bộ mẫu chuẩn / Chủng đối chiếu").max(250),
  standard_type: z
    .enum([
      "POSITIVE_CONTROL",
      "NEGATIVE_CONTROL",
      "LOD_PANEL",
      "SPECIFICITY_PANEL",
      "INTERNAL_CONTROL",
      "CALIBRATOR",
      "CHEMICAL_STD",
    ])
    .default("POSITIVE_CONTROL"),
  target_domain: z.enum(["KIT", "OLIGO", "DEVICE", "RAW_MATERIAL", "ALL"]).default("KIT"),
  lot_no: z.string().trim().min(2, "Nhập số lô mẫu chuẩn").max(80),
  source_strain: z.string().trim().max(250).optional().nullable(),
  concentration: z.string().trim().max(120).optional().nullable(),
  target_metric: z.string().trim().min(1).max(80).default("Ct Value"),
  target_value: z.coerce.number().optional().nullable(),
  lower_limit: z.coerce.number().optional().nullable(),
  upper_limit: z.coerce.number().optional().nullable(),
  unit: z.string().trim().max(40).default("Ct"),
  storage_condition: z.string().trim().max(80).default("-20°C đến -80°C"),
  storage_location: z.string().trim().max(120).default("KHO-QA · Tủ âm sâu -80°C"),
  aliquots_total: z.coerce.number().int().min(1).default(50),
  aliquots_remaining: z.coerce.number().int().min(0).optional(),
  max_freeze_thaw: z.coerce.number().int().min(1).default(3),
  expiry_date: z.string().optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export async function saveReferenceStandard(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.analyze");
  const d = parseInput(referenceStandardSchema, input);

  if (!d.id) {
    const code = d.code?.trim() ? d.code.trim().toUpperCase() : await nextNumber(tx, "QC_REF_STD");
    const rem = d.aliquots_remaining ?? d.aliquots_total;
    const row = (
      await tx.query(
        `INSERT INTO qms.reference_standard
           (code, name, standard_type, target_domain, lot_no, source_strain, concentration,
            target_metric, target_value, lower_limit, upper_limit, unit,
            storage_condition, storage_location, aliquots_total, aliquots_remaining, max_freeze_thaw,
            mfg_date, expiry_date, status, notes, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, CURRENT_DATE, $18, 'ACTIVE', $19, $20, $20)
         RETURNING *`,
        [
          code,
          d.name,
          d.standard_type,
          d.target_domain,
          d.lot_no,
          d.source_strain ?? null,
          d.concentration ?? null,
          d.target_metric,
          d.target_value ?? null,
          d.lower_limit ?? null,
          d.upper_limit ?? null,
          d.unit,
          d.storage_condition,
          d.storage_location,
          d.aliquots_total,
          rem,
          d.max_freeze_thaw,
          d.expiry_date || addDays(vnToday(), 365),
          d.notes ?? null,
          actor.userId,
        ]
      )
    ).rows[0];
    return row;
  }

  const upd = (
    await tx.query(
      `UPDATE qms.reference_standard
          SET name = $2, standard_type = $3, target_domain = $4, lot_no = $5, source_strain = $6,
              concentration = $7, target_metric = $8, target_value = $9, lower_limit = $10, upper_limit = $11,
              unit = $12, storage_condition = $13, storage_location = $14,
              aliquots_remaining = COALESCE($15, aliquots_remaining), max_freeze_thaw = $16,
              expiry_date = $17, notes = $18, updated_at = now(), updated_by = $19
        WHERE id = $1 RETURNING *`,
      [
        d.id,
        d.name,
        d.standard_type,
        d.target_domain,
        d.lot_no,
        d.source_strain ?? null,
        d.concentration ?? null,
        d.target_metric,
        d.target_value ?? null,
        d.lower_limit ?? null,
        d.upper_limit ?? null,
        d.unit,
        d.storage_condition,
        d.storage_location,
        d.aliquots_remaining ?? null,
        d.max_freeze_thaw,
        d.expiry_date || null,
        d.notes ?? null,
        actor.userId,
      ]
    )
  ).rows[0];
  return upd;
}

const standardUsageSchema = z.object({
  standard_id: z.string().uuid(),
  test_id: z.string().uuid().optional().nullable(),
  measured_value: z.coerce.number().optional().nullable(),
  measured_text: z.string().trim().max(200).optional().nullable(),
  aliquots_used: z.coerce.number().int().min(0).default(1),
  freeze_thaw_increment: z.coerce.number().int().min(0).default(1),
  notes: z.string().trim().max(500).optional().nullable(),
});

/**
 * Records the use of a Reference Standard / Control Panel during a QC Test:
 * - Automatically evaluates System Suitability (`passed`) against `[lower_limit, upper_limit]`
 * - Deducts `aliquots_remaining` and increments `current_freeze_thaw`
 */
export async function recordStandardUsage(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.analyze");
  const d = parseInput(standardUsageSchema, input);

  const std = (
    await tx.query("SELECT * FROM qms.reference_standard WHERE id = $1 FOR UPDATE", [d.standard_id])
  ).rows[0];
  if (!std) throw notFound("bộ mẫu chuẩn");
  if (std.status !== "ACTIVE") throw invalid(`Bộ mẫu chuẩn ${std.code} hiện không ở trạng thái ACTIVE (${std.status}).`);

  let passed = true;
  if (d.measured_value != null) {
    if (std.lower_limit != null && d.measured_value < Number(std.lower_limit)) passed = false;
    if (std.upper_limit != null && d.measured_value > Number(std.upper_limit)) passed = false;
  }

  const newAliquots = Math.max(0, Number(std.aliquots_remaining ?? 0) - d.aliquots_used);
  const newFt = Number(std.current_freeze_thaw) + d.freeze_thaw_increment;
  const newStatus = newAliquots === 0 ? "DEPLETED" : std.status;

  await tx.query(
    `UPDATE qms.reference_standard
        SET aliquots_remaining = $2,
            current_freeze_thaw = $3,
            status = $4,
            updated_at = now(),
            updated_by = $5
      WHERE id = $1`,
    [std.id, newAliquots, newFt, newStatus, actor.userId]
  );

  const usage = (
    await tx.query(
      `INSERT INTO qms.reference_standard_usage
         (standard_id, test_id, measured_value, measured_text, passed, aliquots_used, freeze_thaw_increment, notes, used_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        std.id,
        d.test_id ?? null,
        d.measured_value ?? null,
        d.measured_text ?? null,
        passed,
        d.aliquots_used,
        d.freeze_thaw_increment,
        d.notes ?? null,
        actor.userId,
      ]
    )
  ).rows[0];

  if (!passed && d.test_id) {
    await raiseDeviation(tx, actor, {
      source_module: "QMS",
      entity_type: "QC_TEST",
      entity_id: d.test_id,
      severity: "MEDIUM",
      description: `Mẫu chuẩn đối chứng ${std.code} ngoài giới hạn System Suitability (${d.measured_value ?? d.measured_text ?? "FAIL"}).`,
      performer_id: actor.userId,
    });
  }

  return {
    usage,
    standard_code: std.code,
    passed,
    freeze_thaw_warning: newFt > Number(std.max_freeze_thaw),
  };
}

const qcMethodSchema = z.object({
  id: z.string().uuid().optional().nullable(),
  code: z.string().trim().min(2).max(40).optional(),
  name: z.string().trim().min(3, "Nhập tên phương pháp kiểm nghiệm").max(250),
  category: z
    .enum([
      "QPCR_ASSAY",
      "HPLC_CHROMATOGRAPHY",
      "PAGE_ELECTROPHORESIS",
      "UV_VIS_OD",
      "ELECTRICAL_SAFETY",
      "MECHANICAL_DIMENSIONAL",
      "PHYSICOCHEMICAL",
    ])
    .default("QPCR_ASSAY"),
  instrument_type: z.string().trim().max(150).optional().nullable(),
  required_standard_type: z.string().trim().max(50).optional().nullable(),
  principle: z.string().trim().max(2000).optional().nullable(),
  sop_steps: z
    .array(
      z.object({
        step_no: z.coerce.number().int(),
        title: z.string().trim(),
        detail: z.string().trim(),
      })
    )
    .default([]),
  suitability_criteria: z.string().trim().max(1000).optional().nullable(),
  validation_summary: z
    .object({
      repeatability_cv_pct: z.string().optional(),
      reproducibility_cv_pct: z.string().optional(),
      lod_value: z.string().optional(),
      specificity_pct: z.string().optional(),
      linearity_r2: z.string().optional(),
      validated_date: z.string().optional(),
    })
    .default({}),
  status: z.enum(["DRAFT", "VALIDATED", "EFFECTIVE", "OBSOLETE"]).default("EFFECTIVE"),
});

export async function saveQcMethod(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.analyze");
  const d = parseInput(qcMethodSchema, input);

  if (!d.id) {
    const code = d.code?.trim() ? d.code.trim().toUpperCase() : await nextNumber(tx, "QC_METHOD");
    const row = (
      await tx.query(
        `INSERT INTO qms.qc_method
           (code, version_no, name, category, instrument_type, required_standard_type,
            principle, sop_steps, suitability_criteria, validation_summary,
            status, approved_by, approved_at, created_by, updated_by)
         VALUES ($1, 1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11, now(), $11, $11)
         RETURNING *`,
        [
          code,
          d.name,
          d.category,
          d.instrument_type ?? null,
          d.required_standard_type ?? null,
          d.principle ?? null,
          JSON.stringify(d.sop_steps),
          d.suitability_criteria ?? null,
          JSON.stringify(d.validation_summary),
          d.status,
          actor.userId,
        ]
      )
    ).rows[0];
    return row;
  }

  const upd = (
    await tx.query(
      `UPDATE qms.qc_method
          SET name = $2, category = $3, instrument_type = $4, required_standard_type = $5,
              principle = $6, sop_steps = $7::jsonb, suitability_criteria = $8,
              validation_summary = $9::jsonb, status = $10,
              updated_at = now(), updated_by = $11
        WHERE id = $1 RETURNING *`,
      [
        d.id,
        d.name,
        d.category,
        d.instrument_type ?? null,
        d.required_standard_type ?? null,
        d.principle ?? null,
        JSON.stringify(d.sop_steps),
        d.suitability_criteria ?? null,
        JSON.stringify(d.validation_summary),
        d.status,
        actor.userId,
      ]
    )
  ).rows[0];
  return upd;
}

const retentionSchema = z.object({
  lot_id: z.string().uuid().optional().nullable(),
  item_id: z.string().uuid(),
  sample_category: z.enum(["RAW_MATERIAL", "SEMI_FINISHED", "FINISHED_KIT", "OLIGO"]).default("FINISHED_KIT"),
  qty_retained: z.coerce.number().positive().default(2),
  uom: z.string().trim().min(1).max(30).default("kit"),
  storage_temp: z.string().trim().max(60).default("-20°C"),
  storage_location: z.string().trim().max(120).default("KHO-QA · Tủ Mẫu Lưu R1"),
  retain_until_date: z.string().optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export async function saveRetentionSample(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.analyze");
  const d = parseInput(retentionSchema, input);

  const code = await nextNumber(tx, "QC_RETENTION");
  const row = (
    await tx.query(
      `INSERT INTO qms.retention_sample
         (code, lot_id, item_id, sample_category, qty_retained, uom, storage_temp, storage_location, retain_until_date, notes, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
       RETURNING *`,
      [
        code,
        d.lot_id ?? null,
        d.item_id,
        d.sample_category,
        d.qty_retained,
        d.uom,
        d.storage_temp,
        d.storage_location,
        d.retain_until_date || addDays(vnToday(), 730),
        d.notes ?? null,
        actor.userId,
      ]
    )
  ).rows[0];

  if (d.lot_id) {
    const bal = (
      await tx.query(
        `SELECT sb.location_id, loc.warehouse_id
           FROM inv.stock_balance sb
           JOIN master.location loc ON loc.id = sb.location_id
           JOIN inv.lot l ON l.id = sb.lot_id
          WHERE sb.lot_id = $1
            AND sb.item_id = $2
            AND sb.qty_on_hand >= $3
            AND l.status IN ('QUARANTINE', 'PENDING_QC', 'RELEASED')
          ORDER BY loc.is_quarantine DESC, sb.qty_on_hand DESC
          LIMIT 1 FOR UPDATE OF sb`,
        [d.lot_id, d.item_id, d.qty_retained]
      )
    ).rows[0];
    if (bal) {
      const issueDoc = await createStockDocument(
        tx,
        actor,
        {
          doc_type: "ISSUE",
          reason_code: "QC_SAMPLE",
          warehouse_id: bal.warehouse_id,
          source_entity_type: "RETENTION_SAMPLE",
          source_entity_id: row.id,
          notes: `Trích mẫu lưu đối chứng ${row.code}`,
          lines: [
            {
              item_id: d.item_id,
              lot_id: d.lot_id,
              from_location_id: bal.location_id,
              qty: d.qty_retained,
              uom: d.uom,
            },
          ],
        },
        { trusted: true }
      );
      await runTransition(
        tx,
        stockDocumentMachine,
        actor,
        { id: issueDoc.id, action: "post", expectedVersion: issueDoc.version },
        { trusted: true }
      );
    }
  }
  return row;
}

const triggerStabilitySchema = z.object({
  retention_id: z.string().uuid(),
  timepoint_month: z.coerce.number().int().min(0).default(3),
});

/**
 * 1-Click Stability QC Test trigger from a stored Retention Sample.
 */
export async function triggerStabilityQcTest(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.analyze");
  const d = parseInput(triggerStabilitySchema, input);

  const ret = (
    await tx.query("SELECT * FROM qms.retention_sample WHERE id = $1 FOR UPDATE", [d.retention_id])
  ).rows[0];
  if (!ret) throw notFound("mẫu lưu QC");

  let lotId = ret.lot_id;
  if (!lotId) {
    const anyLot = (
      await tx.query("SELECT id FROM inv.lot WHERE item_id = $1 ORDER BY created_at DESC LIMIT 1", [ret.item_id])
    ).rows[0];
    if (!anyLot) throw invalid("Mẫu lưu này chưa gắn số lô trong kho để khởi tạo phiếu QC.");
    lotId = anyLot.id;
  }

  const spec = await ensureEffectiveSpecForItem(tx, actor, ret.item_id, "STABILITY");
  const test = await createQcTest(tx, actor, {
    entity_type: "LOT",
    entity_id: lotId,
    spec_id: spec.id,
    test_kind: "STABILITY",
    retest_reason: `Kiểm tra độ ổn định mốc ${d.timepoint_month} tháng từ mẫu lưu ${ret.code}`,
  });

  await tx.query(
    "UPDATE qms.retention_sample SET status = 'IN_STABILITY_TEST', last_checked_at = now(), updated_at = now() WHERE id = $1",
    [ret.id]
  );

  return { test_id: test.id, test_code: test.code, retention_code: ret.code };
}

const coaResultLineSchema = z.object({
  seq: z.coerce.number().int().min(1).optional(),
  parameter_name: z.string().trim().min(1),
  parameter_name_en: z.string().trim().optional(),
  method: z.string().trim().default("SOP-QC"),
  method_en: z.string().trim().optional(),
  spec_limit: z.string().trim().default("Đạt / Conforms"),
  spec_limit_en: z.string().trim().optional(),
  observed_value: z.string().trim().default("Đạt / Pass"),
  observed_value_en: z.string().trim().optional(),
  passed: z.boolean().default(true),
});

function isSafeSignatureUrl(url: string): boolean {
  const s = url.trim();
  if (!s) return true;
  if (s.startsWith("/signatures/")) return true;
  if (s.startsWith("https://")) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(s)) return true;
  return false;
}

const coaTemplateSchema = z.object({
  company_name: z.string().trim().min(3).max(300).optional(),
  document_title: z.string().trim().min(3).max(300).optional(),
  iso_subtitle: z.string().trim().max(300).default("✓ HỆ THỐNG QUẢN LÝ CHẤT LƯỢNG ĐẠT TIÊU CHUẨN ISO 13485:2016 & ISO 9001:2015"),
  address_line: z.string().trim().max(400).default(""),
  footer_statement: z.string().trim().max(500).default(""),
  approver_title: z.string().trim().max(250).default("TRƯỞNG PHÒNG QC/QA / QC/QA Manager"),
  results_display_mode: z
    .enum(["TCCS_CONFORMANCE", "MEASURED_VALUES", "SUMMARY_TEMPLATE", "CONFORMS_ONLY", "DETAILED_QC"])
    .default("TCCS_CONFORMANCE"),
  default_coa_parameters: z.array(coaResultLineSchema).default([]),
  apply_to_existing_coas: z.boolean().default(true),
  qc_forms_config: z.record(z.unknown()).optional(),
});

/**
 * Updates the global QC Result Report (`BM-QC-TR-01`) & COA (`BM-QC-COA-01`) Configuration
 * (`qms.coa_template_config` + `core.setting['qms.qc_forms_config']`) and syncs legacy header/footer settings.
 * Never mutates historical `kit.coa_certificate` rows (21 CFR Part 11 append-only).
 */
export async function saveCoaTemplateConfig(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.review");
  const d = parseInput(coaTemplateSchema, input);

  const hrQaStaff = await listHrQaPersonnel();
  const normalizedForms = normalizeQcFormsConfig(
    {
      results_display_mode: d.results_display_mode,
      default_coa_parameters: d.default_coa_parameters,
    },
    d.qc_forms_config as Partial<QcFormsConfig> | undefined,
    hrQaStaff
  );

  // Sanitize any custom staff signature URLs to prevent unsafe schemes
  normalizedForms.staff_signatures = normalizedForms.staff_signatures
    .filter((s) => isSafeSignatureUrl(s.signature_url))
    .map((s) => ({
      ...s,
      full_name: String(s.full_name).trim(),
      signature_url: String(s.signature_url).trim(),
    }));

  const effectiveResultsMode: QcFormsConfig["coa"]["results_mode"] =
    (d.qc_forms_config as Partial<QcFormsConfig> | undefined)?.coa?.results_mode ??
    (d.results_display_mode === "MEASURED_VALUES" ? "DETAILED_QC" : d.results_display_mode);
  normalizedForms.coa.results_mode = effectiveResultsMode;

  const companyName = d.company_name?.trim() || `${normalizedForms.company_name_vi} — ${normalizedForms.company_name_en}`;
  const docTitle = d.document_title?.trim() || `${normalizedForms.coa.title_bi_main} / ${normalizedForms.coa.title_bi_sub}`;
  const isoSub = d.iso_subtitle || normalizedForms.iso_badge_vi;
  const addressLine = d.address_line || normalizedForms.address_vi;
  const footerStatement = d.footer_statement ?? normalizedForms.footer_note;
  const approverTitle = d.approver_title || `${normalizedForms.manager_label_vi} / ${normalizedForms.manager_label_en}`;

  const effectiveParams =
    d.default_coa_parameters.length > 0 ? d.default_coa_parameters : normalizedForms.coa.custom_summary_rows;

  const normalizedParams = effectiveParams.map((r, i) => ({
    seq: r.seq ?? i + 1,
    source: "COA_TEMPLATE",
    parameter_name: r.parameter_name,
    parameter_name_en: r.parameter_name_en,
    method: r.method || "TCCS / SOP-QC",
    method_en: r.method_en,
    spec_limit: r.spec_limit || "Đạt tiêu chuẩn / Conforms",
    spec_limit_en: r.spec_limit_en,
    observed_value: r.observed_value || "Đạt tiêu chuẩn / Conforms",
    observed_value_en: r.observed_value_en,
    passed: r.passed ?? true,
    step_code: `COA-${String(i + 1).padStart(2, "0")}`,
    step_name: r.parameter_name,
    param_values: {
      "Yêu cầu": r.spec_limit || "Đạt tiêu chuẩn / Conforms",
      "Kết quả QC": r.observed_value || "Đạt tiêu chuẩn / Conforms",
    },
  }));

  normalizedForms.coa.custom_summary_rows = normalizedParams;

  const row = (
    await tx.query(
      `INSERT INTO qms.coa_template_config
         (id, company_name, document_title, iso_subtitle, address_line, footer_statement, approver_title,
          results_display_mode, default_coa_parameters, updated_by, updated_at)
       VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, now())
       ON CONFLICT (id) DO UPDATE SET
         company_name = EXCLUDED.company_name,
         document_title = EXCLUDED.document_title,
         iso_subtitle = EXCLUDED.iso_subtitle,
         address_line = EXCLUDED.address_line,
         footer_statement = EXCLUDED.footer_statement,
         approver_title = EXCLUDED.approver_title,
         results_display_mode = EXCLUDED.results_display_mode,
         default_coa_parameters = EXCLUDED.default_coa_parameters,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()
       RETURNING *`,
      [
        companyName,
        docTitle,
        isoSub,
        addressLine,
        footerStatement,
        approverTitle,
        effectiveResultsMode,
        JSON.stringify(normalizedParams),
        actor.userId,
      ]
    )
  ).rows[0];

  // Persist dual template settings & QC staff signature registry in core.setting
  await tx.query(
    `INSERT INTO core.setting (key, value, description, version, updated_at, updated_by)
     VALUES ($1, $2::jsonb, $3, 1, now(), $4)
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       version = core.setting.version + 1,
       updated_at = now(),
       updated_by = EXCLUDED.updated_by`,
    [
      QC_FORMS_SETTING_KEY,
      JSON.stringify(normalizedForms),
      "Cấu hình Biểu mẫu Phiếu trả kết quả QC (BM-QC-TR-01), Phiếu COA (BM-QC-COA-01) & Chữ ký Nhân viên QC",
      actor.userId,
    ]
  );

  // Sync to core.setting (`company.coa_header` and `company.coa_footer`) for Oligo COA / legacy printing
  const headerStr = [companyName, addressLine].filter(Boolean).join("\n");
  await tx.query(
    `INSERT INTO core.setting (key, value, description, version, updated_at, updated_by)
     VALUES ($1, $2::jsonb, $3, 1, now(), $4)
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       version = core.setting.version + 1,
       updated_at = now(),
       updated_by = EXCLUDED.updated_by`,
    ["company.coa_header", JSON.stringify(headerStr), "Tiêu đề công ty trên COA", actor.userId]
  );
  await tx.query(
    `INSERT INTO core.setting (key, value, description, version, updated_at, updated_by)
     VALUES ($1, $2::jsonb, $3, 1, now(), $4)
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       version = core.setting.version + 1,
       updated_at = now(),
       updated_by = EXCLUDED.updated_by`,
    ["company.coa_footer", JSON.stringify(footerStatement), "Chân trang COA", actor.userId]
  );

  await writeAudit(tx, actor, {
    entityType: "coa_template_config",
    entityId: "1",
    action: "update_template",
    changes: {
      company_name: [null, companyName],
      results_display_mode: [null, d.results_display_mode],
      parameters_count: [null, normalizedParams.length],
      staff_signatures_count: [null, normalizedForms.staff_signatures.length],
    },
  });

  return { ...row, qc_forms_config: normalizedForms };
}

const updateCoaCertSchema = z.object({
  id: z.string().uuid(),
  code: z.string().trim().min(2).max(60),
  product_code: z.string().trim().min(1).max(120),
  product_name: z.string().trim().min(1).max(300),
  lot_code: z.string().trim().min(1).max(120),
  mfg_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  tests_per_kit: z.coerce.number().int().min(0).default(0),
  good_qty: z.coerce.number().positive(),
  uom: z.string().trim().min(1).max(40),
  spec_code: z.string().trim().max(80).optional().nullable(),
  qc_summary: z.string().trim().max(1000).optional().nullable(),
  analyst_name: z.string().trim().max(200).optional().nullable(),
  issued_by_name: z.string().trim().min(1).max(200),
  custom_notes: z.string().trim().max(1000).optional().nullable(),
  template_key: z.string().trim().max(60).optional().nullable(),
  custom_fields: coaCustomFieldsSchema,
  reason: z.string().trim().max(500).optional().nullable(),
  qc_results_snapshot: z.array(coaResultLineSchema).default([]),
});

/**
 * Updates an issued COA Certificate (`kit.coa_certificate`) with auditable revision tracking (`revision_no`, `revision_reason`).
 */
export async function updateCoaCertificate(
  tx: Tx,
  actor: AuthzActor,
  input: unknown,
  opts?: { signerAuthenticated?: boolean; requireSignature?: boolean; credential?: SignatureCredential }
) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.qc.review");
  if (opts?.requireSignature && !opts?.signerAuthenticated) {
    throw new FactoryError(
      422,
      "SIGNATURE_REQUIRED",
      "Bắt buộc xác thực chữ ký điện tử khi ban hành phụ lục sửa đổi COA (21 CFR Part 11)."
    );
  }
  const d = parseInput(updateCoaCertSchema, input);

  const revisionReason = (d.reason ?? "").trim();
  if (revisionReason.length < 5) {
    throw invalid("Bắt buộc nhập lý do sửa đổi COA tối thiểu 5 ký tự (21 CFR Part 11).", "reason");
  }

  const oldRow = (await tx.query("SELECT * FROM kit.coa_certificate WHERE id = $1 FOR UPDATE", [d.id])).rows[0];
  if (!oldRow) throw notFound("Giấy chứng nhận phân tích (COA)");

  const normalizedResults = d.qc_results_snapshot.map((r, i) => ({
    seq: r.seq ?? i + 1,
    source: "QC_TEST",
    parameter_name: r.parameter_name,
    method: r.method || "SOP-QC",
    spec_limit: r.spec_limit || "Đạt",
    observed_value: r.observed_value || "Đạt / Pass",
    passed: r.passed ?? true,
    step_code: `QC-${String(i + 1).padStart(2, "0")}`,
    step_name: `${r.parameter_name} (${r.method || "SOP-QC"})`,
    param_values: {
      "Yêu cầu": r.spec_limit || "Đạt",
      "Kết quả QC": r.observed_value || "Đạt / Pass",
    },
  }));

  const maxRevRow = (
    await tx.query(
      `SELECT COALESCE(MAX(revision_no), 1)::int AS m
         FROM kit.coa_certificate
        WHERE id = $1 OR amended_from_id = $1 OR lot_id = $2`,
      [oldRow.id, oldRow.lot_id]
    )
  ).rows[0];
  const nextRev = Math.max(Number(oldRow.revision_no ?? 1) + 1, Number(maxRevRow?.m ?? 1) + 1);
  const baseCode = String(d.code || oldRow.code).replace(/-R\d+$/i, "");
  const amendedCode = `${baseCode}-R${nextRev}`;

  const amendedHash = recordHash({
    code: amendedCode,
    amended_from_id: oldRow.id,
    revision_no: nextRev,
    revision_reason: revisionReason,
    lot_id: oldRow.lot_id,
    production_order_id: oldRow.production_order_id,
    qc_test_id: oldRow.qc_test_id,
    product_code: d.product_code,
    product_name: d.product_name,
    lot_code: d.lot_code,
    mfg_date: d.mfg_date,
    expiry_date: d.expiry_date,
    tests_per_kit: d.tests_per_kit,
    good_qty: d.good_qty,
    uom: d.uom,
    spec_code: d.spec_code ?? oldRow.spec_code,
    qc_summary: d.qc_summary ?? oldRow.qc_summary,
    qc_results_snapshot: normalizedResults,
    issued_by: actor.userId,
    issued_by_name: d.issued_by_name,
  });

  const mergedTemplateKey = String(d.template_key || oldRow.template_key || "STANDARD").trim().toUpperCase();
  const mergedCustomFields = d.custom_fields !== undefined ? d.custom_fields ?? {} : oldRow.custom_fields ?? {};

  const newRow = (
    await tx.query(
      `INSERT INTO kit.coa_certificate
         (code, lot_id, production_order_id, qc_test_id, qc_test_code, spec_code, spec_version,
          product_code, product_name, lot_code, mfg_date, expiry_date,
          tests_per_kit, good_qty, uom, qc_summary,
          qc_results_snapshot, standard_usages_snapshot, packaging_snapshot,
          analyst_name, issued_by, issued_by_name, custom_notes, template_key, custom_fields,
          revision_no, revision_reason, amended_from_id, sha256_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
               $17::jsonb, $18::jsonb, $19::jsonb, $20, $21, $22, $23, $24, $25::jsonb, $26, $27, $28, $29)
       RETURNING *`,
      [
        amendedCode,
        oldRow.lot_id,
        oldRow.production_order_id,
        oldRow.qc_test_id ?? null,
        oldRow.qc_test_code ?? null,
        d.spec_code ?? oldRow.spec_code ?? null,
        oldRow.spec_version ?? null,
        d.product_code,
        d.product_name,
        d.lot_code,
        d.mfg_date,
        d.expiry_date,
        d.tests_per_kit,
        d.good_qty,
        d.uom,
        d.qc_summary ?? oldRow.qc_summary ?? null,
        JSON.stringify(normalizedResults),
        JSON.stringify(oldRow.standard_usages_snapshot ?? []),
        JSON.stringify(oldRow.packaging_snapshot ?? []),
        d.analyst_name ?? null,
        actor.userId,
        d.issued_by_name,
        d.custom_notes ?? null,
        mergedTemplateKey,
        JSON.stringify(mergedCustomFields),
        nextRev,
        revisionReason,
        oldRow.id,
        amendedHash,
      ]
    )
  ).rows[0];

  if (opts?.signerAuthenticated) {
    await insertSignature(tx, actor, {
      entityType: "coa_certificate",
      entityId: newRow.id,
      entityVersion: nextRev,
      meaning: "APPROVED",
      record: {
        code: newRow.code,
        amended_from_id: oldRow.id,
        sha256_hash: amendedHash,
      },
      method: opts.credential?.method ?? "PIN",
      reason: revisionReason,
    });
  }

  await writeAudit(tx, actor, {
    entityType: "coa_certificate",
    entityId: newRow.id,
    action: "amend_coa_append_only",
    changes: {
      revision_no: [oldRow.revision_no ?? 1, newRow.revision_no],
      amended_from_id: [null, oldRow.id],
      code: [oldRow.code, newRow.code],
      product_name: [oldRow.product_name, newRow.product_name],
      qc_summary: [oldRow.qc_summary, newRow.qc_summary],
      qc_results_snapshot: [oldRow.qc_results_snapshot, newRow.qc_results_snapshot],
    },
    reason: revisionReason,
  });

  return (await loadEnrichedCoaById(tx, newRow.id)) ?? newRow;
}

function parseDemoTestsFromSpec(demoSpec: string | null | undefined): number | null {
  const s = String(demoSpec ?? "").trim();
  if (!s) return null;
  const m = s.match(/(\d+)\s*(?:tests?|rxns?|phản\s*ứng)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

async function loadEnrichedCoaById(tx: Tx, coaId: string) {
  return (
    await tx.query(
      `SELECT c.*,
              po.code AS order_code,
              io.kd_po_code AS kd_po_code,
              po.actual_ph::float AS actual_ph,
              COALESCE(po.is_demo, false) AS is_demo,
              po.demo_specification AS demo_specification,
              COALESCE(b.tccs_code, b_item.tccs_code) AS tccs_code,
              COALESCE(b.specification, b_item.specification) AS bom_specification,
              COALESCE(b.storage_condition, b_item.storage_condition) AS bom_storage_condition,
              COALESCE(b.shelf_life_months, b_item.shelf_life_months) AS shelf_life_months,
              i.storage_condition AS item_storage_condition,
              rv.display_name AS reviewer_name,
              (c.superseded_by_id IS NOT NULL OR EXISTS (SELECT 1 FROM kit.coa_certificate child WHERE child.amended_from_id = c.id)) AS is_superseded
         FROM kit.coa_certificate c
         LEFT JOIN kit.production_order po ON po.id = c.production_order_id
         LEFT JOIN intake.internal_order_line iol ON iol.id = po.internal_order_line_id
         LEFT JOIN intake.internal_order io ON io.id = iol.order_id
         LEFT JOIN inv.lot l ON l.id = c.lot_id
         LEFT JOIN master.item i ON i.id = l.item_id
         LEFT JOIN kit.bom b ON b.id = po.bom_id
         LEFT JOIN LATERAL (
           SELECT b2.tccs_code, b2.specification, b2.storage_condition, b2.shelf_life_months
             FROM kit.bom b2
            WHERE b2.product_item_id = l.item_id
            ORDER BY (b2.status = 'EFFECTIVE') DESC, b2.bom_version DESC
            LIMIT 1
         ) b_item ON po.bom_id IS NULL AND l.item_id IS NOT NULL
         LEFT JOIN qms.qc_test qt ON qt.id = c.qc_test_id
         LEFT JOIN core.user_profile rv ON rv.user_id = qt.reviewer_id
        WHERE c.id = $1`,
      [coaId]
    )
  ).rows[0] ?? null;
}

const assignSpecItemSchema = z.object({
  spec_id: z.string().uuid(),
  mode: z.enum(["ASSIGN", "CLONE"]).default("ASSIGN"),
  applies_to: z.enum(["ITEM", "RECEIPT", "PRODUCT", "OLIGO", "DEVICE_MODEL"]),
  item_id: z.string().uuid().optional().nullable(),
  item_ids: z.array(z.string().uuid()).optional(),
  custom_name: z.string().trim().max(250).optional().nullable(),
  make_effective: z.boolean().default(true),
});

/**
 * Assigns an existing QC Specification (`qms.qc_spec`) directly to 1 or multiple Products / Items (`mode = 'ASSIGN'`)
 * OR clones an existing QC Specification (with all its parameters) to 1 or multiple Products / Items (`mode = 'CLONE'`).
 */
export async function assignSpecToItem(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  await authorize(tx, actor, "qms.spec.manage");
  const d = parseInput(assignSpecItemSchema, input);

  const srcSpec = (await tx.query("SELECT * FROM qms.qc_spec WHERE id = $1 FOR UPDATE", [d.spec_id])).rows[0];
  if (!srcSpec) throw notFound("tiêu chuẩn QC");

  const targetItemIds = Array.from(new Set([...(d.item_ids ?? []), ...(d.item_id ? [d.item_id] : [])]));

  let itemRows: { id: string; code: string; name: string }[] = [];
  if (targetItemIds.length > 0) {
    itemRows = (
      await tx.query("SELECT id, code, name FROM master.item WHERE id = ANY($1::uuid[]) ORDER BY code", [targetItemIds])
    ).rows;
    if (itemRows.length === 0) throw notFound("vật tư / sản phẩm");
  } else if (["ITEM", "RECEIPT", "PRODUCT"].includes(d.applies_to)) {
    throw invalid("Vui lòng chọn ít nhất một Vật tư / Bán thành phẩm / Sản phẩm cần gán tiêu chuẩn.");
  }

  const primaryItem = itemRows[0] ?? null;

  if (d.mode === "ASSIGN") {
    const newName =
      d.custom_name?.trim() ||
      (itemRows.length === 1
        ? `Tiêu chuẩn QC — ${itemRows[0].code} ${itemRows[0].name}`
        : itemRows.length > 1
          ? `Tiêu chuẩn QC — ${itemRows[0].code} (+${itemRows.length - 1} sản phẩm)`
          : srcSpec.name);

    const updated = (
      await tx.query(
        `UPDATE qms.qc_spec
            SET applies_to = $2,
                item_id = $3,
                name = $4,
                status = CASE WHEN $5::boolean THEN 'EFFECTIVE' ELSE status END,
                effective_at = CASE WHEN $5::boolean THEN COALESCE(effective_at, now()) ELSE effective_at END,
                version = version + 1,
                updated_at = now(),
                updated_by = $6
          WHERE id = $1
          RETURNING *`,
        [srcSpec.id, d.applies_to, primaryItem?.id ?? null, newName, d.make_effective, actor.userId]
      )
    ).rows[0];

    await tx.query("DELETE FROM qms.qc_spec_item WHERE spec_id = $1", [srcSpec.id]);
    for (const ir of itemRows) {
      await tx.query(
        "INSERT INTO qms.qc_spec_item (spec_id, item_id) VALUES ($1, $2) ON CONFLICT (spec_id, item_id) DO NOTHING",
        [srcSpec.id, ir.id]
      );
    }
    await syncDeviceModelsWithSpecItems(tx, srcSpec.id);

    await writeAudit(tx, actor, {
      entityType: "qc_spec",
      entityId: srcSpec.id,
      action: "assign_items",
      changes: {
        assigned_count: [null, itemRows.length],
        item_codes: [null, itemRows.map((x) => x.code).join(", ")],
        applies_to: [srcSpec.applies_to, d.applies_to],
      },
    });
    return { spec: updated, mode: "ASSIGN", count: itemRows.length };
  }

  // mode === "CLONE": Clone spec + parameters for the target product(s)
  const newCode = await nextNumber(tx, "QC_SPEC");
  const cloneName =
    d.custom_name?.trim() ||
    (itemRows.length === 1
      ? `Tiêu chuẩn QC — ${itemRows[0].code} ${itemRows[0].name}`
      : itemRows.length > 1
        ? `Tiêu chuẩn QC — ${itemRows[0].code} (+${itemRows.length - 1} sản phẩm)`
        : `${srcSpec.name} (Bản sao)`);

  const cloned = (
    await tx.query(
      `INSERT INTO qms.qc_spec
         (code, spec_version, name, applies_to, item_id, status, effective_at, notes, created_by, updated_by)
       VALUES ($1, 1, $2, $3, $4, $5, CASE WHEN $5 = 'EFFECTIVE' THEN now() ELSE NULL END, $6, $7, $7)
       RETURNING *`,
      [
        newCode,
        cloneName,
        d.applies_to,
        primaryItem?.id ?? null,
        d.make_effective ? "EFFECTIVE" : "DRAFT",
        srcSpec.notes ?? `Sao chép và gán từ tiêu chuẩn ${srcSpec.code}`,
        actor.userId,
      ]
    )
  ).rows[0];

  for (const ir of itemRows) {
    await tx.query(
      "INSERT INTO qms.qc_spec_item (spec_id, item_id) VALUES ($1, $2) ON CONFLICT (spec_id, item_id) DO NOTHING",
      [cloned.id, ir.id]
    );
  }
  await syncDeviceModelsWithSpecItems(tx, cloned.id);

  await tx.query(
    `INSERT INTO qms.qc_spec_parameter
       (spec_id, seq, name, method, unit, value_type, lower_limit, upper_limit, target, is_critical, derived_metric, oligo_purifications)
     SELECT $1, seq, name, method, unit, value_type, lower_limit, upper_limit, target, is_critical, derived_metric, oligo_purifications
       FROM qms.qc_spec_parameter
      WHERE spec_id = $2
      ORDER BY seq`,
    [cloned.id, srcSpec.id]
  );

  await writeAudit(tx, actor, {
    entityType: "qc_spec",
    entityId: cloned.id,
    action: "clone_to_items",
    changes: {
      from_spec: [null, srcSpec.code],
      new_code: [null, newCode],
      assigned_count: [null, itemRows.length],
    },
  });

  return { spec: cloned, mode: "CLONE", count: itemRows.length };
}

const changeQcTestSpecSchema = z.object({
  test_id: z.string().uuid(),
  spec_id: z.string().uuid(),
});

/**
 * Changes the applied QC Specification (`spec_id`) on an open QC test (`PLANNED`, `IN_PROGRESS`, or `RESULTS_ENTERED`).
 * Also updates `device.device_model.fqc_spec_id` when the test subject is a `DEVICE_UNIT` so subsequent units of that model use the chosen spec.
 */
export async function changeQcTestSpec(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureQaOpsSchema(tx);
  const d = parseInput(changeQcTestSpecSchema, input);

  const test = (await tx.query("SELECT * FROM qms.qc_test WHERE id = $1 FOR UPDATE", [d.test_id])).rows[0];
  if (!test) throw notFound("phiếu kiểm nghiệm QC");
  if (test.status === "REVIEWED" || test.status === "CANCELLED") {
    throw invalid("Không thể đổi tiêu chuẩn áp dụng trên phiếu QC đã duyệt hoặc đã hủy. Hãy tạo phiếu kiểm lại (Retest).");
  }

  const newSpec = (await tx.query("SELECT * FROM qms.qc_spec WHERE id = $1", [d.spec_id])).rows[0];
  if (!newSpec) throw notFound("tiêu chuẩn QC");
  if (newSpec.status !== "EFFECTIVE") {
    throw invalid(`Tiêu chuẩn ${newSpec.code} chưa ở trạng thái Hiệu lực (EFFECTIVE).`);
  }

  const oldSpec = (await tx.query("SELECT code, name FROM qms.qc_spec WHERE id = $1", [test.spec_id])).rows[0];

  if (test.spec_id !== newSpec.id) {
    // Xóa các dòng kết quả thuộc chỉ tiêu của bộ tiêu chuẩn cũ để nạp bộ chỉ tiêu của tiêu chuẩn mới
    await tx.query("DELETE FROM qms.qc_result WHERE test_id = $1", [test.id]);
    const nextStatus = test.status === "RESULTS_ENTERED" ? "IN_PROGRESS" : test.status;
    await tx.query(
      `UPDATE qms.qc_test
          SET spec_id = $2,
              status = $3,
              overall_result = NULL,
              version = version + 1,
              updated_at = now(),
              updated_by = $4
        WHERE id = $1`,
      [test.id, newSpec.id, nextStatus, actor.userId]
    );

    if (test.entity_type === "DEVICE_UNIT") {
      await tx.query(
        `UPDATE device.device_model m
            SET fqc_spec_id = $2
           FROM device.device_unit du
          WHERE du.id = $1 AND m.id = du.model_id`,
        [test.entity_id, newSpec.id]
      );
    }

    await writeAudit(tx, actor, {
      entityType: "qc_test",
      entityId: test.id,
      action: "change_spec",
      changes: {
        spec_code: [oldSpec?.code ?? test.spec_id, newSpec.code],
        spec_name: [oldSpec?.name ?? null, newSpec.name],
      },
    });
  }

  return getQcTest(tx, test.id);
}

const DEFAULT_OPENING_RELEASE_REASON =
  "Nguyên liệu tồn đầu kỳ nhập lần đầu lên hệ thống đã được đánh giá chất lượng trước đó (bỏ qua IQC)";

const releaseOpeningLotsSchema = z
  .object({
    reason: z.string().trim().max(500).optional().nullable(),
  })
  .optional();

/**
 * Releases all initial opening-balance lots (`origin = 'OPENING'`) that are awaiting QC (`QUARANTINE` / `PENDING_QC`)
 * without open NCRs or LOT deviations, cancels unreviewed LOT QC tests attached to them, and transfers any
 * quarantine stock balances (`is_quarantine = true`) of released OPENING lots onto each warehouse's active shelf.
 */
export async function releaseOpeningLotsSkipQc(tx: Tx, actor: AuthzActor, input?: unknown) {
  if (!actor.isRootAdmin && !actor.isSystem) {
    await authorize(tx, actor, "inv.lot.release");
  }
  const parsed = parseInput(releaseOpeningLotsSchema, input);
  const reason = parsed?.reason?.trim() || DEFAULT_OPENING_RELEASE_REASON;

  // 1. Lock all OPENING lots currently waiting in QUARANTINE / PENDING_QC (skip any with open NCR or LOT Deviation)
  const lots = (
    await tx.query(
      `SELECT l.id, l.code, l.status, l.item_id
         FROM inv.lot l
        WHERE l.origin = 'OPENING'
          AND l.status IN ('QUARANTINE', 'PENDING_QC')
          AND NOT EXISTS (
            SELECT 1 FROM qms.ncr n
             WHERE n.lot_id = l.id AND n.status <> 'CLOSED'
          )
          AND NOT EXISTS (
            SELECT 1 FROM qms.deviation d
             WHERE d.entity_type = 'LOT' AND d.entity_id = l.id AND d.status <> 'CLOSED'
          )
        ORDER BY l.id
        FOR UPDATE`
    )
  ).rows as { id: string; code: string; status: string; item_id: string }[];

  const lotIds = lots.map((l) => l.id);
  let cancelledTestsCount = 0;

  if (lotIds.length > 0) {
    // 2. Cancel any unreviewed LOT QC tests on those OPENING lots
    const openTests = (
      await tx.query(
        `SELECT id, code, status
           FROM qms.qc_test
          WHERE entity_type = 'LOT'
            AND entity_id = ANY($1::uuid[])
            AND status IN ('PLANNED', 'IN_PROGRESS', 'RESULTS_ENTERED')
          ORDER BY id
          FOR UPDATE`,
        [lotIds]
      )
    ).rows as { id: string; code: string; status: string }[];

    if (openTests.length > 0) {
      const testIds = openTests.map((t) => t.id);
      await tx.query(
        `UPDATE qms.qc_test
            SET status = 'CANCELLED',
                version = version + 1,
                updated_at = now(),
                updated_by = $2
          WHERE id = ANY($1::uuid[])`,
        [testIds, actor.userId]
      );
      for (const t of openTests) {
        await writeAudit(tx, actor, {
          entityType: "qc_test",
          entityId: t.id,
          action: "cancel_opening_skip_qc",
          changes: { status: [t.status, "CANCELLED"] },
          reason,
        });
      }
      cancelledTestsCount = openTests.length;
    }

    // 3. Transition all matched OPENING lots -> RELEASED
    await tx.query(
      `UPDATE inv.lot
          SET status = 'RELEASED',
              version = version + 1,
              updated_at = now(),
              updated_by = $2
        WHERE id = ANY($1::uuid[])`,
      [lotIds, actor.userId]
    );

    await writeAudit(tx, actor, {
      entityType: "lot_opening_batch",
      entityId: "OPENING",
      action: "release_opening_skip_qc",
      changes: {
        released_lots: [0, lotIds.length],
        cancelled_tests: [0, cancelledTestsCount],
      },
      reason,
    });
  }

  // 4. Move all positive quarantine balances of OPENING + RELEASED lots onto each warehouse's active normal shelf
  const qBalances = (
    await tx.query(
      `SELECT loc.warehouse_id,
              sb.item_id,
              sb.lot_id,
              sb.container_id,
              sb.location_id AS from_loc_id,
              (sb.qty_on_hand - sb.qty_reserved)::float AS avail_qty,
              i.base_uom,
              i.code AS item_code
         FROM inv.stock_balance sb
         JOIN inv.lot l ON l.id = sb.lot_id
         JOIN master.item i ON i.id = sb.item_id
         JOIN master.location loc ON loc.id = sb.location_id
        WHERE l.origin = 'OPENING'
          AND l.status = 'RELEASED'
          AND loc.is_quarantine = true
          AND (sb.qty_on_hand - sb.qty_reserved) > 0
        ORDER BY loc.warehouse_id, i.code, sb.lot_id, sb.location_id`
    )
  ).rows as {
    warehouse_id: string;
    item_id: string;
    lot_id: string;
    container_id: string | null;
    from_loc_id: string;
    avail_qty: number;
    base_uom: string;
    item_code: string;
  }[];

  const effectiveUoms = new Map<string, string>();
  const placeholderItemIds = [...new Set(qBalances.filter((b) => isPlaceholderUom(b.base_uom)).map((b) => b.item_id))];
  if (placeholderItemIds.length > 0) {
    await tx.query(
      `INSERT INTO master.uom (code, name, dimension)
       VALUES ('pcs', 'Cái / đơn vị', 'COUNT')
       ON CONFLICT (code) DO NOTHING`
    );
    await tx.query(
      `UPDATE master.item
          SET base_uom = 'pcs',
              version = version + 1,
              updated_at = now(),
              updated_by = $2
        WHERE id = ANY($1::uuid[])`,
      [placeholderItemIds, actor.userId]
    );
    for (const id of placeholderItemIds) effectiveUoms.set(id, "pcs");
  }

  const byWarehouse = new Map<string, typeof qBalances>();
  for (const b of qBalances) {
    const arr = byWarehouse.get(b.warehouse_id) ?? [];
    arr.push(b);
    byWarehouse.set(b.warehouse_id, arr);
  }

  let movedBalancesCount = 0;
  let transferDocsCount = 0;
  const CHUNK_SIZE = 200;

  for (const [warehouseId, whRows] of byWarehouse) {
    let shelfId = (
      await tx.query(
        `SELECT id
           FROM master.location
          WHERE warehouse_id = $1 AND is_quarantine = false AND status = 'ACTIVE'
          ORDER BY (code = 'A1') DESC, code ASC
          LIMIT 1`,
        [warehouseId]
      )
    ).rows[0]?.id as string | undefined;

    if (!shelfId) {
      const a1Occupied = (
        await tx.query("SELECT 1 FROM master.location WHERE warehouse_id = $1 AND upper(code) = 'A1' LIMIT 1", [warehouseId])
      ).rowCount;
      const newCode = a1Occupied ? `KE-CHINH-${warehouseId.slice(0, 4).toUpperCase()}` : "A1";
      const createdLoc = await insertRecord<{ id: string }>(tx, actor, "master.location", "location", {
        warehouse_id: warehouseId,
        code: newCode,
        name: "Kệ chính",
        is_quarantine: false,
        status: "ACTIVE",
      });
      shelfId = createdLoc.id;
    }

    for (let i = 0; i < whRows.length; i += CHUNK_SIZE) {
      const batch = whRows.slice(i, i + CHUNK_SIZE);
      const moveDoc = await createStockDocument(
        tx,
        actor,
        {
          doc_type: "TRANSFER",
          reason_code: "PUTAWAY",
          warehouse_id: warehouseId,
          notes: reason,
          lines: batch.map((b) => ({
            item_id: b.item_id,
            lot_id: b.lot_id,
            container_id: b.container_id ?? null,
            from_location_id: b.from_loc_id,
            to_location_id: shelfId,
            qty: b.avail_qty,
            uom: effectiveUoms.get(b.item_id) ?? b.base_uom,
          })),
        },
        { trusted: true }
      );
      await runTransition(
        tx,
        stockDocumentMachine,
        actor,
        { id: moveDoc.id, action: "post", expectedVersion: moveDoc.version },
        { trusted: true }
      );
      transferDocsCount++;
      movedBalancesCount += batch.length;
    }
  }

  return {
    released_lots: lotIds.length,
    cancelled_tests: cancelledTestsCount,
    moved_balances: movedBalancesCount,
    transfer_docs: transferDocsCount,
  };
}
