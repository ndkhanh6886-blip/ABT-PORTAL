import type { PoolClient } from "pg";
import { query, currentAuditActor, HttpError } from "@/backend/db/db";
import {
  CATALOG_PRICE_TIERS,
  FULL_CATALOG_ACCESS,
  checkCatalogItemWrite,
  sanitizeCatalogItemWrite,
  type CatalogAccess,
} from "@/shared/catalogPriceAccess";

/** Thay đổi bị từ chối vì thiếu quyền (mã hàng, các trường, thông báo). */
export type CatalogRejectedChange = { code: string; fields: string[]; reason: string };
import type { StoragePatch } from "@/backend/services/storagePatch";
import {
  normalizeVnCategoryText,
  isServiceProduct,
  isOligoMtoProduct,
  isLegacyDemoOligoCode,
  isNonPricedPipelineStatus,
  LEGACY_DEMO_OLIGO_CODES,
} from "./catalogRules";
import { isDetailedOligoSkuCode } from "@/shared/oligoCatalog";

export {
  normalizeVnCategoryText,
  isServiceProduct,
  isOligoMtoProduct,
  isLegacyDemoOligoCode,
  isNonPricedPipelineStatus,
  LEGACY_DEMO_OLIGO_CODES,
};

/**
 * Danh mục hàng thương mại (khóa `sales_commercial_products` cũ) lưu mỗi mặt hàng một dòng trong bảng
 * `catalog_items`, thay cho một khối JSON chứa cả danh mục. Sửa một giá chỉ ghi một dòng (trước đây ghi lại
 * cả khối ~1 MB cho 3.000 mã), không còn xung đột phiên bản giữa người dùng.
 *
 * Phía trình duyệt vẫn đọc / ghi qua /api/storage với khóa cũ; API chuyển sang bảng này.
 */
export const CATALOG_KEY = "sales_commercial_products";

type Queryable = Pick<PoolClient, "query">;

/** Trường giá thuộc các nấc người dùng không được sửa: luôn giữ giá trị đang lưu. */
function protectedPriceFields(access: CatalogAccess): string[] {
  return CATALOG_PRICE_TIERS.filter((t) => !access.editTiers.includes(t.tier)).flatMap((t) => t.fields);
}

const cleanCode = (v: any) => String(v ?? "").trim();

/**
 * Tự động suy luận phân loại thực tế khi mặt hàng đang mang phân loại mặc định chung chung
 * ("Hàng Thương Mại", "Vật tư y tế", "Sinh Phẩm & Nguyên Liệu"...) hoặc bị rơi vào mặc định "Thiết bị"
 * khi import file Excel không có cột phân loại ngành hàng.
 */
export const ABT_REVENUE_CATEGORIES_20 = [
  "Kit tách chiết",
  "Kit trên người",
  "Kit thú y",
  "Kit thủy sản",
  "Vật tư tiêu hao SHPT",
  "Tự pha",
  "Reagent",
  "Hóa chất SHPT",
  "Thiết bị SHPT",
  "Oligo",
  "PCR",
  "Hóa chất cơ bản",
  "Thiết bị cơ bản ABT",
  "Thiết bị cơ bản",
  "Kits vi sinh",
  "Kits định danh loài",
  "Tế bào học",
  "Linh kiện KT",
  "Nội thất PTN ABT",
  "Nhóm Sản Phẩm PAP-GPB",
] as const;

const OFFICIAL_20_LOWER = new Map<string, string>(
  ABT_REVENUE_CATEGORIES_20.map((name) => [normalizeVnCategoryText(name).toLowerCase(), name])
);

