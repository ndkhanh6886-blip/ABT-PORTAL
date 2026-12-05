/** Hằng số dùng chung (máy chủ + giao diện) của khu "Chăm sóc KH & Sự cố" (Khối Kinh doanh). */

export const INCIDENT_CATEGORIES: Record<string, string> = {
  PRODUCT_QUALITY: "Chất lượng sản phẩm / kết quả xét nghiệm",
  INSTRUMENT: "Thiết bị / máy móc",
  DELIVERY: "Giao hàng / bảo quản / chuỗi lạnh",
  DOCUMENT: "Chứng từ / hóa đơn / hồ sơ",
  SERVICE: "Thái độ phục vụ / hỗ trợ",
  OTHER: "Khác",
};

export const INCIDENT_SEVERITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;

export const INCIDENT_SEVERITY_LABEL: Record<string, string> = {
  LOW: "Thấp",
  MEDIUM: "Trung bình",
  HIGH: "Cao",
  CRITICAL: "Nghiêm trọng",
};

/** Các bước xử lý sự cố (current_step) như quy trình 6 bước ở phòng Application. */
export const INCIDENT_STEPS: Record<string, string> = {
  Step1: "Bước 1: Tiếp nhận",
  Step2: "Bước 2: Xác nhận",
  Step3: "Bước 3: Khai thác sâu",
  Step4: "Bước 4: Dự đoán nguyên nhân",
  Step5: "Bước 5: Thí nghiệm kiểm chứng",
  Step6: "Bước 6: Giải pháp & CAPA",
  Completed: "Đã hoàn thành",
};

export const INCIDENT_SOURCE_LABEL: Record<string, string> = {
  PORTAL: "Khách báo qua cổng",
  SALES: "Kinh doanh báo",
  APP: "Application báo",
};
