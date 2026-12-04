/**
 * Phân quyền Danh mục sản phẩm (khóa `sales_commercial_products`, bảng `catalog_items`).
 *
 * Mỗi nấc giá bật / tắt riêng cho từng người, không phụ thuộc phòng ban:
 *   catalog.view                 mở màn Danh mục sản phẩm (thông tin chung), kể cả nhân sự ngoài phòng Kinh doanh
 *   catalog.edit_info            thêm / sửa / xóa mặt hàng, sửa thông tin không phải giá (tên, quy cách, mã...)
 *   catalog.price.view.<nấc>     xem một nấc giá
 *   catalog.price.edit.<nấc>     sửa một nấc giá (sửa được thì cũng xem được)
 *
 * Khi Quản trị viên chưa tick riêng, giá trị mặc định suy ra từ quyền cũ (xem `catalogPermissionDefault`)
 * để người đang dùng vẫn xem / sửa như trước.
 *
 * File này không phụ thuộc DB: dùng chung cho API (lọc & chặn) và giao diện (ẩn / khóa ô).
 */

export type CatalogPriceTier = "cost" | "retail" | "dealer1" | "dealer2";

export interface CatalogPriceTierDef {
  tier: CatalogPriceTier;
  label: string;
  /** Các trường trong dữ liệu mặt hàng thuộc nấc giá này (kể cả tên cũ và giá trước đó). */
  fields: string[];
}

export const CATALOG_PRICE_TIERS: CatalogPriceTierDef[] = [
  {
    tier: "cost",
    label: "Giá vốn / Giá nhập",
    fields: ["costPrice", "cost_price", "unit_cost", "unitCost", "purchase_price", "purchasePrice", "previousCostPrice", "costChangedAt"],
  },
  { tier: "retail", label: "Giá niêm yết End User (giá bán lẻ)", fields: ["price", "standard_price", "listPrice", "previousPrice"] },
  { tier: "dealer1", label: "Giá Đại lý cấp 1", fields: ["priceDealer1"] },
  { tier: "dealer2", label: "Giá Đại lý cấp 2", fields: ["priceDealer2"] },
];

export const CATALOG_TIER_IDS: CatalogPriceTier[] = CATALOG_PRICE_TIERS.map((t) => t.tier);

export const CATALOG_VIEW_KEY = "catalog.view";
export const CATALOG_EDIT_INFO_KEY = "catalog.edit_info";
export const catalogPriceViewKey = (tier: CatalogPriceTier) => `catalog.price.view.${tier}`;
export const catalogPriceEditKey = (tier: CatalogPriceTier) => `catalog.price.edit.${tier}`;

/**
 * Quyền cũ được đọc dữ liệu danh mục (chính sách khối `sales_commercial_products` trước đây). Các phân hệ Kho,
 * Cung ứng, APP... vẫn tải dữ liệu danh mục nền (mã, tên, giá bán) dù không mở màn Danh mục.
 */
export const LEGACY_CATALOG_READ_KEYS = ["sales.view", "warehouse.view", "procurement.view", "application.view", "legal.view", "finance.view"];
/** Quyền cũ dùng màn Danh mục sản phẩm (tab Kinh doanh) để thêm / sửa. */
export const LEGACY_CATALOG_EDIT_KEYS = ["sales.view", "sales.create", "sales.edit"];
/** Quyền cũ được xem giá vốn. */
export const LEGACY_COST_VIEW_KEY = "warehouse.view_cost_price";

const FIELD_TIER = new Map<string, CatalogPriceTier>();
for (const t of CATALOG_PRICE_TIERS) for (const f of t.fields) FIELD_TIER.set(f, t.tier);

export function catalogFieldTier(field: string): CatalogPriceTier | null {
  return FIELD_TIER.get(field) ?? null;
}

/**
 * Giá trị mặc định của một khóa `catalog.*` khi người dùng chưa được tick riêng.
 * `has(key)` là hasPermission của người dùng (đã tính quyền tick riêng, vai trò, phòng ban).
 * Trả về `undefined` nếu không phải khóa danh mục.
 */
export function catalogPermissionDefault(key: string, has: (key: string) => boolean): boolean | undefined {
  if (key === CATALOG_VIEW_KEY) return has("sales.view");
  if (key === CATALOG_EDIT_INFO_KEY) return LEGACY_CATALOG_EDIT_KEYS.some(has);
  const m = /^catalog\.price\.(view|edit)\.(cost|retail|dealer1|dealer2)$/.exec(key);
  if (!m) return key.startsWith("catalog.") ? false : undefined;
  const [, mode, tier] = m as unknown as [string, "view" | "edit", CatalogPriceTier];
  if (mode === "view") {
    // Giá vốn: như quyền cũ "Xem Giá Vốn / Giá Nhập". Giá bán: ai đọc được danh mục đều thấy (như trước).
    return tier === "cost" ? has(LEGACY_COST_VIEW_KEY) : has(CATALOG_VIEW_KEY) || LEGACY_CATALOG_READ_KEYS.some(has);
  }
  // Sửa giá mặc định: người được sửa danh mục và được xem nấc giá đó (như trước đây)
  return has(CATALOG_EDIT_INFO_KEY) && has(catalogPriceViewKey(tier));
}

