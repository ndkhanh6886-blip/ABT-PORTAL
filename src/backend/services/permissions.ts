// Hệ thống quản lý và kiểm tra phân quyền chi tiết (Granular & Department Permission Engine)
import {
  CATALOG_PRICE_TIERS,
  catalogPermissionDefault,
  catalogPriceEditKey,
  catalogPriceViewKey,
  deriveCatalogDefaults,
} from "@/shared/catalogPriceAccess";

export interface PermissionItem {
  key: string;
  label: string;
  desc: string;
}

export interface PermissionGroup {
  module: string;
  title: string;
  permissions: PermissionItem[];
}

export interface DepartmentModule {
  key: string;            // Permission key điều khiển hiển thị Tab chính, ví dụ "procurement.view"
  tab: string;            // Tab id tương ứng (navbar & page), ví dụ "procurement"
  name: string;           // Tên phòng ban đầy đủ
  shortName: string;      // Tên Tab hiển thị trên thanh điều hướng
  code: string;           // Mã phân hệ
  desc: string;           // Mô tả chức năng phân hệ
  deptMatch: string[];    // Từ khóa nhận diện phòng ban trực thuộc
  roleMatch: string[];    // Từ khóa nhận diện chức danh chuyên trách
  defaultPermissions: Record<string, boolean>; // Bộ quyền đề xuất khi bật phòng ban này
}

