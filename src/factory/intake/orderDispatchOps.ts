import { z } from "zod/v3";
import { query as portalQuery } from "@/backend/db/db";
import type { Tx } from "../core/db";
import { authorizeAnywhere, authorizeAnywhereOneOf, SYSTEM_ACTOR, type AuthzActor } from "../core/authz";
import { addDays, vnToday } from "../core/dates";
import { invalid, notFound } from "../core/errors";
import { writeAudit } from "../core/audit";
import { nextNumber } from "../core/numbering";
import { parseInput } from "../core/records";
import { runTransition } from "../core/stateMachine";
import { orderMachine } from "./orders";
import { formatQuarterLabel, formatQuarterPeriodVi } from "./forecastQuarter";
import { ensureInternalOrderLineKitSpecColumns } from "./kdEvents";
import { createProductionOrder } from "../kit/ordersEbr";
import { convertQtyBetweenUoms } from "../kit/bomRouting";
import { addSequences, createOligoOrder } from "../oligo/orders";
import { convertPoToWorkOrder } from "../device/workflow";
import { createRequest } from "../purchase/requests";
import { DEFAULT_ABT_KIT_BOM_COMPONENTS } from "@/shared/defaultKitBomComponents";
import { kitBomLineRequirement, type ForecastProductWithoutBom } from "./forecastMrpCalc";
import {
  accessorySetsForProduct,
  EXTRACTION_ACCESSORY_ITEM_CODES,
  findAccessorySet,
  isExtractionAccessoryProduct,
  parseProductCodeWithAccessory,
  resolveAccessorySetForProduct,
} from "@/frontend/utils/extractionAccessories";

const DEFINITE_KIT_SKU_RE =
  /^(?:(?:SQ[A-Z]?|MQ[A-Z]?|SPS|LAK|MIC|HI|HM|HE|HK|EXS|EXM|AES|ADS|LBC|LBCR|CT|BCT|DD|MT|RC|AEP|HC|QMP|MB|PC|ACW|ATC|ADP|ART|AHQT|AMR|ASM|AVT|AMP|PIP|POP|PPP|ASFV|PEDV|KIT)[-_.]?\d|(?:DM|NLD|PLD|PL0)\d|OL-001\b)/i;

const DEFINITE_KIT_SKU_SQL_REGEX =
  "^(?:(?:SQ[A-Z]?|MQ[A-Z]?|SPS|LAK|MIC|HI|HM|HE|HK|EXS|EXM|AES|ADS|LBC|LBCR|CT|BCT|DD|MT|RC|AEP|HC|QMP|MB|PC|ACW|ATC|ADP|ART|AHQT|AMR|ASM|AVT|AMP|PIP|POP|PPP|ASFV|PEDV|KIT)[-_.]?[0-9]|(?:DM|NLD|PLD|PL0)[0-9]|OL-001($|[^A-Z0-9]))";

/**
 * Bảng đối chiếu chính thức từ Danh mục KD ABT (Ver 04/2026) giữa bộ mã thương mại Tế bào học mới (LBC-*)
 * và mã định mức BOM gốc trong sản xuất (DD-*, HI-*), dùng làm fallback khi LBC-* chưa tách BOM riêng.
 */
const ABT_LBC_LEGACY_BOM_EQUIVALENTS: Record<string, string[]> = {
  "LBC-001": ["DD-104", "DD-082"],
  "LBC-002": ["HI-016"],
  "LBC-003": ["HI-017"],
  "LBC-004": ["DD-083"],
  "LBC-005": ["DD-084"],
  "LBC-006": ["DD-092"],
  "LBC-007": ["DD-094"],
  "LBC-008": ["DD-095"],
  "LBC-009": ["DD-096"],
  "LBC-011": ["DD-102"],
  "LBC-012": ["DD-103"],
  "LBC-022": ["LBC-001", "DD-104", "DD-082"],
  "LBC-023": ["LBC-002", "HI-016"],
  "LBC-024": ["LBC-003", "HI-017"],
  "LBC-025": ["LBC-004", "DD-083"],
  "LBC-026": ["LBC-005", "DD-084"],
  "LBC-027": ["LBC-007", "DD-094"],
  "LBC-028": ["LBC-009", "DD-096"],
  "LBC-029": ["LBC-011", "DD-102"],
  "LBC-030": ["LBC-012", "DD-103"],
};

function isForecastInternalOrder(o: {
  kd_po_code?: string | null;
  kd_so_code?: string | null;
  notes?: string | null;
}): boolean {
  return (
    String(o.kd_po_code || "").toUpperCase().startsWith("FC-") ||
    String(o.kd_so_code || "").toUpperCase().startsWith("FORECAST") ||
    String(o.notes || "").toUpperCase().includes("FORECAST")
  );
}
import { kitSpecOf, kitSpecToFactorySupplyAndTube, kitSpecLabel, hasKitSpec, hasPackagingSpec } from "@/frontend/utils/packagingForm";
import { loadQcFormsConfig } from "../qms/qaOps";
import { ensureDeviceTrialInspectionSchema } from "../device/assembly";
import "./permissions";
import "../kit/permissions";
import "../oligo/orders";
import "../device/permissions";

export async function getInternalOrderCatalogOptions(tx: Tx, actor: AuthzActor) {
  await authorizeAnywhere(tx, actor, "intake.order.view");
  const departments = (
    await tx.query(
      `SELECT id, code, name, module_key
         FROM core.org_unit
        WHERE module_key IN ('KIT', 'OLIGO', 'DEVICE') AND status = 'ACTIVE'
        ORDER BY CASE module_key WHEN 'KIT' THEN 1 WHEN 'OLIGO' THEN 2 WHEN 'DEVICE' THEN 3 ELSE 9 END`
    )
  ).rows;

  const items = (
    await tx.query(
      `SELECT i.id, i.code, i.name, i.item_type, i.base_uom, i.kd_item_code,
              CASE
                WHEN EXISTS (SELECT 1 FROM kit.bom kb WHERE kb.product_item_id = i.id AND kb.status <> 'OBSOLETE')
                  OR upper(trim(i.code)) ~ '${DEFINITE_KIT_SKU_SQL_REGEX}' THEN 'KIT'
                WHEN i.item_type = 'DEVICE'
                  OR i.code LIKE 'THE-%' OR i.code LIKE 'MPS-%' OR i.code LIKE 'MBC-%' OR i.code LIKE 'EQ-%' OR i.code LIKE 'DEV-%'
                  OR EXISTS (SELECT 1 FROM device.device_model dm WHERE dm.item_id = i.id OR upper(dm.code) = upper(i.code)) THEN 'DEVICE'
                WHEN i.item_type = 'OLIGO_SERVICE'
                  OR i.code LIKE 'OLG-%' OR i.code LIKE 'OLI-%' OR i.code LIKE 'PRI-%' OR i.code LIKE 'PRB-%'
                  OR i.code LIKE 'PRIMER-%' OR i.code LIKE 'PROBE-%' THEN 'OLIGO'
                ELSE 'KIT'
              END AS domain_key
         FROM master.item i
        WHERE i.status = 'ACTIVE'
          AND (
            i.item_type IN ('FINISHED_KIT', 'DEVICE', 'OLIGO_SERVICE', 'SEMI_FINISHED')
            OR i.code LIKE 'KIT-%' OR i.code LIKE 'LBC-%' OR i.code LIKE 'DD-%'
            OR i.code LIKE 'SQH-%' OR i.code LIKE 'SDS-%' OR i.code LIKE 'SDV-%'
            OR i.code LIKE 'HI-%' OR i.code LIKE 'EXS-%' OR i.code LIKE 'EXM-%'
            OR i.code LIKE 'AMP-%' OR i.code LIKE 'PIP-%' OR i.code LIKE 'POP-%'
            OR i.code LIKE 'OLG-%' OR i.code LIKE 'OLI-%'
            OR i.code LIKE 'THE-%' OR i.code LIKE 'MPS-%' OR i.code LIKE 'MBC-%' OR i.code LIKE 'EQ-%'
            OR EXISTS (SELECT 1 FROM device.device_model dm WHERE dm.item_id = i.id OR upper(dm.code) = upper(i.code))
          )
        ORDER BY i.code ASC
        LIMIT 1500`
    )
  ).rows;

  let sales_orders: any[] = [];
  try {
    sales_orders = (
      await portalQuery(
        `SELECT id, order_code, customer_name, order_date, delivery_address, order_notes, status, items
           FROM sales_orders
          WHERE COALESCE(status, '') NOT IN ('CANCELLED', 'Cancelled')
          ORDER BY id DESC
          LIMIT 40`
      )
    ).rows;
  } catch {
    sales_orders = [];
  }

  let qc_forms_config: any = null;
  await tx.query("SAVEPOINT sp_intake_qc_forms");
  try {
    const loaded = await loadQcFormsConfig(tx);
    qc_forms_config = loaded?.qcFormsConfig ?? null;
    await tx.query("RELEASE SAVEPOINT sp_intake_qc_forms");
  } catch {
    await tx.query("ROLLBACK TO SAVEPOINT sp_intake_qc_forms").catch(() => {});
    qc_forms_config = null;
  }

  await ensureDeviceTrialInspectionSchema(tx);

  let all_issued_coas: any[] = [];
  await tx.query("SAVEPOINT sp_intake_coas");
  try {
    all_issued_coas = (
      await tx.query(
        `SELECT c.*,
                kpo.code AS order_code,
                io.code AS internal_order_code,
                io.kd_po_code,
                COALESCE(b.tccs_code, b_item.tccs_code) AS tccs_code,
                COALESCE(b.specification, b_item.specification) AS bom_specification,
                COALESCE(b.storage_condition, b_item.storage_condition) AS bom_storage_condition,
                COALESCE(b.shelf_life_months, b_item.shelf_life_months) AS shelf_life_months,
                i.storage_condition AS item_storage_condition,
                rv.display_name AS reviewer_name
           FROM kit.coa_certificate c
           LEFT JOIN kit.production_order kpo ON kpo.id = c.production_order_id
           LEFT JOIN intake.internal_order_line iol ON iol.id = kpo.internal_order_line_id
           LEFT JOIN intake.internal_order io ON io.id = iol.order_id
           LEFT JOIN inv.lot l ON l.id = c.lot_id
           LEFT JOIN master.item i ON i.id = l.item_id
           LEFT JOIN kit.bom b ON b.id = kpo.bom_id
           LEFT JOIN LATERAL (
             SELECT b2.tccs_code, b2.specification, b2.storage_condition, b2.shelf_life_months
               FROM kit.bom b2
              WHERE b2.product_item_id = l.item_id
              ORDER BY (b2.status = 'EFFECTIVE') DESC, b2.bom_version DESC
              LIMIT 1
           ) b_item ON kpo.bom_id IS NULL AND l.item_id IS NOT NULL
           LEFT JOIN qms.qc_test qt ON qt.id = c.qc_test_id
           LEFT JOIN core.user_profile rv ON rv.user_id = qt.reviewer_id
          WHERE c.superseded_by_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM kit.coa_certificate child WHERE child.amended_from_id = c.id)
          ORDER BY c.issued_at DESC
          LIMIT 150`
      )
    ).rows;
    await tx.query("RELEASE SAVEPOINT sp_intake_coas");
  } catch {
    await tx.query("ROLLBACK TO SAVEPOINT sp_intake_coas").catch(() => {});
    all_issued_coas = [];
  }

  let all_oligo_coa_orders: any[] = [];
  await tx.query("SAVEPOINT sp_intake_oligo_coas");
  try {
    all_oligo_coa_orders = (
      await tx.query(
        `SELECT o.id, o.code, o.customer_label, o.status, o.created_at,
                io.code AS internal_order_code, io.kd_po_code,
                (SELECT count(*)::int FROM oligo.oligo_sequence s WHERE s.order_id = o.id AND s.status NOT IN ('CANCELLED', 'SPLIT')) AS sequence_count,
                (SELECT count(*)::int FROM oligo.oligo_sequence s WHERE s.order_id = o.id AND s.status NOT IN ('CANCELLED', 'SPLIT') AND s.product_type IN ('PRIMER', 'PROBE')) AS primer_probe_count,
                (SELECT count(*)::int FROM oligo.oligo_sequence s WHERE s.order_id = o.id AND s.status NOT IN ('CANCELLED', 'SPLIT') AND s.product_type IN ('AMPLICON_LINEAR', 'AMPLICON_PLASMID')) AS amplicon_count
           FROM oligo.oligo_order o
           LEFT JOIN intake.internal_order io ON io.id = o.internal_order_id
          WHERE EXISTS (SELECT 1 FROM oligo.oligo_sequence s WHERE s.order_id = o.id AND s.status NOT IN ('CANCELLED', 'SPLIT'))
          ORDER BY o.created_at DESC
          LIMIT 100`
      )
    ).rows;
    await tx.query("RELEASE SAVEPOINT sp_intake_oligo_coas");
  } catch {
    await tx.query("ROLLBACK TO SAVEPOINT sp_intake_oligo_coas").catch(() => {});
    all_oligo_coa_orders = [];
  }

  let all_device_fqc_reports: any[] = [];
  await tx.query("SAVEPOINT sp_intake_device_fqc");
  try {
    all_device_fqc_reports = (
      await tx.query(
        `SELECT t.id AS test_id, t.code AS test_code, t.overall_result, t.updated_at AS reviewed_at,
                du.serial_no, dm.code AS model_code, dm.name AS model_name,
                drev.revision AS revision_code, dpo.code AS order_code,
                io.code AS internal_order_code, io.kd_po_code,
                dtr.nas_path AS trial_nas_path,
                dtr.attachment_name AS trial_attachment_name,
                dtr.attachment_data AS trial_attachment_data
           FROM qms.qc_test t
           JOIN device.device_unit du ON t.entity_type = 'DEVICE_UNIT' AND du.id = t.entity_id
           JOIN device.device_model dm ON dm.id = du.model_id
           LEFT JOIN device.model_revision drev ON drev.id = du.model_revision_id
           LEFT JOIN device.device_order dpo ON dpo.id = du.order_id
           LEFT JOIN intake.internal_order_line iol ON iol.id = dpo.internal_order_line_id
           LEFT JOIN intake.internal_order io ON io.id = iol.order_id
           LEFT JOIN LATERAL (
             SELECT br.nas_path, br.attachment_name, br.attachment_data
               FROM device.burn_in_run br
              WHERE br.unit_id = du.id
              ORDER BY br.created_at DESC
              LIMIT 1
           ) dtr ON true
          WHERE t.status = 'REVIEWED' AND t.overall_result = 'PASS'
          ORDER BY t.updated_at DESC
          LIMIT 100`
      )
    ).rows;
    await tx.query("RELEASE SAVEPOINT sp_intake_device_fqc");
  } catch {
    await tx.query("ROLLBACK TO SAVEPOINT sp_intake_device_fqc").catch(() => {});
    all_device_fqc_reports = [];
  }

  return {
    departments,
    items,
    sales_orders,
    qc_forms_config,
    all_issued_coas,
    all_oligo_coa_orders,
    all_device_fqc_reports,
  };
}

const createManualOrderSchema = z.object({
  target_module: z.enum(["KIT", "OLIGO", "DEVICE"]),
  kd_po_code: z.string().trim().optional().nullable(),
  kd_so_code: z.string().trim().optional().nullable(),
  ship_mode: z.enum(["TO_KD", "DROP_SHIP"]).default("TO_KD"),
  customer_name: z.string().trim().optional().nullable(),
  customer_address: z.string().trim().optional().nullable(),
  requested_date: z.string().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
  oligo_sequences_text: z.string().trim().optional().nullable(),
  auto_accept: z.boolean().default(true),
  lines: z
    .array(
      z.object({
        item_id: z.string().uuid(),
        qty: z.coerce.number().positive(),
        transfer_price: z.coerce.number().min(0).default(1500000),
      })
    )
    .min(1, "Cần ít nhất 1 dòng sản phẩm"),
});

