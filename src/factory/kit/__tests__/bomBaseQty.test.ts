import { afterAll, describe, expect, it } from "vitest";
import { createUser, grant } from "../../__tests__/helpers";
import type { AuthzActor } from "../../core/authz";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import { preAuthenticate, runTransition, type MachineDef, type TransitionRequest } from "../../core/stateMachine";
import { makeItem, makeSite, stockedLot } from "../../inv/__tests__/fixtures";
import { addBomLine, addRoutingStep, bomMachine, createBom, createRouting, routingMachine, updateBomHeader } from "../bomRouting";
import { createProductionOrder, getProductionOrderDetail, productionOrderMachine } from "../ordersEbr";
import "../../modules";

afterAll(closeFactoryPool);

const PIN = "482910";
const signed = { credential: { method: "PIN" as const, secret: PIN } };

async function act<S extends string, R extends { id: string; status: S; version: number }>(
  machine: MachineDef<S, R>,
  actor: AuthzActor,
  id: string,
  action: string,
  extra: Partial<TransitionRequest> = {}
): Promise<R> {
  const row = (await getFactoryPool().query(`SELECT status, version FROM ${machine.table} WHERE id = $1`, [id])).rows[0];
  const req: TransitionRequest = { id, action, expectedVersion: row.version, ...extra };
  await preAuthenticate(machine, row.status, req, actor);
  return withTransaction((tx) => runTransition(tx, machine, actor, req, { signerAuthenticated: true }));
}


describe("BOM bán thành phẩm — Lô chuẩn (base_qty)", () => {
  it("định mức khai theo lô chuẩn 1000 mL: lệnh 50 mL nổ ra đúng 50/1000 định mức; đổi lô chuẩn bị chặn khi đã có lệnh xác nhận", async () => {
    const site = await makeSite();
    const operator = await createUser("KTV pha chế lô chuẩn", PIN);
    await grant(operator, ["kit.view", "kit.bom.manage", "kit.order.manage", "inv.stock.view", "master.data.view"], site.dept);
    const checker = await createUser("Tổ trưởng pha chế lô chuẩn", PIN);
    await grant(checker, ["kit.view", "kit.bom.manage", "kit.bom.approve", "kit.order.manage"], site.dept);
    const suffix = Date.now().toString(36).slice(-5).toUpperCase();

    const buffer = await makeItem(site, { code: `ST-BQ-${suffix}`, name: "NaHCO3 0.5M", item_type: "SEMI_FINISHED", base_uom: "mL" });
    const salt = await makeItem(site, { code: `RN-BQ-${suffix}`, name: "Sodium bicarbonate", item_type: "RAW_MATERIAL", base_uom: "g" });
    const water = await makeItem(site, { code: `LN-BQ-${suffix}`, name: "Nước Ultrapure", item_type: "RAW_MATERIAL", base_uom: "mL" });
    await stockedLot(site, salt.id, 5000, "2028-12-31", { uom: "g" });
    await stockedLot(site, water.id, 100000, "2028-12-31", { uom: "mL" });

    // BOM tạo không khai lô chuẩn (như dữ liệu cũ) → mặc định 1; sau đó sửa header thành 1000 mL
    const bom = await withTransaction(async (tx) => {
      const b = await createBom(tx, operator, {
        org_unit_id: site.dept,
        product_item_id: buffer.id,
        name: "BOM NaHCO3 0.5M",
        bom_type: "semi_finished",
        bom_category: "Tách chiết / Khác",
        qc_retention_qty: 0,
      });
      await addBomLine(tx, operator, { bom_id: b.id, component_item_id: salt.id, qty_per_base: 42.005, uom: "g", box_no: 1, scrap_pct: 0 });
      await addBomLine(tx, operator, { bom_id: b.id, component_item_id: water.id, qty_per_base: 1000, uom: "mL", box_no: 1, scrap_pct: 0 });
      return b;
    });
    expect(Number(bom.base_qty)).toBe(1);
    const upd = await withTransaction((tx) => updateBomHeader(tx, operator, bom.id, { bom_type: "semi_finished", base_qty: "1000" }));
    expect(Number(upd.base_qty)).toBe(1000);
    await expect(withTransaction((tx) => updateBomHeader(tx, operator, bom.id, { bom_type: "semi_finished", base_qty: 0 }))).rejects.toThrow(/lớn hơn 0/);

    const rt = await withTransaction(async (tx) => {
      const r = await createRouting(tx, operator, { org_unit_id: site.dept, product_item_id: buffer.id, routing_category: "Tách chiết / Khác", name: "Routing pha" });
      await addRoutingStep(tx, operator, { routing_id: r.id, seq: 10, step_code: "S10", step_name: "Pha", category: "FILLING", instructions: "Pha." });
      return r;
    });
    await act(bomMachine, operator, bom.id, "submit_review");
    await act(bomMachine, checker, bom.id, "approve", signed);
    await act(routingMachine, operator, rt.id, "submit_review");
    await act(routingMachine, checker, rt.id, "approve", signed);

    const order = await withTransaction((tx) =>
      createProductionOrder(tx, operator, { org_unit_id: site.dept, product_item_id: buffer.id, bom_id: bom.id, routing_id: rt.id, warehouse_id: site.warehouse, planned_qty: 50 })
    );
    const detail = await withTransaction((tx) => getProductionOrderDetail(tx, operator, order.id));
    const req = (id: string) => Number((detail.exploded_bom as any[]).find((l) => l.component_item_id === id)?.required_qty);
    expect(req(salt.id)).toBeCloseTo(2.10025, 5);
    expect(req(water.id)).toBeCloseTo(50, 6);

    // Clone giữ lô chuẩn của BOM nguồn
    const clone = await withTransaction((tx) =>
      createBom(tx, operator, { org_unit_id: site.dept, product_item_id: buffer.id, name: "BOM NaHCO3 v2", bom_type: "semi_finished", clone_from_bom_id: bom.id })
    );
    expect(Number(clone.base_qty)).toBe(1000);

    await act(productionOrderMachine, operator, order.id, "confirm");
    await expect(withTransaction((tx) => updateBomHeader(tx, operator, bom.id, { bom_type: "semi_finished", base_qty: 500 }))).rejects.toMatchObject({
      code: "IMMUTABLE_EFFECTIVE_SPEC",
    });
    // Sửa thông tin khác (giữ nguyên lô chuẩn) vẫn được
    await withTransaction((tx) => updateBomHeader(tx, operator, bom.id, { bom_type: "semi_finished", base_qty: 1000, storage_condition: "15-25°C" }));
  });
});
