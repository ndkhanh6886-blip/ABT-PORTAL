import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { writeAudit } from "../core/audit";
import { authorize, type AuthzActor } from "../core/authz";
import { conflict, FactoryError, invalid, notFound } from "../core/errors";
import { nextNumber } from "../core/numbering";
import { parseInput } from "../core/records";
import { defineMachine, runTransition } from "../core/stateMachine";
import { evaluateResult, overallResult, type ParameterSpec } from "./evaluate";
import { raiseDeviation } from "./incidents";
import { assertUsable } from "../asset/service";
import "./permissions";

type QcStatus = "PLANNED" | "IN_PROGRESS" | "RESULTS_ENTERED" | "REVIEWED" | "CANCELLED";
export interface QcTest {
  id: string;
  code: string;
  entity_type: string;
  entity_id: string;
  spec_id: string;
  test_kind: string;
  status: QcStatus;
  analyst_id: number | null;
  reviewer_id: number | null;
  overall_result: "PASS" | "FAIL" | null;
  version: number;
}

export interface SpecParameter extends ParameterSpec {
  derived_metric: string | null;
  oligo_purifications: string[] | null;
}

/**
 * What a module tells QA/QC about the things it sends for testing (a sequence, a device unit …):
 * a label, which parameters apply, values the server derives itself, reference data for the analyst,
 * and what happens to the subject when the test is reviewed or cancelled. QMS never imports the modules.
 */
export interface QcSubjectHandler {
  label(tx: Tx, entityId: string): Promise<string>;
  applicable?(tx: Tx, entityId: string, params: SpecParameter[]): Promise<SpecParameter[]>;
  derive?(tx: Tx, entityId: string, param: SpecParameter, entered: number | null | undefined): Promise<{ value: number; observed: number | null }>;
  reference?(tx: Tx, entityId: string): Promise<Record<string, unknown>>;
  onResultsSubmitted?(tx: Tx, actor: AuthzActor, test: QcTest): Promise<void>;
  onReviewed?(tx: Tx, actor: AuthzActor, test: QcTest): Promise<void>;
  onReturned?(tx: Tx, actor: AuthzActor, test: QcTest, reason: string): Promise<void>;
  onCancelled?(tx: Tx, actor: AuthzActor, test: QcTest, reason: string): Promise<void>;
}
const subjects = new Map<string, QcSubjectHandler>();
export function registerQcSubject(entityType: string, handler: QcSubjectHandler) {
  subjects.set(entityType, handler);
}

async function specParameters(tx: Tx, test: Pick<QcTest, "spec_id" | "entity_type" | "entity_id">): Promise<SpecParameter[]> {
  const all: SpecParameter[] = (await tx.query("SELECT * FROM qms.qc_spec_parameter WHERE spec_id = $1 ORDER BY seq", [test.spec_id])).rows;
  const h = subjects.get(test.entity_type);
  return h?.applicable ? h.applicable(tx, test.entity_id, all) : all;
}
async function results(tx: Tx, testId: string) {
  return (await tx.query("SELECT parameter_id, passed FROM qms.qc_result WHERE test_id = $1", [testId])).rows;
}

/** What the failure is about, for the deviation / NCR (lot and item when the test is on a lot). */
async function subjectOf(tx: Tx, test: QcTest) {
  if (test.entity_type === "PRODUCTION_ORDER") {
    const po = (
      await tx.query(
        `SELECT po.code AS po_code, l.id, l.code, l.item_id, i.code AS item_code
           FROM kit.production_order po
           LEFT JOIN inv.lot l ON l.id = po.lot_id
           LEFT JOIN master.item i ON i.id = COALESCE(l.item_id, po.product_item_id)
          WHERE po.id = $1`,
        [test.entity_id]
      )
    ).rows[0];
    if (po?.id) {
      return { item_id: po.item_id, lot_id: po.id, label: `lô ${po.code} (${po.item_code})` };
    }
  }
  if (test.entity_type !== "LOT") {
    const h = subjects.get(test.entity_type);
    return { item_id: null, lot_id: null, label: h ? await h.label(tx, test.entity_id) : `${test.entity_type} ${test.entity_id}` };
  }
  const lot = (await tx.query("SELECT l.id, l.code, l.item_id, i.code AS item_code FROM inv.lot l JOIN master.item i ON i.id = l.item_id WHERE l.id = $1", [test.entity_id])).rows[0];
  return { item_id: lot.item_id, lot_id: lot.id, label: `lô ${lot.code} (${lot.item_code})` };
}