export function resolveActualProductCategory(item: { code?: string; name?: string; category?: string }): string {
  const cat = normalizeVnCategoryText(item?.category);
  const cUp = String(item?.code || "").trim().toUpperCase();
  const nLow = normalizeVnCategoryText(item?.name || "").toLowerCase();
  const catLow = cat.toLowerCase();

  if (OFFICIAL_20_LOWER.has(catLow)) {
    return OFFICIAL_20_LOWER.get(catLow)!;
  }

  if (isServiceProduct(item)) {
    return "Dịch vụ & Khác";
  }

  if (catLow === "oligo" || isDetailedOligoSkuCode(cUp)) {
    return "Oligo";
  }
  if (catLow === "giải pháp tự pha" || catLow === "tự pha" || /^(PIP|POP|AMP|PPP)-\d+/i.test(cUp)) {
    return "Tự pha";
  }

  const isGeneric =
    !catLow ||
    catLow === "hàng thương mại" ||
    catLow === "hàng thương mại mua ngoài" ||
    catLow === "vật tư y tế" ||
    catLow === "sinh phẩm & nguyên liệu" ||
    catLow === "vật tư & sinh phẩm" ||
    catLow === "hàng hóa";
  const isSuspectEquipmentFallback = catLow === "thiết bị";

  if (isGeneric || isSuspectEquipmentFallback) {
    // 0. Dịch vụ & Sửa chữa
    if (
      cUp === "DVSC" || cUp.startsWith("DV-") || cUp.startsWith("SVC-") ||
      ["dịch vụ", "sửa chữa", "bảo trì", "bảo dưỡng", "hiệu chuẩn", "kiểm định"].some(k => nLow.includes(k))
    ) {
      return "Dịch vụ & Khác";
    }
    // 1. Kit Tách chiết
    if (
      cUp.startsWith("EXS-") || cUp.startsWith("EXM-") || cUp.startsWith("HE-") || cUp.startsWith("HI-") || cUp.startsWith("HM-") ||
      ["toppure", "extraction", "tách chiết", "tach chiet", "purification kit", "co-extraction", "thu nhận dna", "thu nhận rna", "hạt từ tách chiết", "isolate ii"].some(k => nLow.includes(k))
    ) {
      return "Kit Tách chiết";
    }
    // 2. Kit PCR / qPCR
    if (
      cUp.startsWith("SQH-") || cUp.startsWith("SDS-") || cUp.startsWith("SDB-") || cUp.startsWith("SDV-") ||
      cUp.startsWith("SDP-") || cUp.startsWith("SDA-") || cUp.startsWith("SDC-") || cUp.startsWith("SDG-") ||
      cUp.startsWith("SDT-") || cUp.startsWith("TOPK") || cUp.startsWith("KIT-") ||
      ["topsensi", "qpcr", "real-time pcr", "realtime pcr", "pcr kit", "pcr-rdb", "genotype kit", "rt-pcr", "one-step", "master mix", "mastermix", "khuếch đại", "nucleic acid detection kit", "quantitative fluorescence diagnostic kit", "quantitative test kit", "pcr hbv", "pcr hcv", "pcr hiv"].some(k => nLow.includes(k))
    ) {
      return "PCR Kit";
    }
    // 3. Hóa chất & Sinh phẩm
    if (
      cUp.startsWith("LBC-") || cUp.startsWith("DD-") || cUp.startsWith("CH-") || cUp.startsWith("OLG-") || cUp.startsWith("PRI-") || cUp.startsWith("PRB-") || cUp.startsWith("MT-") ||
      ["oligo", "primer", "probe", "gram staining", "staining kit", "stain solution", "thuốc nhuộm", "nhuộm", "cytology", "preservation solution", "collection medium", "hóa chất", "môi trường", "agar", "broth", "buffer", "dung dịch", "chất thử", "nước cất", "nuclease-free", "nước không nuclease", "pbs", "ethanol", "methanol", "isopropanol", "chloroform", "formalin", "xylene", "cồn ", "axit ", "acid ", "taq ", "rtaq", "dntp", "enzyme", "proteinase", "rnase", "dnase", "ladder", "marker", "loading dye", "ethidium", "sybr", "chứng dương", "chứng âm", "positive control", "negative control", "thuốc thử", "kháng huyết thanh", "kháng thể", "huyết thanh", "sinh phẩm", "kit thử", "test nhanh", "assay kit", "jetseq"].some(k => nLow.includes(k))
    ) {
      return "Hóa chất & Sinh phẩm";
    }
    // 4. Vật tư tiêu hao
    if (
      cUp.startsWith("TCF") || cUp.startsWith("TCP") || cUp.startsWith("TCD") || cUp.startsWith("CS-") || cUp.startsWith("BSH") || cUp.startsWith("CAD") || cUp.startsWith("CSS") || cUp.startsWith("DIL") || cUp.startsWith("CA0") ||
      ["bình đựng mẫu", "đĩa đựng mẫu", "dĩa đựng mẫu", "ống nghiệm", "ồng nghiệm", "ống ly tâm", "ống pcr", "ống hút", "đầu côn", "đầu cone", "đầu tip", "đầu típ", "đầu tuýp", "filter tip", "pipette tip", "tuýp pcr", "tube", "plate", "strip 8", "lamel", "lammel", "phiến kính", "lam kính", "cuvette", "găng tay", "túi chứa", "que lấy mẫu", "que cấy", "tăm bông", "màng dán", "màng lọc", "đầu lọc", "phễu lọc", "cột lọc", "optical film", "sealing film", "microtube", "cryovial", "eppendorf", "falcon", "đĩa petri", "dĩa petri", "đĩa nuôi cấy", "petri", "nhựa tiêu hao", "plasticware", "bơm tiêm", "kim tiêm", "chai nhựa", "chai thủy tinh", "chai cấy mô", "lọ đựng", "hộp đựng", "hộp đầu", "hộp chứa tuýp", "hộp trữ lạnh", "khay đựng mẫu", "reagent reservoir", "lược mẫu", "vòng nhúng mô", "tấm xốp", "screw cap", "nắp vặn", "bao hấp", "bông gòn", "bông thấm", "bông không thấm", "bình tia", "can nhựa", "giấy lọc", "giấy lau", "khẩu trang", "áo choàng"].some(k => nLow.includes(k))
    ) {
      return "Vật tư tiêu hao";
    }
    // 5. Dụng cụ
    if (
      ["pipet", "pipette", "micropipette", "dụng cụ lấy mẫu", "giá đỡ", "giá để", "khay đỡ", "magnetic rack", "nhiệt kế", "ẩm kế", "đèn cồn", "cốc thấp thành", "cốc đốt", "bình tam giác", "bình định mức", "ống đong", "que trang", "kẹp ", "kéo ", "nhíp ", "timer"].some(k => nLow.includes(k))
    ) {
      return "Dụng cụ";
    }
    // 6. Chuyển đổi số
    if (["phần mềm", "lims", "bản quyền", "license", "chuyển đổi số"].some(k => nLow.includes(k))) {
      return "Chuyển đổi số";
    }
    // 7. Thiết bị
    if (
      ["máy ", "tủ ", "hệ thống ", "khúc xạ kế", "quang phổ", "ly tâm", "vortex", "nồi hấp", "bể điều nhiệt", "kính hiển vi", "cân ", "đầu đọc", "reader", "tester", "penetrometer", "thiết bị", "phụ kiện của máy", "rotor", "bộ lưu điện", "ups "].some(k => nLow.includes(k))
    ) {
      return isSuspectEquipmentFallback ? "Thiết bị" : "Thiết bị cơ bản";
    }
  }

  return cat || "Vật tư tiêu hao";
}

