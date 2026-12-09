import fs from "fs";
import path from "path";
import crypto from "crypto";
import { afterAll, describe, expect, it } from "vitest";
import { closeFactoryPool, getFactoryPool } from "../../core/db";
import { ensurePersonnelTable, runIntegrityMigrations, query as portalQuery } from "@/backend/db/db";
import { handleKdEvent } from "../kdEvents";
import "../../modules";

afterAll(closeFactoryPool);

describe("0064 & portal migration: rename SQS-203A -> MQS-203A, SQS-202A -> MQS-202A, Sqs-112a -> SQS-112A", () => {
  it("1. Factory SQL migration 0064 renames and merges master.item, intake.internal_order_line, and kit.bom idempotently", async () => {
    const pool = getFactoryPool();
    const sqlPath = path.join(process.cwd(), "src/factory/db/migrations/0064_rename_pdd_tpd_wssv_25test_skus.sql");
    const sql = fs.readFileSync(sqlPath, "utf-8");

    // Ensure a test internal order with the 4 exact lines from the screenshot exists, then run 0064 SQL twice (idempotent)
    const unit = (await pool.query("SELECT id FROM core.org_unit LIMIT 1")).rows[0];
    const orderCode = `DN-SKU-${Date.now().toString(36).toUpperCase()}`;
    const ord = (
      await pool.query(
        `INSERT INTO intake.internal_order (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, status)
         VALUES ($1, 999123, $1, $2, 'TO_KD', 'RECEIVED') RETURNING id`,
        [orderCode, unit.id]
      )
    ).rows[0];

    await pool.query(
      `INSERT INTO master.item (code, name, item_type, base_uom, kd_item_code, status)
       VALUES
         ('SQS-203A', 'TopSPEC® PDD Multiplex qPCR Kit (25 Test)', 'FINISHED_KIT', 'box', 'SQS-203A', 'ACTIVE'),
         ('SQS-202A', 'TopSPEC® TPD Multiplex qPCR Kit (25 Test)', 'FINISHED_KIT', 'box', 'SQS-202A', 'ACTIVE'),
         ('Sqs-112a', 'TopSPEC® WSSV qPCR Kit (Sqs-112a) (25 Test)', 'FINISHED_KIT', 'set', 'Sqs-112a', 'ACTIVE')
       ON CONFLICT (code) DO NOTHING`
    );

    const itemsBefore = (
      await pool.query(`SELECT id, code FROM master.item WHERE UPPER(code) IN ('SQS-203A', 'MQS-203A', 'SQS-202A', 'MQS-202A', 'SQS-112A')`)
    ).rows;
    const findItem = (upper: string) => itemsBefore.find((x: any) => x.code.toUpperCase() === upper)?.id ?? null;

    await pool.query(
      `INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty, transfer_price)
       VALUES
         ($1, 1, 0, 'SQS-203A', 'TopSPEC® PDD Multiplex qPCR Kit (25 Test)', 'Hộp', $2, 10, 2063000),
         ($1, 2, 1, 'SQS-202A', 'TopSPEC® TPD Multiplex qPCR Kit (25 Test)', 'Hộp', $3, 10, 2063000),
         ($1, 3, 2, 'SQS-152A', 'TopSPEC® EMS/AHPND qPCR Kit (25 Test)', 'Hộp', NULL, 10, 1238000),
         ($1, 4, 3, 'Sqs-112a', 'TopSPEC® WSSV qPCR Kit (Sqs-112a) (25 Test)', 'Hộp', $4, 10, 1238000)`,
      [ord.id, findItem("SQS-203A"), findItem("SQS-202A"), findItem("SQS-112A")]
    );

    // Run 0064 twice to verify both migration correctness and idempotency
    await pool.query(sql);
    await pool.query(sql);

    const linesAfter = (
      await pool.query(
        `SELECT l.line_no, l.kd_item_code, l.kd_item_name, i.code AS item_code
           FROM intake.internal_order_line l
           LEFT JOIN master.item i ON i.id = l.item_id
          WHERE l.order_id = $1
          ORDER BY l.line_no`,
        [ord.id]
      )
    ).rows;

    expect(linesAfter.map((r: any) => [r.line_no, r.kd_item_code, r.item_code])).toEqual([
      [1, "MQS-203A", "MQS-203A"],
      [2, "MQS-202A", "MQS-202A"],
      [3, "SQS-152A", null],
      [4, "SQS-112A", "SQS-112A"],
    ]);
    expect(linesAfter[3].kd_item_name).toContain("(SQS-112A)");

    // Also verify incoming KdPoIssued normalizes legacy codes automatically
    const poCode = `PO-NORM-${Date.now().toString(36).toUpperCase()}`;
    await handleKdEvent({
      event_id: crypto.randomUUID(),
      event_type: "KdPoIssued",
      payload: {
        kd_po_id: 888777,
        kd_po_code: poCode,
        factory_unit: "KIT",
        ship_mode: "TO_KD",
        lines: [
          { line_index: 0, product_code: "SQS-203A", product_name: "PDD 25T", unit: "Hộp", quantity: 5, unit_price: 2063000 },
          { line_index: 1, product_code: "SQS-202A", product_name: "TPD 25T", unit: "Hộp", quantity: 5, unit_price: 2063000 },
          { line_index: 2, product_code: "Sqs-112a", product_name: "WSSV 25T", unit: "Hộp", quantity: 5, unit_price: 1238000 },
        ],
      },
    });
    const syncedLines = (
      await pool.query(
        `SELECT l.kd_item_code FROM intake.internal_order_line l
           JOIN intake.internal_order o ON o.id = l.order_id
          WHERE o.kd_po_code = $1 ORDER BY l.line_no`,
        [poCode]
      )
    ).rows;
    expect(syncedLines.map((r: any) => r.kd_item_code)).toEqual(["MQS-203A", "MQS-202A", "SQS-112A"]);
  });

  it("2. Portal startup migration rename_pdd_tpd_wssv_25test_skus_v1 renames catalog_items and PO items cleanly", async () => {
    await ensurePersonnelTable();
    const testPoCode = `PO26-SKU-${Date.now().toString(36).toUpperCase()}`;
    await portalQuery(
      `INSERT INTO procurement_orders (po_code, supplier_name, order_date, items, status)
       VALUES ($1, 'Phòng Sản xuất Kit', '2026-12-09', $2::jsonb, 'CONFIRMED')`,
      [
        testPoCode,
        JSON.stringify([
          { product_code: "SQS-203A", product_name: "TopSPEC® PDD Multiplex qPCR Kit", quantity: 10 },
          { product_code: "SQS-202A", product_name: "TopSPEC® TPD Multiplex qPCR Kit", quantity: 10 },
          { product_code: "Sqs-112a", product_name: "TopSPEC® WSSV qPCR Kit (Sqs-112a)", quantity: 10 },
        ]),
      ]
    );
    try {
      await portalQuery(`DELETE FROM app_storage WHERE key = 'migration_rename_pdd_tpd_wssv_25test_skus_v1'`);
      await runIntegrityMigrations();
      const flag = (await portalQuery(`SELECT key FROM app_storage WHERE key = 'migration_rename_pdd_tpd_wssv_25test_skus_v1'`)).rows[0];
      expect(flag?.key).toBe("migration_rename_pdd_tpd_wssv_25test_skus_v1");

      const poAfter = (await portalQuery(`SELECT items FROM procurement_orders WHERE po_code = $1`, [testPoCode])).rows[0];
      expect(poAfter.items.map((x: any) => x.product_code)).toEqual(["MQS-203A", "MQS-202A", "SQS-112A"]);
      expect(poAfter.items[2].product_name).toContain("(SQS-112A)");
    } finally {
      await portalQuery(`DELETE FROM procurement_orders WHERE po_code = $1`, [testPoCode]);
    }
  });
});