/** Bộ quyền danh mục đã suy ra cho một bộ quyền phẳng (dùng khi áp mẫu phòng ban / vai trò). */
export function deriveCatalogDefaults(perms: Record<string, boolean>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const has = (k: string): boolean => {
    if (perms["*"]) return true;
    if (k in out) return out[k];
    if (perms[k] !== undefined) return Boolean(perms[k]);
    const d = catalogPermissionDefault(k, has);
    return Boolean(d);
  };
  for (const k of allCatalogPermissionKeys()) out[k] = has(k);
  return out;
}

export function allCatalogPermissionKeys(): string[] {
  return [
    CATALOG_VIEW_KEY,
    CATALOG_EDIT_INFO_KEY,
    ...CATALOG_TIER_IDS.map(catalogPriceViewKey),
    ...CATALOG_TIER_IDS.map(catalogPriceEditKey),
  ];
}

export interface CatalogAccess {
  /** Mở màn Danh mục sản phẩm. */
  view: boolean;
  /** Được tải dữ liệu danh mục (màn Danh mục hoặc phân hệ khác dùng danh mục làm dữ liệu nền). */
  readData: boolean;
  editInfo: boolean;
  viewTiers: CatalogPriceTier[];
  editTiers: CatalogPriceTier[];
}

export const FULL_CATALOG_ACCESS: CatalogAccess = {
  view: true,
  readData: true,
  editInfo: true,
  viewTiers: [...CATALOG_TIER_IDS],
  editTiers: [...CATALOG_TIER_IDS],
};

/** Quyền danh mục thực tế. `has` = hasPermission của người dùng; Quản trị viên luôn toàn quyền. */
export function resolveCatalogAccess(has: (key: string) => boolean, isAdmin = false): CatalogAccess {
  if (isAdmin) return { ...FULL_CATALOG_ACCESS, viewTiers: [...CATALOG_TIER_IDS], editTiers: [...CATALOG_TIER_IDS] };
  const editInfo = has(CATALOG_EDIT_INFO_KEY);
  const editTiers = CATALOG_TIER_IDS.filter((t) => has(catalogPriceEditKey(t)));
  const view = has(CATALOG_VIEW_KEY) || editInfo || editTiers.length > 0;
  const readData = view || LEGACY_CATALOG_READ_KEYS.some(has);
  // Sửa được nấc giá nào thì xem được nấc đó
  const viewTiers = readData ? CATALOG_TIER_IDS.filter((t) => editTiers.includes(t) || has(catalogPriceViewKey(t))) : [];
  return { view, readData, editInfo, viewTiers, editTiers };
}

export function canWriteCatalog(a: CatalogAccess): boolean {
  return a.editInfo || a.editTiers.length > 0;
}

/** Bỏ các trường giá thuộc nấc người dùng không được xem (một mặt hàng). */
export function filterCatalogItemForRead<T extends Record<string, any>>(item: T, access: CatalogAccess): T {
  if (!item || typeof item !== "object") return item;
  if (access.viewTiers.length === CATALOG_TIER_IDS.length) return item;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(item)) {
    const tier = FIELD_TIER.get(k);
    if (tier && !access.viewTiers.includes(tier)) continue;
    out[k] = v;
  }
  return out as T;
}

export function filterCatalogForRead<T extends Record<string, any>>(items: T[], access: CatalogAccess): T[] {
  if (!Array.isArray(items)) return items;
  if (access.viewTiers.length === CATALOG_TIER_IDS.length) return items;
  return items.map((it) => filterCatalogItemForRead(it, access));
}

/** Trường kỹ thuật / do máy chủ tự tính: không coi là người dùng sửa. */
const IGNORED_WRITE_FIELDS = new Set(["_rev", "updatedAt", "updated_at", "category", "code"]);

function stable(v: any): string {
  if (v === null || v === undefined) return "null";
  if (typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
}

export function isBlankPrice(v: any): boolean {
  return v === undefined || v === null || v === "" || Number(v) === 0;
}

/**
 * Bỏ các trường giá thuộc nấc người dùng không được sửa mà giá trị gửi lên để trống / 0
 * (giao diện không thấy nấc đó nên gửi 0): coi như "không gửi", giữ giá trị đang lưu.
 */
export function dropBlankLockedPrices(fields: Record<string, any>, access: CatalogAccess): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    const tier = FIELD_TIER.get(k);
    if (tier && !access.editTiers.includes(tier) && isBlankPrice(v)) continue;
    out[k] = v;
  }
  return out;
}

