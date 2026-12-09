import { describe, expect, it } from "vitest";
import { enrichOligoShipmentLines } from "../oligoLineSequence";

const sumValue = (lines: any[]) =>
  Math.round(lines.reduce((acc, l) => acc + Number(l.qty || 0) * Number(l.transfer_price || 0), 0));

describe("enrichOligoShipmentLines — đồng nhất tổng tiền Theo trình tự và Theo mã hàng", () => {
  it("1. Khớp tuyệt đối 391.950 đ giữa chế độ Theo trình tự (Ống) và Theo mã hàng (Base) ngay cả khi os.price lưu giá niêm yết 713.250 đ", async () => {
    const shipment = {
      module_key: "OLIGO",
      kind: "OLIGO",
      lines: [
        {
          id: "sl-1",
          kd_item_code: "PRI-03.50",
          item_name:
            "Long Primer 35-60 base ([S_16] 5'-GTCGTATCCAGTGCAGGGTCCGAGGTATTCGCACTGGATACGACACGCCAA-3' | 50nmol | Cartridge)",
          unit: "Base",
          qty: 51,
          transfer_price: 4950,
          lot_code: "0261200001",
          _oligo_seq_id: "seq-1",
          _oligo_seq_name: "S_16",
          _oligo_base_count: 51,
          _oligo_tube_count: 1,
          _oligo_seq_price: 450750, // giá niêm yết 100% + PRE-01 trong oligo_sequence
          _oligo_seq_str: "GTCGTATCCAGTGCAGGGTCCGAGGTATTCGCACTGGATACGACACGCCAA",
        },
        {
          id: "sl-2",
          kd_item_code: "PRI-02.50",
          item_name:
            "Standard Primer 15-34 base ([F_16_Tailed] 5'-CTCACAGTCACGACGTAGCAGCACGTAAATA-3' | 50nmol | Loại muối (Desalt))",
          unit: "Base",
          qty: 31,
          transfer_price: 4500,
          lot_code: "0261200002",
          _oligo_seq_id: "seq-2",
          _oligo_seq_name: "F_16_Tailed",
          _oligo_base_count: 31,
          _oligo_tube_count: 1,
          _oligo_seq_price: 262500,
          _oligo_seq_str: "CTCACAGTCACGACGTAGCAGCACGTAAATA",
        },
      ],
      item_lines: [] as any[],
    };

    const [out] = await enrichOligoShipmentLines({} as any, [shipment]);

    // Theo mã hàng (Base): 51 * 4.950 = 252.450 + 31 * 4.500 = 139.500 => 391.950
    expect(out.item_lines).toHaveLength(2);
    expect(sumValue(out.item_lines)).toBe(391950);

    // Theo trình tự (Ống): 1 ống * 252.450 + 1 ống * 139.500 => 391.950
    expect(out.lines).toHaveLength(2);
    expect(out.lines[0]).toMatchObject({
      item_name: "S_16 (51 base)",
      unit: "Ống",
      qty: 1,
      transfer_price: 252450,
    });
    expect(out.lines[1]).toMatchObject({
      item_name: "F_16_Tailed (31 base)",
      unit: "Ống",
      qty: 1,
      transfer_price: 139500,
    });
    expect(sumValue(out.lines)).toBe(391950);
  });

  it("2. Một trình tự gồm nhiều mã hàng PO (Base + Huỳnh quang + Đông khô) được cộng gộp đúng tổng thành tiền PO vào 1 dòng trình tự", async () => {
    const shipment = {
      module_key: "OLIGO",
      lines: [
        {
          id: "sl-a",
          kd_item_code: "PRI-02.100",
          item_name: "Standard Primer 15-34 base ([P_FAM] 5'-CTCACAGTCACGACGTAGCAGCACG-3' | 100nmol)",
          unit: "Base",
          qty: 25,
          transfer_price: 6600, // 165.000
          lot_code: "0261200010",
          _oligo_seq_id: "seq-fam",
          _oligo_seq_name: "P_FAM",
          _oligo_base_count: 25,
          _oligo_tube_count: 1,
          _oligo_seq_str: "CTCACAGTCACGACGTAGCAGCACG",
        },
        {
          id: "sl-b",
          kd_item_code: "FAM-Primer.100",
          item_name: "1 FAM phosphoramidite đầu 5' ([P_FAM])",
          unit: "Chuỗi",
          qty: 1,
          transfer_price: 1188000,
          lot_code: "0261200010",
          _oligo_seq_id: "seq-fam",
          _oligo_seq_name: "P_FAM",
          _oligo_base_count: 25,
          _oligo_tube_count: 1,
        },
        {
          id: "sl-c",
          kd_item_code: "PRE-01",
          item_name: "Đông khô mẫu ([P_FAM])",
          unit: "Ống",
          qty: 1,
          transfer_price: 18000,
          lot_code: "0261200010",
          _oligo_seq_id: "seq-fam",
          _oligo_seq_name: "P_FAM",
          _oligo_base_count: 25,
          _oligo_tube_count: 1,
        },
      ],
      item_lines: [] as any[],
    };

    const [out] = await enrichOligoShipmentLines({} as any, [shipment]);
    expect(out.item_lines).toHaveLength(3);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0].qty).toBe(1);
    expect(out.lines[0].transfer_price).toBe(165000 + 1188000 + 18000);
    expect(sumValue(out.lines)).toBe(sumValue(out.item_lines));
  });

  it("3. Phụ phí dịch vụ dùng chung không gắn tên trình tự riêng (PRE-01 SL=2) vẫn được phân bổ để tổng tiền 2 chế độ bằng nhau tuyệt đối", async () => {
    const shipment = {
      module_key: "OLIGO",
      lines: [
        {
          id: "sl-1",
          kd_item_code: "PRI-02.50",
          item_name: "Standard Primer ([A1] 5'-CTCACAGTCACGACGTAGCA-3' | 50nmol)",
          unit: "Base",
          qty: 20,
          transfer_price: 4500, // 90.000
          lot_code: "0261200021",
          _oligo_seq_id: "seq-a1",
          _oligo_seq_name: "A1",
          _oligo_base_count: 20,
          _oligo_tube_count: 1,
          _oligo_seq_str: "CTCACAGTCACGACGTAGCA",
        },
        {
          id: "sl-2",
          kd_item_code: "PRI-02.50",
          item_name: "Standard Primer ([A2] 5'-GTCGTATCCAGTGCAGGGTC-3' | 50nmol)",
          unit: "Base",
          qty: 20,
          transfer_price: 4500, // 90.000
          lot_code: "0261200022",
          _oligo_seq_id: "seq-a2",
          _oligo_seq_name: "A2",
          _oligo_base_count: 20,
          _oligo_tube_count: 1,
          _oligo_seq_str: "GTCGTATCCAGTGCAGGGTC",
        },
        {
          id: "sl-3",
          kd_item_code: "PRE-01",
          item_name: "Đông khô mẫu trước khi giao",
          unit: "Ống",
          qty: 2,
          transfer_price: 18000, // 36.000 dùng chung cho 2 ống
          lot_code: null,
        },
      ],
      item_lines: [] as any[],
    };

    const [out] = await enrichOligoShipmentLines({} as any, [shipment]);
    expect(out.item_lines).toHaveLength(3);
    expect(out.lines).toHaveLength(2);
    expect(out.lines[0].transfer_price).toBe(108000);
    expect(out.lines[1].transfer_price).toBe(108000);
    expect(sumValue(out.lines)).toBe(216000);
    expect(sumValue(out.item_lines)).toBe(216000);
  });
});
