import { describe, expect, it } from "vitest";
import { buildOligoOrderCoaHtml } from "../coa";

describe("buildOligoOrderCoaHtml (OligoX template)", () => {
  it("renders OligoX header, order code, COA barcode, Mfg date & sample count while omitting customer name and order notes", () => {
    const html = buildOligoOrderCoaHtml(
      {
        quarantine_watermark: false,
        order: {
          id: "ord-1",
          code: "OL2612-0016",
          customer_label: "CÔNG TY CỔ PHẦN CÔNG NGHỆ VIS",
          notes: "Lập đơn mua theo Đề xuất PR26-CP-1215",
          created_at: "2026-12-12T08:00:00Z",
        },
        sequences: [
          {
            id: "seq-1",
            code: "O261200143",
            name: "P-VP72-1",
            normalized_sequence: "CCGAGAACTCTCACAATA",
            base_count: 18,
            mw: 5436.61,
            tm: 47.3,
            gc_percent: 44.4,
            scale_code: "100NMOL",
            purification: "HPLC",
            format: "LYOPHILIZED",
            is_amplicon: false,
            measured: {
              od_total: 25.97,
              nmol: 136.9,
              ug: 744.2,
              tube_count: 1,
              mfg_date: "2026-12-07",
            },
          },
          {
            id: "seq-2",
            code: "O261200144",
            name: "F70",
            normalized_sequence: "TGCGATGATGATTACCTTTG",
            base_count: 20,
            mw: 6138.07,
            tm: 50.3,
            gc_percent: 45.0,
            scale_code: "50NMOL",
            purification: "OPC",
            format: "LIQUID",
            is_amplicon: false,
            measured: {
              od_total: 6.74,
              nmol: 33.77,
              ug: 214.53,
              tube_count: 2,
              mfg_date: "2026-12-07",
            },
          },
        ],
      },
      "ALL",
      undefined,
      "https://abt-portal.com"
    );

    expect(html).toBeTruthy();
    expect(html).toContain("https://abt-portal.com/logo-oligox.jpg");
    expect(html).toContain("PHIẾU PHÂN TÍCH CHẤT LƯỢNG SẢN PHẨM");
    expect(html).toContain("OLIGONUCLEOTIDE CERTIFICATE OF ANALYSIS");
    expect(html).toContain("Mã đơn hàng: <b>OL2612-0016</b>");
    expect(html).toContain("Mã COA: <b>COA-OL2612-0016</b>");
    expect(html).toContain("<svg");
    expect(html).toContain("Ngày sản xuất: <b>07/12/2026</b>");
    expect(html).toContain("Tổng số mẫu giao: <b>3 mẫu</b>");

    // Table columns & values match OligoX template
    expect(html).toContain("MÃ CHUỖI");
    expect(html).toContain("TÊN CHUỖI");
    expect(html).toContain("OD<sub>260</sub>");
    expect(html).toContain("SỐ NMOL");
    expect(html).toContain("25.97");
    expect(html).toContain("33.77");
    expect(html).toContain("Đông khô");
    expect(html).toContain("Dạng lỏng (2 ống)");

    // Customer name and order notes are completely omitted
    expect(html).not.toContain("CÔNG TY CỔ PHẦN CÔNG NGHỆ VIS");
    expect(html).not.toContain("Khách hàng");
    expect(html).not.toContain("Ghi chú đơn hàng");
    expect(html).not.toContain("PR26-CP-1215");
  });
});