/** Toàn bộ danh mục theo thứ tự hiển thị (mới thêm ở trên). */
export async function readCatalog(c?: Queryable): Promise<any[]> {
  const q = c ? c.query.bind(c) : query;
  const res = await q(
    "SELECT data, FLOOR(EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS rev FROM catalog_items ORDER BY sort_order ASC, code ASC"
  );
  return res.rows
    .map((r: any) => {
      const d = r.data || {};
      return {
        ...d,
        category: resolveActualProductCategory(d),
        _rev: Number(r.rev) || 0,
      };
    })
    .filter((item: any) => !isLegacyDemoOligoCode(item.code));
}

/* ---------------- Nhật ký sửa danh mục & chặn ghi đè bằng bản cũ ---------------- */

const HISTORY_IGNORED_KEYS = new Set(["_rev", "updatedAt", "updated_at"]);

function stableStringify(v: any): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(",")}}`;
}

/** Các trường thay đổi giữa 2 bản (bỏ qua trường kỹ thuật). */
function diffCatalogFields(before: Record<string, any> | null, after: Record<string, any>): Record<string, { from: any; to: any }> {
  const out: Record<string, { from: any; to: any }> = {};
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  for (const k of keys) {
    if (HISTORY_IGNORED_KEYS.has(k)) continue;
    const a = before ? before[k] : undefined;
    const b = after ? after[k] : undefined;
    if (b === undefined) continue;
    if (stableStringify(a) !== stableStringify(b)) out[k] = { from: a ?? null, to: b ?? null };
  }
  return out;
}

function actorUsername(): string | null {
  return currentAuditActor()?.username || null;
}

async function recordCatalogHistory(
  c: Queryable,
  code: string,
  changes: Record<string, any>,
  source: string
): Promise<void> {
  if (!changes || Object.keys(changes).length === 0) return;
  const actor = currentAuditActor();
  try {
    await c.query(
      `INSERT INTO catalog_item_history (code, source, actor_username, actor_name, changes) VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [code, source.slice(0, 60), actor?.username || "system", actor?.fullName || "Hệ Thống", JSON.stringify(changes)]
    );
  } catch (e) {
    console.error("[catalog] Không ghi được nhật ký sửa danh mục:", code, (e as any)?.message || e);
  }
}

