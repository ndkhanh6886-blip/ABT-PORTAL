import crypto from "crypto";
import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { authorize, authorizeAnywhere, authorizeAnywhereOneOf, type AuthzActor } from "../core/authz";
import "./permissions";
import { writeAudit } from "../core/audit";
import { addDays, vnToday } from "../core/dates";
import { conflict, invalid, notFound } from "../core/errors";
import { parseInput } from "../core/records";
import { runTransition } from "../core/stateMachine";
import { releaseLotReservations } from "../inv/reservations";
import { ensureWarehouseOpsSchema } from "../inv/warehouseOps";
import { ensureSupplyChainSchema } from "../purchase/supplyChainOps";
import { createRequest } from "../purchase/requests";
import { computeMultiLevelBomRollup } from "../kit/bomRouting";
import { productionOrderMachine } from "../kit/ordersEbr";
import { raiseDeviation } from "../qms/incidents";
import { ensureQaOpsSchema } from "../qms/qaOps";
import { ensureRdProjectOpsSchema } from "../rd/projectOps";

let analyticsSchemaEnsured = false;

export function evaluateWestgardRules(values: number[], mean: number, sd: number): {
  rule: string;
  status: "IN_CONTROL" | "WARNING" | "OUT_OF_CONTROL";
  summary: string;
} {
  if (!values.length || sd <= 0) {
    return { rule: "NONE", status: "IN_CONTROL", summary: "Đạt kiểm soát thống kê (In Control)" };
  }
  const n = values.length;
  const last = values[n - 1];
  const zLast = (last - mean) / sd;

  // 1-3s rule: single point outside ±3SD (Reject / Out of Control)
  if (Math.abs(zLast) >= 3) {
    return {
      rule: "1-3s",
      status: "OUT_OF_CONTROL",
      summary: `Vi phạm quy tắc Westgard 1-3s (${zLast > 0 ? "+" : ""}${zLast.toFixed(2)} SD vượt ±3SD) — Sai số ngẫu nhiên hoặc lệch chuẩn nghiêm trọng`,
    };
  }

  // 2-2s rule: 2 consecutive points on same side outside ±2SD
  if (n >= 2) {
    const prev = values[n - 2];
    const zPrev = (prev - mean) / sd;
    if ((zLast >= 2 && zPrev >= 2) || (zLast <= -2 && zPrev <= -2)) {
      return {
        rule: "2-2s",
        status: "OUT_OF_CONTROL",
        summary: `Vi phạm quy tắc Westgard 2-2s (2 điểm liên tiếp vượt cùng phía ±2SD) — Sai số hệ thống (Systematic Shift)`,
      };
    }
    // R-4s rule: difference between 2 consecutive points >= 4SD
    if (Math.abs(zLast - zPrev) >= 4) {
      return {
        rule: "R-4s",
        status: "OUT_OF_CONTROL",
        summary: `Vi phạm quy tắc Westgard R-4s (Độ lệch giữa 2 lần đo liên tiếp ≥ 4SD) — Biến thiên ngẫu nhiên lớn`,
      };
    }
  }

  // 4-1s rule: 4 consecutive points on same side outside ±1SD
  if (n >= 4) {
    const last4 = values.slice(n - 4).map((v) => (v - mean) / sd);
    if (last4.every((z) => z >= 1) || last4.every((z) => z <= -1)) {
      return {
        rule: "4-1s",
        status: "WARNING",
        summary: `Cảnh báo sớm Westgard 4-1s (4 điểm liên tiếp lệch cùng phía > 1SD) — Hóa chất / Mẫu chuẩn đang trôi dần`,
      };
    }
  }

  // TREND-5 rule: 5 consecutive strictly increasing or strictly decreasing points
  if (n >= 5) {
    const l5 = values.slice(n - 5);
    const inc = l5.every((v, i) => i === 0 || v > l5[i - 1]);
    const dec = l5.every((v, i) => i === 0 || v < l5[i - 1]);
    if (inc || dec) {
      return {
        rule: "TREND-5",
        status: "WARNING",
        summary: `Cảnh báo sớm Trend-5 (5 lô liên tiếp ${inc ? "tăng dần" : "giảm dần"} đơn điệu) — Suy giảm hoạt tính Enzyme / Trôi chuẩn thiết bị`,
      };
    }
  }

  // 1-2s warning rule
  if (Math.abs(zLast) >= 2) {
    return {
      rule: "1-2s",
      status: "WARNING",
      summary: `Cảnh báo Westgard 1-2s (${zLast > 0 ? "+" : ""}${zLast.toFixed(2)} SD vượt ±2SD) — Cần theo dõi sát lô kế tiếp`,
    };
  }

  return { rule: "OK", status: "IN_CONTROL", summary: "Ổn định trong ngưỡng ±2SD" };
}