/**
 * The department a QC test belongs to: the department of what is tested. Kit order (or the finished lot of a Kit
 * order) → that order's department; Oligo sequence → its Oligo department; device unit → its assembly order's
 * department; any other lot (incoming material / IQC) or a record that cannot be traced → Phòng QA/QC (P-QA).
 * Used for authorization of the test's actions and for who is notified ("Kết quả kiểm nghiệm chờ xem xét"):
 * holders in that department (and its teams) plus QA/QC roles, never the heads of other departments.
 */
export async function qcTestOrgUnit(tx: Tx, test: Pick<QcTest, "entity_type" | "entity_id">): Promise<string | null> {
  const id = String(test.entity_id);
  let unit: string | null | undefined = null;
  if (test.entity_type === "PRODUCTION_ORDER") {
    unit = (await tx.query("SELECT org_unit_id FROM kit.production_order WHERE id::text = $1", [id])).rows[0]?.org_unit_id;
  } else if (test.entity_type === "OLIGO_SEQUENCE") {
    unit = (await tx.query("SELECT org_unit_id FROM oligo.oligo_sequence WHERE id::text = $1", [id])).rows[0]?.org_unit_id;
  } else if (test.entity_type === "DEVICE_UNIT") {
    unit = (
      await tx.query("SELECT o.org_unit_id FROM device.device_unit u JOIN device.device_order o ON o.id = u.order_id WHERE u.id::text = $1", [id])
    ).rows[0]?.org_unit_id;
  } else if (test.entity_type === "LOT") {
    unit = (
      await tx.query("SELECT org_unit_id FROM kit.production_order WHERE lot_id::text = $1 ORDER BY created_at DESC LIMIT 1", [id])
    ).rows[0]?.org_unit_id;
  }
  if (unit) return unit;
  return (await tx.query("SELECT id FROM core.org_unit WHERE code = 'P-QA' LIMIT 1")).rows[0]?.id ?? null;
}

