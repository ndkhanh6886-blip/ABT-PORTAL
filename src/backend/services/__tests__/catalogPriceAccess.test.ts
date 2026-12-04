import { beforeEach, describe, expect, it, vi } from "vitest";

/* ---------- DB giả cho applyCatalogPatch / mergeCatalogFields ---------- */
type Call = { sql: string; params: any[] };
const calls: Call[] = [];
let storedRows: Record<string, any> = {};

vi.mock("@/backend/db/db", () => {
  class HttpError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
      this.name = "HttpError";
    }
  }
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (sql.includes("FROM catalog_items WHERE code = ANY") && sql.includes("FOR UPDATE")) {
      const codes: string[] = params[0] || [];
      return {
        rows: codes.filter((c) => storedRows[c]).map((c) => ({ code: c, data: storedRows[c], rev: 1000, updated_by: "someone" })),
      };
    }
    if (sql.startsWith("SELECT data FROM catalog_items WHERE code = $1")) {
      const d = storedRows[params[0]];
      return { rows: d ? [{ data: d }] : [] };
    }
    if (sql.includes("UPDATE catalog_items SET data = data ||")) return { rows: [], rowCount: storedRows[params[0]] ? 1 : 0 };
    return { rows: [], rowCount: 0 };
  });
  return {
    query,
    currentAuditActor: () => ({ username: "tester", fullName: "Tester" }),
    HttpError,
  };
});

import { hasPermission } from "@/backend/services/permissions";
import { applyCatalogPatch, mergeCatalogFields, type CatalogRejectedChange } from "@/backend/services/catalogStore";
import {
  FULL_CATALOG_ACCESS,
  checkCatalogItemWrite,
  deriveCatalogDefaults,
  filterCatalogForRead,
  resolveCatalogAccess,
  sanitizeCatalogItemWrite,
  type CatalogAccess,
} from "@/shared/catalogPriceAccess";

const accessOf = (user: any) => resolveCatalogAccess((k) => hasPermission(user, k), hasPermission(user, "settings.view"));

const ITEM = {
  code: "SQH-115",
  name: "TopSENSI HPV Kit",
  specification: "50 test/hộp",
  unit: "Hộp",
  category: "PCR Kit",
  costPrice: 1500000,
  previousCostPrice: 1400000,
  price: 2800000,
  priceDealer1: 2380000,
  priceDealer2: 2240000,
};

const access = (a: Partial<CatalogAccess>): CatalogAccess => ({
  view: true,
  readData: true,
  editInfo: false,
  viewTiers: [],
  editTiers: [],
  ...a,
});

