import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrgUnit, createUser, grant } from "../../__tests__/helpers";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import { SYSTEM_ACTOR, type AuthzActor } from "../../core/authz";
import { preAuthenticate, runTransition, type TransitionRequest } from "../../core/stateMachine";
import { raiseDeviation } from "../../qms/incidents";
import { ncrMachine } from "../../qms/ncr";
import { listShipments } from "../../intake/shipments";
import { getOrder } from "../../intake/orders";
import { createDelivery, deliveryOptions, printLabels } from "../fulfilment";
import { addSequences, createOligoOrder } from "../orders";
import "../../modules";

afterAll(closeFactoryPool);

const PIN = "771204";
const signed = { credential: { method: "PIN" as const, secret: PIN } };
const db = () => getFactoryPool();

let dept: string;
let op: AuthzActor, head: AuthzActor, qa: AuthzActor, bod: AuthzActor;
beforeAll(async () => {
  dept = await createOrgUnit("OLIGO");
  await db().query("UPDATE core.org_unit SET module_key = 'OLIGO' WHERE id = $1", [dept]);
  op = await createUser("KTV giao Oligo");
  await grant(op, ["oligo.view", "oligo.order.manage", "oligo.delivery.manage", "intake.shipment.post"], dept);
  head = await createUser("Trưởng phòng Oligo", PIN);
  await grant(head, ["qms.ncr.propose", "qms.qc.view"]);
  qa = await createUser("QA", PIN);
  await grant(qa, ["qms.ncr.approve", "qms.qc.view"]);
  bod = await createUser("Giám đốc", PIN);
  await grant(bod, ["qms.ncr.approve_bod"]);
});

async function ncrAct(actor: AuthzActor, id: string, action: string, extra: Partial<TransitionRequest> = {}) {
  const row = (await db().query("SELECT status, version FROM qms.ncr WHERE id = $1", [id])).rows[0];
  const req: TransitionRequest = { id, action, expectedVersion: row.version, ...extra };
  await preAuthenticate(ncrMachine, row.status, req, actor);
  return withTransaction((tx) => runTransition(tx, ncrMachine, actor, req, { signerAuthenticated: true }));
}

async function order(internalOrderId: string | null = null, text = "F; ACGTACGTACGTACGTAC") {
  const o = await withTransaction((tx) => createOligoOrder(tx, op, { org_unit_id: dept, internal_order_id: internalOrderId, auto_internal_order: Boolean(internalOrderId) }));
  await withTransaction((tx) => addSequences(tx, op, o.id, { text, defaults: { scale_code: "100NMOL", purification: "DESALT", format: "LYOPHILIZED" } }));
  const seqs = (await db().query("SELECT * FROM oligo.oligo_sequence WHERE order_id = $1 ORDER BY line_no", [o.id])).rows;
  return { o, seqs };
}
/** Stands in for synthesis + post-processing: a submitted record of 20 OD in 2 tubes, and the given status. */
async function processed(seqId: string, status: string) {
  await db().query(
    `INSERT INTO oligo.post_process (sequence_id, status, purification, format, cleavage_done, deprotection_done, purification_done, a260, stock_volume_ul, od_total, nmol, ug, tube_count, od_per_tube)
     VALUES ($1, 'SUBMITTED', 'DESALT', 'LYOPHILIZED', true, true, true, 0.4, 500, 20, 100, 660, 2, 10)`,
    [seqId]
  );
  await db().query("UPDATE oligo.oligo_sequence SET status = $2 WHERE id = $1", [seqId, status]);
}
async function failedWithNcr(seqId: string) {
  await db().query("UPDATE oligo.oligo_sequence SET status = 'FAILED' WHERE id = $1", [seqId]);
  const r = await withTransaction((tx) =>
    raiseDeviation(tx, SYSTEM_ACTOR, { source_module: "QMS", entity_type: "OLIGO_SEQUENCE", entity_id: seqId, severity: "MEDIUM", description: "QC không đạt", ncr: { item_id: null, lot_id: null } })
  );
  return r.ncr_id!;
}
const status = async (id: string) => (await db().query("SELECT status FROM oligo.oligo_sequence WHERE id = $1", [id])).rows[0].status;
const orderStatus = async (id: string) => (await db().query("SELECT status FROM oligo.oligo_order WHERE id = $1", [id])).rows[0].status;