// Danh mục Phân hệ / Phòng ban Khối Kinh Doanh & Văn Phòng có Tab trên thanh điều hướng
export const DEPARTMENT_MODULES: DepartmentModule[] = [
  {
    key: "procurement.view",
    tab: "procurement",
    name: "Cung Ứng Thương Mại & XNK (Khối Kinh Doanh)",
    shortName: "Cung Ứng Kinh Doanh",
    code: "PROCUREMENT",
    desc: "Mua hàng thương mại & XNK (Khối Kinh Doanh): đề xuất PR, đơn mua PO từ hãng, CO/CQ & tiến độ hàng về Kho Kinh Doanh (tách biệt với Mua hàng NVL Nhà máy)",
    deptMatch: ["kinh doanh", "mua hàng", "procurement", "purchasing", "thu mua"],
    roleMatch: ["procurement", "cung ứng", "mua hàng", "thu mua", "purchasing"],
    defaultPermissions: {
      "procurement.view": true,
      "procurement.create_pr": true,
      "procurement.approve_po": false,
      "warehouse.view": true,
      "warehouse.inbound": true,
      "warehouse.view_cost_price": true,
      "legal.view": true,
      "sales.view": false,
      "application.view": false
    }
  },
  {
    key: "sales.view",
    tab: "sales",
    name: "Phòng Kinh Doanh & Phân Phối (Khối Kinh Doanh)",
    shortName: "Kinh Doanh",
    code: "SALES",
    desc: "Lập báo giá thiết bị & hóa chất, đơn hàng bán buôn/lẻ, đặt hàng nhà máy, hợp đồng & chiết khấu",
    deptMatch: ["kinh doanh", "sales", "bán hàng", "thương mại", "marketing"],
    roleMatch: ["sales", "kinh doanh", "bán hàng", "product manager", "marketing"],
    defaultPermissions: {
      "sales.view": true,
      "sales.create": true,
      "sales.edit": true,
      "sales.edit_delivery_slips": false,
      "sales.edit_customer": false,
      "sales.delete": false,
      "sales.approve_discount": false,
      "sales.approve_quotes": false,
      "sales.approve_zero_price": false,
      "sales.approve_orders": false,
      "sales.export_excel": false,
      "catalog.view": true,
      "catalog.edit_info": true,
      "catalog.price.view.retail": true,
      "catalog.price.view.dealer1": true,
      "catalog.price.view.dealer2": true,
      "catalog.price.edit.retail": true,
      "catalog.price.edit.dealer1": true,
      "catalog.price.edit.dealer2": true,
      "warehouse.view": true,
      "warehouse.reserve": true,
      "application.view": true,
      "application.create": true,
      "legal.view": true,
      "procurement.view": false
    }
  },
  {
    key: "warehouse.view",
    tab: "warehouse",
    name: "Kho Kinh Doanh & Chuỗi Lạnh (Khối Kinh Doanh)",
    shortName: "Kho Kinh Doanh",
    code: "WAREHOUSE",
    desc: "Kho hàng thương mại & thành phẩm giao khách (Khối Kinh Doanh): thẻ kho, Lô & HSD, chuỗi lạnh, nhập PO thương mại / xuất đơn SO (tách biệt với Kho Nhà Máy)",
    deptMatch: ["kinh doanh", "kho vận", "warehouse", "logistics"],
    roleMatch: ["warehouse", "kho", "thủ kho", "logistics"],
    defaultPermissions: {
      "warehouse.view": true,
      "warehouse.inbound": true,
      "warehouse.edit_inbound": true,
      "warehouse.outbound": true,
      "warehouse.reserve": true,
      "warehouse.view_cost_price": false,
      "warehouse.print_barcode": true,
      "procurement.view": true,
      "sales.view": false,
      "application.view": false,
      "legal.view": false
    }
  },
  {
    key: "application.view",
    tab: "application",
    name: "Phòng Ứng Dụng Lâm Sàng – APP (Khối Kinh Doanh)",
    shortName: "Application (APP)",
    code: "APPLICATION",
    desc: "Điều phối kỹ sư FSE, máy xét nghiệm demo tại bệnh viện, nghiệm thu kỹ thuật và chạy thử mẫu",
    deptMatch: ["app", "ứng dụng", "application", "fse", "lab"],
    roleMatch: ["application", "app", "kỹ thuật", "ứng dụng", "fse"],
    defaultPermissions: {
      "application.view": true,
      "application.create": true,
      "application.assign": false,
      "application.approve": false,
      "warehouse.view": true,
      "warehouse.reserve": true,
      "sales.view": false,
      "procurement.view": false,
      "legal.view": false
    }
  },
  {
    key: "legal.view",
    tab: "legal",
    name: "Phòng Pháp Chế & Thầu (Khối Văn Phòng)",
    shortName: "Pháp Chế",
    code: "LEGAL",
    desc: "Thẩm định pháp lý hợp đồng kinh tế, hồ sơ công bố lưu hành thiết bị IVD, bảo lãnh và hồ sơ thầu",
    deptMatch: ["pháp chế", "legal", "luật", "thầu", "hành chính"],
    roleMatch: ["pháp chế", "legal", "luật"],
    defaultPermissions: {
      "legal.view": true,
      "legal.create": true,
      "legal.approve": true,
      "sales.view": true,
      "procurement.view": true,
      "warehouse.view": false,
      "application.view": false
    }
  },
  {
    key: "zalo.view",
    tab: "zalo",
    name: "Điều Hành Zalo OA 4.0",
    shortName: "Zalo Điều Hành",
    code: "ZALO_OA",
    desc: "Bảng điều hành Zalo OA, thông báo đơn hàng tự động, duyệt báo giá chiết khấu cao từ xa",
    deptMatch: ["ban giám đốc", "điều hành"],
    roleMatch: ["director", "admin", "manager", "head"],
    defaultPermissions: {
      "zalo.view": true
    }
  },
  {
    key: "settings.view",
    tab: "settings",
    name: "Cấu Hình & Quản Trị Hệ Thống",
    shortName: "Cấu Hình & Nhật Ký",
    code: "SETTINGS",
    desc: "Quản lý danh bạ nhân sự, tài khoản người dùng, phân quyền phòng ban & nhật ký audit hệ thống",
    deptMatch: ["ban giám đốc"],
    roleMatch: ["director", "admin"],
    defaultPermissions: {
      "settings.view": true,
      "settings.manage_users": true,
      "settings.view_audit": true
    }
  }
];

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    module: "procurement",
    title: "1. Cung Ứng Kinh Doanh — Mua Hàng Thương Mại & XNK (Khối Kinh Doanh)",
    permissions: [
      { key: "procurement.view", label: "Truy Cập Tab Cung Ứng Kinh Doanh", desc: "Xem đơn hàng PO mua vào thương mại, theo dõi tiến độ hàng nhập từ hãng" },
      { key: "procurement.create_pr", label: "Tạo Đề Xuất Mua Hàng PR Thương Mại", desc: "Tạo yêu cầu mua sắm bù tồn kho thương mại hoặc hàng đặt khách" },
      { key: "procurement.approve_po", label: "Phê Duyệt Đơn Mua PO Thương Mại", desc: "Ký duyệt đơn đặt hàng gửi nhà sản xuất (Lead / Trưởng phòng)" },
    ]
  },
  {
    module: "sales",
    title: "2. Kinh Doanh — Báo Giá & Đơn Hàng Thương Mại (Khối Kinh Doanh)",
    permissions: [
      { key: "sales.view", label: "Truy Cập Tab Kinh Doanh", desc: "Tra cứu danh sách báo giá, đơn hàng kinh doanh" },
      { key: "sales.create", label: "Tạo Báo Giá Mới", desc: "Soạn thảo báo giá thiết bị & hóa chất gửi khách hàng" },
      { key: "sales.edit", label: "Chỉnh Sửa Thông Tin Đơn", desc: "Điều chỉnh số lượng, ghi chú, đơn giá" },
      { key: "sales.edit_delivery_slips", label: "Chỉnh Sửa / Hủy Phiếu Giao Hàng", desc: "Sửa ngày giao, số lượng, thông tin nhận hàng hoặc hủy phiếu xuất giao hàng (PX)" },
      { key: "sales.edit_customer", label: "Sửa Thông Tin Khách Hàng", desc: "Xem đầy đủ hồ sơ và sửa thông tin mọi khách hàng (không chỉ khách mình phụ trách)" },
      { key: "sales.delete", label: "Hủy / Xóa Báo Giá", desc: "Quyền xóa hoặc hủy báo giá đã lập" },
      { key: "sales.approve_quotes", label: "Phê Duyệt Báo Giá & Báo Giá 0 Đồng", desc: "Thay mặt BGĐ phê duyệt báo giá thương mại, báo giá có mặt hàng 0đ / hàng tặng trước khi gửi khách" },
      { key: "sales.approve_zero_price", label: "Phê Duyệt Đơn Hàng 0 Đồng / Hàng Tặng", desc: "Thay mặt BGĐ phê duyệt đơn đặt hàng (SO) có sản phẩm giá 0đ, hàng tặng, hàng mẫu demo" },
      { key: "sales.approve_discount", label: "Phê Duyệt Chiết Khấu Đặc Biệt", desc: "Duyệt báo giá có chiết khấu vượt thẩm quyền" },
      { key: "sales.approve_orders", label: "Duyệt Yêu Cầu Đặt Hàng / Kế Hoạch", desc: "Duyệt hoặc từ chối yêu cầu đặt hàng (SO), kế hoạch chuyên đề và kế hoạch tuần" },
      { key: "sales.export_excel", label: "Xuất Dữ Liệu Excel / PDF", desc: "Tải file danh sách khách hàng và đơn hàng (Bảo mật data)" },
    ]
  },
  {
    module: "catalog",
    title: "2b. Danh Mục Sản Phẩm Kinh Doanh — Thông Tin & Từng Nấc Giá (cấp được cho mọi phòng ban)",
    permissions: [
      { key: "catalog.view", label: "Xem Danh Mục Sản Phẩm", desc: "Xem danh sách mặt hàng, mã, tên, quy cách (giá hiển thị theo từng nấc bên dưới)" },
      { key: "catalog.edit_info", label: "Thêm / Sửa / Xóa Thông Tin Sản Phẩm", desc: "Thêm mặt hàng, sửa mô tả, quy cách, mã, phân loại... Không kèm quyền xem hay sửa giá" },
      ...CATALOG_PRICE_TIERS.map((t) => ({
        key: catalogPriceViewKey(t.tier),
        label: `Xem ${t.label}`,
        desc: `Máy chủ chỉ trả về ${t.label} cho người có quyền này`,
      })),
      ...CATALOG_PRICE_TIERS.map((t) => ({
        key: catalogPriceEditKey(t.tier),
        label: `Sửa ${t.label}`,
        desc: `Được sửa ${t.label} trong danh mục (tự kèm quyền xem nấc giá này)`,
      })),
    ]
  },
  {
    module: "warehouse",
    title: "3. Kho Kinh Doanh & Chuỗi Lạnh Giao Hàng SO (Khối Kinh Doanh)",
    permissions: [
      { key: "warehouse.view", label: "Truy Cập Tab Kho Kinh Doanh", desc: "Tra cứu số lượng tồn, số lô, hạn dùng EXP Kho Kinh Doanh / hàng thương mại" },
      { key: "warehouse.inbound", label: "Tạo Phiếu Nhập Kho Thương Mại", desc: "Nhập hàng thương mại từ hãng, nhập thành phẩm từ Nhà máy hoặc nhập hoàn trả" },
      { key: "warehouse.edit_inbound", label: "Chỉnh Sửa / Bổ Sung Phiếu Nhập Kho", desc: "Sửa hoặc bổ sung thông tin chứng từ, nhà cung cấp, số lô, hạn dùng (EXP), vị trí kệ trên phiếu nhập kho (PNK)" },
      { key: "warehouse.outbound", label: "Tạo Phiếu Xuất Kho Giao Khách (SO)", desc: "Lập phiếu xuất hàng giao bệnh viện, phòng khám từ Kho Kinh Doanh" },
      { key: "warehouse.reserve", label: "Khóa Giữ Chỗ Hàng Hóa", desc: "Khóa giữ tồn kho lô hàng thương mại phục vụ chào thầu & đơn SO" },
      { key: "warehouse.view_cost_price", label: "Xem Giá Vốn / Giá Nhập", desc: "Xem đơn giá nhập khẩu bí mật từ nhà sản xuất" },
      { key: "warehouse.print_barcode", label: "In Tem Barcode & QR Code", desc: "Tạo và in tem nhãn dán kiện hàng" },
    ]
  },
  {
    module: "application",
    title: "4. Ứng Dụng Lâm Sàng – APP & Demo Thiết Bị (Khối Kinh Doanh)",
    permissions: [
      { key: "application.view", label: "Truy Cập Tab Application", desc: "Tra cứu máy xét nghiệm đang đặt tại bệnh viện" },
      { key: "application.create", label: "Đăng Ký Mượn Máy Demo", desc: "Tạo đề xuất xuất máy demo phục vụ hội thảo/bác sĩ" },
      { key: "application.assign", label: "Phân Công Kỹ Thuật Viên FSE", desc: "Điều phối nhân sự xử lý sự cố thiết bị" },
      { key: "application.approve", label: "Ký Nghiệm Thu Kỹ Thuật", desc: "Phê duyệt biên bản bàn giao và chạy thử máy" },
    ]
  },
  {
    module: "care",
    title: "4b. Chăm Sóc Khách Hàng & Sự Cố (Khối Kinh Doanh — cấp được cho mọi phòng ban)",
    permissions: [
      { key: "care.view", label: "Truy Cập Chăm Sóc KH & Sự Cố", desc: "Xem nhật ký chăm sóc khách hàng, chăm sóc kỹ thuật và danh sách khiếu nại / sự cố (mặc định: có quyền Kinh doanh hoặc Application)" },
      { key: "care.sales.manage", label: "Ghi Nhật Ký Chăm Sóc Khách Hàng (Kinh doanh)", desc: "Thêm / sửa lần chăm sóc của sale: gọi điện, thăm khách, tặng quà, khảo sát hài lòng, hẹn chăm sóc tiếp" },
      { key: "care.tech.manage", label: "Ghi Nhật Ký Chăm Sóc Kỹ Thuật", desc: "Thêm / sửa lần chăm sóc kỹ thuật: đào tạo, hỗ trợ từ xa, tư vấn quy trình (mặc định: Application)" },
      { key: "care.incident.report", label: "Báo Khiếu Nại / Sự Cố", desc: "Tạo phiếu khiếu nại / sự cố thay khách hàng và theo dõi tiến độ xử lý" },
      { key: "care.incident.handle", label: "Tiếp Nhận & Xử Lý Sự Cố", desc: "Phân công, điều tra nguyên nhân, phản hồi khách và đóng sự cố (mặc định: Application)" },
    ]
  },
  {
    module: "legal",
    title: "5. Pháp Chế, Hợp Đồng & Hồ Sơ Thầu (Khối Văn Phòng)",
    permissions: [
      { key: "legal.view", label: "Truy Cập Tab Pháp Chế", desc: "Tra cứu hồ sơ pháp lý, chứng từ bảo lãnh thầu" },
      { key: "legal.create", label: "Soạn Thảo Hợp Đồng", desc: "Tạo mới hợp đồng kinh tế mua bán thiết bị y tế" },
      { key: "legal.approve", label: "Phê Duyệt Pháp Lý Hợp Đồng", desc: "Thẩm định và duyệt điều khoản hợp đồng trước khi ký" },
    ]
  },
  {
    module: "settings",
    title: "6. Cấu Hình & Quản Trị Hệ Thống (Điều Hành)",
    permissions: [
      { key: "settings.view", label: "Truy Cập Tab Cấu Hình", desc: "Mở menu Cấu hình & Nhật ký hệ thống" },
      { key: "settings.manage_users", label: "Quản Lý Tài Khoản & Phân Quyền", desc: "Tạo tài khoản, đổi pass, phân quyền chi tiết cá nhân" },
      { key: "settings.view_audit", label: "Xem Nhật Ký Hệ Thống (Audit Log)", desc: "Theo dõi lịch sử chỉnh sửa và thao tác người dùng" },
    ]
  },
  {
    module: "communication",
    title: "7. Trao Đổi Nội Bộ & Zalo Điều Hành",
    permissions: [
      { key: "chat.view", label: "Chat & Trao Đổi Nội Bộ", desc: "Mở tính năng chat trực tuyến cho toàn bộ nhân viên công ty" },
      { key: "zalo.view", label: "Điều Hành Zalo OA 4.0", desc: "Quản trị Zalo OA, cấu hình webhook, duyệt báo giá chiết khấu cao (Ban Giám Đốc / Quản Lý)" },
      { key: "workspace.manage_templates", label: "Quản Lý Quy Trình Phối Hợp Mẫu", desc: "Tạo / sửa / xóa quy trình phối hợp mẫu (các bước, phòng ban, người phụ trách) trong Điều Hành" },
    ]
  }
];

