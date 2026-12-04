/**
 * Forecast theo quý: các hàm thuần (không chạm DB) để ấn định quý cho phiếu Forecast và
 * tổng hợp thống kê Forecast so với lượng đã sản xuất / đã giao trong quý.
 */

export type FactoryModuleKey = "KIT" | "OLIGO" | "DEVICE";

export interface ForecastQuarter {
  year: number;
  quarter: 1 | 2 | 3 | 4;
}

const ROMAN = ["I", "II", "III", "IV"] as const;

export function isValidQuarter(year: unknown, quarter: unknown): boolean {
  const y = Number(year);
  const q = Number(quarter);
  return Number.isInteger(y) && y >= 2000 && y <= 2100 && Number.isInteger(q) && q >= 1 && q <= 4;
}

/** "Q1/2027" */
export function formatQuarterLabel(year: number, quarter: number): string {
  return `Q${quarter}/${year}`;
}

/** "Quý I.2027" — nhãn kỳ ghi vào kd_so_code / ghi chú như trước đây. */
export function formatQuarterPeriodVi(year: number, quarter: number): string {
  return `Quý ${ROMAN[quarter - 1] ?? quarter}.${year}`;
}

/** Quý chứa ngày ISO (YYYY-MM-DD...). */
export function quarterOfDate(isoDate: string): ForecastQuarter | null {
  const m = /^(\d{4})-(\d{2})/.exec(String(isoDate || ""));
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return { year: Number(m[1]), quarter: (Math.floor((month - 1) / 3) + 1) as 1 | 2 | 3 | 4 };
}

/** Khoảng ngày của quý: from (gồm) – to (không gồm), dạng YYYY-MM-DD. */
export function quarterDateRange(year: number, quarter: number): { from: string; to: string } {
  const startMonth = (quarter - 1) * 3 + 1;
  const from = `${year}-${String(startMonth).padStart(2, "0")}-01`;
  const to = quarter === 4 ? `${year + 1}-01-01` : `${year}-${String(startMonth + 3).padStart(2, "0")}-01`;
  return { from, to };
}

/**
 * Đọc quý từ nhãn kỳ đã nhập tự do ("Quý IV.2026", "Q1/2027", "quý 2-2027").
 * Trả null nếu nhãn không có đủ quý và năm.
 */
export function parseQuarterLabel(text: string | null | undefined): ForecastQuarter | null {
  const t = String(text || "").toUpperCase();
  const m =
    /QU[ÝY]\s*(IV|III|II|I|[1-4])\s*[./ -]?\s*(20\d{2})/.exec(t) ?? /Q\s*([1-4])\s*[./ -]?\s*(20\d{2})/.exec(t);
  if (!m) return null;
  const raw = m[1];
  const roman = ROMAN.indexOf(raw as (typeof ROMAN)[number]);
  const quarter = roman >= 0 ? roman + 1 : Number(raw);
  return { year: Number(m[2]), quarter: quarter as 1 | 2 | 3 | 4 };
}

export interface ForecastQtyRow {
  module_key: FactoryModuleKey;
  item_code: string;
  item_name?: string | null;
  unit?: string | null;
  qty: number;
  order_code?: string | null;
}

export interface ActualQtyRow {
  module_key: FactoryModuleKey;
  item_code: string;
  item_name?: string | null;
  unit?: string | null;
  qty: number;
}

export interface ForecastQuarterStatRow {
  module_key: FactoryModuleKey;
  item_code: string;
  item_name: string | null;
  unit: string | null;
  forecast_qty: number;
  /** Lượng Kinh doanh đã đặt qua Đơn nội bộ (PO) thực tế trong quý. */
  ordered_qty: number;
  produced_qty: number;
  delivered_qty: number;
  /** null khi mã không có Forecast trong quý (không tính được %). */
  ordered_pct: number | null;
  produced_pct: number | null;
  delivered_pct: number | null;
  forecast_order_codes: string[];
  in_forecast: boolean;
}

export interface ForecastQuarterTotals {
  item_count: number;
  forecast_qty: number;
  /** Chỉ cộng các mã có Forecast, để % có nghĩa. */
  ordered_qty: number;
  produced_qty: number;
  delivered_qty: number;
  ordered_pct: number | null;
  produced_pct: number | null;
  delivered_pct: number | null;
  /** Lượng đặt / sản xuất / giao của các mã không có trong Forecast quý. */
  unforecast_ordered_qty: number;
  unforecast_produced_qty: number;
  unforecast_delivered_qty: number;
}

export interface ForecastQuarterStats {
  rows: ForecastQuarterStatRow[];
  totals: ForecastQuarterTotals;
  by_module: Record<FactoryModuleKey, ForecastQuarterTotals>;
}

const round4 = (n: number) => Math.round(n * 1e4) / 1e4;

/** % làm tròn 1 chữ số thập phân; null khi mẫu số = 0. */
export function percentOf(part: number, whole: number): number | null {
  if (!(whole > 0)) return null;
  return Math.round((part / whole) * 1000) / 10;
}

const MODULE_ORDER: Record<FactoryModuleKey, number> = { KIT: 1, OLIGO: 2, DEVICE: 3 };