export const qcTestMachine = defineMachine<QcStatus, QcTest>({
  entityType: "qc_test",
  table: "qms.qc_test",
  scopeOf: (row, tx) => qcTestOrgUnit(tx, row),
  states: ["PLANNED", "IN_PROGRESS", "RESULTS_ENTERED", "REVIEWED", "CANCELLED"],
  terminal: ["REVIEWED", "CANCELLED"],
  transitions: [
    { action: "start", from: "PLANNED", to: "IN_PROGRESS", permission: "qms.qc.analyze", patch: ({ actor }) => ({ analyst_id: actor.userId }) },
    {
      action: "submit_results",
      from: "IN_PROGRESS",
      to: "RESULTS_ENTERED",
      permission: "qms.qc.analyze",
      guards: [
        { code: "NOT_ANALYST", message: "Chỉ người đang kiểm nghiệm phiếu này mới gửi kết quả.", check: ({ actor, row }) => row.analyst_id === actor.userId },
        {
          code: "MISSING_RESULTS",
          message: "Còn chỉ tiêu bắt buộc chưa có kết quả.",
          check: async ({ tx, row }) => overallResult(await specParameters(tx, row), await results(tx, row.id)).missing.length === 0,
        },
        {
          code: "SYSTEM_SUITABILITY_FAILED",
          message: "Mẫu chuẩn đối chứng (System Suitability) không đạt giới hạn cho phép; kết quả kiểm nghiệm không hợp lệ.",
          check: async ({ tx, row }) =>
            !(await tx.query("SELECT 1 FROM qms.reference_standard_usage WHERE test_id = $1 AND passed = false LIMIT 1", [row.id])).rowCount,
        },
      ],
      patch: async ({ tx, row }) => ({ overall_result: overallResult(await specParameters(tx, row), await results(tx, row.id)).result }),
      effects: async ({ tx, actor, updated }) => {
        await subjects.get(updated.entity_type)?.onResultsSubmitted?.(tx, actor, updated);
      },
    },
    {
      action: "review",
      from: "RESULTS_ENTERED",
      to: "REVIEWED",
      permission: "qms.qc.review",
      signature: "REVIEWED",
      guards: [
        {
          code: "SAME_PERSON",
          message: "Người duyệt kết quả phải khác người kiểm nghiệm và khác kỹ thuật viên trực tiếp thực hiện sản xuất lô này.",
          check: async ({ tx, actor, row }) => {
            if (row.analyst_id === actor.userId) return false;
            if (row.entity_type === "DEVICE_UNIT") {
              const unit = (
                await tx.query("SELECT assembled_by FROM device.device_unit WHERE id = $1", [row.entity_id])
              ).rows[0];
              if (unit?.assembled_by && unit.assembled_by === actor.userId) return false;
              const comp = await tx.query(
                "SELECT 1 FROM device.device_unit_component WHERE unit_id = $1 AND installed_by = $2 LIMIT 1",
                [row.entity_id, actor.userId]
              );
              if (comp.rowCount) return false;
              return true;
            }
            if (row.entity_type === "PRODUCTION_ORDER") {
              const prod = await tx.query(
                "SELECT 1 FROM kit.production_step WHERE order_id = $1 AND performed_by = $2 LIMIT 1",
                [row.entity_id, actor.userId]
              );
              if (prod.rowCount) return false;
            } else if (row.entity_type === "LOT") {
              const prod = await tx.query(
                `SELECT 1 FROM kit.production_order po
                   JOIN kit.production_step ps ON ps.order_id = po.id
                  WHERE po.lot_id = $1 AND ps.performed_by = $2 LIMIT 1`,
                [row.entity_id, actor.userId]
              );
              if (prod.rowCount) return false;
            }
            return true;
          },
        },
      ],
      patch: ({ actor }) => ({ reviewer_id: actor.userId, reviewed_at: new Date() }),
      effects: async ({ tx, actor, updated }) => {
        if (updated.overall_result === "FAIL") await raiseFailure(tx, actor, updated);
        await subjects.get(updated.entity_type)?.onReviewed?.(tx, actor, updated);
      },
    },
    {
      action: "return",
      from: "RESULTS_ENTERED",
      to: "IN_PROGRESS",
      permission: "qms.qc.review",
      reasonRequired: true,
      patch: () => ({ overall_result: null }),
      effects: async ({ tx, actor, updated, reason }) => {
        await subjects.get(updated.entity_type)?.onReturned?.(tx, actor, updated, reason ?? "");
      },
    },
    {
      action: "cancel",
      from: ["PLANNED", "IN_PROGRESS", "RESULTS_ENTERED"],
      to: "CANCELLED",
      permission: "qms.qc.lead",
      reasonRequired: true,
      effects: async ({ tx, actor, updated, reason }) => subjects.get(updated.entity_type)?.onCancelled?.(tx, actor, updated, reason ?? ""),
    },
  ],
});

async function raiseFailure(tx: Tx, actor: AuthzActor, updated: QcTest) {
  const subject = await subjectOf(tx, updated);
  const critFailed = (
    await tx.query(
      `SELECT 1 FROM qms.qc_result r
         JOIN qms.qc_spec_parameter p ON p.id = r.parameter_id
        WHERE r.test_id = $1 AND r.passed = false AND p.is_critical = true
        LIMIT 1`,
      [updated.id]
    )
  ).rowCount;
  const severity = critFailed ? "HIGH" : "MEDIUM";
  await raiseDeviation(tx, actor, {
    source_module: "QMS",
    entity_type: updated.entity_type,
    entity_id: updated.entity_id,
    severity,
    description: `Phiếu QC ${updated.code} không đạt cho ${subject.label}.`,
    step_ref: updated.code,
    performer_id: updated.analyst_id,
    ncr: { item_id: subject.item_id, lot_id: subject.lot_id },
  });
}