export async function createInternalOrderManual(
  tx: Tx,
  actor: AuthzActor,
  input: unknown,
  options?: { trustedSystem?: boolean }
) {
  if (!(options?.trustedSystem && actor.isSystem)) {
    await authorizeAnywhere(tx, actor, "intake.order.view");
  }
  const d = parseInput(createManualOrderSchema, input);

  const unit = (
    await tx.query("SELECT id, code, name, module_key FROM core.org_unit WHERE module_key = $1 AND status = 'ACTIVE' ORDER BY created_at LIMIT 1", [
      d.target_module,
    ])
  ).rows[0];
  if (!unit) throw notFound(`Phòng sản xuất thuộc phân hệ ${d.target_module}`);

  const code = await nextNumber(tx, "INTERNAL_ORDER");
  let kdPoCode = d.kd_po_code?.trim() || `PO-KD-${d.target_module}-${code}`;
  const existingPo = (await tx.query("SELECT * FROM intake.internal_order WHERE kd_po_code = $1 LIMIT 1", [kdPoCode])).rows[0];
  if (existingPo) {
    if (existingPo.status === "CANCELLED") {
      kdPoCode = `${kdPoCode}-${code}`;
    } else {
      await tx.query("UPDATE intake.internal_order SET org_unit_id = $2 WHERE id = $1", [existingPo.id, unit.id]);
      if (d.target_module !== "OLIGO") {
        await tx.query(
          `UPDATE oligo.oligo_order oo
              SET internal_order_id = NULL,
                  status = CASE
                    WHEN oo.status NOT IN ('COMPLETED', 'DELIVERED', 'CANCELLED')
                     AND NOT EXISTS (
                       SELECT 1 FROM oligo.oligo_sequence os
                        WHERE os.order_id = oo.id AND os.status <> 'CANCELLED'
                     )
                    THEN 'CANCELLED'
                    ELSE oo.status
                  END,
                  version = oo.version + 1,
                  updated_at = now()
            WHERE oo.internal_order_id = $1`,
          [existingPo.id]
        );
      }
      return existingPo;
    }
  }
  const reqDate = d.requested_date && /^\d{4}-\d{2}-\d{2}$/.test(d.requested_date) ? d.requested_date : addDays(vnToday(), 10);
  const shipTo =
    d.ship_mode === "DROP_SHIP" || d.customer_name
      ? {
          name: d.customer_name || "Bệnh viện Đa khoa Trung ương / CDC",
          address: d.customer_address || "Hà Nội / TP.HCM",
        }
      : null;

  const kdSoCode = d.kd_so_code?.trim() || `SO-KD-${await nextNumber(tx, "INTERNAL_ORDER")}`;

  const order = (
    await tx.query(
      `INSERT INTO intake.internal_order
         (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, ship_to, kd_so_code, requested_date, committed_date, initial_committed_date, status, notes, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12, $12)
       RETURNING *`,
      [
        code,
        Math.floor(Date.now() / 1000) % 1000000,
        kdPoCode,
        unit.id,
        d.ship_mode,
        shipTo ? JSON.stringify(shipTo) : null,
        kdSoCode,
        reqDate,
        d.auto_accept ? reqDate : null,
        d.auto_accept ? "ACCEPTED" : "RECEIVED",
        d.notes || `Đơn đặt hàng nội bộ phân luồng về ${unit.name}`,
        actor.userId,
      ]
    )
  ).rows[0];

  let lineNo = 0;
  for (const l of d.lines) {
    const item = (await tx.query("SELECT id, code, name, base_uom, kd_item_code FROM master.item WHERE id = $1", [l.item_id])).rows[0];
    if (!item) throw notFound("Sản phẩm");
    const kdCode = item.kd_item_code || item.code;
    if (!item.kd_item_code) {
      await tx.query("UPDATE master.item SET kd_item_code = $2 WHERE id = $1", [item.id, kdCode]);
    }
    await tx.query(
      `INSERT INTO intake.internal_order_line
         (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty, transfer_price)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [order.id, ++lineNo, lineNo - 1, kdCode, item.name, item.base_uom, item.id, l.qty, l.transfer_price]
    );
  }

  // Nếu tạo Đơn nội bộ cho Phòng Tổng hợp Oligo, tự động khởi tạo và liên kết Đơn Oligo tương ứng
  if (d.target_module === "OLIGO") {
    const dispatchActor: AuthzActor = { ...actor, isSystem: true };
    const firstLine = (
      await tx.query("SELECT * FROM intake.internal_order_line WHERE order_id = $1 ORDER BY line_no LIMIT 1", [order.id])
    ).rows[0];
    const dueDate = reqDate >= vnToday() ? reqDate : addDays(vnToday(), 7);
    const oligoOrder = await createOligoOrder(
      tx,
      dispatchActor,
      {
        org_unit_id: unit.id,
        internal_order_id: order.id,
        customer_label: d.customer_name?.trim() || unit.name,
        due_date: dueDate,
        notes: d.notes || `Đơn Tổng hợp Oligo nội bộ (${unit.name})`,
      },
      { trustedSystem: true }
    );
    const prefix = firstLine?.kd_item_code || "OLI-SET";
    const userSeqs = d.oligo_sequences_text?.trim();
    if (userSeqs) {
      await addSequences(
        tx,
        dispatchActor,
        oligoOrder.id,
        {
          text: userSeqs,
          defaults: {
            scale_code: "200NMOL",
            purification: "OPC",
            format: "LYOPHILIZED",
            target_pathogen: firstLine?.kd_item_name || prefix,
          },
        },
        { trustedSystem: true }
      );
    }
  }

  // Nếu tạo Đơn nội bộ cho Phòng Kỹ thuật – Thiết bị (DEVICE), đảm bảo liên kết Model & BOM cho PO Sản xuất (Tab 3: po_mrp)
  if (d.target_module === "DEVICE") {
    const linesRows = (
      await tx.query(
        `SELECT l.*, i.code AS item_code, i.name AS item_name
           FROM intake.internal_order_line l
           LEFT JOIN master.item i ON i.id = l.item_id
          WHERE l.order_id = $1 ORDER BY l.line_no`,
        [order.id]
      )
    ).rows;
    for (const ln of linesRows) {
      await ensureDeviceModelForPoLine(tx, actor, order, ln);
    }
  }

  await writeAudit(tx, actor, {
    entityType: "internal_order",
    entityId: order.id,
    action: "create_manual_internal_order",
    changes: { code: [null, order.code], department: [null, unit.name], lines: [null, d.lines.length] },
  });

  return order;
}

/**
 * Đảm bảo dòng sản phẩm trong Đơn nội bộ của Phòng Kỹ thuật – Công nghệ (`DEVICE`)
 * được liên kết với `device.device_model` và có phiên bản BOM/DMR (`current_revision_id`)
 * để đồng bộ sang **Đơn PO Sản Xuất & Nổ BOM MRP (Tab 3: po_mrp)**.
 */
export async function ensureDeviceModelForPoLine(
  tx: Tx,
  actor: AuthzActor,
  order: { id: string; org_unit_id: string },
  line: { id: string; item_id: string | null; item_code?: string | null; item_name?: string | null; kd_item_code: string; kd_item_name?: string | null }
) {
  let model = (
    await tx.query(
      `SELECT dm.*, mr.revision
         FROM device.device_model dm
         LEFT JOIN device.model_revision mr ON mr.id = dm.current_revision_id
        WHERE ($1::uuid IS NOT NULL AND dm.item_id = $1)
           OR upper(dm.code) = upper($2)
           OR ($3::text IS NOT NULL AND upper(dm.code) = upper($3))
        ORDER BY (dm.current_revision_id IS NOT NULL) DESC, dm.created_at ASC
        LIMIT 1`,
      [line.item_id, line.kd_item_code, line.item_code ?? null]
    )
  ).rows[0];

  if (!model) {
    // Tìm model thương mại có sẵn BOM để làm mẫu định mức chuẩn nếu mã máy mới chưa có model
    const templateModel = (
      await tx.query(
        `SELECT dm.*, mr.revision, mr.firmware_version
           FROM device.device_model dm
           JOIN device.model_revision mr ON mr.id = dm.current_revision_id
          WHERE dm.current_revision_id IS NOT NULL
          ORDER BY dm.created_at ASC LIMIT 1`
      )
    ).rows[0];

    const modelCode = (line.item_code || line.kd_item_code || "ABT-DEV-NEW").trim().toUpperCase();
    const modelName = line.item_name || line.kd_item_name || `Thiết bị ${modelCode}`;
    const createdModel = (
      await tx.query(
        `INSERT INTO device.device_model
           (code, name, org_unit_id, item_id, category, warranty_months, required_burn_in_hours, status, description, created_by, updated_by)
         VALUES ($1, $2, $3, $4, 'EXTRACTOR', 24, 48, 'COMMERCIAL', $5, $6, $6)
         ON CONFLICT (code) DO UPDATE SET item_id = COALESCE(device.device_model.item_id, EXCLUDED.item_id)
         RETURNING *`,
        [modelCode, modelName, order.org_unit_id, line.item_id, `Model thiết bị đồng bộ từ PO ${modelCode}`, actor.userId]
      )
    ).rows[0];

    let revId = createdModel.current_revision_id;
    let revCode = "A";
    if (!revId) {
      const createdRev = (
        await tx.query(
          `INSERT INTO device.model_revision
             (model_id, revision, firmware_version, dmr_summary, effectivity_type, status, released_by, released_at, created_by, updated_by)
           VALUES ($1, 'A', 'v1.0.0', $2, 'IMMEDIATE', 'RELEASED', $3, now(), $3, $3)
           RETURNING id, revision`,
          [createdModel.id, `DMR chuẩn cho ${modelName}`, actor.userId]
        )
      ).rows[0];
      revId = createdRev.id;
      revCode = createdRev.revision;

      if (templateModel?.current_revision_id) {
        await tx.query(
          `INSERT INTO device.model_bom_line
             (revision_id, line_no, station_code, component_item_id, qty_per_unit, uom, source_type, is_critical, requires_serial, tracking_type, drawing_code, notes, created_by, updated_by)
           SELECT $1, line_no, station_code, component_item_id, qty_per_unit, uom, source_type, is_critical, requires_serial, tracking_type, drawing_code, notes, $2, $2
             FROM device.model_bom_line WHERE revision_id = $3 ORDER BY line_no`,
          [revId, actor.userId, templateModel.current_revision_id]
        );
      }
      await tx.query("UPDATE device.device_model SET current_revision_id = $2 WHERE id = $1", [createdModel.id, revId]);
    }
    model = { ...createdModel, current_revision_id: revId, revision: revCode };
  } else if (line.item_id && !model.item_id) {
    await tx.query("UPDATE device.device_model SET item_id = $2 WHERE id = $1", [model.id, line.item_id]);
  } else if (!line.item_id && model.item_id) {
    await tx.query("UPDATE intake.internal_order_line SET item_id = $2 WHERE id = $1", [line.id, model.item_id]);
  }

  return model;
}

const dispatchLineSchema = z.object({
  order_id: z.string().uuid(),
  line_id: z.string().uuid(),
  qty: z.coerce.number().positive().optional(),
  oligo_sequences_text: z.string().optional().nullable(),
  force_new: z.boolean().optional(),
});

/**
 * 1-Click Dispatch from an Internal Order Line to the Producing Department's Execution Engine:
 * - `KIT`: Creates (or activates existing) `kit.production_order` linked via `internal_order_line_id`.
 * - `OLIGO`: Creates (or activates existing) `oligo.oligo_order` + standard Primer/Probe sequences linked via `internal_order_id`.
 * - `DEVICE`: Creates (or activates existing) `device.device_order` (WO) + Serial Units linked via `internal_order_line_id`.
 */
export async function dispatchInternalOrderLineToProduction(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhere(tx, actor, "intake.order.view");
  await ensureInternalOrderLineKitSpecColumns(tx);
  const d = parseInput(dispatchLineSchema, input);
  const dispatchActor: AuthzActor = actor;

  let order = (
    await tx.query(
      `SELECT o.*, u.code AS org_unit_code, u.name AS org_unit_name, u.module_key
         FROM intake.internal_order o
         JOIN core.org_unit u ON u.id = o.org_unit_id
        WHERE o.id = $1 FOR UPDATE OF o`,
      [d.order_id]
    )
  ).rows[0];
  if (!order) throw notFound("Đơn nội bộ");

  if (isForecastInternalOrder(order)) {
    throw invalid(
      "Phiếu Forecast Quý chỉ dùng để dự trù nguyên vật liệu (MRP / PR), không được phát lệnh sản xuất. Khi có nhu cầu thực tế, vui lòng tạo Đơn Nội Bộ mới."
    );
  }

  const line = (
    await tx.query(
      `SELECT l.*, i.code AS item_code, i.name AS item_name, i.base_uom
         FROM intake.internal_order_line l
         LEFT JOIN master.item i ON i.id = l.item_id
        WHERE l.id = $1 AND l.order_id = $2`,
      [d.line_id, order.id]
    )
  ).rows[0];
  if (!line) throw notFound("Dòng sản phẩm trong đơn nội bộ");

  // Auto-accept if still RECEIVED
  if (order.status === "RECEIVED") {
    const commitDate = order.requested_date && String(order.requested_date).slice(0, 10) >= vnToday()
      ? String(order.requested_date).slice(0, 10)
      : addDays(vnToday(), 7);
    await tx.query(
      "UPDATE intake.internal_order SET status = 'ACCEPTED', committed_date = $2, initial_committed_date = $2, version = version + 1 WHERE id = $1",
      [order.id, commitDate]
    );
    order.status = "ACCEPTED";
    order.committed_date = commitDate;
    order.version += 1;
  }

  const qtyToProduce = d.qty ?? Math.max(1, Number(line.qty) - Number(line.qty_delivered));
  const moduleKey = String(order.module_key);

  if (moduleKey === "KIT") {
    const existingKit = !d.force_new
      ? (
          await tx.query(
            "SELECT id, code, status FROM kit.production_order WHERE internal_order_line_id = $1 AND status != 'CANCELLED' ORDER BY created_at DESC LIMIT 1",
            [line.id]
          )
        ).rows[0]
      : null;

    if (existingKit) {
      if (order.status === "ACCEPTED") {
        await runTransition(tx, orderMachine, SYSTEM_ACTOR, { id: order.id, action: "start_production", expectedVersion: order.version }, { trusted: true });
      }
      return {
        domain: "KIT",
        order_code: existingKit.code,
        order_id: existingKit.id,
        target_tab: "factory-kit",
        already_existed: true,
        message: `Đã kích hoạt & chuyển tiếp sang Lệnh Sản Xuất Kit ${existingKit.code} (${qtyToProduce} ${line.base_uom}).`,
      };
    }

    if (!line.item_id) throw invalid("Dòng đơn nội bộ chưa gắn với Mã vật tư nhà máy.");
    const kitWh = (
      await tx.query("SELECT id FROM master.warehouse WHERE owner_org_unit_id = $1 AND status = 'ACTIVE' ORDER BY code LIMIT 1", [
        order.org_unit_id,
      ])
    ).rows[0];
    if (!kitWh) throw invalid("Phòng Sản xuất Kit chưa có kho nhánh KHO-KIT.");

    // Giải mã quy cách Kit PCR (Chia sẵn/Không chia sẵn, Sẵn IC/Không sẵn IC, Loại Tube PCR) từ dòng Đơn nội bộ / PO
    const ks = kitSpecOf({
      supply_form: line.supply_form,
      tube_code: line.tube_code,
      accessory_set: line.accessory_set,
      specification: `${line.specification ?? ""} ${line.kd_item_name ?? ""}`,
      notes: `${line.line_notes ?? ""} ${order.notes ?? ""}`,
    });
    const mappedSpec = kitSpecToFactorySupplyAndTube(ks);
    const resolvedSupplyForm = mappedSpec.supply_form ?? line.supply_form ?? "NO_SPLIT_NO_IC";
    const resolvedTubeCode = mappedSpec.tube_code ?? line.tube_code ?? null;
    const resolvedVariantCode = mappedSpec.variant_code ?? "BASE";
    const isAliquoted = resolvedSupplyForm === "SPLIT_NO_IC" || resolvedSupplyForm === "SPLIT_WITH_IC";

    // Check if product has an EFFECTIVE BOM (prefer matching variant_code or supply_form, fallback to BASE) & Routing
    let effBom = (
      await tx.query(
        `SELECT id FROM kit.bom
          WHERE product_item_id = $1 AND status = 'EFFECTIVE'
          ORDER BY
            CASE
              WHEN coalesce(variant_code, 'BASE') = $2 THEN 0
              WHEN supply_form = $3 THEN 1
              WHEN coalesce(variant_code, 'BASE') = 'BASE' THEN 2
              ELSE 3
            END,
            bom_version DESC
          LIMIT 1`,
        [line.item_id, resolvedVariantCode, resolvedSupplyForm]
      )
    ).rows[0];
    let effRt = (
      await tx.query("SELECT id FROM kit.routing WHERE product_item_id = $1 AND status = 'EFFECTIVE' LIMIT 1", [line.item_id])
    ).rows[0];

    if (!effBom || !effRt) {
      throw invalid(
        `Sản phẩm ${line.item_code || line.kd_item_code} chưa có ${!effBom ? "Định mức BOM" : ""}${!effBom && !effRt ? " và " : ""}${!effRt ? "Quy trình Routing" : ""} ở trạng thái HIỆU LỰC (EFFECTIVE). Không tự nhân bản từ sản phẩm khác — vui lòng thiết lập và phê duyệt hiệu lực trước khi phát hành lệnh.`,
        undefined,
        !effBom ? "MISSING_EFFECTIVE_BOM" : "MISSING_EFFECTIVE_ROUTING"
      );
    }

    const accessorySet = ks.accessorySet ? findAccessorySet(ks.accessorySet) : null;
    const accessoryNote = accessorySet
      ? ` [Mã phụ ${accessorySet.variant}: ${accessorySet.items.map((i) => i.code).join(" + ")}]`
      : isExtractionAccessoryProduct(line.item_code || line.kd_item_code)
        ? " [Chưa chọn mã phụ trên SO — không cấp kèm vật tư phụ]"
        : "";
    const specSummaryNote = (hasPackagingSpec(ks) ? ` [Dạng: ${kitSpecLabel(ks)}]` : "") + accessoryNote;
    const kitOrder = await createProductionOrder(tx, dispatchActor, {
      org_unit_id: order.org_unit_id,
      product_item_id: line.item_id,
      bom_id: effBom?.id ?? null,
      routing_id: effRt?.id ?? null,
      warehouse_id: kitWh.id,
      planned_qty: qtyToProduce,
      supply_form: resolvedSupplyForm,
      tube_code: resolvedTubeCode,
      accessory_set: accessorySet?.key ?? null,
      order_mode: isAliquoted ? "ALIQUOTED" : "STANDARD",
      is_aliquoted: isAliquoted,
      priority: "HIGH",
      internal_order_line_id: line.id,
      notes: `Sản xuất theo Đơn nội bộ ${order.code} (PO ${order.kd_po_code})${specSummaryNote}`,
    });

    if (order.status === "ACCEPTED") {
      await runTransition(tx, orderMachine, SYSTEM_ACTOR, { id: order.id, action: "start_production", expectedVersion: order.version }, { trusted: true });
    }

    return {
      domain: "KIT",
      order_code: kitOrder.code,
      order_id: kitOrder.id,
      target_tab: "factory-kit",
      message: `Đã phát hành Lệnh Sản Xuất Kit ${kitOrder.code} cho Phòng Sản xuất Kit (${qtyToProduce} ${line.base_uom}).`,
    };
  }

  if (moduleKey === "OLIGO") {
    const existingOligo = !d.force_new
      ? (
          await tx.query(
            "SELECT id, code, status FROM oligo.oligo_order WHERE internal_order_id = $1 AND status != 'CANCELLED' ORDER BY created_at DESC LIMIT 1",
            [order.id]
          )
        ).rows[0]
      : null;

    const userSeqText = d.oligo_sequences_text?.trim() || "";

    if (existingOligo) {
      const seqCount = Number(
        (await tx.query("SELECT count(*)::int AS c FROM oligo.oligo_sequence WHERE order_id = $1 AND status != 'CANCELLED'", [existingOligo.id])).rows[0]?.c || 0
      );
      if (seqCount === 0 && userSeqText) {
        await addSequences(tx, dispatchActor, existingOligo.id, {
          text: userSeqText,
          defaults: {
            scale_code: "200NMOL",
            purification: "OPC",
            format: "LYOPHILIZED",
            target_pathogen: line.kd_item_name || line.kd_item_code,
          },
        });
      }
      if (order.status === "ACCEPTED") {
        await runTransition(tx, orderMachine, SYSTEM_ACTOR, { id: order.id, action: "start_production", expectedVersion: order.version }, { trusted: true });
      }
      return {
        domain: "OLIGO",
        order_code: existingOligo.code,
        order_id: existingOligo.id,
        target_tab: "factory-oligo",
        already_existed: true,
        message: `Đã kích hoạt & chuyển tiếp sang Đơn Tổng Hợp Oligo ${existingOligo.code} tại Phòng Tổng hợp Oligo.`,
      };
    }

    const dueDate = order.committed_date ? String(order.committed_date).slice(0, 10) : addDays(vnToday(), 7);
    const shipToLabel = order.ship_to?.name ? String(order.ship_to.name).trim() : "";
    const oligoOrder = await createOligoOrder(tx, dispatchActor, {
      org_unit_id: order.org_unit_id,
      internal_order_id: order.id,
      customer_label: shipToLabel || order.unit_name || "Phòng Tổng hợp Oligo",
      due_date: dueDate >= vnToday() ? dueDate : addDays(vnToday(), 5),
      notes: order.notes || `Tổng hợp Oligo theo Đơn nội bộ ${order.code} (${qtyToProduce} ${line.kd_unit || "Ống"})`,
    });

    if (userSeqText) {
      await addSequences(tx, dispatchActor, oligoOrder.id, {
        text: userSeqText,
        defaults: {
          scale_code: "200NMOL",
          purification: "OPC",
          format: "LYOPHILIZED",
          target_pathogen: line.kd_item_name || line.kd_item_code,
        },
      });
    }

    if (order.status === "ACCEPTED") {
      await runTransition(tx, orderMachine, SYSTEM_ACTOR, { id: order.id, action: "start_production", expectedVersion: order.version }, { trusted: true });
    }

    return {
      domain: "OLIGO",
      order_code: oligoOrder.code,
      order_id: oligoOrder.id,
      target_tab: "factory-oligo",
      message: userSeqText
        ? `Đã phát hành Đơn Tổng Hợp Oligo ${oligoOrder.code} (kèm bộ chuỗi Primer/Probe từ đơn) cho Phòng Tổng hợp Oligo.`
        : `Đã phát hành Đơn Tổng Hợp Oligo ${oligoOrder.code} (chờ nhập/import trình tự Primer/Probe) cho Phòng Tổng hợp Oligo.`,
    };
  }

  if (moduleKey === "DEVICE") {
    const model = await ensureDeviceModelForPoLine(tx, dispatchActor, order, line);

    const bomCountRow = model?.current_revision_id
      ? (
          await tx.query(
            "SELECT count(*)::int AS cnt FROM device.model_bom_line WHERE revision_id = $1",
            [model.current_revision_id]
          )
        ).rows[0]
      : { cnt: 0 };

    return {
      domain: "DEVICE",
      order_code: order.kd_po_code || order.code,
      order_id: order.id,
      target_tab: "factory-device",
      target_subtab: "po_mrp",
      already_existed: !d.force_new,
      message: `Đã đồng bộ Đơn nội bộ ${order.code} với Đơn PO Sản Xuất Thiết Bị ${order.kd_po_code} tại Phòng Kỹ thuật – Công nghệ (Tab 3: Đơn PO & Tách PR/Gia công — Model ${model.code} Rev ${model.revision || "A"} · ${bomCountRow?.cnt ?? 0} dòng BOM). Tại đây kỹ sư thực hiện nổ BOM (MRP), tách PR mua hàng / đơn gia công ngoài trước khi phát Lệnh lắp ráp WO.`,
    };
  }

  throw invalid(`Phân hệ ${moduleKey} chưa hỗ trợ phát lệnh sản xuất tự động.`);
}

const addOligoSequencesSchema = z.object({
  order_id: z.string().uuid(),
  sequences_text: z.string().trim().min(3, "Vui lòng nhập ít nhất 1 trình tự Primer/Probe (5'→3')"),
  scale_code: z.enum(["25NMOL", "50NMOL", "100NMOL", "200NMOL", "250NMOL", "500NMOL", "1000NMOL"]).default("200NMOL"),
  purification: z.enum(["DESALT", "OPC", "HPLC", "PAGE", "PCR_GEL", "PLASMID_DESALT"]).default("OPC"),
  format: z.enum(["LYOPHILIZED", "LIQUID_100UM", "LIQUID_10UM"]).default("LYOPHILIZED"),
});

/**
 * Thêm trực tiếp danh sách trình tự Primer / Probe / Amplicon (5'→3') vào Đơn Tổng Hợp Oligo
 * đang liên kết với Đơn hàng nội bộ (`intake.internal_order`).
 */
export async function addOligoSequencesToInternalOrder(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhere(tx, actor, "intake.order.view");
  const d = parseInput(addOligoSequencesSchema, input);
  const dispatchActor: AuthzActor = actor;

  const order = (
    await tx.query(
      `SELECT o.*, u.module_key
         FROM intake.internal_order o
         JOIN core.org_unit u ON u.id = o.org_unit_id
        WHERE o.id = $1`,
      [d.order_id]
    )
  ).rows[0];
  if (!order) throw notFound("Đơn nội bộ");
  if (order.module_key !== "OLIGO") {
    throw invalid("Đơn nội bộ này không thuộc Phòng Tổng hợp Oligo nên không thể liên kết hoặc thêm trình tự Oligo.");
  }

  if (isForecastInternalOrder(order)) {
    throw invalid(
      "Phiếu Forecast Quý chỉ dùng để dự trù nguyên vật liệu (MRP / PR), không được phát lệnh sản xuất. Khi có nhu cầu thực tế, vui lòng tạo Đơn Nội Bộ mới."
    );
  }

  let oligoOrder = (
    await tx.query(
      "SELECT * FROM oligo.oligo_order WHERE internal_order_id = $1 AND status != 'CANCELLED' ORDER BY created_at DESC LIMIT 1",
      [order.id]
    )
  ).rows[0];

  const firstLine = (
    await tx.query("SELECT * FROM intake.internal_order_line WHERE order_id = $1 ORDER BY line_no LIMIT 1", [order.id])
  ).rows[0];

  if (!oligoOrder) {
    const dueDate = order.committed_date ? String(order.committed_date).slice(0, 10) : addDays(vnToday(), 7);
    const shipToLabel = order.ship_to?.name ? String(order.ship_to.name).trim() : "";
    oligoOrder = await createOligoOrder(tx, dispatchActor, {
      org_unit_id: order.org_unit_id,
      internal_order_id: order.id,
      customer_label: shipToLabel || "Phòng Tổng hợp Oligo",
      due_date: dueDate >= vnToday() ? dueDate : addDays(vnToday(), 5),
      notes: order.notes || `Đơn Tổng hợp Oligo liên kết từ Đơn nội bộ ${order.code}`,
    });
  }

  const inserted = await addSequences(tx, dispatchActor, oligoOrder.id, {
    text: d.sequences_text,
    defaults: {
      scale_code: d.scale_code,
      purification: d.purification,
      format: d.format,
      target_pathogen: firstLine?.kd_item_name || firstLine?.kd_item_code || order.kd_po_code,
    },
  });

  return {
    oligo_order_id: oligoOrder.id,
    oligo_order_code: oligoOrder.code,
    added_count: inserted.added,
    message: `Đã thêm ${inserted.added} trình tự Primer/Probe vào đơn ${oligoOrder.code}.`,
  };
}

export interface KdSyncItemInput {
  product_code?: string;
  product_name?: string;
  unit?: string;
  quantity?: number | string;
  unit_price?: number | string;
  specification?: string;
  category?: string;
  accessory_set?: string | null;
  notes?: string;
  oligo_sequences_text?: string;
}

export interface SyncKdOrderToInternalInput {
  kd_po_code: string;
  kd_so_code?: string | null;
  customer_name?: string | null;
  customer_address?: string | null;
  requested_date?: string | null;
  notes?: string | null;
  ship_mode?: "TO_KD" | "DROP_SHIP";
  items: KdSyncItemInput[];
  oligo_sequences_text?: string | null;
}

export function classifyKdItemDomain(code: string, name: string, category: string, spec: string): "KIT" | "OLIGO" | "DEVICE" {
  const c = code.trim().toUpperCase();
  // Ưu tiên tuyệt đối tiền tố mã sản phẩm thuộc Phòng Sản xuất Kit (VD: LBC-013/014 Centrifuge Kit, PIP-* Primer Pack, POP-* Probe Pack, OL-001 OligoX Kit, AHQT-* Centrifuge Tube...)
  if (DEFINITE_KIT_SKU_RE.test(c)) {
    return "KIT";
  }
  const text = `${code} ${name} ${category} ${spec}`.toUpperCase();
  if (
    c.startsWith("OLG-") ||
    c.startsWith("OLI-") ||
    c.startsWith("PRI-") ||
    c.startsWith("PRB-") ||
    c.startsWith("PRIMER") ||
    c.startsWith("PROBE") ||
    /-(?:PRIMER|MGB|BHQ)\./i.test(c) ||
    /^(?:NH2|INOSINE|BIOTIN|PHOS|THIOL|LINEARDNA|CIRCLEDNA|PLASMID)\b/i.test(c) ||
    text.includes("OLIGO") ||
    text.includes("PRIMER") ||
    text.includes("PROBE") ||
    text.includes("TAQMAN") ||
    text.includes("MỒI") ||
    text.includes("ĐẦU DÒ")
  ) {
    return "OLIGO";
  }
  if (
    c.startsWith("DEV-") ||
    c.startsWith("THE-") ||
    c.startsWith("MPS-") ||
    c.startsWith("MBC-") ||
    c.startsWith("EQ-") ||
    c.startsWith("ABT-EXTR") ||
    c.startsWith("ABT-PCR") ||
    c.startsWith("MÁY") ||
    c.startsWith("MAY-") ||
    /^(?:EZ\d|STERI|PCR[\s-]W|PCR-V|BSC-|AF-\d|RDB-|IMS-|ICP-|IPS-|DPIS|ISA2-|PGS-|LCM-|FQS-|POC-)/i.test(c) ||
    text.includes("MÁY TÁCH CHIẾT") ||
    text.includes("THIẾT BỊ") ||
    text.includes("THERMAL CYCLER") ||
    text.includes("EXTRACTOR") ||
    text.includes("CENTRIFUGE") ||
    text.includes("LINH KIỆN KỸ THUẬT") ||
    text.includes("NỘI THẤT PTN")
  ) {
    return "DEVICE";
  }
  return "KIT";
}

function extractOligoSequencesFromItemText(text: string): string {
  if (!text) return "";
  const lines = text
    .split(/\r?\n|\|/)
    .map((s) => s.trim())
    .filter(Boolean);
  const validSeqLines: string[] = [];
  for (const ln of lines) {
    // Check if line looks like "Name; ATCG..." or "Name: ATCG..." or contains >= 12 nt of ACGTU
    const parts = ln.split(/[;,\t:]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const seqCandidate = parts[1].replace(/\[[^\]]+\]/g, "").replace(/[^ACGTRYMKSWHBVDNUacgtrymkswhbvdnu]/g, "");
      if (seqCandidate.length >= 10) {
        validSeqLines.push(`${parts[0]}; ${parts[1]}; ${parts[2] || "200NMOL"}; ${parts[3] || "OPC"}; ${parts[4] || "LYOPHILIZED"}`);
      }
    }
  }
  return validSeqLines.join("\n");
}

/**
 * Tự động đồng bộ Đơn đặt hàng (PO / PR Đặt Hãng / SO) từ Tab Kinh doanh / Cung ứng
 * sang **Đơn Hàng Nội Bộ (`intake.internal_order`)** phân luồng về đúng Phòng Sản Xuất (`KIT`, `OLIGO`, `DEVICE`).
 */
export async function syncKdOrderOrPoToInternalOrder(tx: Tx, input: SyncKdOrderToInternalInput) {
  await ensureInternalOrderLineKitSpecColumns(tx);
  const rawItems = Array.isArray(input.items) ? input.items : [];
  const validItems = rawItems.filter((it) => {
    const code = String(it?.product_code || "").trim();
    const qty = Number(it?.quantity) || 0;
    return code.length > 0 && qty > 0;
  });
  if (validItems.length === 0) return [];

  const basePoCode = String(input.kd_po_code || "").trim();
  if (!basePoCode) return [];

  const isForecastSync = isForecastInternalOrder({
    kd_po_code: basePoCode,
    kd_so_code: input.kd_so_code,
    notes: input.notes,
  });

  const grouped: Record<
    "KIT" | "OLIGO" | "DEVICE",
    Array<{ item: any; raw: KdSyncItemInput; qty: number; price: number; unit: string; accessorySetKey: string | null }>
  > = {
    KIT: [],
    OLIGO: [],
    DEVICE: [],
  };

  for (const raw of validItems) {
    const parsedAcc = parseProductCodeWithAccessory(raw.product_code, raw.accessory_set);
    const code = parsedAcc.baseCode || String(raw.product_code || "").trim();
    const accessorySetKey = parsedAcc.accessorySet?.key ?? null;
    const name = String(raw.product_name || code).trim();
    const rawUnit = String(raw.unit || "").trim();
    const qty = Math.max(1, Number(raw.quantity) || 1);
    const price = Math.max(0, Number(raw.unit_price) || 1500000);
    const spec = String(raw.specification || "").trim();
    const cat = String(raw.category || "").trim();

    let masterItem = (
      await tx.query(
        `SELECT i.*,
                CASE
                  WHEN EXISTS (SELECT 1 FROM kit.bom kb WHERE kb.product_item_id = i.id AND kb.status <> 'OBSOLETE')
                    OR upper(trim(i.code)) ~ '${DEFINITE_KIT_SKU_SQL_REGEX}' THEN 'KIT'
                  WHEN i.item_type = 'DEVICE' OR EXISTS (SELECT 1 FROM device.device_model dm WHERE dm.item_id = i.id OR upper(dm.code) = upper(i.code)) THEN 'DEVICE'
                  WHEN i.item_type = 'OLIGO_SERVICE' OR i.code LIKE 'OLI-%' OR i.code LIKE 'PRIMER-%' OR i.code LIKE 'PROBE-%' THEN 'OLIGO'
                  ELSE 'KIT'
                END AS domain_key
           FROM master.item i
          WHERE upper(i.code) = upper($1) OR upper(COALESCE(i.kd_item_code, '')) = upper($1)
          LIMIT 1`,
        [code]
      )
    ).rows[0];

    const domain = (masterItem?.domain_key as "KIT" | "OLIGO" | "DEVICE") || classifyKdItemDomain(code, name, cat, spec);
    const isGenericBoxUnit = (u: string) => /^(hộp|hop|box|pcs)$/i.test(u.trim());
    const defaultDomainUnit =
      domain === "DEVICE"
        ? "Máy"
        : domain === "OLIGO"
          ? "Ống"
          : code.toUpperCase().startsWith("DD-")
            ? "Chai"
            : "Hộp";
    const resolvedUnit =
      domain === "DEVICE" && (!rawUnit || isGenericBoxUnit(rawUnit))
        ? "Máy"
        : rawUnit || (masterItem?.base_uom && !(domain === "DEVICE" && isGenericBoxUnit(String(masterItem.base_uom))) ? String(masterItem.base_uom) : defaultDomainUnit);

    if (!masterItem) {
      const itemType = domain === "DEVICE" ? "DEVICE" : domain === "OLIGO" ? "OLIGO_SERVICE" : "FINISHED_KIT";
      masterItem = (
        await tx.query(
          `INSERT INTO master.item (code, name, item_type, base_uom, kd_item_code, status, spec_summary)
           VALUES ($1, $2, $3, $4, $1, 'ACTIVE', $5)
           ON CONFLICT (code) DO UPDATE SET kd_item_code = COALESCE(master.item.kd_item_code, EXCLUDED.kd_item_code)
           RETURNING *`,
          [code, name, itemType, domain === "OLIGO" ? "tube" : domain === "DEVICE" ? "Máy" : resolvedUnit, spec || null]
        )
      ).rows[0];
    }

    grouped[domain].push({ item: masterItem, raw, qty, price, unit: resolvedUnit, accessorySetKey });
  }

  const activeDomains = (["KIT", "OLIGO", "DEVICE"] as const).filter((k) => grouped[k].length > 0);
  const createdOrders: any[] = [];

  for (const domain of activeDomains) {
    const unit = (
      await tx.query("SELECT id, code, name, module_key FROM core.org_unit WHERE module_key = $1 AND status = 'ACTIVE' ORDER BY created_at LIMIT 1", [
        domain,
      ])
    ).rows[0];
    if (!unit) continue;

    const kdPoCodeForDomain = activeDomains.length === 1 ? basePoCode : `${basePoCode}-${domain}`;
    const reqDate =
      input.requested_date && /^\d{4}-\d{2}-\d{2}$/.test(String(input.requested_date).slice(0, 10))
        ? String(input.requested_date).slice(0, 10)
        : addDays(vnToday(), 7);

    const shipTo = input.customer_name
      ? {
          name: input.customer_name,
          address: input.customer_address || "Giao theo đơn Kinh doanh",
        }
      : null;

    let order = (
      await tx.query("SELECT * FROM intake.internal_order WHERE kd_po_code = $1 LIMIT 1", [kdPoCodeForDomain])
    ).rows[0];

    if (!order) {
      const internalCode = await nextNumber(tx, "INTERNAL_ORDER");
      const autoCommitDate = isForecastSync ? reqDate : null;
      const initialStatus = isForecastSync ? "ACCEPTED" : "RECEIVED";
      order = (
        await tx.query(
          `INSERT INTO intake.internal_order
             (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, ship_to, kd_so_code, requested_date, committed_date, initial_committed_date, status, notes, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12, $12)
           RETURNING *`,
          [
            internalCode,
            Math.floor(Date.now() / 1000) % 1000000,
            kdPoCodeForDomain,
            unit.id,
            input.ship_mode || (input.customer_name ? "DROP_SHIP" : "TO_KD"),
            shipTo ? JSON.stringify(shipTo) : null,
            input.kd_so_code || basePoCode,
            reqDate,
            autoCommitDate,
            initialStatus,
            input.notes || `Đồng bộ tự động từ Đơn đặt hàng Kinh doanh ${basePoCode}`,
            SYSTEM_ACTOR.userId,
          ]
        )
      ).rows[0];

      let lineNo = 0;
      for (const entry of grouped[domain]) {
        const kdCode = entry.item.kd_item_code || entry.item.code;
        await tx.query(
          `INSERT INTO intake.internal_order_line
             (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty, transfer_price, specification, line_notes, accessory_set)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            order.id,
            ++lineNo,
            lineNo - 1,
            kdCode,
            entry.raw.product_name || entry.item.name,
            entry.unit || entry.item.base_uom,
            entry.item.id,
            entry.qty,
            entry.price,
            entry.raw.specification ? String(entry.raw.specification).trim() : null,
            entry.raw.notes ? String(entry.raw.notes).trim() : null,
            entry.accessorySetKey,
          ]
        );
      }
    }

    if (domain === "OLIGO" && !isForecastSync) {
      const existingOligo = (
        await tx.query("SELECT id FROM oligo.oligo_order WHERE internal_order_id = $1 AND status != 'CANCELLED' LIMIT 1", [order.id])
      ).rows[0];
      if (!existingOligo) {
        const firstEntry = grouped.OLIGO[0];
        const prefix = firstEntry?.item?.code || "OLI-SET";
        const extractedSeqs = [
          input.oligo_sequences_text || "",
          ...grouped.OLIGO.map((g) =>
            extractOligoSequencesFromItemText(
              [g.raw.oligo_sequences_text, g.raw.specification, g.raw.notes, input.notes].filter(Boolean).join("\n")
            )
          ),
        ]
          .filter(Boolean)
          .join("\n")
          .trim();

        const seqText = extractedSeqs;

        const oligoOrder = await createOligoOrder(tx, SYSTEM_ACTOR, {
          org_unit_id: unit.id,
          internal_order_id: order.id,
          customer_label: input.customer_name || `${kdPoCodeForDomain} — ${firstEntry?.raw?.product_name || prefix}`,
          due_date: reqDate >= vnToday() ? reqDate : addDays(vnToday(), 7),
          notes: input.notes || `Đơn Tổng hợp Oligo đồng bộ tự động từ ${basePoCode}`,
        });
        if (seqText) {
          await addSequences(tx, SYSTEM_ACTOR, oligoOrder.id, {
            text: seqText,
            defaults: {
              scale_code: "200NMOL",
              purification: "OPC",
              format: "LYOPHILIZED",
              target_pathogen: firstEntry?.raw?.product_name || prefix,
            },
          });
        }
      }
    }

    if (domain === "DEVICE") {
      const linesRows = (
        await tx.query(
          `SELECT l.*, i.code AS item_code, i.name AS item_name
             FROM intake.internal_order_line l
             LEFT JOIN master.item i ON i.id = l.item_id
            WHERE l.order_id = $1 ORDER BY l.line_no`,
          [order.id]
        )
      ).rows;
      for (const ln of linesRows) {
        await ensureDeviceModelForPoLine(tx, SYSTEM_ACTOR, order, ln);
      }
    }

    createdOrders.push({
      ...order,
      module_key: domain,
      org_unit_code: unit.code,
      org_unit_name: unit.name,
      routed_items: grouped[domain].map((g) => ({
        product_code: g.item.kd_item_code || g.item.code,
        product_name: g.raw.product_name || g.item.name,
        unit: g.raw.unit || g.item.base_uom,
        quantity: g.qty,
      })),
    });
  }

  return createdOrders;
}

