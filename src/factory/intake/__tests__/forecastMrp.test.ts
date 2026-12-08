import { afterAll, describe, expect, it } from "vitest";
import { createUser, grant } from "../../__tests__/helpers";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../../core/db";
import { makeItem, makeSite, stockedLot } from "../../inv/__tests__/fixtures";
import { addBomLine, createBom, updateBomHeader } from "../../kit/bomRouting";
import { kitBomLineRequirement } from "../forecastMrpCalc";
import { classifyKdItemDomain, getInternalOrderForecastMrp } from "../orderDispatchOps";
import "../../modules";

afterAll(closeFactoryPool);

describe("kitBomLineRequirement — nổ định mức 1 dòng BOM", () => {
  it("quy đổi đơn vị KD, chia lô chuẩn và cộng hao hụt %", () => {
    // 10 Chai × 500 mL/Chai = 5000 mL; định mức 42 g / lô 1000 mL; hao hụt 5%
    expect(kitBomLineRequirement({ forecastQty: 10, kdUnitFactor: 500, bomBaseQty: 1000, qtyPerBase: 42, scrapPct: 5 })).toBeCloseTo(220.5, 6);
    // không khai lô chuẩn / hệ số → coi là 1
    expect(kitBomLineRequirement({ forecastQty: 3, kdUnitFactor: null, bomBaseQty: null, qtyPerBase: 2, scrapPct: null })).toBe(6);
    // giá trị chuỗi từ pg (numeric) vẫn tính đúng
    expect(kitBomLineRequirement({ forecastQty: 4, kdUnitFactor: "1", bomBaseQty: "0.5", qtyPerBase: "1.5", scrapPct: "0" })).toBe(12);
  });

  it("định mức thiếu / ≤ 0 hoặc SL không hợp lệ → 0 (không tự gán 1)", () => {
    expect(kitBomLineRequirement({ forecastQty: 10, qtyPerBase: null })).toBe(0);
    expect(kitBomLineRequirement({ forecastQty: 10, qtyPerBase: 0 })).toBe(0);
    expect(kitBomLineRequirement({ forecastQty: 0, qtyPerBase: 5 })).toBe(0);
    expect(kitBomLineRequirement({ forecastQty: Number.NaN, qtyPerBase: 5 })).toBe(0);
  });
});