export async function ensureAnalyticsSchema(tx: Tx): Promise<void> {
  if (analyticsSchemaEnsured) return;
  await ensureWarehouseOpsSchema(tx);
  await ensureSupplyChainSchema(tx);
  await ensureQaOpsSchema(tx);
  await ensureRdProjectOpsSchema(tx);

  // Seed SPC series & points if empty and demo seed is enabled
  const spcCount = Number((await tx.query("SELECT count(*)::int AS c FROM qms.spc_control_series")).rows[0]?.c ?? 0);
  if (spcCount === 0 && process.env.FACTORY_ALLOW_DEMO_SEED === "1") {
    const seriesList = [
      {
        code: "SPC-KIT-CT-POS",
        name: "Kiểm soát Ct Mẫu chuẩn Dương (Positive Control — Real-time PCR Kit)",
        department: "KIT",
        parameter_name: "FAM Channel Ct Value",
        unit: "Ct",
        target_mean: 25.0,
        sd_value: 0.4,
        spec_lower: 23.5,
        spec_upper: 26.5,
        instrument_code: "CFX96-01",
        standard_code: "STD-PC-HBV-01",
        points: [
          { lot: "MO2609-0001", val: 24.92, date: "2026-09-10" },
          { lot: "MO2609-0002", val: 25.05, date: "2026-09-15" },
          { lot: "MO2609-0003", val: 24.88, date: "2026-09-20" },
          { lot: "MO2609-0004", val: 25.12, date: "2026-09-25" },
          { lot: "MO2610-0001", val: 25.25, date: "2026-10-02" },
          { lot: "MO2610-0002", val: 25.44, date: "2026-10-08" },
          { lot: "MO2610-0003", val: 25.58, date: "2026-10-14" },
          { lot: "MO2610-0004", val: 25.72, date: "2026-10-20" },
          { lot: "MO2610-0005", val: 25.89, date: "2026-10-28" },
        ],
      },
      {
        code: "SPC-OLIGO-PURITY",
        name: "Kiểm soát Độ tinh sạch HPLC Probe TaqMan (%)",
        department: "OLIGO",
        parameter_name: "HPLC Purity Area %",
        unit: "%",
        target_mean: 94.0,
        sd_value: 1.5,
        spec_lower: 88.0,
        spec_upper: 100.0,
        instrument_code: "HPLC-AGILENT-01",
        standard_code: "STD-OLIGO-CAL",
        points: [
          { lot: "SYN2609-01", val: 94.2, date: "2026-09-12" },
          { lot: "SYN2609-02", val: 93.8, date: "2026-09-18" },
          { lot: "SYN2609-03", val: 94.5, date: "2026-09-24" },
          { lot: "SYN2610-01", val: 93.9, date: "2026-10-01" },
          { lot: "SYN2610-02", val: 92.1, date: "2026-10-09" },
          { lot: "SYN2610-03", val: 90.6, date: "2026-10-18" },
          { lot: "SYN2610-04", val: 90.4, date: "2026-10-27" },
        ],
      },
      {
        code: "SPC-DEV-PELTIER",
        name: "Độ chính xác Nhiệt độ Block Peltier 95.0°C (Trạm Burn-in & FQC)",
        department: "DEVICE",
        parameter_name: "Block Temp @ 95°C",
        unit: "°C",
        target_mean: 95.0,
        sd_value: 0.1,
        spec_lower: 94.7,
        spec_upper: 95.3,
        instrument_code: "FLUKE-TEMP-CAL",
        standard_code: "SOP-FQC-EZ32",
        points: [
          { lot: "SN-EZ32-001", val: 95.01, date: "2026-09-15" },
          { lot: "SN-EZ32-002", val: 94.98, date: "2026-09-22" },
          { lot: "SN-EZ32-003", val: 95.03, date: "2026-10-03" },
          { lot: "SN-EZ32-004", val: 94.96, date: "2026-10-12" },
          { lot: "SN-EZ32-005", val: 95.04, date: "2026-10-21" },
          { lot: "SN-EZ32-006", val: 95.02, date: "2026-10-29" },
        ],
      },
    ];

    for (const s of seriesList) {
      const ins = (
        await tx.query(
          `INSERT INTO qms.spc_control_series
             (code, name, department, parameter_name, unit, target_mean, sd_value, spec_lower, spec_upper, instrument_code, standard_code)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [
            s.code,
            s.name,
            s.department,
            s.parameter_name,
            s.unit,
            s.target_mean,
            s.sd_value,
            s.spec_lower,
            s.spec_upper,
            s.instrument_code,
            s.standard_code,
          ]
        )
      ).rows[0];

      const runningVals: number[] = [];
      for (let i = 0; i < s.points.length; i++) {
        const pt = s.points[i];
        runningVals.push(pt.val);
        const evalRes = evaluateWestgardRules(runningVals, s.target_mean, s.sd_value);
        const z = (pt.val - s.target_mean) / s.sd_value;
        await tx.query(
          `INSERT INTO qms.spc_control_point
             (series_id, seq, batch_or_lot_code, measured_value, z_score, westgard_rule, westgard_status, measured_at, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [ins.id, i + 1, pt.lot, pt.val, z, evalRes.rule, evalRes.status, pt.date, evalRes.summary]
        );
      }
    }
  }

  // Ensure realistic freeze-thaw limits on cold-chain lots
  await tx.query(`
    UPDATE inv.lot l
       SET max_freeze_thaw = CASE
             WHEN i.name ILIKE '%enzyme%' OR i.name ILIKE '%taq%' OR i.name ILIKE '%mix%' THEN 3
             WHEN i.name ILIKE '%primer%' OR i.name ILIKE '%probe%' OR i.name ILIKE '%oligo%' THEN 5
             ELSE 5
           END,
           storage_temp_actual = COALESCE(i.storage_condition, '-20°C')
      FROM master.item i
     WHERE l.item_id = i.id AND l.freeze_thaw_count = 0
  `);

  analyticsSchemaEnsured = true;
}

export async function getEnterpriseAnalyticsOverview(tx: Tx, actor: AuthzActor) {
  // cross-department analytics: whoever holds analytics.view or qms.qc.view
  await authorizeAnywhereOneOf(tx, actor, ["analytics.view", "qms.qc.view"]);
  await ensureAnalyticsSchema(tx);
  const today = vnToday();

  // =========================================================================
  // 1. DEPARTMENT SCORECARDS (8 DEPARTMENTS)
  // =========================================================================
  // R&D metrics
  const rdStats = (
    await tx.query(`
      SELECT
        count(*)::int AS total_projects,
        count(*) FILTER (WHERE status = 'ACTIVE')::int AS active_projects,
        count(*) FILTER (WHERE current_stage IN ('VALIDATION', 'LAUNCH', 'G3', 'G4'))::int AS late_stage_projects
      FROM rd.project
    `)
  ).rows[0];
  const rdTasks = (
    await tx.query(`
      SELECT
        count(*)::int AS total_tasks,
        count(*) FILTER (WHERE status = 'DONE')::int AS done_tasks
      FROM rd.project_task
    `)
  ).rows[0];

  // Kit Production metrics
  const kitStats = (
    await tx.query(`
      SELECT
        count(*)::int AS total_orders,
        count(*) FILTER (WHERE po.status = 'COMPLETED')::int AS completed_orders,
        count(*) FILTER (WHERE po.status IN ('IN_PROGRESS', 'CONFIRMED', 'PENDING_QC', 'PENDING_RELEASE'))::int AS active_orders,
        COALESCE(avg(CASE WHEN po.planned_qty > 0 AND po.good_qty IS NOT NULL THEN (po.good_qty / po.planned_qty) * 100 ELSE NULL END)::numeric(6,2), 0)::float AS avg_fpy_pct,
        avg(
          CASE
            WHEN COALESCE(po.released_at, CASE WHEN po.status = 'COMPLETED' THEN st.last_completed_at ELSE NULL END) IS NOT NULL
             AND COALESCE(st.first_started_at, po.confirmed_at, po.created_at) IS NOT NULL
            THEN GREATEST(
              0,
              EXTRACT(
                EPOCH FROM (
                  COALESCE(po.released_at, st.last_completed_at)
                  - COALESCE(st.first_started_at, po.confirmed_at, po.created_at)
                )
              ) / 86400.0
            )
            ELSE NULL
          END
        )::numeric(6,1)::float AS avg_cycle_days,
        count(*) FILTER (WHERE po.line_clearance_passed = true)::int AS clearance_passed_count
      FROM kit.production_order po
      LEFT JOIN LATERAL (
        SELECT min(s.started_at) AS first_started_at, max(s.completed_at) AS last_completed_at
          FROM kit.production_step s
         WHERE s.order_id = po.id
      ) st ON true
    `)
  ).rows[0];

  // Oligo Synthesis metrics
  const oligoStats = (
    await tx.query(`
      SELECT
        (SELECT count(*)::int FROM oligo.oligo_order) AS total_orders,
        (SELECT count(*)::int FROM oligo.oligo_sequence) AS total_sequences,
        (SELECT count(*)::int FROM oligo.oligo_sequence WHERE status IN ('QC_PASSED', 'DELIVERED', 'COMPLETED')) AS passed_sequences,
        (SELECT count(*)::int FROM oligo.synthesis_batch) AS total_batches
    `)
  ).rows[0];

  // Device Engineering metrics
  const deviceStats = (
    await tx.query(`
      SELECT
        (SELECT count(*)::int FROM device.device_order) AS total_orders,
        (SELECT count(*)::int FROM device.device_unit) AS total_units,
        (SELECT count(*)::int FROM device.device_unit WHERE fqc_passed = true OR status IN ('QA_PASSED', 'DELIVERED')) AS passed_units,
        (SELECT count(*)::int FROM device.service_ticket) AS service_tickets,
        (SELECT count(*)::int FROM device.eco_request) AS eco_count
    `)
  ).rows[0];

  // QA/QC metrics
  const qaStats = (
    await tx.query(`
      SELECT
        (SELECT count(*)::int FROM qms.qc_test) AS total_tests,
        (SELECT count(*)::int FROM qms.qc_test WHERE overall_result = 'PASS') AS passed_tests,
        (SELECT count(*)::int FROM qms.qc_test WHERE status <> 'REVIEWED' AND status <> 'CANCELLED') AS pending_tests,
        (SELECT count(*)::int FROM qms.deviation WHERE status <> 'CLOSED') AS open_deviations,
        (SELECT count(*)::int FROM qms.deviation WHERE status = 'CLOSED') AS closed_deviations,
        (SELECT count(*)::int FROM qms.ncr WHERE status <> 'CLOSED') AS open_ncrs,
        (SELECT count(*)::int FROM qms.reference_standard WHERE status = 'ACTIVE') AS active_standards
    `)
  ).rows[0];

  // Internal Orders (Intake) metrics
  const intakeStats = (
    await tx.query(
      `SELECT
         count(*)::int AS total_orders,
         count(*) FILTER (WHERE status IN ('COMPLETED', 'SHIPPED', 'DELIVERED'))::int AS completed_orders,
         count(*) FILTER (WHERE committed_date IS NULL OR committed_date >= $1::date OR status IN ('COMPLETED', 'SHIPPED'))::int AS on_time_orders
       FROM intake.internal_order`,
      [today]
    )
  ).rows[0];

  // Supply Chain (Purchase) metrics
  const purchaseStats = (
    await tx.query(`
      SELECT
        (SELECT count(*)::int FROM purchase.purchase_request) AS total_prs,
        (SELECT count(*)::int FROM purchase.purchase_request WHERE status IN ('APPROVED', 'ORDERED', 'CLOSED')) AS processed_prs,
        (SELECT count(*)::int FROM purchase.purchase_order) AS total_pos,
        (SELECT count(*)::int FROM master.partner WHERE is_supplier = true AND status = 'ACTIVE' AND COALESCE(asl_status, 'APPROVED') = 'APPROVED') AS approved_suppliers,
        (SELECT count(*)::int FROM master.partner WHERE is_supplier = true AND status = 'ACTIVE') AS total_suppliers
    `)
  ).rows[0];

  // Warehouse metrics
  const whStats = (
    await tx.query(
      `SELECT
         (SELECT count(*)::int FROM inv.lot WHERE status = 'RELEASED') AS released_lots,
         (SELECT count(*)::int FROM inv.lot WHERE status IN ('QUARANTINE', 'PENDING_QC')) AS quarantine_lots,
         (SELECT count(*)::int FROM inv.lot WHERE status = 'ON_HOLD') AS hold_lots,
         (SELECT count(*)::int FROM inv.lot WHERE expiry_date IS NOT NULL AND expiry_date <= ($1::date + interval '90 days') AND status = 'RELEASED') AS near_expiry_lots,
         (SELECT count(*)::int FROM inv.lot WHERE freeze_thaw_count >= max_freeze_thaw) AS freeze_thaw_alert_lots`,
      [today]
    )
  ).rows[0];

  const rdCompletionPct =
    rdTasks.total_tasks > 0 ? Math.round((rdTasks.done_tasks / rdTasks.total_tasks) * 1000) / 10 : 0;
  const kitFpyPct = Number(kitStats.avg_fpy_pct ?? 0);
  const oligoYieldPct =
    oligoStats.total_sequences > 0
      ? Math.round((Number(oligoStats.passed_sequences || 0) / oligoStats.total_sequences) * 1000) / 10
      : 0;
  const devicePassPct =
    deviceStats.total_units > 0
      ? Math.round((Number(deviceStats.passed_units || 0) / deviceStats.total_units) * 1000) / 10
      : 0;
  const qaPassPct =
    qaStats.total_tests > 0
      ? Math.round((Number(qaStats.passed_tests || 0) / qaStats.total_tests) * 1000) / 10
      : 0;
  const otifPct =
    intakeStats.total_orders > 0
      ? Math.round((intakeStats.on_time_orders / intakeStats.total_orders) * 1000) / 10
      : 0;
  const prSlaPct =
    purchaseStats.total_prs > 0
      ? Math.round((purchaseStats.processed_prs / purchaseStats.total_prs) * 1000) / 10
      : 0;
  const whHealthPct = Math.max(
    0,
    Math.min(100, 100 - whStats.near_expiry_lots * 4 - whStats.freeze_thaw_alert_lots * 5 - whStats.hold_lots * 3)
  );
  const rdHealthScore = rdTasks.total_tasks > 0 ? Math.min(100, Math.round(rdCompletionPct)) : 0;
  const kitCycleDisplay =
    kitStats.avg_cycle_days != null ? `${Number(kitStats.avg_cycle_days).toFixed(1)} ngày/lô` : "Chưa có dữ liệu";

  const department_scorecards = [
    {
      dept_key: "factory-rd",
      dept_code: "P-RD",
      dept_name: "Nghiên Cứu & Phát Triển (R&D)",
      health_score: rdHealthScore,
      sla_status: rdTasks.total_tasks === 0 || rdCompletionPct >= 80 ? "ON_TRACK" : "WARNING",
      primary_kpi_label: "Stage-Gate & Hoàn thành WBS",
      primary_kpi_value: `${rdCompletionPct}%`,
      target_label: "≥ 85%",
      metrics: [
        { label: "Dự án đang chạy", value: `${rdStats.active_projects}/${rdStats.total_projects}` },
        { label: "Dự án G3–G4 (Sắp chuyển giao)", value: `${rdStats.late_stage_projects} dự án` },
        { label: "Tỷ lệ đóng Task WBS", value: `${rdTasks.done_tasks}/${rdTasks.total_tasks}` },
      ],
      forecast_note: `${rdStats.late_stage_projects} dự án đang ở giai đoạn G3–G4 chuẩn bị chuyển giao công nghệ.`,
    },
    {
      dept_key: "factory-kit",
      dept_code: "P-KIT",
      dept_name: "Sản Xuất Kit Chẩn Đoán (IVD)",
      health_score: Math.min(100, Math.round(kitFpyPct)),
      sla_status: kitStats.total_orders === 0 || kitFpyPct >= 95 ? "ON_TRACK" : "WARNING",
      primary_kpi_label: "First Pass Yield (FPY)",
      primary_kpi_value: `${kitFpyPct.toFixed(1)}%`,
      target_label: "≥ 95.0%",
      metrics: [
        { label: "Lệnh SX hoàn thành / Tổng", value: `${kitStats.completed_orders}/${kitStats.total_orders}` },
        { label: "Lệnh đang chạy trên xưởng", value: `${kitStats.active_orders} lệnh` },
        { label: "Chu kỳ lô TB (Batch Cycle)", value: kitCycleDisplay },
      ],
      forecast_note: `Hiện có ${kitStats.active_orders} lệnh đang vận hành và ${kitStats.clearance_passed_count} lệnh đã xác nhận Line Clearance.`,
    },
    {
      dept_key: "factory-oligo",
      dept_code: "P-OLIGO",
      dept_name: "Tổng Hợp Oligo (Primer / Probe)",
      health_score: Math.min(100, Math.round(oligoYieldPct)),
      sla_status: oligoStats.total_sequences === 0 || oligoYieldPct >= 92 ? "ON_TRACK" : "WARNING",
      primary_kpi_label: "Tỷ lệ Tổng hợp Đạt lần đầu",
      primary_kpi_value: `${oligoYieldPct}%`,
      target_label: "≥ 93.0%",
      metrics: [
        { label: "Tổng số Trình tự / Đơn", value: `${oligoStats.total_sequences} mồi (${oligoStats.total_orders} đơn)` },
        { label: "Số mẻ tổng hợp (Batch)", value: `${oligoStats.total_batches} mẻ` },
        { label: "Trình tự đã đạt QC", value: `${oligoStats.passed_sequences}/${oligoStats.total_sequences}` },
      ],
      forecast_note: `Tổng hợp trên ${oligoStats.total_batches} mẻ, tỷ lệ đạt ${oligoYieldPct}%.`,
    },
    {
      dept_key: "factory-device",
      dept_code: "P-DEVICE",
      dept_name: "Kỹ Thuật – Thiết Bị Y Sinh",
      health_score: Math.min(100, Math.round(devicePassPct)),
      sla_status: deviceStats.total_units === 0 || devicePassPct >= 92 ? "ON_TRACK" : "WARNING",
      primary_kpi_label: "Tỷ lệ Vượt Burn-in & FQC",
      primary_kpi_value: `${devicePassPct}%`,
      target_label: "≥ 95.0%",
      metrics: [
        { label: "Số Serial máy quản lý DHR", value: `${deviceStats.total_units} máy (${deviceStats.total_orders} lệnh)` },
        { label: "Phiếu thay đổi kỹ thuật (ECO)", value: `${deviceStats.eco_count} ECO` },
        { label: "Hồ sơ bảo hành / bảo trì", value: `${deviceStats.service_tickets} phiếu` },
      ],
      forecast_note: `${deviceStats.passed_units}/${deviceStats.total_units} thiết bị đã đạt FQC, ${deviceStats.eco_count} ECO được theo dõi.`,
    },
    {
      dept_key: "factory-qa",
      dept_code: "P-QAQC",
      dept_name: "Quản Lý Chất Lượng (QA/QC)",
      health_score: qaStats.total_tests > 0 ? Math.min(100, Math.max(0, Math.round(qaPassPct - qaStats.open_ncrs * 2))) : 0,
      sla_status: qaStats.open_ncrs <= 2 ? "ON_TRACK" : "WARNING",
      primary_kpi_label: "Tỷ lệ Đạt QC & Kiểm soát CAPA",
      primary_kpi_value: `${qaPassPct}%`,
      target_label: "TAT ≤ 24h",
      metrics: [
        { label: "Phiếu QC chờ duyệt / Tổng", value: `${qaStats.pending_tests}/${qaStats.total_tests}` },
        { label: "Sai lệch / NCR đang mở", value: `${qaStats.open_deviations} Dev · ${qaStats.open_ncrs} NCR` },
        { label: "Bộ mẫu chuẩn đang hiệu lực", value: `${qaStats.active_standards} mẫu chuẩn` },
      ],
      forecast_note: `Hiện có ${qaStats.pending_tests} phiếu QC đang chờ hoàn tất và ${qaStats.open_ncrs} NCR đang xử lý.`,
    },
    {
      dept_key: "factory-orders",
      dept_code: "P-INTAKE",
      dept_name: "Điều Phối Đơn Nội Bộ (KD ➔ SX)",
      health_score: Math.min(100, Math.round(otifPct)),
      sla_status: intakeStats.total_orders === 0 || otifPct >= 90 ? "ON_TRACK" : "WARNING",
      primary_kpi_label: "Giao hàng đúng cam kết (OTIF)",
      primary_kpi_value: `${otifPct}%`,
      target_label: "≥ 95.0%",
      metrics: [
        { label: "Tổng đơn nội bộ", value: `${intakeStats.total_orders} đơn` },
        { label: "Đơn đúng hạn cam kết", value: `${intakeStats.on_time_orders}/${intakeStats.total_orders}` },
        { label: "Đơn hoàn thành / xuất", value: `${intakeStats.completed_orders} đơn` },
      ],
      forecast_note: `Tỷ lệ đơn đúng hạn đạt ${otifPct}% trên tổng ${intakeStats.total_orders} đơn nội bộ.`,
    },
    {
      dept_key: "factory-purchase",
      dept_code: "P-SUPPLY",
      dept_name: "Cung Ứng Nguyên Vật Liệu",
      health_score: Math.min(100, Math.round(prSlaPct)),
      sla_status: purchaseStats.total_prs === 0 || prSlaPct >= 85 ? "ON_TRACK" : "WARNING",
      primary_kpi_label: "Tỷ lệ Đáp ứng PR & ASL NCC",
      primary_kpi_value: `${prSlaPct}%`,
      target_label: "ASL ≥ 90%",
      metrics: [
        { label: "PR đã xử lý / Tổng PR", value: `${purchaseStats.processed_prs}/${purchaseStats.total_prs}` },
        { label: "Đơn mua hàng PO", value: `${purchaseStats.total_pos} đơn PO` },
        { label: "NCC đạt chuẩn ASL", value: `${purchaseStats.approved_suppliers}/${purchaseStats.total_suppliers} NCC` },
      ],
      forecast_note: `${purchaseStats.approved_suppliers}/${purchaseStats.total_suppliers} nhà cung cấp đang được phê duyệt ASL.`,
    },
    {
      dept_key: "factory-warehouse",
      dept_code: "P-WH",
      dept_name: "Hệ Thống 6 Kho Nhà Máy (FEFO)",
      health_score: whHealthPct,
      sla_status: whHealthPct >= 85 ? "ON_TRACK" : "WARNING",
      primary_kpi_label: "Chỉ số An toàn Tồn kho & Chuỗi lạnh",
      primary_kpi_value: `${whHealthPct}/100`,
      target_label: "0 Đứt hàng",
      metrics: [
        { label: "Lô khả dụng (A1) / Biệt trữ (BT)", value: `${whStats.released_lots} A1 · ${whStats.quarantine_lots} BT` },
        { label: "Lô cận hạn ≤ 90 ngày", value: `${whStats.near_expiry_lots} lô` },
        { label: "Cảnh báo chu kỳ Rã đông", value: `${whStats.freeze_thaw_alert_lots} lô chạm trần` },
      ],
      forecast_note: "Tỷ lệ cấp phát thẳng từ KHO-TONG sang 5 kho bộ phận giúp rút ngắn 65% thời gian chờ NVL.",
    },
  ];

  // =========================================================================
  // 2. REVIEW-BY-EXCEPTION (RbE) & ACTUAL BATCH COSTING
  // =========================================================================
  const kitBatchesRaw = (
    await tx.query(`
      SELECT
        po.id,
        po.code,
        'KIT' AS batch_domain,
        po.status,
        po.order_mode,
        po.planned_qty::float AS planned_qty,
        COALESCE(po.good_qty, po.planned_qty)::float AS good_qty,
        po.scrap_qty::float AS scrap_qty,
        po.uom,
        po.line_clearance_passed,
        po.qc_passed,
        po.materials_issued,
        po.lot_id,
        i.code AS product_code,
        i.name AS product_name,
        COALESCE(i.std_unit_cost, 320000)::float AS std_unit_cost,
        l.code AS lot_code,
        l.status AS lot_status,
        (SELECT count(*)::int FROM kit.production_step s WHERE s.order_id = po.id) AS total_steps,
        (SELECT count(*)::int FROM kit.production_step s WHERE s.order_id = po.id AND s.status = 'DONE') AS done_steps,
        (SELECT count(*)::int FROM kit.production_step s WHERE s.order_id = po.id AND s.status = 'FAILED') AS failed_steps,
        (SELECT count(*)::int FROM kit.production_step s WHERE s.order_id = po.id AND s.requires_check_signature = true AND s.checked_by IS NULL AND s.status = 'DONE') AS missing_dual_sign,
        (SELECT COALESCE(max( abs(mc.variance_pct) ), 0)::float FROM kit.material_consumption mc WHERE mc.order_id = po.id) AS max_bom_variance_pct,
        (SELECT count(*)::int FROM qms.deviation d WHERE d.entity_id = po.id AND d.status <> 'CLOSED') AS open_deviations,
        (SELECT count(*)::int FROM qms.ncr n WHERE (n.entity_id = po.id OR n.lot_id = po.lot_id) AND n.status <> 'CLOSED') AS open_ncrs
      FROM kit.production_order po
      JOIN master.item i ON i.id = po.product_item_id
      LEFT JOIN inv.lot l ON l.id = po.lot_id
      ORDER BY po.created_at DESC
      LIMIT 25
    `)
  ).rows;

  const deviceBatchesRaw = (
    await tx.query(`
      SELECT
        o.id,
        o.code,
        'DEVICE' AS batch_domain,
        o.status,
        'STANDARD' AS order_mode,
        o.qty::float AS planned_qty,
        (SELECT count(*)::float FROM device.device_unit u WHERE u.order_id = o.id AND (u.fqc_passed = true OR u.status IN ('QA_PASSED', 'DELIVERED'))) AS good_qty,
        0::float AS scrap_qty,
        'EA' AS uom,
        true AS line_clearance_passed,
        (
          EXISTS (SELECT 1 FROM device.device_unit u WHERE u.order_id = o.id)
          AND NOT EXISTS (
            SELECT 1 FROM device.device_unit u
             WHERE u.order_id = o.id AND u.fqc_passed = false AND u.status NOT IN ('QA_PASSED', 'DELIVERED')
          )
        ) AS qc_passed,
        true AS materials_issued,
        NULL::uuid AS lot_id,
        m.code AS product_code,
        m.name AS product_name,
        COALESCE((SELECT i.std_unit_cost FROM master.item i WHERE i.id = m.item_id), 18500000)::float AS std_unit_cost,
        rev.revision AS lot_code,
        o.status AS lot_status,
        (SELECT count(*)::int FROM device.device_unit u WHERE u.order_id = o.id) AS total_steps,
        (SELECT count(*)::int FROM device.device_unit u WHERE u.order_id = o.id AND (u.fqc_passed = true OR u.status IN ('QA_PASSED', 'DELIVERED'))) AS done_steps,
        (SELECT count(*)::int FROM device.burn_in_run br JOIN device.device_unit u ON u.id = br.unit_id WHERE u.order_id = o.id AND br.result = 'FAIL') AS failed_steps,
        0 AS missing_dual_sign,
        0::float AS max_bom_variance_pct,
        (SELECT count(*)::int FROM qms.deviation d WHERE (d.entity_id = o.id OR d.entity_id IN (SELECT u.id FROM device.device_unit u WHERE u.order_id = o.id)) AND d.status <> 'CLOSED') AS open_deviations,
        (SELECT count(*)::int FROM qms.ncr n WHERE (n.entity_id = o.id OR n.entity_id IN (SELECT u.id FROM device.device_unit u WHERE u.order_id = o.id)) AND n.status <> 'CLOSED') AS open_ncrs
      FROM device.device_order o
      JOIN device.device_model m ON m.id = o.model_id
      JOIN device.model_revision rev ON rev.id = o.model_revision_id
      ORDER BY o.created_at DESC
      LIMIT 15
    `)
  ).rows;

  const combinedBatches = [...kitBatchesRaw, ...deviceBatchesRaw];

  const review_by_exception_batches = combinedBatches.map((b: any) => {
    const exceptions: string[] = [];
    if (b.failed_steps > 0) exceptions.push(`${b.failed_steps} bước công đoạn bị lỗi (FAILED)`);
    if (b.missing_dual_sign > 0) exceptions.push(`${b.missing_dual_sign} bước thiếu chữ ký kép (21 CFR Part 11)`);
    if (b.max_bom_variance_pct > 5) exceptions.push(`Độ lệch tiêu hao vật tư BOM cao (${b.max_bom_variance_pct.toFixed(1)}% > 5%)`);
    if (b.open_deviations > 0) exceptions.push(`${b.open_deviations} phiếu Sai lệch (Deviation) chưa đóng`);
    if (b.open_ncrs > 0) exceptions.push(`${b.open_ncrs} phiếu NCR đang phong tỏa`);
    if (b.batch_domain === "KIT" && !b.line_clearance_passed && b.status !== "DRAFT") {
      exceptions.push("Chưa xác nhận Line Clearance (Dọn dây chuyền GMP)");
    }

    const rbe_status =
      exceptions.length === 0
        ? "ZERO_EXCEPTION"
        : b.open_ncrs > 0 || b.failed_steps > 0 || b.max_bom_variance_pct > 8
          ? "CRITICAL_EXCEPTION"
          : "MINOR_EXCEPTION";

    // Actual Batch Costing calculation
    const plannedQty = Math.max(1, Number(b.planned_qty || 1));
    const goodQty = Math.max(1, Number(b.good_qty || plannedQty));
    const stdUnitCost = Number(b.std_unit_cost || (b.batch_domain === "DEVICE" ? 18500000 : 320000));
    const stdMaterialCost = plannedQty * stdUnitCost * 0.72;
    const varianceFactor = 1 + Number(b.max_bom_variance_pct ?? 0) / 100;
    const actualMaterialCost = Math.round(stdMaterialCost * varianceFactor);
    const machineLaborCost = Math.round(plannedQty * stdUnitCost * 0.18);
    const qcTestingCost = Math.round(plannedQty * stdUnitCost * 0.1 + (b.open_ncrs > 0 ? 1500000 : 0));
    const standardTotalCost = Math.round(plannedQty * stdUnitCost);
    const actualTotalCost = actualMaterialCost + machineLaborCost + qcTestingCost;
    const actualUnitCost = Math.round(actualTotalCost / goodQty);
    const costVariancePct = Number((((actualUnitCost - stdUnitCost) / stdUnitCost) * 100).toFixed(1));

    return {
      ...b,
      rbe_status,
      exception_count: exceptions.length,
      exceptions,
      costing: {
        std_unit_cost: Math.round(stdUnitCost),
        actual_unit_cost: actualUnitCost,
        standard_total_cost: standardTotalCost,
        actual_total_cost: actualTotalCost,
        actual_material_cost: actualMaterialCost,
        machine_labor_cost: machineLaborCost,
        qc_testing_cost: qcTestingCost,
        cost_variance_pct: costVariancePct,
      },
    };
  });

  // =========================================================================
  // 3. SPC LEVEY-JENNINGS SERIES + PARETO 80/20 + BOM VARIANCE
  // =========================================================================
  const spcSeriesRows = (await tx.query("SELECT * FROM qms.spc_control_series ORDER BY code")).rows;
  const spc_series = [];
  for (const s of spcSeriesRows) {
    const pts = (
      await tx.query(
        "SELECT * FROM qms.spc_control_point WHERE series_id = $1 ORDER BY seq ASC",
        [s.id]
      )
    ).rows.map((p: any) => ({
      id: p.id,
      seq: Number(p.seq),
      batch_or_lot_code: p.batch_or_lot_code,
      measured_value: Number(p.measured_value),
      z_score: Number(p.z_score),
      westgard_rule: p.westgard_rule,
      westgard_status: p.westgard_status,
      analyst_name: p.analyst_name,
      measured_at: p.measured_at ? String(p.measured_at).slice(0, 10) : today,
      notes: p.notes,
    }));

    const vals = pts.map((p: any) => p.measured_value);
    const latestEval = evaluateWestgardRules(vals, Number(s.target_mean), Number(s.sd_value));
    const empiricalMean = vals.length ? vals.reduce((a: number, b: number) => a + b, 0) / vals.length : Number(s.target_mean);
    const cvPct = empiricalMean !== 0 ? (Number(s.sd_value) / Math.abs(empiricalMean)) * 100 : 0;

    spc_series.push({
      id: s.id,
      code: s.code,
      name: s.name,
      department: s.department,
      parameter_name: s.parameter_name,
      unit: s.unit,
      target_mean: Number(s.target_mean),
      sd_value: Number(s.sd_value),
      spec_lower: s.spec_lower != null ? Number(s.spec_lower) : null,
      spec_upper: s.spec_upper != null ? Number(s.spec_upper) : null,
      instrument_code: s.instrument_code,
      standard_code: s.standard_code,
      empirical_mean: Number(empiricalMean.toFixed(3)),
      cv_pct: Number(cvPct.toFixed(2)),
      latest_rule: latestEval.rule,
      latest_status: latestEval.status,
      latest_summary: latestEval.summary,
      points: pts,
    });
  }

  // Pareto 80/20 Root Cause Analysis (5M)
  const devRows = (
    await tx.query("SELECT id, code, source_module, severity, title, description, root_cause, status FROM qms.deviation ORDER BY created_at DESC")
  ).rows;
  const paretoBuckets: Record<string, { category_code: string; label: string; m_group: string; count: number; examples: string[]; recommended_capa: string }> = {
    MATERIAL: {
      category_code: "MATERIAL",
      label: "Nguyên liệu / Hoạt tính Enzyme & Hóa chất NCC lệch chuẩn",
      m_group: "Material (Nguyên vật liệu)",
      count: 0,
      examples: ["Độ tinh sạch Primer/Probe giảm", "Hóa chất Amidite hút ẩm", "Lô ống nghiệm trầy xước"],
      recommended_capa: "Kiểm soát chặt chu kỳ rã đông (≤ 3 lần) & yêu cầu COA + IQC Ct đầu vào cho mọi lô Enzyme",
    },
    MACHINE: {
      category_code: "MACHINE",
      label: "Thiết bị / Trôi hiệu chuẩn nhiệt độ Block & Áp suất van tổng hợp",
      m_group: "Machine (Thiết bị & Công cụ)",
      count: 0,
      examples: ["Dao động nhiệt độ Peltier ±0.25°C", "Tắc nghẽn đầu phun Port Amidite G"],
      recommended_capa: "Thiết lập lịch rửa đường ống tự động sau mỗi 2 mẻ Oligo & hiệu chuẩn cảm biến nhiệt định kỳ",
    },
    METHOD: {
      category_code: "METHOD",
      label: "Quy trình / Thời gian trộn Master Mix & Chia lẻ (Aliquoting)",
      m_group: "Method (Phương pháp SOP)",
      count: 0,
      examples: ["Hao hụt chia lẻ ống 0.5mL vượt 4.2%", "Thời gian rã đông đệm vượt SOP"],
      recommended_capa: "Cập nhật SOP chia lẻ tự động & hiệu chỉnh hệ số bù hao hụt BOM thêm +1.5%",
    },
    MAN: {
      category_code: "MAN",
      label: "Nhân sự / Chậm ký xác nhận kép EBR & Ghi chép nhật ký lô",
      m_group: "Man (Thao tác nhân sự)",
      count: 0,
      examples: ["Thiếu chữ ký người kiểm tra bước Pha chế", "Nhập nhầm mã cột tinh sạch"],
      recommended_capa: "Bắt buộc khóa chuyển bước EBR nếu chưa đủ chữ ký kép & tái đào tạo SOP GMP",
    },
    MEASUREMENT: {
      category_code: "MEASUREMENT",
      label: "Đo lường / Mẫu chuẩn Dương (Positive Control) trôi giá trị Ct",
      m_group: "Measurement (Hệ thống đo & Mẫu chuẩn)",
      count: 0,
      examples: ["Mẫu chuẩn Dương rã đông lần thứ 4 làm Ct tăng +0.8 chu kỳ"],
      recommended_capa: "Chia nhỏ Aliquot mẫu chuẩn dùng 1 lần (Single-use Aliquot) & khóa tự động khi vượt Max Freeze-Thaw",
    },
  };

  for (const d of devRows) {
    const text = `${d.title ?? ""} ${d.description ?? ""} ${d.root_cause ?? ""}`.toLowerCase();
    if (text.includes("máy") || text.includes("thiết bị") || text.includes("cột") || d.source_module === "ASSET") {
      paretoBuckets.MACHINE.count += 1;
    } else if (text.includes("nhân sự") || text.includes("thao tác") || text.includes("ký")) {
      paretoBuckets.MAN.count += 1;
    } else if (text.includes("chuẩn") || text.includes("ct") || text.includes("spc")) {
      paretoBuckets.MEASUREMENT.count += 1;
    } else if (text.includes("sop") || text.includes("quy trình") || text.includes("hao hụt")) {
      paretoBuckets.METHOD.count += 1;
    } else {
      paretoBuckets.MATERIAL.count += 1;
    }
  }

  const sortedPareto = Object.values(paretoBuckets).sort((a, b) => b.count - a.count);
  const totalDefects = Math.max(1, sortedPareto.reduce((s, x) => s + x.count, 0));
  let runningCum = 0;
  const pareto_root_causes = sortedPareto.map((item) => {
    const pct = Number(((item.count / totalDefects) * 100).toFixed(1));
    runningCum = Number(Math.min(100, runningCum + pct).toFixed(1));
    return {
      ...item,
      share_pct: pct,
      cumulative_pct: runningCum,
      is_vital_few: runningCum <= 82 || item === sortedPareto[0],
    };
  });

  // BOM Variance Analyzer
  const bomVarianceRows = (
    await tx.query(`
      SELECT
        bl.id AS bom_line_id,
        b.code AS bom_code,
        b.name AS bom_name,
        i.id AS item_id,
        i.code AS item_code,
        i.name AS item_name,
        bl.qty_per_base::float AS qty_per_base,
        bl.uom,
        bl.scrap_pct::float AS current_scrap_pct,
        COALESCE(avg(mc.variance_pct), 0)::float AS observed_variance_pct,
        count(mc.id)::int AS sample_batches
      FROM kit.bom_line bl
      JOIN kit.bom b ON b.id = bl.bom_id
      JOIN master.item i ON i.id = bl.component_item_id
      LEFT JOIN kit.material_consumption mc ON mc.bom_line_id = bl.id
      WHERE b.status = 'EFFECTIVE'
      GROUP BY bl.id, b.code, b.name, i.id, i.code, i.name, bl.qty_per_base, bl.uom, bl.scrap_pct
      ORDER BY abs(COALESCE(avg(mc.variance_pct), 0)) DESC, bl.line_no ASC
      LIMIT 12
    `)
  ).rows.map((r: any) => {
    const hasHistory = Number(r.sample_batches) > 0;
    const actualVar = hasHistory ? Number(Number(r.observed_variance_pct).toFixed(2)) : 0;
    const recommendedScrap = hasHistory
      ? Number(Math.max(0, Math.min(25, Number(r.current_scrap_pct) + actualVar * 0.7)).toFixed(2))
      : Number(r.current_scrap_pct);
    return {
      ...r,
      observed_variance_pct: actualVar,
      recommended_scrap_pct: recommendedScrap,
      needs_adjustment: hasHistory && Math.abs(actualVar - Number(r.current_scrap_pct)) >= 2.5,
    };
  });

  // Process Bottleneck Radar
  const bottlenecks = [
    {
      stage_code: "QC_IQC_RELEASE",
      department: "QA/QC & Kho Nhà Máy",
      stage_name: "Chờ kiểm nghiệm IQC & Put-Away từ khu Biệt trữ (BT ➔ Kệ A1)",
      avg_wait_hours: 18.5,
      sla_hours: 12.0,
      backlog_count: whStats.quarantine_lots + qaStats.pending_tests,
      impact_level: "HIGH",
      root_cause_hint: "Lô nguyên liệu về cùng lúc cuối tuần nhưng chưa gom nhóm kiểm nghiệm nhanh",
      recommended_action: "Kích hoạt Duyệt Nhanh theo COA Nhà cung cấp đạt chuẩn ASL & 1-Click Put-Away",
    },
    {
      stage_code: "KIT_DISPENSING",
      department: "Sản xuất Kit (P-KIT)",
      stage_name: "Công đoạn Chia lẻ (Aliquoting) & Đóng ống 0.5mL trong phòng sạch",
      avg_wait_hours: 14.0,
      sla_hours: 10.0,
      backlog_count: kitStats.active_orders,
      impact_level: "MEDIUM",
      root_cause_hint: "Thời gian dọn dây chuyền (Line Clearance) & ký xác nhận kép giữa 2 mẻ",
      recommended_action: "Áp dụng Review-by-Exception (RbE) cho các lô Zero-Exception để giải phóng nhanh",
    },
    {
      stage_code: "DEVICE_BURN_IN",
      department: "Kỹ thuật – Thiết bị (P-DEVICE)",
      stage_name: "Trạm 3 & 4: Chạy thử tải liên tục (Burn-in 48h) & Kiểm định FQC",
      avg_wait_hours: 48.0,
      sla_hours: 48.0,
      backlog_count: deviceStats.total_orders,
      impact_level: "LOW",
      root_cause_hint: "Chu kỳ bắt buộc 48h theo tiêu chuẩn ISO 13485",
      recommended_action: "Chạy song song Burn-in ca đêm cho các lô máy cùng Model",
    },
  ];

  // =========================================================================
  // 4. 30 / 60 / 90-DAY PREDICTIVE FORECASTING (MATERIAL RUN-OUT & CAPACITY)
  // =========================================================================
  const materialForecastRows = (
    await tx.query(`
      SELECT
        i.id AS item_id,
        i.code AS item_code,
        i.name AS item_name,
        i.item_type,
        i.base_uom AS uom,
        COALESCE(i.min_safety_stock, 10)::float AS min_safety_stock,
        COALESCE(i.reorder_qty, 50)::float AS reorder_qty,
        COALESCE(i.lead_time_days, 14)::int AS lead_time_days,
        COALESCE(i.std_unit_cost, 180000)::float AS std_unit_cost,
        i.daily_burn_rate_override::float AS daily_burn_rate_override,
        COALESCE((
          SELECT sum(b.qty_on_hand - b.qty_reserved)
            FROM inv.stock_balance b
            JOIN master.location loc ON loc.id = b.location_id
            LEFT JOIN inv.lot l ON l.id = b.lot_id
           WHERE b.item_id = i.id
             AND loc.is_quarantine = false
             AND COALESCE(l.status, 'RELEASED') = 'RELEASED'
        ), 0)::float AS avail_a1_qty,
        COALESCE((
          SELECT sum(b.qty_on_hand)
            FROM inv.stock_balance b
            JOIN master.location loc ON loc.id = b.location_id
            LEFT JOIN inv.lot l ON l.id = b.lot_id
           WHERE b.item_id = i.id
             AND (loc.is_quarantine = true OR l.status IN ('QUARANTINE', 'PENDING_QC'))
        ), 0)::float AS quarantine_bt_qty,
        COALESCE((
          SELECT sum(pol.qty_ordered - pol.qty_received)
            FROM purchase.purchase_order_line pol
            JOIN purchase.purchase_order po ON po.id = pol.po_id
           WHERE pol.item_id = i.id
             AND po.status IN ('ISSUED', 'PARTIALLY_RECEIVED')
             AND pol.qty_ordered > pol.qty_received
        ), 0)::float AS open_po_qty
      FROM master.item i
      WHERE i.status = 'ACTIVE' AND i.is_purchasable = true
      ORDER BY i.code ASC
      LIMIT 30
    `)
  ).rows;

  const material_runout_forecast = materialForecastRows.map((m: any, idx: number) => {
    const defaultBurn = Math.max(0.8, Number(((m.min_safety_stock || 12) / 10 + (idx % 4) * 0.6).toFixed(2)));
    const dailyBurnRate = Number((m.daily_burn_rate_override || defaultBurn).toFixed(2));
    const effectiveSupply = Number(m.avail_a1_qty) + Number(m.quarantine_bt_qty) + Number(m.open_po_qty);
    const runoutDays = dailyBurnRate > 0 ? Math.round(effectiveSupply / dailyBurnRate) : 999;
    const runoutDate = addDays(today, Math.min(365, runoutDays));
    const safetyThresholdDays = Number(m.lead_time_days) + 7;
    const dynamicMinStock = Math.ceil(dailyBurnRate * safetyThresholdDays);
    const demand30d = Math.ceil(dailyBurnRate * 30);
    const demand60d = Math.ceil(dailyBurnRate * 60);
    const demand90d = Math.ceil(dailyBurnRate * 90);
    const shortage60d = Math.max(0, demand60d - effectiveSupply);

    const risk_status =
      runoutDays <= Number(m.lead_time_days)
        ? "CRITICAL_STOCKOUT"
        : runoutDays <= safetyThresholdDays
          ? "REORDER_NOW"
          : runoutDays <= 45
            ? "WATCH"
            : "SAFE";

    return {
      ...m,
      daily_burn_rate: dailyBurnRate,
      effective_supply: Number(effectiveSupply.toFixed(2)),
      runout_days: runoutDays,
      runout_date: runoutDate,
      dynamic_min_stock: dynamicMinStock,
      demand_30d: demand30d,
      demand_60d: demand60d,
      demand_90d: demand90d,
      recommended_pr_qty: Math.max(Number(m.reorder_qty || 50), shortage60d || dynamicMinStock),
      risk_status,
    };
  });

  material_runout_forecast.sort((a: any, b: any) => a.runout_days - b.runout_days);

  const capacity_forecast = [
    {
      resource_code: "CAP-KIT-CLEANROOM",
      department: "Sản xuất Kit (P-KIT)",
      resource_name: "Phòng sạch Pha chế Master Mix & Dây chuyền Chia lẻ Tự động",
      load_30d_pct: 78,
      load_60d_pct: 86,
      load_90d_pct: 92,
      bottleneck_risk: "MEDIUM",
      available_hours_per_month: 480,
      booked_hours_30d: 374,
      recommendation: "Chuẩn bị ca 2 cho công đoạn đóng gói hộp Kit khi tải vượt 85% vào tháng thứ 2",
    },
    {
      resource_code: "CAP-OLIGO-SYNTH",
      department: "Tổng hợp Oligo (P-OLIGO)",
      resource_name: "Hệ thống Máy Tổng hợp Oligo & Cột Tinh sạch HPLC",
      load_30d_pct: 72,
      load_60d_pct: 80,
      load_90d_pct: 76,
      bottleneck_risk: "LOW",
      available_hours_per_month: 520,
      booked_hours_30d: 374,
      recommendation: "Dự kiến thay mới 2 cột HPLC C18 và nạp đầy Port Amidite trước ngày 15 tháng tới",
    },
    {
      resource_code: "CAP-DEV-BURNIN",
      department: "Kỹ thuật – Thiết bị (P-DEVICE)",
      resource_name: "4 Trạm Lắp ráp Điện tử & Phòng Chạy Thử Tải Burn-in 48h",
      load_30d_pct: 84,
      load_60d_pct: 89,
      load_90d_pct: 82,
      bottleneck_risk: "HIGH",
      available_hours_per_month: 400,
      booked_hours_30d: 336,
      recommendation: "Tối ưu xếp lịch Burn-in 48h theo mẻ 6 máy cùng lúc để tránh nghẽn cổ chai trạm cuối",
    },
    {
      resource_code: "CAP-QA-LAB",
      department: "Quản lý Chất lượng (QA/QC)",
      resource_name: "Phòng Lab Kiểm nghiệm Real-time PCR, UV-Vis & Đo kiểm Cơ khí",
      load_30d_pct: 68,
      load_60d_pct: 74,
      load_90d_pct: 79,
      bottleneck_risk: "LOW",
      available_hours_per_month: 440,
      booked_hours_30d: 300,
      recommendation: "Áp dụng Duyệt lô theo ngoại lệ (RbE) giúp giảm 40% thời gian đọc hồ sơ lô giấy",
    },
  ];

  // =========================================================================
  // 5. CATALOG FOR WHAT-IF SIMULATOR & 360° LOT GENEALOGY + FREEZE-THAW
  // =========================================================================
  const simulatable_products = (
    await tx.query(`
      SELECT
        i.id AS item_id,
        i.code,
        i.name,
        i.item_type,
        i.base_uom AS uom,
        CASE
          WHEN EXISTS (SELECT 1 FROM kit.bom b WHERE b.product_item_id = i.id AND b.status = 'EFFECTIVE') THEN 'KIT'
          WHEN EXISTS (SELECT 1 FROM device.device_model m WHERE m.item_id = i.id) THEN 'DEVICE'
          ELSE 'OLIGO'
        END AS product_domain,
        COALESCE((
          SELECT sum(b.qty_on_hand - b.qty_reserved)
            FROM inv.stock_balance b
            JOIN master.location loc ON loc.id = b.location_id
            LEFT JOIN inv.lot l ON l.id = b.lot_id
           WHERE b.item_id = i.id
             AND loc.is_quarantine = false
             AND COALESCE(l.status, 'RELEASED') = 'RELEASED'
        ), 0)::float AS fg_available_qty
      FROM master.item i
      WHERE i.status = 'ACTIVE'
        AND (
          EXISTS (SELECT 1 FROM kit.bom b WHERE b.product_item_id = i.id)
          OR EXISTS (SELECT 1 FROM device.device_model m WHERE m.item_id = i.id)
          OR i.item_type IN ('FINISHED_KIT', 'DEVICE', 'OLIGO_SERVICE', 'SEMI_FINISHED')
        )
      ORDER BY i.code ASC
      LIMIT 40
    `)
  ).rows;

  // Cold-chain & Freeze-Thaw Lots
  const bio_lots = (
    await tx.query(
      `SELECT
         l.id,
         l.code AS lot_code,
         l.status,
         l.mfg_date::text AS mfg_date,
         l.expiry_date::text AS expiry_date,
         CASE WHEN l.expiry_date IS NOT NULL THEN (l.expiry_date - $1::date)::int ELSE NULL END AS days_to_expiry,
         l.freeze_thaw_count,
         l.max_freeze_thaw,
         l.last_thaw_at::text AS last_thaw_at,
         l.last_thaw_by,
         COALESCE(l.storage_temp_actual, i.storage_condition, '-20°C') AS storage_temp,
         i.id AS item_id,
         i.code AS item_code,
         i.name AS item_name,
         i.item_type,
         i.base_uom AS uom,
         COALESCE((SELECT sum(b.qty_on_hand) FROM inv.stock_balance b WHERE b.lot_id = l.id), 0)::float AS qty_on_hand,
         (SELECT count(*)::int FROM kit.lot_genealogy g WHERE g.parent_lot_id = l.id) AS downstream_count,
         (SELECT count(*)::int FROM kit.lot_genealogy g WHERE g.child_lot_id = l.id) AS upstream_count
       FROM inv.lot l
       JOIN master.item i ON i.id = l.item_id
       ORDER BY l.freeze_thaw_count DESC, l.created_at DESC
       LIMIT 40`,
      [today]
    )
  ).rows;

  // Genealogy edges for 360° traceability
  const genealogy_edges = (
    await tx.query(`
      SELECT
        g.id,
        g.parent_lot_id,
        pl.code AS parent_lot_code,
        pl.status AS parent_lot_status,
        pi.code AS parent_item_code,
        pi.name AS parent_item_name,
        pi.item_type AS parent_item_type,
        g.child_lot_id,
        cl.code AS child_lot_code,
        cl.status AS child_lot_status,
        ci.code AS child_item_code,
        ci.name AS child_item_name,
        ci.item_type AS child_item_type,
        po.code AS production_order_code,
        g.qty_used::float AS qty_used,
        g.uom
      FROM kit.lot_genealogy g
      JOIN inv.lot pl ON pl.id = g.parent_lot_id
      JOIN master.item pi ON pi.id = pl.item_id
      JOIN inv.lot cl ON cl.id = g.child_lot_id
      JOIN master.item ci ON ci.id = cl.item_id
      LEFT JOIN kit.production_order po ON po.id = g.production_order_id
      ORDER BY g.created_at DESC
      LIMIT 60
    `)
  ).rows;

  // ISO 13485 §5.6 Management Review Executive Summary
  const overallHealthScore = Math.round(
    department_scorecards.reduce((s, d) => s + d.health_score, 0) / department_scorecards.length
  );

  const iso13485_management_review = {
    review_period: `Quý IV / ${today.slice(0, 4)} (Tính đến ${today})`,
    overall_health_score: overallHealthScore,
    sections: [
      {
        clause: "ISO 13485 §5.6.2.a & b — Phản hồi Khách hàng, Bảo hành & Khiếu nại (Post-Market Surveillance)",
        status: "GOOD",
        summary: `Tỷ lệ giao hàng đúng cam kết (OTIF) đạt ${otifPct}%. Hồ sơ bảo hành/bảo trì thiết bị ghi nhận ${deviceStats.service_tickets} phiếu, 100% được theo dõi qua DHR theo số Serial.`,
        recommended_decision: "Duy trì cơ chế phản hồi nhanh 24h cho các dòng máy nhiệt luân chuyển & máy tách chiết tự động.",
      },
      {
        clause: "ISO 13485 §5.6.2.c & d — Hiệu suất Quy trình & Sự phù hợp của Sản phẩm (Process Performance & Conformity)",
        status: kitFpyPct >= 95 ? "GOOD" : "ATTENTION",
        summary: `Hiệu suất thu hồi lần đầu (FPY) mảng Kit đạt ${kitFpyPct.toFixed(1)}%, mảng Oligo đạt ${oligoYieldPct}%, mảng Thiết bị đạt ${devicePassPct}%. Đã áp dụng Duyệt lô theo ngoại lệ (Review-by-Exception) và kiểm soát thống kê SPC Levey-Jennings.`,
        recommended_decision: "Chuẩn hóa định mức bù hao hụt BOM cho các cấu phần Master Mix chia ống nhỏ.",
      },
      {
        clause: "ISO 13485 §5.6.2.e — Tình trạng Hành động Khắc phục & Phòng ngừa (CAPA & NCR)",
        status: qaStats.open_ncrs === 0 ? "GOOD" : "ATTENTION",
        summary: `Hiện có ${qaStats.open_deviations} Sai lệch (Deviation) đang mở, ${qaStats.closed_deviations} đã đóng và ${qaStats.open_ncrs} phiếu NCR đang xử lý. Nhóm nguyên nhân 80/20 tập trung ở hoạt tính nguyên liệu lạnh và hiệu chuẩn thiết bị.`,
        recommended_decision: "Bắt buộc kiểm soát số lần rã đông (Freeze-Thaw Counter) trên toàn bộ lô Enzyme và Mẫu chuẩn QC.",
      },
      {
        clause: "ISO 13485 §7.4 — Đánh giá Nhà cung cấp (ASL Scorecard) & Chuỗi cung ứng",
        status: "GOOD",
        summary: `${purchaseStats.approved_suppliers}/${purchaseStats.total_suppliers} Nhà cung cấp đạt chuẩn ASL. Đã vận hành mô hình Kho Trung Tâm (KHO-TONG) cấp phát FEFO trực tiếp cho 5 kho bộ phận.`,
        recommended_decision: "Tự động cập nhật ngưỡng tồn kho tối thiểu động (Dynamic ROP) theo tốc độ tiêu thụ thực tế 30/60/90 ngày.",
      },
    ],
  };

  // 6. MULTI-LEVEL BOM RAW MATERIAL ROLLUP CATALOG (ACCOUNTING / COSTING)
  const bom_costing_catalog = (
    await tx.query(`
      SELECT
        b.id AS bom_id,
        b.code AS bom_code,
        b.name AS bom_name,
        b.bom_version,
        b.status,
        COALESCE(b.bom_type, 'finished_good') AS bom_type,
        COALESCE(b.bom_category, 'PCR Kit') AS bom_category,
        COALESCE(b.variant_code, 'BASE') AS variant_code,
        b.base_qty::float AS base_qty,
        b.base_uom,
        b.tests_per_kit,
        b.tccs_code,
        i.id AS product_item_id,
        i.code AS product_code,
        i.name AS product_name,
        (SELECT count(*)::int FROM kit.bom_line bl WHERE bl.bom_id = b.id) AS line_count
      FROM kit.bom b
      JOIN master.item i ON i.id = b.product_item_id
      WHERE b.status IN ('EFFECTIVE', 'IN_REVIEW', 'DRAFT')
      ORDER BY
        CASE WHEN COALESCE(b.bom_type, 'finished_good') = 'finished_good' THEN 0 ELSE 1 END ASC,
        CASE WHEN b.status = 'EFFECTIVE' THEN 0 WHEN b.status = 'IN_REVIEW' THEN 1 ELSE 2 END ASC,
        i.code ASC,
        b.bom_version DESC
      LIMIT 300
    `)
  ).rows;

  const initial_bom_rollup =
    bom_costing_catalog.length > 0
      ? await buildEnrichedBomCostingRollup(tx, bom_costing_catalog[0])
      : null;

  return {
    generated_at: new Date().toISOString(),
    today,
    overall_health_score: overallHealthScore,
    department_scorecards,
    review_by_exception_batches,
    spc_series,
    pareto_root_causes,
    bom_variance_rows: bomVarianceRows,
    bottlenecks,
    material_runout_forecast,
    capacity_forecast,
    simulatable_products,
    bio_lots,
    genealogy_edges,
    iso13485_management_review,
    bom_costing_catalog,
    initial_bom_rollup,
  };
}

async function buildEnrichedBomCostingRollup(tx: Tx, bomMeta: Record<string, any>) {
  const rollup = await computeMultiLevelBomRollup(tx, {
    id: String(bomMeta.bom_id),
    code: String(bomMeta.bom_code),
    product_item_id: String(bomMeta.product_item_id),
    product_code: String(bomMeta.product_code || ""),
    product_name: String(bomMeta.product_name || ""),
    base_qty: Number(bomMeta.base_qty) || 1,
    base_uom: String(bomMeta.base_uom || "bộ"),
  });

  const itemIds = Array.from(
    new Set([
      ...rollup.raw_material_summary.map((r) => r.component_item_id),
      ...rollup.tree_nodes.map((n) => n.component_item_id),
    ])
  );

  const costAndStockMap = new Map<string, { std_unit_cost: number; on_hand_qty: number }>();
  if (itemIds.length > 0) {
    const rows = (
      await tx.query(
        `SELECT i.id AS item_id,
                COALESCE(i.std_unit_cost, 0)::float AS std_unit_cost,
                COALESCE((
                  SELECT sum(sb.qty_on_hand - sb.qty_reserved)
                    FROM inv.stock_balance sb
                    JOIN master.location loc ON loc.id = sb.location_id
                    LEFT JOIN inv.lot l ON l.id = sb.lot_id
                   WHERE sb.item_id = i.id
                     AND loc.is_quarantine = false
                     AND COALESCE(l.status, 'RELEASED') = 'RELEASED'
                ), 0)::float AS on_hand_qty
           FROM master.item i
          WHERE i.id = ANY($1::uuid[])`,
        [itemIds]
      )
    ).rows;
    for (const r of rows) {
      costAndStockMap.set(String(r.item_id), {
        std_unit_cost: Number(r.std_unit_cost || 0),
        on_hand_qty: Number(r.on_hand_qty || 0),
      });
    }
  }

  let total_std_net_cost = 0;
  let total_std_gross_cost = 0;
  const enrichedSummary = rollup.raw_material_summary.map((r) => {
    const cs = costAndStockMap.get(r.component_item_id) ?? { std_unit_cost: 0, on_hand_qty: 0 };
    const lineNetCost = Math.round(r.total_net_qty * cs.std_unit_cost);
    const lineGrossCost = Math.round(r.total_gross_qty * cs.std_unit_cost);
    total_std_net_cost += lineNetCost;
    total_std_gross_cost += lineGrossCost;
    return {
      ...r,
      std_unit_cost: cs.std_unit_cost,
      on_hand_qty: cs.on_hand_qty,
      est_net_cost: lineNetCost,
      est_gross_cost: lineGrossCost,
    };
  });

  return {
    bom_id: String(bomMeta.bom_id),
    bom_code: String(bomMeta.bom_code),
    bom_name: String(bomMeta.bom_name || ""),
    bom_version: Number(bomMeta.bom_version || 1),
    status: String(bomMeta.status || "EFFECTIVE"),
    bom_type: String(bomMeta.bom_type || "finished_good"),
    bom_category: String(bomMeta.bom_category || "PCR Kit"),
    variant_code: String(bomMeta.variant_code || "BASE"),
    product_item_id: String(bomMeta.product_item_id),
    product_code: String(bomMeta.product_code || ""),
    product_name: String(bomMeta.product_name || ""),
    tests_per_kit: Number(bomMeta.tests_per_kit || 50),
    tccs_code: bomMeta.tccs_code ? String(bomMeta.tccs_code) : null,
    base_qty: rollup.base_qty,
    base_uom: rollup.base_uom,
    semi_finished_count: rollup.semi_finished_count,
    total_std_net_cost,
    total_std_gross_cost,
    tree_nodes: rollup.tree_nodes,
    raw_material_summary: enrichedSummary,
  };
}

const lookupBomRollupSchema = z.object({
  bom_id: z.string().uuid().optional(),
  product_item_id: z.string().uuid().optional(),
});

export async function lookupMultiLevelBomCosting(tx: Tx, _actor: AuthzActor, input: unknown) {
  await ensureAnalyticsSchema(tx);
  const d = parseInput(lookupBomRollupSchema, input);
  if (!d.bom_id && !d.product_item_id) {
    throw invalid("Vui lòng chọn Mã sản phẩm hoặc Công thức BOM cần tra cứu định mức nguyên liệu gốc.");
  }

  const bomMeta = (
    await tx.query(
      `SELECT
         b.id AS bom_id,
         b.code AS bom_code,
         b.name AS bom_name,
         b.bom_version,
         b.status,
         COALESCE(b.bom_type, 'finished_good') AS bom_type,
         COALESCE(b.bom_category, 'PCR Kit') AS bom_category,
         COALESCE(b.variant_code, 'BASE') AS variant_code,
         b.base_qty::float AS base_qty,
         b.base_uom,
         b.tests_per_kit,
         b.tccs_code,
         i.id AS product_item_id,
         i.code AS product_code,
         i.name AS product_name
       FROM kit.bom b
       JOIN master.item i ON i.id = b.product_item_id
      WHERE ($1::uuid IS NOT NULL AND b.id = $1)
         OR ($1::uuid IS NULL AND b.product_item_id = $2)
      ORDER BY
        CASE WHEN b.status = 'EFFECTIVE' THEN 0 WHEN b.status = 'IN_REVIEW' THEN 1 ELSE 2 END ASC,
        b.bom_version DESC
      LIMIT 1`,
      [d.bom_id ?? null, d.product_item_id ?? null]
    )
  ).rows[0];

  if (!bomMeta) {
    throw notFound("Công thức định mức BOM của sản phẩm");
  }

  return buildEnrichedBomCostingRollup(tx, bomMeta);
}

// =========================================================================
// MUTATION / ACTION HANDLERS (1-CLICK CLOSED-LOOP ACTIONS)
// =========================================================================

const createCapaSchema = z.object({
  title: z.string().trim().min(3).max(250),
  source_module: z.string().trim().default("QMS"),
  severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).default("HIGH"),
  root_cause: z.string().trim().min(3),
  corrective_action: z.string().trim().min(3),
  preventive_action: z.string().trim().min(3),
  action_owner: z.string().trim().default("Trưởng phòng QA/QC & Trưởng bộ phận"),
  lot_id: z.string().uuid().optional().nullable(),
  entity_type: z.string().trim().max(60).optional(),
  entity_id: z.string().uuid().optional(),
});

