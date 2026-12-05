import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { authorize, authorizeAnywhere, authorizeAnywhereOneOf, type AuthzActor } from "../core/authz";
import { invalid, notFound } from "../core/errors";
import { writeAudit } from "../core/audit";
import { parseInput } from "../core/records";
import { visibleUnits } from "./orders";
import {
  buildForecastQuarterStats,
  formatQuarterLabel,
  quarterDateRange,
  type ActualQtyRow,
  type FactoryModuleKey,
  type ForecastQtyRow,
} from "./forecastQuarter";
import "./permissions";

/** Điều kiện SQL nhận diện phiếu Forecast (giữ đúng quy ước isForecastInternalOrder). */
export const FORECAST_ORDER_SQL = `(upper(o.kd_po_code) LIKE 'FC-%'
  OR upper(coalesce(o.kd_so_code, '')) LIKE 'FORECAST%'
  OR upper(coalesce(o.notes, '')) LIKE '%FORECAST%')`;

const statsQuery = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  quarter: z.coerce.number().int().min(1).max(4),
  module_key: z.enum(["KIT", "OLIGO", "DEVICE"]).optional().nullable(),
});

/**
 * Thống kê Forecast theo quý: với từng mã thành phẩm, so sánh lượng Forecast của quý với
 * - lượng KD đã đặt: dòng của Đơn nội bộ (PO) thực tế nhận trong quý;
 * - lượng đã sản xuất trong quý: Lệnh SX Kit hoàn tất (good_qty, quy về đơn vị KD), máy thiết bị
 *   đã được QA duyệt xuất xưởng, đơn Oligo hoàn tất của đơn nội bộ thực tế;
 * - lượng đã giao trong quý: các dòng Phiếu giao hàng của đơn nội bộ thực tế (không tính Forecast).
 */