function samePrice(a: any, b: any): boolean {
  if (isBlankPrice(a) && isBlankPrice(b)) return true;
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && typeof a !== "object" && typeof b !== "object") return na === nb;
  return stable(a) === stable(b);
}

function sameInfo(a: any, b: any): boolean {
  const blank = (v: any) => v === undefined || v === null || v === "";
  if (blank(a) && blank(b)) return true;
  return stable(a) === stable(b);
}

export type CatalogWriteCheck =
  | { ok: true; item: Record<string, any> }
  | { ok: false; reason: string; fields: string[] };

export interface CatalogWriteSanitized {
  /** Mặt hàng sẽ ghi (null = bỏ cả mặt hàng: thêm mới khi không có quyền sửa thông tin). */
  item: Record<string, any> | null;
  /** Các trường người dùng định đổi nhưng không có quyền: không được áp dụng. */
  rejected: string[];
  /** Thông báo cho người dùng khi có trường bị từ chối. */
  reason: string;
}

/**
 * Lọc một mặt hàng gửi lên trước khi ghi.
 *  - `existing` = bản đang lưu (null nếu mặt hàng mới).
 *  - Trường thuộc nấc giá không được sửa: gửi giá trị khác bản đang lưu -> bị từ chối (giữ bản đang lưu);
 *    không gửi (vì bị ẩn) -> giữ bản đang lưu.
 *  - Không có quyền sửa thông tin: thêm mặt hàng mới hoặc đổi trường không phải giá -> bị từ chối; các trường
 *    thông tin luôn lấy từ bản đang lưu.
 * Trả về mặt hàng đã ghép (giữ nguyên các trường người dùng không được xem / không được sửa).
 */
export function sanitizeCatalogItemWrite(
  incoming: Record<string, any>,
  existing: Record<string, any> | null,
  access: CatalogAccess
): CatalogWriteSanitized {
  const code = String(incoming?.code ?? "").trim();
  const editable = new Set(access.editTiers);
  if (!existing) {
    if (!access.editInfo) {
      return { item: null, rejected: ["code"], reason: `Bạn không có quyền thêm mặt hàng mới vào Danh mục sản phẩm (${code}).` };
    }
    const bad: string[] = [];
    const item: Record<string, any> = {};
    for (const [k, v] of Object.entries(incoming || {})) {
      const tier = FIELD_TIER.get(k);
      if (tier && !editable.has(tier)) {
        if (!isBlankPrice(v)) bad.push(k);
        continue; // nấc không được sửa: không ghi
      }
      item[k] = v;
    }
    return { item, rejected: bad, reason: bad.length ? `Bạn không có quyền nhập ${describeFields(bad)} cho mặt hàng mới ${code}.` : "" };
  }

  const bad: string[] = [];
  const item: Record<string, any> = {};
  const keys = new Set([...Object.keys(existing), ...Object.keys(incoming || {})]);
  for (const k of keys) {
    const has = Object.prototype.hasOwnProperty.call(incoming || {}, k) && incoming[k] !== undefined;
    const inV = has ? incoming[k] : undefined;
    const exV = existing[k];
    const tier = FIELD_TIER.get(k);
    if (tier) {
      if (editable.has(tier)) {
        if (has) item[k] = inV;
        else if (!access.viewTiers.includes(tier) && exV !== undefined) item[k] = exV;
        continue;
      }
      if (has && !samePrice(inV, exV)) bad.push(k);
      if (exV !== undefined) item[k] = exV;
      continue;
    }
    if (IGNORED_WRITE_FIELDS.has(k)) {
      if (k === "code") item[k] = existing.code ?? inV;
      else if (k === "category") item[k] = access.editInfo && has ? inV : exV;
      else if (has) item[k] = inV;
      continue;
    }
    if (access.editInfo) {
      if (has) item[k] = inV;
      continue;
    }
    if (has && !sameInfo(inV, exV)) bad.push(k);
    if (exV !== undefined) item[k] = exV;
  }
  return { item, rejected: bad, reason: bad.length ? `Bạn không có quyền sửa ${describeFields(bad)} của mặt hàng ${code}.` : "" };
}

/** Như `sanitizeCatalogItemWrite` nhưng chặt: có trường bị từ chối thì trả lỗi (dùng cho API sửa giá trực tiếp). */
export function checkCatalogItemWrite(
  incoming: Record<string, any>,
  existing: Record<string, any> | null,
  access: CatalogAccess
): CatalogWriteCheck {
  const r = sanitizeCatalogItemWrite(incoming, existing, access);
  if (!r.item || r.rejected.length) return { ok: false, reason: r.reason, fields: r.rejected };
  return { ok: true, item: r.item };
}

function describeFields(fields: string[]): string {
  const parts = new Set<string>();
  for (const f of fields) {
    const tier = FIELD_TIER.get(f);
    parts.add(tier ? CATALOG_PRICE_TIERS.find((t) => t.tier === tier)!.label : `trường "${f}"`);
  }
  return Array.from(parts).join(", ");
}