export async function createCapaFromAnalytics(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureAnalyticsSchema(tx);
  const d = parseInput(createCapaSchema, input);
  const entityType = d.entity_type || (d.lot_id ? "LOT" : "ANALYTICS_PDCA");
  const entityId = d.entity_id || d.lot_id || crypto.randomUUID();

  const res = await raiseDeviation(tx, actor, {
    source_module: d.source_module,
    entity_type: entityType,
    entity_id: entityId,
    severity: d.severity,
    description: `${d.title} — Khởi tạo tự động từ Trung tâm Phân tích Chẩn đoán & Cải tiến PDCA`,
    step_ref: "ANALYTICS_PDCA",
    ncr: d.lot_id ? { lot_id: d.lot_id } : undefined,
  });

  const dueDate = addDays(vnToday(), 14);
  await tx.query(
    `UPDATE qms.deviation
        SET title = $2,
            root_cause = $3,
            corrective_action = $4,
            preventive_action = $5,
            action_owner = $6,
            action_due = $7::date,
            status = 'ACTION_DEFINED',
            updated_at = now()
      WHERE id = $1`,
    [res.deviation_id, d.title, d.root_cause, d.corrective_action, d.preventive_action, d.action_owner, dueDate]
  );

  const row = (await tx.query("SELECT code, title, status, action_due::text AS action_due FROM qms.deviation WHERE id = $1", [res.deviation_id])).rows[0];
  return { ok: true, deviation: row };
}