describe("getInternalOrderForecastMrp — Forecast KIT", () => {
  it("nổ BOM toàn bộ phiếu: gộp NVL dùng chung, đối chiếu tồn, mã chưa có BOM liệt kê riêng (không lỗi 500)", async () => {
    const site = await makeSite();
    const pool = getFactoryPool();
    await pool.query("UPDATE core.org_unit SET module_key = NULL WHERE module_key = 'KIT'");
    await pool.query("UPDATE core.org_unit SET module_key = 'KIT' WHERE id = $1", [site.dept]);
    const user = await createUser("Trưởng SX Kit forecast");
    await grant(user, ["intake.order.view", "kit.view", "kit.bom.manage"], site.dept);
    const sfx = Date.now().toString(36).slice(-5).toUpperCase();

    const pbs = await makeItem(site, { code: `DD-T1-${sfx}`, name: "PBS Buffer 10X", item_type: "SEMI_FINISHED", base_uom: "mL", kd_unit: "Chai", kd_unit_factor: 500 });
    const tbe = await makeItem(site, { code: `DD-T2-${sfx}`, name: "TBE Buffer 10X", item_type: "SEMI_FINISHED", base_uom: "mL", kd_unit: "Chai", kd_unit_factor: 500 });
    const noBom = await makeItem(site, { code: `DD-T3-${sfx}`, name: "CTAB Solution", item_type: "SEMI_FINISHED", base_uom: "mL" });
    const salt = await makeItem(site, { code: `RN-T-${sfx}`, name: "NaCl", item_type: "RAW_MATERIAL", base_uom: "g" });
    const water = await makeItem(site, { code: `LN-T-${sfx}`, name: "Nước Ultrapure", item_type: "RAW_MATERIAL", base_uom: "mL" });
    await stockedLot(site, salt.id, 100, "2030-12-31", { uom: "g" });

    await withTransaction(async (tx) => {
      for (const [prod, saltQty] of [
        [pbs, 80],
        [tbe, 20],
      ] as const) {
        const b = await createBom(tx, user, {
          org_unit_id: site.dept,
          product_item_id: prod.id,
          name: `BOM ${prod.code}`,
          bom_type: "semi_finished",
          bom_category: "Tách chiết / Khác",
          qc_retention_qty: 0,
        });
        await updateBomHeader(tx, user, b.id, { bom_type: "semi_finished", base_qty: 1000 });
        await addBomLine(tx, user, { bom_id: b.id, component_item_id: salt.id, qty_per_base: saltQty, uom: "g", box_no: 1, scrap_pct: 0 });
        await addBomLine(tx, user, { bom_id: b.id, component_item_id: water.id, qty_per_base: 1000, uom: "mL", box_no: 1, scrap_pct: 10 });
      }
    });

    const order = (
      await pool.query(
        `INSERT INTO intake.internal_order (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, notes)
         VALUES ($1, 0, $2, $3, 'TO_KD', '[FORECAST QUÝ] test') RETURNING id`,
        [`DNB-FC-${sfx}`, `FC-TEST-${sfx}-KIT`, site.dept]
      )
    ).rows[0];
    const lines = [
      [pbs, 4],
      [tbe, 2],
      [noBom, 3],
      [null, 1],
    ] as const;
    let i = 0;
    for (const [it, qty] of lines) {
      await pool.query(
        `INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty)
         VALUES ($1, $2, $3, $4, $5, 'Chai', $6, $7)`,
        [order.id, i + 1, i, it?.code ?? `DD-KHONG-KHOP-${sfx}`, it?.name ?? "Mã KD lạ", it?.id ?? null, qty]
      );
      i++;
    }

    const mrp = await withTransaction((tx) => getInternalOrderForecastMrp(tx, user, order.id));

    // PBS: 4 Chai × 500 = 2000 mL → 2 lô; TBE: 2 Chai × 500 = 1000 mL → 1 lô
    const saltLine = mrp.components.find((c) => c.component_item_id === salt.id)!;
    expect(saltLine.gross_required_qty).toBeCloseTo(2 * 80 + 1 * 20, 4);
    expect(saltLine.used_by_products).toHaveLength(2);
    expect(saltLine.total_available_qty).toBeCloseTo(100, 4);
    expect(saltLine.net_shortage_qty).toBeCloseTo(80, 4);
    const waterLine = mrp.components.find((c) => c.component_item_id === water.id)!;
    expect(waterLine.gross_required_qty).toBeCloseTo(3000 * 1.1, 4);
    expect(mrp.components).toHaveLength(2);

    expect(mrp.product_line_count).toBe(4);
    expect(mrp.products_without_bom.map((p) => [p.product_code, p.reason])).toEqual([
      [noBom.code.toUpperCase(), "NO_BOM"],
      [`DD-KHONG-KHOP-${sfx}`, "NO_ITEM"],
    ]);
  });

  it("khớp BOM theo parent_item_code / mã biến thể con (HI-007.A-B32), không cộng trùng vật tư mã phụ và nổ BTP đa cấp xuống NVL gốc", async () => {
    const site = await makeSite();
    const pool = getFactoryPool();
    await pool.query("UPDATE core.org_unit SET module_key = NULL WHERE module_key = 'KIT'");
    await pool.query("UPDATE core.org_unit SET module_key = 'KIT' WHERE id = $1", [site.dept]);
    const user = await createUser("Trưởng SX Kit forecast variant");
    await grant(user, ["intake.order.view", "kit.view", "kit.bom.manage"], site.dept);
    const sfx = Date.now().toString(36).slice(-4).toUpperCase();

    // Mã thương mại trên Forecast (không gắn trực tiếp BOM) vs mã biến thể con mang BOM
    const parentKit = await makeItem(site, { code: "HI-007.A", name: "TopPURE Maga Extraction Kit", item_type: "FINISHED_KIT", base_uom: "Hộp" }).catch(
      async () => (await pool.query("SELECT * FROM master.item WHERE upper(code) = 'HI-007.A' LIMIT 1")).rows[0]
    );
    const variantKit = await makeItem(site, { code: "HI-007.A-B32", name: "TopPURE Maga Extraction Kit (B32)", item_type: "FINISHED_KIT", base_uom: "Hộp" }).catch(
      async () => (await pool.query("SELECT * FROM master.item WHERE upper(code) = 'HI-007.A-B32' LIMIT 1")).rows[0]
    );
    const hgt32 = await makeItem(site, { code: `HGT32-${sfx}`, name: "Hộp giấy tách chiết 32", item_type: "CONSUMABLE", base_uom: "cái" });
    const btpLysis = await makeItem(site, { code: `ST-LYS-${sfx}`, name: "Lysis Buffer BTP", item_type: "SEMI_FINISHED", base_uom: "mL" });
    const tris = await makeItem(site, { code: `RN-TRIS-${sfx}`, name: "Tris base", item_type: "RAW_MATERIAL", base_uom: "g" });

    // Xóa BOM cũ của HI-007.A / HI-007.A-B32 nếu DB test có sẵn
    await pool.query("UPDATE kit.bom SET status = 'OBSOLETE' WHERE product_item_id IN ($1, $2)", [parentKit.id, variantKit.id]);

    await withTransaction(async (tx) => {
      const btpBom = await createBom(tx, user, {
        org_unit_id: site.dept,
        product_item_id: btpLysis.id,
        name: `BOM ${btpLysis.code}`,
        bom_type: "semi_finished",
        bom_category: "Tách chiết / Khác",
        qc_retention_qty: 0,
      });
      await updateBomHeader(tx, user, btpBom.id, { bom_type: "semi_finished", base_qty: 1000 });
      await addBomLine(tx, user, { bom_id: btpBom.id, component_item_id: tris.id, qty_per_base: 50, uom: "g", box_no: 1, scrap_pct: 0 });

      const kitBom = await createBom(tx, user, {
        org_unit_id: site.dept,
        product_item_id: variantKit.id,
        parent_item_code: "HI-007.A",
        name: "BOM HI-007.A-B32",
        bom_type: "finished_good",
        bom_category: "Tách chiết / Khác",
        qc_retention_qty: 0,
      });
      await addBomLine(tx, user, {
        bom_id: kitBom.id,
        component_item_id: hgt32.id,
        qty_per_base: 1,
        uom: "cái",
        box_no: 1,
        component_role: "PACKAGING",
        scrap_pct: 0,
      });
      // BTP pha dùng ngay (is_stocked = false) vẫn phải được phân rã xuống Tris gốc
      await addBomLine(tx, user, {
        bom_id: kitBom.id,
        component_item_id: btpLysis.id,
        qty_per_base: 20,
        uom: "mL",
        box_no: 1,
        is_stocked: false,
        scrap_pct: 0,
      });
    });

    const order = (
      await pool.query(
        `INSERT INTO intake.internal_order (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, notes)
         VALUES ($1, 0, $2, $3, 'TO_KD', '[FORECAST QUÝ] variant test') RETURNING id`,
        [`DNB-FCV-${sfx}`, `FC-VAR-${sfx}-KIT`, site.dept]
      )
    ).rows[0];
    await pool.query(
      `INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty, accessory_set)
       VALUES ($1, 1, 0, 'HI-007.A', 'TopPURE Maga Extraction Kit', 'Hộp', $2, 10, 'HI.A:B32')`,
      [order.id, parentKit.id]
    );

    const mrp = await withTransaction((tx) => getInternalOrderForecastMrp(tx, user, order.id));
    expect(mrp.products_without_bom).toHaveLength(0);

    const boxLine = mrp.components.find((c) => c.component_item_id === hgt32.id)!;
    expect(boxLine).toBeTruthy();
    expect(boxLine.gross_required_qty).toBe(10);
    expect(boxLine.source_type).toBe("PACKAGING");

    // BTP Lysis không nằm trong bảng MRP; thay vào đó là Tris gốc: 10 bộ × (20 mL / 1000 mL) × 50 g = 10 g
    expect(mrp.components.find((c) => c.component_item_id === btpLysis.id)).toBeUndefined();
    const trisLine = mrp.components.find((c) => c.component_item_id === tris.id)!;
    expect(trisLine).toBeTruthy();
    expect(trisLine.gross_required_qty).toBeCloseTo(10, 4);
  });

  it("phân loại đúng mã Kit chứa từ khóa Centrifuge / Primer / Probe / OligoX và nổ đủ BOM đa biến thể + vật tư cấp kèm (LK, TSBIA)", async () => {
    expect(classifyKdItemDomain("LBC-013", "ABT® Cervical Cytology Centrifuge I Kit", "Kit test", "25 test/hộp")).toBe("KIT");
    expect(classifyKdItemDomain("PIP-01", "ABT® WSSV Primer Pack", "Giải pháp tự pha", "")).toBe("KIT");
    expect(classifyKdItemDomain("POP-01", "ABT® WSSV Probe Pack", "Giải pháp tự pha", "")).toBe("KIT");
    expect(classifyKdItemDomain("OL-001", "OligoX® ASFV Premix qPCR Kit", "Giải pháp tự pha", "")).toBe("KIT");
    expect(classifyKdItemDomain("PRI-02.50", "Standard Primer 15-34 base", "Oligo", "")).toBe("OLIGO");
    expect(classifyKdItemDomain("IMS-24", "Máy nhuộm lam kính tự động", "Thiết bị", "")).toBe("DEVICE");

    const site = await makeSite();
    const pool = getFactoryPool();
    await pool.query("UPDATE core.org_unit SET module_key = NULL WHERE module_key IN ('KIT', 'DEVICE')");
    await pool.query("UPDATE core.org_unit SET module_key = 'KIT' WHERE id = $1", [site.dept]);
    const devDept = (
      await pool.query(
        "INSERT INTO core.org_unit (code, name, unit_type, module_key, status) VALUES ($1, 'Phòng Thiết bị test', 'DEPARTMENT', 'DEVICE', 'ACTIVE') RETURNING id",
        [`DEV-FC-${Date.now().toString(36).slice(-4).toUpperCase()}`]
      )
    ).rows[0].id;

    const user = await createUser("Trưởng SX Kit multi-variant");
    await grant(user, ["intake.order.view", "kit.view", "kit.bom.manage"], site.dept);
    const sfx = Date.now().toString(36).slice(-4).toUpperCase();

    // 1. HI-002.A có 2 BOM biến thể đang hiệu lực (-B dùng DPA và -B32 dùng 32 TSBIA), Forecast không chỉ định lẻ mã phụ
    const hi002a = await makeItem(site, { code: "HI-002.A", name: "TopPURE Maga Serum DNA Kit", item_type: "FINISHED_KIT", base_uom: "Hộp" }).catch(
      async () => (await pool.query("SELECT * FROM master.item WHERE upper(code) = 'HI-002.A' LIMIT 1")).rows[0]
    );
    const hi002aB = await makeItem(site, { code: "HI-002.A-B", name: "TopPURE Maga Serum DNA Kit (B)", item_type: "FINISHED_KIT", base_uom: "Hộp" }).catch(
      async () => (await pool.query("SELECT * FROM master.item WHERE upper(code) = 'HI-002.A-B' LIMIT 1")).rows[0]
    );
    const hi002aB32 = await makeItem(site, { code: "HI-002.A-B32", name: "TopPURE Maga Serum DNA Kit (B32)", item_type: "FINISHED_KIT", base_uom: "Hộp" }).catch(
      async () => (await pool.query("SELECT * FROM master.item WHERE upper(code) = 'HI-002.A-B32' LIMIT 1")).rows[0]
    );
    await pool.query("UPDATE kit.bom SET status = 'OBSOLETE' WHERE product_item_id IN ($1, $2, $3)", [hi002a.id, hi002aB.id, hi002aB32.id]);

    const box32 = await makeItem(site, { code: `HGT32-MV-${sfx}`, name: "Hộp giấy 32", item_type: "CONSUMABLE", base_uom: "cái" });
    const dpa = await makeItem(site, { code: "DPA", name: "Deep Plate 96 ABT", item_type: "CONSUMABLE", base_uom: "pcs" }).catch(
      async () => (await pool.query("SELECT * FROM master.item WHERE upper(code) = 'DPA' LIMIT 1")).rows[0]
    );
    const tsbia = await makeItem(site, { code: "TSBIA", name: "Tube strip Bioer 6", item_type: "CONSUMABLE", base_uom: "pcs" }).catch(
      async () => (await pool.query("SELECT * FROM master.item WHERE upper(code) = 'TSBIA' LIMIT 1")).rows[0]
    );

    // 2. LK (Lam kính) đánh dấu is_stocked=false / is_bundled=true trong BOM LBC-013 (bị tách nhầm sang -DEVICE) & DD-103 (khớp cho LBC-012)
    const lk = await makeItem(site, { code: `LK-${sfx}`, name: "Lam kính", item_type: "CONSUMABLE", base_uom: "cái" });
    const dd103 = await makeItem(site, { code: "DD-103", name: "ABT Cervical Cytology Kit", item_type: "FINISHED_KIT", base_uom: "Hộp" }).catch(
      async () => (await pool.query("SELECT * FROM master.item WHERE upper(code) = 'DD-103' LIMIT 1")).rows[0]
    );
    const lbc012 = await makeItem(site, { code: "LBC-012", name: "ABT Cervical Cytology Kit (LBC)", item_type: "FINISHED_KIT", base_uom: "Hộp" }).catch(
      async () => (await pool.query("SELECT * FROM master.item WHERE upper(code) = 'LBC-012' LIMIT 1")).rows[0]
    );
    const lbc013 = await makeItem(site, { code: "LBC-013", name: "ABT Cervical Cytology Centrifuge I Kit", item_type: "DEVICE", base_uom: "Hộp" }).catch(
      async () => (await pool.query("SELECT * FROM master.item WHERE upper(code) = 'LBC-013' LIMIT 1")).rows[0]
    );
    await pool.query("UPDATE kit.bom SET status = 'OBSOLETE' WHERE product_item_id IN ($1, $2, $3)", [dd103.id, lbc012.id, lbc013.id]);

    await withTransaction(async (tx) => {
      const bomB = await createBom(tx, user, {
        org_unit_id: site.dept,
        product_item_id: hi002aB.id,
        parent_item_code: "HI-002.A",
        name: "BOM HI-002.A-B",
        bom_type: "finished_good",
        bom_category: "Tách chiết / Khác",
        qc_retention_qty: 0,
      });
      await addBomLine(tx, user, { bom_id: bomB.id, component_item_id: box32.id, qty_per_base: 1, uom: "cái", box_no: 1, component_role: "PACKAGING" });
      await addBomLine(tx, user, { bom_id: bomB.id, component_item_id: dpa.id, qty_per_base: 2, uom: dpa.base_uom, box_no: 1, component_role: "PACKAGING" });

      const bomB32 = await createBom(tx, user, {
        org_unit_id: site.dept,
        product_item_id: hi002aB32.id,
        parent_item_code: "HI-002.A",
        name: "BOM HI-002.A-B32",
        bom_type: "finished_good",
        bom_category: "Tách chiết / Khác",
        qc_retention_qty: 0,
      });
      await addBomLine(tx, user, { bom_id: bomB32.id, component_item_id: box32.id, qty_per_base: 1, uom: "cái", box_no: 1, component_role: "PACKAGING" });
      await addBomLine(tx, user, {
        bom_id: bomB32.id,
        component_item_id: tsbia.id,
        qty_per_base: 32,
        uom: tsbia.base_uom,
        box_no: 1,
        component_role: "PACKAGING",
        is_stocked: false,
      });

      const bomDd103 = await createBom(tx, user, {
        org_unit_id: site.dept,
        product_item_id: dd103.id,
        name: "BOM DD-103",
        bom_type: "finished_good",
        bom_category: "Tách chiết / Khác",
        qc_retention_qty: 0,
      });
      await addBomLine(tx, user, { bom_id: bomDd103.id, component_item_id: lk.id, qty_per_base: 25, uom: "cái", box_no: 1, component_role: "PACKAGING", is_bundled: true });

      const bomLbc013 = await createBom(tx, user, {
        org_unit_id: site.dept,
        product_item_id: lbc013.id,
        name: "BOM LBC-013",
        bom_type: "finished_good",
        bom_category: "Tách chiết / Khác",
        qc_retention_qty: 0,
      });
      await addBomLine(tx, user, { bom_id: bomLbc013.id, component_item_id: lk.id, qty_per_base: 25, uom: "cái", box_no: 1, component_role: "PACKAGING", is_stocked: false });
    });

    const baseFcCode = `FC-MV-${sfx}`;
    const kitFcOrder = (
      await pool.query(
        `INSERT INTO intake.internal_order (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, notes)
         VALUES ($1, 0, $2, $3, 'TO_KD', '[FORECAST QUÝ] multi-variant') RETURNING id`,
        [`DNB-K-${sfx}`, `${baseFcCode}-KIT`, site.dept]
      )
    ).rows[0];
    const devFcOrder = (
      await pool.query(
        `INSERT INTO intake.internal_order (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, notes)
         VALUES ($1, 0, $2, $3, 'TO_KD', '[FORECAST QUÝ] device sibling') RETURNING id`,
        [`DNB-D-${sfx}`, `${baseFcCode}-DEVICE`, devDept]
      )
    ).rows[0];

    await pool.query(
      `INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty)
       VALUES ($1, 1, 0, 'HI-002.A', 'TopPURE Maga Serum DNA Kit', 'Hộp', $2, 20),
              ($1, 2, 1, 'LBC-012', 'ABT Cervical Cytology Kit', 'Hộp', $3, 10)`,
      [kitFcOrder.id, hi002a.id, lbc012.id]
    );
    // Giả lập dòng LBC-013 từng bị tách nhầm sang phiếu -DEVICE trước đó
    await pool.query(
      `INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty)
       VALUES ($1, 1, 0, 'LBC-013', 'ABT Cervical Cytology Centrifuge I Kit', 'Hộp', $2, 4)`,
      [devFcOrder.id, lbc013.id]
    );

    const mrp = await withTransaction((tx) => getInternalOrderForecastMrp(tx, user, kitFcOrder.id));
    expect(mrp.products_without_bom).toHaveLength(0);
    expect(mrp.product_line_count).toBe(3);

    // Hộp giấy dùng chung cho cả 2 biến thể: 20 * 0.5 * 1 + 20 * 0.5 * 1 = đúng 20 cái (không nhân đôi)
    const boxComp = mrp.components.find((c) => c.component_code === box32.code)!;
    expect(boxComp.gross_required_qty).toBeCloseTo(20, 4);

    // Cả DPA lẫn TSBIA đều được nổ từ HI-002.A (mỗi biến thể 50% = 10 bộ -> 20 DPA và 320 TSBIA)
    const tsbiaComp = mrp.components.find((c) => c.component_code.toUpperCase() === "TSBIA")!;
    expect(tsbiaComp).toBeTruthy();
    expect(tsbiaComp.used_by_products).toContain("HI-002.A (×20)");
    expect(tsbiaComp.gross_required_qty).toBeCloseTo(10 * 32, 4);

    // Lam kính (LK) nổ đủ từ cả LBC-012 (qua BOM tương đương DD-103: 10×25=250) và LBC-013 (thu hồi từ -DEVICE: 4×25=100) = 350 cái
    const lkComp = mrp.components.find((c) => c.component_code === lk.code)!;
    expect(lkComp).toBeTruthy();
    expect(lkComp.used_by_products).toEqual(expect.arrayContaining(["LBC-012 (×10)", "LBC-013 (×4)"]));
    expect(lkComp.gross_required_qty).toBeCloseTo(350, 4);
  });
});
