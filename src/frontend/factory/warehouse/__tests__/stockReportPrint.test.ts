import { describe, expect, it } from "vitest";
import { buildLinesPrintHtml, buildSummaryPrintHtml, periodLabel, summarySheet } from "../stockReportPrint";

const whs = [
  {
    code: "KHO-KIT",
    name: "Kho SX Kit",
    rows: [
      { item_code: "SQH-001", item_name: "ABT DNA <Kit>", uom: "bộ", lot_code: "L1", opening: 10, qty_in: 5, qty_out: 3, closing: 12 },
      { item_code: "371000", item_name: "Đầu tip", uom: "hộp", lot_code: null, opening: 0, qty_in: 0, qty_out: 10, closing: -10 },
    ],
  },
];

describe("stock report print", () => {
  it("labels a whole month as THÁNG, other ranges by dates", () => {
    expect(periodLabel("2026-11-01", "2026-11-30")).toBe("THÁNG 11/2026");
    expect(periodLabel("2026-11-05", "2026-11-30")).toBe("TỪ 05/11/2026 ĐẾN 30/11/2026");
  });
  it("summary: totals per warehouse, escaped names, negative closing flagged", () => {
    const html = buildSummaryPrintHtml(whs, "2026-11-01", "2026-11-30", false);
    expect(html).toContain("TỔNG HỢP NHẬP – XUẤT – TỒN KHO");
    expect(html).toContain("ABT DNA &lt;Kit&gt;");
    expect(html).toContain("Cộng kho KHO-KIT");
    expect(html).toContain('class="r neg"');
    expect(summarySheet(whs, "2026-11-01", "2026-11-30", true).at(-1)).toEqual(["Cộng KHO-KIT", null, null, null, null, 10, 5, 13, 2]);
  });
  it("lines: one row per movement and the line count", () => {
    const html = buildLinesPrintHtml(
      [{ date: "2026-11-19", doc_code: "NK-1", flow: "Nhập thành phẩm sản xuất", warehouse_code: "KHO-KIT", item_code: "SQH-001", item_name: "Kit", lot_code: "L1", expiry_date: "2027-11-19", qty: 8, uom: "bộ", from_wh: null, to_wh: "KHO-KIT" }],
      "IN",
      "2026-11-01",
      "2026-11-30",
      "Kho KHO-KIT"
    );
    expect(html).toContain("THỐNG KÊ NHẬP KHO – THÁNG 11/2026");
    expect(html).toContain("19/11/2026");
    expect(html).toContain("Tổng số dòng: <b>1</b>");
  });
});
