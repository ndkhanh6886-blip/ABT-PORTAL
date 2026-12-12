import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrgUnit, createUser, grant } from "../../__tests__/helpers";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import type { AuthzActor } from "../../core/authz";
import { makeItem, makeSite } from "../../inv/__tests__/fixtures";
import { createWarehouse } from "../../master/service";
import { issueInternalSupply, lineForSequence, listInternalSupply, receiveInternalSupply } from "../../purchase/internalSupply";
import { createDelivery, printLabels } from "../fulfilment";
import { addSequences, createOligoOrder } from "../orders";
import "../../modules";

afterAll(closeFactoryPool);
const db = () => getFactoryPool();
const rnd = () => Math.random().toString(36).slice(2, 8).toUpperCase();

let dept: string, op: AuthzActor, supply: AuthzActor;
beforeAll(async () => {
  dept = await createOrgUnit("OLIGO");
  await db().query("UPDATE core.org_unit SET module_key = 'OLIGO' WHERE id = $1", [dept]);
  op = await createUser("KTV giao Oligo");
  await grant(op, ["oligo.view", "oligo.order.manage", "oligo.delivery.manage"], dept);
  supply = await createUser("Cung ứng");
  await grant(supply, ["purchase.po.manage"]);
});

describe("lineForSequence", () => {
  it("matches [name], a split tube by its parent, or the only item", () => {
    const lines = [
      { item_id: "a", kd_item_name: "Primer [PV51] 100nmol" },
      { item_id: "b", kd_item_name: "Probe [PV52]" },
    ];
    expect(lineForSequence(lines, ["PV52"])?.item_id).toBe("b");
    expect(lineForSequence(lines, ["PV51-1", "PV51"])?.item_id).toBe("a");
    expect(lineForSequence(lines, ["XX"])).toBeNull();
    expect(lineForSequence([{ item_id: "a", kd_item_name: "OLIGO" }], ["XX"])?.item_id).toBe("a");
  });
});

