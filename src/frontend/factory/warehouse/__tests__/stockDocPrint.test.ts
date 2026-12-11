import { describe, expect, it } from "vitest";
import { buildStockDocPrintHtml, type PrintableStockDoc } from "../stockDocPrint";

const doc: PrintableStockDoc = {
  code: "XK2612-1309", doc_type: "ISSUE", status: "POSTED", warehouse_code: "KHO-KIT", warehouse_name: "Kho Nhánh Sản Xuất Kit",
  notes: "Không phù hợp <b>", created_at: "2026-12-11T01:40:00Z", posted_at: "2026-12-11T01:48:00Z", created_by_name: "Trần Thị Lâm Linh", posted_by_name: "Trần Thị Lâm Linh",
  lines: [
    { line_no: 1, item_code: "TCKF96", item_name: "Tipcom Kingfisher Flex", lot_code: "TCTM96-220102", expiry_date: "2027-06-30", from_code: "A1", to_code: null, qty: "8.000000", uom: "pcs" },
    { line_no: 2, item_code: "DPTB", item_name: "Deep plate Tanbead (Note: dùng cho cả Robo)", lot_code: "DP22TB-220301", expiry_date: null, from_code: "A1", to_code: null, qty: "1.000000", uom: "cái" },
  ],
};

describe("warehouse document print", () => {
  it("prints an issue with its reason, lots and quantities, escaped", () => {
    const html = buildStockDocPrintHtml(doc, "📤 Xuất cho sản xuất");
    for (const s of ["PHIẾU XUẤT KHO", "XK2612-1309", "<b>Xuất cho sản xuất</b>", "Không phù hợp &lt;b&gt;", "TCTM96-220102", "30/06/2027", "<b>8</b>", "Từ vị trí"]) expect(html).toContain(s);
    expect(html).not.toContain("Đến vị trí");
    expect(html).not.toContain("class=\"stamp\"");
  });
  it("marks a document that is not in the books", () => {
    expect(buildStockDocPrintHtml({ ...doc, status: "DRAFT", posted_at: null }, "x")).toContain("NHÁP");
    expect(buildStockDocPrintHtml({ ...doc, status: "REVERSED" }, "x")).toContain("ĐÃ ĐẢO");
  });
});
