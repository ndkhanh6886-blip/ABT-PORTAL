import { describe, expect, it } from "vitest";
import { kitBatchYieldPct } from "../yield";

describe("kitBatchYieldPct", () => {
  it("SL đạt bằng kế hoạch là 100%, không cộng mẫu QC / mẫu lưu", () => {
    expect(kitBatchYieldPct(1, 1)).toBe(100); // MO2612-0003: 1 đạt, 11 mẫu QC, 8 mẫu lưu
    expect(kitBatchYieldPct(2, 2)).toBe(100); // MO2612-0044: 2 đạt, 2 mẫu QC
  });
  it("tính đúng khi thiếu hoặc vượt kế hoạch", () => {
    expect(kitBatchYieldPct(9, 10)).toBe(90);
    expect(kitBatchYieldPct(103, 100)).toBe(103);
  });
  it("kế hoạch không hợp lệ trả 0", () => {
    expect(kitBatchYieldPct(5, 0)).toBe(0);
  });
});