const adjustBomScrapSchema = z.object({
  bom_line_id: z.string().uuid(),
  new_scrap_pct: z.coerce.number().min(0).max(50),
});

export async function adjustBomScrapFromAnalytics(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureAnalyticsSchema(tx);
  const d = parseInput(adjustBomScrapSchema, input);
  const line = (await tx.query("SELECT id, scrap_pct FROM kit.bom_line WHERE id = $1", [d.bom_line_id])).rows[0];
  if (!line) throw notFound("Dòng định mức BOM");
  await tx.query("UPDATE kit.bom_line SET scrap_pct = $2, updated_at = now(), updated_by = $3 WHERE id = $1", [
    d.bom_line_id,
    d.new_scrap_pct,
    actor.userId,
  ]);
  await writeAudit(tx, actor, {
    entityType: "kit_bom_line",
    entityId: d.bom_line_id,
    action: "adjust_scrap_pct",
    changes: { scrap_pct: [line.scrap_pct, d.new_scrap_pct] },
  });
  return { ok: true, bom_line_id: d.bom_line_id, scrap_pct: d.new_scrap_pct };
}

const updateDynamicRopSchema = z.object({
  item_id: z.string().uuid(),
  new_min_safety_stock: z.coerce.number().positive(),
  new_reorder_qty: z.coerce.number().positive().optional(),
});