/** Số phiên bản để trình duyệt nhận biết thay đổi (đổi mỗi khi có dòng được ghi). */
export async function catalogVersion(c?: Queryable): Promise<number> {
  const q = c ? c.query.bind(c) : query;
  const r = await q("SELECT COALESCE(EXTRACT(EPOCH FROM MAX(updated_at))::bigint, 0) AS v, COUNT(*)::int AS n FROM catalog_items");
  return Number(r.rows[0]?.v || 0) + Number(r.rows[0]?.n || 0);
}

/** Mã của mục theo định danh của bản vá ("code:X" hoặc "id:Y"). */
async function codesForIdentity(c: Queryable, ident: string): Promise<string[]> {
  const i = ident.indexOf(":");
  const field = ident.slice(0, i);
  const value = ident.slice(i + 1);
  if (field === "code") return [value];
  const r = await c.query("SELECT code FROM catalog_items WHERE data->>$1 = $2", [field, value]);
  return r.rows.map((x: any) => x.code);
}

/**
 * Ghi một bản vá danh mục: thêm / sửa từng mặt hàng, xóa các mặt hàng bị bỏ.
 * `access`: quyền danh mục của người gửi. Trường giá bị ẩn (không gửi lên) giữ giá trị đang lưu.
 * Thay đổi nấc giá / thông tin không được sửa:
 *  - có `opts.rejected`: không áp dụng các trường đó (giữ bản đang lưu), ghi lại vào `opts.rejected`, phần còn lại vẫn lưu;
 *  - không có: từ chối cả lần lưu (403, không ghi gì).
 */
