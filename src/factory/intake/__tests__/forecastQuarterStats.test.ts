import crypto from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, grant } from "../../__tests__/helpers";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import type { AuthzActor } from "../../core/authz";
import { preAuthenticate, runTransition, type TransitionRequest } from "../../core/stateMachine";
import { makeItem, makeSite, stockedLot } from "../../inv/__tests__/fixtures";
import { setKdGateway } from "../gateway";
import { handleKdEvent } from "../kdEvents";
import { orderMachine } from "../orders";
import { postShipment } from "../shipments";
import { createQuarterlyForecastAndSplitToDepartments } from "../orderDispatchOps";
import { getForecastQuarterStats, setForecastQuarter } from "../forecastQuarterOps";
import { quarterOfDate } from "../forecastQuarter";
import "../../modules";

const PIN = "583920";
beforeAll(() => setKdGateway({ deliver: async () => undefined }));
afterAll(async () => {
  setKdGateway(null);
  await closeFactoryPool();
});

async function accept(head: AuthzActor, orderId: string) {
  const row = (await getFactoryPool().query("SELECT status, version FROM intake.internal_order WHERE id = $1", [orderId])).rows[0];
  const req: TransitionRequest = { id: orderId, action: "accept", expectedVersion: row.version, payload: { committed_date: "2099-01-01" }, credential: { method: "PIN", secret: PIN } };
  await preAuthenticate(orderMachine, row.status, req, head);
  return withTransaction((tx) => runTransition(tx, orderMachine, head, req, { signerAuthenticated: true }));
}