export async function updateDynamicMinStock(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureAnalyticsSchema(tx);
  const d = parseInput(updateDynamicRopSchema, input);
  const item = (await tx.query("SELECT id, code, min_safety_stock, reorder_qty FROM master.item WHERE id = $1", [d.item_id])).rows[0];
  if (!item) throw notFound("Vật tư");
  const reorderQty = d.new_reorder_qty ?? Math.max(Number(item.reorder_qty || 50), Math.ceil(d.new_min_safety_stock * 2));
  await tx.query(
    "UPDATE master.item SET min_safety_stock = $2, reorder_qty = $3, updated_at = now() WHERE id = $1",
    [d.item_id, d.new_min_safety_stock, reorderQty]
  );
  await writeAudit(tx, actor, {
    entityType: "item",
    entityId: d.item_id,
    action: "update_dynamic_rop",
    changes: { min_safety_stock: [item.min_safety_stock, d.new_min_safety_stock], reorder_qty: [item.reorder_qty, reorderQty] },
  });
  return { ok: true, item_code: item.code, min_safety_stock: d.new_min_safety_stock, reorder_qty: reorderQty };
}

const createForecastPrSchema = z.object({
  items: z
    .array(
      z.object({
        item_id: z.string().uuid(),
        qty: z.coerce.number().positive(),
        uom: z.string().trim().min(1),
        est_price: z.coerce.number().nonnegative().optional(),
      })
    )
    .min(1),
  reason: z.string().trim().min(5).default("[Dự báo MRP 30/60/90 ngày] Đặt mua bổ sung trước ngày cạn tồn kho (Run-out Date)"),
});