const createForecastSchema = z.object({
  // Bắt buộc ấn định Forecast thuộc quý nào: lưu vào intake.internal_order.forecast_year / forecast_quarter
  forecast_year: z.coerce
    .number({ invalid_type_error: "Chọn năm của Forecast" })
    .int()
    .min(2000, "Năm Forecast không hợp lệ")
    .max(2100, "Năm Forecast không hợp lệ"),
  forecast_quarter: z.coerce
    .number({ invalid_type_error: "Chọn quý của Forecast" })
    .int()
    .min(1, "Quý Forecast phải từ 1 đến 4")
    .max(4, "Quý Forecast phải từ 1 đến 4"),
  forecast_period: z.string().trim().optional().nullable(),
  forecast_code: z.string().trim().optional().nullable(),
  requested_date: z.string().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
  items: z
    .array(
      z.object({
        product_code: z.string().trim().min(1),
        product_name: z.string().trim().optional().nullable(),
        unit: z.string().trim().optional().nullable(),
        quantity: z.coerce.number().positive(),
        category: z.string().trim().optional().nullable(),
        specification: z.string().trim().optional().nullable(),
        accessory_set: z.string().trim().optional().nullable(),
      })
    )
    .min(1, "Cần ít nhất 1 mã hàng trong bảng Forecast Quý"),
});

