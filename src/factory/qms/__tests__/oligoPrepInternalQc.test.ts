import { afterAll, describe, expect, it } from "vitest";
import { createUser } from "../../__tests__/helpers";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import { makeItem, makeSite, stockedLot } from "../../inv/__tests__/fixtures";
import { confirmPreparationQc, prepare, saveFormula } from "../../prep/service";
import { getQaOpsDashboard, receiveAndCreateQcTest } from "../qaOps";
import "../../modules";

afterAll(closeFactoryPool);
const db = () => getFactoryPool();
const rnd = () => Math.random().toString(36).slice(2, 6).toUpperCase();

describe("hóa chất tự pha của phòng Oligo: QC nội bộ, không qua phòng QC", () => {
  it("lô pha chế Oligo không vào hàng đợi QC, không lập được phiếu IPQC, phòng Oligo tự xác nhận QC", async () => {
    const site = await makeSite();
    const admin = { ...(await createUser("Root Admin")), isRootAdmin: true };
    const acn = await makeItem(site, { name: "Acetonitrile", base_uom: "mL" });
    const outOligo = await makeItem(site, { name: "Acetonitrile khan", base_uom: "mL" });
    const outKit = await makeItem(site, { name: "Đệm Kit", base_uom: "mL" });
    await stockedLot(site, acn.id, 5000, "2031-01-01", { uom: "mL" });

    const formula = (scope: "OLIGO" | "KIT", out: string) =>
      withTransaction((tx) =>
        saveFormula(tx, admin, null, {
          code: `ACN-${scope}-${rnd()}`, name: `Pha ${scope}`, dept_scope: scope, output_item_id: out,
          basis_qty: 100, basis_uom: "mL", requires_qc: true, lines: [{ item_id: acn.id, qty: 100, uom: "mL" }],
        })
      );
    const fOligo = await formula("OLIGO", outOligo.id);
    const fKit = await formula("KIT", outKit.id);
    const pOligo = await withTransaction((tx) => prepare(tx, admin, { formula_id: fOligo.id, qty: 200, uom: "mL", warehouse_id: site.warehouse }));
    const pKit = await withTransaction((tx) => prepare(tx, admin, { formula_id: fKit.id, qty: 200, uom: "mL", warehouse_id: site.warehouse }));
    expect(pOligo.qc_needed).toBe(true);

    const dash = await withTransaction((tx) => getQaOpsDashboard(tx, admin));
    const queued = dash.reception_queue.map((r: any) => r.lot_id);
    expect(queued).not.toContain(pOligo.lot_id);
    expect(queued).toContain(pKit.lot_id); // lô pha chế của bộ phận khác vẫn qua QC như cũ

    await expect(withTransaction((tx) => receiveAndCreateQcTest(tx, admin, { lot_id: pOligo.lot_id }))).rejects.toThrow(/tự QC nội bộ/);
    expect((await db().query("SELECT count(*)::int AS n FROM qms.qc_test WHERE entity_type = 'LOT' AND entity_id = $1", [pOligo.lot_id])).rows[0].n).toBe(0);

    await withTransaction((tx) => confirmPreparationQc(tx, admin, pOligo.id, { result: "PASS" }));
    const lot = (await db().query("SELECT status FROM inv.lot WHERE id = $1", [pOligo.lot_id])).rows[0];
    expect(lot.status).toBe("RELEASED");
  });
});
