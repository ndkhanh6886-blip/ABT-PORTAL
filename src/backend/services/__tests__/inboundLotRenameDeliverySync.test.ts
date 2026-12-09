import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { query } from "@/backend/db/db";

vi.mock("@/backend/services/authz", async () => {
  const actual = await vi.importActual<typeof import("@/backend/services/authz")>("@/backend/services/authz");
  return {
    ...actual,
    getAuthorizedUser: vi.fn(async () => ({
      id: 1,
      username: "admin_test",
      full_name: "Thủ Kho Kiểm Thử",
      role: "ADMIN",
      permissions: ["warehouse.view", "warehouse.inbound", "warehouse.edit_inbound", "warehouse.outbound"],
    })),
    isAdminUser: vi.fn(() => true),
    isAccountantUser: vi.fn(() => false),
    setAuditActor: vi.fn(),
  };
});

import { GET, POST } from "@/app/api/inventory/route";

const SUFFIX = `${Date.now().toString(36).toUpperCase()}`;
const SKU_HIST = `PRI-T250-${SUFFIX}`;
const SKU_AUTO = `PRI-T350-${SUFFIX}`;
const SKU_MULTI = `PRI-TMUL-${SUFFIX}`;
const createdSlipCodes: string[] = [];
const createdTxCodes: string[] = [];

beforeAll(async () => {
  await query(`DELETE FROM inventory_lots WHERE product_code = ANY($1::text[])`, [[SKU_HIST, SKU_AUTO, SKU_MULTI]]);
  await query(`DELETE FROM inventory_items WHERE product_code = ANY($1::text[])`, [[SKU_HIST, SKU_AUTO, SKU_MULTI]]);
});

afterAll(async () => {
  if (createdSlipCodes.length > 0) {
    await query(`DELETE FROM sales_delivery_slips WHERE slip_code = ANY($1::text[])`, [createdSlipCodes]);
  }
  if (createdTxCodes.length > 0) {
    await query(`DELETE FROM inventory_transactions WHERE transaction_code = ANY($1::text[])`, [createdTxCodes]);
  }
  await query(`DELETE FROM inventory_lots WHERE product_code = ANY($1::text[])`, [[SKU_HIST, SKU_AUTO, SKU_MULTI]]);
  await query(`DELETE FROM inventory_items WHERE product_code = ANY($1::text[])`, [[SKU_HIST, SKU_AUTO, SKU_MULTI]]);
  await query(`DELETE FROM products WHERE code = ANY($1::text[])`, [[SKU_HIST, SKU_AUTO, SKU_MULTI]]);
});