/**
 * Tiếp nhận Bảng Forecast Quý từ Phòng Kinh doanh (có thể chứa hỗn hợp sản phẩm của cả 3 phòng),
 * tự động tra cứu danh mục và tách thành các Đơn Dự Trù Forecast Nội Bộ chuyển về đúng:
 * - `P-KIT` (Phòng Sản xuất Kit): Kit PCR, Kit tách chiết, Tế bào học (`LBC-*`), Dung dịch/Hóa chất (`DD-*`), Giải pháp tự pha (`AMP-*`, `PIP-*`, `POP-*`)...
 * - `P-DEVICE` (Phòng Kỹ thuật – Thiết bị / KTCN): Thiết bị SHPT, Thiết bị cơ bản ABT (`THE-*`, `MPS-*`, `MBC-*`, `EQ-*`, `DEV-*`)...
 * - `P-OLIGO` (Phòng Tổng hợp Oligo): Oligo, Primer, Probe (`OLG-*`, `OLI-*`, `PRI-*`, `PRB-*`)...
 */
export async function createQuarterlyForecastAndSplitToDepartments(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhere(tx, actor, "intake.order.view");
  const d = parseInput(createForecastSchema, input);

  const quarterPeriod = formatQuarterPeriodVi(d.forecast_year, d.forecast_quarter);
  const extraPeriod = (d.forecast_period || "").trim();
  // Nhãn kỳ luôn bắt đầu bằng quý đã chọn ("Quý I.2027"), giữ thêm nhãn tự do nếu KD có ghi khác.
  const periodClean =
    extraPeriod && !extraPeriod.toUpperCase().includes(quarterPeriod.toUpperCase()) && extraPeriod.toUpperCase() !== "FORECAST QUÝ"
      ? `${quarterPeriod} (${extraPeriod})`
      : quarterPeriod;
  const baseCode =
    (d.forecast_code || "").trim().toUpperCase() ||
    `FC-Q${d.forecast_quarter}-${d.forecast_year}-${String(Date.now()).slice(-4)}`;

  const reqDate =
    d.requested_date && /^\d{4}-\d{2}-\d{2}$/.test(d.requested_date)
      ? d.requested_date
      : addDays(vnToday(), 30);

  const created = await syncKdOrderOrPoToInternalOrder(tx, {
    kd_po_code: baseCode,
    kd_so_code: `FORECAST-${periodClean}`,
    customer_name: `Phòng Kinh Doanh — Dự trù Forecast ${periodClean}`,
    requested_date: reqDate,
    ship_mode: "TO_KD",
    notes: `[FORECAST QUÝ — ${periodClean}] ${d.notes || "Dự trù nguyên vật liệu theo bảng Forecast Quý của Phòng Kinh doanh (chỉ dự trù NVL, không phát lệnh sản xuất)"}`,
    items: d.items.map((it) => ({
      product_code: it.product_code.trim().toUpperCase(),
      product_name: it.product_name?.trim() || it.product_code.trim().toUpperCase(),
      unit: it.unit?.trim() || undefined,
      quantity: it.quantity,
      category: it.category || undefined,
      specification: it.specification || undefined,
      accessory_set: it.accessory_set?.trim() || null,
    })),
  });

  const createdIds = created.map((c: any) => c.id).filter(Boolean);
  if (createdIds.length > 0) {
    await tx.query(
      `UPDATE intake.internal_order SET forecast_year = $2, forecast_quarter = $3 WHERE id = ANY($1::uuid[])`,
      [createdIds, d.forecast_year, d.forecast_quarter]
    );
    for (const c of created as any[]) {
      c.forecast_year = d.forecast_year;
      c.forecast_quarter = d.forecast_quarter;
    }
  }

  await writeAudit(tx, actor, {
    entityType: "quarterly_forecast",
    entityId: created[0]?.id ?? baseCode,
    action: "create_quarterly_forecast",
    changes: {
      forecast_code: [null, baseCode],
      period: [null, periodClean],
      forecast_quarter: [null, formatQuarterLabel(d.forecast_year, d.forecast_quarter)],
      departments_routed: [null, created.map((c: any) => `${c.org_unit_name} (${c.routed_items?.length ?? 0} mã)`).join("; ")],
    },
  });

  return {
    forecast_code: baseCode,
    forecast_period: periodClean,
    forecast_year: d.forecast_year,
    forecast_quarter: d.forecast_quarter,
    created_orders: created,
  };
}

export interface ForecastMrpComponentLine {
  component_item_id: string | null;
  component_code: string;
  component_name: string;
  uom: string;
  source_type: "BUY" | "SUBCONTRACT" | "REAGENT" | "PACKAGING";
  used_by_products: string[];
  gross_required_qty: number;
  dept_available_qty: number;
  hub_available_qty: number;
  total_available_qty: number;
  open_pr_po_qty: number;
  net_shortage_qty: number;
  est_unit_price: number;
}

/**
 * Nổ Định Mức BOM (BOM Explosion) & Đối chiếu Tồn kho (MRP Netting) cho một Đơn Nội Bộ / Forecast Quý
 * theo đặc thù của từng Phòng Sản Xuất (`KIT`, `DEVICE`, `OLIGO`).
 */
