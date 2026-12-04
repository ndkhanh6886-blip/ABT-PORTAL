import { describe, expect, it } from "vitest";
import {
  buildForecastQuarterStats,
  formatQuarterLabel,
  formatQuarterPeriodVi,
  isValidQuarter,
  parseQuarterLabel,
  percentOf,
  quarterDateRange,
  quarterOfDate,
} from "../forecastQuarter";

describe("quý Forecast", () => {
  it("định dạng nhãn quý", () => {
    expect(formatQuarterLabel(2027, 1)).toBe("Q1/2027");
    expect(formatQuarterPeriodVi(2026, 4)).toBe("Quý IV.2026");
  });

  it("kiểm tra năm / quý hợp lệ", () => {
    expect(isValidQuarter(2027, 1)).toBe(true);
    expect(isValidQuarter("2027", "4")).toBe(true);
    expect(isValidQuarter(2027, 5)).toBe(false);
    expect(isValidQuarter(2027, 0)).toBe(false);
    expect(isValidQuarter(1999, 2)).toBe(false);
    expect(isValidQuarter(null, 2)).toBe(false);
  });

  it("suy quý từ ngày", () => {
    expect(quarterOfDate("2026-12-31")).toEqual({ year: 2026, quarter: 4 });
    expect(quarterOfDate("2027-01-01T00:00:00Z")).toEqual({ year: 2027, quarter: 1 });
    expect(quarterOfDate("2027-06-30")).toEqual({ year: 2027, quarter: 2 });
    expect(quarterOfDate("2027-07-01")).toEqual({ year: 2027, quarter: 3 });
    expect(quarterOfDate("")).toBeNull();
  });

  it("khoảng ngày của quý (đầu gồm, cuối không gồm)", () => {
    expect(quarterDateRange(2027, 1)).toEqual({ from: "2027-01-01", to: "2027-04-01" });
    expect(quarterDateRange(2027, 3)).toEqual({ from: "2027-07-01", to: "2027-10-01" });
    expect(quarterDateRange(2026, 4)).toEqual({ from: "2026-10-01", to: "2027-01-01" });
  });

  it("đọc quý từ nhãn kỳ nhập tự do", () => {
    expect(parseQuarterLabel("Quý IV.2026")).toEqual({ year: 2026, quarter: 4 });
    expect(parseQuarterLabel("[FORECAST QUÝ — Quý I.2027] Dự trù")).toEqual({ year: 2027, quarter: 1 });
    expect(parseQuarterLabel("quý III/2027")).toEqual({ year: 2027, quarter: 3 });
    expect(parseQuarterLabel("Quý II 2027")).toEqual({ year: 2027, quarter: 2 });
    expect(parseQuarterLabel("Q1/2027")).toEqual({ year: 2027, quarter: 1 });
    expect(parseQuarterLabel("FORECAST-Q2-2027")).toEqual({ year: 2027, quarter: 2 });
    expect(parseQuarterLabel("Forecast Quý")).toBeNull();
    // Mã tự sinh cũ "FC-FORECAST-Q-3391" không được hiểu nhầm là quý 3
    expect(parseQuarterLabel("FC-FORECAST-Q-3391-DEVICE")).toBeNull();
  });
});

describe("percentOf", () => {
  it("làm tròn 1 chữ số, null khi mẫu số 0", () => {
    expect(percentOf(1, 3)).toBe(33.3);
    expect(percentOf(150, 100)).toBe(150);
    expect(percentOf(5, 0)).toBeNull();
  });
});