export async function applyCatalogPatch(
  c: Queryable,
  patch: StoragePatch,
  access: CatalogAccess = FULL_CATALOG_ACCESS,
  opts?: { conflicts?: string[]; source?: string; rejected?: CatalogRejectedChange[] }
): Promise<string[]> {
  if (patch.kind !== "array") throw new Error("Danh mục sản phẩm phải là danh sách");
  const reject = (code: string, fields: string[], reason: string) => {
    if (!opts?.rejected) throw new HttpError(403, reason);
    opts.rejected.push({ code, fields, reason });
  };
  if ((patch.deletes || []).length > 0 && !access.editInfo) {
    reject("", ["delete"], "Bạn không có quyền xóa mặt hàng khỏi Danh mục sản phẩm.");
    patch = { ...patch, deletes: [] };
  }
  const protectedFields = protectedPriceFields(access);
  const byCode = new Map<string, any>();
  const incomingRev = new Map<string, number>();
  for (const item of patch.upserts || []) {
    const code = cleanCode(item?.code);
    if (code) {
      const { _rev, ...rest } = item || {};
      incomingRev.set(code, Number(_rev) || 0);
      byCode.set(code, {
        ...rest,
        code,
        category: resolveActualProductCategory({ ...rest, code }),
      });
    }
  }

  // Bản hiện có trên máy chủ: so phiên bản (chặn bản cũ ghi đè thay đổi mới của người khác) và bỏ qua mục không đổi
  const me = actorUsername();
  const existingByCode = new Map<string, { data: any; rev: number; by: string | null }>();
  if (byCode.size > 0) {
    const cur = await c.query(
      `SELECT code, data, FLOOR(EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS rev, updated_by
         FROM catalog_items WHERE code = ANY($1::text[]) FOR UPDATE`,
      [Array.from(byCode.keys())]
    );
    for (const r of cur.rows) existingByCode.set(r.code, { data: r.data || {}, rev: Number(r.rev) || 0, by: r.updated_by || null });
  }
  const historyEntries: Array<{ code: string; changes: Record<string, any> }> = [];
  for (const [code, item] of Array.from(byCode.entries())) {
    const ex = existingByCode.get(code);
    if (!ex) {
      const r = sanitizeCatalogItemWrite(item, null, access);
      if (r.rejected.length) reject(code, r.rejected, r.reason);
      if (!r.item) {
        byCode.delete(code);
        continue;
      }
      byCode.set(code, { ...r.item, code, category: resolveActualProductCategory({ ...r.item, code }) });
      historyEntries.push({ code, changes: { _created: { from: null, to: item.name || code } } });
      continue;
    }
    const rev = incomingRev.get(code) || 0;
    const editedByOther = Boolean(ex.by) && ex.by !== "system" && ex.by !== me;
    if (rev > 0 && rev < ex.rev && editedByOther) {
      // Trình duyệt đang giữ bản cũ hơn bản người khác vừa lưu: không ghi đè
      opts?.conflicts?.push(code);
      byCode.delete(code);
      console.warn(`[catalog] Bỏ qua bản cũ của ${me || "?"} cho mã ${code} (đã được ${ex.by} sửa sau).`);
      continue;
    }
    // Chặn sửa nấc giá / thông tin không được phép; giữ nguyên các trường bị ẩn với người gửi
    const r = sanitizeCatalogItemWrite(item, ex.data, access);
    if (r.rejected.length) reject(code, r.rejected, r.reason);
    const merged = { ...r.item!, code, category: resolveActualProductCategory({ ...r.item!, code }) };
    byCode.set(code, merged);
    const changes = diffCatalogFields(ex.data, merged);
    if (Object.keys(changes).length === 0) {
      byCode.delete(code); // không có gì thay đổi: không ghi, không đổi phiên bản
      continue;
    }
    historyEntries.push({ code, changes });
  }

  const upserts = Array.from(byCode.values());
  if (upserts.length > 0) {
    // một câu lệnh cho cả lô; mục mới lên đầu danh sách (như trên trình duyệt), mục đã có giữ vị trí
    await c.query(
      `INSERT INTO catalog_items (code, data, sort_order, updated_at, updated_by)
       SELECT e->>'code', e, $2::bigint + t.ord, now(), $5 FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS t(e, ord)
       ON CONFLICT (code) DO UPDATE SET
         data = CASE WHEN $3::boolean
                     THEN (SELECT COALESCE(jsonb_object_agg(je.k, je.v), '{}'::jsonb) FROM jsonb_each(catalog_items.data) AS je(k, v) WHERE je.k = ANY($4::text[])) || EXCLUDED.data
                     ELSE EXCLUDED.data END,
         updated_at = now(),
         updated_by = EXCLUDED.updated_by`,
      [JSON.stringify(upserts), -Date.now(), protectedFields.length > 0, protectedFields, me]
    );
    for (const h of historyEntries) {
      if (byCode.has(h.code)) await recordCatalogHistory(c, h.code, h.changes, opts?.source || "catalog");
    }

    // Đồng bộ ngay các mã mới tạo / cập nhật từ Danh mục hàng hóa (catalog_items) sang bảng products của Kho
    for (const u of upserts) {
      if (isServiceProduct(u)) continue;
      const pCode = cleanCode(u.code);
      if (!pCode) continue;
      const pName = String(u.name || u.product_name || pCode).trim();
      const pCat = String(u.category || "Hàng Thương Mại").trim();
      const pMfg = String(u.brand || u.manufacturer || u.supplier || "").trim() || null;
      const pOrigin = String(u.origin || "").trim() || null;
      const pSpec = String(u.specification || "").trim() || null;
      const pUnit = String(u.unit || "Cái").trim();
      const pCost = Number(u.costPrice ?? u.cost_price ?? 0) || 0;
      const pStd = Number(u.price ?? u.standard_price ?? u.listPrice ?? 0) || 0;
      const pStorage = String(u.storageCondition || u.storage_condition || "15-25°C (Nhiệt độ phòng)").trim();
      await c.query(
        `INSERT INTO products (code, name, category, manufacturer, origin, specification, unit, cost_price, standard_price, storage_condition)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (code) DO UPDATE SET
           name = COALESCE(NULLIF(EXCLUDED.name, ''), products.name),
           category = COALESCE(NULLIF(EXCLUDED.category, ''), products.category),
           manufacturer = COALESCE(EXCLUDED.manufacturer, products.manufacturer),
           origin = COALESCE(EXCLUDED.origin, products.origin),
           specification = COALESCE(EXCLUDED.specification, products.specification),
           unit = COALESCE(NULLIF(EXCLUDED.unit, ''), products.unit),
           cost_price = CASE WHEN EXCLUDED.cost_price > 0 THEN EXCLUDED.cost_price ELSE products.cost_price END,
           standard_price = CASE WHEN EXCLUDED.standard_price > 0 THEN EXCLUDED.standard_price ELSE products.standard_price END,
           storage_condition = COALESCE(NULLIF(EXCLUDED.storage_condition, ''), products.storage_condition)`,
        [pCode, pName, pCat, pMfg, pOrigin, pSpec, pUnit, pCost, pStd, pStorage]
      );
    }
  }
  const delCodes: string[] = [];
  for (const ident of patch.deletes || []) delCodes.push(...(await codesForIdentity(c, ident)));
  if (delCodes.length > 0) await c.query("DELETE FROM catalog_items WHERE code = ANY($1::text[])", [delCodes]);
  return [...byCode.keys(), ...delCodes];
}