describe("Quyền Danh mục sản phẩm — mặc định giữ tương thích", () => {
  it("Quản trị viên: toàn quyền mọi nấc giá", () => {
    const a = accessOf({ username: "admin", role: "admin", permissions: {} });
    expect(a.view && a.editInfo).toBe(true);
    expect(a.viewTiers.sort()).toEqual(["cost", "dealer1", "dealer2", "retail"]);
    expect(a.editTiers.sort()).toEqual(["cost", "dealer1", "dealer2", "retail"]);
  });

  it("Admin không bị chặn kể cả khi tick tắt (vai trò admin luôn toàn quyền)", () => {
    const a = accessOf({ username: "boss", role: "director", permissions: { "catalog.price.view.cost": false } });
    expect(a.viewTiers).toContain("cost");
  });

  it("Nhân viên KD (chỉ sales.view): mở màn Danh mục, sửa thông tin và 3 nấc giá bán, không thấy giá vốn", () => {
    const u = { username: "kd01", role: "sales", department: "Kinh doanh", permissions: { "sales.view": true, "warehouse.view_cost_price": false } };
    const a = accessOf(u);
    expect(a.view).toBe(true);
    expect(a.editInfo).toBe(true);
    expect(a.viewTiers.sort()).toEqual(["dealer1", "dealer2", "retail"]);
    expect(a.editTiers.sort()).toEqual(["dealer1", "dealer2", "retail"]);
  });

  it("KD có quyền cũ Xem Giá Vốn: xem và sửa luôn giá vốn như trước", () => {
    const u = { username: "kd02", role: "sales", permissions: { "sales.view": true, "warehouse.view_cost_price": true } };
    const a = accessOf(u);
    expect(a.viewTiers).toContain("cost");
    expect(a.editTiers).toContain("cost");
  });

  it("Nhân viên Kho (không sales.view): không mở màn Danh mục nhưng vẫn tải dữ liệu nền với giá bán như trước, không sửa", () => {
    const u = { username: "kho01", role: "warehouse", department: "Kho", permissions: { "warehouse.view": true, "warehouse.view_cost_price": false, "sales.view": false } };
    const a = accessOf(u);
    expect(a.view).toBe(false);
    expect(a.readData).toBe(true);
    expect(a.viewTiers.sort()).toEqual(["dealer1", "dealer2", "retail"]);
    expect(a.editInfo).toBe(false);
    expect(a.editTiers).toEqual([]);
  });

  it("Nhân sự ngoài KD được cấp riêng: sửa thông tin nhưng không thấy giá", () => {
    const u = {
      username: "qa01",
      role: "qa_qc",
      department: "QA",
      permissions: {
        "sales.view": false,
        "warehouse.view": false,
        "catalog.view": true,
        "catalog.edit_info": true,
        "catalog.price.view.cost": false,
        "catalog.price.view.retail": false,
        "catalog.price.view.dealer1": false,
        "catalog.price.view.dealer2": false,
        "catalog.price.edit.cost": false,
        "catalog.price.edit.retail": false,
        "catalog.price.edit.dealer1": false,
        "catalog.price.edit.dealer2": false,
      },
    };
    const a = accessOf(u);
    expect(a.view).toBe(true);
    expect(a.editInfo).toBe(true);
    expect(a.viewTiers).toEqual([]);
    expect(a.editTiers).toEqual([]);
  });

  it("Cấp sửa một nấc giá thì tự được xem nấc đó", () => {
    const u = { username: "x", role: "staff", permissions: { "catalog.view": true, "catalog.price.view.dealer1": false, "catalog.price.edit.dealer1": true } };
    const a = accessOf(u);
    expect(a.viewTiers).toContain("dealer1");
    expect(a.editTiers).toEqual(["dealer1"]);
  });

  it("deriveCatalogDefaults: mẫu có sales.view -> bật quyền danh mục; mẫu Kho -> không mở màn Danh mục", () => {
    const kd = deriveCatalogDefaults({ "sales.view": true });
    expect(kd["catalog.view"]).toBe(true);
    expect(kd["catalog.price.edit.retail"]).toBe(true);
    expect(kd["catalog.price.view.cost"]).toBe(false);
    const kho = deriveCatalogDefaults({ "warehouse.view": true });
    expect(kho["catalog.view"]).toBe(false);
    expect(kho["catalog.price.view.retail"]).toBe(true);
    expect(kho["catalog.price.edit.retail"]).toBe(false);
    expect(deriveCatalogDefaults({ "*": true })["catalog.price.edit.cost"]).toBe(true);
  });
});

describe("Lọc giá khi đọc", () => {
  it("chỉ trả về các nấc được xem (kể cả giá trước đó của nấc bị ẩn)", () => {
    const [out] = filterCatalogForRead([ITEM], access({ viewTiers: ["dealer1"] }));
    expect(out).not.toHaveProperty("costPrice");
    expect(out).not.toHaveProperty("previousCostPrice");
    expect(out).not.toHaveProperty("price");
    expect(out).not.toHaveProperty("priceDealer2");
    expect(out.priceDealer1).toBe(2380000);
    expect(out.name).toBe(ITEM.name);
  });

  it("đủ quyền: giữ nguyên", () => {
    expect(filterCatalogForRead([ITEM], FULL_CATALOG_ACCESS)[0]).toBe(ITEM);
  });
});

