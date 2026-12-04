import { afterAll, describe, expect, it } from "vitest";
import { createUser, grant } from "../../__tests__/helpers";
import type { AuthzActor } from "../../core/authz";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import { preAuthenticate, runTransition, type MachineDef, type TransitionRequest } from "../../core/stateMachine";
import { makeItem, makeSite, stockedLot } from "../../inv/__tests__/fixtures";
import { addBomLine, addRoutingStep, bomMachine, createBom, createRouting, routingMachine } from "../bomRouting";
import { createProductionOrder, getProductionOrderDetail, productionOrderMachine, updateOrderPlan } from "../ordersEbr";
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

describe("Kit — sửa cỡ lô (planned_qty) trên lệnh Bản nháp", () => {
  it("người tạo lệnh đổi cỡ lô khi DRAFT → bảng nổ BOM tính lại; sau khi xác nhận thì bị chặn", async () => {
    const site = await makeSite();
    const operator = await createUser("KTV Kit cỡ lô", PIN);
    await grant(operator, ["kit.view", "kit.bom.manage", "kit.order.manage", "inv.stock.view", "master.data.view"], site.dept);
    const checker = await createUser("Tổ trưởng Kit cỡ lô", PIN);
    await grant(checker, ["kit.view", "kit.bom.manage", "kit.bom.approve", "kit.order.manage"], site.dept);
    const suffix = Date.now().toString(36).slice(-5).toUpperCase();

    const kitItem = await makeItem(site, { code: `KIT-BS-${suffix}`, name: "Buffer cỡ lô", item_type: "FINISHED_KIT", base_uom: "mL" });
    const raw = await makeItem(site, { code: `RAW-BS-${suffix}`, name: "Hóa chất A", item_type: "SEMI_FINISHED", base_uom: "mL" });
    await stockedLot(site, raw.id, 100000, "2028-12-31", { uom: "mL" });

    const bom = await withTransaction(async (tx) => {
      const b = await createBom(tx, operator, {
        org_unit_id: site.dept,
        product_item_id: kitItem.id,
        name: "BOM Buffer cỡ lô",
        bom_category: "Tách chiết / Khác",
        tests_per_kit: 1,
      });
      await addBomLine(tx, operator, { bom_id: b.id, component_item_id: raw.id, qty_per_base: 2, uom: "mL", box_no: 1, scrap_pct: 0 });
      return b;
    });
    const rt = await withTransaction(async (tx) => {
      const r = await createRouting(tx, operator, {
        org_unit_id: site.dept,
        product_item_id: kitItem.id,
        routing_category: "Tách chiết / Khác",
        name: "Routing Buffer cỡ lô",
      });
      await addRoutingStep(tx, operator, { routing_id: r.id, seq: 10, step_code: "S10", step_name: "Pha", category: "FILLING", instructions: "Pha." });
      return r;
    });
    await act(bomMachine, operator, bom.id, "submit_review");
    await act(bomMachine, checker, bom.id, "approve", signed);
    await act(routingMachine, operator, rt.id, "submit_review");
    await act(routingMachine, checker, rt.id, "approve", signed);

    const order = await withTransaction((tx) =>
      createProductionOrder(tx, operator, {
        org_unit_id: site.dept,
        product_item_id: kitItem.id,
        bom_id: bom.id,
        routing_id: rt.id,
        warehouse_id: site.warehouse,
        planned_qty: 1000,
      })
    );
    expect(order.status).toBe("DRAFT");

    const reqQty = (d: Awaited<ReturnType<typeof getProductionOrderDetail>>) =>
      Number((d.exploded_bom as any[]).find((l) => l.component_item_id === raw.id || l.item_id === raw.id)?.required_qty ?? NaN);

    const before = await withTransaction((tx) => getProductionOrderDetail(tx, operator, order.id));
    const reqBefore = reqQty(before);

    // Chỉ gửi planned_qty (đúng như nút "Lưu cỡ lô" trên màn chi tiết lệnh)
    const updated = await withTransaction((tx) => updateOrderPlan(tx, operator, order.id, { planned_qty: 2000 }));
    expect(Number(updated.planned_qty)).toBe(2000);

    const after = await withTransaction((tx) => getProductionOrderDetail(tx, operator, order.id));
    expect(Number(after.order.planned_qty)).toBe(2000);
    // Định mức 2 mL/đơn vị: tăng cỡ lô thêm 1000 mL → nhu cầu NVL tăng đúng 2000 mL (mẫu lưu QC giữ nguyên)
    expect(reqBefore).toBeGreaterThan(0);
    expect(reqQty(after) - reqBefore).toBeCloseTo(2000, 4);

    await expect(withTransaction((tx) => updateOrderPlan(tx, operator, order.id, { planned_qty: 0 }))).rejects.toThrow(/lớn hơn 0/);

    await act(productionOrderMachine, operator, order.id, "confirm");
    await expect(withTransaction((tx) => updateOrderPlan(tx, operator, order.id, { planned_qty: 3000 }))).rejects.toThrow(/Bản nháp/);
  });
});
