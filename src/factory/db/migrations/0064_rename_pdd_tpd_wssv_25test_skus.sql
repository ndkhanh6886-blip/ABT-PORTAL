-- Chuẩn hóa trực tiếp 3 mã Kit qPCR tôm 25 Test theo yêu cầu Phòng Sản xuất Kit & Kinh doanh:
-- 1) SQS-203A -> MQS-203A (TopSPEC® PDD Multiplex qPCR Kit 25 Test — đồng bộ với mã 50 Test MQS-203)
-- 2) SQS-202A -> MQS-202A (TopSPEC® TPD Multiplex qPCR Kit 25 Test — đồng bộ với mã 50 Test MQS-202)
-- 3) Sqs-112a -> SQS-112A (TopSPEC® WSSV qPCR Kit 25 Test — viết in hoa chuẩn đồng bộ với mã 50 Test SQS-112)

DO $$
DECLARE
  v_pair RECORD;
  v_target_id uuid;
  r_old RECORD;
  r_bom RECORD;
  v_new_bom_code text;
BEGIN
  FOR v_pair IN
    SELECT * FROM (VALUES
      ('SQS-203A', 'MQS-203A'),
      ('SQS-202A', 'MQS-202A'),
      ('SQS-112A', 'SQS-112A')
    ) AS t(old_upper, new_code)
  LOOP
    -- Tìm bản ghi đích chuẩn (nếu đã tồn tại sẵn với đúng mã mới in hoa; ưu tiên bản ghi đã có BOM Kit)
    SELECT m.id INTO v_target_id
      FROM master.item m
     WHERE m.code = v_pair.new_code
     ORDER BY EXISTS (SELECT 1 FROM kit.bom b WHERE b.product_item_id = m.id) DESC, m.created_at ASC
     LIMIT 1;

    FOR r_old IN
      SELECT m.id, m.code, m.kd_item_code
        FROM master.item m
       WHERE (UPPER(TRIM(m.code)) = v_pair.old_upper AND m.code <> v_pair.new_code)
          OR (UPPER(TRIM(COALESCE(m.kd_item_code, ''))) = v_pair.old_upper AND COALESCE(m.kd_item_code, '') <> v_pair.new_code)
       ORDER BY EXISTS (SELECT 1 FROM kit.bom b WHERE b.product_item_id = m.id) DESC, m.created_at ASC
    LOOP
      IF v_target_id IS NULL THEN
        -- Giải phóng kd_item_code trùng (nếu có dòng khác đang giữ kd_item_code = new_code)
        UPDATE master.item
           SET kd_item_code = NULL, updated_at = now()
         WHERE kd_item_code = v_pair.new_code AND id <> r_old.id;

        UPDATE master.item
           SET code = CASE WHEN UPPER(TRIM(code)) = v_pair.old_upper THEN v_pair.new_code ELSE code END,
               kd_item_code = CASE
                 WHEN kd_item_code IS NOT NULL AND UPPER(TRIM(kd_item_code)) = v_pair.old_upper THEN v_pair.new_code
                 WHEN kd_item_code IS NULL AND UPPER(TRIM(code)) = v_pair.old_upper THEN v_pair.new_code
                 ELSE kd_item_code
               END,
               name = regexp_replace(name, '\m' || v_pair.old_upper || '\M', v_pair.new_code, 'gi'),
               updated_at = now()
         WHERE id = r_old.id;

        IF UPPER(TRIM(r_old.code)) = v_pair.old_upper THEN
          v_target_id := r_old.id;
        END IF;
      ELSIF r_old.id <> v_target_id THEN
        -- Đã có sẵn bản ghi đích `v_target_id` (VD: MQS-203A đã có BOM, còn SQS-203A là mã tự sinh từ PO cũ):
        -- gom toàn bộ tham chiếu đơn nội bộ, phiếu giao, lệnh SX, BOM chưa trùng sang `v_target_id`
        UPDATE intake.internal_order_line SET item_id = v_target_id WHERE item_id = r_old.id;
        UPDATE intake.shipment_line SET item_id = v_target_id WHERE item_id = r_old.id;
        UPDATE kit.production_order SET product_item_id = v_target_id WHERE product_item_id = r_old.id;
        UPDATE kit.production_consumption SET item_id = v_target_id WHERE item_id = r_old.id;
        UPDATE purchase.purchase_request_line SET item_id = v_target_id WHERE item_id = r_old.id;
        UPDATE purchase.purchase_order_line SET item_id = v_target_id WHERE item_id = r_old.id;
        UPDATE qms.qc_spec SET item_id = v_target_id WHERE item_id = r_old.id;
        UPDATE qms.ncr SET item_id = v_target_id WHERE item_id = r_old.id;

        UPDATE kit.bom b
           SET product_item_id = v_target_id, updated_at = now()
         WHERE b.product_item_id = r_old.id
           AND NOT EXISTS (
             SELECT 1 FROM kit.bom b2
              WHERE b2.product_item_id = v_target_id
                AND (b2.bom_version = b.bom_version OR (b2.status = 'EFFECTIVE' AND b.status = 'EFFECTIVE'))
           );

        UPDATE master.item SET kd_item_code = NULL, updated_at = now() WHERE id = r_old.id;

        BEGIN
          DELETE FROM master.item WHERE id = r_old.id;
        EXCEPTION WHEN foreign_key_violation THEN
          UPDATE master.item
             SET status = 'INACTIVE',
                 kd_item_code = NULL,
                 updated_at = now()
           WHERE id = r_old.id;
        END;
      ELSE
        -- Chính là v_target_id nhưng kd_item_code đang khác chữ hoa/mã cũ
        UPDATE master.item
           SET kd_item_code = NULL, updated_at = now()
         WHERE kd_item_code = v_pair.new_code AND id <> v_target_id;

        UPDATE master.item
           SET kd_item_code = v_pair.new_code,
               name = regexp_replace(name, '\m' || v_pair.old_upper || '\M', v_pair.new_code, 'gi'),
               updated_at = now()
         WHERE id = v_target_id;
      END IF;
    END LOOP;

    -- Đảm bảo bản ghi đích luôn gắn kd_item_code chuẩn
    IF v_target_id IS NOT NULL THEN
      UPDATE master.item
         SET kd_item_code = v_pair.new_code, updated_at = now()
       WHERE id = v_target_id
         AND (kd_item_code IS NULL OR UPPER(TRIM(kd_item_code)) = v_pair.old_upper)
         AND NOT EXISTS (SELECT 1 FROM master.item m2 WHERE m2.kd_item_code = v_pair.new_code AND m2.id <> v_target_id);
    END IF;

    -- Cập nhật trực tiếp tất cả các dòng Đơn nội bộ (kể cả đơn đang mở trên màn hình)
    UPDATE intake.internal_order_line
       SET kd_item_code = v_pair.new_code,
           kd_item_name = CASE
             WHEN kd_item_name IS NOT NULL AND kd_item_name ~* ('\m' || v_pair.old_upper || '\M')
             THEN regexp_replace(kd_item_name, '\m' || v_pair.old_upper || '\M', v_pair.new_code, 'gi')
             ELSE kd_item_name
           END,
           item_id = COALESCE(v_target_id, item_id)
     WHERE UPPER(TRIM(kd_item_code)) = v_pair.old_upper
       AND (
         kd_item_code <> v_pair.new_code
         OR (v_target_id IS NOT NULL AND item_id IS DISTINCT FROM v_target_id)
         OR (kd_item_name IS NOT NULL AND kd_item_name ~* ('\m' || v_pair.old_upper || '\M') AND kd_item_name !~ ('\m' || v_pair.new_code || '\M'))
       );

    -- Cập nhật mã / tên BOM Kit nếu có chứa mã cũ
    UPDATE kit.bom
       SET name = regexp_replace(name, '\m' || v_pair.old_upper || '\M', v_pair.new_code, 'gi'),
           updated_at = now()
     WHERE name ~* ('\m' || v_pair.old_upper || '\M')
       AND (v_pair.old_upper <> v_pair.new_code OR name !~ ('\m' || v_pair.new_code || '\M'));

    FOR r_bom IN
      SELECT id, code FROM kit.bom
       WHERE code ~* ('\m' || v_pair.old_upper || '\M')
         AND (v_pair.old_upper <> v_pair.new_code OR code !~ ('\m' || v_pair.new_code || '\M'))
    LOOP
      v_new_bom_code := regexp_replace(r_bom.code, '\m' || v_pair.old_upper || '\M', v_pair.new_code, 'gi');
      IF v_new_bom_code <> r_bom.code AND NOT EXISTS (SELECT 1 FROM kit.bom b2 WHERE b2.code = v_new_bom_code AND b2.id <> r_bom.id) THEN
        UPDATE kit.bom SET code = v_new_bom_code, updated_at = now() WHERE id = r_bom.id;
      END IF;
    END LOOP;
  END LOOP;
END $$;
