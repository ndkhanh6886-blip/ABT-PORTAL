/**
 * Tính nhu cầu NVL của một dòng BOM Kit cho dòng Forecast / Đơn nội bộ (nổ định mức MRP).
 *
 * - `forecastQty` khai theo đơn vị Kinh doanh (`kd_unit`, VD: Chai/Hộp); 1 đơn vị KD = `kdUnitFactor` đơn vị gốc của mã.
 * - Định mức `qtyPerBase` khai cho một lô chuẩn `bomBaseQty` (VD: 1000 mL); thiếu / ≤ 0 thì coi là 1.
 * - Hao hụt `scrapPct` theo phần trăm như cột `kit.bom_line.scrap_pct` (5 = 5%).
 */
export function kitBomLineRequirement(p: {
  forecastQty: number;
  kdUnitFactor?: number | string | null;
  bomBaseQty?: number | string | null;
  qtyPerBase: number | string | null;
  scrapPct?: number | string | null;
}): number {
  const qty = Number(p.forecastQty);
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  const factor = Number(p.kdUnitFactor);
  const baseQty = Number(p.bomBaseQty);
  const perBase = Number(p.qtyPerBase);
  if (!Number.isFinite(perBase) || perBase <= 0) return 0;
  const scrap = Number(p.scrapPct);
  const productQtyInBase = qty * (Number.isFinite(factor) && factor > 0 ? factor : 1);
  const lot = Number.isFinite(baseQty) && baseQty > 0 ? baseQty : 1;
  const req = (productQtyInBase / lot) * perBase * (1 + (Number.isFinite(scrap) && scrap > 0 ? scrap / 100 : 0));
  return Math.round(req * 1e6) / 1e6;
}

export interface ForecastProductWithoutBom {
  line_no: number;
  product_code: string;
  product_name: string | null;
  qty: number;
  unit: string | null;
  /** NO_ITEM: mã KD chưa khớp mã sản phẩm nhà máy; NO_BOM: chưa có BOM Kit (DRAFT/IN_REVIEW/EFFECTIVE) hoặc BOM chưa có dòng NVL */
  reason: "NO_ITEM" | "NO_BOM";
}