// Bộ quyền mẫu mặc định theo từng Chức danh / Vai trò (Role Templates)
export const ROLE_PRESETS: Record<string, Record<string, boolean>> = {
  director: {
    "*": true
  },
  admin: {
    "*": true
  },
  manager: {
    "procurement.view": true,
    "procurement.create_pr": true,
    "procurement.approve_po": true,
    "sales.view": true,
    "sales.create": true,
    "sales.edit": true,
    "sales.edit_delivery_slips": true,
    "sales.edit_customer": true,
    "sales.delete": true,
    "sales.approve_discount": true,
    "sales.approve_quotes": true,
    "sales.approve_zero_price": true,
    "sales.approve_orders": true,
    "sales.export_excel": true,
    "warehouse.view": true,
    "warehouse.inbound": true,
    "warehouse.edit_inbound": true,
    "warehouse.outbound": true,
    "warehouse.reserve": true,
    "warehouse.view_cost_price": true,
    "warehouse.print_barcode": true,
    "application.view": true,
    "application.create": true,
    "application.assign": true,
    "application.approve": true,
    "legal.view": true,
    "legal.create": true,
    "legal.approve": true,
    "settings.view": true,
    "settings.manage_users": false,
    "settings.view_audit": true,
    "chat.view": true,
    "zalo.view": true
  },
  procurement_lead: {
    "procurement.view": true,
    "procurement.create_pr": true,
    "procurement.approve_po": true,
    "warehouse.view": true,
    "warehouse.inbound": true,
    "warehouse.edit_inbound": true,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": true,
    "warehouse.print_barcode": false,
    "sales.view": false,
    "sales.create": false,
    "sales.edit": false,
    "sales.edit_delivery_slips": false,
    "sales.edit_customer": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "legal.view": true,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  procurement_specialist: {
    "procurement.view": true,
    "procurement.create_pr": true,
    "procurement.approve_po": false,
    "warehouse.view": true,
    "warehouse.inbound": true,
    "warehouse.edit_inbound": true,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": true,
    "warehouse.print_barcode": false,
    "sales.view": false,
    "sales.create": false,
    "sales.edit": false,
    "sales.edit_delivery_slips": false,
    "sales.edit_customer": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "legal.view": true,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  sales_head: {
    "sales.view": true,
    "sales.create": true,
    "sales.edit": true,
    "sales.edit_delivery_slips": true,
    "sales.edit_customer": true,
    "sales.delete": true,
    "sales.approve_discount": true,
    "sales.approve_quotes": true,
    "sales.approve_zero_price": true,
    "sales.approve_orders": true,
    "sales.export_excel": true,
    "warehouse.view": true,
    "warehouse.inbound": false,
    "warehouse.edit_inbound": false,
    "warehouse.outbound": false,
    "warehouse.reserve": true,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": true,
    "application.view": true,
    "application.create": true,
    "application.assign": false,
    "application.approve": false,
    "procurement.view": false,
    "procurement.create_pr": true,
    "procurement.approve_po": false,
    "legal.view": true,
    "legal.create": true,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": true
  },
  sales_rep: {
    "sales.view": true,
    "sales.create": true,
    "sales.edit": true,
    "sales.edit_delivery_slips": false,
    "sales.edit_customer": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "warehouse.view": true,
    "warehouse.inbound": false,
    "warehouse.edit_inbound": false,
    "warehouse.outbound": false,
    "warehouse.reserve": true,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": true,
    "application.view": true,
    "application.create": true,
    "application.assign": false,
    "application.approve": false,
    "procurement.view": false,
    "procurement.create_pr": true,
    "procurement.approve_po": false,
    "legal.view": true,
    "legal.create": true,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  warehouse_lead: {
    "warehouse.view": true,
    "warehouse.inbound": true,
    "warehouse.edit_inbound": true,
    "warehouse.outbound": true,
    "warehouse.reserve": true,
    "warehouse.view_cost_price": true,
    "warehouse.print_barcode": true,
    "procurement.view": true,
    "procurement.create_pr": true,
    "procurement.approve_po": false,
    "sales.view": true,
    "sales.create": false,
    "sales.edit": false,
    "sales.edit_delivery_slips": true,
    "sales.edit_customer": true,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "legal.view": false,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": true,
    "workspace.manage_templates": true
  },
  warehouse_specialist: {
    "warehouse.view": true,
    "warehouse.inbound": true,
    "warehouse.edit_inbound": true,
    "warehouse.outbound": true,
    "warehouse.reserve": true,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": true,
    "procurement.view": false,
    "procurement.create_pr": false,
    "procurement.approve_po": false,
    "sales.view": false,
    "sales.create": false,
    "sales.edit": false,
    "sales.edit_delivery_slips": false,
    "sales.edit_customer": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "legal.view": false,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  app_head: {
    "application.view": true,
    "application.create": true,
    "application.assign": true,
    "application.approve": true,
    "warehouse.view": true,
    "warehouse.inbound": false,
    "warehouse.outbound": false,
    "warehouse.reserve": true,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": false,
    "sales.view": false,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "procurement.view": false,
    "procurement.create_pr": true,
    "procurement.approve_po": false,
    "legal.view": false,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": true,
    "workspace.manage_templates": true
  },
  app_rep: {
    "application.view": true,
    "application.create": true,
    "application.assign": false,
    "application.approve": false,
    "warehouse.view": true,
    "warehouse.inbound": false,
    "warehouse.outbound": false,
    "warehouse.reserve": true,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": false,
    "sales.view": false,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "procurement.view": false,
    "procurement.create_pr": true,
    "procurement.approve_po": false,
    "legal.view": false,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  legal_head: {
    "legal.view": true,
    "legal.create": true,
    "legal.approve": true,
    "sales.view": true,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "procurement.view": true,
    "procurement.create_pr": false,
    "procurement.approve_po": false,
    "warehouse.view": false,
    "warehouse.inbound": false,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": true,
    "workspace.manage_templates": true
  },
  legal: {
    "legal.view": true,
    "legal.create": true,
    "legal.approve": false,
    "sales.view": true,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "procurement.view": true,
    "procurement.create_pr": false,
    "procurement.approve_po": false,
    "warehouse.view": false,
    "warehouse.inbound": false,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  accountant_head: {
    "sales.view": true,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": true,
    "sales.approve_quotes": true,
    "sales.approve_zero_price": true,
    "sales.approve_orders": true,
    "sales.export_excel": true,
    "warehouse.view": true,
    "warehouse.inbound": false,
    "warehouse.edit_inbound": true,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": true,
    "warehouse.print_barcode": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "procurement.view": true,
    "procurement.create_pr": false,
    "procurement.approve_po": true,
    "legal.view": true,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": true,
    "chat.view": true,
    "zalo.view": true,
    "workspace.manage_templates": true
  },
  accountant: {
    "sales.view": true,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": true,
    "warehouse.view": true,
    "warehouse.inbound": false,
    "warehouse.edit_inbound": true,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": true,
    "warehouse.print_barcode": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "procurement.view": true,
    "procurement.create_pr": false,
    "procurement.approve_po": false,
    "legal.view": true,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  admin_head: {
    "sales.view": true,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": true,
    "sales.approve_quotes": true,
    "sales.approve_zero_price": true,
    "sales.approve_orders": true,
    "sales.export_excel": true,
    "warehouse.view": true,
    "warehouse.inbound": false,
    "warehouse.edit_inbound": true,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": true,
    "warehouse.print_barcode": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "procurement.view": true,
    "procurement.create_pr": true,
    "procurement.approve_po": true,
    "legal.view": true,
    "legal.create": true,
    "legal.approve": true,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": true,
    "chat.view": true,
    "zalo.view": true,
    "workspace.manage_templates": true
  },
  hr_admin: {
    "sales.view": false,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "warehouse.view": false,
    "warehouse.inbound": false,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "procurement.view": true,
    "procurement.create_pr": true,
    "procurement.approve_po": false,
    "legal.view": true,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  admin_staff: {
    "sales.view": false,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "warehouse.view": false,
    "warehouse.inbound": false,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "procurement.view": true,
    "procurement.create_pr": true,
    "procurement.approve_po": false,
    "legal.view": true,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  qa_qc_lead: {
    "warehouse.view": true,
    "warehouse.inbound": true,
    "warehouse.outbound": true,
    "warehouse.reserve": true,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": true,
    "application.view": true,
    "application.create": false,
    "application.assign": false,
    "application.approve": true,
    "sales.view": false,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "procurement.view": false,
    "procurement.create_pr": false,
    "procurement.approve_po": false,
    "legal.view": true,
    "legal.create": false,
    "legal.approve": true,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": true,
    "workspace.manage_templates": true
  },
  qa_qc: {
    "warehouse.view": true,
    "warehouse.inbound": true,
    "warehouse.outbound": false,
    "warehouse.reserve": true,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": true,
    "application.view": true,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "sales.view": false,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "procurement.view": false,
    "procurement.create_pr": false,
    "procurement.approve_po": false,
    "legal.view": true,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  marketing: {
    "sales.view": true,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "warehouse.view": false,
    "warehouse.inbound": false,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "procurement.view": false,
    "procurement.create_pr": false,
    "procurement.approve_po": false,
    "legal.view": false,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  },
  staff: {
    "sales.view": false,
    "sales.create": false,
    "sales.edit": false,
    "sales.delete": false,
    "sales.approve_discount": false,
    "sales.approve_quotes": false,
    "sales.approve_zero_price": false,
    "sales.approve_orders": false,
    "sales.export_excel": false,
    "warehouse.view": false,
    "warehouse.inbound": false,
    "warehouse.outbound": false,
    "warehouse.reserve": false,
    "warehouse.view_cost_price": false,
    "warehouse.print_barcode": false,
    "application.view": false,
    "application.create": false,
    "application.assign": false,
    "application.approve": false,
    "procurement.view": false,
    "procurement.create_pr": true,
    "procurement.approve_po": false,
    "legal.view": false,
    "legal.create": false,
    "legal.approve": false,
    "settings.view": false,
    "settings.manage_users": false,
    "settings.view_audit": false,
    "chat.view": true,
    "zalo.view": false
  }
};

// Aliases cho các vai trò thường dùng
ROLE_PRESETS.sales = ROLE_PRESETS.sales_rep;
ROLE_PRESETS.warehouse = ROLE_PRESETS.warehouse_specialist;
ROLE_PRESETS.procurement = ROLE_PRESETS.procurement_specialist;
ROLE_PRESETS.application = ROLE_PRESETS.app_rep;
ROLE_PRESETS.chief_accountant = ROLE_PRESETS.accountant_head;

// Sales Admin: đơn hàng kinh doanh + Kho và Cung ứng hàng kinh doanh (công ty giao cho Sales Admin);
// các quyền phê duyệt (báo giá, chiết khấu, PO) vẫn thuộc trưởng phòng / cấp có thẩm quyền.
ROLE_PRESETS.sales_admin = Object.fromEntries(
  [...new Set([...Object.keys(ROLE_PRESETS.sales_rep), ...Object.keys(ROLE_PRESETS.warehouse_specialist), ...Object.keys(ROLE_PRESETS.procurement_specialist)])].map((k) => [
    k,
    !k.includes("approve") && Boolean(ROLE_PRESETS.sales_rep[k] || ROLE_PRESETS.warehouse_specialist[k] || ROLE_PRESETS.procurement_specialist[k]),
  ])
);

/** Khối của công ty, theo thứ tự hiển thị. */
export const COMPANY_BLOCKS = ["Điều Hành", "Khối Văn Phòng", "Khối Kinh Doanh", "Khối Kỹ Thuật – Nhà Máy"] as const;

/**
 * 11 phòng ban thực tế của ABT (danh sách nhân sự 11/2026), theo khối. Tên phòng là khóa chuẩn; các tên cũ / viết tắt
 * (Kế Toán, Kho Vận, Sản Xuất Kit, Kỹ Thuật – Thiết Bị…) quy về đây qua `canonicalDepartment`.
 * `staffRole` / `headRole`: vai trò mặc định khi file không ghi rõ; `factory`: phòng trong Khối Kỹ thuật – Nhà máy.
 *
 * Kho & Cung ứng tách theo khối: Kho và Cung ứng hàng kinh doanh do nhân viên phòng Kinh Doanh phụ trách
 * (phân hệ Quản Lý Kho, Cung Ứng); Kho và Cung ứng nhà máy là phòng "Cung ứng Kho" của Khối Kỹ thuật
 * (Kho Nhà Máy, Mua hàng Nhà máy — quyền cấp qua vai trò nhà máy, tài khoản Portal chỉ quyền cơ bản).
 */
export const COMPANY_DEPARTMENTS: { key: string; code: string; block: (typeof COMPANY_BLOCKS)[number]; headRole: string; staffRole: string; factory?: string }[] = [
  { key: "Ban Giám Đốc", code: "BOD", block: "Điều Hành", headRole: "admin", staffRole: "admin" },
  { key: "Hành chính", code: "HC", block: "Khối Văn Phòng", headRole: "accountant_head", staffRole: "accountant" },
  { key: "Kinh Doanh", code: "SALES", block: "Khối Kinh Doanh", headRole: "sales_head", staffRole: "sales_rep" },
  { key: "Marketing", code: "MKT", block: "Khối Kinh Doanh", headRole: "sales_head", staffRole: "marketing" },
  { key: "APP", code: "APP", block: "Khối Kinh Doanh", headRole: "app_head", staffRole: "app_rep" },
  // Phòng IT (thuộc Khối Kinh doanh, tách hẳn khỏi Khối Kỹ thuật): IT chung + nghiên cứu phần mềm. Có đơn vị nhà máy riêng
  // (IT / P-IT) để cấp quyền it.* (dự án và hồ sơ phần mềm IEC 62304) qua vai trò IT_HEAD / IT_STAFF; không có quyền rd.*.
  { key: "IT", code: "IT", block: "Khối Kinh Doanh", headRole: "it_head", staffRole: "it_staff", factory: "IT" },
  { key: "R&D", code: "P-RD", block: "Khối Kỹ Thuật – Nhà Máy", headRole: "rd_head", staffRole: "rd_staff", factory: "RD" },
  { key: "Sản xuất", code: "P-KIT", block: "Khối Kỹ Thuật – Nhà Máy", headRole: "kit_head", staffRole: "kit_staff", factory: "KIT" },
  { key: "Tổng hợp Oligo", code: "P-OLIGO", block: "Khối Kỹ Thuật – Nhà Máy", headRole: "oligo_head", staffRole: "oligo_staff", factory: "OLIGO" },
  { key: "KTCN", code: "P-DEVICE", block: "Khối Kỹ Thuật – Nhà Máy", headRole: "device_head", staffRole: "device_staff", factory: "DEVICE" },
  { key: "QC/QA", code: "P-QA", block: "Khối Kỹ Thuật – Nhà Máy", headRole: "qa_qc_lead", staffRole: "qa_qc", factory: "QA" },
  { key: "Cung ứng Kho", code: "P-KHO", block: "Khối Kỹ Thuật – Nhà Máy", headRole: "staff", staffRole: "staff", factory: "WH" },
];

/** Tên phòng chuẩn (khóa trong COMPANY_DEPARTMENTS) của một tên phòng bất kỳ, hoặc null nếu không nhận ra. */
export function canonicalDepartment(raw?: string | null): string | null {
  const s = (raw || "").toLowerCase().normalize("NFC").replace(/\s+/g, " ").trim();
  if (!s) return null;
  const exact = COMPANY_DEPARTMENTS.find((d) => d.key.toLowerCase() === s || d.code.toLowerCase() === s);
  if (exact) return exact.key;
  if (/^(phòng |bộ phận |p\.?\s?)?it$/.test(s) || s.includes("công nghệ thông tin") || s === "p-it") return "IT";
  if (s.includes("oligo")) return "Tổng hợp Oligo";
  if (s.includes("r&d") || s.includes("nghiên cứu")) return "R&D";
  if (s.includes("ktcn") || s.includes("kỹ thuật công nghệ") || s.includes("thiết bị") || s.includes("device")) return "KTCN";
  if (s.includes("sản xuất") || s.includes("sx kit")) return "Sản xuất";
  if (/\bq[ac]\b/.test(s) || s.includes("chất lượng") || s.includes("iso")) return "QC/QA";
  if (s === "app" || s.includes("ứng dụng") || s.includes("application")) return "APP";
  // the old business-block warehouse / procurement departments: now run by the Kinh Doanh staff
  if (["kho vận", "kho kinh doanh", "mua hàng & cung ứng", "cung ứng", "cung ứng kinh doanh", "procurement", "warehouse"].includes(s)) return "Kinh Doanh";
  if (s.includes("cung ứng") || s.includes("kho") || s.includes("mua hàng")) return "Cung ứng Kho";
  if (s.includes("marketing") || s.includes("tiếp thị")) return "Marketing";
  if (s.includes("kinh doanh") || s.includes("sales")) return "Kinh Doanh";
  if (s.includes("hành chính") || s.includes("nhân sự") || s.includes("kế toán") || s.includes("tài chính") || s.includes("pháp chế") || s.includes("legal")) return "Hành chính";
  if (s.includes("giám đốc") || s === "bod") return "Ban Giám Đốc";
  return null;
}

/** Trưởng / Phó phòng (bộ phận), Giám đốc, Quản đốc là cấp quản lý; Trưởng nhóm vẫn là cấp chuyên viên. */
export function isDepartmentLeaderPosition(posStr?: string | null): boolean {
  const pos = (posStr || "").toLowerCase().replace(/trường phòng/g, "trưởng phòng").trim();
  return (
    /(^|\s)(phó\s+)?trưởng\s+(phòng|bộ phận|ban)/.test(pos) ||
    pos.includes("phó phòng") ||
    pos.includes("phó bộ phận") ||
    pos.includes("quản đốc") ||
    pos.includes("kế toán trưởng") ||
    pos.includes("head") ||
    pos.includes("chief") ||
    (pos.includes("manager") && !pos.includes("product manager") && !pos.includes("account manager"))
  );
}

/**
 * Suy luận mã Vai trò hệ thống (System Role) chuẩn hóa từ Phòng ban, Chức vụ và Vai trò khai báo (nếu có).
 * Phân tách rõ ràng cấp Quản lý (Head / Lead) và cấp Chuyên viên / Nhân viên (Rep / Specialist / Staff).
 */
export function inferSystemRoleFromPosition(deptStr?: string, posStr?: string, explicitRole?: string): string {
  const rawRole = (explicitRole || "").toLowerCase().trim();
  const dept = (deptStr || "").toLowerCase().trim();
  const pos = (posStr || "").toLowerCase().trim();

  const isLeaderPos = isDepartmentLeaderPosition(posStr);

  // Nếu cột Vai trò hệ thống đã chỉ định rõ mã chuẩn có phân cấp
  const canonicalRoles = new Set([
    "admin",
    "sales_head",
    "sales_rep",
    "sales_admin",
    "marketing",
    "staff",
    "warehouse_lead",
    "warehouse",
    "warehouse_specialist",
    "procurement_lead",
    "procurement_specialist",
    "app_head",
    "app_rep",
    "admin_head",
    "hr_admin",
    "admin_staff",
    "accountant_head",
    "accountant",
    "qa_qc_lead",
    "qa_qc",
    "legal_head",
    "legal",
    "rd_head",
    "rd_staff",
    "kit_head",
    "kit_staff",
    "oligo_head",
    "oligo_staff",
    "device_head",
    "device_staff",
    "it_head",
    "it_staff",
  ]);

  if (canonicalRoles.has(rawRole)) {
    // Nếu trong file cũ ghi "app_head" nhưng chức vụ thực tế là Kỹ sư (không phải Trưởng/Phó/Head) thì chuẩn hóa về "app_rep"
    if (rawRole === "app_head" && pos && !isLeaderPos && (pos.includes("kỹ sư") || pos.includes("chuyên viên") || pos.includes("nhân viên") || pos.includes("specialist") || pos.includes("engineer"))) {
      return "app_rep";
    }
    // Nếu ghi chung "warehouse" nhưng chức vụ là Trưởng bộ phận kho -> "warehouse_lead"
    if (rawRole === "warehouse" && isLeaderPos) {
      return "warehouse_lead";
    }
    // Nếu ghi chung "accountant" nhưng chức vụ là Kế toán trưởng -> "accountant_head"
    if (rawRole === "accountant" && isLeaderPos) {
      return "accountant_head";
    }
    // Nếu ghi chung "qa_qc" nhưng chức vụ là Trưởng bộ phận QA/QC -> "qa_qc_lead"
    if (rawRole === "qa_qc" && isLeaderPos) {
      return "qa_qc_lead";
    }
    // Nếu ghi chung "legal" nhưng chức vụ là Trưởng bộ phận Pháp chế -> "legal_head"
    if (rawRole === "legal" && isLeaderPos) {
      return "legal_head";
    }
    return rawRole === "warehouse_specialist" ? "warehouse" : rawRole;
  }

  // Nếu cột Vai trò ghi chung "procurement" -> phân tách theo chức vụ
  if (rawRole === "procurement") {
    return isLeaderPos ? "procurement_lead" : "procurement_specialist";
  }

  const combined = `${rawRole} ${pos} ${dept}`;

  // 1. Kế toán / Tài chính (kiểm tra trước để "Kế toán kho" không bị nhận nhầm sang Kho vận)
  if (pos.includes("kế toán") || dept.includes("kế toán") || pos.includes("tài chính") || dept.includes("tài chính") || rawRole.includes("accountant") || rawRole.includes("chief accountant")) {
    return isLeaderPos || rawRole.includes("chief") || rawRole.includes("head") || rawRole.includes("trưởng")
      ? "accountant_head"
      : "accountant";
  }

  // 2. Ban Giám Đốc / Admin (loại trừ "Sales Admin" / "Admin Kinh Doanh")
  const isSalesAdmin = pos.includes("sales admin") || pos.includes("sale admin") || pos.includes("admin kinh doanh") || rawRole.includes("sales admin");
  if (
    !isSalesAdmin &&
    (rawRole === "director" ||
      rawRole === "root" ||
      pos.includes("tổng giám đốc") ||
      pos.includes("phó giám đốc") ||
      pos.includes("cố vấn cấp cao") ||
      pos.includes("giám đốc") ||
      dept.includes("ban giám đốc") ||
      dept === "bod" ||
      rawRole.includes("giám đốc") ||
      rawRole.includes("director") ||
      rawRole.includes("ceo") ||
      (dept.includes("nhân sự") && isLeaderPos))
  ) {
    return "admin";
  }

  // Phòng ban thực tế của công ty: vai trò mặc định theo phòng, trừ các vị trí làm việc khác chuyên môn của phòng
  const deptDef = COMPANY_DEPARTMENTS.find((d) => d.key === canonicalDepartment(deptStr));
  if (deptDef) {
    if (pos.includes("lái xe") || (deptDef.key !== "IT" && /(^|\s)it(\s|$)/.test(pos))) return "staff";
    // Khối Kỹ thuật – Nhà máy: the department's own role; its warehouse / purchasing work is in the factory modules
    if (deptDef.factory) return isLeaderPos ? deptDef.headRole : deptDef.staffRole;
    // Sales Admin phụ trách đơn hàng, Kho và Cung ứng hàng kinh doanh
    if (pos.includes("sales admin") || pos.includes("sale admin") || pos.includes("admin kinh doanh")) return "sales_admin";
    // Kho & Cung ứng hàng kinh doanh: business-block staff assigned to them
    if (pos.includes("cung ứng") || pos.includes("mua hàng")) return isLeaderPos ? "procurement_lead" : "procurement_specialist";
    if (pos.includes("giao nhận") || pos.includes("thủ kho") || /(^|\s)kho(\s|$)/.test(pos)) return isLeaderPos ? "warehouse_lead" : "warehouse";
    if (pos.includes("pháp chế") || pos.includes("pháp lý")) return isLeaderPos ? "legal_head" : "legal";
    if (pos.includes("kế toán") || pos.includes("tài chính")) return isLeaderPos ? "accountant_head" : "accountant";
    if (pos.includes("nhân sự")) return isLeaderPos ? "admin_head" : "hr_admin";
    if (pos.includes("hành chánh") || pos.includes("hành chính")) return isLeaderPos ? "admin_head" : "admin_staff";
    return isLeaderPos ? deptDef.headRole : deptDef.staffRole;
  }

  // 3. Kinh Doanh & Marketing
  if (
    dept.includes("kinh doanh") ||
    dept.includes("sales") ||
    dept.includes("marketing") ||
    pos.includes("kinh doanh") ||
    pos.includes("sales") ||
    pos.includes("product manager") ||
    rawRole.includes("sales")
  ) {
    return isLeaderPos || rawRole.includes("head") ? "sales_head" : "sales_rep";
  }

  // 4. Kho Vận & Chuỗi Lạnh
  if (dept.includes("kho") || dept.includes("warehouse") || dept.includes("logistics") || pos.includes("kho") || pos.includes("giao nhận") || rawRole.includes("warehouse")) {
    return isLeaderPos || rawRole.includes("lead") || rawRole.includes("manager") ? "warehouse_lead" : "warehouse";
  }

  // 5. Mua Hàng & Cung Ứng
  if (dept.includes("cung ứng") || dept.includes("mua hàng") || dept.includes("procurement") || pos.includes("mua hàng") || pos.includes("cung ứng") || rawRole.includes("procurement")) {
    return isLeaderPos || rawRole.includes("lead") || rawRole.includes("head") ? "procurement_lead" : "procurement_specialist";
  }

  // 6. Kỹ Thuật & Ứng Dụng (Application)
  if (
    dept.includes("kỹ thuật") ||
    dept.includes("ứng dụng") ||
    dept.includes("application") ||
    pos.includes("kỹ thuật") ||
    pos.includes("ứng dụng") ||
    pos.includes("kỹ sư") ||
    pos.includes("service engineer") ||
    rawRole.includes("app") ||
    rawRole.includes("application")
  ) {
    return isLeaderPos || rawRole.includes("head") ? "app_head" : "app_rep";
  }

  // 7. QA / QC
  if (dept.includes("qa") || dept.includes("qc") || dept.includes("chất lượng") || pos.includes("qa") || pos.includes("qc") || pos.includes("chất lượng") || pos.includes("iso") || combined.includes("qa_qc")) {
    return isLeaderPos || rawRole.includes("lead") || rawRole.includes("manager") ? "qa_qc_lead" : "qa_qc";
  }

  // 8. Pháp Chế
  if (dept.includes("pháp chế") || dept.includes("legal") || pos.includes("pháp chế") || pos.includes("pháp lý") || rawRole.includes("legal")) {
    return isLeaderPos || rawRole.includes("head") || rawRole.includes("lead") ? "legal_head" : "legal";
  }

  return "sales_rep";
}

// Hàm phân giải vai trò linh hoạt theo Tên chức danh và Phòng ban
export function resolveRolePreset(roleName?: string, deptName?: string): Record<string, boolean> {
  const role = (roleName || "").toLowerCase().trim();
  const dept = (deptName || "").toLowerCase().trim();

  if (ROLE_PRESETS[role]) {
    return ROLE_PRESETS[role];
  }

  // 1. Ban Giám Đốc / Admin
  if (
    role === "director" || 
    role === "admin" || 
    role.includes("giám đốc")
  ) {
    return ROLE_PRESETS.director;
  }

  // 2. Mua Hàng & Cung Ứng
  if (
    role.includes("procurement") || 
    role.includes("cung ứng") || 
    role.includes("mua hàng") || 
    role.includes("thu mua") || 
    role.includes("purchasing") ||
    dept.includes("cung ứng") || 
    dept.includes("mua hàng") || 
    dept.includes("procurement") ||
    dept.includes("purchasing") ||
    dept.includes("thu mua")
  ) {
    if (role.includes("lead") || role.includes("trưởng") || role.includes("head") || role.includes("manager")) {
      return ROLE_PRESETS.procurement_lead;
    }
    return ROLE_PRESETS.procurement_specialist;
  }

  // 3. Kinh Doanh
  if (
    role.includes("sales") || 
    role.includes("kinh doanh") || 
    role.includes("product manager") ||
    dept.includes("kinh doanh") || 
    dept.includes("sales")
  ) {
    if (role.includes("head") || role.includes("trưởng") || role.includes("phó") || (role.includes("manager") && !role.includes("product manager"))) {
      return ROLE_PRESETS.sales_head;
    }
    return ROLE_PRESETS.sales_rep;
  }

  // 4. Kho Vận
  if (
    role.includes("warehouse") || 
    role.includes("kho") || 
    dept.includes("kho") || 
    dept.includes("warehouse")
  ) {
    if (role.includes("lead") || role.includes("trưởng") || role.includes("phụ trách") || role.includes("manager")) {
      return ROLE_PRESETS.warehouse_lead;
    }
    return ROLE_PRESETS.warehouse_specialist;
  }

  // 5. Application / Kỹ Thuật
  if (
    role.includes("application") || 
    role.includes("app_") || 
    role.includes("ứng dụng") || 
    role.includes("kỹ thuật") ||
    dept.includes("application") || 
    dept.includes("ứng dụng") || 
    dept.includes("kỹ thuật")
  ) {
    if (role.includes("head") || role.includes("trưởng") || role.includes("manager")) {
      return ROLE_PRESETS.app_head;
    }
    return ROLE_PRESETS.app_rep;
  }

  // 6. Pháp Chế
  if (
    role.includes("legal") || 
    role.includes("pháp chế") || 
    dept.includes("pháp chế") || 
    dept.includes("legal")
  ) {
    if (role.includes("head") || role.includes("lead") || role.includes("trưởng")) {
      return ROLE_PRESETS.legal_head;
    }
    return ROLE_PRESETS.legal;
  }

  // 7. Kế Toán
  if (
    role.includes("accountant") || 
    role.includes("kế toán") || 
    dept.includes("kế toán")
  ) {
    if (role.includes("head") || role.includes("chief") || role.includes("trưởng")) {
      return ROLE_PRESETS.accountant_head;
    }
    return ROLE_PRESETS.accountant;
  }

  // 7b. Hành chánh / Nhân sự
  if (
    role.includes("hr_admin") ||
    role.includes("admin_staff") ||
    role.includes("admin_head") ||
    role.includes("nhân sự") ||
    role.includes("hành chánh") ||
    role.includes("hành chính")
  ) {
    if (role.includes("head") || role.includes("trưởng") || role.includes("phó")) {
      return ROLE_PRESETS.admin_head;
    }
    return role.includes("nhân sự") || role === "hr_admin" ? ROLE_PRESETS.hr_admin : ROLE_PRESETS.admin_staff;
  }

  // 8. QA/QC
  if (role.includes("qa") || role.includes("qc") || dept.includes("qa") || dept.includes("qc")) {
    if (role.includes("lead") || role.includes("head") || role.includes("trưởng") || role.includes("manager")) {
      return ROLE_PRESETS.qa_qc_lead;
    }
    return ROLE_PRESETS.qa_qc;
  }

  // 9. Marketing
  if (role.includes("marketing") || dept.includes("marketing")) {
    return ROLE_PRESETS.marketing;
  }

  // 10. Manager chung
  if (role.includes("manager") || role.includes("quản lý")) {
    return ROLE_PRESETS.manager;
  }

  return ROLE_PRESETS[role] || ROLE_PRESETS.staff;
}

// Lấy bộ quyền mặc định khi chọn gán nhanh theo phòng ban
export function getDefaultDepartmentPermissions(departmentName: string, positionName?: string): Record<string, boolean> {
  const preset = resolveRolePreset(positionName, departmentName);
  const result: Record<string, boolean> = {};

  PERMISSION_GROUPS.forEach(g => {
    g.permissions.forEach(p => {
      result[p.key] = Boolean(preset["*"] || preset[p.key]);
    });
  });

  // Quyền Danh mục sản phẩm: suy ra từ quyền cũ của mẫu (đọc / ghi danh mục, xem giá vốn)
  Object.assign(result, deriveCatalogDefaults(preset));

  return result;
}

/** Quyền mặc định của khu Chăm sóc KH & Sự cố khi Quản trị chưa tick riêng cho tài khoản. */
export function careDefaultPermission(permissionKey: string, has: (k: string) => boolean): boolean {
  switch (permissionKey) {
    case "care.view":
      return has("sales.view") || has("application.view");
    case "care.sales.manage":
      return has("sales.view");
    // Kinh doanh mặc định cũng có quyền xem Application (gửi yêu cầu phối hợp), nên chỉ người Application
    // (có quyền Application, không có quyền Kinh doanh) mới mặc định ghi chăm sóc kỹ thuật / xử lý sự cố
    case "care.tech.manage":
    case "care.incident.handle":
      return has("application.view") && !has("sales.view");
    case "care.incident.report":
      return has("care.view");
    default:
      return false;
  }
}

export function hasPermission(user: any, permissionKey: string): boolean {
  if (!user) return false;

  // 1. Phân hệ dùng chung: Chat nội bộ và Điều hành công việc luôn mở cho toàn bộ nhân sự đã đăng nhập
  if (permissionKey === "chat.view" || permissionKey === "workspace.view") {
    return true;
  }

  const role = (user.role || "").toLowerCase().trim();
  const dept = (user.department || "").toLowerCase().trim();
  const username = (user.username || "").toLowerCase().trim();

  // 2. Ban Giám Đốc hoặc Super Admin: Toàn quyền hệ thống.
  // Chỉ dựa vào vai trò (do Quản trị viên đặt), không dựa vào tên phòng ban: phòng ban là chữ tự do
  // ("Trợ lý Giám đốc", "Phó Giám đốc KD"...) và trước đây tự động thành toàn quyền.
  if (
    role === "director" ||
    role === "admin" ||
    username === "admin" ||
    role.includes("giám đốc")
  ) {
    return true;
  }

  // Kế toán (Chief Accountant / Accountant) mặc định luôn được xem kho, xem giá vốn, chỉnh sửa/bổ sung phiếu nhập kho (PNK) & truy cập Cung ứng
  if (
    role.includes("accountant") ||
    role.includes("kế toán") ||
    dept.includes("kế toán")
  ) {
    if (
      permissionKey === "warehouse.view" ||
      permissionKey === "warehouse.edit_inbound" ||
      permissionKey === "warehouse.view_cost_price" ||
      permissionKey === "procurement.view"
    ) {
      return true;
    }
  }

  // 3. Phân quyền tùy biến chi tiết (Custom PBAC): Ưu tiên cao nhất nếu Admin đã cấu hình riêng cho tài khoản
  let userPerms = user.permissions;
  if (typeof userPerms === "string") {
    try { userPerms = JSON.parse(userPerms); } catch (e) { userPerms = {}; }
  }
  if (userPerms && typeof userPerms === "object") {
    if (userPerms[permissionKey] !== undefined) {
      return Boolean(userPerms[permissionKey]);
    }
  }

  // Chăm sóc KH & Sự cố: chưa tick riêng thì suy ra từ quyền Kinh doanh / Application
  if (permissionKey.startsWith("care.")) {
    return careDefaultPermission(permissionKey, (k) => hasPermission(user, k));
  }

  // Danh mục sản phẩm: chưa tick riêng thì suy ra từ quyền cũ (đọc / ghi danh mục, xem giá vốn)
  if (permissionKey.startsWith("catalog.")) {
    return Boolean(catalogPermissionDefault(permissionKey, (k) => hasPermission(user, k)));
  }

  // 4. BẢO ĐẢM TRUY CẬP PHÒNG BAN (Department Access Guarantee):
  // Nhân sự thuộc phòng ban nào thì BẮT BUỘC ĐƯỢC VÀO phân hệ chính của phòng ban đó!
  if (permissionKey === "procurement.view") {
    if (
      dept.includes("cung ứng") || 
      dept.includes("mua hàng") || 
      dept.includes("procurement") || 
      dept.includes("purchasing") || 
      dept.includes("thu mua") ||
      role.includes("procurement") || 
      role.includes("cung ứng") || 
      role.includes("mua hàng") || 
      role.includes("thu mua")
    ) {
      return true;
    }
  }

  if (permissionKey === "sales.view") {
    if (
      dept.includes("kinh doanh") || 
      dept.includes("sales") || 
      dept.includes("bán hàng") ||
      role.includes("sales") || 
      role.includes("kinh doanh") || 
      role.includes("bán hàng")
    ) {
      return true;
    }
  }

  if (permissionKey === "warehouse.view") {
    if (
      dept.includes("kho") || 
      dept.includes("warehouse") || 
      role.includes("warehouse") || 
      role.includes("kho")
    ) {
      return true;
    }
  }

  if (permissionKey === "application.view") {
    if (
      dept.includes("ứng dụng") || 
      dept.includes("application") || 
      dept.includes("kỹ thuật") || 
      role.includes("application") || 
      role.includes("app") || 
      role.includes("kỹ thuật")
    ) {
      return true;
    }
  }

  if (permissionKey === "legal.view") {
    if (
      dept.includes("pháp chế") || 
      dept.includes("legal") || 
      role.includes("legal") || 
      role.includes("pháp chế")
    ) {
      return true;
    }
  }

  // 5. Điều hành Zalo OA & Quản lý Quy trình Mẫu: Dành cho BGĐ, Quản lý, Trưởng/Phó phòng hoặc tài khoản được cấp quyền
  if (permissionKey === "zalo.view" || permissionKey === "workspace.manage_templates") {
    if (
      role.includes("manager") || 
      role.includes("sales_head") || 
      role.includes("head") || 
      role.includes("lead") || 
      role.includes("chief") || 
      role.includes("trưởng") || 
      role.includes("phó")
    ) {
      return true;
    }
    if (permissionKey === "zalo.view") return false;
  }

  // 6. Theo Preset vai trò chuẩn
  const preset = resolveRolePreset(user.role, user.department);
  if (preset["*"]) return true;
  return Boolean(preset[permissionKey]);
}

export function getEffectivePermissions(user: any): Record<string, boolean> {
  if (!user) return {};
  const result: Record<string, boolean> = {};
  
  PERMISSION_GROUPS.forEach(g => {
    g.permissions.forEach(p => {
      result[p.key] = hasPermission(user, p.key);
    });
  });

  DEPARTMENT_MODULES.forEach(m => {
    if (result[m.key] === undefined) {
      result[m.key] = hasPermission(user, m.key);
    }
  });

  // Bảo đảm các quyền tùy biến đã lưu trong user.permissions luôn được ánh xạ chính xác
  let userPerms = user.permissions;
  if (typeof userPerms === "string") {
    try { userPerms = JSON.parse(userPerms); } catch (e) { userPerms = {}; }
  }
  if (userPerms && typeof userPerms === "object") {
    Object.entries(userPerms).forEach(([k, v]) => {
      result[k] = Boolean(v);
    });
  }

  return result;
}