describe("Chặn sửa trái quyền (hàm thuần)", () => {
  it("chỉ sửa thông tin: đổi tên được, giá bị ẩn được giữ nguyên", () => {
    const a = access({ editInfo: true });
    const incoming = { code: ITEM.code, name: "Tên mới", specification: ITEM.specification, unit: ITEM.unit, category: ITEM.category };
    const r = checkCatalogItemWrite(incoming, ITEM, a);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.item.name).toBe("Tên mới");
      expect(r.item.costPrice).toBe(ITEM.costPrice);
      expect(r.item.price).toBe(ITEM.price);
      expect(r.item.priceDealer2).toBe(ITEM.priceDealer2);
    }
  });

  it("chỉ sửa thông tin: gửi giá mới -> từ chối", () => {
    const r = checkCatalogItemWrite({ ...ITEM, price: 1 }, ITEM, access({ editInfo: true, viewTiers: ["retail"] }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.fields).toEqual(["price"]);
      expect(r.reason).toContain("Giá niêm yết End User");
    }
  });

  it("xem giá nhưng không sửa: gửi lại đúng giá đang lưu thì không coi là sửa", () => {
    const r = checkCatalogItemWrite({ ...ITEM, name: "Đổi tên" }, ITEM, access({ editInfo: true, viewTiers: ["cost", "retail", "dealer1", "dealer2"] }));
    expect(r.ok).toBe(true);
  });

  it("chỉ sửa giá Đại lý 1: đổi tên -> từ chối; đổi Dealer 2 -> từ chối; đổi Dealer 1 -> được", () => {
    const a = access({ viewTiers: ["dealer1", "dealer2"], editTiers: ["dealer1"] });
    expect(checkCatalogItemWrite({ ...ITEM, name: "X" }, ITEM, a).ok).toBe(false);
    expect(checkCatalogItemWrite({ ...ITEM, priceDealer2: 1 }, ITEM, a).ok).toBe(false);
    const ok = checkCatalogItemWrite({ code: ITEM.code, name: ITEM.name, priceDealer1: 2000000, priceDealer2: ITEM.priceDealer2 }, ITEM, a);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.item.priceDealer1).toBe(2000000);
      expect(ok.item.costPrice).toBe(ITEM.costPrice); // bị ẩn -> giữ
      expect(ok.item.specification).toBe(ITEM.specification); // không gửi, không có quyền sửa thông tin -> giữ
    }
  });

  it("không có quyền sửa thông tin: không được thêm mặt hàng mới", () => {
    const r = sanitizeCatalogItemWrite({ code: "NEW-1", name: "Mới" }, null, access({ editTiers: ["retail"], viewTiers: ["retail"] }));
    expect(r.item).toBeNull();
    expect(r.rejected).toEqual(["code"]);
  });

  it("thêm mặt hàng mới: nấc giá không được sửa để trống thì bỏ qua, có giá trị thì từ chối", () => {
    const a = access({ editInfo: true, editTiers: ["retail"], viewTiers: ["retail"] });
    const blank = sanitizeCatalogItemWrite({ code: "NEW-1", name: "Mới", price: 100, costPrice: 0, priceDealer1: "" }, null, a);
    expect(blank.rejected).toEqual([]);
    expect(blank.item).toEqual({ code: "NEW-1", name: "Mới", price: 100 });
    const withCost = sanitizeCatalogItemWrite({ code: "NEW-2", name: "Mới", costPrice: 5 }, null, a);
    expect(withCost.rejected).toEqual(["costPrice"]);
    expect(withCost.item).not.toHaveProperty("costPrice");
  });
});