function makePostReq(action: string, body: Record<string, any>) {
  return new NextRequest(`http://localhost:3008/api/inventory?action=${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Inbound lot rename synchronization with Sales Delivery Slips (PGH)", () => {
  it("1. Historical split-brain state (PNK already renamed while PGH still holds old lot): lot_stock exposes new lot and saving edited PGH succeeds cleanly", async () => {
    const pnkCode = `PNK-HIST-${SUFFIX}`;
    const slipCode = `PX9912-${SUFFIX.slice(-4)}`;
    const pxkOrig = `PXK-${slipCode}`;
    const pnkEdit = `PNK-${slipCode}-E1001`;
    const pxkEdit = `PXK-${slipCode}-E1001`;
    createdSlipCodes.push(slipCode);
    createdTxCodes.push(pnkCode, pxkOrig, pnkEdit, pxkEdit);

    // Simulate exact post-bug state:
    // - PNK was already updated to new lot 0261200002 (qty 31)
    // - PX9912 still holds old lot OL2612-0001 (qty 31), and PXK-PX9912 recorded OUTBOUND of OL2612-0001 (qty 31)
    // - inventory_lots has 0261200002 with quantity_on_hand = 0; inventory_items has quantity_on_hand = 0
    await query(
      `INSERT INTO products (code, name, category, unit, standard_price, cost_price)
       VALUES ($1, 'Standard Primer 15-34 base', 'Oligo', 'Base', 4500, 4500)
       ON CONFLICT (code) DO NOTHING`,
      [SKU_HIST]
    );
    await query(
      `INSERT INTO inventory_items (product_code, product_name, quantity_on_hand, quantity_allocated, warehouse_location)
       VALUES ($1, 'Standard Primer 15-34 base', 0, 0, 'Kho Trung Tâm')`,
      [SKU_HIST]
    );
    await query(
      `INSERT INTO inventory_lots (product_code, lot_number, warehouse_location, quantity_on_hand, unit_cost)
       VALUES ($1, '0261200002', 'Kho Trung Tâm', 0, 4500)`,
      [SKU_HIST]
    );
    await query(
      `INSERT INTO inventory_transactions (transaction_code, transaction_type, reference_code, date, performed_by, warehouse_name, items, notes)
       VALUES ($1, 'INBOUND', 'PO26-TB-1201', '2026-12-08', 'Thủ kho', 'Kho Trung Tâm', $2::jsonb, 'Nhập kho PO')`,
      [pnkCode, JSON.stringify([{ product_code: SKU_HIST, product_name: "Standard Primer 15-34 base", quantity: 31, lot_number: "0261200002", unit: "Base" }])]
    );
    await query(
      `INSERT INTO sales_delivery_slips (slip_code, order_code, customer_name, delivery_date, status, items, extra_data)
       VALUES ($1, 'SO26-NT-1201', 'CÔNG TY CP CÔNG NGHỆ TBR', '2026-12-08', 'PENDING_DELIVERY', $2::jsonb, $3::jsonb)`,
      [
        slipCode,
        JSON.stringify([{ productCode: SKU_HIST, productName: "Standard Primer 15-34 base", quantity: 31, lotNo: "OL2612-0001", unit: "Base" }]),
        JSON.stringify({ deliveryStatus: "PENDING_DELIVERY" }),
      ]
    );
    await query(
      `INSERT INTO inventory_transactions (transaction_code, transaction_type, reference_code, date, performed_by, warehouse_name, items, notes)
       VALUES ($1, 'OUTBOUND', 'SO26-NT-1201', '2026-12-08', 'Thủ kho', 'Kho Trung Tâm', $2::jsonb, 'Xuất PGH')`,
      [pxkOrig, JSON.stringify([{ product_code: SKU_HIST, product_name: "Standard Primer 15-34 base", quantity: 31, lot_number: "OL2612-0001", unit: "Base" }])]
    );

    // 1) Opening SỬA PHIẾU GIAO HÀNG fetches lot_stock?edit_slip=<slipCode> -> MUST include 0261200002 with qty 31!
    const getRes = await GET(new NextRequest(`http://localhost:3008/api/inventory?action=lot_stock&edit_slip=${encodeURIComponent(slipCode)}`));
    expect(getRes.status).toBe(200);
    const lotData = await getRes.json();
    const skuLots = (lotData.lots || []).filter((l: any) => l.product_code === SKU_HIST);
    expect(skuLots).toHaveLength(1);
    expect(skuLots[0].lot_number).toBe("0261200002");
    expect(Number(skuLots[0].quantity_on_hand)).toBe(31);
    expect(Number(skuLots[0].available_quantity)).toBe(31);
    expect(skuLots[0].replaces_slip_lots).toEqual([{ old_lot: "OL2612-0001", qty: 31 }]);

    // 2) User selects 0261200002 on the slip and saves:
    //    Step 2a: slip items updated in sales_delivery_slips
    await query(
      `UPDATE sales_delivery_slips SET items = $1::jsonb WHERE slip_code = $2`,
      [JSON.stringify([{ productCode: SKU_HIST, productName: "Standard Primer 15-34 base", quantity: 31, lotNo: "0261200002", unit: "Base" }]), slipCode]
    );
    //    Step 2b: backIn returns 31 of old lot OL2612-0001 -> redirected onto 0261200002!
    const backInRes = await POST(
      makePostReq("inbound", {
        transaction_code: pnkEdit,
        reference_code: "SO26-NT-1201",
        date: "2026-12-08",
        performed_by: "Thủ kho",
        warehouse_name: "Kho Trung Tâm",
        notes: `Nhập lại kho do sửa giảm Phiếu giao hàng ${slipCode}`,
        items: [{ product_code: SKU_HIST, product_name: "Standard Primer 15-34 base", quantity: 31, lot_number: "OL2612-0001", unit: "Base" }],
      })
    );
    expect(backInRes.status).toBe(200);

    //    Step 2c: moreOut deducts 31 from new lot 0261200002 -> succeeds with 200 (no 409!)
    const moreOutRes = await POST(
      makePostReq("outbound", {
        transaction_code: pxkEdit,
        reference_code: "SO26-NT-1201",
        date: "2026-12-08",
        performed_by: "Thủ kho",
        warehouse_name: "Kho Trung Tâm",
        notes: `Xuất bổ sung do sửa Phiếu giao hàng ${slipCode}`,
        items: [{ product_code: SKU_HIST, product_name: "Standard Primer 15-34 base", quantity: 31, lot_number: "0261200002", unit: "Base" }],
      })
    );
    expect(moreOutRes.status).toBe(200);

    // 3) Verify final database balances: no phantom OL2612-0001 lot, 0261200002 = 0, aggregate = 0
    const finalLots = (await query(`SELECT lot_number, quantity_on_hand::float AS qty FROM inventory_lots WHERE product_code = $1`, [SKU_HIST])).rows;
    expect(finalLots.find((r: any) => r.lot_number === "OL2612-0001")).toBeUndefined();
    expect(finalLots.find((r: any) => r.lot_number === "0261200002")?.qty ?? 0).toBe(0);
    const finalAgg = (await query(`SELECT quantity_on_hand::float AS qty FROM inventory_items WHERE product_code = $1`, [SKU_HIST])).rows[0];
    expect(finalAgg.qty).toBe(0);
  });

  it("2. Future update_inbound automatically updates pending PGH & PXK when lot rename is unambiguous and splits multi-line lots without overwriting", async () => {
    const pnkAuto = `PNK-AUTO-${SUFFIX}`;
    const slipAuto = `PX9913-${SUFFIX.slice(-4)}`;
    const pxkAuto = `PXK-${slipAuto}`;
    const pnkMulti = `PNK-MUL-${SUFFIX}`;
    createdSlipCodes.push(slipAuto);
    createdTxCodes.push(pnkAuto, pxkAuto, pnkMulti);

    // Inbound 51 Base of SKU_AUTO with old lot OL2612-OLD
    const in1 = await POST(
      makePostReq("inbound", {
        transaction_code: pnkAuto,
        reference_code: "N/A",
        date: "2026-12-08",
        performed_by: "Thủ kho",
        warehouse_name: "Kho Trung Tâm",
        supplier_name: "Phòng Tổng hợp Oligo",
        items: [{ product_code: SKU_AUTO, product_name: "Long Primer 35-60 base", quantity: 51, lot_number: "OL2612-OLD", unit: "Base", storage_condition: "-20°C" }],
      })
    );
    expect(in1.status).toBe(200);

    // Create pending PGH + PXK consuming all 51 Base of OL2612-OLD
    await query(
      `INSERT INTO sales_delivery_slips (slip_code, order_code, customer_name, delivery_date, status, items, extra_data)
       VALUES ($1, 'SO26-AUTO-01', 'Khách Test', '2026-12-08', 'PENDING_DELIVERY', $2::jsonb, $3::jsonb)`,
      [
        slipAuto,
        JSON.stringify([{ productCode: SKU_AUTO, productName: "Long Primer 35-60 base", quantity: 51, lotNo: "OL2612-OLD", unit: "Base" }]),
        JSON.stringify({ deliveryStatus: "PENDING_DELIVERY" }),
      ]
    );
    const out1 = await POST(
      makePostReq("outbound", {
        transaction_code: pxkAuto,
        reference_code: "SO26-AUTO-01",
        date: "2026-12-08",
        performed_by: "Thủ kho",
        warehouse_name: "Kho Trung Tâm",
        notes: `Xuất kho tự động theo Phiếu giao hàng ${slipAuto}`,
        items: [{ product_code: SKU_AUTO, product_name: "Long Primer 35-60 base", quantity: 51, lot_number: "OL2612-OLD", unit: "Base" }],
      })
    );
    expect(out1.status).toBe(200);

    // Edit PNK changing OL2612-OLD -> 0261200001
    const upd1 = await POST(
      makePostReq("update_inbound", {
        transaction_code: pnkAuto,
        reference_code: "N/A",
        date: "2026-12-08",
        performed_by: "Thủ kho",
        warehouse_name: "Kho Trung Tâm",
        supplier_name: "Phòng Tổng hợp Oligo",
        items: [
          {
            _orig_product_code: SKU_AUTO,
            _orig_lot_number: "OL2612-OLD",
            _orig_qty: 51,
            product_code: SKU_AUTO,
            product_name: "Long Primer 35-60 base",
            quantity: 51,
            lot_number: "0261200001",
            unit: "Base",
            storage_condition: "-20°C",
          },
        ],
      })
    );
    expect(upd1.status).toBe(200);

    // Pending delivery slip and PXK are automatically synced to 0261200001!
    const updatedSlip = (await query(`SELECT items FROM sales_delivery_slips WHERE slip_code = $1`, [slipAuto])).rows[0];
    expect(updatedSlip.items[0].lotNo).toBe("0261200001");
    const updatedPxk = (await query(`SELECT items FROM inventory_transactions WHERE transaction_code = $1`, [pxkAuto])).rows[0];
    expect(updatedPxk.items[0].lot_number).toBe("0261200001");

    // Multi-line same-SKU split: 2 lines sharing OL-SHARED (20 + 19 = 39) -> split into 0261100001 (20) and 0261100002 (19)
    const inMulti = await POST(
      makePostReq("inbound", {
        transaction_code: pnkMulti,
        reference_code: "N/A",
        date: "2026-12-08",
        performed_by: "Thủ kho",
        warehouse_name: "Kho Trung Tâm",
        supplier_name: "Phòng Tổng hợp Oligo",
        items: [
          { product_code: SKU_MULTI, product_name: "Standard Primer", quantity: 20, lot_number: "OL-SHARED", unit: "Base", storage_condition: "-20°C" },
          { product_code: SKU_MULTI, product_name: "Standard Primer", quantity: 19, lot_number: "OL-SHARED", unit: "Base", storage_condition: "-20°C" },
        ],
      })
    );
    expect(inMulti.status).toBe(200);

    const updMulti = await POST(
      makePostReq("update_inbound", {
        transaction_code: pnkMulti,
        reference_code: "N/A",
        date: "2026-12-08",
        performed_by: "Thủ kho",
        warehouse_name: "Kho Trung Tâm",
        supplier_name: "Phòng Tổng hợp Oligo",
        items: [
          {
            _orig_product_code: SKU_MULTI,
            _orig_lot_number: "OL-SHARED",
            _orig_qty: 20,
            product_code: SKU_MULTI,
            product_name: "Standard Primer",
            quantity: 20,
            lot_number: "0261100001",
            unit: "Base",
            storage_condition: "-20°C",
          },
          {
            _orig_product_code: SKU_MULTI,
            _orig_lot_number: "OL-SHARED",
            _orig_qty: 19,
            product_code: SKU_MULTI,
            product_name: "Standard Primer",
            quantity: 19,
            lot_number: "0261100002",
            unit: "Base",
            storage_condition: "-20°C",
          },
        ],
      })
    );
    expect(updMulti.status).toBe(200);

    const multiLots = (
      await query(`SELECT lot_number, quantity_on_hand::float AS qty FROM inventory_lots WHERE product_code = $1 ORDER BY lot_number`, [SKU_MULTI])
    ).rows;
    expect(multiLots).toEqual([
      { lot_number: "0261100001", qty: 20 },
      { lot_number: "0261100002", qty: 19 },
    ]);
  });
});