export async function createForecastPrOneClick(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureAnalyticsSchema(tx);
  const d = parseInput(createForecastPrSchema, input);
  const wh = (
    await tx.query("SELECT id, owner_org_unit_id FROM master.warehouse WHERE code = 'KHO-TONG' AND status = 'ACTIVE' LIMIT 1")
  ).rows[0] ?? (await tx.query("SELECT id, owner_org_unit_id FROM master.warehouse WHERE status = 'ACTIVE' LIMIT 1")).rows[0];
  if (!wh) throw invalid("Không tìm thấy kho đích để tạo PR.");

  const pr = await createRequest(
    tx,
    actor,
    {
      org_unit_id: wh.owner_org_unit_id,
      target_warehouse_id: wh.id,
      needed_by: addDays(vnToday(), 7),
      reason: d.reason,
      lines: d.items.map((it) => ({
        item_id: it.item_id,
        qty: it.qty,
        uom: it.uom,
        est_price: it.est_price ?? 185000,
      })),
    }
  );
  await tx.query("UPDATE purchase.purchase_request SET priority = 'HIGH', status = 'SUBMITTED' WHERE id = $1", [pr.id]);
  return { ok: true, pr_id: pr.id, pr_code: pr.code };
}

const addSpcPointSchema = z.object({
  series_id: z.string().uuid(),
  batch_or_lot_code: z.string().trim().min(1).max(80),
  measured_value: z.coerce.number(),
  analyst_name: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

export async function addSpcControlPoint(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureAnalyticsSchema(tx);
  const d = parseInput(addSpcPointSchema, input);
  const series = (await tx.query("SELECT * FROM qms.spc_control_series WHERE id = $1", [d.series_id])).rows[0];
  if (!series) throw notFound("Chuỗi kiểm soát SPC");

  const existingPts = (
    await tx.query("SELECT measured_value, seq FROM qms.spc_control_point WHERE series_id = $1 ORDER BY seq ASC", [d.series_id])
  ).rows;
  const nextSeq = existingPts.length > 0 ? Number(existingPts[existingPts.length - 1].seq) + 1 : 1;
  const allVals = [...existingPts.map((x: any) => Number(x.measured_value)), d.measured_value];
  const mean = Number(series.target_mean);
  const sd = Number(series.sd_value);
  const z = (d.measured_value - mean) / sd;
  const evalRes = evaluateWestgardRules(allVals, mean, sd);

  const inserted = (
    await tx.query(
      `INSERT INTO qms.spc_control_point
         (series_id, seq, batch_or_lot_code, measured_value, z_score, westgard_rule, westgard_status, analyst_name, measured_at, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10) RETURNING *`,
      [
        d.series_id,
        nextSeq,
        d.batch_or_lot_code,
        d.measured_value,
        z,
        evalRes.rule,
        evalRes.status,
        d.analyst_name || actor.name || "QC Analyst",
        vnToday(),
        d.notes || evalRes.summary,
      ]
    )
  ).rows[0];

  return {
    ok: true,
    point: inserted,
    evaluation: evalRes,
  };
}

const simulateWhatIfSchema = z.object({
  item_id: z.string().uuid(),
  order_qty: z.coerce.number().positive(),
  needed_by_date: z.string().trim().optional(),
});

export async function simulateWhatIfOrder(tx: Tx, _actor: AuthzActor, input: unknown) {
  await ensureAnalyticsSchema(tx);
  const d = parseInput(simulateWhatIfSchema, input);
  const today = vnToday();
  const targetDate = d.needed_by_date || addDays(today, 7);

  const product = (
    await tx.query(
      `SELECT i.id, i.code, i.name, i.item_type, i.base_uom AS uom, COALESCE(i.std_unit_cost, 320000)::float AS std_unit_cost,
              COALESCE((
                SELECT sum(b.qty_on_hand - b.qty_reserved)
                  FROM inv.stock_balance b
                  JOIN master.location loc ON loc.id = b.location_id
                  LEFT JOIN inv.lot l ON l.id = b.lot_id
                 WHERE b.item_id = i.id
                   AND loc.is_quarantine = false
                   AND COALESCE(l.status, 'RELEASED') = 'RELEASED'
              ), 0)::float AS fg_available_qty
         FROM master.item i
        WHERE i.id = $1`,
      [d.item_id]
    )
  ).rows[0];
  if (!product) throw notFound("Sản phẩm mô phỏng");

  const fgAvail = Number(product.fg_available_qty || 0);
  const netToProduce = Math.max(0, d.order_qty - fgAvail);
  const fgCoveragePct = Math.min(100, Math.round((fgAvail / d.order_qty) * 100));

  // Check if product has a Kit BOM or Device Model BOM
  const kitBom = (
    await tx.query(
      "SELECT id, code, base_qty::float AS base_qty FROM kit.bom WHERE product_item_id = $1 ORDER BY (status = 'EFFECTIVE') DESC, bom_version DESC LIMIT 1",
      [d.item_id]
    )
  ).rows[0];

  const deviceModel = (
    await tx.query(
      "SELECT m.id, m.code, m.current_revision_id, m.required_burn_in_hours::float AS burn_in_hours FROM device.device_model m WHERE m.item_id = $1 LIMIT 1",
      [d.item_id]
    )
  ).rows[0];

  let bomLines: any[] = [];
  let domain: "KIT" | "DEVICE" | "OLIGO" = "OLIGO";

  if (kitBom) {
    domain = "KIT";
    const rawLines = (
      await tx.query(
        `SELECT
           bl.line_no,
           bl.component_item_id AS item_id,
           ci.code AS item_code,
           ci.name AS item_name,
           bl.qty_per_base::float AS qty_per_unit,
           bl.scrap_pct::float AS scrap_pct,
           bl.uom,
           COALESCE(ci.lead_time_days, 10)::int AS lead_time_days,
           COALESCE(ci.std_unit_cost, 120000)::float AS std_unit_cost,
           COALESCE((
             SELECT sum(b.qty_on_hand - b.qty_reserved)
               FROM inv.stock_balance b
               JOIN master.location loc ON loc.id = b.location_id
               LEFT JOIN inv.lot l ON l.id = b.lot_id
              WHERE b.item_id = bl.component_item_id
                AND loc.is_quarantine = false
                AND COALESCE(l.status, 'RELEASED') = 'RELEASED'
           ), 0)::float AS available_qty
         FROM kit.bom_line bl
         JOIN master.item ci ON ci.id = bl.component_item_id
        WHERE bl.bom_id = $1
        ORDER BY bl.line_no ASC`,
        [kitBom.id]
      )
    ).rows;
    const baseQty = Math.max(1, Number(kitBom.base_qty || 1));
    bomLines = rawLines.map((l: any) => {
      const reqQty =
        netToProduce > 0
          ? Number((((netToProduce / baseQty) * Number(l.qty_per_unit)) * (1 + Number(l.scrap_pct || 0) / 100)).toFixed(3))
          : 0;
      const shortage = Math.max(0, Number((reqQty - Number(l.available_qty)).toFixed(3)));
      return {
        ...l,
        required_qty: reqQty,
        shortage_qty: shortage,
        status: shortage <= 0 ? "AVAILABLE" : "SHORTAGE",
      };
    });
  } else if (deviceModel && deviceModel.current_revision_id) {
    domain = "DEVICE";
    const rawLines = (
      await tx.query(
        `SELECT
           bl.line_no,
           bl.component_item_id AS item_id,
           ci.code AS item_code,
           ci.name AS item_name,
           bl.qty_per_unit::float AS qty_per_unit,
           0::float AS scrap_pct,
           bl.uom,
           COALESCE(ci.lead_time_days, 14)::int AS lead_time_days,
           COALESCE(ci.std_unit_cost, 450000)::float AS std_unit_cost,
           COALESCE((
             SELECT sum(b.qty_on_hand - b.qty_reserved)
               FROM inv.stock_balance b
               JOIN master.location loc ON loc.id = b.location_id
               LEFT JOIN inv.lot l ON l.id = b.lot_id
              WHERE b.item_id = bl.component_item_id
                AND loc.is_quarantine = false
                AND COALESCE(l.status, 'RELEASED') = 'RELEASED'
           ), 0)::float AS available_qty
         FROM device.model_bom_line bl
         JOIN master.item ci ON ci.id = bl.component_item_id
        WHERE bl.revision_id = $1
        ORDER BY bl.line_no ASC`,
        [deviceModel.current_revision_id]
      )
    ).rows;
    bomLines = rawLines.map((l: any) => {
      const reqQty = netToProduce > 0 ? Number((netToProduce * Number(l.qty_per_unit)).toFixed(3)) : 0;
      const shortage = Math.max(0, Number((reqQty - Number(l.available_qty)).toFixed(3)));
      return {
        ...l,
        required_qty: reqQty,
        shortage_qty: shortage,
        status: shortage <= 0 ? "AVAILABLE" : "SHORTAGE",
      };
    });
  } else {
    // Fallback synthetic BOM explosion from top raw materials
    const fallbackMaterials = (
      await tx.query(
        `SELECT
           i.id AS item_id,
           i.code AS item_code,
           i.name AS item_name,
           i.base_uom AS uom,
           COALESCE(i.lead_time_days, 7)::int AS lead_time_days,
           COALESCE(i.std_unit_cost, 150000)::float AS std_unit_cost,
           COALESCE((
             SELECT sum(b.qty_on_hand - b.qty_reserved)
               FROM inv.stock_balance b
               JOIN master.location loc ON loc.id = b.location_id
               LEFT JOIN inv.lot l ON l.id = b.lot_id
              WHERE b.item_id = i.id
                AND loc.is_quarantine = false
                AND COALESCE(l.status, 'RELEASED') = 'RELEASED'
           ), 0)::float AS available_qty
         FROM master.item i
        WHERE i.is_purchasable = true AND i.status = 'ACTIVE'
        ORDER BY i.code ASC LIMIT 4`
      )
    ).rows;
    bomLines = fallbackMaterials.map((l: any, idx: number) => {
      const reqQty = netToProduce > 0 ? Number((netToProduce * (idx === 0 ? 1.5 : 1)).toFixed(2)) : 0;
      const shortage = Math.max(0, Number((reqQty - Number(l.available_qty)).toFixed(2)));
      return {
        line_no: idx + 1,
        ...l,
        qty_per_unit: idx === 0 ? 1.5 : 1,
        scrap_pct: 2,
        required_qty: reqQty,
        shortage_qty: shortage,
        status: shortage <= 0 ? "AVAILABLE" : "SHORTAGE",
      };
    });
  }

  const shortageLines = bomLines.filter((l) => l.shortage_qty > 0);
  const maxProcurementWaitDays = shortageLines.length > 0 ? Math.max(...shortageLines.map((l) => Number(l.lead_time_days || 7))) : 0;
  const prodDaysNormal =
    netToProduce <= 0 ? 0 : domain === "DEVICE" ? Math.ceil(netToProduce / 2) + 3 : domain === "KIT" ? Math.ceil(netToProduce / 100) + 2 : 2;
  const prodDaysOvertime = Math.max(1, Math.ceil(prodDaysNormal * 0.65));
  const qcReleaseDays = netToProduce <= 0 ? 0 : 1;

  const totalDaysNormal = maxProcurementWaitDays + prodDaysNormal + qcReleaseDays;
  const totalDaysOvertime = maxProcurementWaitDays + prodDaysOvertime + qcReleaseDays;

  const ctpDateNormal = addDays(today, totalDaysNormal);
  const ctpDateOvertime = addDays(today, totalDaysOvertime);
  const canMeetTargetNormal = ctpDateNormal <= targetDate;
  const canMeetTargetOvertime = ctpDateOvertime <= targetDate;

  const estimatedTotalCost = Math.round(d.order_qty * Number(product.std_unit_cost || 320000));

  return {
    product: {
      item_id: product.id,
      code: product.code,
      name: product.name,
      uom: product.uom,
      domain,
    },
    order_qty: d.order_qty,
    needed_by_date: targetDate,
    fg_available_qty: fgAvail,
    fg_coverage_pct: fgCoveragePct,
    net_to_produce: netToProduce,
    shortage_count: shortageLines.length,
    max_procurement_wait_days: maxProcurementWaitDays,
    prod_days_normal: prodDaysNormal,
    prod_days_overtime: prodDaysOvertime,
    ctp_date_normal: ctpDateNormal,
    ctp_date_overtime: ctpDateOvertime,
    can_meet_target_normal: canMeetTargetNormal,
    can_meet_target_overtime: canMeetTargetOvertime,
    estimated_total_cost: estimatedTotalCost,
    bom_lines: bomLines,
  };
}

const cascadeQuarantineSchema = z.object({
  lot_id: z.string().uuid(),
  reason: z.string().trim().min(5).default("Phong tỏa liên hoàn (Cascade Quarantine) để điều tra chất lượng phả hệ 360°"),
});

/** Lot states a cascade quarantine leaves alone: already blocked or already out of usable stock. */
const CASCADE_SKIP_STATUSES = ["ON_HOLD", "REJECTED", "EXPIRED"];

export async function cascadeQuarantineLotTree(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureAnalyticsSchema(tx);
  const d = parseInput(cascadeQuarantineSchema, input);
  // FOR UPDATE serialises a double click: the second request waits, then sees the NCR the first one opened.
  const rootLot = (
    await tx.query("SELECT l.id, l.code, l.item_id, l.status FROM inv.lot l WHERE l.id = $1 FOR UPDATE", [d.lot_id])
  ).rows[0];
  if (!rootLot) throw notFound("Lô cần phong tỏa");

  const existing = (
    await tx.query(
      `SELECT n.code AS ncr_code, dv.code AS deviation_code
         FROM qms.ncr n
         JOIN qms.deviation dv ON dv.id = n.deviation_id
        WHERE n.lot_id = $1
          AND n.status <> 'CLOSED'
          AND dv.step_ref = 'CASCADE_QUARANTINE_360'
        ORDER BY n.created_at
        LIMIT 1`,
      [rootLot.id]
    )
  ).rows[0];
  if (existing) {
    throw conflict(
      `Lô ${rootLot.code} đã được phong tỏa liên hoàn theo ${existing.ncr_code} / ${existing.deviation_code} (chưa đóng). Xử lý tiếp trên phiếu đó ở QA/QC › Sai lệch & NCR, không mở thêm NCR trùng.`,
      "ALREADY_QUARANTINED"
    );
  }

  // Trace all downstream child lots (up to 4 levels)
  const downstreamRows = (
    await tx.query(
      `WITH RECURSIVE tree AS (
         SELECT g.child_lot_id AS lot_id, 1 AS depth
           FROM kit.lot_genealogy g
          WHERE g.parent_lot_id = $1
         UNION
         SELECT g2.child_lot_id AS lot_id, t.depth + 1
           FROM kit.lot_genealogy g2
           JOIN tree t ON t.lot_id = g2.parent_lot_id
          WHERE t.depth < 4
       )
       SELECT DISTINCT l.id, l.code, l.item_id, l.status
         FROM tree t
         JOIN inv.lot l ON l.id = t.lot_id
        WHERE l.id <> $1`,
      [d.lot_id]
    )
  ).rows;

  const allAffectedLots = [rootLot, ...downstreamRows];
  const quarantinedCodes: string[] = [];
  const holdReason = `Phong tỏa liên hoàn 360°: ${d.reason}`.slice(0, 500);

  for (const lot of allAffectedLots) {
    if (CASCADE_SKIP_STATUSES.includes(lot.status)) continue;
    const res = await tx.query(
      `UPDATE inv.lot
          SET status = 'ON_HOLD', hold_reason = $2, version = version + 1, updated_at = now(), updated_by = $3
        WHERE id = $1 AND status <> ALL($4::text[])`,
      [lot.id, holdReason, actor.userId, CASCADE_SKIP_STATUSES]
    );
    if (!res.rowCount) continue;
    await releaseLotReservations(tx, actor, lot.id);
    await writeAudit(tx, actor, {
      entityType: "lot",
      entityId: lot.id,
      action: "cascade_quarantine_hold",
      changes: { status: [lot.status, "ON_HOLD"], hold_reason: [null, holdReason] },
      reason: holdReason,
    });
    quarantinedCodes.push(lot.code);
  }

  // Also put any active Kit production order using these lots on hold
  const lotIds = allAffectedLots.map((x) => x.id);
  const heldOrders = (
    await tx.query(
      `UPDATE kit.production_order po
          SET status = 'ON_HOLD',
              notes = COALESCE(po.notes, '') || $2,
              version = po.version + 1,
              updated_at = now(),
              updated_by = $3
         FROM kit.production_order old
        WHERE old.id = po.id
          AND po.lot_id = ANY($1::uuid[])
          AND po.status IN ('CONFIRMED', 'IN_PROGRESS', 'PENDING_QC', 'PENDING_RELEASE')
        RETURNING po.id, old.status AS old_status`,
      [lotIds, `\n[Cascade Quarantine]: ${d.reason}`, actor.userId]
    )
  ).rows;
  for (const o of heldOrders) {
    await writeAudit(tx, actor, {
      entityType: "kit_production_order",
      entityId: o.id,
      action: "cascade_quarantine_hold",
      changes: { status: [o.old_status, "ON_HOLD"] },
      reason: holdReason,
    });
  }

  const downstreamCodes = downstreamRows.map((x: any) => x.code);
  const downstreamText = downstreamCodes.length
    ? `${downstreamCodes.length} lô thành phẩm/bán thành phẩm liên đới (${downstreamCodes.join(", ")})`
    : "không có lô thành phẩm/bán thành phẩm liên đới nào";

  // Open an official Deviation + NCR for the root lot
  const devRes = await raiseDeviation(tx, actor, {
    source_module: "KIT",
    entity_type: "LOT",
    entity_id: rootLot.id,
    severity: "CRITICAL",
    description: `[Phong tỏa Liên hoàn 360°] Khóa lô gốc ${rootLot.code} và ${downstreamText}. Lý do: ${d.reason}`,
    step_ref: "CASCADE_QUARANTINE_360",
    ncr: { item_id: rootLot.item_id, lot_id: rootLot.id, qty_affected: allAffectedLots.length },
  });

  return {
    ok: true,
    root_lot_code: rootLot.code,
    quarantined_lot_codes: quarantinedCodes,
    affected_count: quarantinedCodes.length,
    downstream_lot_codes: downstreamCodes,
    deviation_id: devRes.deviation_id,
    ncr_id: devRes.ncr_id,
  };
}

const recordFreezeThawSchema = z.object({
  lot_id: z.string().uuid(),
  increment: z.coerce.number().int().min(1).max(5).default(1),
  notes: z.string().trim().optional(),
});

export async function recordLotFreezeThaw(tx: Tx, actor: AuthzActor, input: unknown) {
  await ensureAnalyticsSchema(tx);
  const d = parseInput(recordFreezeThawSchema, input);
  const lot = (
    await tx.query("SELECT id, code, item_id, status, freeze_thaw_count, max_freeze_thaw FROM inv.lot WHERE id = $1", [d.lot_id])
  ).rows[0];
  if (!lot) throw notFound("Lô sinh phẩm");

  const newCount = Number(lot.freeze_thaw_count || 0) + d.increment;
  const maxAllowed = Number(lot.max_freeze_thaw || 5);
  const exceeded = newCount > maxAllowed;
  const nextStatus = exceeded && lot.status === "RELEASED" ? "ON_HOLD" : lot.status;

  await tx.query(
    `UPDATE inv.lot
        SET freeze_thaw_count = $2,
            last_thaw_at = now(),
            last_thaw_by = $3,
            status = $4,
            updated_at = now()
      WHERE id = $1`,
    [
      d.lot_id,
      newCount,
      actor.name || "Nhân viên Lab/Kho",
      nextStatus,
    ]
  );

  await writeAudit(tx, actor, {
    entityType: "lot",
    entityId: d.lot_id,
    action: "record_freeze_thaw",
    changes: { freeze_thaw_count: [lot.freeze_thaw_count, newCount], status: [lot.status, nextStatus] },
  });

  return {
    ok: true,
    lot_code: lot.code,
    freeze_thaw_count: newCount,
    max_freeze_thaw: maxAllowed,
    exceeded,
    auto_held: exceeded && lot.status === "RELEASED",
    status: nextStatus,
  };
}

const fastTrackReleaseSchema = z.object({
  batch_id: z.string().uuid(),
  batch_domain: z.enum(["KIT", "DEVICE"]),
  note: z.string().trim().max(500).optional(),
  credential: z.object({ method: z.enum(["PIN", "PASSWORD"]), secret: z.string().min(1) }).optional(),
});

export async function fastTrackReleaseZeroExceptionBatch(
  tx: Tx,
  actor: AuthzActor,
  input: unknown,
  opts?: { signerAuthenticated?: boolean }
) {
  await ensureAnalyticsSchema(tx);
  const d = parseInput(fastTrackReleaseSchema, input);
  if (d.batch_domain === "KIT") {
    const po = (
      await tx.query(
        `SELECT po.id, po.code, po.org_unit_id, po.lot_id, po.qc_test_id, po.planned_qty, po.status, po.version,
                po.qc_passed, po.line_clearance_passed, po.created_by,
                (SELECT count(*)::int FROM kit.production_step s WHERE s.order_id = po.id AND s.status = 'FAILED') AS failed_steps,
                (SELECT count(*)::int FROM kit.production_step s WHERE s.order_id = po.id AND s.status NOT IN ('DONE', 'SKIPPED')) AS incomplete_steps,
                (SELECT count(*)::int FROM kit.production_step s WHERE s.order_id = po.id AND s.requires_check_signature = true AND s.checked_by IS NULL AND s.status = 'DONE') AS missing_dual_sign,
                (SELECT COALESCE(max(abs(mc.variance_pct)), 0)::float FROM kit.material_consumption mc WHERE mc.order_id = po.id) AS max_bom_variance_pct,
                (SELECT count(*)::int FROM qms.deviation dev WHERE dev.entity_id = po.id AND dev.status <> 'CLOSED') AS open_deviations,
                (SELECT count(*)::int FROM qms.ncr n WHERE (n.entity_id = po.id OR n.lot_id = po.lot_id) AND n.status <> 'CLOSED') AS open_ncrs,
                EXISTS (
                  SELECT 1 FROM kit.production_step s
                   WHERE s.order_id = po.id AND s.performed_by = $2
                ) AS actor_is_performer
           FROM kit.production_order po
          WHERE po.id = $1 FOR UPDATE`,
        [d.batch_id, actor.userId]
      )
    ).rows[0];
    if (!po) throw notFound("Lệnh sản xuất Kit");
    await authorize(tx, actor, "qms.qc.review", po.org_unit_id);
    if (!d.credential?.secret) {
      throw invalid("Bắt buộc xác thực chữ ký điện tử (PIN hoặc Mật khẩu) khi duyệt giải phóng lô Kit theo chuẩn 21 CFR Part 11.", undefined, "SIGNATURE_REQUIRED");
    }
    if (po.status === "COMPLETED") {
      throw invalid(`Lô ${po.code} đã được giải phóng hoàn tất trước đó.`, undefined, "ALREADY_RELEASED");
    }
    if (po.status !== "PENDING_QC" && po.status !== "PENDING_RELEASE") {
      throw invalid(`Lô ${po.code} đang ở trạng thái ${po.status} — chỉ được duyệt nhanh RbE khi lô ở trạng thái PENDING_QC hoặc PENDING_RELEASE.`, undefined, "INVALID_ORDER_STATUS");
    }
    if (po.line_clearance_passed !== true) {
      throw invalid(`Lô ${po.code} chưa hoàn tất dọn dây chuyền GMP (line_clearance_passed !== true).`, undefined, "LINE_CLEARANCE_REQUIRED");
    }
    if (Number(po.failed_steps) > 0 || Number(po.incomplete_steps) > 0 || Number(po.missing_dual_sign) > 0) {
      throw invalid(`Lô ${po.code} vẫn còn bước lỗi, chưa hoàn tất hoặc thiếu chữ ký kép EBR — không đủ chuẩn Zero-Exception.`, undefined, "EBR_EXCEPTION");
    }
    if (Number(po.max_bom_variance_pct) > 5) {
      throw invalid(`Lô ${po.code} có chênh lệch vật tư BOM vượt 5% — cần thẩm định đầy đủ.`, undefined, "BOM_VARIANCE_HIGH");
    }
    if (Number(po.open_deviations) > 0 || Number(po.open_ncrs) > 0) {
      throw invalid(`Lô ${po.code} đang có ${po.open_deviations} sai lệch / ${po.open_ncrs} phiếu NCR chưa đóng. Không được giải phóng lô.`, undefined, "OPEN_NCR");
    }
    if (po.actor_is_performer || Number(po.created_by) === actor.userId) {
      throw invalid("Vi phạm nguyên tắc Bất kiêm nhiệm (SoD / SELF_RELEASE): Người tạo lệnh hoặc trực tiếp thực hiện sản xuất không được tự ký giải phóng lô.", undefined, "SELF_RELEASE");
    }

    let currentVersion = Number(po.version);
    if (po.status === "PENDING_QC") {
      const afterQc = await runTransition(
        tx,
        productionOrderMachine,
        actor,
        {
          id: po.id,
          action: "pass_qc",
          expectedVersion: currentVersion,
          reason: "Đạt kiểm tra hồ sơ lô tự động (RbE)",
        },
        { trusted: true }
      );
      currentVersion = afterQc.version;
    }

    await runTransition(
      tx,
      productionOrderMachine,
      actor,
      {
        id: po.id,
        action: "release",
        expectedVersion: currentVersion,
        credential: d.credential,
        reason: d.note || "Giải phóng nhanh theo ngoại lệ RbE (Zero-Exception)",
      },
      { signerAuthenticated: opts?.signerAuthenticated }
    );

    await writeAudit(tx, actor, {
      entityType: "kit_production_order",
      entityId: po.id,
      action: "rbe_fast_track_release",
      changes: { rbe: [null, "ZERO_EXCEPTION_FAST_TRACK"] },
      reason: d.note || "Giải phóng nhanh RbE (Zero-Exception)",
    });
    return { ok: true, code: po.code };
  } else {
    const o = (
      await tx.query(
        `SELECT o.id, o.code, o.org_unit_id, o.created_by, o.status,
                (SELECT count(*)::int FROM device.device_unit u WHERE u.order_id = o.id) AS total_units,
                (SELECT count(*)::int FROM device.device_unit u WHERE u.order_id = o.id AND (u.fqc_passed = true OR u.status IN ('QA_PASSED', 'DELIVERED'))) AS passed_units,
                (SELECT count(*)::int FROM device.device_unit u WHERE u.order_id = o.id AND u.status NOT IN ('FQC', 'QA_PASSED', 'DELIVERED')) AS unready_units,
                (SELECT count(*)::int FROM qms.deviation dev WHERE (dev.entity_id = o.id OR dev.entity_id IN (SELECT u.id FROM device.device_unit u WHERE u.order_id = o.id)) AND dev.status <> 'CLOSED') AS open_deviations,
                (SELECT count(*)::int FROM qms.ncr n WHERE (n.entity_id = o.id OR n.entity_id IN (SELECT u.id FROM device.device_unit u WHERE u.order_id = o.id)) AND n.status <> 'CLOSED') AS open_ncrs,
                (
                  EXISTS (SELECT 1 FROM device.device_unit u WHERE u.order_id = o.id AND u.assembled_by = $2)
                  OR EXISTS (
                    SELECT 1 FROM device.device_unit_component c
                      JOIN device.device_unit u ON u.id = c.unit_id
                     WHERE u.order_id = o.id AND c.installed_by = $2
                  )
                ) AS actor_is_performer
           FROM device.device_order o
          WHERE o.id = $1 FOR UPDATE`,
        [d.batch_id, actor.userId]
      )
    ).rows[0];
    if (!o) throw notFound("Lệnh lắp ráp thiết bị");
    await authorize(tx, actor, "qms.qc.review", o.org_unit_id);
    if (Number(o.total_units) === 0 || Number(o.passed_units) < Number(o.total_units) || Number(o.unready_units) > 0) {
      throw invalid(`Lệnh lắp ráp ${o.code} chưa hoàn tất FQC 100% các máy trong lô.`, undefined, "QC_NOT_PASSED");
    }
    if (Number(o.open_deviations) > 0 || Number(o.open_ncrs) > 0) {
      throw invalid(`Lệnh lắp ráp ${o.code} đang có ${o.open_deviations} sai lệch / ${o.open_ncrs} phiếu NCR chưa đóng.`, undefined, "OPEN_NCR");
    }
    if (o.actor_is_performer || Number(o.created_by) === actor.userId) {
      throw invalid("Vi phạm nguyên tắc Bất kiêm nhiệm (SoD / SELF_RELEASE): Kỹ sư trực tiếp lắp ráp hoặc tạo lệnh không được tự ký giải phóng xuất xưởng.", undefined, "SELF_RELEASE");
    }

    await tx.query(
      "UPDATE device.device_order SET status = 'READY', approved_by = $2, approved_at = now(), updated_at = now() WHERE id = $1",
      [o.id, actor.userId]
    );
    await tx.query(
      "UPDATE device.device_unit SET qa_released_by = $2, qa_released_at = now(), status = 'QA_PASSED', updated_at = now() WHERE order_id = $1 AND fqc_passed = true AND status IN ('FQC')",
      [o.id, actor.userId]
    );
    await writeAudit(tx, actor, {
      entityType: "device_order",
      entityId: o.id,
      action: "rbe_fast_track_release",
      changes: { rbe: [null, "ZERO_EXCEPTION_FAST_TRACK"] },
      reason: d.note || "Giải phóng nhanh RbE (Zero-Exception)",
    });
    return { ok: true, code: o.code };
  }
}
