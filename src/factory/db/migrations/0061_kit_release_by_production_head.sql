-- 0061_kit_release_by_production_head.sql
-- Bỏ bước QA xuất xưởng riêng cho lô Kit: Trưởng / Phó phòng Sản xuất Kit ký "Giải phóng lô & Nhập kho Thành phẩm"
-- sau khi lô đã Đạt QC. Quyền kit.order.release chuyển từ các vai trò QA sang vai trò Trưởng / Phó phòng Kit.
-- Ban giám đốc giữ quyền này như trước. Quản trị viên vẫn chỉnh lại được trong Cấu hình Nhà máy → Phân quyền.

UPDATE core.permission
   SET description = 'Trưởng / Phó phòng Sản xuất Kit ký giải phóng lô Kit thành phẩm đã Đạt QC (nhập kho, ghi gia phả lô và phát hành COA bất biến)'
 WHERE code = 'kit.order.release';

INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, 'kit.order.release'
  FROM core.role r
 WHERE r.code IN ('KIT_HEAD', 'KIT_TRUONG_PHONG')
ON CONFLICT DO NOTHING;

DELETE FROM core.role_permission rp
 USING core.role r
 WHERE rp.role_id = r.id
   AND rp.permission_code = 'kit.order.release'
   AND r.code IN ('QA_HEAD', 'QA_STAFF', 'QA_RELEASER');
