import crypto from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrgUnit, createUser, grant } from "../../__tests__/helpers";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import type { AuthzActor } from "../../core/authz";
import { handleKdEvent, inferOligoFormat } from "../kdEvents";
import { getOligoOrder, listOligoOrders, updateOligoOrderMeta } from "../../oligo/orders";
import { editSequence } from "../../oligo/sequences";
import { printLabels } from "../../oligo/fulfilment";
import { labelHtml } from "../../../frontend/factory/oligo/labels";
import "../../modules";

afterAll(closeFactoryPool);

let oligoDept: string;
let oligoStaff: AuthzActor;

beforeAll(async () => {
  oligoDept = await createOrgUnit("OLIGO");
  await getFactoryPool().query("UPDATE core.org_unit SET module_key = NULL WHERE module_key = 'OLIGO'");
  await getFactoryPool().query("UPDATE core.org_unit SET module_key = 'OLIGO' WHERE id = $1", [oligoDept]);
  oligoStaff = await createUser("KTV Oligo");
  await grant(oligoStaff, ["oligo.view", "oligo.order.manage"], oligoDept);
});

describe("Oligo format synchronization from KD Purchase Orders (PRE-01 vs Dung dịch)", () => {
  it("1. inferOligoFormat follows ABT 130-SKU catalog rules: PRI-* / PUR-* default to LIQUID unless PRE-01 is ordered; Dye Primers & Probes default to LYOPHILIZED", () => {
    expect(
      inferOligoFormat(
        ["PRI-02.50", "PUR-01"],
        "Standard Primer 15-34 base ([MatK-1RKIM-f] 5'-ACCCAGTCCATCTGGAAATCTT-3' | 50nmol | Loại muối (Desalt)) | Tinh sạch Cartridge",
        "ACCCAGTCCATCTGGAAATCTT"
      )
    ).toBe("LIQUID");

    expect(
      inferOligoFormat(
        ["PRI-02.50", "PUR-01", "PRE-01"],
        "Standard Primer 15-34 base ([MatK-1RKIM-f] 5'-ACCCAGTCCATCTGGAAATCTT-3' | 50nmol) | Đông khô mẫu",
        "ACCCAGTCCATCTGGAAATCTT"
      )
    ).toBe("LYOPHILIZED");

    // Shared PO-level PRE-01 without explicit text on primer line
    expect(
      inferOligoFormat(
        ["PRI-02.50", "PUR-01"],
        "Standard Primer 15-34 base ([MatK-1RKIM-f] 5'-ACCCAGTCCATCTGGAAATCTT-3' | 50nmol)",
        "ACCCAGTCCATCTGGAAATCTT",
        true
      )
    ).toBe("LYOPHILIZED");

    // Dye Primer, TaqMan Probe & any HPLC-purified sequence include lyophilization by default
    expect(inferOligoFormat(["FAM-Primer.100"], "FAM Primer 5' (100nmol)", "/FAM/ACCCAGTCCATCTGGAAATCTT")).toBe("LYOPHILIZED");
    expect(inferOligoFormat(["FAM.100"], "TaqMan Probe FAM-BHQ1 (100nmol)", "/FAM/ACCCAGTCCATCTGGAAATCTT/BHQ1/")).toBe("LYOPHILIZED");
    expect(inferOligoFormat(["PRI-05.50"], "Long Primer 35-120 base (50nmol | HPLC)", "A".repeat(76))).toBe("LYOPHILIZED");
    expect(inferOligoFormat(["PRI-02.50", "PUR-02"], "Standard Primer + Tinh sạch HPLC", "ACCCAGTCCATCTGGAAATCTT")).toBe("LYOPHILIZED");
    expect(inferOligoFormat(["PRI-02.50"], "Standard Primer", "ACCCAGTCCATCTGGAAATCTT", false, "HPLC")).toBe("LYOPHILIZED");

    // Vietnamese Unicode "Đông khô" in notes matches cleanly
    expect(
      inferOligoFormat(
        ["PRI-04.50"],
        "Tinh sạch: PAGE. Đóng gói: Đông khô (đi kèm TE để hoàn nguyên). Hiệu suất thu hồi đảm bảo: > 10%",
        "A".repeat(76)
      )
    ).toBe("LYOPHILIZED");

    // Biotin / NH2 without HPLC or PRE-01 defaults to LIQUID
    expect(inferOligoFormat(["PRI-02.100", "BIOTIN.100"], "Standard Primer + Biotin 5' (Cartridge)", "/BIOTIN/ACCCAGTCCATCTGGAAATCTT")).toBe("LIQUID");
  });

  it("2. KdPoIssued for PRI-02.50 + PUR-01 without PRE-01 creates LIQUID sequences, heals pre-post legacy sequences, and allows delivered format correction", async () => {
    const poCode = `PO26-TB-FMT-${Date.now().toString(36).toUpperCase()}`;
    await handleKdEvent({
      event_id: crypto.randomUUID(),
      event_type: "KdPoIssued",
      payload: {
        kd_po_id: Math.floor(Math.random() * 1_000_000) + 10_000,
        kd_po_code: poCode,
        factory_unit: "OLIGO",
        ship_mode: "TO_KD",
        lines: [
          {
            line_index: 0,
            product_code: "PRI-02.50",
            product_name: "Standard Primer 15-34 base ([MatK-1RKIM-f] 5'-ACCCAGTCCATCTGGAAATCTT-3' | 50nmol | Loại muối (Desalt))",
            unit: "Base",
            quantity: 22,
            unit_price: 4500,
          },
          {
            line_index: 1,
            product_code: "PUR-01",
            product_name: "Tinh sạch Cartridge ([MatK-1RKIM-f] 5'-ACCCAGTCCATCTGGAAATCTT-3' | 1 mẫu)",
            unit: "Mẫu",
            quantity: 1,
            unit_price: 30000,
          },
          {
            line_index: 2,
            product_code: "PRI-02.50",
            product_name: "Standard Primer 15-34 base ([MatK-3FKIM-r] 5'-CGTACAGTACTTTTGTGTTTA-3' | 50nmol | Loại muối (Desalt))",
            unit: "Base",
            quantity: 21,
            unit_price: 4500,
          },
          {
            line_index: 3,
            product_code: "PUR-01",
            product_name: "Tinh sạch Cartridge ([MatK-3FKIM-r] 5'-CGTACAGTACTTTTGTGTTTA-3' | 1 mẫu)",
            unit: "Mẫu",
            quantity: 1,
            unit_price: 30000,
          },
        ],
      },
    });

    const io = (await getFactoryPool().query("SELECT id FROM intake.internal_order WHERE kd_po_code = $1", [poCode])).rows[0];
    expect(io).toBeTruthy();
    const oo = (await getFactoryPool().query("SELECT id FROM oligo.oligo_order WHERE internal_order_id = $1", [io.id])).rows[0];
    expect(oo).toBeTruthy();

    const initialSeqs = (
      await getFactoryPool().query("SELECT id, name, scale_code, purification, format, status, version FROM oligo.oligo_sequence WHERE order_id = $1 ORDER BY line_no", [oo.id])
    ).rows;
    expect(initialSeqs).toHaveLength(2);
    expect(initialSeqs.map((s: any) => [s.name, s.purification, s.format])).toEqual([
      ["MatK-1RKIM-f", "OPC", "LIQUID"],
      ["MatK-3FKIM-r", "OPC", "LIQUID"],
    ]);

    // Simulate legacy bug state:
    // - Seq 0 still PENDING with wrong LYOPHILIZED -> getOligoOrder auto-heals to LIQUID
    // - Seq 1 already DELIVERED with wrong LYOPHILIZED -> getOligoOrder flags po_expected_format = LIQUID without silent overwrite,
    //   and editSequence allows switching format to LIQUID and syncing post_process!
    await getFactoryPool().query("UPDATE oligo.oligo_sequence SET format = 'LYOPHILIZED' WHERE id = $1", [initialSeqs[0].id]);
    await getFactoryPool().query("UPDATE oligo.oligo_sequence SET format = 'LYOPHILIZED', status = 'DELIVERED' WHERE id = $1", [initialSeqs[1].id]);
    await getFactoryPool().query(
      `INSERT INTO oligo.post_process (sequence_id, status, purification, format, cleavage_done, deprotection_done, purification_done, a260, stock_volume_ul, od_total, nmol, ug, tube_count, od_per_tube)
       VALUES ($1, 'SUBMITTED', 'OPC', 'LYOPHILIZED', true, true, true, 0.4, 500, 7.72, 38.3, 247.73, 1, 7.72)`,
      [initialSeqs[1].id]
    );

    const loaded = await withTransaction((tx) => getOligoOrder(tx, oligoStaff, oo.id));
    const s0 = loaded.sequences.find((x: any) => x.id === initialSeqs[0].id)!;
    const s1 = loaded.sequences.find((x: any) => x.id === initialSeqs[1].id)!;
    expect(s0.format).toBe("LIQUID");
    expect(s1.format).toBe("LYOPHILIZED");
    expect(s1.po_expected_format).toBe("LIQUID");

    // 1-click sync / editSequence updates DELIVERED sequence format to LIQUID and updates post_process
    await withTransaction((tx) =>
      editSequence(tx, oligoStaff, s1.id, {
        version: s1.version,
        format: "LIQUID",
        reason: "Đồng bộ định dạng Dung dịch theo PO Kinh doanh",
      })
    );

    const afterEdit = await withTransaction((tx) => getOligoOrder(tx, oligoStaff, oo.id));
    expect(afterEdit.sequences.find((x: any) => x.id === s1.id)!.format).toBe("LIQUID");
    const ppAfter = (
      await getFactoryPool().query("SELECT format, target_conc_um::float AS conc, resuspend_volume_ul::float AS vol FROM oligo.post_process WHERE sequence_id = $1", [s1.id])
    ).rows[0];
    expect(ppAfter).toEqual({ format: "LIQUID", conc: 100, vol: 383 });
  });

  it("3. HPLC sequences default & auto-heal back to LYOPHILIZED, tube label rounding matches COA (2-dec nmol & 1-dec Vol 100uM), and initial delivery schedule syncs with 0 reschedules", async () => {
    const poCode = `PO26-TB-HPLC-${Date.now().toString(36).toUpperCase()}`;
    const longSeq76 = "ACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGT";
    await handleKdEvent({
      event_id: crypto.randomUUID(),
      event_type: "KdPoIssued",
      payload: {
        kd_po_id: Math.floor(Math.random() * 1_000_000) + 20_000,
        kd_po_code: poCode,
        factory_unit: "OLIGO",
        ship_mode: "TO_KD",
        requested_date: "2099-12-11",
        lines: [
          {
            line_index: 0,
            product_code: "PRI-05.50",
            product_name: `Long Primer 35-120 base ([Oligo2] 5'-${longSeq76}-3' | 50nmol | HPLC)`,
            unit: "Base",
            quantity: 76,
            unit_price: 8250,
            notes: "Tinh sạch: HPLC. Đóng gói: Đông khô (đi kèm TE để hoàn nguyên). Hiệu suất thu hồi đảm bảo: > 10%",
          },
        ],
      },
    });

    const io = (await getFactoryPool().query("SELECT id FROM intake.internal_order WHERE kd_po_code = $1", [poCode])).rows[0];
    const oo = (await getFactoryPool().query("SELECT id FROM oligo.oligo_order WHERE internal_order_id = $1", [io.id])).rows[0];

    // 3a. HPLC sequence starts as LYOPHILIZED, and if accidentally flipped to LIQUID while PENDING (without manual format audit), auto-heals back to LYOPHILIZED
    const seqRow = (await getFactoryPool().query("SELECT id, purification, format, version FROM oligo.oligo_sequence WHERE order_id = $1", [oo.id])).rows[0];
    expect(seqRow.purification).toBe("HPLC");
    expect(seqRow.format).toBe("LYOPHILIZED");

    await getFactoryPool().query("UPDATE oligo.oligo_sequence SET format = 'LIQUID' WHERE id = $1", [seqRow.id]);
    const healedOrder = await withTransaction((tx) => getOligoOrder(tx, oligoStaff, oo.id));
    expect(healedOrder.sequences[0].format).toBe("LYOPHILIZED");

    // 3b. Delivery schedule: simulate system auto-accept having filled io.committed_date = requested_date without human date commitment
    await getFactoryPool().query(
      "UPDATE intake.internal_order SET status = 'ACCEPTED', committed_date = '2099-12-11', initial_committed_date = '2099-12-11' WHERE id = $1",
      [io.id]
    );
    const beforeCommit = await withTransaction((tx) => getOligoOrder(tx, oligoStaff, oo.id));
    expect(beforeCommit.is_initial_date_commitment).toBe(true);

    // Confirming delivery schedule for the first time does NOT require reason and keeps due_date_change_count = 0
    await withTransaction((tx) =>
      updateOligoOrderMeta(tx, oligoStaff, oo.id, {
        due_date: "2099-12-15",
      })
    );
    const afterCommit = await withTransaction((tx) => getOligoOrder(tx, oligoStaff, oo.id));
    expect(String(afterCommit.due_date).slice(0, 10)).toBe("2099-12-15");
    expect(afterCommit.due_date_change_count).toBe(0);
    expect(afterCommit.is_initial_date_commitment).toBe(false);
    const listRows = await withTransaction((tx) => listOligoOrders(tx, oligoStaff));
    const listed = listRows.find((r: any) => r.id === oo.id);
    expect(String(listed?.due_date).slice(0, 10)).toBe("2099-12-15");
    expect(listed?.due_date_change_count).toBe(0);

    // 3c. Tube label rounding matches COA: od = 6.74, nmol = 33.77 -> label shows nmol: 33.77 and Vol to 100 uM: 337.7 uL
    await getFactoryPool().query("UPDATE oligo.oligo_sequence SET status = 'COMPLETED' WHERE id = $1", [seqRow.id]);
    await getFactoryPool().query(
      `INSERT INTO oligo.post_process (sequence_id, status, purification, format, cleavage_done, deprotection_done, purification_done, a260, stock_volume_ul, od_total, nmol, ug, tube_count, od_per_tube)
       VALUES ($1, 'SUBMITTED', 'HPLC', 'LYOPHILIZED', true, true, true, 0.4, 500, 6.74, 33.77, 214.53, 1, 6.74)`,
      [seqRow.id]
    );
    const previewLabels = await withTransaction((tx) => printLabels(tx, oligoStaff, { sequence_ids: [seqRow.id], preview: true }));
    expect(previewLabels[0].od).toBe(6.74);
    expect(previewLabels[0].nmol).toBe(33.77);
    const html = labelHtml(previewLabels, false);
    expect(html).toContain("OD: 6.74 | nmol: 33.77");
    expect(html).toContain("Vol to 100 uM: 337.7 uL");
  });
});