describe("Oligo for a department's request goes through Kho Tổng and QC", () => {
  it("delivered tubes wait for Cung ứng, then QC, then are issued to the requesting department", async () => {
    const site = await makeSite();
    let central = (await db().query("SELECT id FROM master.warehouse WHERE code = 'KHO-TONG'")).rows[0]?.id as string | undefined;
    if (!central) {
      central = (await withTransaction((tx) => createWarehouse(tx, site.admin, { code: "KHO-TONG", name: "Kho Tổng", owner_org_unit_id: site.dept, purpose: "RAW" }))).id as string;
    }
    const item = await makeItem(site, { name: `Primer PV51 ${rnd()}`, item_type: "SEMI_FINISHED", base_uom: "tube", tracking: "LOT", receipt_qc_required: true });
    const prCode = `PR2612-${rnd()}`;
    await db().query(
      "INSERT INTO purchase.purchase_request (code, org_unit_id, requester_id, target_warehouse_id, reason, status) VALUES ($1, $2, $3, $4, 'Kit', 'ORDERED')",
      [prCode, site.dept, supply.userId, site.warehouse]
    );
    const io = (
      await db().query(
        `INSERT INTO intake.internal_order (code, kd_po_id, kd_po_code, kd_so_code, org_unit_id, ship_mode, ship_to, status)
         VALUES ($1, 1, $2, $3, $4, 'TO_KD', '{"name":"Phòng Sản xuất Kit"}', 'ACCEPTED') RETURNING id, code`,
        [`DN-${rnd()}`, `PO-${prCode}-OLIGO`, prCode, dept]
      )
    ).rows[0];
    await db().query(
      "INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty, transfer_price) VALUES ($1, 1, 0, 'OLI', 'Primer [PV51]', 'Ống', $2, 2, 0)",
      [io.id, item.id]
    );
    const o = await withTransaction((tx) => createOligoOrder(tx, op, { org_unit_id: dept, internal_order_id: io.id }));
    await withTransaction((tx) => addSequences(tx, op, o.id, { text: "PV51-1; ACGTACGTACGTAAAT\nPV51-2; GGCCTTAAGGCCTTAA", defaults: { scale_code: "100NMOL", purification: "DESALT", format: "LYOPHILIZED" } }));
    const seqs = (await db().query("SELECT * FROM oligo.oligo_sequence WHERE order_id = $1 ORDER BY line_no", [o.id])).rows;
    for (const s of seqs) {
      await db().query(
        `INSERT INTO oligo.post_process (sequence_id, status, purification, format, cleavage_done, deprotection_done, purification_done, a260, stock_volume_ul, od_total, nmol, ug, tube_count, od_per_tube)
         VALUES ($1, 'SUBMITTED', 'DESALT', 'LYOPHILIZED', true, true, true, 0.4, 500, 20, 100, 660, 2, 10)`,
        [s.id]
      );
      await db().query("UPDATE oligo.oligo_sequence SET status = 'COMPLETED' WHERE id = $1", [s.id]);
    }
    await withTransaction((tx) => printLabels(tx, op, { sequence_ids: seqs.map((s: any) => s.id) }));

    // Oligo giao: mặc định về Cung ứng, chưa vào kho, QC chưa thấy
    const d = await withTransaction((tx) => createDelivery(tx, op, { order_id: o.id, sequence_ids: seqs.map((s: any) => s.id) }));
    expect(d.recipient).toMatch(/Chờ Cung ứng nhập Kho Tổng/);
    const docs = async () => (await withTransaction((tx) => listInternalSupply(tx, supply))).filter((x: any) => x.source_entity_id === io.id);
    let [doc] = await docs();
    expect(doc).toMatchObject({ status: "DRAFT", pr_code: prCode, target_warehouse_id: site.warehouse });
    expect(doc.lines.map((l: any) => [l.lot_code, l.qty, l.stage])).toEqual([[seqs[0].code, 2, "TO_RECEIVE"], [seqs[1].code, 2, "TO_RECEIVE"]]);
    const lots = doc.lines.map((l: any) => l.lot_id);
    const lotItems = (await db().query("SELECT DISTINCT item_id FROM inv.lot WHERE id = ANY($1::uuid[])", [lots])).rows;
    expect(lotItems).toEqual([{ item_id: item.id }]);
    const inQueue = async () =>
      (await db().query(`SELECT count(*)::int AS n FROM inv.lot l WHERE l.id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM inv.stock_document_line sdl JOIN inv.stock_document sd ON sd.id = sdl.document_id WHERE sdl.lot_id = l.id AND sd.reason_code = 'INTERNAL_SUPPLY' AND sd.status = 'DRAFT')`, [lots])).rows[0].n;
    expect(await inQueue()).toBe(0);
    await expect(withTransaction((tx) => issueInternalSupply(tx, supply, { document_id: doc.id }))).rejects.toThrow(/chưa nhập Kho Tổng/);

    // Cung ứng nhập: vào khu biệt trữ Kho Tổng, chờ QC
    await withTransaction((tx) => receiveInternalSupply(tx, supply, { document_id: doc.id }));
    await expect(withTransaction((tx) => receiveInternalSupply(tx, supply, { document_id: doc.id }))).rejects.toThrow(/đã nhập kho/);
    expect(await inQueue()).toBe(2);
    [doc] = await docs();
    expect(doc.lines.map((l: any) => l.stage)).toEqual(["IN_QC", "IN_QC"]);
    const where = await db().query(
      "SELECT loc.is_quarantine AS q, loc.warehouse_id AS wh, b.qty_on_hand::float AS qty FROM inv.stock_balance b JOIN master.location loc ON loc.id = b.location_id WHERE b.lot_id = $1 AND b.qty_on_hand > 0",
      [lots[0]]
    );
    expect(where.rows).toEqual([{ q: true, wh: central, qty: 2 }]);
    await expect(withTransaction((tx) => issueInternalSupply(tx, supply, { document_id: doc.id }))).rejects.toThrow(/chưa được QC giải phóng/);

    // QC giải phóng một ống: chỉ ống đó được cấp phát
    await db().query("UPDATE inv.lot SET status = 'RELEASED' WHERE id = $1", [lots[0]]);
    const out = await withTransaction((tx) => issueInternalSupply(tx, supply, { document_id: doc.id }));
    expect(out).toMatchObject({ lots: [seqs[0].code], waiting: [seqs[1].code] });
    const moved = await db().query(
      "SELECT loc.warehouse_id AS wh, loc.is_quarantine AS q, b.qty_on_hand::float AS qty FROM inv.stock_balance b JOIN master.location loc ON loc.id = b.location_id WHERE b.lot_id = $1 AND b.qty_on_hand > 0",
      [lots[0]]
    );
    expect(moved.rows).toEqual([{ wh: site.warehouse, q: false, qty: 2 }]);
    [doc] = await docs();
    expect(doc.lines.map((l: any) => l.stage)).toEqual(["ISSUED", "IN_QC"]);
  });
});
