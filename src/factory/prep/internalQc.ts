/**
 * Hóa chất tự pha của phòng Oligo (lô `inv.lot.origin = 'PREPARATION'` sinh từ công thức pha chế
 * `prep.formula.dept_scope = 'OLIGO'`) do chính phòng Oligo tự QC nội bộ — bấm "Xác nhận QC" ở
 * Nhật ký pha chế (`confirmPreparationQc`). Các lô này KHÔNG đi qua phòng QC: không vào hàng đợi
 * Tiếp nhận QC và không được lập phiếu IPQC.
 */
export const INTERNAL_QC_PREP_SCOPES = ["OLIGO"] as const;

/**
 * SQL điều kiện "lô `alias` là lô pha chế do phòng tự QC nội bộ" (dùng trong WHERE / NOT (...)).
 * `alias` là bí danh bảng `inv.lot` trong truy vấn gọi.
 */
export function internalQcPrepLotSql(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Bí danh bảng không hợp lệ: ${alias}`);
  const scopes = INTERNAL_QC_PREP_SCOPES.map((s) => `'${s}'`).join(", ");
  return `(${alias}.origin = 'PREPARATION' AND EXISTS (
            SELECT 1 FROM prep.preparation ipq_p
              JOIN prep.formula ipq_f ON ipq_f.id = ipq_p.formula_id
             WHERE ipq_p.lot_id = ${alias}.id
               AND ipq_f.dept_scope IN (${scopes})
          ))`;
}