describe("NCR dispositions on a sequence", () => {
  it("a synthesis failure can only be resynthesised or scrapped; resynthesis queues a linked new sequence", async () => {
    const { o, seqs } = await order();
    const ncr = await failedWithNcr(seqs[0].id);
    await expect(ncrAct(head, ncr, "propose", { payload: { disposition: "REWORK", note: "Tinh sạch lại" } })).rejects.toMatchObject({ code: "DISPOSITION_FIT" });
    await expect(ncrAct(head, ncr, "propose", { payload: { disposition: "RETURN_TO_SUPPLIER", note: "Trả lại hàng" } })).rejects.toThrow(/không áp dụng cho Oligo/);
    await ncrAct(head, ncr, "propose", { payload: { disposition: "RESYNTHESIZE", note: "Hiệu suất ghép thấp" } });
    await ncrAct(qa, ncr, "approve", signed);
    const child = (await db().query("SELECT * FROM oligo.oligo_sequence WHERE parent_sequence_id = $1 AND relation = 'RESYNTH'", [seqs[0].id])).rows[0];
    expect(child).toMatchObject({ status: "PENDING", order_id: o.id, normalized_sequence: seqs[0].normalized_sequence });
    expect(await orderStatus(o.id)).toBe("PENDING"); // the failed original no longer counts
  });

  it("rework sends a tested product back to post-processing; use as is needs QA and the board", async () => {
    const { o, seqs } = await order(null, "A; ACGTACGTAC\nB; GGCCTTAAGG");
    await processed(seqs[0].id, "FAILED");
    await processed(seqs[1].id, "FAILED");
    const n1 = await failedWithNcr(seqs[0].id);
    await ncrAct(head, n1, "propose", { payload: { disposition: "REWORK", note: "Tinh sạch HPLC lại" } });
    await ncrAct(qa, n1, "approve", signed);
    expect(await status(seqs[0].id)).toBe("POST_PROCESSING");
    const recs = (await db().query("SELECT status FROM oligo.post_process WHERE sequence_id = $1 ORDER BY created_at", [seqs[0].id])).rows.map((r) => r.status);
    expect(recs).toEqual(["VOID", "OPEN"]);

    const n2 = await failedWithNcr(seqs[1].id);
    await ncrAct(head, n2, "propose", { payload: { disposition: "USE_AS_IS", note: "Khách đồng ý, sai lệch nhỏ" } });
    await expect(ncrAct(qa, n2, "approve", signed)).rejects.toThrow(/Ban giám đốc/);
    await ncrAct(qa, n2, "qa_approve_concession", signed);
    expect(await status(seqs[1].id)).toBe("FAILED");
    await ncrAct(bod, n2, "bod_approve", signed);
    expect(await status(seqs[1].id)).toBe("COMPLETED");
    expect(await orderStatus(o.id)).toBe("IN_PROGRESS");
  });
});