function emptyTotals(): ForecastQuarterTotals {
  return {
    item_count: 0,
    forecast_qty: 0,
    ordered_qty: 0,
    produced_qty: 0,
    delivered_qty: 0,
    ordered_pct: null,
    produced_pct: null,
    delivered_pct: null,
    unforecast_ordered_qty: 0,
    unforecast_produced_qty: 0,
    unforecast_delivered_qty: 0,
  };
}

function addToTotals(t: ForecastQuarterTotals, r: ForecastQuarterStatRow) {
  if (r.in_forecast) {
    t.item_count += 1;
    t.forecast_qty = round4(t.forecast_qty + r.forecast_qty);
    t.ordered_qty = round4(t.ordered_qty + r.ordered_qty);
    t.produced_qty = round4(t.produced_qty + r.produced_qty);
    t.delivered_qty = round4(t.delivered_qty + r.delivered_qty);
  } else {
    t.unforecast_ordered_qty = round4(t.unforecast_ordered_qty + r.ordered_qty);
    t.unforecast_produced_qty = round4(t.unforecast_produced_qty + r.produced_qty);
    t.unforecast_delivered_qty = round4(t.unforecast_delivered_qty + r.delivered_qty);
  }
}

function finishTotals(t: ForecastQuarterTotals) {
  t.ordered_pct = percentOf(t.ordered_qty, t.forecast_qty);
  t.produced_pct = percentOf(t.produced_qty, t.forecast_qty);
  t.delivered_pct = percentOf(t.delivered_qty, t.forecast_qty);
}

/**
 * Gộp Forecast, đặt hàng (PO thực tế), sản xuất, giao hàng theo (phòng, mã thành phẩm) và tính %.
 * Mã có sản xuất / giao nhưng không có trong Forecast vẫn được liệt kê (in_forecast = false).
 */
export function buildForecastQuarterStats(input: {
  forecast: ForecastQtyRow[];
  /** Không bắt buộc: lượng đặt qua PO thực tế trong quý. */
  ordered?: ActualQtyRow[];
  produced: ActualQtyRow[];
  delivered: ActualQtyRow[];
}): ForecastQuarterStats {
  const map = new Map<string, ForecastQuarterStatRow>();
  const keyOf = (m: string, code: string) => `${m}|${code.trim().toUpperCase()}`;
  const ensure = (r: { module_key: FactoryModuleKey; item_code: string; item_name?: string | null; unit?: string | null }) => {
    const code = String(r.item_code || "").trim().toUpperCase();
    const k = keyOf(r.module_key, code);
    let row = map.get(k);
    if (!row) {
      row = {
        module_key: r.module_key,
        item_code: code,
        item_name: r.item_name ?? null,
        unit: r.unit ?? null,
        forecast_qty: 0,
        ordered_qty: 0,
        produced_qty: 0,
        delivered_qty: 0,
        ordered_pct: null,
        produced_pct: null,
        delivered_pct: null,
        forecast_order_codes: [],
        in_forecast: false,
      };
      map.set(k, row);
    }
    if (!row.item_name && r.item_name) row.item_name = r.item_name;
    if (!row.unit && r.unit) row.unit = r.unit;
    return row;
  };
  const valid = (r: { item_code: string; qty: number }) =>
    String(r.item_code || "").trim().length > 0 && Number.isFinite(Number(r.qty)) && Number(r.qty) > 0;

  for (const f of input.forecast) {
    if (!valid(f)) continue;
    const row = ensure(f);
    row.forecast_qty = round4(row.forecast_qty + Number(f.qty));
    row.in_forecast = true;
    if (f.order_code && !row.forecast_order_codes.includes(f.order_code)) row.forecast_order_codes.push(f.order_code);
  }
  for (const o of input.ordered ?? []) {
    if (!valid(o)) continue;
    const row = ensure(o);
    row.ordered_qty = round4(row.ordered_qty + Number(o.qty));
  }
  for (const p of input.produced) {
    if (!valid(p)) continue;
    const row = ensure(p);
    row.produced_qty = round4(row.produced_qty + Number(p.qty));
  }
  for (const d of input.delivered) {
    if (!valid(d)) continue;
    const row = ensure(d);
    row.delivered_qty = round4(row.delivered_qty + Number(d.qty));
  }

  const rows = [...map.values()].sort(
    (a, b) =>
      Number(b.in_forecast) - Number(a.in_forecast) ||
      MODULE_ORDER[a.module_key] - MODULE_ORDER[b.module_key] ||
      b.forecast_qty - a.forecast_qty ||
      a.item_code.localeCompare(b.item_code)
  );

  const totals = emptyTotals();
  const by_module: Record<FactoryModuleKey, ForecastQuarterTotals> = { KIT: emptyTotals(), OLIGO: emptyTotals(), DEVICE: emptyTotals() };
  for (const r of rows) {
    r.ordered_pct = r.in_forecast ? percentOf(r.ordered_qty, r.forecast_qty) : null;
    r.produced_pct = r.in_forecast ? percentOf(r.produced_qty, r.forecast_qty) : null;
    r.delivered_pct = r.in_forecast ? percentOf(r.delivered_qty, r.forecast_qty) : null;
    addToTotals(totals, r);
    addToTotals(by_module[r.module_key], r);
  }
  finishTotals(totals);
  for (const m of Object.values(by_module)) finishTotals(m);

  return { rows, totals, by_module };
}
