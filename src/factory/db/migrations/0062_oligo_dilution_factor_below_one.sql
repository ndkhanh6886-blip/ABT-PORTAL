-- 0062_oligo_dilution_factor_below_one.sql
-- Hệ số trong công thức Đo OD (Tổng OD = A260 × hệ số × thể tích (mL) / cuvet) được phép nhỏ hơn 1:
-- phòng Oligo dùng hệ số quy đổi theo thể tích đưa về (VD 0,89), trước đây bị chặn bởi CHECK (dilution_factor >= 1).
-- Giữ 4 chữ số thập phân để không làm tròn hệ số như 0,885.

ALTER TABLE oligo.post_process DROP CONSTRAINT IF EXISTS post_process_dilution_factor_check;
ALTER TABLE oligo.post_process ALTER COLUMN dilution_factor TYPE numeric(12,4);
ALTER TABLE oligo.post_process ADD CONSTRAINT post_process_dilution_factor_check CHECK (dilution_factor > 0);
