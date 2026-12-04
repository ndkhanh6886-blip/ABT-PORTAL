-- 0063_internal_order_forecast_quarter.sql
-- Phiếu Forecast Quý phải được ấn định thuộc quý nào (năm + quý) và lưu trên phần mềm, để thống kê
-- Forecast so với lượng đã sản xuất / đã giao trong cùng quý. Đơn nội bộ thực tế để trống hai cột này.

ALTER TABLE intake.internal_order
  ADD COLUMN forecast_year    smallint CHECK (forecast_year BETWEEN 2000 AND 2100),
  ADD COLUMN forecast_quarter smallint CHECK (forecast_quarter BETWEEN 1 AND 4),
  ADD CONSTRAINT internal_order_forecast_quarter_pair_check
    CHECK ((forecast_year IS NULL) = (forecast_quarter IS NULL));

CREATE INDEX internal_order_forecast_quarter_idx
  ON intake.internal_order (forecast_year, forecast_quarter)
  WHERE forecast_year IS NOT NULL;

-- Dữ liệu cũ: suy quý từ nhãn kỳ đã ghi ("Quý IV.2026", "Q1/2027"...) trong kd_so_code / ghi chú,
-- không có nhãn thì lấy theo ngày KD yêu cầu (hoặc ngày tạo). Người dùng chỉnh tay lại được trên màn hình.
WITH fc AS (
  SELECT id,
         coalesce(kd_so_code, '') || ' ' || coalesce(notes, '') AS label,
         coalesce(requested_date, (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS ref_date
    FROM intake.internal_order
   WHERE upper(kd_po_code) LIKE 'FC-%'
      OR upper(coalesce(kd_so_code, '')) LIKE 'FORECAST%'
      OR upper(coalesce(notes, '')) LIKE '%FORECAST%'
), parsed AS (
  SELECT id, ref_date,
         coalesce(
           -- cờ 'i': upper() không chắc viết hoa "ý" theo locale của DB, nên so khớp không phân biệt hoa thường
           regexp_match(label, 'QU[ÝýYy]\s*(IV|III|II|I|[1-4])\s*[./ -]?\s*(20[0-9]{2})', 'i'),
           regexp_match(label, 'Q\s*([1-4])\s*[./ -]?\s*(20[0-9]{2})', 'i')
         ) AS m
    FROM fc
)
UPDATE intake.internal_order o
   SET forecast_year = CASE WHEN p.m IS NOT NULL THEN p.m[2]::smallint ELSE extract(year FROM p.ref_date)::smallint END,
       forecast_quarter = CASE
         WHEN p.m IS NULL THEN extract(quarter FROM p.ref_date)::smallint
         WHEN upper(p.m[1]) IN ('I', '1') THEN 1
         WHEN upper(p.m[1]) IN ('II', '2') THEN 2
         WHEN upper(p.m[1]) IN ('III', '3') THEN 3
         ELSE 4
       END
  FROM parsed p
 WHERE o.id = p.id;