export async function getForecastQuarterStats(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhereOneOf(tx, actor, ["intake.order.view", "analytics.view"]);
  const q = parseInput(statsQuery, input);
  const units = await visibleUnits(tx, actor);
  if (units !== "ALL" && !units.length) {
    return { year: q.year, quarter: q.quarter, label: formatQuarterLabel(q.year, q.quarter), ...buildForecastQuarterStats({ forecast: [], produced: [], delivered: [] }), forecast_orders: [] };
  }
  const { from, to } = quarterDateRange(q.year, q.quarter);
  const unitIds = units === "ALL" ? null : units;
  const mod = q.module_key ?? null;
  const vnDate = (col: string) => `(${col} AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;

  const forecastOrders = (
    await tx.query(
      `SELECT o.id, o.code, o.kd_po_code, o.status, o.requested_date, u.module_key, u.name AS org_unit_name
         FROM intake.internal_order o JOIN core.org_unit u ON u.id = o.org_unit_id
        WHERE o.forecast_year = $1 AND o.forecast_quarter = $2
          AND o.status NOT IN ('CANCELLED', 'REJECTED')
          AND ($3::uuid[] IS NULL OR o.org_unit_id = ANY($3::uuid[]))
          AND ($4::text IS NULL OR u.module_key = $4)
        ORDER BY u.module_key, o.created_at`,
      [q.year, q.quarter, unitIds, mod]
    )
  ).rows;

  const forecast: ForecastQtyRow[] = (
    await tx.query(
      `SELECT u.module_key, upper(coalesce(nullif(l.kd_item_code, ''), i.code)) AS item_code,
              coalesce(l.kd_item_name, i.name) AS item_name, coalesce(l.kd_unit, i.base_uom) AS unit,
              l.qty::float AS qty, o.kd_po_code AS order_code
         FROM intake.internal_order o
         JOIN core.org_unit u ON u.id = o.org_unit_id
         JOIN intake.internal_order_line l ON l.order_id = o.id
         LEFT JOIN master.item i ON i.id = l.item_id
        WHERE o.forecast_year = $1 AND o.forecast_quarter = $2
          AND o.status NOT IN ('CANCELLED', 'REJECTED')
          AND ($3::uuid[] IS NULL OR o.org_unit_id = ANY($3::uuid[]))
          AND ($4::text IS NULL OR u.module_key = $4)`,
      [q.year, q.quarter, unitIds, mod]
    )
  ).rows;

  const produced: ActualQtyRow[] = (
    await tx.query(
      `SELECT * FROM (
         -- Kit: Lệnh SX hoàn tất trong quý, quy về đơn vị KD theo kd_unit_factor
         SELECT u.module_key, upper(coalesce(nullif(i.kd_item_code, ''), i.code)) AS item_code, i.name AS item_name,
                coalesce(i.kd_unit, i.base_uom) AS unit,
                (CASE WHEN lower(trim(po.uom)) = lower(trim(i.base_uom)) AND i.kd_unit_factor > 0
                      THEN coalesce(po.good_qty, po.planned_qty) / i.kd_unit_factor
                      ELSE coalesce(po.good_qty, po.planned_qty) END)::float AS qty
           FROM kit.production_order po
           JOIN core.org_unit u ON u.id = po.org_unit_id
           JOIN master.item i ON i.id = po.product_item_id
          WHERE po.status = 'COMPLETED'
            AND ${vnDate("coalesce(po.released_at, po.updated_at)")} >= $1::date
            AND ${vnDate("coalesce(po.released_at, po.updated_at)")} < $2::date
            AND ($3::uuid[] IS NULL OR po.org_unit_id = ANY($3::uuid[]))
            AND ($4::text IS NULL OR u.module_key = $4)
         UNION ALL
         -- Thiết bị: mỗi máy (serial) được QA duyệt xuất xưởng trong quý = 1 máy
         SELECT u.module_key, upper(coalesce(nullif(i.kd_item_code, ''), i.code, dm.code)) AS item_code,
                coalesce(i.name, dm.name) AS item_name, 'Máy' AS unit, 1::float AS qty
           FROM device.device_unit du
           JOIN device.device_order dor ON dor.id = du.order_id
           JOIN core.org_unit u ON u.id = dor.org_unit_id
           JOIN device.device_model dm ON dm.id = du.model_id
           LEFT JOIN master.item i ON i.id = dm.item_id
          WHERE du.qa_released_at IS NOT NULL
            AND ${vnDate("du.qa_released_at")} >= $1::date
            AND ${vnDate("du.qa_released_at")} < $2::date
            AND ($3::uuid[] IS NULL OR dor.org_unit_id = ANY($3::uuid[]))
            AND ($4::text IS NULL OR u.module_key = $4)
         UNION ALL
         -- Oligo: đơn Oligo hoàn tất trong quý, tính theo số lượng các dòng của đơn nội bộ thực tế
         SELECT u.module_key, upper(coalesce(nullif(l.kd_item_code, ''), i.code)) AS item_code,
                coalesce(l.kd_item_name, i.name) AS item_name, coalesce(l.kd_unit, i.base_uom) AS unit, l.qty::float AS qty
           FROM oligo.oligo_order oo
           JOIN intake.internal_order o ON o.id = oo.internal_order_id
           JOIN core.org_unit u ON u.id = oo.org_unit_id
           JOIN intake.internal_order_line l ON l.order_id = o.id
           LEFT JOIN master.item i ON i.id = l.item_id
          WHERE oo.status IN ('COMPLETED', 'DELIVERED')
            AND NOT ${FORECAST_ORDER_SQL}
            AND ${vnDate("oo.updated_at")} >= $1::date
            AND ${vnDate("oo.updated_at")} < $2::date
            AND ($3::uuid[] IS NULL OR oo.org_unit_id = ANY($3::uuid[]))
            AND ($4::text IS NULL OR u.module_key = $4)
       ) x`,
      [from, to, unitIds, mod]
    )
  ).rows;

  const delivered: ActualQtyRow[] = (
    await tx.query(
      `SELECT u.module_key, upper(coalesce(nullif(l.kd_item_code, ''), i.code)) AS item_code,
              coalesce(l.kd_item_name, i.name) AS item_name, coalesce(l.kd_unit, i.base_uom) AS unit, sl.qty::float AS qty
         FROM intake.shipment s
         JOIN intake.shipment_line sl ON sl.shipment_id = s.id
         JOIN intake.internal_order_line l ON l.id = sl.order_line_id
         JOIN intake.internal_order o ON o.id = s.order_id
         JOIN core.org_unit u ON u.id = o.org_unit_id
         LEFT JOIN master.item i ON i.id = l.item_id
        WHERE NOT ${FORECAST_ORDER_SQL}
          AND ${vnDate("coalesce(s.delivered_at, s.created_at)")} >= $1::date
          AND ${vnDate("coalesce(s.delivered_at, s.created_at)")} < $2::date
          AND ($3::uuid[] IS NULL OR o.org_unit_id = ANY($3::uuid[]))
          AND ($4::text IS NULL OR u.module_key = $4)`,
      [from, to, unitIds, mod]
    )
  ).rows;

  // Đã đặt hàng: dòng của Đơn nội bộ (PO Kinh doanh) thực tế nhận trong quý, không tính phiếu Forecast / đơn hủy
  const ordered: ActualQtyRow[] = (
    await tx.query(
      `SELECT u.module_key, upper(coalesce(nullif(l.kd_item_code, ''), i.code)) AS item_code,
              coalesce(l.kd_item_name, i.name) AS item_name, coalesce(l.kd_unit, i.base_uom) AS unit, l.qty::float AS qty
         FROM intake.internal_order o
         JOIN core.org_unit u ON u.id = o.org_unit_id
         JOIN intake.internal_order_line l ON l.order_id = o.id
         LEFT JOIN master.item i ON i.id = l.item_id
        WHERE NOT ${FORECAST_ORDER_SQL}
          AND o.status NOT IN ('CANCELLED', 'REJECTED')
          AND ${vnDate("o.created_at")} >= $1::date
          AND ${vnDate("o.created_at")} < $2::date
          AND ($3::uuid[] IS NULL OR o.org_unit_id = ANY($3::uuid[]))
          AND ($4::text IS NULL OR u.module_key = $4)`,
      [from, to, unitIds, mod]
    )
  ).rows;

  const stats = buildForecastQuarterStats({
    forecast: forecast.map((r) => ({ ...r, module_key: r.module_key as FactoryModuleKey, qty: Number(r.qty) })),
    ordered: ordered.map((r) => ({ ...r, module_key: r.module_key as FactoryModuleKey, qty: Number(r.qty) })),
    produced: produced.map((r) => ({ ...r, module_key: r.module_key as FactoryModuleKey, qty: Number(r.qty) })),
    delivered: delivered.map((r) => ({ ...r, module_key: r.module_key as FactoryModuleKey, qty: Number(r.qty) })),
  });

  return {
    year: q.year,
    quarter: q.quarter,
    label: formatQuarterLabel(q.year, q.quarter),
    date_from: from,
    date_to_exclusive: to,
    forecast_orders: forecastOrders,
    ...stats,
  };
}

const setQuarterSchema = z.object({
  order_id: z.string().uuid(),
  forecast_year: z.coerce.number().int().min(2000).max(2100),
  forecast_quarter: z.coerce.number().int().min(1).max(4),
});

/** Chỉnh tay quý của một phiếu Forecast (dữ liệu cũ suy sai quý, hoặc KD đổi kỳ). */
export async function setForecastQuarter(tx: Tx, actor: AuthzActor, input: unknown) {
  const d = parseInput(setQuarterSchema, input);
  const o = (await tx.query("SELECT * FROM intake.internal_order o WHERE o.id = $1 FOR UPDATE", [d.order_id])).rows[0];
  if (!o) throw notFound("Phiếu Forecast");
  await authorize(tx, actor, "intake.order.view", o.org_unit_id);
  const isForecast = (
    await tx.query(`SELECT ${FORECAST_ORDER_SQL} AS is_fc FROM intake.internal_order o WHERE o.id = $1`, [d.order_id])
  ).rows[0]?.is_fc;
  if (!isForecast) throw invalid("Chỉ phiếu Forecast Quý mới gán được quý Forecast.");
  const upd = (
    await tx.query(
      `UPDATE intake.internal_order
          SET forecast_year = $2, forecast_quarter = $3, version = version + 1, updated_at = now(), updated_by = $4
        WHERE id = $1 RETURNING *`,
      [d.order_id, d.forecast_year, d.forecast_quarter, actor.userId]
    )
  ).rows[0];
  await writeAudit(tx, actor, {
    entityType: "internal_order",
    entityId: d.order_id,
    action: "set_forecast_quarter",
    changes: {
      forecast_quarter: [
        o.forecast_year ? formatQuarterLabel(o.forecast_year, o.forecast_quarter) : null,
        formatQuarterLabel(d.forecast_year, d.forecast_quarter),
      ],
    },
  });
  return upd;
}