/**
 * Ghi đè cả danh sách (trình duyệt cũ / trường hợp không lập được bản vá). `canDelete` = được xóa các mã
 * không còn trong danh sách; nếu không thì chỉ thêm / sửa.
 */
export async function replaceCatalog(
  c: Queryable,
  items: any[],
  canDelete: boolean,
  access: CatalogAccess = FULL_CATALOG_ACCESS,
  rejected?: CatalogRejectedChange[]
): Promise<void> {
  const byCode = new Map<string, any>();
  for (const it of items) { const code = cleanCode(it?.code); if (code) byCode.set(code, { ...it, code }); }
  const upserts = Array.from(byCode.values());
  let deletes: string[] = [];
  if (canDelete) {
    const existing = (await c.query("SELECT code FROM catalog_items")).rows.map((r: any) => r.code);
    deletes = existing.filter((code: string) => !byCode.has(code)).map((code: string) => `code:${code}`);
  }
  await applyCatalogPatch(c, { kind: "array", upserts, deletes, order: [] } as any, access, { rejected });
}

/**
 * Thêm mặt hàng mới về từ kho / PO; nếu mặt hàng đã tồn tại trong danh mục mà phiếu nhập kho / lô mới
 * có Đơn giá nhập (costPrice > 0) hoặc Giá bán mới (price > 0) thì tự động cập nhật Giá vốn hiện hành
 * (kèm lưu previousCostPrice nếu giá nhập thay đổi) và Giá bán (nếu có điền).
 */
