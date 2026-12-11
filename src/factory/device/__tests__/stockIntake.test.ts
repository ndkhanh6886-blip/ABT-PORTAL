import { afterAll, describe, expect, it } from "vitest";
import { createUser, grant } from "../../__tests__/helpers";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import { runTransition } from "../../core/stateMachine";
import { createStockDocument, postStockDocument } from "../../inv/documents";
import { lotMachine } from "../../inv/lots";
import { makeItem, makeSite } from "../../inv/__tests__/fixtures";
import { createLocation, createWarehouse } from "../../master/service";
import { createDeviceModel } from "../models";
import { intakeDevices, listDeviceIntakes } from "../stockIntake";
import "../../modules";

afterAll(closeFactoryPool);
const db = () => getFactoryPool();
const rnd = () => Math.random().toString(36).slice(2, 7).toUpperCase();

describe("machines not made by a portal assembly order", () => {
  it("existing ones are deliverable at once; returned ones wait for QC, as a lot of their own", async () => {
    const site = await makeSite();
    const lead = await createUser("Trưởng phòng KT-CN");
    await grant(lead, ["device.view", "device.model.manage", "device.order.manage"], site.dept);
    const viewer = await createUser("NV KT-CN");
    await grant(viewer, ["device.view"], site.dept);
    const { wh, shelf } = await withTransaction(async (tx) => {
      const w = await createWarehouse(tx, site.admin, { code: `DEV-${rnd()}`, name: "Kho thiết bị", owner_org_unit_id: site.dept, purpose: "DEVICE_PARTS" });
      const a = await createLocation(tx, site.admin, { warehouse_id: w.id, code: "A1", name: "Kệ A1" });
      return { wh: w.id as string, shelf: a.id as string };
    });
    const item = await makeItem(site, { name: "Tủ an toàn sinh học 1m", item_type: "FINISHED_KIT", base_uom: "pcs" });
    const model = await withTransaction((tx) => createDeviceModel(tx, lead, { org_unit_id: site.dept, name: "Tủ an toàn sinh học 1m", category: "OTHER" }));
    await db().query("UPDATE device.device_model SET item_id = $2, fqc_spec_id = NULL WHERE id = $1", [model.id, item.id]);
    const sn = `BSC-${rnd()}`;
    const go = (over: Record<string, unknown>, who = lead) =>
      withTransaction((tx) => intakeDevices(tx, who, { kind: "EXISTING", model_id: model.id, serials: [sn], notes: "Tồn xưởng, chạy thử đạt", checked: true, ...over }));
    const bal = async (code: string) =>
      (
        await db().query(
          "SELECT l.id, l.status, l.expiry_date, l.version, b.qty_on_hand::float AS qty, loc.is_quarantine AS q, loc.warehouse_id AS wh FROM inv.lot l JOIN inv.stock_balance b ON b.lot_id = l.id JOIN master.location loc ON loc.id = b.location_id WHERE l.item_id = $1 AND l.code = $2",
          [item.id, code]
        )
      ).rows[0];

    await expect(go({}, viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(go({ checked: false })).rejects.toThrow(/kiểm tra đạt/);
    await expect(go({ serials: [sn, sn.toLowerCase()] })).rejects.toThrow(/hai lần/);
    expect(await go({ serials: [sn.toLowerCase()] })).toMatchObject({ lots: [sn] });
    const lot = await bal(sn);
    expect(lot).toMatchObject({ status: "RELEASED", expiry_date: null, qty: 1, q: false, wh });
    await expect(go({})).rejects.toMatchObject({ code: "SERIAL_IN_STOCK" });
    await expect(go({ kind: "RETURN", customer_name: "BV A" })).rejects.toMatchObject({ code: "SERIAL_IN_STOCK" });

    // delivered, then returned by the customer
    await withTransaction(async (tx) => {
      const doc = await createStockDocument(tx, lead, { doc_type: "ISSUE", reason_code: "DELIVERY", warehouse_id: wh, lines: [{ item_id: item.id, lot_id: lot.id, from_location_id: shelf, qty: 1, uom: "pcs" }] }, { trusted: true });
      await postStockDocument(tx, site.admin, doc.id, doc.version);
    });
    await expect(go({})).rejects.toMatchObject({ code: "SERIAL_KNOWN" });
    await expect(go({ kind: "RETURN" })).rejects.toThrow(/khách hàng/);
    expect(await go({ kind: "RETURN", customer_name: "BV A", notes: "Quạt kêu to" })).toMatchObject({ lots: [`${sn}-TV1`] });
    const back = await bal(`${sn}-TV1`);
    expect(back).toMatchObject({ status: "QUARANTINE", qty: 1, q: true, wh });
    await expect(go({ kind: "RETURN", customer_name: "BV A" })).rejects.toMatchObject({ code: "SERIAL_IN_STOCK" });

    // QC takes it in charge against the model's FQC spec, the item having none of its own
    const qc = await createUser("QC");
    await grant(qc, ["inv.lot.sample"]);
    const sample = () => withTransaction((tx) => runTransition(tx, lotMachine, qc, { id: back.id, action: "sample", expectedVersion: back.version }));
    await expect(sample()).rejects.toThrow(/tiêu chuẩn QC/);
    const spec = (
      await db().query("INSERT INTO qms.qc_spec (code, name, spec_version, applies_to, item_id, status) VALUES ($1, 'FQC tủ', 1, 'ITEM', $2, 'EFFECTIVE') RETURNING id", [`TC-${rnd()}`, (await makeItem(site, { name: "FQC", item_type: "FINISHED_KIT", base_uom: "pcs" })).id])
    ).rows[0];
    await db().query("UPDATE device.device_model SET fqc_spec_id = $2 WHERE id = $1", [model.id, spec.id]);
    await sample();
    expect((await db().query("SELECT spec_id FROM qms.qc_test WHERE entity_type = 'LOT' AND entity_id = $1", [back.id])).rows).toEqual([{ spec_id: spec.id }]);

    const rows = (await withTransaction((tx) => listDeviceIntakes(tx, viewer))).filter((r: any) => r.item_code === item.code);
    expect(rows.map((r: any) => [r.lot_code, r.lot_status, r.on_hand])).toEqual([[`${sn}-TV1`, "PENDING_QC", 1], [sn, "RELEASED", 0]]);
  });
});