export async function getInternalOrderForecastMrp(tx: Tx, actor: AuthzActor, orderId: string) {
  await authorizeAnywhereOneOf(tx, actor, ["intake.order.view", "analytics.view"]);

  const order = (
    await tx.query(
      `SELECT o.*, u.code AS org_unit_code, u.name AS org_unit_name, u.module_key
         FROM intake.internal_order o
         JOIN core.org_unit u ON u.id = o.org_unit_id
        WHERE o.id = $1`,
      [orderId]
    )
  ).rows[0];
  if (!order) throw notFound("Đơn nội bộ / Forecast");

  const deptWh = (
    await tx.query(
      "SELECT id, code, name FROM master.warehouse WHERE owner_org_unit_id = $1 AND status = 'ACTIVE' ORDER BY code LIMIT 1",
      [order.org_unit_id]
    )
  ).rows[0];

  const moduleKey = String(order.module_key || "KIT");

  // Tự động thu hồi các dòng sản phẩm Kit bị phân luồng nhầm sang phiếu Forecast -DEVICE / -OLIGO cùng đợt
  // (VD: LBC-013 / LBC-014 "Cervical Cytology Centrifuge Kit" chứa từ "Centrifuge", hoặc PIP-* / POP-* / OL-001 chứa "Primer"/"Probe"/"Oligo")
  if (moduleKey === "KIT" && isForecastInternalOrder(order)) {
    const poCodeUpper = String(order.kd_po_code || "").trim().toUpperCase();
    if (poCodeUpper.endsWith("-KIT") && poCodeUpper.length > 4) {
      const baseForecastPo = String(order.kd_po_code).trim().slice(0, -4);
      await tx.query("SAVEPOINT sp_heal_fc_kit_siblings");
      try {
        const misroutedRows = (
          await tx.query(
            `SELECT l.id, l.order_id, l.kd_item_code, l.accessory_set, l.qty::float AS qty, l.item_id,
                    i.code AS item_code, i.item_type
               FROM intake.internal_order so
               JOIN core.org_unit su ON su.id = so.org_unit_id
               JOIN intake.internal_order_line l ON l.order_id = so.id
               LEFT JOIN master.item i ON i.id = l.item_id
              WHERE upper(so.kd_po_code) = ANY($1::text[])
                AND su.module_key IN ('DEVICE', 'OLIGO')
                AND (
                  upper(trim(COALESCE(l.kd_item_code, ''))) ~ $2
                  OR upper(trim(COALESCE(i.code, ''))) ~ $2
                  OR (l.item_id IS NOT NULL AND EXISTS (
                    SELECT 1 FROM kit.bom kb WHERE kb.product_item_id = l.item_id AND kb.status <> 'OBSOLETE'
                  ))
                  OR (l.item_id IS NOT NULL AND EXISTS (
                    SELECT 1 FROM prep.formula pf WHERE pf.output_item_id = l.item_id AND pf.dept_scope = 'KIT' AND pf.status <> 'ARCHIVED'
                  ))
                )
              ORDER BY so.created_at ASC, l.line_no ASC`,
            [[`${baseForecastPo.toUpperCase()}-DEVICE`, `${baseForecastPo.toUpperCase()}-OLIGO`], DEFINITE_KIT_SKU_SQL_REGEX]
          )
        ).rows;

        if (misroutedRows.length > 0) {
          let maxLineNo = Number(
            (await tx.query("SELECT COALESCE(max(line_no), 0)::int AS m FROM intake.internal_order_line WHERE order_id = $1", [orderId])).rows[0]?.m ?? 0
          );
          for (const mr of misroutedRows) {
            if (mr.item_id && (mr.item_type === "DEVICE" || mr.item_type === "OLIGO_SERVICE")) {
              await tx.query("UPDATE master.item SET item_type = 'FINISHED_KIT' WHERE id = $1", [mr.item_id]);
            }
            const dupInKit = (
              await tx.query(
                `SELECT id FROM intake.internal_order_line
                  WHERE order_id = $1
                    AND upper(trim(COALESCE(kd_item_code, ''))) = upper(trim(COALESCE($2, '')))
                    AND COALESCE(trim(accessory_set), '') = COALESCE(trim($3), '')
                  LIMIT 1`,
                [orderId, mr.kd_item_code || mr.item_code || "", mr.accessory_set || ""]
              )
            ).rows[0];
            if (dupInKit) {
              await tx.query("UPDATE intake.internal_order_line SET qty = qty + $2 WHERE id = $1", [dupInKit.id, Number(mr.qty) || 0]);
              await tx.query("DELETE FROM intake.internal_order_line WHERE id = $1", [mr.id]);
            } else {
              maxLineNo += 1;
              await tx.query(
                "UPDATE intake.internal_order_line SET order_id = $1, line_no = $2, kd_line_index = $3 WHERE id = $4",
                [orderId, maxLineNo, maxLineNo - 1, mr.id]
              );
            }
          }
        }
        await tx.query("RELEASE SAVEPOINT sp_heal_fc_kit_siblings");
      } catch {
        await tx.query("ROLLBACK TO SAVEPOINT sp_heal_fc_kit_siblings").catch(() => {});
      }
    }
  }

  const orderLines = (
    await tx.query(
      `SELECT l.*, i.code AS item_code, i.name AS item_name, i.base_uom, i.item_type,
              i.kd_unit AS item_kd_unit,
              COALESCE(i.kd_unit_factor, 1)::float AS kd_unit_factor
         FROM intake.internal_order_line l
         LEFT JOIN master.item i ON i.id = l.item_id
        WHERE l.order_id = $1
        ORDER BY l.line_no ASC`,
      [orderId]
    )
  ).rows;

  // Mã thành phẩm chưa có định mức: liệt kê riêng để Phòng bổ sung BOM, không làm hỏng cả bảng MRP
  const productsWithoutBom: ForecastProductWithoutBom[] = [];

  const aggMap = new Map<
    string,
    {
      component_item_id: string | null;
      component_code: string;
      component_name: string;
      uom: string;
      source_type: "BUY" | "SUBCONTRACT" | "REAGENT" | "PACKAGING";
      used_by_products: Set<string>;
      gross_required_qty: number;
      est_unit_price: number;
    }
  >();

  const addRequirement = (entry: {
    component_item_id: string | null;
    component_code: string;
    component_name: string;
    uom: string;
    source_type: "BUY" | "SUBCONTRACT" | "REAGENT" | "PACKAGING";
    product_label: string;
    required_qty: number;
    est_unit_price?: number;
  }) => {
    if (!Number.isFinite(entry.required_qty) || entry.required_qty <= 0) return;
    const cleanCode = String(entry.component_code || "").trim();
    // Gộp theo mã nguyên vật liệu chuẩn hóa (tránh tách đôi dòng khi có cả vật tư cấp kèm Step 0 và BOM DB hoặc trùng mã)
    // và cộng dồn chính xác ở độ chính xác số thực float64, chỉ làm tròn 4 chữ số thập phân ở bước xuất kết quả cuối cùng
    const key = (cleanCode || entry.component_item_id || "").toUpperCase();
    if (!key) return;
    const existing = aggMap.get(key);
    if (existing) {
      existing.gross_required_qty += entry.required_qty;
      existing.used_by_products.add(entry.product_label);
      if (!existing.component_item_id && entry.component_item_id) {
        existing.component_item_id = entry.component_item_id;
      }
      if (entry.source_type === "PACKAGING" && existing.source_type === "REAGENT") {
        existing.source_type = "PACKAGING";
      }
    } else {
      aggMap.set(key, {
        component_item_id: entry.component_item_id,
        component_code: cleanCode || key,
        component_name: entry.component_name,
        uom: entry.uom,
        source_type: entry.source_type,
        used_by_products: new Set([entry.product_label]),
        gross_required_qty: entry.required_qty,
        est_unit_price: entry.est_unit_price ?? 180000,
      });
    }
  };

  if (moduleKey === "DEVICE") {
    for (const ln of orderLines) {
      const model = await ensureDeviceModelForPoLine(tx, SYSTEM_ACTOR, order, ln);
      const lineQty = Math.max(1, Number(ln.qty) - Number(ln.qty_delivered || 0));
      const prodLabel = `${ln.kd_item_code} (×${lineQty})`;
      if (model?.current_revision_id) {
        const bomRows = (
          await tx.query(
            `SELECT bl.*, ci.code AS comp_code, ci.name AS comp_name, ci.base_uom AS comp_uom
               FROM device.model_bom_line bl
               JOIN master.item ci ON ci.id = bl.component_item_id
              WHERE bl.revision_id = $1
              ORDER BY bl.line_no ASC`,
            [model.current_revision_id]
          )
        ).rows;
        for (const b of bomRows) {
          addRequirement({
            component_item_id: b.component_item_id,
            component_code: b.comp_code,
            component_name: b.comp_name,
            uom: b.uom || b.comp_uom || "pcs",
            source_type: b.source_type === "SUBCONTRACT" ? "SUBCONTRACT" : "BUY",
            product_label: prodLabel,
            required_qty: lineQty * Number(b.qty_per_unit || 1),
            est_unit_price: b.source_type === "SUBCONTRACT" ? 850000 : 650000,
          });
        }
      }
    }
  } else if (moduleKey === "OLIGO") {
    const totalUnits = orderLines.reduce((s, l) => s + Math.max(1, Number(l.qty) - Number(l.qty_delivered || 0)), 0);
    const prodLabel = orderLines.map((l) => `${l.kd_item_code} (×${Number(l.qty)})`).join(", ") || "Forecast Oligo";
    const rules = (
      await tx.query(
        `SELECT r.role, r.name, r.basis, r.qty::float AS qty, r.uom, r.item_id,
                i.code AS item_code, i.name AS item_name, i.base_uom
           FROM oligo.reagent_rule r
           LEFT JOIN master.item i ON i.id = r.item_id
          WHERE r.status = 'ACTIVE'
          ORDER BY r.role ASC`
      )
    ).rows;

    // Giả định trung bình 1 đơn vị/bộ Oligo Forecast gồm ~3 chuỗi × 22 chu kỳ (cycles) = 66 coupling cycles
    const estCyclesPerUnit = 22;
    for (const r of rules) {
      const compCode = r.item_code || `CHEM-OLG-${r.role}`;
      const compName = r.item_name || r.name;
      const factor = r.basis === "PER_CYCLE" ? estCyclesPerUnit : r.basis === "PER_COUPLING" ? 6 : 1;
      addRequirement({
        component_item_id: r.item_id ?? null,
        component_code: compCode,
        component_name: compName,
        uom: r.uom || r.base_uom || "mL",
        source_type: "REAGENT",
        product_label: prodLabel,
        required_qty: totalUnits * factor * Number(r.qty || 0.1),
        est_unit_price: 450000,
      });
    }
  } else {
    // MODULE = KIT (Phòng Sản xuất Kit: Kit PCR, Kit tách chiết, LBC-*, DD-*, Giải pháp tự pha...)
    const accQtyOverrides = new Map<string, number>();
    const accTableExists = Boolean(
      (await tx.query("SELECT to_regclass('kit.extraction_accessory_qty') IS NOT NULL AS ok")).rows[0]?.ok
    );
    if (accTableExists) {
      const ovRows = (
        await tx.query("SELECT accessory_set, item_code, qty_per_kit::float AS qty FROM kit.extraction_accessory_qty")
      ).rows;
      for (const r of ovRows) {
        accQtyOverrides.set(`${r.accessory_set}|${String(r.item_code).toUpperCase()}`, Number(r.qty));
      }
    }

    // Chuẩn hóa mã SKU thương mại / biến thể để đối chiếu BOM chính xác (VD: "HI-007A" -> "HI-007.A", giữ biến thể "(B32)" nhưng gỡ "(96 test)", gỡ hậu tố quy cách Excel "-25-TEST")
    const PACK_SPEC_SUFFIX_RE = /-(?:\d+X)?\d+(?:[._]\d+)?-(?:TEST|TESTS|ML|UL|L|G|KG|BO|HOP|CHAI|ONG|TUBE|PCS|CAI|GOI|THUNG)$/i;

    const extractParenToken = (raw: unknown): { main: string; paren: string } => {
      const s = String(raw ?? "").trim();
      const m = s.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
      if (!m) return { main: s, paren: "" };
      return { main: m[1].trim(), paren: m[2].trim() };
    };

    const normSkuCode = (raw: unknown): string => {
      const { main, paren } = extractParenToken(raw);
      let c = main
        .trim()
        .toUpperCase()
        .replace(/^([A-Z]{2,4}-\d{3})([AB])$/, "$1.$2");
      if (paren) {
        const tryAcc = resolveAccessorySetForProduct(c, paren);
        if (tryAcc) {
          return `${c}-${tryAcc.variant.toUpperCase()}`;
        }
      }
      c = c.replace(PACK_SPEC_SUFFIX_RE, "");
      return c;
    };

    const canonicalSkuAlias = (raw: string): string => {
      const c = normSkuCode(raw);
      if (!c) return "";
      // Chuẩn hóa LBC-01 <-> LBC-001, AMP-008 <-> AMP-08 để đối chiếu không lệch số 0 đầu
      return c.replace(/^([A-Z]{2,4})-0*(\d+)(\.[A-Z0-9]+)?$/, "$1-$2$3");
    };

    const stripKnownVariantSuffix = (rawCode: string): string => {
      let c = normSkuCode(rawCode);
      if (!c) return "";
      c = c.replace(/-MA-PHU-([A-Z0-9._-]+)$/i, "-$1");
      const parsed = parseProductCodeWithAccessory(c);
      if (parsed.accessorySet && parsed.baseCode) return normSkuCode(parsed.baseCode);
      const variantStripped = c
        .replace(/[.-](?:D\.IC|C\.IC|C\.RP|B32|T32|R32|B96|T96|K96|KF6|KF|T48|T6\.2|T6-2|B6|T6|R6|K6)$/i, "")
        .replace(/^([A-Z]{2,4}-\d{3}\.[AB])[.-](?:B|T|R)$/i, "$1")
        .replace(/\.(?:IC|RP|C)$/i, "")
        .replace(PACK_SPEC_SUFFIX_RE, "");
      if (variantStripped !== c && variantStripped.length >= 4) return variantStripped;
      return c;
    };

    const detectCodeAccessoryVariant = (rawCode: string, fallbackBase?: string): string | null => {
      if (!rawCode) return null;
      const c = normSkuCode(rawCode).replace(/-MA-PHU-([A-Z0-9._-]+)$/i, "-$1");
      const p = parseProductCodeWithAccessory(c);
      if (p.accessorySet) return p.accessorySet.variant.toUpperCase();
      if (fallbackBase) {
        const set = resolveAccessorySetForProduct(fallbackBase, c);
        if (set) return set.variant.toUpperCase();
      }
      return null;
    };

    const isPackagingComp = (compRole?: string | null, compType?: string | null): boolean => {
      const role = String(compRole || "").toUpperCase();
      const itType = String(compType || "").toUpperCase();
      return role === "PACKAGING" || role === "PCR_TUBE_STRIP" || itType === "CONSUMABLE" || itType === "PACKAGING";
    };

    // 1. Nạp toàn bộ header kit.bom đang hoạt động (chỉ ~300 dòng) để ánh xạ đầy đủ theo:
    //    - product_item_id trực tiếp & bom_code (BOM-...)
    //    - mã song sinh mang đuôi mã phụ (HI-007.A-B32 / HI-007.A.B32 / HI-007.B-T6.2...)
    //    - parent_item_code & mã tương đương LBC-* <-> DD-*/HI-*
    //    - phân bổ đều qua TẤT CẢ các BOM biến thể mã phụ đang hiệu lực của cùng một mã chính khi Forecast không chỉ định lẻ 1 mã phụ
    type BomHeaderEntry = {
      id: string;
      bom_code: string;
      bom_code_clean: string;
      org_unit_id: string | null;
      product_item_id: string;
      product_code: string;
      product_kd_code: string;
      parent_item_code: string;
      stripped_base_code: string;
      detected_acc_variant: string | null;
      variant_code: string;
      supply_form: string;
      status: string;
      status_rank: number;
      bom_version: number;
      bom_type: string;
      base_qty: number;
      base_uom: string;
      lines: any[];
    };

    const allBomHeaderRows = (
      await tx.query(
        `SELECT b.id, upper(COALESCE(trim(b.code), '')) AS bom_code,
                b.org_unit_id, b.product_item_id,
                b.base_qty::float AS base_qty, b.base_uom,
                COALESCE(NULLIF(upper(trim(b.variant_code)), ''), 'BASE') AS variant_code,
                upper(COALESCE(trim(b.supply_form), '')) AS supply_form,
                upper(COALESCE(trim(b.parent_item_code), '')) AS parent_item_code,
                b.status, COALESCE(b.bom_version, 1)::int AS bom_version,
                COALESCE(b.bom_type, 'finished_good') AS bom_type,
                upper(trim(pi.code)) AS product_code,
                upper(COALESCE(trim(pi.kd_item_code), '')) AS product_kd_code
           FROM kit.bom b
           JOIN master.item pi ON pi.id = b.product_item_id
          WHERE b.status IN ('EFFECTIVE', 'IN_REVIEW', 'DRAFT')`
      )
    ).rows;

    const allBomHeaders: BomHeaderEntry[] = allBomHeaderRows.map((b) => {
      const baseQty = Number(b.base_qty);
      const pCode = normSkuCode(b.product_code);
      const bomCodeRaw = String(b.bom_code || "");
      const bomCodeClean = normSkuCode(bomCodeRaw.replace(/^BOM[-_]?/i, ""));
      const strippedBase = stripKnownVariantSuffix(b.product_code) || stripKnownVariantSuffix(bomCodeClean);
      const varCode = String(b.variant_code || "BASE");
      const detectedAcc =
        detectCodeAccessoryVariant(b.product_code) ??
        detectCodeAccessoryVariant(bomCodeClean) ??
        (varCode !== "BASE" ? detectCodeAccessoryVariant(varCode, strippedBase) : null);
      return {
        id: String(b.id),
        bom_code: bomCodeRaw,
        bom_code_clean: bomCodeClean,
        org_unit_id: b.org_unit_id ? String(b.org_unit_id) : null,
        product_item_id: String(b.product_item_id),
        product_code: pCode,
        product_kd_code: normSkuCode(b.product_kd_code),
        parent_item_code: normSkuCode(b.parent_item_code),
        stripped_base_code: strippedBase,
        detected_acc_variant: detectedAcc,
        variant_code: varCode,
        supply_form: String(b.supply_form || ""),
        status: String(b.status || "EFFECTIVE"),
        status_rank: b.status === "EFFECTIVE" ? 0 : b.status === "IN_REVIEW" ? 1 : 2,
        bom_version: Number(b.bom_version || 1),
        bom_type: String(b.bom_type || "finished_good"),
        base_qty: Number.isFinite(baseQty) && baseQty > 0 ? baseQty : 1,
        base_uom: String(b.base_uom || ""),
        lines: [],
      };
    });

    const bomsById = new Map<string, BomHeaderEntry>();
    const bomsByProductId = new Map<string, BomHeaderEntry[]>();
    const bomsByCodeKey = new Map<string, BomHeaderEntry[]>();
    const bomsByAliasKey = new Map<string, BomHeaderEntry[]>();
    const pushBomKey = (map: Map<string, BomHeaderEntry[]>, key: string, entry: BomHeaderEntry) => {
      if (!key) return;
      const arr = map.get(key);
      if (arr) {
        if (!arr.includes(entry)) arr.push(entry);
      } else {
        map.set(key, [entry]);
      }
    };
    for (const entry of allBomHeaders) {
      bomsById.set(entry.id, entry);
      pushBomKey(bomsByProductId, entry.product_item_id, entry);
      const codeKeys = [
        entry.product_code,
        entry.product_kd_code,
        entry.parent_item_code,
        entry.stripped_base_code,
        entry.bom_code_clean,
        stripKnownVariantSuffix(entry.bom_code_clean),
      ];
      for (const k of codeKeys) {
        if (!k) continue;
        pushBomKey(bomsByCodeKey, k, entry);
        pushBomKey(bomsByAliasKey, canonicalSkuAlias(k), entry);
      }
    }

    const PCR_VARIANT_CODES = new Set(["BASE", "IC", "C", "C.IC", "D.IC", "RP", "C.RP"]);

    // Giải mã quy cách + tìm tập BOM tối ưu cho từng dòng Forecast
    type WeightedBomChoice = { bom: BomHeaderEntry; weight: number };
    type ResolvedLineContext = {
      accSet: ReturnType<typeof findAccessorySet>;
      isAliquoted: boolean;
      targetVariantCode: string;
      targetSupplyForm: string;
      baseSku: string;
      effectiveGroupSku: string;
      chosenBoms: WeightedBomChoice[];
    };
    const lineContexts = new Map<string, ResolvedLineContext>();
    const neededTopBomIds = new Set<string>();

    // Nạp thêm mọi BOM có chứa mã phụ tách chiết để học đúng định mức thực tế (VD: 32 TSBIA/kit nhóm .A, 48 TSTB6/kit nhóm .B)
    for (const b of allBomHeaders) {
      if (b.status_rank === 0 && (b.detected_acc_variant || isExtractionAccessoryProduct(b.stripped_base_code))) {
        neededTopBomIds.add(b.id);
      }
    }

    const recoverAccessoryHintFromText = (skuForAcc: string, ...texts: Array<unknown>): ReturnType<typeof findAccessorySet> => {
      if (!skuForAcc) return null;
      for (const raw of texts) {
        const s = String(raw ?? "").trim();
        if (!s) continue;
        const tagMatch = s.match(/(?:mã\s*phụ|ma\s*phu|accessory)\s*[:=\-]?\s*([A-Za-z0-9._:-]+)/i);
        if (tagMatch) {
          const byKey = findAccessorySet(tagMatch[1]) ?? resolveAccessorySetForProduct(skuForAcc, tagMatch[1]);
          if (byKey) return byKey;
        }
        const parenMatches = s.matchAll(/\(([A-Za-z0-9._-]{1,8})\)/g);
        for (const pm of parenMatches) {
          const byParen = resolveAccessorySetForProduct(skuForAcc, pm[1]);
          if (byParen) return byParen;
        }
      }
      return null;
    };

    for (const ln of orderLines) {
      const ks = kitSpecOf({
        supply_form: ln.supply_form,
        tube_code: ln.tube_code,
        accessory_set: ln.accessory_set,
        specification: `${ln.specification ?? ""} ${ln.kd_item_name ?? ""}`,
        notes: `${ln.line_notes ?? ""}`,
      });
      const mappedSpec = kitSpecToFactorySupplyAndTube(ks);
      const targetSupplyForm = String(mappedSpec.supply_form ?? ln.supply_form ?? "NO_SPLIT_NO_IC").toUpperCase();
      const targetVariantCode = String(mappedSpec.variant_code ?? "BASE").toUpperCase();
      const isAliquoted =
        targetSupplyForm === "SPLIT_NO_IC" || targetSupplyForm === "SPLIT_WITH_IC" || targetSupplyForm === "SPLIT_RP";

      const rawKd = normSkuCode(ln.kd_item_code);
      const rawIt = normSkuCode(ln.item_code);
      const parsedAcc = parseProductCodeWithAccessory(rawKd || rawIt, ln.accessory_set || ks.accessorySet);
      const baseSku = stripKnownVariantSuffix(parsedAcc.baseCode || rawKd || rawIt) || normSkuCode(parsedAcc.baseCode || rawIt || rawKd);
      const accSet =
        (ln.accessory_set ? findAccessorySet(ln.accessory_set) ?? resolveAccessorySetForProduct(baseSku, ln.accessory_set) : null) ??
        (ks.accessorySet ? findAccessorySet(ks.accessorySet) ?? resolveAccessorySetForProduct(baseSku, ks.accessorySet) : null) ??
        parsedAcc.accessorySet ??
        recoverAccessoryHintFromText(baseSku, ln.kd_item_code, ln.kd_item_name, ln.specification, ln.line_notes);
      const accVariant = accSet?.variant ? accSet.variant.toUpperCase() : "";

      // Xác định mã nhóm tách chiết chuẩn (.A = 32 test, .B = 96 test). Trong danh mục KD ABT, mã gốc không ghi .A/.B (HI-002, HI-007, HM-002, HM-007...) mặc định là hộp 96 test (.B) trừ khi ghi 32 test.
      let effectiveGroupSku = baseSku;
      if (baseSku && !/\.[AB]$/i.test(baseSku) && isExtractionAccessoryProduct(baseSku)) {
        const textHint = `${ln.kd_item_name ?? ""} ${ln.specification ?? ""} ${ln.line_notes ?? ""}`.toUpperCase();
        const preferA =
          accSet?.group?.endsWith(".A") ||
          (!accSet && /\b32\s*(?:TEST|TESTS|MÁY|MAY)\b/i.test(textHint));
        effectiveGroupSku = preferA ? `${baseSku}.A` : `${baseSku}.B`;
      }

      // Tập hợp ứng viên BOM theo thứ tự độ khớp mã
      const candidateMap = new Map<string, { bom: BomHeaderEntry; matchTier: number }>();
      const registerCandidates = (list: BomHeaderEntry[] | undefined, tier: number) => {
        if (!list) return;
        for (const b of list) {
          const prev = candidateMap.get(b.id);
          if (!prev || tier < prev.matchTier) {
            candidateMap.set(b.id, { bom: b, matchTier: tier });
          }
        }
      };

      // Tier 0: Mã song sinh mang đúng đuôi mã phụ đã chọn (VD: HI-007.A-B32 / HI-007.A.B32)
      if (accVariant && baseSku) {
        registerCandidates(bomsByCodeKey.get(`${baseSku}-${accVariant}`), 0);
        registerCandidates(bomsByCodeKey.get(`${baseSku}.${accVariant}`), 0);
      }
      // Tier 1: Khớp trực tiếp product_item_id
      if (ln.item_id) {
        registerCandidates(bomsByProductId.get(String(ln.item_id)), 1);
      }
      // Tier 2: Khớp mã sản phẩm / parent_item_code / mã biến thể con của cùng baseSku
      if (rawKd) registerCandidates(bomsByCodeKey.get(rawKd), 2);
      if (rawIt) registerCandidates(bomsByCodeKey.get(rawIt), 2);
      if (baseSku) registerCandidates(bomsByCodeKey.get(baseSku), 2);

      // Tier 3-4: Mã gốc Kit tách chiết máy không ghi .A/.B (ưu tiên .B 96 test, sau đó .A 32 test hoặc ngược lại theo quy cách)
      if (baseSku && effectiveGroupSku !== baseSku) {
        const secondaryGroupSku = effectiveGroupSku.endsWith(".B") ? `${baseSku}.A` : `${baseSku}.B`;
        if (accVariant) {
          registerCandidates(bomsByCodeKey.get(`${effectiveGroupSku}-${accVariant}`), 1);
          registerCandidates(bomsByCodeKey.get(`${effectiveGroupSku}.${accVariant}`), 1);
        }
        registerCandidates(bomsByCodeKey.get(effectiveGroupSku), 3);
        registerCandidates(bomsByCodeKey.get(secondaryGroupSku), 4);
      }

      // Tier 5: Đối chiếu bí danh chuẩn hóa số 0 (LBC-01 <-> LBC-001) & Bảng mã tương đương LBC-* <-> DD-*/HI-* của ABT
      if (candidateMap.size === 0 && baseSku) {
        registerCandidates(bomsByAliasKey.get(canonicalSkuAlias(baseSku)), 5);
        const legacyEquivs = ABT_LBC_LEGACY_BOM_EQUIVALENTS[baseSku] ?? [];
        for (let eqIdx = 0; eqIdx < legacyEquivs.length; eqIdx++) {
          const eqCode = legacyEquivs[eqIdx];
          registerCandidates(bomsByCodeKey.get(eqCode), 5 + eqIdx);
        }
      }

      const sortCandidates = (list: Array<{ bom: BomHeaderEntry; matchTier: number }>) =>
        list.sort((a, b) => {
          const orgA = a.bom.org_unit_id === String(order.org_unit_id) ? 0 : 1;
          const orgB = b.bom.org_unit_id === String(order.org_unit_id) ? 0 : 1;
          if (orgA !== orgB) return orgA - orgB;
          if (a.bom.status_rank !== b.bom.status_rank) return a.bom.status_rank - b.bom.status_rank;
          if (accVariant) {
            const accMatchA =
              a.bom.detected_acc_variant === accVariant ||
              a.bom.product_code.endsWith(`-${accVariant}`) ||
              a.bom.product_code.endsWith(`.${accVariant}`) ||
              a.bom.variant_code === accVariant
                ? 0
                : 1;
            const accMatchB =
              b.bom.detected_acc_variant === accVariant ||
              b.bom.product_code.endsWith(`-${accVariant}`) ||
              b.bom.product_code.endsWith(`.${accVariant}`) ||
              b.bom.variant_code === accVariant
                ? 0
                : 1;
            if (accMatchA !== accMatchB) return accMatchA - accMatchB;
          }
          const varRank = (x: BomHeaderEntry) => {
            if (x.variant_code === targetVariantCode) return 0;
            if (targetSupplyForm && x.supply_form === targetSupplyForm) return 1;
            if (x.variant_code === "BASE") return 2;
            return 3;
          };
          const vrA = varRank(a.bom);
          const vrB = varRank(b.bom);
          if (vrA !== vrB) return vrA - vrB;
          if (a.matchTier !== b.matchTier) return a.matchTier - b.matchTier;
          return b.bom.bom_version - a.bom.bom_version;
        });

      const chosenBoms: WeightedBomChoice[] = [];
      if (candidateMap.size > 0) {
        const scored = sortCandidates(Array.from(candidateMap.values()));
        if (accVariant) {
          // Đã xác định 1 mã phụ cụ thể -> lấy đúng 1 BOM khớp nhất
          chosenBoms.push({ bom: scored[0].bom, weight: 1 });
        } else {
          // Forecast ở cấp mã thương mại chung (chưa chỉ định 1 mã phụ cụ thể):
          // Gom tất cả BOM biến thể con đang hoạt động cùng nhóm cấp độ tốt nhất (Tier 1 & Tier 2 cùng thuộc mã chính baseSku)
          const bestOrgRank = scored[0].bom.org_unit_id === String(order.org_unit_id) ? 0 : 1;
          const bestStatusRank = scored[0].bom.status_rank;
          const tierPool = (t: number) => (t <= 2 ? 2 : t);
          const bestTierPool = tierPool(scored[0].matchTier);

          const topPool = scored.filter((c) => {
            const oRank = c.bom.org_unit_id === String(order.org_unit_id) ? 0 : 1;
            return oRank === bestOrgRank && c.bom.status_rank === bestStatusRank && tierPool(c.matchTier) === bestTierPool;
          });

          const bestBySubVariant = new Map<string, BomHeaderEntry>();
          for (const c of topPool) {
            const b = c.bom;
            let subKey = "BASE";
            if (b.detected_acc_variant) {
              subKey = `ACC:${b.detected_acc_variant}`;
            } else if (!PCR_VARIANT_CODES.has(b.variant_code)) {
              subKey = `VAR:${b.variant_code}`;
            } else if (
              b.product_code !== baseSku &&
              b.product_code !== effectiveGroupSku &&
              !/\.(?:IC|C|C\.IC|D\.IC|RP|C\.RP)$/i.test(b.product_code)
            ) {
              subKey = `SUB:${b.product_code}`;
            }
            if (!bestBySubVariant.has(subKey)) {
              bestBySubVariant.set(subKey, b);
            }
          }

          const nonBaseKeys = Array.from(bestBySubVariant.keys()).filter((k) => k !== "BASE");
          if (nonBaseKeys.length >= 2 || (nonBaseKeys.length === 1 && bestBySubVariant.has("BASE") && nonBaseKeys[0].startsWith("ACC:"))) {
            // Sẽ tinh chỉnh loại bỏ trùng giữa BASE và ACC:* sau khi nạp bom_line; tạm đăng ký tất cả vào neededTopBomIds
            const selectedList = Array.from(bestBySubVariant.values());
            const w = 1 / selectedList.length;
            for (const b of selectedList) {
              chosenBoms.push({ bom: b, weight: w });
            }
          } else {
            chosenBoms.push({ bom: scored[0].bom, weight: 1 });
          }
        }
        for (const cb of chosenBoms) {
          neededTopBomIds.add(cb.bom.id);
        }
      }

      lineContexts.set(String(ln.id), {
        accSet,
        isAliquoted,
        targetVariantCode,
        targetSupplyForm,
        baseSku,
        effectiveGroupSku,
        chosenBoms,
      });
    }

    // Chọn BOM con tốt nhất cho một Bán thành phẩm (BTP) theo đúng product_item_id (hoặc exact product_code / bom_code_clean của BTP)
    const bomsByExactProductCode = new Map<string, BomHeaderEntry[]>();
    for (const entry of allBomHeaders) {
      pushBomKey(bomsByExactProductCode, entry.product_code, entry);
      if (entry.product_kd_code) pushBomKey(bomsByExactProductCode, entry.product_kd_code, entry);
      if (entry.bom_code_clean) pushBomKey(bomsByExactProductCode, entry.bom_code_clean, entry);
    }
    const pickBestChildKitBom = (compItemId: string, compCode?: string): BomHeaderEntry | undefined => {
      const byId = bomsByProductId.get(compItemId) ?? [];
      const byExactCode = compCode ? (bomsByExactProductCode.get(normSkuCode(compCode)) ?? []) : [];
      if (byId.length === 0 && byExactCode.length === 0) return undefined;
      const list = Array.from(new Set([...byId, ...byExactCode]));
      list.sort((a, b) => {
        if (a.status_rank !== b.status_rank) return a.status_rank - b.status_rank;
        const idMatchA = a.product_item_id === compItemId ? 0 : 1;
        const idMatchB = b.product_item_id === compItemId ? 0 : 1;
        if (idMatchA !== idMatchB) return idMatchA - idMatchB;
        const semiA = a.bom_type === "semi_finished" ? 0 : 1;
        const semiB = b.bom_type === "semi_finished" ? 0 : 1;
        if (semiA !== semiB) return semiA - semiB;
        const baseA = a.variant_code === "BASE" ? 0 : 1;
        const baseB = b.variant_code === "BASE" ? 0 : 1;
        if (baseA !== baseB) return baseA - baseB;
        return b.bom_version - a.bom_version;
      });
      return list[0];
    };

    // Nạp sẵn toàn bộ Công thức pha chế đang hoạt động (prep.formula + prep.formula_line, chỉ vài chục dòng)
    // để đối chiếu được cả theo output_item_id, output_code, formula_code, PREP-<code >, <code >-OUT, <code >-TP
    type PrepFormulaEntry = { id: string; output_item_id: string; base_qty: number; base_uom: string; lines: any[] };
    const prepFormulaByOutputId = new Map<string, PrepFormulaEntry>();
    const prepFormulaByCode = new Map<string, PrepFormulaEntry>();

    const allPrepFormulas = (
      await tx.query(
        `SELECT f.id, f.code AS formula_code, f.output_item_id,
                f.basis_qty::float AS base_qty, f.basis_uom AS base_uom,
                f.status, COALESCE(f.version, 1)::int AS version,
                COALESCE(f.dept_scope, 'KIT') AS dept_scope,
                upper(trim(oi.code)) AS output_code
           FROM prep.formula f
           JOIN master.item oi ON oi.id = f.output_item_id
          WHERE f.status IN ('ACTIVE', 'DRAFT')
          ORDER BY CASE f.status WHEN 'ACTIVE' THEN 0 ELSE 1 END ASC,
                   CASE WHEN COALESCE(f.dept_scope, 'KIT') = 'KIT' THEN 0 ELSE 1 END ASC,
                   COALESCE(f.version, 1) DESC`
      )
    ).rows;

    if (allPrepFormulas.length > 0) {
      const prepById = new Map<string, PrepFormulaEntry>();
      const registerPrepCode = (rawKey: unknown, entry: PrepFormulaEntry) => {
        const k = normSkuCode(rawKey);
        if (!k) return;
        if (!prepFormulaByCode.has(k)) prepFormulaByCode.set(k, entry);
        const stripped = k.replace(/^PREP[-_]/i, "").replace(/[-_](?:OUT|TP)$/i, "");
        if (stripped && !prepFormulaByCode.has(stripped)) prepFormulaByCode.set(stripped, entry);
      };

      for (const f of allPrepFormulas) {
        const baseQty = Number(f.base_qty);
        const entry: PrepFormulaEntry = {
          id: String(f.id),
          output_item_id: String(f.output_item_id),
          base_qty: Number.isFinite(baseQty) && baseQty > 0 ? baseQty : 1,
          base_uom: String(f.base_uom || ""),
          lines: [],
        };
        prepById.set(entry.id, entry);
        if (!prepFormulaByOutputId.has(entry.output_item_id)) {
          prepFormulaByOutputId.set(entry.output_item_id, entry);
        }
        registerPrepCode(f.output_code, entry);
        registerPrepCode(f.formula_code, entry);
      }

      const allFormulaLines = (
        await tx.query(
          `SELECT fl.formula_id, fl.item_id AS component_item_id,
                  fl.qty::float AS qty_per_base, fl.qty::float AS qty_per_base_aliquoted, fl.uom,
                  'REAGENT'::text AS component_role,
                  0::float AS scrap_pct, false AS is_bundled, true AS is_stocked,
                  ci.code AS comp_code, ci.name AS comp_name, ci.base_uom AS comp_uom, ci.item_type AS comp_type,
                  COALESCE(ci.is_stocked, true) AS item_is_stocked
             FROM prep.formula_line fl
             JOIN master.item ci ON ci.id = fl.item_id
            WHERE fl.formula_id = ANY($1::uuid[])
            ORDER BY fl.formula_id, fl.line_no ASC`,
          [Array.from(prepById.keys())]
        )
      ).rows;
      for (const r of allFormulaLines) {
        const meta = prepById.get(String(r.formula_id));
        if (meta) meta.lines.push(r);
      }
    }

    const resolvePrepFormula = (itemId?: string | null, itemCode?: string | null): PrepFormulaEntry | undefined => {
      if (itemId) {
        const byId = prepFormulaByOutputId.get(String(itemId));
        if (byId && byId.lines.length > 0) return byId;
      }
      if (itemCode) {
        const k = normSkuCode(itemCode);
        const byCode =
          prepFormulaByCode.get(k) ??
          prepFormulaByCode.get(k.replace(/^PREP[-_]/i, "").replace(/[-_](?:OUT|TP)$/i, ""));
        if (byCode && byCode.lines.length > 0) return byCode;
      }
      return undefined;
    };

    // Batch-fetch đa cấp (BFS tối đa 5 tầng) cho kit.bom_line (bao gồm cả BTP xuất hiện bên trong prep.formula_line)
    const loadedBomLineIds = new Set<string>();
    let bomFrontier = new Set<string>(neededTopBomIds);
    for (const pf of prepFormulaByOutputId.values()) {
      for (const fl of pf.lines) {
        const childBom = pickBestChildKitBom(String(fl.component_item_id), String(fl.comp_code || ""));
        if (childBom) bomFrontier.add(childBom.id);
      }
    }

    for (let depth = 0; depth < 5 && bomFrontier.size > 0; depth++) {
      const batchBomIds = Array.from(bomFrontier).filter((id) => !loadedBomLineIds.has(id));
      bomFrontier = new Set<string>();
      for (const id of batchBomIds) loadedBomLineIds.add(id);

      if (batchBomIds.length > 0) {
        const allBomLines = (
          await tx.query(
            `SELECT bl.bom_id, bl.component_item_id,
                    bl.qty_per_base::float AS qty_per_base,
                    bl.qty_per_base_aliquoted::float AS qty_per_base_aliquoted,
                    bl.uom, bl.component_role,
                    COALESCE(bl.scrap_pct, 0)::float AS scrap_pct,
                    COALESCE(bl.is_bundled, false) AS is_bundled,
                    COALESCE(bl.is_stocked, true) AS is_stocked,
                    ci.code AS comp_code, ci.name AS comp_name, ci.base_uom AS comp_uom, ci.item_type AS comp_type,
                    COALESCE(ci.is_stocked, true) AS item_is_stocked
               FROM kit.bom_line bl
               JOIN master.item ci ON ci.id = bl.component_item_id
              WHERE bl.bom_id = ANY($1::uuid[])
              ORDER BY bl.bom_id, bl.line_no ASC`,
            [batchBomIds]
          )
        ).rows;
        for (const r of allBomLines) {
          const meta = bomsById.get(String(r.bom_id));
          if (!meta) continue;
          meta.lines.push(r);
          const childBom = pickBestChildKitBom(String(r.component_item_id), String(r.comp_code || ""));
          if (childBom && !loadedBomLineIds.has(childBom.id)) {
            bomFrontier.add(childBom.id);
          }
        }
      }
    }

    // Học định mức thực tế mỗi bộ kit cho từng vật tư cấp kèm tách chiết máy từ các BOM đã khai báo trong DB
    // (VD: TSBIA = 32 pcs ở nhóm .A, TSTB6 = 48 pcs & TCTB96 = 1 pcs ở nhóm .B) để dự phòng khi kit.extraction_accessory_qty chưa cấu hình
    const learnedAccQtyByGroupItem = new Map<string, number>();
    for (const b of allBomHeaders) {
      if (b.lines.length === 0) continue;
      const isGroupA = /\.A$/i.test(b.stripped_base_code);
      const isGroupB = /\.(?:B|C|NB)$/i.test(b.stripped_base_code);
      const grpTag = isGroupA ? "A" : isGroupB ? "B" : "";
      if (!grpTag) continue;
      const baseDiv = Math.max(b.base_qty, 1);
      for (const l of b.lines) {
        const cCode = String(l.comp_code || "").trim().toUpperCase();
        if (!EXTRACTION_ACCESSORY_ITEM_CODES.has(cCode)) continue;
        const perKit = Number(l.qty_per_base || 0) / baseDiv;
        if (perKit > 0 && !learnedAccQtyByGroupItem.has(`${grpTag}|${cCode}`)) {
          learnedAccQtyByGroupItem.set(`${grpTag}|${cCode}`, perKit);
        }
      }
    }
    const resolveEffectiveAccQtyPerKit = (setKey: string, groupCode: string, itemCode: string, defaultQty: number): number => {
      const codeUp = itemCode.toUpperCase();
      const ov = accQtyOverrides.get(`${setKey}|${codeUp}`);
      if (ov !== undefined && ov > 0) return ov;
      const grpTag = groupCode.endsWith(".A") ? "A" : "B";
      const learned = learnedAccQtyByGroupItem.get(`${grpTag}|${codeUp}`);
      if (learned !== undefined && learned > 0) return learned;
      if (codeUp === "TSBIA" || codeUp === "TSTB6") {
        return grpTag === "A" ? 32 : 48;
      }
      return defaultQty;
    };

    // Tinh chỉnh danh sách chosenBoms khi một mã chính vừa có BOM "BASE" vừa có các BOM biến thể "ACC:*":
    // tránh cộng trùng nếu BOM BASE không mang vật tư mã phụ hoặc trùng tổ hợp vật tư mã phụ với một BOM ACC:* đã có
    const bomAccessorySignature = (b: BomHeaderEntry): string =>
      b.lines
        .map((l) => String(l.comp_code || "").trim().toUpperCase())
        .filter((c) => EXTRACTION_ACCESSORY_ITEM_CODES.has(c))
        .sort()
        .join("+");

    for (const ctx of lineContexts.values()) {
      if (ctx.chosenBoms.length <= 1) continue;
      const accBoms = ctx.chosenBoms.filter((x) => Boolean(x.bom.detected_acc_variant));
      const otherBoms = ctx.chosenBoms.filter((x) => !x.bom.detected_acc_variant);
      if (accBoms.length > 0 && otherBoms.length > 0) {
        const coveredSigs = new Set(accBoms.map((x) => bomAccessorySignature(x.bom)).filter(Boolean));
        const keptOthers = otherBoms.filter((x) => {
          const sig = bomAccessorySignature(x.bom);
          // Nếu BOM gốc không có vật tư mã phụ (đã có các BOM ACC:* chứa đủ buffer + mã phụ) hoặc trùng chữ ký vật tư mã phụ -> bỏ qua để không tính trùng
          if (!sig || coveredSigs.has(sig)) return false;
          coveredSigs.add(sig);
          return true;
        });
        const finalList = [...accBoms, ...keptOthers].filter((x) => x.bom.lines.length > 0);
        if (finalList.length > 0) {
          const w = 1 / finalList.length;
          ctx.chosenBoms = finalList.map((x) => ({ bom: x.bom, weight: w }));
        }
      } else {
        const nonEmpty = ctx.chosenBoms.filter((x) => x.bom.lines.length > 0);
        if (nonEmpty.length > 0 && nonEmpty.length !== ctx.chosenBoms.length) {
          const w = 1 / nonEmpty.length;
          ctx.chosenBoms = nonEmpty.map((x) => ({ bom: x.bom, weight: w }));
        }
      }
    }

    // Phân rã đệ quy 1 thành phần xuống tận Nguyên liệu gốc (đồng bộ 100% với Tra cứu Định mức Nguyên liệu gốc Đa cấp & Where-Used BOM:
    // KHÔNG bỏ sót dòng vật tư cấp kèm / bao bì được đánh dấu is_bundled hoặc is_stocked = false để né trừ kho phòng sạch KHO-KIT)
    const explodeComponentToRoot = (
      comp: {
        component_item_id: string;
        comp_code: string;
        comp_name: string;
        comp_uom: string | null;
        comp_type: string | null;
        component_role?: string | null;
      },
      reqQty: number,
      reqUom: string,
      prodLabel: string,
      visited: Set<string>,
      depth: number
    ) => {
      if (!(reqQty > 0)) return;
      const compId = String(comp.component_item_id);
      if (depth < 5 && !visited.has(compId)) {
        const childKit = pickBestChildKitBom(compId, comp.comp_code);
        if (childKit && childKit.lines.length > 0 && !visited.has(childKit.product_item_id)) {
          const qtyInChildUom = convertQtyBetweenUoms(reqQty, reqUom, childKit.base_uom || reqUom);
          const ratio = qtyInChildUom / Math.max(childKit.base_qty, 1e-9);
          const nextVisited = new Set(visited);
          nextVisited.add(compId);
          nextVisited.add(childKit.product_item_id);
          for (const cl of childKit.lines) {
            const scrapFactor = 1 + Math.max(0, Number(cl.scrap_pct || 0)) / 100;
            const childQty = Number(cl.qty_per_base || 0) * ratio * scrapFactor;
            if (childQty <= 0) continue;
            explodeComponentToRoot(cl, childQty, cl.uom || cl.comp_uom || "ĐV", prodLabel, nextVisited, depth + 1);
          }
          return;
        }
        const childPrep = resolvePrepFormula(compId, comp.comp_code);
        if (childPrep && childPrep.lines.length > 0) {
          const qtyInChildUom = convertQtyBetweenUoms(reqQty, reqUom, childPrep.base_uom || reqUom);
          const ratio = qtyInChildUom / Math.max(childPrep.base_qty, 1e-9);
          const nextVisited = new Set(visited);
          nextVisited.add(compId);
          for (const fl of childPrep.lines) {
            const childQty = Number(fl.qty_per_base || 0) * ratio;
            if (childQty <= 0) continue;
            explodeComponentToRoot(fl, childQty, fl.uom || fl.comp_uom || "ĐV", prodLabel, nextVisited, depth + 1);
          }
          return;
        }
      }

      // Nút lá (Nguyên liệu gốc / Bao bì / Vật tư cấp kèm): chuẩn hóa về đơn vị gốc của vật tư để cộng gộp & đối chiếu tồn kho chính xác
      const targetUom = comp.comp_uom || reqUom || "ĐV";
      const normalizedQty = convertQtyBetweenUoms(reqQty, reqUom, targetUom);
      const isPkg = isPackagingComp(comp.component_role, comp.comp_type);
      addRequirement({
        component_item_id: compId,
        component_code: comp.comp_code,
        component_name: comp.comp_name,
        uom: targetUom,
        source_type: isPkg ? "PACKAGING" : "REAGENT",
        product_label: prodLabel,
        required_qty: normalizedQty,
        est_unit_price: isPkg ? 15000 : 240000,
      });
    };

    // Batch-fetch master.item cho toàn bộ vật tư mã phụ tách chiết và danh mục BOM mẫu chuẩn
    const lookupCodes = new Set<string>(Array.from(EXTRACTION_ACCESSORY_ITEM_CODES));
    const seedBySku = new Map<string, typeof DEFAULT_ABT_KIT_BOM_COMPONENTS>();
    for (const s of DEFAULT_ABT_KIT_BOM_COMPONENTS) {
      const k = s.parent_product_code.toUpperCase();
      const arr = seedBySku.get(k) ?? [];
      arr.push(s);
      seedBySku.set(k, arr);
    }
    for (const ln of orderLines) {
      const ctx = lineContexts.get(String(ln.id));
      const sku = ctx?.baseSku || String(ln.item_code || ln.kd_item_code || "").trim().toUpperCase();
      const hasKitBom = Boolean(ctx && ctx.chosenBoms.some((cb) => cb.bom.lines.length > 0));
      const topPrep = resolvePrepFormula(ln.item_id ? String(ln.item_id) : null, sku);
      const hasDbBom = hasKitBom || Boolean(topPrep && topPrep.lines.length > 0);
      if (!hasDbBom) {
        const seeds = seedBySku.get(sku) ?? [];
        for (const s of seeds) lookupCodes.add(s.component_code.toUpperCase());
      }
    }
    const masterByCode = new Map<string, any>();
    if (lookupCodes.size > 0) {
      const matchedItems = (
        await tx.query(
          `SELECT id, code, name, base_uom, item_type, kd_item_code
             FROM master.item
            WHERE upper(code) = ANY($1::text[])
               OR upper(COALESCE(kd_item_code, '')) = ANY($1::text[])
            ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END ASC`,
          [Array.from(lookupCodes)]
        )
      ).rows;
      for (const m of matchedItems) {
        if (m.code && !masterByCode.has(String(m.code).toUpperCase())) masterByCode.set(String(m.code).toUpperCase(), m);
        if (m.kd_item_code && !masterByCode.has(String(m.kd_item_code).toUpperCase())) {
          masterByCode.set(String(m.kd_item_code).toUpperCase(), m);
        }
      }
    }

    // Tính hệ số quy đổi đơn vị dòng Forecast sang đơn vị gốc của mã thành phẩm (tránh nhân trùng nếu dòng đã ghi sẵn theo base_uom)
    const resolveEffectiveKdFactor = (ln: any): number => {
      const lineUom = String(ln.kd_unit || "").trim().toLowerCase();
      const baseUom = String(ln.base_uom || "").trim().toLowerCase();
      const itemKdUom = String(ln.item_kd_unit || "").trim().toLowerCase();
      const factor = Number(ln.kd_unit_factor);
      if (lineUom && baseUom && lineUom === baseUom && itemKdUom && itemKdUom !== baseUom) {
        return 1;
      }
      return Number.isFinite(factor) && factor > 0 ? factor : 1;
    };

    for (const ln of orderLines) {
      const remQty = Number(ln.qty) - Number(ln.qty_delivered || 0);
      if (!(remQty > 0)) continue;
      const lineQty = remQty;
      const ctx = lineContexts.get(String(ln.id));
      const sku = ctx?.baseSku || String(ln.item_code || ln.kd_item_code || "").trim().toUpperCase();
      const accSet = ctx?.accSet ?? null;
      const isAliquoted = Boolean(ctx?.isAliquoted);
      const prodLabel = accSet ? `${sku}.${accSet.variant} (×${lineQty})` : `${sku} (×${lineQty})`;
      const effKdFactor = resolveEffectiveKdFactor(ln);

      const chosenBoms = (ctx?.chosenBoms ?? []).filter((cb) => cb.bom.lines.length > 0);
      const singleMatchingAccBom =
        accSet && chosenBoms.length === 1 && chosenBoms[0].bom.detected_acc_variant === accSet.variant.toUpperCase()
          ? chosenBoms[0].bom
          : null;
      const singleBomAccCodes = new Set(
        (singleMatchingAccBom?.lines ?? [])
          .map((l) => String(l.comp_code || "").trim().toUpperCase())
          .filter((c) => EXTRACTION_ACCESSORY_ITEM_CODES.has(c))
      );

      // 0. Nếu dòng Kit tách chiết máy có chọn Mã phụ cụ thể (accSet):
      //    - Nếu đã khớp đúng BOM riêng của mã phụ đó và BOM đã khai sẵn vật tư mã phụ (VD: 32 TSBIA), ưu tiên lấy định mức thực tế trong BOM (trừ khi có override trong kit.extraction_accessory_qty).
      //    - Nếu BOM là BOM chung chưa chứa mã vật tư đó, bổ sung đầy đủ vật tư của accSet.
      if (accSet) {
        for (const accItem of accSet.items) {
          const codeUp = accItem.code.toUpperCase();
          const hasExplicitOverride = accQtyOverrides.has(`${accSet.key}|${codeUp}`);
          if (singleMatchingAccBom && singleBomAccCodes.has(codeUp) && !hasExplicitOverride) {
            continue;
          }
          const qtyPerKit = hasExplicitOverride
            ? accQtyOverrides.get(`${accSet.key}|${codeUp}`)!
            : singleMatchingAccBom
              ? resolveEffectiveAccQtyPerKit(accSet.key, accSet.group, codeUp, accItem.qty)
              : accItem.qty;
          if (!Number.isFinite(qtyPerKit) || qtyPerKit <= 0) continue;
          const matchedAcc = masterByCode.get(codeUp);
          addRequirement({
            component_item_id: matchedAcc?.id ?? null,
            component_code: matchedAcc?.code ?? accItem.code,
            component_name: matchedAcc?.name ?? `${accItem.name} (Vật tư cấp kèm mã phụ ${accSet.variant})`,
            uom: matchedAcc?.base_uom || "Cái",
            source_type: "PACKAGING",
            product_label: prodLabel,
            required_qty: lineQty * qtyPerKit,
            est_unit_price: 25000,
          });
        }
      }

      // 1. Nổ định mức từ tập BOM đã khớp (hỗ trợ cả 1 BOM đơn lẻ hoặc phân bổ qua K BOM biến thể mã phụ của cùng mã chính)
      if (chosenBoms.length > 0) {
        let anyAccessoryInChosenBoms = false;
        for (const { bom: topKitBom, weight } of chosenBoms) {
          const rootVisited = new Set<string>([
            ...(ln.item_id ? [String(ln.item_id)] : []),
            topKitBom.product_item_id,
          ]);
          const itemBaseUom = String(ln.base_uom || ln.kd_unit || topKitBom.base_uom || "");
          const qtyInItemBase = lineQty * weight * effKdFactor;
          const qtyInBomBase = convertQtyBetweenUoms(qtyInItemBase, itemBaseUom, topKitBom.base_uom || itemBaseUom);

          for (const b of topKitBom.lines) {
            const compCodeUp = String(b.comp_code || "").trim().toUpperCase();
            const isExtAcc = EXTRACTION_ACCESSORY_ITEM_CODES.has(compCodeUp);
            if (isExtAcc) {
              anyAccessoryInChosenBoms = true;
              if (accSet) {
                const inChosenAccSet = accSet.items.some((it) => it.code.toUpperCase() === compCodeUp);
                const hasExplicitOverride = accQtyOverrides.has(`${accSet.key}|${compCodeUp}`);
                // Bỏ qua nếu vật tư thuộc biến thể khác, hoặc đã được nạp ở Bước 0
                if (!singleMatchingAccBom || !inChosenAccSet || hasExplicitOverride) {
                  continue;
                }
              }
            }
            const perBaseQty =
              isAliquoted && Number(b.qty_per_base_aliquoted) > 0
                ? Number(b.qty_per_base_aliquoted)
                : Number(b.qty_per_base);
            const reqQty = kitBomLineRequirement({
              forecastQty: qtyInBomBase,
              kdUnitFactor: 1,
              bomBaseQty: topKitBom.base_qty,
              qtyPerBase: perBaseQty,
              scrapPct: b.scrap_pct,
            });
            if (reqQty <= 0) continue;
            explodeComponentToRoot(b, reqQty, b.uom || b.comp_uom || "ĐV", prodLabel, rootVisited, 1);
          }
        }

        // Trường hợp Kit tách chiết máy dùng 1 BOM chung (chỉ chứa hóa chất + vỏ hộp, không gắn cứng đĩa/strip/tipcomb trong kit.bom_line)
        // và dòng Forecast không chỉ định lẻ 1 mã phụ -> phân bổ đều nhu cầu vật tư cấp kèm qua các bộ mã phụ hợp lệ của nhóm đó
        if (!accSet && !anyAccessoryInChosenBoms && ctx?.effectiveGroupSku && isExtractionAccessoryProduct(ctx.effectiveGroupSku)) {
          const allowedSets = accessorySetsForProduct(ctx.effectiveGroupSku);
          if (allowedSets.length > 0) {
            const setWeight = 1 / allowedSets.length;
            for (const s of allowedSets) {
              for (const accItem of s.items) {
                const codeUp = accItem.code.toUpperCase();
                const qtyPerKit = resolveEffectiveAccQtyPerKit(s.key, s.group, codeUp, accItem.qty);
                if (!Number.isFinite(qtyPerKit) || qtyPerKit <= 0) continue;
                const matchedAcc = masterByCode.get(codeUp);
                addRequirement({
                  component_item_id: matchedAcc?.id ?? null,
                  component_code: matchedAcc?.code ?? accItem.code,
                  component_name: matchedAcc?.name ?? accItem.name,
                  uom: matchedAcc?.base_uom || "pcs",
                  source_type: "PACKAGING",
                  product_label: prodLabel,
                  required_qty: lineQty * setWeight * qtyPerKit,
                  est_unit_price: 25000,
                });
              }
            }
          }
        }
        continue;
      }

      const topPrepFormula = resolvePrepFormula(ln.item_id ? String(ln.item_id) : null, sku);
      if (topPrepFormula && topPrepFormula.lines.length > 0) {
        const rootVisited = new Set<string>(ln.item_id ? [String(ln.item_id)] : []);
        const itemBaseUom = String(ln.base_uom || ln.kd_unit || topPrepFormula.base_uom || "");
        const qtyInItemBase = lineQty * effKdFactor;
        const qtyInFormulaBase = convertQtyBetweenUoms(qtyInItemBase, itemBaseUom, topPrepFormula.base_uom || itemBaseUom);

        for (const f of topPrepFormula.lines) {
          const reqQty = kitBomLineRequirement({
            forecastQty: qtyInFormulaBase,
            kdUnitFactor: 1,
            bomBaseQty: topPrepFormula.base_qty,
            qtyPerBase: f.qty_per_base,
            scrapPct: 0,
          });
          if (reqQty <= 0) continue;
          explodeComponentToRoot(f, reqQty, f.uom || f.comp_uom || "ĐV", prodLabel, rootVisited, 1);
        }
        continue;
      }

      // 2. Kiểm tra danh mục BOM mẫu chuẩn (`DEFAULT_ABT_KIT_BOM_COMPONENTS`)
      const seedMatches = seedBySku.get(sku) ?? [];
      if (seedMatches.length > 0) {
        for (const s of seedMatches) {
          const matchedComp = masterByCode.get(s.component_code.toUpperCase());
          const isPkg = isPackagingComp(null, matchedComp?.item_type);
          addRequirement({
            component_item_id: matchedComp?.id ?? null,
            component_code: matchedComp?.code ?? s.component_code,
            component_name: matchedComp?.name ?? s.component_name,
            uom: matchedComp?.base_uom ?? s.unit ?? "Hộp",
            source_type: isPkg ? "PACKAGING" : "REAGENT",
            product_label: prodLabel,
            required_qty: lineQty * Number(s.quantity_per_kit || 1),
            est_unit_price: 165000,
          });
        }
        continue;
      }

      // 3. Chưa có định mức (không có BOM trong DB, không có BOM mẫu): liệt kê để bổ sung BOM
      productsWithoutBom.push({
        line_no: Number(ln.line_no),
        product_code: accSet ? `${sku}.${accSet.variant}` : sku,
        product_name: ln.kd_item_name ?? ln.item_name ?? null,
        qty: lineQty,
        unit: ln.kd_unit ?? ln.base_uom ?? null,
        reason: ln.item_id ? "NO_BOM" : "NO_ITEM",
      });
    }
  }

  // Đối chiếu Tồn kho khả dụng (Kho Phòng + Kho Tổng) & PR/PO đang mở theo batch (gộp cả trường hợp master.item có nhiều ID trùng mã vật tư)
  const allAggCodes = Array.from(
    new Set(
      Array.from(aggMap.values())
        .map((e) => String(e.component_code || "").trim().toUpperCase())
        .filter(Boolean)
    )
  );
  const resolvedIdByCode = new Map<string, string>();
  const allIdsByCode = new Map<string, Set<string>>();
  const pushCodeId = (codeKey: string, id: string) => {
    if (!codeKey || !id) return;
    let s = allIdsByCode.get(codeKey);
    if (!s) {
      s = new Set<string>();
      allIdsByCode.set(codeKey, s);
    }
    s.add(id);
  };

  for (const e of aggMap.values()) {
    const cUp = String(e.component_code || "").trim().toUpperCase();
    if (cUp && e.component_item_id) {
      resolvedIdByCode.set(cUp, e.component_item_id);
      pushCodeId(cUp, e.component_item_id);
    }
  }

  if (allAggCodes.length > 0) {
    const foundRows = (
      await tx.query(
        `SELECT id, code, kd_item_code, status
           FROM master.item
          WHERE upper(trim(code)) = ANY($1::text[])
             OR upper(trim(COALESCE(kd_item_code, ''))) = ANY($1::text[])
          ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END ASC`,
        [allAggCodes]
      )
    ).rows;
    for (const r of foundRows) {
      const c1 = r.code ? String(r.code).trim().toUpperCase() : "";
      const c2 = r.kd_item_code ? String(r.kd_item_code).trim().toUpperCase() : "";
      if (c1) {
        if (!resolvedIdByCode.has(c1)) resolvedIdByCode.set(c1, r.id);
        pushCodeId(c1, r.id);
      }
      if (c2) {
        if (!resolvedIdByCode.has(c2)) resolvedIdByCode.set(c2, r.id);
        pushCodeId(c2, r.id);
      }
    }
  }

  const allComponentItemIds = Array.from(
    new Set([
      ...Array.from(aggMap.values())
        .map((e) => e.component_item_id)
        .filter((id): id is string => Boolean(id)),
      ...Array.from(allIdsByCode.values()).flatMap((s) => Array.from(s)),
    ])
  );

  const stockByItemId = new Map<string, { dept: number; hub: number }>();
  const openPrByItemId = new Map<string, number>();
  const openPoByItemId = new Map<string, number>();

  if (allComponentItemIds.length > 0) {
    const todayIso = vnToday();
    const stockRows = (
      await tx.query(
        `SELECT
           b.item_id,
           COALESCE(sum(b.qty_on_hand - b.qty_reserved) FILTER (
             WHERE ($2::uuid IS NOT NULL AND loc.warehouse_id = $2)
               AND loc.is_quarantine = false
               AND COALESCE(lot.status, 'RELEASED') = 'RELEASED'
               AND (lot.expiry_date IS NULL OR lot.expiry_date >= $3::date)
               AND (b.qty_on_hand - b.qty_reserved) > 0
           ), 0)::float AS dept_avail,
           COALESCE(sum(b.qty_on_hand - b.qty_reserved) FILTER (
             WHERE wh.code = 'KHO-TONG'
               AND loc.is_quarantine = false
               AND COALESCE(lot.status, 'RELEASED') = 'RELEASED'
               AND (lot.expiry_date IS NULL OR lot.expiry_date >= $3::date)
               AND (b.qty_on_hand - b.qty_reserved) > 0
           ), 0)::float AS hub_avail
         FROM inv.stock_balance b
         JOIN master.location loc ON loc.id = b.location_id
         JOIN master.warehouse wh ON wh.id = loc.warehouse_id
         LEFT JOIN inv.lot lot ON lot.id = b.lot_id
        WHERE b.item_id = ANY($1::uuid[]) AND b.qty_on_hand > 0
        GROUP BY b.item_id`,
        [allComponentItemIds, deptWh?.id ?? null, todayIso]
      )
    ).rows;
    for (const r of stockRows) {
      stockByItemId.set(r.item_id, { dept: Number(r.dept_avail ?? 0), hub: Number(r.hub_avail ?? 0) });
    }

    const prRows = (
      await tx.query(
        `SELECT prl.item_id, COALESCE(sum(prl.qty - prl.qty_ordered), 0)::float AS open_pr
           FROM purchase.purchase_request_line prl
           JOIN purchase.purchase_request pr ON pr.id = prl.pr_id
          WHERE prl.item_id = ANY($1::uuid[])
            AND pr.status IN ('SUBMITTED', 'PENDING_BOD', 'APPROVED')
            AND prl.qty > prl.qty_ordered
          GROUP BY prl.item_id`,
        [allComponentItemIds]
      )
    ).rows;
    for (const r of prRows) openPrByItemId.set(r.item_id, Number(r.open_pr ?? 0));

    const poRows = (
      await tx.query(
        `SELECT pol.item_id, COALESCE(sum(pol.qty_ordered - pol.qty_received), 0)::float AS open_po
           FROM purchase.purchase_order_line pol
           JOIN purchase.purchase_order po ON po.id = pol.po_id
          WHERE pol.item_id = ANY($1::uuid[])
            AND po.status IN ('ISSUED', 'PARTIALLY_RECEIVED')
            AND pol.qty_ordered > pol.qty_received
          GROUP BY pol.item_id`,
        [allComponentItemIds]
      )
    ).rows;
    for (const r of poRows) openPoByItemId.set(r.item_id, Number(r.open_po ?? 0));
  }

  const components: ForecastMrpComponentLine[] = [];
  for (const entry of aggMap.values()) {
    const codeUp = String(entry.component_code || "").trim().toUpperCase();
    const itemId = entry.component_item_id ?? resolvedIdByCode.get(codeUp) ?? null;
    const candidateIds = Array.from(
      new Set([
        ...(itemId ? [itemId] : []),
        ...Array.from(allIdsByCode.get(codeUp) ?? []),
      ])
    );

    let deptAvail = 0;
    let hubAvail = 0;
    let openPrPo = 0;
    for (const cid of candidateIds) {
      const st = stockByItemId.get(cid);
      if (st) {
        deptAvail += st.dept;
        hubAvail += st.hub;
      }
      openPrPo += (openPrByItemId.get(cid) ?? 0) + (openPoByItemId.get(cid) ?? 0);
    }

    const grossReqRounded = Number(entry.gross_required_qty.toFixed(4));
    const totalAvail = Number((deptAvail + hubAvail).toFixed(4));
    const netShortage = Math.max(0, Number((grossReqRounded - totalAvail - openPrPo).toFixed(4)));

    components.push({
      component_item_id: itemId,
      component_code: entry.component_code,
      component_name: entry.component_name,
      uom: entry.uom,
      source_type: entry.source_type,
      used_by_products: Array.from(entry.used_by_products),
      gross_required_qty: grossReqRounded,
      dept_available_qty: Number(deptAvail.toFixed(4)),
      hub_available_qty: Number(hubAvail.toFixed(4)),
      total_available_qty: totalAvail,
      open_pr_po_qty: Number(openPrPo.toFixed(4)),
      net_shortage_qty: netShortage,
      est_unit_price: entry.est_unit_price,
    });
  }

  // Sắp xếp: Ưu tiên hiển thị các vật tư đang THIẾU (`net_shortage_qty > 0`) lên đầu
  components.sort((a, b) => b.net_shortage_qty - a.net_shortage_qty || a.component_code.localeCompare(b.component_code));

  const linkedPrs = (
    await tx.query(
      `SELECT id, code, status, priority, needed_by::text AS needed_by, reason, created_at
         FROM purchase.purchase_request
        WHERE (purpose_entity_type = 'INTERNAL_ORDER' AND purpose_entity_id = $1)
           OR reason ILIKE '%' || $2 || '%'
        ORDER BY created_at DESC`,
      [order.id, order.kd_po_code]
    )
  ).rows;

  return {
    order_id: order.id,
    order_code: order.code,
    kd_po_code: order.kd_po_code,
    org_unit_code: order.org_unit_code,
    org_unit_name: order.org_unit_name,
    module_key: moduleKey,
    department_warehouse_code: deptWh?.code ?? "KHO-TONG",
    components,
    shortage_count: components.filter((c) => c.net_shortage_qty > 0).length,
    product_line_count: orderLines.length,
    products_without_bom: productsWithoutBom,
    linked_prs: linkedPrs,
  };
}

