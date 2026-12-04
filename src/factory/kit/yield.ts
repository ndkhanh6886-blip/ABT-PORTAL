/**
 * Hiệu suất mẻ Kit (%) = SL Kit đạt QC ÷ SL kế hoạch.
 *
 * Mẫu QC và mẫu lưu KHÔNG cộng vào: chúng thường được đếm theo đơn vị nhỏ hơn (ống / test lấy từ trong bộ)
 * và đã nằm trong số Kit làm ra. Cộng vào từng cho ra 200% (2 + 2 mẫu trên kế hoạch 2) hay 2000%
 * (1 + 11 + 8 trên kế hoạch 1) và mở Sai lệch giả.
 */
export function kitBatchYieldPct(goodQty: unknown, plannedQty: unknown): number {
  const planned = Number(plannedQty);
  const good = Number(goodQty);
  if (!(planned > 0) || !Number.isFinite(good)) return 0;
  return Math.round((good / planned) * 10000) / 100;
}