describe("Forecast theo quý", () => {
  it("bắt buộc chọn quý, lưu quý vào đơn và thống kê Forecast vs. Đã SX vs. Đã giao", async () => {
    const site = await makeSite();
    const pool = getFactoryPool();
    await pool.query("UPDATE core.org_unit SET module_key = NULL WHERE module_key = 'KIT'");
    await pool.query("UPDATE core.org_unit SET module_key = 'KIT' WHERE id = $1", [site.dept]);
    const kd = `FCQ-${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
    const item = await makeItem(site, { item_type: "FINISHED_KIT", kd_item_code: kd, kd_unit: "Hộp", kd_unit_factor: 10 });
    const head = await createUser("Trưởng SX Kit", PIN);
    await grant(head, ["intake.order.view", "intake.order.accept", "intake.order.manage", "intake.shipment.post"], site.dept);

    const now = quarterOfDate(new Date().toISOString().slice(0, 10))!;

    // Không chọn quý → bị từ chối
    await expect(
      withTransaction((tx) => createQuarterlyForecastAndSplitToDepartments(tx, head, { items: [{ product_code: kd, quantity: 10 }] }))
    ).rejects.toThrow();

    const res = await withTransaction((tx) =>
      createQuarterlyForecastAndSplitToDepartments(tx, head, {
        forecast_year: now.year,
        forecast_quarter: now.quarter,
        items: [{ product_code: kd, quantity: 10 }],
      })
    );
    expect(res.forecast_code).toBe(res.forecast_code.toUpperCase());
    expect(res.forecast_code.startsWith(`FC-Q${now.quarter}-${now.year}-`)).toBe(true);
    const fc = (await pool.query("SELECT * FROM intake.internal_order WHERE kd_po_code = $1", [res.forecast_code])).rows[0];
    expect(fc.forecast_year).toBe(now.year);
    expect(fc.forecast_quarter).toBe(now.quarter);
    expect(String(fc.notes)).toContain(`Quý ${["I", "II", "III", "IV"][now.quarter - 1]}.${now.year}`);

    // Đơn thực tế: giao 2 Hộp trong quý
    const poCode = `PO-FCQ-${Date.now()}`;
    await handleKdEvent({
      event_id: crypto.randomUUID(),
      event_type: "KdPoIssued",
      payload: {
        kd_po_id: 1,
        kd_po_code: poCode,
        factory_unit: "KIT",
        ship_mode: "TO_KD",
        lines: [{ line_index: 0, product_code: kd, product_name: "Kit PCR", unit: "Hộp", quantity: 3, unit_price: 500000 }],
      },
    });
    const order = (await pool.query("SELECT * FROM intake.internal_order WHERE kd_po_code = $1", [poCode])).rows[0];
    expect(order.forecast_year).toBeNull();
    await accept(head, order.id);
    const lot = await stockedLot(site, item.id, 50, "2031-06-30");
    const line = (await pool.query("SELECT id FROM intake.internal_order_line WHERE order_id = $1", [order.id])).rows[0];
    await withTransaction((tx) =>
      postShipment(tx, head, { order_id: order.id, warehouse_id: site.warehouse, lines: [{ order_line_id: line.id, lot_id: lot.id, from_location_id: site.shelf, qty: 2 }] })
    );

    // Lệnh SX Kit hoàn tất trong quý: 40 µL = 4 Hộp (kd_unit_factor 10)
    const bom = (
      await pool.query(
        "INSERT INTO kit.bom (code, org_unit_id, product_item_id, name, base_uom) VALUES ($1, $2, $3, 'BOM test', 'µL') RETURNING id",
        [`BOM-${kd}`, site.dept, item.id]
      )
    ).rows[0];
    const routing = (
      await pool.query(
        "INSERT INTO kit.routing (code, org_unit_id, product_item_id, name) VALUES ($1, $2, $3, 'Routing test') RETURNING id",
        [`RT-${kd}`, site.dept, item.id]
      )
    ).rows[0];
    await pool.query(
      `INSERT INTO kit.production_order (code, org_unit_id, product_item_id, bom_id, routing_id, warehouse_id, planned_qty, good_qty, uom, status, released_at)
       VALUES ($1, $2, $3, $4, $5, $6, 50, 40, 'µL', 'COMPLETED', now())`,
      [`LSX-${kd}`, site.dept, item.id, bom.id, routing.id, site.warehouse]
    );

    const stats = await withTransaction((tx) =>
      getForecastQuarterStats(tx, head, { year: String(now.year), quarter: String(now.quarter), module_key: "KIT" })
    );
    const row = stats.rows.find((r) => r.item_code === kd)!;
    expect(row).toBeTruthy();
    expect(row.in_forecast).toBe(true);
    expect(row.forecast_qty).toBe(10);
    expect(row.ordered_qty).toBe(3);
    expect(row.ordered_pct).toBe(30);
    expect(row.produced_qty).toBe(4);
    expect(row.delivered_qty).toBe(2);
    expect(row.produced_pct).toBe(40);
    expect(row.delivered_pct).toBe(20);
    expect(stats.forecast_orders.some((o: { kd_po_code: string }) => o.kd_po_code === res.forecast_code)).toBe(true);

    // Chuyển phiếu sang quý khác → quý hiện tại không còn Forecast của mã này
    const other = now.quarter === 4 ? { y: now.year + 1, q: 1 } : { y: now.year, q: now.quarter + 1 };
    await withTransaction((tx) => setForecastQuarter(tx, head, { order_id: fc.id, forecast_year: other.y, forecast_quarter: other.q }));
    const after = await withTransaction((tx) => getForecastQuarterStats(tx, head, { year: now.year, quarter: now.quarter, module_key: "KIT" }));
    const afterRow = after.rows.find((r) => r.item_code === kd)!;
    expect(afterRow.in_forecast).toBe(false);
    expect(afterRow.produced_qty).toBe(4);
    const next = await withTransaction((tx) => getForecastQuarterStats(tx, head, { year: other.y, quarter: other.q, module_key: "KIT" }));
    expect(next.rows.find((r) => r.item_code === kd)?.forecast_qty).toBe(10);

    // Đơn thực tế không gán được quý Forecast
    await expect(
      withTransaction((tx) => setForecastQuarter(tx, head, { order_id: order.id, forecast_year: now.year, forecast_quarter: now.quarter }))
    ).rejects.toThrow(/Forecast/);
  });
});
