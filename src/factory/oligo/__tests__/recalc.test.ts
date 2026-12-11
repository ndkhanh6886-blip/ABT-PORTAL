import { afterAll, describe, expect, it } from "vitest";
import { createOrgUnit, createUser, grant } from "../../__tests__/helpers";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import { pyRound } from "../analyzer";
import { updateCatalogEntry } from "../catalog";
import { printLabels } from "../fulfilment";
import { addSequences, createOligoOrder } from "../orders";
import "../../modules";

afterAll(closeFactoryPool);

const db = () => getFactoryPool();

describe("correcting a catalogue entry", () => {
  it("recalculates the nmol of sequences not delivered (labels follow), keeps the measured OD and leaves delivered ones", async () => {
    const unit = await createOrgUnit("OLIGO");
    await db().query("UPDATE core.org_unit SET module_key = 'OLIGO' WHERE id = $1", [unit]);
    const op = await createUser("KTV Oligo MGB");
    await grant(op, ["oligo.view", "oligo.order.manage", "oligo.delivery.manage"], unit);
    await grant(op, ["oligo.catalog.manage"]);
    const o = await withTransaction((tx) => createOligoOrder(tx, op, { org_unit_id: unit }));
    await withTransaction((tx) =>
      addSequences(tx, op, o.id, {
        text: "P1; /FAM/TTNACGTACGTATATTAC/MGB/\nP2; /FAM/TTNACGTACGTATATTAC/MGB/\nP3; TTGACGTACGTATATTAC",
        defaults: { scale_code: "200NMOL", purification: "HPLC", format: "LYOPHILIZED" },
      })
    );
    const seqs = async () => (await db().query("SELECT id, code, status, nmol_per_od::float AS f FROM oligo.oligo_sequence WHERE order_id = $1 ORDER BY line_no", [o.id])).rows;
    const [p1, p2, p3] = await seqs();
    for (const [s, status] of [[p1, "COMPLETED"], [p2, "DELIVERED"], [p3, "COMPLETED"]] as const) {
      await db().query(
        `INSERT INTO oligo.post_process (sequence_id, status, purification, format, cleavage_done, deprotection_done, purification_done, a260, stock_volume_ul, od_total, nmol, ug, tube_count, od_per_tube, tubes_detail)
         VALUES ($1, 'SUBMITTED', 'HPLC', 'LYOPHILIZED', true, true, true, 8.16, 1000, 8.16, $2, 1, 1, 8.16, '[{"tube_no":1,"label":"Ống 1/1","od":8.16,"nmol":1,"ug":1,"vol_100um_ul":1}]')`,
        [s.id, pyRound(8.16 * s.f, 2)]
      );
      await db().query("UPDATE oligo.oligo_sequence SET status = $2 WHERE id = $1", [s.id, status]);
    }
    const mgb = async () => (await db().query("SELECT id, version, ext_coeff_260::float AS ext FROM oligo.modification WHERE code = 'MGB'")).rows[0];
    const original = await mgb();
    const save = async (ext: number, reason: string) => {
      const m = await mgb();
      return withTransaction((tx) => updateCatalogEntry(tx, op, m.id, { version: m.version, reason, ext_coeff_260: ext }));
    };
    const label = async (id: string) => (await withTransaction((tx) => printLabels(tx, op, { sequence_ids: [id], preview: true })))[0];
    try {
      const r = await save(original.ext + 30000, "Sửa ε260 MGB");
      expect(r.recalculated).toContain(p1.code);
      expect(r.recalculated).not.toContain(p2.code);
      const [n1, n2, n3] = await seqs();
      expect(n1.f).toBeLessThan(p1.f);
      expect([n2.f, n3.f]).toEqual([p2.f, p3.f]);
      expect(await label(p1.id)).toMatchObject({ od: 8.16, nmol: pyRound(8.16 * n1.f, 2) });
      expect((await label(p3.id)).nmol).toBe(pyRound(8.16 * p3.f, 2));
      const tube = (await db().query("SELECT tubes_detail FROM oligo.post_process WHERE sequence_id = $1", [p1.id])).rows[0].tubes_detail[0];
      expect(tube).toMatchObject({ od: 8.16, nmol: pyRound(8.16 * n1.f, 2) });
      expect((await db().query("SELECT nmol::float AS n FROM oligo.post_process WHERE sequence_id = $1", [p2.id])).rows[0].n).toBe(pyRound(8.16 * p2.f, 2));

      // left on old values by an earlier correction: saving the entry again, unchanged, catches it up
      await db().query("UPDATE oligo.oligo_sequence SET nmol_per_od = $2 WHERE id = $1", [p1.id, p1.f]);
      await db().query("UPDATE oligo.post_process SET nmol = $2 WHERE sequence_id = $1", [p1.id, pyRound(8.16 * p1.f, 2)]);
      expect((await save(original.ext + 30000, "Tính lại nhãn")).recalculated).toContain(p1.code);
      expect((await label(p1.id)).nmol).toBe(pyRound(8.16 * n1.f, 2));
      expect((await save(original.ext + 30000, "Tính lại nhãn")).recalculated).not.toContain(p1.code);

      // not saved again: the label itself follows the catalogue, whichever of the two records was left behind
      await db().query("UPDATE oligo.oligo_sequence SET nmol_per_od = $2 WHERE id = $1", [p1.id, p1.f]);
      await db().query("UPDATE oligo.post_process SET nmol = $2 WHERE sequence_id = $1", [p1.id, pyRound(8.16 * p1.f, 2)]);
      expect((await label(p1.id)).nmol).toBe(pyRound(8.16 * n1.f, 2));
      await db().query("UPDATE oligo.post_process SET nmol = $2 WHERE sequence_id = $1", [p1.id, pyRound(8.16 * p1.f, 2)]);
      expect((await label(p1.id)).nmol).toBe(pyRound(8.16 * n1.f, 2));
      expect((await seqs())[1].f).toBe(p2.f);
    } finally {
      await save(original.ext, "Trả lại giá trị gốc");
    }
  });
});
