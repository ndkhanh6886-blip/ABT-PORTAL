import { afterAll, describe, expect, it } from "vitest";
import { createUser, grant } from "../../__tests__/helpers";
import { closeFactoryPool, withTransaction } from "../../core/db";
import { vnToday } from "../../core/dates";
import { stockMovementLines, stockMovementSummary } from "../reports";
import { issue, makeItem, makeSite, stockedLot } from "./fixtures";
import "../../modules";

afterAll(closeFactoryPool);

describe("Nhập – Xuất – Tồn report", () => {
  it("opening before the period, inflow and outflow inside it, put-away within the warehouse not counted", async () => {
    const site = await makeSite();
    const item = await makeItem(site);
    const old = await stockedLot(site, item.id, 100, null); // nhập vào biệt trữ rồi cất kệ (trong cùng kho)
    const fresh = await stockedLot(site, item.id, 30, null);
    await issue(site, site.admin, item.id, old.id, 25);
    const today = vnToday();
    const q = { from: today, to: today, warehouse_id: site.warehouse };

    const s = await withTransaction((tx) => stockMovementSummary(tx, site.admin, q));
    expect(s.warehouses).toHaveLength(1);
    expect(s.warehouses[0].rows).toEqual([
      expect.objectContaining({ item_id: item.id, opening: 0, qty_in: 130, qty_out: 25, closing: 105, lot_code: null }),
    ]);
    // kỳ sau: mọi thứ hôm nay thành tồn đầu kỳ (sổ kho chỉ ghi thêm nên không lùi ngày được)
    const next = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    const later = await withTransaction((tx) => stockMovementSummary(tx, site.admin, { ...q, from: next, to: next }));
    expect(later.warehouses[0].rows).toEqual([expect.objectContaining({ opening: 105, qty_in: 0, qty_out: 0, closing: 105 })]);
    const byLot = await withTransaction((tx) => stockMovementSummary(tx, site.admin, { ...q, by_lot: "1" }));
    expect(byLot.warehouses[0].rows.map((r: any) => [r.lot_code, r.qty_in, r.qty_out, r.closing])).toEqual(
      [[old.code, 100, 25, 75], [fresh.code, 30, 0, 30]].sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    );

    const ins = await withTransaction((tx) => stockMovementLines(tx, site.admin, { ...q, direction: "IN" }));
    expect(ins.rows.map((r: any) => [r.lot_code, r.qty]).sort()).toEqual([[old.code, 100], [fresh.code, 30]].sort());
    const outs = await withTransaction((tx) => stockMovementLines(tx, site.admin, { ...q, direction: "OUT" }));
    expect(outs.rows.map((r: any) => [r.lot_code, r.qty, r.flow])).toEqual([[old.code, 25, "Xuất cho sản xuất"]]);

    const outsider = await createUser("Không có quyền kho");
    await expect(withTransaction((tx) => stockMovementSummary(tx, outsider, q))).rejects.toMatchObject({ code: "FORBIDDEN" });
    const other = await createUser("Kho khác");
    await grant(other, ["inv.stock.view"], (await makeSite()).dept);
    await expect(withTransaction((tx) => stockMovementSummary(tx, other, q))).rejects.toThrow(/không được xem kho/);
    await expect(withTransaction((tx) => stockMovementSummary(tx, site.admin, { ...q, from: "2027-01-02", to: "2027-01-01" }))).rejects.toThrow(/Từ ngày/);
  });
});
