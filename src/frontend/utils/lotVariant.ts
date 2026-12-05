/**
 * So khớp biến thể của lô thành phẩm với dòng đơn nội bộ khi xuất giao.
 *
 * Cùng một mã nhà máy (vd HI-612.A) có nhiều biến thể vật lý khác nhau:
 * - Kit tách chiết máy: mã phụ (B32, T32, KF...) = bộ vật tư cấp kèm được đóng vào lô. Số lô mang đuôi mã phụ
 *   (vd B2611001.B32) và lệnh sản xuất lưu `accessory_set`.
 * - Kit qPCR: dạng cung cấp (chia sẵn / có IC). Số lô mang hậu tố (vd B2611001.C.IC.T02) và lệnh sản xuất lưu `supply_form`.
 *
 * Biến thể của lô lấy từ lệnh sản xuất sinh ra lô (nếu có), nếu không thì đọc từ đuôi số lô.
 */
import { EXTRACTION_ACCESSORY_GROUPS, findAccessorySet } from "./extractionAccessories";

export type LotSupplyForm =
  | "NO_SPLIT_NO_IC"
  | "NO_SPLIT_WITH_IC"
  | "SPLIT_NO_IC"
  | "SPLIT_WITH_IC"
  | "NO_SPLIT_RP"
  | "SPLIT_RP";

export const SUPPLY_FORM_SHORT_LABEL: Record<LotSupplyForm, string> = {
  NO_SPLIT_NO_IC: "không chia, không IC",
  NO_SPLIT_WITH_IC: "không chia, sẵn IC",
  SPLIT_NO_IC: "chia sẵn, không IC",
  SPLIT_WITH_IC: "chia sẵn, sẵn IC",
  NO_SPLIT_RP: "không chia, IC nội sinh (RP)",
  SPLIT_RP: "chia sẵn, IC nội sinh (RP)",
};

const SUPPLY_FORMS = new Set<string>(Object.keys(SUPPLY_FORM_SHORT_LABEL));
const TUBE_CODES = new Set(["T02", "T01", "S02", "S01", "LQ02", "MIC", "R01", "LP02"]);
const DEMO_TOKEN = /^(DM\d*|DEMO)$/;

/** Mọi mã phụ đã khai báo (dài trước để "T6.2" thắng "T6"... khi so đuôi số lô). */
const ACCESSORY_VARIANTS_DESC: string[] = Array.from(
  new Set(EXTRACTION_ACCESSORY_GROUPS.flatMap((g) => g.sets.map((s) => s.variant.toUpperCase())))
).sort((a, b) => b.length - a.length);

const norm = (v: unknown) => String(v ?? "").trim().toUpperCase();

/** Đọc biến thể từ số lô: đuôi mã phụ kit tách chiết và dạng cung cấp kit qPCR. */
export function parseLotVariant(lotCode: unknown): { accessoryVariant: string | null; supplyForm: LotSupplyForm | null } {
  const segs = norm(lotCode).split(".").filter(Boolean);
  if (segs.length > 1 && DEMO_TOKEN.test(segs[segs.length - 1])) segs.pop();
  const rest = segs.slice(1);
  if (rest.length === 0) return { accessoryVariant: null, supplyForm: null };

  const body = rest.join(".");
  const accessoryVariant = ACCESSORY_VARIANTS_DESC.find((v) => body === v || body.endsWith(`.${v}`)) ?? null;

  const last = rest[rest.length - 1];
  const tube = TUBE_CODES.has(last);
  const mid = (tube ? rest.slice(0, -1) : rest).join(".");
  let supplyForm: LotSupplyForm | null = null;
  if (mid === "C.RP" || mid === "RP.C") supplyForm = "SPLIT_RP";
  else if (mid === "RP") supplyForm = "NO_SPLIT_RP";
  else if (mid === "C.IC" || mid === "IC.C") supplyForm = "SPLIT_WITH_IC";
  else if (mid === "C") supplyForm = "SPLIT_NO_IC";
  else if (mid === "IC") supplyForm = "NO_SPLIT_WITH_IC";
  else if (mid === "" && tube) supplyForm = "NO_SPLIT_NO_IC";

  return { accessoryVariant, supplyForm };
}

/**
 * Mã vật tư "song sinh" mang đuôi mã phụ của dòng đặt, vd dòng HI-007.A + bộ vật tư B32 → HI-007.A-B32 / HI-007.A.B32.
 * Đúng thiết kế thì lô B32 nằm trên mã chính (đuôi số lô .B32), nhưng một số lô đã được sản xuất trên mã riêng như vậy:
 * khi xuất giao, dòng mã phụ được chọn cả lô của mã song sinh.
 */