/** Creates a PLANNED test against the given specification. Module-internal (lot sampling, receipts, production). */
export async function createQcTest(
  tx: Tx,
  actor: AuthzActor,
  input: { entity_type: string; entity_id: string; spec_id: string; test_kind: "IQC" | "IPQC" | "FQC" | "RELEASE" | "STABILITY"; retest_of_id?: string; retest_reason?: string }
): Promise<QcTest> {
  const spec = (await tx.query("SELECT status FROM qms.qc_spec WHERE id = $1", [input.spec_id])).rows[0];
  if (!spec || spec.status !== "EFFECTIVE") throw invalid("Tiêu chuẩn QC chưa có hiệu lực.");
  const code = await nextNumber(tx, "QC_TEST");
  const test = (
    await tx.query(
      `INSERT INTO qms.qc_test (code, entity_type, entity_id, spec_id, test_kind, retest_of_id, retest_reason, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING *`,
      [code, input.entity_type, input.entity_id, input.spec_id, input.test_kind, input.retest_of_id ?? null, input.retest_reason ?? null, actor.userId]
    )
  ).rows[0] as QcTest;
  await writeAudit(tx, actor, { entityType: "qc_test", entityId: test.id, action: "create", changes: { code: [null, code], entity: [null, `${input.entity_type}:${input.entity_id}`] } });
  return test;
}

const resultsSchema = z.object({
  instrument_asset_id: z.string().uuid().nullable().optional(),
  results: z
    .array(
      z.object({
        parameter_id: z.string().uuid(),
        value_numeric: z.coerce.number().optional().nullable(),
        value_text: z.string().trim().max(500).optional().nullable(),
        passed: z.boolean().optional().nullable(),
        raw_attachment_id: z.string().uuid().optional().nullable(),
        instrument_asset_id: z.string().uuid().nullable().optional(),
      })
    )
    .min(1)
    .max(100),
});

/** Saves results while the test is IN_PROGRESS (analyst only); pass/fail computed here from the spec. Changes are audited old → new. */
export async function saveResults(tx: Tx, actor: AuthzActor, testId: string, input: unknown) {
  await authorize(tx, actor, "qms.qc.analyze");
  const data = parseInput(resultsSchema, input);
  const test = (await tx.query("SELECT * FROM qms.qc_test WHERE id = $1 FOR UPDATE", [testId])).rows[0] as QcTest | undefined;
  if (!test) throw notFound("phiếu QC");
  if (test.status !== "IN_PROGRESS") throw invalid("Chỉ nhập kết quả khi phiếu đang kiểm nghiệm. Kết quả đã duyệt không sửa được: hãy tạo phiếu kiểm lại.");
  if (test.analyst_id !== actor.userId) throw new FactoryError(403, "FORBIDDEN", "Chỉ người đang kiểm nghiệm phiếu này mới nhập kết quả.");
  const validatedInstruments = new Set<string>();
  if (data.instrument_asset_id) {
    await assertUsable(tx, data.instrument_asset_id);
    validatedInstruments.add(data.instrument_asset_id);
  }
  const params = new Map((await specParameters(tx, test)).map((p) => [p.id, p]));
  const handler = subjects.get(test.entity_type);
  for (const r of data.results) {
    const p = params.get(r.parameter_id);
    if (!p) throw invalid("Chỉ tiêu không thuộc tiêu chuẩn của phiếu này (hoặc không áp dụng cho mẫu này).");
    const instrumentId = r.instrument_asset_id ?? data.instrument_asset_id ?? null;
    if (instrumentId && !validatedInstruments.has(instrumentId)) {
      await assertUsable(tx, instrumentId);
      validatedInstruments.add(instrumentId);
    }
    // a derived parameter: the analyst enters the raw reading (or nothing) and the server computes the value
    let observed: number | null = null;
    if (p.derived_metric) {
      if (!handler?.derive) throw invalid(`Chỉ tiêu "${p.name}" tính tự động nhưng loại mẫu này không hỗ trợ.`);
      const d = await handler.derive(tx, test.entity_id, p, r.value_numeric);
      r.value_numeric = d.value;
      observed = d.observed;
    }
    let passed: boolean | null;
    try {
      const evaluated = evaluateResult(p, r);
      passed = p.value_type === "TEXT" && typeof r.passed === "boolean" ? r.passed : evaluated;
    } catch (e: any) {
      throw invalid(e.message);
    }
    const prev = (await tx.query("SELECT value_numeric::text AS n, value_text AS t FROM qms.qc_result WHERE test_id = $1 AND parameter_id = $2", [testId, p.id])).rows[0];
    await tx.query(
      `INSERT INTO qms.qc_result (test_id, parameter_id, value_numeric, value_text, passed, raw_attachment_id, instrument_asset_id, entered_by, observed_numeric)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (test_id, parameter_id) DO UPDATE SET value_numeric = EXCLUDED.value_numeric, value_text = EXCLUDED.value_text,
         passed = EXCLUDED.passed, raw_attachment_id = EXCLUDED.raw_attachment_id,
         instrument_asset_id = COALESCE(EXCLUDED.instrument_asset_id, qms.qc_result.instrument_asset_id),
         entered_by = EXCLUDED.entered_by, entered_at = now(),
         observed_numeric = EXCLUDED.observed_numeric`,
      [
        testId,
        p.id,
        p.value_type === "NUMERIC" ? r.value_numeric : null,
        p.value_type === "NUMERIC" ? null : r.value_text,
        passed,
        r.raw_attachment_id ?? null,
        instrumentId,
        actor.userId,
        observed,
      ]
    );
    const before = prev ? prev.n ?? prev.t : null;
    const after = p.value_type === "NUMERIC" ? String(r.value_numeric) + (observed != null ? ` (đo ${observed})` : "") : r.value_text;
    if (String(before) !== String(after)) {
      await writeAudit(tx, actor, { entityType: "qc_test", entityId: testId, action: "result", changes: { [p.name]: [before, after] } });
    }
  }
  const evalNow = overallResult(await specParameters(tx, test), await results(tx, testId));
  const computedOverall = evalNow.missing.length === 0 ? evalNow.result : null;
  await tx.query(
    "UPDATE qms.qc_test SET overall_result = $3, version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1",
    [testId, actor.userId, computedOverall]
  );
  if (test.entity_type === "DEVICE_UNIT") {
    await tx.query(
      `UPDATE device.device_unit
          SET fqc_test_id = COALESCE(fqc_test_id, $2),
              updated_at = now()
        WHERE id = $1`,
      [test.entity_id, testId]
    );
  }
  return getQcTest(tx, testId);
}

