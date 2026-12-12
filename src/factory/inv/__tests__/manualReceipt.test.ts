import { afterAll, describe, expect, it } from "vitest";
import { createUser, grant } from "../../__tests__/helpers";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import { createManualReceipt } from "../manual";
import { makeItem, makeSite } from "./fixtures";
import "../../modules";

afterAll(closeFactoryPool);
const db = () => getFactoryPool();
const rnd = () => Math.random().toString(36).slice(2, 8).toUpperCase();

describe("manual receipt", () => {
  it("goes only into quarantine as new lots waiting for QC, with a source document and reason", async () => {
    const site = await makeSite();
    const viewer = await createUser("NV xem kho");
    await grant(viewer, ["inv.stock.view", "inv.document.create"], site.dept);
    const item = await makeItem(site, { name: `Primer ${rnd()}`, item_type: "SEMI_FINISHED", base_uom: "tube", tracking: "LOT", receipt_qc_required: true });
    const lot = `0261${rnd()}`;
    const input = (over: Record<string, unknown> = {}) => ({
      doc_type: "RECEIPT",
      warehouse_id: site.warehouse,
      source_ref: "PGH Oligo DN-0012",
      notes: "Nhập bù ống Oligo giao trước khi có luồng Cung ứng",
      lines: [{ item_id: item.id, qty: 2, uom: "tube", lot_code: lot }],
      ...over,
    });
    const go = (over: Record<string, unknown> = {}, who = site.admin) => withTransaction((tx) => createManualReceipt(tx, who, input(over)));

    await expect(go({}, viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(go({ source_ref: "" })).rejects.toThrow(/chứng từ gốc/);
    await expect(go({ lines: [{ item_id: item.id, qty: 1, uom: "tube", lot_code: lot }, { item_id: item.id, qty: 1, uom: "tube", lot_code: lot.toLowerCase() }] })).rejects.toThrow(/hai lần/);
    const doc = await go();
    expect(doc).toMatchObject({ status: "POSTED", doc_type: "RECEIPT", reason_code: "MANUAL_RECEIPT" });
    const bal = (
      await db().query(
        "SELECT l.status, l.code, loc.is_quarantine AS q, b.qty_on_hand::float AS qty FROM inv.lot l JOIN inv.stock_balance b ON b.lot_id = l.id JOIN master.location loc ON loc.id = b.location_id WHERE l.item_id = $1",
        [item.id]
      )
    ).rows;
    expect(bal).toEqual([{ status: "QUARANTINE", code: lot, q: true, qty: 2 }]);
    await expect(go()).rejects.toThrow(/đã có trong hệ thống/);
    const auto = await go({ lines: [{ item_id: item.id, qty: 1, uom: "tube" }] });
    expect(auto.status).toBe("POSTED");
  });
});