export async function appendCatalogEntry(c: Queryable, entry: Record<string, any>): Promise<void> {
  const code = cleanCode(entry?.code);
  if (!code || isLegacyDemoOligoCode(code)) return;
  const isSvc = isServiceProduct({ ...entry, code });
  const explicitDealerPrices = Boolean(entry?.explicitDealerPrices);
  const { explicitDealerPrices: _dropFlag, ...cleanEntry } = entry || {};
  const resolvedCategory = resolveActualProductCategory({ ...cleanEntry, code });
  const initialPayload = isSvc
    ? { ...cleanEntry, code, category: resolvedCategory, costPrice: 0, price: 0, priceDealer1: 0, priceDealer2: 0, leadTime: "Theo phát sinh thực tế" }
    : { ...cleanEntry, code, category: resolvedCategory };
  const ins = await c.query(
    `INSERT INTO catalog_items (code, data, sort_order, updated_at) VALUES ($1, $2::jsonb, $3, now())
     ON CONFLICT (code) DO NOTHING
     RETURNING code`,
    [code, JSON.stringify(initialPayload), -Date.now()]
  );
  if ((ins.rowCount || 0) > 0) return;

  // Dịch vụ sửa chữa mỗi lần mỗi giá theo thực tế -> không ghi đè giá của 1 lần phát sinh vào danh mục chuẩn
  const newCost = isSvc ? 0 : (Number(cleanEntry?.costPrice ?? cleanEntry?.cost_price) || 0);
  const rawPrice = cleanEntry?.price ?? cleanEntry?.standard_price;
  const newPrice = isSvc ? 0 : (Number(rawPrice) || 0);
  const newStorage = String(cleanEntry?.storageCondition ?? cleanEntry?.storage_condition ?? "").trim();

  const existingRes = await c.query("SELECT data FROM catalog_items WHERE code = $1", [code]);
  if (existingRes.rows.length === 0) return;
  const curData = existingRes.rows[0]?.data || {};
  const patch: Record<string, any> = {};

  const curCatResolved = resolveActualProductCategory({ ...curData, code });
  if (resolvedCategory && resolvedCategory !== "Hàng Thương Mại" && (!curData.category || curData.category !== curCatResolved)) {
    patch.category = resolvedCategory;
  } else if (curData.category && curData.category !== curCatResolved) {
    patch.category = curCatResolved;
  }

  for (const field of ["name", "specification", "unit", "subCategory", "leadTime", "supplier", "brand", "notes"] as const) {
    const val = cleanEntry?.[field];
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      patch[field] = String(val).trim();
    }
  }

  if (newCost > 0) {
    const oldCost = Number(curData.costPrice ?? curData.cost_price) || 0;
    if (oldCost > 0 && oldCost !== newCost) {
      patch.previousCostPrice = oldCost;
      patch.costChangedAt = new Date().toISOString();
    }
    patch.costPrice = newCost;
  }
  if (!isSvc && (newPrice > 0 || explicitDealerPrices)) {
    const oldPrice = Number(curData.price) || 0;
    // Giá bán là dữ liệu của danh mục: phiếu nhập kho / PO KHÔNG ghi đè giá bán đã có trừ khi nhập danh mục Excel (explicitDealerPrices / overwriteCatalogMeta)
    if (oldPrice <= 0 || explicitDealerPrices || entry?.overwriteCatalogMeta === true) {
      if (oldPrice > 0 && newPrice > 0 && oldPrice !== newPrice) {
        patch.previousPrice = oldPrice;
      }
      if (newPrice > 0 || rawPrice !== undefined) {
        patch.price = newPrice;
      }
      const d1Raw = cleanEntry?.priceDealer1 !== undefined ? Number(cleanEntry.priceDealer1) || 0 : undefined;
      const d2Raw = cleanEntry?.priceDealer2 !== undefined ? Number(cleanEntry.priceDealer2) || 0 : undefined;
      if (explicitDealerPrices) {
        if (d1Raw !== undefined) patch.priceDealer1 = d1Raw;
        if (d2Raw !== undefined) patch.priceDealer2 = d2Raw;
      } else if (newPrice > 0) {
        patch.priceDealer1 = d1Raw || Math.round(newPrice * 0.85);
        patch.priceDealer2 = d2Raw || Math.round(newPrice * 0.8);
      }
    }
  }
  if (newStorage && !curData.storageCondition) {
    patch.storageCondition = newStorage;
  }

  if (Object.keys(patch).length > 0) {
    await c.query(
      "UPDATE catalog_items SET data = data || $2::jsonb, updated_at = now(), updated_by = $3 WHERE code = $1",
      [code, JSON.stringify(patch), actorUsername()]
    );
    await recordCatalogHistory(
      c,
      code,
      diffCatalogFields(curData, patch),
      entry?.overwriteCatalogMeta === true ? "excel_import" : "inbound"
    );
  }
}

/** Cập nhật vài trường của một mặt hàng (vd. giá sửa từ trang Kho / Kinh doanh). */
export async function mergeCatalogFields(
  c: Queryable | null,
  code: string,
  fields: Record<string, any>,
  access: CatalogAccess = FULL_CATALOG_ACCESS
): Promise<boolean> {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) clean[k] = v;
  const q = c ? c.query.bind(c) : query;
  const cur = await q("SELECT data FROM catalog_items WHERE code = $1", [cleanCode(code)]);
  const curData = cur.rows[0]?.data;
  if (curData) {
    // Chỉ cho đổi các nấc giá / thông tin người gọi được sửa
    const check = checkCatalogItemWrite({ ...curData, ...clean }, curData, access);
    if (!check.ok) throw new HttpError(403, check.reason);
    // Trường người gọi không được sửa (vd. phân loại khi không có quyền sửa thông tin): giữ giá trị đang lưu
    for (const k of Object.keys(clean)) {
      if (check.item[k] === undefined) delete clean[k];
      else clean[k] = check.item[k];
    }
  }
  const r = await q(
    "UPDATE catalog_items SET data = data || $2::jsonb, updated_at = now(), updated_by = $3 WHERE code = $1",
    [cleanCode(code), JSON.stringify(clean), actorUsername()]
  );
  if ((r.rowCount || 0) > 0) {
    await recordCatalogHistory({ query: q } as any, cleanCode(code), diffCatalogFields(cur.rows[0]?.data || {}, clean), "price_update");
  }
  return (r.rowCount || 0) > 0;
}