/** A reviewed result is never edited: a retest is a new linked test with a reason. */
export async function createRetest(tx: Tx, actor: AuthzActor, testId: string, reason: unknown): Promise<QcTest> {
  await authorize(tx, actor, "qms.qc.lead");
  const why = parseInput(z.string().trim().min(3, "nhập lý do kiểm lại"), reason);
  const orig = (await tx.query("SELECT * FROM qms.qc_test WHERE id = $1", [testId])).rows[0] as QcTest | undefined;
  if (!orig) throw notFound("phiếu QC");
  if (orig.status !== "REVIEWED") throw invalid("Chỉ kiểm lại phiếu đã được duyệt.");
  const open = await tx.query("SELECT 1 FROM qms.qc_test WHERE retest_of_id = $1 AND status NOT IN ('REVIEWED', 'CANCELLED')", [testId]);
  if (open.rowCount) throw conflict("Đã có phiếu kiểm lại đang mở cho phiếu này.", "RETEST_OPEN");
  const retestRow = await createQcTest(tx, actor, {
    entity_type: orig.entity_type,
    entity_id: orig.entity_id,
    spec_id: orig.spec_id,
    test_kind: orig.test_kind as any,
    retest_of_id: orig.id,
    retest_reason: why,
  });
  if (orig.entity_type === "DEVICE_UNIT") {
    await tx.query("SAVEPOINT sp_retest_device_unit");
    try {
      await tx.query(
        `UPDATE device.device_unit
            SET status = CASE WHEN status = 'QA_PASSED' THEN 'FQC' ELSE status END,
                fqc_passed = false,
                fqc_test_id = $2,
                fqc_summary = $3,
                updated_at = now()
          WHERE id = $1`,
        [orig.entity_id, retestRow.id, `Đang kiểm lại (Retest ${retestRow.code}): ${why}`]
      );
      await tx.query("RELEASE SAVEPOINT sp_retest_device_unit");
    } catch {
      await tx.query("ROLLBACK TO SAVEPOINT sp_retest_device_unit").catch(() => {});
    }
  }
  return retestRow;
}