describe("buildForecastQuarterStats", () => {
  const stats = buildForecastQuarterStats({
    forecast: [
      { module_key: "KIT", item_code: "aep-01", item_name: "Kit AEP", unit: "Hộp", qty: 100, order_code: "FC-Q1-2027-0001-KIT" },
      { module_key: "KIT", item_code: "AEP-01", qty: 50, order_code: "FC-Q1-2027-0002" },
      { module_key: "KIT", item_code: "DD-007", unit: "Chai", qty: 40 },
      { module_key: "DEVICE", item_code: "PCR-WD8", unit: "Máy", qty: 10 },
      { module_key: "KIT", item_code: "BAD", qty: 0 },
    ],
    ordered: [
      { module_key: "KIT", item_code: "AEP-01", qty: 75 },
      { module_key: "DEVICE", item_code: "pcr-wd8", qty: 5 },
      { module_key: "KIT", item_code: "LBC-01", qty: 3 },
    ],
    produced: [
      { module_key: "KIT", item_code: "AEP-01", qty: 90 },
      { module_key: "KIT", item_code: "AEP-01", qty: 30 },
      { module_key: "DEVICE", item_code: "PCR-WD8", qty: 1 },
      { module_key: "DEVICE", item_code: "PCR-WD8", qty: 1 },
      { module_key: "KIT", item_code: "LBC-01", item_name: "Ngoài forecast", qty: 5 },
    ],
    delivered: [
      { module_key: "KIT", item_code: "aep-01", qty: 60 },
      { module_key: "KIT", item_code: "DD-007", qty: 50 },
      { module_key: "KIT", item_code: "LBC-01", qty: 2 },
    ],
  });

  it("gộp theo phòng + mã (không phân biệt hoa thường) và tính %", () => {
    const aep = stats.rows.find((r) => r.item_code === "AEP-01")!;
    expect(aep.forecast_qty).toBe(150);
    expect(aep.ordered_qty).toBe(75);
    expect(aep.ordered_pct).toBe(50);
    expect(aep.produced_qty).toBe(120);
    expect(aep.delivered_qty).toBe(60);
    expect(aep.produced_pct).toBe(80);
    expect(aep.delivered_pct).toBe(40);
    expect(aep.item_name).toBe("Kit AEP");
    expect(aep.forecast_order_codes).toEqual(["FC-Q1-2027-0001-KIT", "FC-Q1-2027-0002"]);

    const dd = stats.rows.find((r) => r.item_code === "DD-007")!;
    expect(dd.produced_qty).toBe(0);
    expect(dd.produced_pct).toBe(0);
    expect(dd.delivered_pct).toBe(125);

    const dev = stats.rows.find((r) => r.item_code === "PCR-WD8")!;
    expect(dev.module_key).toBe("DEVICE");
    expect(dev.ordered_pct).toBe(50);
    expect(dev.produced_pct).toBe(20);
    expect(dev.delivered_pct).toBe(0);
  });

  it("bỏ dòng số lượng 0 và đánh dấu mã ngoài Forecast (không có %)", () => {
    expect(stats.rows.some((r) => r.item_code === "BAD")).toBe(false);
    const lbc = stats.rows.find((r) => r.item_code === "LBC-01")!;
    expect(lbc.in_forecast).toBe(false);
    expect(lbc.produced_pct).toBeNull();
    expect(lbc.ordered_pct).toBeNull();
    expect(lbc.delivered_pct).toBeNull();
    // Mã ngoài Forecast xếp cuối
    expect(stats.rows[stats.rows.length - 1].item_code).toBe("LBC-01");
  });

  it("tổng và tổng theo phòng chỉ tính % trên các mã có Forecast", () => {
    expect(stats.totals.item_count).toBe(3);
    expect(stats.totals.forecast_qty).toBe(200);
    expect(stats.totals.ordered_qty).toBe(80);
    expect(stats.totals.ordered_pct).toBe(40);
    expect(stats.totals.unforecast_ordered_qty).toBe(3);
    expect(stats.totals.produced_qty).toBe(122);
    expect(stats.totals.delivered_qty).toBe(110);
    expect(stats.totals.produced_pct).toBe(61);
    expect(stats.totals.delivered_pct).toBe(55);
    expect(stats.totals.unforecast_produced_qty).toBe(5);
    expect(stats.totals.unforecast_delivered_qty).toBe(2);

    expect(stats.by_module.KIT.forecast_qty).toBe(190);
    expect(stats.by_module.KIT.produced_pct).toBe(63.2);
    expect(stats.by_module.DEVICE.produced_pct).toBe(20);
    expect(stats.by_module.OLIGO.item_count).toBe(0);
    expect(stats.by_module.OLIGO.produced_pct).toBeNull();
  });

  it("không có dữ liệu thì bảng rỗng, % null", () => {
    const empty = buildForecastQuarterStats({ forecast: [], produced: [], delivered: [] });
    expect(empty.rows).toEqual([]);
    expect(empty.totals.produced_pct).toBeNull();
  });
});
