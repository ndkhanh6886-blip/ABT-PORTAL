-- Dọn dữ liệu (CHẠY TAY, KHÔNG phải migration tự động): hóa chất tự pha của phòng Oligo
-- (lô inv.lot.origin = 'PREPARATION' từ công thức prep.formula.dept_scope = 'OLIGO') đã lỡ
-- được phòng QC tiếp nhận / lập phiếu IPQC.
--
-- Từ bản sửa này, các lô đó không còn hiện trong hàng đợi Tiếp nhận QC; phòng Oligo tự QC nội bộ
-- bằng nút "Xác nhận QC" ở Nhật ký pha chế. Lô chưa lập phiếu (như P2612001–P2612003 "Chưa lập
-- phiếu") KHÔNG cần dọn gì. Script này chỉ cần cho lô đã bị QC bấm "Tiếp nhận & Lập phiếu IPQC":
--   1. Hủy phiếu IPQC đang mở (PLANNED / IN_PROGRESS / RESULTS_ENTERED) của các lô đó.
--   2. Trả lô PENDING_QC về QUARANTINE (biệt trữ chờ phòng Oligo xác nhận QC nội bộ), bỏ QA phụ trách.
--
-- Cách chạy (DB abt_factory): chạy BƯỚC 0 xem trước; nếu đúng thì chạy cả khối BEGIN … COMMIT.

-- BƯỚC 0 — xem trước
SELECT l.code AS lot_code, l.status AS lot_status, i.code AS item_code, p.code AS prep_code,
       t.code AS qc_test_code, t.status AS qc_test_status
  FROM inv.lot l
  JOIN master.item i ON i.id = l.item_id
  JOIN prep.preparation p ON p.lot_id = l.id
  JOIN prep.formula f ON f.id = p.formula_id
  LEFT JOIN qms.qc_test t ON t.entity_type = 'LOT' AND t.entity_id = l.id
 WHERE l.origin = 'PREPARATION' AND f.dept_scope = 'OLIGO'
   AND (l.status IN ('QUARANTINE', 'PENDING_QC') OR t.status IN ('PLANNED', 'IN_PROGRESS', 'RESULTS_ENTERED'))
 ORDER BY l.created_at DESC;

BEGIN;

CREATE TEMP TABLE _oligo_prep_lots ON COMMIT DROP AS
SELECT l.id
  FROM inv.lot l
  JOIN prep.preparation p ON p.lot_id = l.id
  JOIN prep.formula f ON f.id = p.formula_id
 WHERE l.origin = 'PREPARATION' AND f.dept_scope = 'OLIGO';

-- 1. Hủy phiếu IPQC đang mở
UPDATE qms.qc_test t
   SET status = 'CANCELLED', version = version + 1, updated_at = now()
 WHERE t.entity_type = 'LOT'
   AND t.entity_id IN (SELECT id FROM _oligo_prep_lots)
   AND t.status IN ('PLANNED', 'IN_PROGRESS', 'RESULTS_ENTERED');

-- 2. Trả lô về biệt trữ chờ phòng Oligo tự xác nhận QC
UPDATE inv.lot l
   SET status = CASE WHEN l.status = 'PENDING_QC' THEN 'QUARANTINE' ELSE l.status END,
       qa_assignee_id = NULL, qa_assignee_name = NULL,
       version = version + 1, updated_at = now()
 WHERE l.id IN (SELECT id FROM _oligo_prep_lots)
   AND l.status IN ('QUARANTINE', 'PENDING_QC');

COMMIT;
