/** Đơn nội bộ do phòng ban đặt qua phiếu đề nghị (PR): PO dạng `PO-PR...`, Kinh doanh không có PO này nên không giao về kho Kinh doanh. */
export function isDeptInternalOrder(o: { kd_po_code?: string | null; kd_so_code?: string | null } | null | undefined): boolean {
  return /^PO-PR\d/i.test(String(o?.kd_po_code ?? "")) || /^PR\d{4}-/i.test(String(o?.kd_so_code ?? ""));
}

/** Nơi nhận nội bộ in trên phiếu giao; null khi phiếu giao cho Kinh doanh hoặc giao thẳng khách. */
export function internalShipmentReceiver(s: {
  ship_mode?: string | null;
  kd_po_code?: string | null;
  kd_so_code?: string | null;
  delivery_recipient?: string | null;
  ship_to?: { name?: string } | null;
}): string | null {
  if (s.ship_mode === "DROP_SHIP") return null;
  if (s.delivery_recipient) return s.delivery_recipient;
  return isDeptInternalOrder(s) ? s.ship_to?.name || "Phòng ban đề nghị" : null;
}
