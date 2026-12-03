import { describe, expect, it } from "vitest";
import { toPhNumber } from "../ordersEbr";

describe("toPhNumber (pH ghi lên lệnh sản xuất)", () => {
  it("đọc số pH, kể cả dấu phẩy thập phân", () => {
    expect(toPhNumber("7.4")).toBe(7.4);
    expect(toPhNumber("7,45")).toBe(7.45);
    expect(toPhNumber(8)).toBe(8);
    expect(toPhNumber(" 6.5 ")).toBe(6.5);
  });
  it("bỏ qua giá trị không phải số pH (không làm lỗi ký hoàn tất công đoạn)", () => {
    for (const v of ["-", "N/A", "", "  ", "abc", "7.4.1", "15", "-1", null, undefined]) {
      expect(toPhNumber(v)).toBeNull();
    }
  });
});