export function variantTwinItemCodes(itemCode: unknown, accessorySet: unknown): string[] {
  const base = norm(itemCode);
  const variant = norm(accessorySet ? findAccessorySet(String(accessorySet))?.variant : "");
  if (!base || !variant) return [];
  return [`${base}-${variant}`, `${base}.${variant}`];
}

export function isVariantTwinItem(lineItemCode: unknown, accessorySet: unknown, candidateItemCode: unknown): boolean {
  return variantTwinItemCodes(lineItemCode, accessorySet).includes(norm(candidateItemCode));
}

export interface LineVariant {
  accessory_set?: string | null;
  supply_form?: string | null;
}

export interface LotVariantSource {
  lot_code?: string | null;
  /** Mã phụ trên lệnh sản xuất sinh ra lô (khóa "HI.A:B32"). */
  accessory_set?: string | null;
  /** Dạng cung cấp trên lệnh sản xuất sinh ra lô. */
  supply_form?: string | null;
}

export type LotVariantStatus = "MATCH" | "MISMATCH" | "UNKNOWN" | "NOT_APPLICABLE";

export interface LotVariantMatch {
  status: LotVariantStatus;
  /** Biến thể dòng đặt, vd "Mã phụ B32" / "chia sẵn, sẵn IC". */
  expected: string | null;
  /** Biến thể của lô (null = lô không mang biến thể). */
  actual: string | null;
  message: string | null;
}

const accessoryVariantOf = (key: unknown): string | null => {
  const k = norm(key);
  if (!k) return null;
  return findAccessorySet(k)?.variant.toUpperCase() ?? (k.includes(":") ? k.split(":").pop() || null : k);
};

/** Dòng đặt biến thể nào (null = dòng không yêu cầu biến thể). */
export function lineVariantLabel(line: LineVariant): string | null {
  const acc = accessoryVariantOf(line.accessory_set);
  if (acc) return `Mã phụ ${acc}`;
  const sf = norm(line.supply_form);
  if (SUPPLY_FORMS.has(sf)) return SUPPLY_FORM_SHORT_LABEL[sf as LotSupplyForm];
  return null;
}

/**
 * Lô có đúng biến thể dòng đặt không.
 * - Dòng có mã phụ: lô phải mang đúng mã phụ đó; lô mã chính (không đuôi, không mã phụ trên lệnh SX) là KHÁC biến thể
 *   vì không có bộ vật tư cấp kèm.
 * - Dòng qPCR có dạng cung cấp: lô phải cùng dạng; lô không suy ra được dạng thì là UNKNOWN (chỉ cảnh báo).
 */
export function matchLotVariant(line: LineVariant, lot: LotVariantSource): LotVariantMatch {
  const code = String(lot.lot_code ?? "").trim() || "—";
  const parsed = parseLotVariant(lot.lot_code);

  const wantAcc = accessoryVariantOf(line.accessory_set);
  if (wantAcc) {
    const gotAcc = accessoryVariantOf(lot.accessory_set) ?? parsed.accessoryVariant;
    const expected = `Mã phụ ${wantAcc}`;
    if (gotAcc === wantAcc) return { status: "MATCH", expected, actual: expected, message: null };
    return {
      status: "MISMATCH",
      expected,
      actual: gotAcc ? `Mã phụ ${gotAcc}` : null,
      message: gotAcc
        ? `Lô ${code} là mã phụ ${gotAcc}, dòng đặt mã phụ ${wantAcc}.`
        : `Lô ${code} là lô mã chính (không kèm bộ vật tư mã phụ), dòng đặt mã phụ ${wantAcc}.`,
    };
  }

  const wantSf = norm(line.supply_form);
  if (SUPPLY_FORMS.has(wantSf)) {
    const expected = SUPPLY_FORM_SHORT_LABEL[wantSf as LotSupplyForm];
    const lotSf = norm(lot.supply_form);
    const gotSf = (SUPPLY_FORMS.has(lotSf) ? (lotSf as LotSupplyForm) : null) ?? parsed.supplyForm;
    if (!gotSf) {
      return { status: "UNKNOWN", expected, actual: null, message: `Lô ${code} không xác định được dạng cung cấp, dòng đặt ${expected}.` };
    }
    const actual = SUPPLY_FORM_SHORT_LABEL[gotSf];
    if (gotSf === wantSf) return { status: "MATCH", expected, actual, message: null };
    return { status: "MISMATCH", expected, actual, message: `Lô ${code} là dạng ${actual}, dòng đặt ${expected}.` };
  }

  return { status: "NOT_APPLICABLE", expected: null, actual: null, message: null };
}
