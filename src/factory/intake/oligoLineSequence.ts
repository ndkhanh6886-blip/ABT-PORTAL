/**
 * Mã trình tự Oligo (và NSX) cho một dòng phiếu giao không có lô kho: lấy trong các trình tự của phiếu giao Oligo
 * gắn với shipment, ưu tiên trình tự có chuỗi base nằm trong mô tả dòng PO, rồi đến tên trình tự; nếu phiếu chỉ có
 * một trình tự thì dùng luôn trình tự đó. Cần các alias `s` (shipment) và `ol` (internal_order_line).
 */
export const OLIGO_LINE_SEQUENCE_SQL = `
  SELECT q.code, q.mfg_date FROM (
    SELECT os.code,
           COALESCE(
             (SELECT pp.mfg_date FROM oligo.post_process pp
               WHERE pp.sequence_id = os.id AND pp.status <> 'VOID' AND pp.mfg_date IS NOT NULL ORDER BY pp.id DESC LIMIT 1),
             (SELECT mpp.mfg_date FROM oligo.oligo_pool pl JOIN oligo.post_process mpp ON mpp.sequence_id = pl.master_sequence_id
               WHERE pl.id = os.pool_id AND mpp.status <> 'VOID' AND mpp.mfg_date IS NOT NULL ORDER BY mpp.id DESC LIMIT 1)
           ) AS mfg_date,
           CASE
             WHEN length(os.normalized_sequence) >= 8
                  AND strpos(upper(regexp_replace(concat_ws(' ', ol.kd_item_name, ol.specification, ol.line_notes), '[^A-Za-z]', '', 'g')),
                             upper(regexp_replace(os.normalized_sequence, '[^A-Za-z]', '', 'g'))) > 0 THEN 3
             WHEN strpos(upper(concat_ws(' ', ol.kd_item_name, ol.specification, ol.line_notes)), '[' || upper(os.name) || ']') > 0 THEN 2
             WHEN count(*) OVER () = 1 THEN 1
             ELSE 0
           END AS score
      FROM oligo.delivery d
      JOIN oligo.delivery_item di ON di.delivery_id = d.id
      JOIN oligo.oligo_sequence os ON os.id = di.sequence_id
     WHERE d.shipment_id = s.id
  ) q
  WHERE q.score > 0
  ORDER BY q.score DESC, q.code
  LIMIT 1`;
