-- 0060_kit_order_edit_delete_permissions.sql
-- Granular edit/delete permissions for Kit Production Orders (Lệnh sản xuất Kit)
-- Granted by default to Kit Department Heads/Deputies (KIT_HEAD / KIT_TRUONG_PHONG) and Board of Directors,
-- while remaining individually toggleable for any role or user in Settings -> Phân quyền Nhà máy.

INSERT INTO core.permission (code, module, action, description, is_gxp_critical, is_active)
VALUES
  (
    'kit.order.edit',
    'kit',
    'order.edit',
    'Chỉnh sửa lệnh sản xuất Kit (kế hoạch ngày bắt đầu/kết thúc, người phụ trách, ghi chú kế hoạch, số lô & ngày sản xuất)',
    false,
    true
  ),
  (
    'kit.order.delete',
    'kit',
    'order.delete',
    'Xóa lệnh sản xuất Kit ở trạng thái Bản nháp (DRAFT) chưa xác nhận / chưa xuất kho (ghi nhật ký kiểm toán)',
    true,
    true
  )
ON CONFLICT (code) DO UPDATE SET
  description = EXCLUDED.description,
  is_gxp_critical = EXCLUDED.is_gxp_critical,
  is_active = true;

-- Grant Kit order edit/delete defaults to Kit Production Head/Deputy and Board of Directors
INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, p.code
  FROM core.role r
 CROSS JOIN (
   VALUES ('kit.order.edit'), ('kit.order.delete')
 ) AS p(code)
 WHERE r.code IN ('KIT_HEAD', 'KIT_TRUONG_PHONG', 'BAN_GIAM_DOC')
ON CONFLICT DO NOTHING;