const createPrFromOrderMrpSchema = z.object({
  order_id: z.string().uuid(),
  mode: z.enum(["SHORTAGE_ONLY", "FULL_GROSS"]).default("SHORTAGE_ONLY"),
  safety_buffer_pct: z.coerce.number().min(0).max(100).default(0),
});

/**
 * 1-Click Phát hành Phiếu Đề nghị Mua hàng (`purchase.purchase_request` / `PR...`)
 * từ Bảng Nổ BOM & Dự trù Nguyên liệu (MRP) của Đơn Nội Bộ / Forecast Quý chuyển thẳng sang `Cung Ứng NVL`.
 */
export async function createPrFromOrderMrp(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhereOneOf(tx, actor, ["intake.order.view", "analytics.view", "purchase.pr.create"]);
  const d = parseInput(createPrFromOrderMrpSchema, input);

  const mrp = await getInternalOrderForecastMrp(tx, actor, d.order_id);
  const order = (await tx.query("SELECT * FROM intake.internal_order WHERE id = $1", [d.order_id])).rows[0];
  if (!order) throw notFound("Đơn nội bộ / Forecast");

  const targetWh =
    (
      await tx.query(
        "SELECT id, code FROM master.warehouse WHERE owner_org_unit_id = $1 AND status = 'ACTIVE' ORDER BY code LIMIT 1",
        [order.org_unit_id]
      )
    ).rows[0] ??
    (await tx.query("SELECT id, code FROM master.warehouse WHERE code = 'KHO-TONG' AND status = 'ACTIVE' LIMIT 1")).rows[0];
  if (!targetWh) throw invalid("Không tìm thấy kho nhận để lập PR dự trù nguyên liệu.");

  const bufferMultiplier = 1 + d.safety_buffer_pct / 100;
  const targetLines = mrp.components
    .map((c) => {
      const baseQty = d.mode === "SHORTAGE_ONLY" ? c.net_shortage_qty : c.gross_required_qty;
      return {
        ...c,
        request_qty: Number((baseQty * bufferMultiplier).toFixed(4)),
      };
    })
    .filter((c) => c.request_qty > 0);

  // Nếu chọn SHORTAGE_ONLY nhưng tất cả vật tư đều đủ tồn kho, fallback lấy toàn bộ nhu cầu Gross để dự trù bù tồn kho Quý
  const finalLines =
    targetLines.length > 0
      ? targetLines
      : mrp.components.map((c) => ({
          ...c,
          request_qty: Number((c.gross_required_qty * bufferMultiplier).toFixed(4)),
        })).filter((c) => c.request_qty > 0);

  if (finalLines.length === 0) {
    throw invalid("Chưa có dòng nguyên vật liệu nào sau khi nổ BOM để tạo PR dự trù mua hàng.");
  }

  const resolvedPrLines: Array<{ item_id: string; qty: number; uom: string; est_price: number; notes: string }> = [];

  for (const ln of finalLines) {
    let itemId = ln.component_item_id;
    if (!itemId) {
      const itemType = ln.source_type === "PACKAGING" ? "PACKAGING" : "RAW_CHEMICAL";
      const createdItem = (
        await tx.query(
          `INSERT INTO master.item (code, name, item_type, base_uom, is_purchasable, status)
           VALUES ($1, $2, $3, $4, true, 'ACTIVE')
           ON CONFLICT (code) DO UPDATE SET is_purchasable = true, status = 'ACTIVE'
           RETURNING id`,
          [ln.component_code, ln.component_name, itemType, ln.uom || "Hộp"]
        )
      ).rows[0];
      itemId = createdItem.id;
    } else {
      await tx.query("UPDATE master.item SET is_purchasable = true WHERE id = $1", [itemId]);
    }

    resolvedPrLines.push({
      item_id: itemId!,
      qty: ln.request_qty,
      uom: ln.uom || "Hộp",
      est_price: ln.est_unit_price || 180000,
      notes: `Dự trù NVL theo ${order.kd_po_code} (Phục vụ: ${ln.used_by_products.join(", ")})`,
    });
  }

  const pr = await createRequest(tx, actor, {
    org_unit_id: order.org_unit_id,
    target_warehouse_id: targetWh.id,
    needed_by: order.committed_date || order.requested_date || addDays(vnToday(), 14),
    reason: `[Dự trù NVL Forecast / Đơn ${order.kd_po_code}] Nổ BOM tại ${mrp.org_unit_name} (${resolvedPrLines.length} mã vật tư)`,
    purpose_entity_type: "INTERNAL_ORDER",
    purpose_entity_id: order.id,
    lines: resolvedPrLines,
  });

  await tx.query("UPDATE purchase.purchase_request SET status = 'SUBMITTED', priority = 'HIGH', version = version + 1 WHERE id = $1", [
    pr.id,
  ]);

  return {
    pr_id: pr.id,
    pr_code: pr.code,
    line_count: resolvedPrLines.length,
    warehouse_code: targetWh.code,
    message: `Đã phát hành Phiếu Đề nghị Mua hàng ${pr.code} (${resolvedPrLines.length} dòng vật tư) từ ${mrp.org_unit_name} sang Phòng Cung ứng NVL.`,
  };
}

