import { describe, expect, it } from "vitest";
import { quantify } from "../postProcess";

// "Tổng OD (như phần mềm cũ)" lưu A260 = Tổng OD với pha loãng 1, cuvet 1 cm, 1000 µL (PostProcessView DIRECT_OD)
describe("nhập thẳng Tổng OD", () => {
  const seq = { nmol_per_od: 5.12, ug_per_od: 33 };
  const base = { dilution_factor: 1, path_cm: 1, stock_volume_ul: 1000, tube_count: 1 };

  it("Tổng OD tính ra đúng bằng giá trị đã nhập", () => {
    const q = quantify(seq, { ...base, a260: 17.34 });
    expect(q.od_total).toBe(17.34);
    expect(q.nmol).toBe(88.78);
  });

  it("A260 × pha loãng 10 × 200 µL vẫn nhân 2 như cũ", () => {
    const q = quantify(seq, { ...base, a260: 17.34, dilution_factor: 10, stock_volume_ul: 200 });
    expect(q.od_total).toBe(34.68);
  });

  it("hệ số nhỏ hơn 1 (quy đổi theo thể tích đưa về) vẫn tính được", () => {
    const q = quantify(seq, { ...base, a260: 34.905, dilution_factor: 0.89, stock_volume_ul: 341 });
    expect(q.od_total).toBe(10.593);
  });
});