export async function getQcTest(tx: Tx, id: string) {
  await tx.query("SAVEPOINT sp_qc_test_qa_cols");
  try {
    await tx.query(`
      ALTER TABLE qms.qc_test ADD COLUMN IF NOT EXISTS qa_assignee_id integer, ADD COLUMN IF NOT EXISTS qa_assignee_name text;
      ALTER TABLE inv.lot ADD COLUMN IF NOT EXISTS qa_assignee_id integer, ADD COLUMN IF NOT EXISTS qa_assignee_name text;
      ALTER TABLE device.device_unit ADD COLUMN IF NOT EXISTS qa_assignee_name text;
    `);
    await tx.query("RELEASE SAVEPOINT sp_qc_test_qa_cols");
  } catch {
    await tx.query("ROLLBACK TO SAVEPOINT sp_qc_test_qa_cols").catch(() => {});
  }
  const test = (
    await tx.query(
      `SELECT t.*, s.code AS spec_code, s.spec_version, s.name AS spec_name,
              a.display_name AS analyst_name, r.display_name AS reviewer_name,
              COALESCE(t.qa_assignee_id, du.fqc_assignee_id, l.qa_assignee_id, t.analyst_id) AS qa_assignee_id,
              COALESCE(t.qa_assignee_name, qa_up.display_name, a.display_name, du.qa_assignee_name, l.qa_assignee_name) AS qa_assignee_name,
              COALESCE(l.code, pol.code, du.serial_no) AS lot_code,
              COALESCE(i.code, poi.code, dm.code) AS item_code,
              COALESCE(i.name, poi.name, dm.name) AS item_name,
              COALESCE(po.code, dord.code) AS order_code,
              du.serial_no AS device_serial_no,
              drev.revision AS device_revision_code,
              du.firmware_version AS device_firmware_version,
              du.status AS device_unit_status,
              dtr.result AS trial_result,
              dtr.nas_path AS trial_nas_path,
              dtr.attachment_name AS trial_attachment_name,
              dtr.attachment_data AS trial_attachment_data,
              dtr.has_attachment AS trial_has_attachment,
              dtr.checklist_json AS trial_checklist_json,
              dtr.notes AS trial_notes,
              dtr.recorded_by_name AS trial_recorded_by_name,
              dtr.created_at AS trial_created_at,
              (SELECT c.code FROM kit.coa_certificate c
                WHERE c.qc_test_id = t.id
                   OR (COALESCE(l.id, pol.id) IS NOT NULL AND c.lot_id = COALESCE(l.id, pol.id))
                ORDER BY c.issued_at DESC LIMIT 1) AS coa_code
         FROM qms.qc_test t JOIN qms.qc_spec s ON s.id = t.spec_id
         LEFT JOIN core.user_profile a ON a.user_id = t.analyst_id
         LEFT JOIN core.user_profile r ON r.user_id = t.reviewer_id
         LEFT JOIN inv.lot l ON t.entity_type = 'LOT' AND l.id = t.entity_id
         LEFT JOIN master.item i ON i.id = l.item_id
         LEFT JOIN kit.production_order po ON t.entity_type = 'PRODUCTION_ORDER' AND po.id = t.entity_id
         LEFT JOIN inv.lot pol ON pol.id = po.lot_id
         LEFT JOIN master.item poi ON poi.id = po.product_item_id
         LEFT JOIN device.device_unit du ON t.entity_type = 'DEVICE_UNIT' AND du.id = t.entity_id
         LEFT JOIN core.user_profile qa_up ON qa_up.user_id = COALESCE(t.qa_assignee_id, du.fqc_assignee_id, l.qa_assignee_id)
         LEFT JOIN device.device_order dord ON dord.id = du.order_id
         LEFT JOIN device.device_model dm ON dm.id = du.model_id
         LEFT JOIN device.model_revision drev ON drev.id = du.model_revision_id
         LEFT JOIN LATERAL (
           SELECT br.result, br.notes, br.nas_path, br.attachment_name, br.attachment_data,
                  (br.attachment_data IS NOT NULL AND br.attachment_data <> '') AS has_attachment,
                  br.checklist_json, up.display_name AS recorded_by_name, br.created_at
             FROM device.burn_in_run br
             LEFT JOIN core.user_profile up ON up.user_id = br.recorded_by
            WHERE br.unit_id = du.id
            ORDER BY br.created_at DESC
            LIMIT 1
         ) dtr ON du.id IS NOT NULL
        WHERE t.id = $1`,
      [id]
    )
  ).rows[0];
  if (!test) throw notFound("phiếu QC");
  const parameters = await specParameters(tx, test);
  const values = (
    await tx.query(
      `SELECT r.parameter_id, r.value_numeric::text AS value_numeric, r.observed_numeric::text AS observed_numeric,
              r.value_text, r.passed, r.instrument_asset_id, a.code AS instrument_code, a.name AS instrument_name
         FROM qms.qc_result r
         LEFT JOIN asset.asset a ON a.id = r.instrument_asset_id
        WHERE r.test_id = $1`,
      [id]
    )
  ).rows;
  const h = subjects.get(test.entity_type);
  const subject = h ? { label: await h.label(tx, test.entity_id), reference: (await h.reference?.(tx, test.entity_id)) ?? null } : null;
  return { ...test, parameters, results: values, subject };
}