const createFromDxknmSchema = z.object({
  proposal_code: z.string().trim().min(1),
  title: z.string().trim().optional().nullable(),
  requester_name: z.string().trim().optional().nullable(),
  requester_dept: z.string().trim().optional().nullable(),
  needed_by_date: z.string().trim().optional().nullable(),
  summary_reason: z.string().trim().optional().nullable(),
  batch_or_project_ref: z.string().trim().optional().nullable(),
  line_items: z
    .array(
      z.object({
        itemName: z.string().trim().min(1),
        specification: z.string().trim().optional().nullable(),
        quantity: z.coerce.number().positive().default(1),
        unitPrice: z.coerce.number().min(0).optional().default(0),
      })
    )
    .default([]),
});

function extractCandidateItemCode(rawItemName: string): { codeCandidate: string | null; nameCandidate: string } {
  const raw = String(rawItemName || "").trim();
  const bracketMatch = raw.match(/^\[\s*([A-Za-z0-9._/-]+)\s*\]\s*(.*)$/);
  if (bracketMatch) {
    return {
      codeCandidate: bracketMatch[1].trim(),
      nameCandidate: (bracketMatch[2] || bracketMatch[1]).trim(),
    };
  }
  const dashMatch = raw.match(/^([A-Za-z]{2,8}-[A-Za-z0-9._/-]+)\s*(?:[-–—:]\s*(.*))?$/);
  if (dashMatch) {
    return {
      codeCandidate: dashMatch[1].trim(),
      nameCandidate: (dashMatch[2] || dashMatch[1]).trim(),
    };
  }
  return {
    codeCandidate: null,
    nameCandidate: raw,
  };
}