describe("applyCatalogPatch / mergeCatalogFields (máy chủ)", () => {
  beforeEach(() => {
    calls.length = 0;
    storedRows = { [ITEM.code]: { ...ITEM } };
  });

  const insertCall = () => calls.find((c) => c.sql.includes("INSERT INTO catalog_items"));

  it("chế độ chặt (không truyền rejected): sửa nấc giá không được phép -> 403, không ghi gì", async () => {
    const a = access({ editInfo: true, viewTiers: ["retail"] });
    await expect(
      applyCatalogPatch({ query: (await import("@/backend/db/db")).query } as any, { kind: "array", upserts: [{ ...ITEM, price: 1 }], deletes: [], order: [] } as any, a)
    ).rejects.toMatchObject({ status: 403 });
    expect(insertCall()).toBeUndefined();
  });

  it("chế độ đồng bộ: bỏ thay đổi trái quyền, vẫn lưu phần được phép, giữ giá bị ẩn", async () => {
    const { query } = await import("@/backend/db/db");
    const rejected: CatalogRejectedChange[] = [];
    const a = access({ editInfo: true, viewTiers: ["retail"] });
    // người dùng thấy Giá End User (không được sửa), không thấy giá vốn / đại lý
    const incoming = { code: ITEM.code, name: "Tên mới", specification: ITEM.specification, unit: ITEM.unit, category: ITEM.category, price: 999 };
    await applyCatalogPatch({ query } as any, { kind: "array", upserts: [incoming], deletes: [], order: [] } as any, a, { rejected });
    expect(rejected).toHaveLength(1);
    expect(rejected[0].fields).toEqual(["price"]);
    const ins = insertCall();
    expect(ins).toBeDefined();
    const written = JSON.parse(ins!.params[0])[0];
    expect(written.name).toBe("Tên mới");
    expect(written.price).toBe(ITEM.price);
    expect(written.costPrice).toBe(ITEM.costPrice);
    expect(written.priceDealer1).toBe(ITEM.priceDealer1);
    // các trường giá của nấc không được sửa được giữ ở tầng SQL nếu có ghi đè đồng thời
    expect(ins!.params[2]).toBe(true);
    expect(ins!.params[3]).toEqual(expect.arrayContaining(["costPrice", "price", "priceDealer1", "priceDealer2"]));
  });

  it("không có quyền sửa thông tin: lệnh xóa bị bỏ (đồng bộ) hoặc 403 (chặt)", async () => {
    const { query } = await import("@/backend/db/db");
    const a = access({ editTiers: ["retail"], viewTiers: ["retail"] });
    const rejected: CatalogRejectedChange[] = [];
    await applyCatalogPatch({ query } as any, { kind: "array", upserts: [], deletes: [`code:${ITEM.code}`], order: [] } as any, a, { rejected });
    expect(rejected[0].fields).toEqual(["delete"]);
    expect(calls.some((c) => c.sql.startsWith("DELETE FROM catalog_items"))).toBe(false);
    await expect(
      applyCatalogPatch({ query } as any, { kind: "array", upserts: [], deletes: [`code:${ITEM.code}`], order: [] } as any, a)
    ).rejects.toMatchObject({ status: 403 });
  });

  it("toàn quyền: ghi như trước, không giữ trường nào", async () => {
    const { query } = await import("@/backend/db/db");
    await applyCatalogPatch({ query } as any, { kind: "array", upserts: [{ ...ITEM, costPrice: 1 }], deletes: [], order: [] } as any, FULL_CATALOG_ACCESS);
    const ins = insertCall()!;
    expect(JSON.parse(ins.params[0])[0].costPrice).toBe(1);
    expect(ins.params[2]).toBe(false);
  });

  it("mergeCatalogFields (API sửa giá): nấc không được sửa -> 403; nấc được sửa -> ghi", async () => {
    const a = access({ viewTiers: ["retail", "dealer1"], editTiers: ["dealer1"] });
    await expect(mergeCatalogFields(null, ITEM.code, { price: 1 }, a)).rejects.toMatchObject({ status: 403 });
    expect(calls.some((c) => c.sql.includes("UPDATE catalog_items SET data = data ||"))).toBe(false);
    await mergeCatalogFields(null, ITEM.code, { priceDealer1: 2000000, price: ITEM.price }, a);
    const upd = calls.find((c) => c.sql.includes("UPDATE catalog_items SET data = data ||"))!;
    expect(JSON.parse(upd.params[1])).toEqual({ priceDealer1: 2000000, price: ITEM.price });
  });
});