export async function listQcTests(tx: Tx, actor: AuthzActor, status?: string) {
  await authorize(tx, actor, "qms.qc.view");

  await tx.query("SAVEPOINT sp_reconcile_dev_qc_spec");
  try {
    await tx.query(`
      ALTER TABLE qms.qc_test ADD COLUMN IF NOT EXISTS qa_assignee_id integer, ADD COLUMN IF NOT EXISTS qa_assignee_name text;
      ALTER TABLE inv.lot ADD COLUMN IF NOT EXISTS qa_assignee_id integer, ADD COLUMN IF NOT EXISTS qa_assignee_name text;
      ALTER TABLE device.device_unit ADD COLUMN IF NOT EXISTS qa_assignee_name text;
    `);
    // Tự động khôi phục các phiếu FQC của Thiết bị (DEVICE_UNIT) bị bấm Hủy nhầm trong khi máy vẫn đang ở trạng thái chờ FQC (status = 'FQC') và chưa có phiếu QC nào khác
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
    await tx.query(
      `WITH model_assigned_spec AS (
         SELECT DISTINCT ON (m.id)
                m.id AS model_id,
                s.id AS target_spec_id
           FROM device.device_model m
           JOIN qms.qc_spec s ON s.status = 'EFFECTIVE'
          WHERE (m.item_id IS NOT NULL AND s.item_id = m.item_id)
             OR EXISTS (
                  SELECT 1
                    FROM qms.qc_spec_item si
                    JOIN master.item mi ON mi.id = si.item_id
                   WHERE si.spec_id = s.id
                     AND (
                       (m.item_id IS NOT NULL AND si.item_id = m.item_id)
                       OR upper(regexp_replace(mi.code, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(m.code, '[^A-Za-z0-9]', '', 'g'))
                     )
                )
             OR EXISTS (
                  SELECT 1
                    FROM master.item mi
                   WHERE mi.id = s.item_id
                     AND upper(regexp_replace(mi.code, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(m.code, '[^A-Za-z0-9]', '', 'g'))
                )
          ORDER BY m.id, (s.applies_to = 'DEVICE_MODEL') DESC, s.spec_version DESC, s.updated_at DESC NULLS LAST
       ),
       upd_models AS (
         UPDATE device.device_model m
            SET fqc_spec_id = mas.target_spec_id
           FROM model_assigned_spec mas
          WHERE m.id = mas.model_id
            AND m.fqc_spec_id IS DISTINCT FROM mas.target_spec_id
       )
       UPDATE qms.qc_test t
          SET spec_id = mas.target_spec_id,
              updated_at = now()
         FROM device.device_unit du
         JOIN model_assigned_spec mas ON mas.model_id = du.model_id
        WHERE t.entity_type = 'DEVICE_UNIT'
          AND t.entity_id = du.id
          AND t.status IN ('PLANNED', 'IN_PROGRESS')
          AND t.spec_id <> mas.target_spec_id
          AND NOT EXISTS (SELECT 1 FROM qms.qc_result r WHERE r.test_id = t.id)`
    );
    await tx.query("RELEASE SAVEPOINT sp_reconcile_dev_qc_spec");
  } catch {
    await tx.query("ROLLBACK TO SAVEPOINT sp_reconcile_dev_qc_spec").catch(() => {});
  }

  return (
    await tx.query(
      `SELECT t.id, t.code, t.entity_type, t.entity_id, t.spec_id, t.test_kind, t.status, t.overall_result, t.version, t.created_at, t.analyst_id,
              a.display_name AS analyst_name,
              COALESCE(t.qa_assignee_id, du.fqc_assignee_id, l.qa_assignee_id, t.analyst_id) AS qa_assignee_id,
              COALESCE(t.qa_assignee_name, qa_up.display_name, a.display_name, du.qa_assignee_name, l.qa_assignee_name) AS qa_assignee_name,
              s.code AS spec_code, s.name AS spec_name,
              COALESCE(l.code, pol.code, du.serial_no) AS lot_code,
              COALESCE(i.code, poi.code, dm.code) AS item_code,
              COALESCE(i.name, poi.name, dm.name) AS item_name,
              sq.code AS sequence_code, sq.name AS sequence_name,
              COALESCE(po.code, dord.code) AS order_code,
              du.serial_no AS device_serial_no,
              drev.revision AS device_revision_code,
              du.firmware_version AS device_firmware_version,
              dtr.result AS trial_result,
              dtr.nas_path AS trial_nas_path,
              dtr.attachment_name AS trial_attachment_name,
              dtr.has_attachment AS trial_has_attachment,
              dtr.recorded_by_name AS trial_recorded_by_name,
              dtr.notes AS trial_notes,
              (SELECT c.code FROM kit.coa_certificate c
                WHERE c.qc_test_id = t.id
                   OR (COALESCE(l.id, pol.id) IS NOT NULL AND c.lot_id = COALESCE(l.id, pol.id))
                ORDER BY c.issued_at DESC LIMIT 1) AS coa_code
         FROM qms.qc_test t JOIN qms.qc_spec s ON s.id = t.spec_id
         LEFT JOIN core.user_profile a ON a.user_id = t.analyst_id
         LEFT JOIN oligo.oligo_sequence sq ON t.entity_type = 'OLIGO_SEQUENCE' AND sq.id = t.entity_id
         LEFT JOIN inv.lot l ON t.entity_type = 'LOT' AND l.id = t.entity_id
         LEFT JOIN master.item i ON i.id = l.item_id
         LEFT JOIN kit.production_order po ON t.entity_type = 'PRODUCTION_ORDER' AND po.id = t.entity_id
         LEFT JOIN inv.lot pol ON pol.id = po.lot_id
         LEFT JOIN master.item poi ON poi.id = po.product_item_id
         LEFT JOIN device.device_unit du ON t.entity_type = 'DEVICE_UNIT' AND du.id = t.entity_id
         LEFT JOIN core.user_profile qa_up ON qa_up.user_id = COALESCE(t.qa_assignee_id, du.fqc_assignee_id, l.qa_assignee_id)
         LEFT JOIN device.device_order dord ON dord.id = du.order_id
         LEFT JOIN device.device_model dm ON dm.id = du.model_id
         LEFT JOIN device.model_revision drev ON drev.id = du.model_revision_id
         LEFT JOIN LATERAL (
           SELECT br.result, br.notes, br.nas_path, br.attachment_name,
                  (br.attachment_data IS NOT NULL AND br.attachment_data <> '') AS has_attachment,
                  up.display_name AS recorded_by_name, br.created_at
             FROM device.burn_in_run br
             LEFT JOIN core.user_profile up ON up.user_id = br.recorded_by
            WHERE br.unit_id = du.id
            ORDER BY br.created_at DESC
            LIMIT 1
         ) dtr ON du.id IS NOT NULL
        WHERE t.entity_type <> 'OLIGO_SEQUENCE'
          AND (
            ($1::text IS NULL AND t.status NOT IN ('REVIEWED', 'CANCELLED'))
            OR (
              t.status = $1
              AND (
                $1 <> 'REVIEWED'
                OR NOT EXISTS (
                  SELECT 1 FROM qms.qc_test rt
                   WHERE (rt.retest_of_id = t.id OR (rt.entity_type = t.entity_type AND rt.entity_id = t.entity_id AND rt.created_at > t.created_at))
                     AND rt.status <> 'CANCELLED'
                )
              )
            )
          )
        ORDER BY t.created_at DESC LIMIT 200`,
      [status ?? null]
    )
  ).rows;
}

export { runTransition };