/**
 * Khi Anh Đoàn Hồng Sơn kiểm tra phiếu Đề xuất Xuất Kho Nhà Máy (DXKNM) mà hàng chưa có sẵn trong kho:
 * - Tự động đối chiếu các dòng hàng trên phiếu đề xuất với danh mục `master.item`.
 * - Khởi tạo Đơn nội bộ (`intake.internal_order`) cho từng phân hệ sản xuất (`KIT`, `OLIGO`, `DEVICE`).
 * - Tự động phát hành Lệnh sản xuất (`kit.production_order` MO..., `oligo.oligo_order`, `device.device_order`) cho các mặt hàng đã có BOM/Routing hiệu lực.
 */
export async function createProductionFromDxknmProposal(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhere(tx, actor, "intake.order.view");
  const d = parseInput(createFromDxknmSchema, input);

  type MatchedLine = {
    item_id: string;
    item_code: string;
    item_name: string;
    domain_key: "KIT" | "OLIGO" | "DEVICE";
    qty: number;
    unit_price: number;
    specification: string;
  };

  const matchedLines: MatchedLine[] = [];
  const unmatchedItems: string[] = [];

  for (const li of d.line_items) {
    const { codeCandidate, nameCandidate } = extractCandidateItemCode(li.itemName);
    const found = (
      await tx.query(
        `SELECT i.id, i.code, i.name, i.item_type, i.base_uom, i.kd_item_code,
                CASE
                  WHEN i.item_type = 'DEVICE'
                    OR i.code LIKE 'THE-%' OR i.code LIKE 'MPS-%' OR i.code LIKE 'MBC-%' OR i.code LIKE 'EQ-%' OR i.code LIKE 'DEV-%'
                    OR EXISTS (SELECT 1 FROM device.device_model dm WHERE dm.item_id = i.id OR upper(dm.code) = upper(i.code)) THEN 'DEVICE'
                  WHEN i.item_type = 'OLIGO_SERVICE'
                    OR i.code LIKE 'OLG-%' OR i.code LIKE 'OLI-%' OR i.code LIKE 'PRI-%' OR i.code LIKE 'PRB-%'
                    OR i.code LIKE 'PRIMER-%' OR i.code LIKE 'PROBE-%' THEN 'OLIGO'
                  ELSE 'KIT'
                END AS domain_key
           FROM master.item i
          WHERE i.status = 'ACTIVE'
            AND (
              ($1::text IS NOT NULL AND (upper(i.code) = upper($1) OR upper(i.kd_item_code) = upper($1)))
              OR upper(i.code) = upper($2)
              OR upper(i.kd_item_code) = upper($2)
              OR upper(i.name) = upper($2)
              OR ($3::text <> '' AND upper(i.name) = upper($3))
              OR ($3::text <> '' AND i.name ILIKE '%' || $3 || '%')
            )
          ORDER BY
            CASE
              WHEN $1::text IS NOT NULL AND (upper(i.code) = upper($1) OR upper(i.kd_item_code) = upper($1)) THEN 0
              WHEN upper(i.code) = upper($2) OR upper(i.kd_item_code) = upper($2) THEN 1
              WHEN upper(i.name) = upper($2) OR ($3::text <> '' AND upper(i.name) = upper($3)) THEN 2
              ELSE 3
            END,
            (i.item_type IN ('FINISHED_KIT', 'SEMI_FINISHED', 'DEVICE', 'OLIGO_SERVICE')) DESC,
            i.created_at ASC
          LIMIT 1`,
        [codeCandidate, li.itemName.trim(), nameCandidate]
      )
    ).rows[0];

    if (found) {
      matchedLines.push({
        item_id: found.id,
        item_code: found.code,
        item_name: found.name,
        domain_key: (found.domain_key as "KIT" | "OLIGO" | "DEVICE") || "KIT",
        qty: Math.max(1, Number(li.quantity) || 1),
        unit_price: Math.max(0, Number(li.unitPrice) || 0),
        specification: String(li.specification || "").trim(),
      });
    } else {
      unmatchedItems.push(li.itemName);
    }
  }

  const byDomain = new Map<"KIT" | "OLIGO" | "DEVICE", MatchedLine[]>();
  for (const ml of matchedLines) {
    const arr = byDomain.get(ml.domain_key) || [];
    arr.push(ml);
    byDomain.set(ml.domain_key, arr);
  }

  const internalOrderCodes: string[] = [];
  const productionOrderCodes: string[] = [];
  const dispatchWarnings: string[] = [];

  const reqLabel = [d.requester_dept, d.requester_name].filter(Boolean).join(" — ") || "Đề xuất nội bộ";
  const noteParts = [
    `[Đề xuất ${d.proposal_code}]`,
    d.title ? d.title : null,
    d.batch_or_project_ref ? `(Mã tham chiếu: ${d.batch_or_project_ref})` : null,
    d.summary_reason ? `— ${d.summary_reason}` : null,
  ].filter(Boolean);

  for (const [domainKey, lines] of byDomain.entries()) {
    const poCode = byDomain.size > 1 ? `PO-${d.proposal_code}-${domainKey}` : `PO-${d.proposal_code}`;
    const internalOrder = await createInternalOrderManual(tx, actor, {
      target_module: domainKey,
      kd_po_code: poCode,
      kd_so_code: d.proposal_code,
      ship_mode: "TO_KD",
      customer_name: reqLabel,
      requested_date: d.needed_by_date && /^\d{4}-\d{2}-\d{2}$/.test(d.needed_by_date) ? d.needed_by_date : addDays(vnToday(), 7),
      notes: noteParts.join(" "),
      auto_accept: true,
      lines: lines.map((l) => ({
        item_id: l.item_id,
        qty: l.qty,
        transfer_price: l.unit_price,
      })),
    });
    internalOrderCodes.push(internalOrder.code);

    const ioLines = (
      await tx.query("SELECT id, line_no, kd_item_code FROM intake.internal_order_line WHERE order_id = $1 ORDER BY line_no ASC", [
        internalOrder.id,
      ])
    ).rows;

    for (let i = 0; i < ioLines.length; i++) {
      const ioLine = ioLines[i];
      const spName = `sp_dxknm_dispatch_${domainKey}_${i}`;
      await tx.query(`SAVEPOINT ${spName}`);
      try {
        const dispatched = await dispatchInternalOrderLineToProduction(tx, actor, {
          order_id: internalOrder.id,
          line_id: ioLine.id,
          qty: lines[i]?.qty,
        });
        await tx.query(`RELEASE SAVEPOINT ${spName}`);
        if (dispatched?.order_code && !productionOrderCodes.includes(dispatched.order_code)) {
          productionOrderCodes.push(dispatched.order_code);
        }
      } catch (err: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${spName}`).catch(() => {});
        dispatchWarnings.push(`${ioLine.kd_item_code}: ${err?.message || "Chưa đủ BOM/Routing hiệu lực để phát hành tự động"}`);
      }
    }
  }

  return {
    proposal_code: d.proposal_code,
    matched_count: matchedLines.length,
    unmatched_items: unmatchedItems,
    internal_order_codes: internalOrderCodes,
    production_order_codes: productionOrderCodes,
    dispatch_warnings: dispatchWarnings,
    message:
      productionOrderCodes.length > 0
        ? `Đã tạo Đơn nội bộ (${internalOrderCodes.join(", ")}) và phát hành Lệnh sản xuất (${productionOrderCodes.join(", ")}) từ đề xuất ${d.proposal_code}.`
        : internalOrderCodes.length > 0
          ? `Đã tạo Đơn nội bộ (${internalOrderCodes.join(", ")}) từ đề xuất ${d.proposal_code}. Vui lòng vào phân hệ Sản xuất để hoàn tất phát hành Lệnh sản xuất.`
          : `Đã ghi nhận yêu cầu tạo Lệnh sản xuất cho đề xuất ${d.proposal_code}. Vui lòng chọn mã thành phẩm trong phân hệ Sản xuất Kit để phát hành lệnh.`,
  };
}