describe("labels and delivery", () => {
  it("prints one label per tube from the measurement, records every print and needs a reason to reprint", async () => {
    const { seqs } = await order();
    await processed(seqs[0].id, "COMPLETED");
    const labels = await withTransaction((tx) => printLabels(tx, op, { sequence_ids: [seqs[0].id] }));
    expect(labels).toHaveLength(2);
    expect(labels[0]).toMatchObject({ code: seqs[0].code, tube: "1/2", od: 10, nmol: 55.7, released: true });
    await expect(withTransaction((tx) => printLabels(tx, op, { sequence_ids: [seqs[0].id] }))).rejects.toMatchObject({ code: "REPRINT_REASON" });
    await withTransaction((tx) => printLabels(tx, op, { sequence_ids: [seqs[0].id], reason: "Nhãn bị nhòe" }));
    expect((await db().query("SELECT reprint FROM oligo.label_print WHERE sequence_id = $1 ORDER BY printed_at", [seqs[0].id])).rows.map((r) => r.reprint)).toEqual([false, true]);
  });

  it("hands over an order without a PO internally, only labelled sequences and only once", async () => {
    const { o, seqs } = await order();
    await processed(seqs[0].id, "COMPLETED");
    const deliver = (extra = {}) => withTransaction((tx) => createDelivery(tx, op, { order_id: o.id, sequence_ids: [seqs[0].id], ...extra }));
    await expect(deliver({ recipient: "Phòng R&D" })).rejects.toMatchObject({ code: "NOT_LABELLED" });
    await withTransaction((tx) => printLabels(tx, op, { sequence_ids: [seqs[0].id] }));
    await expect(deliver()).rejects.toThrow(/người \/ bộ phận nhận/);
    const d = await deliver({ recipient: "Phòng R&D" });
    expect(d.code).toMatch(/^GH\d{4}-\d{4}$/);
    expect(await status(seqs[0].id)).toBe("DELIVERED");
    expect(await orderStatus(o.id)).toBe("DELIVERED");
    await expect(deliver({ recipient: "Phòng R&D" })).rejects.toMatchObject({ code: "NOT_DELIVERABLE" });
  });

  it("delivers an order from a Kinh doanh PO as a shipment against the PO lines and tells Kinh doanh", async () => {
    const io = (
      await db().query(
        `INSERT INTO intake.internal_order (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, status) VALUES ($1, 1, $1, $2, 'TO_KD', 'ACCEPTED') RETURNING id`,
        [`DN-T${Math.random().toString(36).slice(2, 8)}`, dept]
      )
    ).rows[0];
    const line = (
      await db().query("INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_unit, qty, transfer_price) VALUES ($1, 1, 0, 'OLIGO-DNA', 'trình tự', 2, 90000) RETURNING id", [io.id])
    ).rows[0];
    const { o, seqs } = await order(io.id, "A; ACGTACGTAC\nB; GGCCTTAAGG");
    for (const s of seqs) await processed(s.id, "COMPLETED");
    await withTransaction((tx) => printLabels(tx, op, { sequence_ids: seqs.map((s) => s.id) }));
    const opts = await withTransaction((tx) => deliveryOptions(tx, op, o.id));
    expect(opts.sequences).toHaveLength(2);
    const ship = (qty: number, ids = seqs.map((s) => s.id)) => withTransaction((tx) => createDelivery(tx, op, { order_id: o.id, sequence_ids: ids, lines: [{ order_line_id: line.id, qty }] }));
    await expect(ship(3)).rejects.toMatchObject({ code: "OVER_DELIVERY" });
    const d = await ship(1, [seqs[0].id]);
    expect((await db().query("SELECT status FROM intake.internal_order WHERE id = $1", [io.id])).rows[0].status).toBe("PARTIALLY_DELIVERED");
    const sh = (await db().query("SELECT kind, warehouse_id, stock_document_id FROM intake.shipment WHERE id = $1", [d.shipment_id])).rows[0];
    expect(sh).toEqual({ kind: "OLIGO", warehouse_id: null, stock_document_id: null });
    const ev = (await db().query("SELECT payload FROM core.outbox_event WHERE event_type = 'FactoryShipmentPosted' AND payload->>'shipment_id' = $1", [d.shipment_id])).rows[0].payload;
    expect(ev.lines[0]).toMatchObject({ product_code: "OLIGO-DNA", quantity: 1, lot_number: seqs[0].code });
    expect(ev.oligo_sequences.map((s: any) => s.code)).toEqual([seqs[0].code]);
    await ship(1, [seqs[1].id]);
    expect(await orderStatus(o.id)).toBe("DELIVERED");
    expect((await db().query("SELECT status FROM intake.internal_order WHERE id = $1", [io.id])).rows[0].status).toBe("DELIVERED");
  });

  it("PGH Oligo: Số Lô của từng dòng là mã trình tự khớp với dòng PO (theo chuỗi base / tên), NSX lấy từ hậu xử lý", async () => {
    const io = (
      await db().query(
        `INSERT INTO intake.internal_order (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, status) VALUES ($1, 1, $1, $2, 'TO_KD', 'ACCEPTED') RETURNING id`,
        [`DN-L${Math.random().toString(36).slice(2, 8)}`, dept]
      )
    ).rows[0];
    const l1 = (
      await db().query(
        `INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, qty, transfer_price)
         VALUES ($1, 1, 0, 'PRI-03.50', $2, 'Base', 1, 4950) RETURNING id`,
        [io.id, "Long Primer 35-60 base ([S_16] 5'-GGCCTTAAGGCCTTAA-3' | 50nmol | Cartridge)"]
      )
    ).rows[0];
    const l2 = (
      await db().query(
        `INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, qty, transfer_price)
         VALUES ($1, 2, 1, 'PRI-02.50', $2, 'Base', 1, 4500) RETURNING id`,
        [io.id, "Standard Primer 15-34 base ([F_16_Tailed] | 50nmol | Desalt)"]
      )
    ).rows[0];
    // Trình tự 1 tên F_16_Tailed (khớp dòng 2 theo tên); trình tự 2 khớp dòng 1 theo chuỗi base
    const { o, seqs } = await order(io.id, "F_16_Tailed; ACGTACGTACGTAAAT\nS_16; GGCCTTAAGGCCTTAA");
    for (const s of seqs) await processed(s.id, "COMPLETED");
    await db().query("UPDATE oligo.post_process SET mfg_date = '2026-12-01' WHERE sequence_id = ANY($1::uuid[])", [seqs.map((s) => s.id)]);
    await withTransaction((tx) => printLabels(tx, op, { sequence_ids: seqs.map((s) => s.id) }));
    const d = await withTransaction((tx) =>
      createDelivery(tx, op, {
        order_id: o.id,
        sequence_ids: seqs.map((s) => s.id),
        lines: [
          { order_line_id: l1.id, qty: 1 },
          { order_line_id: l2.id, qty: 1 },
        ],
      })
    );
    const byName = Object.fromEntries(seqs.map((s) => [s.name, s.code]));
    const ev = (await db().query("SELECT payload FROM core.outbox_event WHERE event_type = 'FactoryShipmentPosted' AND payload->>'shipment_id' = $1", [d.shipment_id])).rows[0].payload;
    expect(ev.lines.map((l: any) => l.lot_number)).toEqual([byName["S_16"], byName["F_16_Tailed"]]);

    await grant(op, ["intake.order.view"], dept);
    const list = await withTransaction((tx) => listShipments(tx, op, { orderId: io.id }));
    expect(list.map((s: any) => s.id)).toContain(d.shipment_id);
    const foundShipment = list.find((s: any) => s.id === d.shipment_id)!;
    const lines = foundShipment.lines;
    expect(lines.map((l: any) => l.lot_code)).toEqual([byName["S_16"], byName["F_16_Tailed"]]);
    expect(lines.map((l: any) => l.mfg_date)).toEqual(["2026-12-01", "2026-12-01"]);
    expect(foundShipment.item_lines.map((l: any) => l.sequence_name)).toEqual(["S_16", "F_16_Tailed"]);
    const sumSeq = lines.reduce((acc: number, l: any) => acc + Number(l.qty) * Number(l.transfer_price), 0);
    const sumItem = foundShipment.item_lines.reduce((acc: number, l: any) => acc + Number(l.qty) * Number(l.transfer_price), 0);
    expect(sumSeq).toBe(sumItem);

    const detail = await withTransaction((tx) => getOrder(tx, op, io.id));
    expect(detail.shipments).toHaveLength(1);
    expect(detail.shipments[0].item_lines.map((l: any) => l.sequence_name)).toEqual(["S_16", "F_16_Tailed"]);
  });

  const deptOrder = async (prefix: string) => {
    const io = (
      await db().query(
        `INSERT INTO intake.internal_order (code, kd_po_id, kd_po_code, kd_so_code, org_unit_id, ship_mode, ship_to, status)
         VALUES ($1, 1, $2, 'PR2612-0013', $3, 'TO_KD', '{"name":"Phòng Sản xuất Kit (KHO-KIT)"}', 'ACCEPTED') RETURNING id`,
        [`DN-P${Math.random().toString(36).slice(2, 8)}`, `${prefix}${Math.random().toString(36).slice(2, 8)}-OLIGO`, dept]
      )
    ).rows[0];
    const line = (
      await db().query("INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, qty, transfer_price) VALUES ($1, 1, 0, 'OLIGO', 'OLIGO', 'Ống', 1, 0) RETURNING id", [io.id])
    ).rows[0];
    const made = await order(io.id, "PV51-1; ACGTACGTACGTAAAT\nPV51-2; GGCCTTAAGGCCTTAA\nPV52; TTGGCCAATTGGCCAA");
    for (const s of made.seqs) await processed(s.id, "COMPLETED");
    await withTransaction((tx) => printLabels(tx, op, { sequence_ids: made.seqs.map((s: any) => s.id) }));
    return { io, line, ...made };
  };

  it("đơn phòng ban đặt (PR): bàn giao nội bộ, phiếu giao đủ trình tự, không gửi Kinh doanh và đơn nội bộ đóng lại", async () => {
    const { io, line, o, seqs } = await deptOrder("PO-PR2612-");
    const ids = seqs.map((s: any) => s.id);
    const deliver = (sequence_ids: string[], extra: object) => withTransaction((tx) => createDelivery(tx, op, { order_id: o.id, sequence_ids, ...extra }));
    await expect(deliver(ids, { delivery_mode: "TO_KD", lines: [{ order_line_id: line.id, qty: 1 }] })).rejects.toThrow(/phòng ban/);
    const first = await deliver(ids.slice(0, 1), { delivery_mode: "INTERNAL_HANDOVER", recipient: "Phòng Sản xuất Kit" });
    const ioStatus = async () => (await db().query("SELECT status FROM intake.internal_order WHERE id = $1", [io.id])).rows[0].status;
    expect(await ioStatus()).toBe("ACCEPTED");
    const d = await deliver(ids.slice(1), { delivery_mode: "INTERNAL_HANDOVER", recipient: "Phòng Sản xuất Kit" });
    expect(await ioStatus()).toBe("CLOSED");
    const sent = await db().query("SELECT 1 FROM core.outbox_event WHERE event_type = 'FactoryShipmentPosted' AND payload->>'shipment_id' = ANY($1::text[])", [[first.shipment_id, d.shipment_id]]);
    expect(sent.rowCount).toBe(0);
    await grant(op, ["intake.order.view"], dept);
    const list: any[] = await withTransaction((tx) => listShipments(tx, op, { orderId: io.id }));
    const note = (id: string) => list.find((s) => s.id === id)!;
    expect(note(first.shipment_id).lines.map((l: any) => l.lot_code)).toEqual([seqs[0].code]);
    expect(note(d.shipment_id).lines.map((l: any) => [l.lot_code, l.qty])).toEqual([[seqs[1].code, 2], [seqs[2].code, 2]]);
    expect(note(d.shipment_id).delivery_recipient).toBe("Phòng Sản xuất Kit");
  });

  it("PGH Oligo: đơn chỉ có một dòng chung vẫn in đủ mọi trình tự đã giao, tổng tiền không đổi", async () => {
    const { io, line, o, seqs } = await deptOrder("PO-KD-");
    await db().query("UPDATE intake.internal_order SET kd_so_code = 'SO26-0001' WHERE id = $1", [io.id]);
    await db().query("UPDATE intake.internal_order_line SET transfer_price = 600 WHERE id = $1", [line.id]);
    const d = await withTransaction((tx) =>
      createDelivery(tx, op, { order_id: o.id, sequence_ids: seqs.map((s: any) => s.id), lines: [{ order_line_id: line.id, qty: 1 }] })
    );
    await grant(op, ["intake.order.view"], dept);
    const list: any[] = await withTransaction((tx) => listShipments(tx, op, { orderId: io.id }));
    const lines = list.find((s) => s.id === d.shipment_id)!.lines;
    expect(lines.map((l: any) => l.lot_code)).toEqual(seqs.map((s: any) => s.code));
    expect(lines.map((l: any) => l.qty)).toEqual([2, 2, 2]);
    expect(lines.reduce((sum: number, l: any) => sum + l.qty * l.transfer_price, 0)).toBeCloseTo(600);
  });
});
