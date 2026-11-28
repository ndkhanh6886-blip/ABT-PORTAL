import * as XLSX from "xlsx";
import skuMetaSeedRaw from "./catalogSkuMetaSeed.json";

export type CatalogStandardSheet =
    | "Thiết bị"
    | "Kit test"
    | "Hóa chất"
    | "Vật tư"
    | "Oligo"
    | "Giải pháp tự pha";

export const CATALOG_STANDARD_SHEETS: CatalogStandardSheet[] = [
    "Thiết bị",
    "Kit test",
    "Hóa chất",
    "Vật tư",
    "Oligo",
    "Giải pháp tự pha",
];

export type CatalogReleaseStatus = "Available" | "Coming soon" | "Ngừng kinh doanh";

export interface CatalogSkuSeedMeta {
    sheet?: CatalogStandardSheet;
    status?: string;
    regNo?: string;
    cfsNo?: string;
    purification?: string;
    hsd?: string;
    appTag?: string;
}

const SKU_META_SEED: Record<string, CatalogSkuSeedMeta> = skuMetaSeedRaw as Record<string, CatalogSkuSeedMeta>;

export interface CatalogChangelogEntry {
    id: string;
    version: string;
    date: string;
    sheet: string;
    action: "add" | "update" | "delete" | "version" | "import";
    code?: string;
    content: string;
    note?: string;
    user: string;
}

export interface CatalogProductSnapshotItem {
    code: string;
    name: string;
    sheet: CatalogStandardSheet;
    status: CatalogReleaseStatus;
    size: string;
    price: number;
    priceDealer1: number;
    priceDealer2: number;
    regNo: string;
    cfsNo: string;
    purification: string;
}

export interface CatalogVersionSnapshot {
    version: string;
    fileName: string;
    applyDate: string;
    createdAt: string;
    createdBy: string;
    totalProducts: number;
    availableCount: number;
    comingSoonCount: number;
    discontinuedCount: number;
    summary: string;
    addedCount: number;
    modifiedCount: number;
    removedCount: number;
    snapshotMap?: Record<string, CatalogProductSnapshotItem>;
}

export interface CatalogVersionState {
    currentVersion: string;
    activeFileName: string;
    lastModified: string;
    workingFolder: string;
    autoBackupEnabled: boolean;
    dealer1DefaultDiscountPct: number;
    dealer2DefaultDiscountPct: number;
    changelog: CatalogChangelogEntry[];
    versions: CatalogVersionSnapshot[];
    sessionChanges: CatalogChangelogEntry[];
}

export const DEFAULT_CATALOG_CHANGELOG: CatalogChangelogEntry[] = [
    {
        id: "chg-v4-1",
        version: "Ver 04_2026",
        date: "20/11/2026",
        sheet: "Kit test",
        action: "update",
        code: "LBC-018",
        content: "Sheet Kit test: Cập nhật giá bán lẻ niêm yết các mã nhóm Tế bào học LBC-010 (550.000 đ), LBC-018 (2.100.000 đ), LBC-019 (462.000 đ), LBC-020 (462.000 đ), LBC-022 (26.250 đ), LBC-033 (682.000 đ).",
        note: "Bổ sung giá bán lẻ theo bảng giá Ver 04_2026 (CFS)",
        user: "Quản trị hệ thống (admin)",
    },
    {
        id: "chg-v4-2",
        version: "Ver 04_2026",
        date: "20/11/2026",
        sheet: "Vật tư",
        action: "update",
        code: "LBCR-01",
        content: "Sheet Vật tư: Cập nhật mã LBCR-01 (LBC Gravity Sedimentation Rack) — Giá niêm yết: 8.800.000 đ; bổ sung ghi chú vật tư tương thích cho các mã ATC-001, ATC-002, ADP-001, ADP-002.",
        note: "Tự động từ Quản lý Bảng Giá (Ver 04_2026)",
        user: "Quản trị hệ thống (admin)",
    },
    {
        id: "chg-v4-3",
        version: "Ver 04_2026",
        date: "16/10/2026",
        sheet: "Thiết bị",
        action: "add",
        code: "PCR-V08P",
        content: "Sheet Thiết bị: Bổ sung mã PCR-V08P (Laminar Flow PCR Cabinet); cập nhật trạng thái lưu hành cho EZ16P, EZ32P và lộ trình ngừng chào mới năm 2027 cho EZ32, STERI 200, EZ01.",
        note: "Bổ sung mã mới & chuẩn hóa trạng thái thiết bị",
        user: "Quản trị hệ thống (admin)",
    },
    {
        id: "chg-v3-1",
        version: "Ver 03_2026",
        date: "03/10/2026",
        sheet: "Thiết bị",
        action: "add",
        code: "PGS-01",
        content: "Sheet Thiết bị: Bổ sung các mã thiết bị mới PGS-01, LCM-16, FQS-16, POC-01 vào danh mục phân phối chính thức.",
        note: "Phát hành phiên bản Ver 03_2026",
        user: "Quản trị hệ thống (admin)",
    },
    {
        id: "chg-v3-2",
        version: "Ver 03_2026",
        date: "03/10/2026",
        sheet: "Kit test",
        action: "add",
        code: "LBC-001",
        content: "Sheet Kit test: Bổ sung các mã SQH-023, SQH-016, SQS-018, MQS-205, MQS-206, MQV-129 và bộ mã LBC-001 đến LBC-036; hủy mã DD-100.",
        note: "Phát hành phiên bản Ver 03_2026",
        user: "Quản trị hệ thống (admin)",
    },
    {
        id: "chg-v3-3",
        version: "Ver 03_2026",
        date: "03/10/2026",
        sheet: "Hóa chất",
        action: "add",
        code: "DM50-01",
        content: "Sheet Hóa chất & Giải pháp tự pha: Bổ sung các mã DM50-01, DM50-02, DM100-01, DM100-02, DM5K-01, DM5K-02 và bộ mã PIP-72, PIP-73, POP-72, POP-73, AMP-72, AMP-73.",
        note: "Phát hành phiên bản Ver 03_2026",
        user: "Quản trị hệ thống (admin)",
    },
    {
        id: "chg-v3-4",
        version: "Ver 03_2026",
        date: "03/10/2026",
        sheet: "Oligo",
        action: "add",
        code: "NH2.250",
        content: "Sheet Oligo & Vật tư: Bổ sung mã NH2.250 (Sheet Oligo), bổ sung mã LBCR-01 và hủy mã PL019 (Sheet Vật tư).",
        note: "Phát hành phiên bản Ver 03_2026",
        user: "Quản trị hệ thống (admin)",
    },
    {
        id: "chg-v2-1",
        version: "Ver 02_2026",
        date: "15/06/2026",
        sheet: "Kit test",
        action: "update",
        code: "SQV-116",
        content: "Sheet Kit test: Mở kinh doanh trở lại mã SQV-116; chuyển sang trạng thái sẵn sàng kinh doanh (Available) cho MQV-204, SQH-022, LBC-022; cập nhật các mã dự kiến kinh doanh LBC-013, LBC-014, HM-007, HM-008.",
        note: "Phát hành phiên bản Ver 02_2026",
        user: "Quản trị hệ thống (admin)",
    },
    {
        id: "chg-v1-1",
        version: "Ver 01_2026",
        date: "10/01/2026",
        sheet: "Chung",
        action: "version",
        content: "Ban hành Danh mục sản phẩm & Bảng giá chuẩn đầu năm Ver 01_2026: Bổ sung thiết bị IMS-24, ICP-D2; hóa chất DD-111, PC-01, PC-02; tự pha PIP/POP/AMP 69-71; quy cách 250nmol cho Primer Oligo.",
        note: "Phát hành phiên bản Ver 01_2026",
        user: "Quản trị hệ thống (admin)",
    },
];

export const DEFAULT_CATALOG_VERSIONS: CatalogVersionSnapshot[] = [
    {
        version: "Ver 04_2026",
        fileName: "BG SP ABT Ver 04_2026 (CFS).xlsx",
        applyDate: "2026-11-20",
        createdAt: "20/11/2026 15:09:34",
        createdBy: "Quản trị hệ thống",
        totalProducts: 878,
        availableCount: 858,
        comingSoonCount: 20,
        discontinuedCount: 0,
        summary:
            "Sheet Thiết bị:\n- Bổ sung mã PCR-V08P - Laminar Flow PCR Cabinet\n- Cập nhật ghi chú lưu hành cho EZ16P, EZ32P và lộ trình 2027 cho EZ32, STERI 200, EZ01\n\nSheet Kit test:\n- Cập nhật giá bán lẻ niêm yết cho nhóm sản phẩm LBC-010, LBC-018, LBC-019, LBC-020, LBC-022, LBC-033 và MQV-129\n\nSheet Vật tư:\n- Cập nhật giá bán lẻ mã LBCR-01 (8.800.000 đ) và ghi chú tương thích cho ATC-001, ATC-002, ADP-001, ADP-002",
        addedCount: 4,
        modifiedCount: 16,
        removedCount: 0,
    },
    {
        version: "Ver 03_2026",
        fileName: "BG SP ABT Ver 03_2026 (CFS).xlsx",
        applyDate: "2026-10-03",
        createdAt: "03/10/2026 09:30:00",
        createdBy: "Quản trị hệ thống",
        totalProducts: 874,
        availableCount: 854,
        comingSoonCount: 20,
        discontinuedCount: 0,
        summary:
            "Sheet Thiết bị: Bổ sung PGS-01, LCM-16, FQS-16, POC-01.\nSheet Kit test: Bổ sung SQH-023, SQH-016, SQS-018, MQS-205, MQS-206, MQV-129 và bộ mã LBC-001..LBC-036.\nSheet Hóa chất & Tự pha: Bổ sung DM50/DM100/DM5K và PIP/POP/AMP 72-73.\nSheet Oligo & Vật tư: Bổ sung NH2.250, LBCR-01.",
        addedCount: 48,
        modifiedCount: 5,
        removedCount: 2,
    },
    {
        version: "Ver 02_2026",
        fileName: "BG SP ABT Ver 02_2026 (CFS).xlsx",
        applyDate: "2026-06-15",
        createdAt: "15/06/2026 08:45:00",
        createdBy: "Quản trị hệ thống",
        totalProducts: 828,
        availableCount: 810,
        comingSoonCount: 18,
        discontinuedCount: 0,
        summary:
            "Mở kinh doanh lại mã SQV-116; chuyển trạng thái Available cho MQV-204, SQH-022, LBC-022; cập nhật danh sách mã dự kiến kinh doanh LBC-013, LBC-014, HM-007, HM-008.",
        addedCount: 7,
        modifiedCount: 4,
        removedCount: 0,
    },
    {
        version: "Ver 01_2026",
        fileName: "BG SP ABT Ver 01_2026 (CFS).xlsx",
        applyDate: "2026-01-10",
        createdAt: "10/01/2026 08:00:00",
        createdBy: "Quản trị hệ thống",
        totalProducts: 821,
        availableCount: 805,
        comingSoonCount: 16,
        discontinuedCount: 0,
        summary:
            "Ban hành Bảng giá & Danh mục sản phẩm chuẩn đầu năm 2026 (Ver 01_2026) trên toàn hệ thống 6 nhóm ngành hàng.",
        addedCount: 28,
        modifiedCount: 14,
        removedCount: 22,
    },
];

export const DEFAULT_CATALOG_VERSION_STATE: CatalogVersionState = {
    currentVersion: "Ver 04_2026",
    activeFileName: "BG SP ABT Ver 04_2026 (CFS).xlsx",
    lastModified: "20/11/2026 15:09:34",
    workingFolder: "OneDrive / Danh mục SP",
    autoBackupEnabled: true,
    dealer1DefaultDiscountPct: 50,
    dealer2DefaultDiscountPct: 25,
    changelog: DEFAULT_CATALOG_CHANGELOG,
    versions: DEFAULT_CATALOG_VERSIONS,
    sessionChanges: [],
};

/**
 * Tìm metadata gốc từ seed bảng mã ABT (Số ĐKLH, Giấy CFS, Sheet chuẩn, Tinh sạch mặc định, HSD, Trạng thái)
 */
export function lookupSeedCatalogMeta(code: string): CatalogSkuSeedMeta | undefined {
    const clean = String(code || "").trim();
    if (!clean) return undefined;
    if (SKU_META_SEED[clean]) return SKU_META_SEED[clean];
    const upper = clean.toUpperCase();
    for (const [k, v] of Object.entries(SKU_META_SEED)) {
        if (k.toUpperCase() === upper) return v;
    }
    return undefined;
}

/**
 * Xác định Sheet chuẩn (1 trong 6 sheet của ABT Price & Catalog Manager:
 * Thiết bị | Kit test | Hóa chất | Vật tư | Oligo | Giải pháp tự pha)
 */
export function resolveCatalogSheet(p: any): CatalogStandardSheet {
    if (p?.catalogSheet && CATALOG_STANDARD_SHEETS.includes(p.catalogSheet as CatalogStandardSheet)) {
        return p.catalogSheet as CatalogStandardSheet;
    }
    const seed = lookupSeedCatalogMeta(p?.code);
    if (seed?.sheet && CATALOG_STANDARD_SHEETS.includes(seed.sheet)) {
        return seed.sheet;
    }
    const codeUpper = String(p?.code || "").trim().toUpperCase();
    const catLower = `${p?.category || ""} ${p?.subCategory || ""} ${p?.name || ""}`.toLowerCase();

    if (
        codeUpper.startsWith("PIP-") ||
        codeUpper.startsWith("POP-") ||
        codeUpper.startsWith("AMP-") ||
        catLower.includes("tự pha") ||
        catLower.includes("primer pack") ||
        catLower.includes("probe pack") ||
        catLower.includes("amplicon")
    ) {
        return "Giải pháp tự pha";
    }
    if (
        catLower.includes("oligo") ||
        codeUpper.startsWith("PR-") ||
        codeUpper.startsWith("PB-") ||
        codeUpper.startsWith("STD-") ||
        codeUpper.startsWith("LONG-") ||
        /^(FAM|HEX|VIC|ROX|CY5|TAMRA|JOE|TET|BHQ)/i.test(codeUpper)
    ) {
        return "Oligo";
    }
    if (
        p?.isEquipment ||
        catLower.includes("thiết bị") ||
        catLower.includes("máy ") ||
        catLower.includes("tủ ") ||
        codeUpper.startsWith("EQ-") ||
        codeUpper.startsWith("SYS-") ||
        codeUpper.startsWith("BSC-") ||
        codeUpper.startsWith("PCR-") ||
        codeUpper.startsWith("EZ")
    ) {
        return "Thiết bị";
    }
    if (
        catLower.includes("vật tư") ||
        catLower.includes("tiêu hao") ||
        catLower.includes("dụng cụ") ||
        codeUpper.startsWith("AVT-") ||
        codeUpper.startsWith("ATC-") ||
        codeUpper.startsWith("ADP-") ||
        codeUpper.startsWith("AHQT-") ||
        codeUpper.startsWith("LBCR-") ||
        codeUpper.startsWith("NLD")
    ) {
        return "Vật tư";
    }
    if (
        catLower.includes("kit") ||
        catLower.includes("tách chiết") ||
        codeUpper.startsWith("SQ") ||
        codeUpper.startsWith("MQ") ||
        codeUpper.startsWith("EX") ||
        codeUpper.startsWith("HI-") ||
        codeUpper.startsWith("LBC-")
    ) {
        return "Kit test";
    }
    return "Hóa chất";
}

/**
 * Phân loại con cho nhóm "Giải pháp tự pha" (PIP / POP / AMP / OTHER)
 */
export function resolveTuPhaSubType(code: string): "PIP" | "POP" | "AMP" | "OTHER" {
    const c = String(code || "").trim().toUpperCase();
    if (c.startsWith("PIP")) return "PIP";
    if (c.startsWith("POP")) return "POP";
    if (c.startsWith("AMP")) return "AMP";
    return "OTHER";
}

/**
 * Xác định trạng thái ban hành chuẩn trên Bảng Giá:
 * - "Available" (Sẵn sàng xuất hàng)
 * - "Coming soon" (Đang làm hồ sơ / thử nghiệm / dự kiến)
 * - "Ngừng kinh doanh" (Tạm ngưng / Hủy mã)
 */
export function resolveCatalogReleaseStatus(p: any): CatalogReleaseStatus {
    const rawStatus = String(p?.catalogStatus || "").trim();
    if (rawStatus === "Available" || rawStatus === "Coming soon" || rawStatus === "Ngừng kinh doanh") {
        return rawStatus;
    }
    const seed = lookupSeedCatalogMeta(p?.code);
    const combined = `${rawStatus} ${p?.leadTime || ""} ${seed?.status || ""} ${p?.notes || ""}`.toLowerCase();
    if (
        combined.includes("ngừng kinh doanh") ||
        combined.includes("tạm ngưng") ||
        combined.includes("hủy mã") ||
        combined.includes("ngung kinh doanh")
    ) {
        return "Ngừng kinh doanh";
    }
    if (
        combined.includes("coming soon") ||
        combined.includes("dự kiến") ||
        combined.includes("đang chuyển giao") ||
        combined.includes("đang phát triển")
    ) {
        return "Coming soon";
    }
    return "Available";
}

/**
 * Rút gọn chuẩn hóa chuỗi điều kiện bảo quản để hiển thị gọn đẹp trên bảng
 */
export function formatShortStorageTemp(raw: string | undefined): {
    code: "-80°C" | "-20°C" | "2–8°C" | "15–25°C";
    shortLabel: string;
} {
    const s = String(raw || "").toLowerCase();
    if (s.includes("-80")) {
        return { code: "-80°C", shortLabel: "-80°C (Âm sâu)" };
    }
    if (s.includes("-20")) {
        return { code: "-20°C", shortLabel: "-20°C (Đông lạnh)" };
    }
    if (s.includes("2-8") || s.includes("2–8") || s.includes("kho mát") || s.includes("lạnh mát")) {
        return { code: "2–8°C", shortLabel: "2–8°C (Kho mát)" };
    }
    return { code: "15–25°C", shortLabel: "15–25°C (Nhiệt độ phòng)" };
}

/**
 * Tách và làm sạch chuỗi `notes` bị ghép trùng `| HSD: ... | ĐKLH: ... | CFS: ... | Tinh sạch mặc định: ...`
 * giúp bảng hiển thị thoáng đãng, không bị lặp lại thông tin đã có thẻ riêng.
 */
export function parseCleanCatalogNotes(rawNotes: string | undefined): {
    extractedHsd: string;
    extractedRegNo: string;
    extractedCfsNo: string;
    extractedPurification: string;
    techSummary: string;
    extraRemark: string;
} {
    let extractedHsd = "";
    let extractedRegNo = "";
    let extractedCfsNo = "";
    let extractedPurification = "";
    const techParts: string[] = [];
    const remarkParts: string[] = [];

    const raw = String(rawNotes || "").trim();
    if (!raw) {
        return { extractedHsd, extractedRegNo, extractedCfsNo, extractedPurification, techSummary: "", extraRemark: "" };
    }

    const segments = raw
        .split(/\s*\|\s*/)
        .map((s) => s.trim())
        .filter(Boolean);

    for (const seg of segments) {
        const hsdMatch = seg.match(/^(?:HSD|Hạn\s*sử\s*dụng|Hạn\s*dùng)\s*[:\-]\s*(.+)$/i);
        if (hsdMatch) {
            if (!extractedHsd) extractedHsd = hsdMatch[1].trim();
            continue;
        }
        const regMatch = seg.match(/^(?:Số\s*ĐKLH|ĐKLH|Số\s*đăng\s*ký\s*lưu\s*hành)\s*[:\-]\s*(.+)$/i);
        if (regMatch) {
            if (!extractedRegNo) extractedRegNo = regMatch[1].trim();
            continue;
        }
        const cfsMatch = seg.match(/^(?:Giấy\s*CFS|CFS)\s*[:\-]\s*(.+)$/i);
        if (cfsMatch) {
            if (!extractedCfsNo) extractedCfsNo = cfsMatch[1].trim();
            continue;
        }
        const purMatch = seg.match(/^(?:Tinh\s*sạch\s*mặc\s*định|Tinh\s*sạch)\s*[:\-]\s*(.+)$/i);
        if (purMatch) {
            if (!extractedPurification) extractedPurification = purMatch[1].trim();
            continue;
        }

        // Bỏ hẳn các đoạn chú thích trạng thái chưa có giá ("Bảng giá: Chưa có giá", "Available - Chưa có giá", "🟠 [AVAILABLE - CHƯA CÓ GIÁ]")
        if (
            /^(?:bảng\s*giá\s*[:\-]?\s*chưa\s*có\s*giá|available\s*[-–—]?\s*chưa\s*có\s*giá|chưa\s*có\s*giá|🟠\s*\[.*chưa\s*có\s*giá.*\])$/i.test(
                seg
            )
        ) {
            continue;
        }

        // Bỏ phần câu lặp "Hạn sử dụng 24 tháng" hoặc cụm "Bảng giá: Chưa có giá / Available - Chưa có giá" ở cuối chuỗi
        const cleanedSeg = seg
            .replace(/[.,;]\s*Hạn\s*sử\s*dụng\s*\d+\s*tháng\.?$/i, "")
            .replace(/\s*[•|]?\s*(?:Bảng\s*giá\s*[:\-]?\s*Chưa\s*có\s*giá|Available\s*[-–—]?\s*Chưa\s*có\s*giá)\s*/gi, "")
            .trim();
        if (!cleanedSeg) continue;

        if (/(?:ngừng kinh doanh|bỏ mã|làm lưu hành|dự kiến|vật tư cho máy)/i.test(cleanedSeg)) {
            remarkParts.push(cleanedSeg);
        } else {
            techParts.push(cleanedSeg);
        }
    }

    return {
        extractedHsd,
        extractedRegNo,
        extractedCfsNo,
        extractedPurification,
        techSummary: techParts.join(" • "),
        extraRemark: remarkParts.join(" • "),
    };
}

/**
 * Bổ sung tự động các trường Quản lý Phiên bản Bảng giá (Sheet chuẩn, Tình trạng, Số ĐKLH, Giấy CFS, Tinh sạch mặc định, HSD)
 * cho mỗi mặt hàng trong Danh mục sản phẩm Kinh doanh.
 */
export function enrichProductWithCatalogVersionMeta<T extends Record<string, any>>(p: T): T {
    if (!p || !p.code) return p;
    const seed = lookupSeedCatalogMeta(p.code);
    const parsedNote = parseCleanCatalogNotes(p.notes);
    const catalogSheet = p.catalogSheet || seed?.sheet || resolveCatalogSheet(p);
    const catalogStatus = p.catalogStatus || resolveCatalogReleaseStatus({ ...p, leadTime: p.leadTime || seed?.status });
    const registrationNo = (p.registrationNo || seed?.regNo || parsedNote.extractedRegNo || "").trim();
    const cfsNo = (p.cfsNo || seed?.cfsNo || parsedNote.extractedCfsNo || "").trim();
    const purification = (p.purification || seed?.purification || parsedNote.extractedPurification || "").trim();
    const shelfLife = (p.shelfLife || seed?.hsd || parsedNote.extractedHsd || (catalogSheet === "Thiết bị" ? "" : "12 tháng")).trim();
    const appTag = p.appTag !== undefined ? p.appTag : (seed?.appTag || "");

    const cleanedNotesStr = [parsedNote.techSummary, parsedNote.extraRemark].filter(Boolean).join(" | ");

    return {
        ...p,
        catalogSheet,
        catalogStatus,
        registrationNo,
        cfsNo,
        purification,
        shelfLife,
        appTag,
        notes: cleanedNotesStr,
    };
}

/**
 * Gợi ý tên phiên bản kế tiếp: "Ver 04_2026" -> "Ver 05_2026"
 */
export function nextCatalogVersionName(currentVersion: string): string {
    const m = /Ver\s*0*(\d+)[._\-](\d{4})/i.exec(String(currentVersion || "").trim());
    if (!m) {
        const year = new Date().getFullYear();
        return `Ver 05_${year}`;
    }
    const nextNum = parseInt(m[1], 10) + 1;
    return `Ver ${String(nextNum).padStart(2, "0")}_${m[2]}`;
}

/**
 * Tạo snapshot map từ danh sách sản phẩm hiện hành để phục vụ so sánh tự động (Auto-Diff) giữa các phiên bản
 */
export function buildProductSnapshotMap(products: any[]): Record<string, CatalogProductSnapshotItem> {
    const map: Record<string, CatalogProductSnapshotItem> = {};
    (products || []).forEach((raw) => {
        if (!raw || !raw.code) return;
        const p = enrichProductWithCatalogVersionMeta(raw);
        const code = String(p.code).trim().toUpperCase();
        map[code] = {
            code: String(p.code).trim(),
            name: String(p.name || "").trim(),
            sheet: resolveCatalogSheet(p),
            status: resolveCatalogReleaseStatus(p),
            size: String(p.specification || p.unit || "").trim(),
            price: Number(p.price) || 0,
            priceDealer1: Number(p.priceDealer1) || 0,
            priceDealer2: Number(p.priceDealer2) || 0,
            regNo: String(p.registrationNo || "").trim(),
            cfsNo: String(p.cfsNo || "").trim(),
            purification: String(p.purification || "").trim(),
        };
    });
    return map;
}

export interface CatalogAutoDiffResult {
    summary: string;
    addedCount: number;
    modifiedCount: number;
    removedCount: number;
    sourceLabel: string;
    items: CatalogChangelogEntry[];
    addedCodes: Set<string>;
    modifiedCodes: Set<string>;
    removedCodes: Set<string>;
}

/**
 * Tự động phân tích và tổng hợp các thay đổi của phiên bản hiện tại:
 * 1. Ưu tiên tổng hợp từ các thao tác thêm/sửa/đổi giá/ngừng bán trong kỳ (`sessionChanges`)
 * 2. Hoặc đối chiếu trực tiếp với `snapshotMap` của phiên bản liền trước
 * 3. Hoặc trích xuất từ các dòng nhật ký của phiên bản hiện hành (`currentVersion`)
 */
export function computeCatalogAutoDiff(
    currentProducts: any[],
    versionState: CatalogVersionState
): CatalogAutoDiffResult {
    const addedCodes = new Set<string>();
    const modifiedCodes = new Set<string>();
    const removedCodes = new Set<string>();

    // 1. Nếu người dùng đã có các chỉnh sửa trong phiên/kỳ này
    if (Array.isArray(versionState.sessionChanges) && versionState.sessionChanges.length > 0) {
        const grouped: Record<string, string[]> = {};
        versionState.sessionChanges.forEach((ch) => {
            const s = ch.sheet || "Chung";
            if (!grouped[s]) grouped[s] = [];
            grouped[s].push(`- ${ch.content}`);
            const c = String(ch.code || "").trim().toUpperCase();
            if (ch.action === "add") {
                if (c) addedCodes.add(c);
            } else if (ch.action === "delete") {
                if (c) removedCodes.add(c);
            } else {
                if (c) modifiedCodes.add(c);
            }
        });
        const lines: string[] = [];
        for (const [sheetName, items] of Object.entries(grouped)) {
            lines.push(`Sheet ${sheetName}:`);
            lines.push(...items);
            lines.push("");
        }
        return {
            summary: lines.join("\n").trim(),
            addedCount: addedCodes.size || versionState.sessionChanges.filter((x) => x.action === "add").length,
            modifiedCount: modifiedCodes.size || versionState.sessionChanges.filter((x) => x.action === "update").length,
            removedCount: removedCodes.size || versionState.sessionChanges.filter((x) => x.action === "delete").length,
            sourceLabel: "Nhận diện tự động từ các thao tác cập nhật vừa thực hiện",
            items: versionState.sessionChanges,
            addedCodes,
            modifiedCodes,
            removedCodes,
        };
    }

    // 2. Nếu phiên bản trước có lưu snapshotMap, tự động so sánh từng mã SKU
    const latestSnapWithMap = (versionState.versions || []).find((v) => v.snapshotMap && Object.keys(v.snapshotMap).length > 0);
    if (latestSnapWithMap && latestSnapWithMap.snapshotMap) {
        const prevMap = latestSnapWithMap.snapshotMap;
        const curMap = buildProductSnapshotMap(currentProducts);
        const groupedLines: Record<string, string[]> = {};
        const generatedItems: CatalogChangelogEntry[] = [];
        const todayStr = new Date().toLocaleDateString("vi-VN");

        for (const [codeKey, curItem] of Object.entries(curMap)) {
            const prevItem = prevMap[codeKey];
            if (!prevItem) {
                addedCodes.add(codeKey);
                const line = `Bổ sung mã mới: ${curItem.code} - ${curItem.name} (${curItem.size || "Chuẩn"}) | Giá: ${curItem.price.toLocaleString("vi-VN")} đ`;
                if (!groupedLines[curItem.sheet]) groupedLines[curItem.sheet] = [];
                groupedLines[curItem.sheet].push(`- ${line}`);
                generatedItems.push({
                    id: `diff-add-${codeKey}`,
                    version: versionState.currentVersion,
                    date: todayStr,
                    sheet: curItem.sheet,
                    action: "add",
                    code: curItem.code,
                    content: `Sheet ${curItem.sheet}: ${line}`,
                    user: "Tự động đối chiếu",
                });
            } else {
                const diffs: string[] = [];
                if (curItem.price !== prevItem.price) {
                    diffs.push(`Giá bán lẻ: ${prevItem.price.toLocaleString("vi-VN")} đ ➔ ${curItem.price.toLocaleString("vi-VN")} đ`);
                }
                if (curItem.priceDealer1 !== prevItem.priceDealer1 && (curItem.priceDealer1 > 0 || prevItem.priceDealer1 > 0)) {
                    diffs.push(`Giá Dealer 1: ${prevItem.priceDealer1.toLocaleString("vi-VN")} đ ➔ ${curItem.priceDealer1.toLocaleString("vi-VN")} đ`);
                }
                if (curItem.status !== prevItem.status) {
                    diffs.push(`Tình trạng: '${prevItem.status}' ➔ '${curItem.status}'`);
                }
                if (curItem.size !== prevItem.size && curItem.size && prevItem.size) {
                    diffs.push(`Quy cách: '${prevItem.size}' ➔ '${curItem.size}'`);
                }
                if (curItem.regNo !== prevItem.regNo && (curItem.regNo || prevItem.regNo)) {
                    diffs.push(`Số ĐKLH: '${prevItem.regNo || "—"}' ➔ '${curItem.regNo || "—"}'`);
                }
                if (curItem.cfsNo !== prevItem.cfsNo && (curItem.cfsNo || prevItem.cfsNo)) {
                    diffs.push(`CFS: '${prevItem.cfsNo || "—"}' ➔ '${curItem.cfsNo || "—"}'`);
                }
                if (diffs.length > 0) {
                    if (curItem.status === "Ngừng kinh doanh" && prevItem.status !== "Ngừng kinh doanh") {
                        removedCodes.add(codeKey);
                    } else {
                        modifiedCodes.add(codeKey);
                    }
                    const line = `Điều chỉnh mã ${curItem.code} (${curItem.name}): ${diffs.join("; ")}`;
                    if (!groupedLines[curItem.sheet]) groupedLines[curItem.sheet] = [];
                    groupedLines[curItem.sheet].push(`- ${line}`);
                    generatedItems.push({
                        id: `diff-mod-${codeKey}`,
                        version: versionState.currentVersion,
                        date: todayStr,
                        sheet: curItem.sheet,
                        action: curItem.status === "Ngừng kinh doanh" ? "delete" : "update",
                        code: curItem.code,
                        content: `Sheet ${curItem.sheet}: ${line}`,
                        user: "Tự động đối chiếu",
                    });
                }
            }
        }

        for (const [codeKey, prevItem] of Object.entries(prevMap)) {
            if (!curMap[codeKey]) {
                removedCodes.add(codeKey);
                const line = `Xóa / Ngừng kinh doanh mã: ${prevItem.code} - ${prevItem.name}`;
                if (!groupedLines[prevItem.sheet]) groupedLines[prevItem.sheet] = [];
                groupedLines[prevItem.sheet].push(`- ${line}`);
                generatedItems.push({
                    id: `diff-del-${codeKey}`,
                    version: versionState.currentVersion,
                    date: todayStr,
                    sheet: prevItem.sheet,
                    action: "delete",
                    code: prevItem.code,
                    content: `Sheet ${prevItem.sheet}: ${line}`,
                    user: "Tự động đối chiếu",
                });
            }
        }

        if (generatedItems.length > 0) {
            const lines: string[] = [];
            for (const [sName, sLines] of Object.entries(groupedLines)) {
                lines.push(`Sheet ${sName}:`);
                lines.push(...sLines);
                lines.push("");
            }
            return {
                summary: lines.join("\n").trim(),
                addedCount: addedCodes.size,
                modifiedCount: modifiedCodes.size,
                removedCount: removedCodes.size,
                sourceLabel: `Tự động so sánh với bản lưu ${latestSnapWithMap.version}`,
                items: generatedItems,
                addedCodes,
                modifiedCodes,
                removedCodes,
            };
        }
    }

    // 3. Fallback: Trích từ nhật ký của phiên bản hiện hành
    const curVerLogs = (versionState.changelog || []).filter(
        (c) => c.version === versionState.currentVersion
    );
    const activeLogs = curVerLogs.length > 0 ? curVerLogs : (versionState.changelog || []).slice(0, 6);
    activeLogs.forEach((l) => {
        const c = String(l.code || "").trim().toUpperCase();
        if (l.action === "add" && c) addedCodes.add(c);
        else if (l.action === "delete" && c) removedCodes.add(c);
        else if (c) modifiedCodes.add(c);
    });

    const latestVerMeta = (versionState.versions || []).find((v) => v.version === versionState.currentVersion);
    const summaryText =
        latestVerMeta?.summary ||
        activeLogs.map((l) => `- ${l.content}`).join("\n") ||
        "Cập nhật chuẩn hóa danh mục sản phẩm và chính sách giá theo quy định mới.";

    return {
        summary: summaryText,
        addedCount: latestVerMeta?.addedCount ?? (addedCodes.size || 1),
        modifiedCount: latestVerMeta?.modifiedCount ?? (modifiedCodes.size || activeLogs.length),
        removedCount: latestVerMeta?.removedCount ?? removedCodes.size,
        sourceLabel: `Trích xuất từ Nhật ký phiên bản ${versionState.currentVersion}`,
        items: activeLogs,
        addedCodes,
        modifiedCodes,
        removedCodes,
    };
}

/**
 * Tạo mẫu Email & Thông báo nội bộ ban hành phiên bản bảng giá mới
 */
export function generateCatalogReleaseEmail(
    versionState: CatalogVersionState,
    diffResult: CatalogAutoDiffResult
): { subject: string; body: string; version: string; date: string } {
    const ver = versionState.currentVersion || "Ver 04_2026";
    const todayStr = new Date().toLocaleDateString("vi-VN");
    const fileName = versionState.activeFileName || `BG SP ABT ${ver} (CFS).xlsx`;

    const bodyLines: string[] = [
        "Kính gửi: Ban Giám Đốc cùng Trưởng các Bộ phận (Kinh Doanh, Đấu Thầu, Kỹ Thuật, Kho Vận, Đại Lý),",
        "",
        `Phòng Danh mục & Giá xin trân trọng thông báo ban hành BẢNG GIÁ & DANH MỤC SẢN PHẨM ABT - PHIÊN BẢN ${ver.toUpperCase()}.`,
        `- Thời gian áp dụng: Từ ngày ${todayStr}.`,
        `- File dữ liệu chính thức: ${fileName}`,
        "",
        `I. TỔNG HỢP CÁC NỘI DUNG THAY ĐỔI TRONG PHIÊN BẢN ${ver.toUpperCase()} (+${diffResult.addedCount} mã mới • ~${diffResult.modifiedCount} mã điều chỉnh • -${diffResult.removedCount} mã ngừng bán):`,
    ];

    if (diffResult.items && diffResult.items.length > 0) {
        diffResult.items.forEach((it, idx) => {
            bodyLines.push(`${idx + 1}. ${it.content}`);
        });
    } else if (diffResult.summary) {
        bodyLines.push(diffResult.summary);
    } else {
        bodyLines.push("- Cập nhật chuẩn hóa danh mục và chính sách giá theo quy định mới.");
    }

    bodyLines.push(
        "",
        "II. ĐIỂM LƯU Ý CHO CÁC BỘ PHẬN:",
        `1. Bộ phận Kinh Doanh (Sales): Cập nhật chính sách giá bán lẻ niêm yết (End User), giá Dealer 1 & Dealer 2 cho các mã hàng mới và mã điều chỉnh giá để báo giá khách hàng.`,
        "2. Bộ phận Đấu Thầu & Pháp Chế (Tender): Cập nhật lại Số Đăng Ký Lưu Hành (ĐKLH), giấy CFS và thông số kỹ thuật của các dòng máy, kit và hóa chất mới vào hồ sơ thầu.",
        "3. Bộ phận Kho & Kỹ thuật: Lưu ý các mã đã chuyển trạng thái NGỪNG KINH DOANH / COMING SOON để chủ động phương án tồn kho và hàng thay thế.",
        "",
        "File bảng giá chi tiết kèm sheet 'THÔNG BÁO THAY ĐỔI' và đánh dấu các dòng cập nhật đã được đồng bộ trực tiếp trên ABT Portal (Phân hệ Kinh Doanh ➔ Danh mục sản phẩm).",
        "",
        "Trân trọng cảm ơn!"
    );

    return {
        subject: `[ABT - THÔNG BÁO] Ban Hành Danh Mục Sản Phẩm & Bảng Giá Mới - ${ver} (Áp Dụng ${todayStr})`,
        body: bodyLines.join("\n"),
        version: ver,
        date: todayStr,
    };
}

export interface DepartmentCatalogExportOptions {
    department: "sales" | "dealer" | "tender" | "all";
    includeTech: boolean;
    includeReleaseSheet: boolean;
    highlightChanges: boolean;
}

/**
 * Xuất file Excel Bảng Mã & Bảng Giá theo từng Bộ phận (Kinh Doanh / Đại Lý / Đấu Thầu & Pháp Chế / Bản Chuẩn Tổng Hợp 6 Sheet)
 * tích hợp Sheet "THÔNG BÁO THAY ĐỔI" ở đầu và Sheet "Cập nhật 2026"
 */
export function exportCatalogForDepartmentExcel(
    products: any[],
    versionState: CatalogVersionState,
    options: DepartmentCatalogExportOptions
): string {
    const { department, includeTech, includeReleaseSheet, highlightChanges } = options;
    const verTag = versionState.currentVersion || "Ver 04_2026";
    const diffResult = computeCatalogAutoDiff(products, versionState);
    const todayStr = new Date().toLocaleDateString("vi-VN");
    const wb = XLSX.utils.book_new();

    const deptLabelMap: Record<string, string> = {
        sales: "PHÒNG KINH DOANH (SALES / COMMERCIAL)",
        dealer: "ĐẠI LÝ PHÂN PHỐI (DEALERS)",
        tender: "BỘ PHẬN ĐẤU THẦU & PHÁP CHẾ (TENDER)",
        all: "BẢN CHUẨN TỔNG HỢP TOÀN CÔNG TY (MASTER CATALOG)",
    };

    // 1. SHEET 1: THÔNG BÁO THAY ĐỔI (RELEASE NOTES)
    if (includeReleaseSheet) {
        const relAoA: any[][] = [
            [`THÔNG BÁO BAN HÀNH DANH MỤC & BẢNG GIÁ SẢN PHẨM - PHIÊN BẢN ${verTag.toUpperCase()}`],
            [`Ngày áp dụng: ${todayStr}`, "", "", `Bộ phận nhận: ${deptLabelMap[department] || department.toUpperCase()}`, `File gốc: ${versionState.activeFileName}`],
            [],
            ["CHÚ THÍCH TRẠNG THÁI TRÊN CỘT GHI CHÚ PHIÊN BẢN:"],
            [
                "🟢 [MÃ MỚI BỔ SUNG]: Mã mới trong phiên bản này",
                "🟡 [ĐIỀU CHỈNH GIÁ/THÔNG SỐ]: Mã có cập nhật giá hoặc quy cách",
                "🔴 [NGỪNG KINH DOANH]: Mã tạm ngưng / hủy mã",
                "🟠 [AVAILABLE - CHƯA CÓ GIÁ]: Cần cập nhật giá bán",
            ],
            [],
            [`BẢNG TỔNG HỢP CHI TIẾT CÁC ĐIỂM THAY ĐỔI (${verTag}):`],
            ["STT", "Phiên Bản / Ngày", "Ngành Hàng / Sheet", "Nội Dung Điều Chỉnh Chi Tiết", "Ghi Chú Phân Loại", "Tài Khoản Thực Hiện"],
        ];

        const logItems = diffResult.items.length > 0 ? diffResult.items : versionState.changelog.slice(0, 15);
        logItems.forEach((item, idx) => {
            relAoA.push([
                idx + 1,
                `${item.version} (${item.date})`,
                item.sheet || "Chung",
                item.content,
                item.note || `Áp dụng ${verTag}`,
                item.user || "Quản trị hệ thống",
            ]);
        });

        const wsRel = XLSX.utils.aoa_to_sheet(relAoA);
        wsRel["!cols"] = [
            { wch: 8 },
            { wch: 22 },
            { wch: 20 },
            { wch: 72 },
            { wch: 30 },
            { wch: 26 },
        ];
        XLSX.utils.book_append_sheet(wb, wsRel, "THÔNG BÁO THAY ĐỔI");
    }

    // Phân nhóm toàn bộ sản phẩm vào 6 Sheet chuẩn
    const enrichedList = (products || []).map((p) => enrichProductWithCatalogVersionMeta(p));
    const changeTextCombined = diffResult.items.map((i) => i.content.toLowerCase()).join(" ");

    for (const sheetName of CATALOG_STANDARD_SHEETS) {
        const sheetProds = enrichedList.filter((p) => resolveCatalogSheet(p) === sheetName);
        if (sheetProds.length === 0) continue;

        const isOligoSheet = sheetName === "Oligo";
        const techHeaderLabel = isOligoSheet ? "Tinh Sạch Mặc Định" : "Thông Tin Kỹ Thuật / Ứng Dụng";
        const showTech = includeTech || isOligoSheet;

        const rows = sheetProds.map((p, idx) => {
            const codeUpper = String(p.code || "").trim().toUpperCase();
            const status = resolveCatalogReleaseStatus(p);
            const isDisc = status === "Ngừng kinh doanh";
            const isComing = status === "Coming soon";
            const retailPrice = Number(p.price) || 0;
            const d1Price = Number(p.priceDealer1) || 0;
            const d2Price = Number(p.priceDealer2) || 0;
            const isAvailNoPrice = status === "Available" && retailPrice === 0;

            const isAdded =
                diffResult.addedCodes.has(codeUpper) ||
                (codeUpper.length >= 4 && changeTextCombined.includes(codeUpper.toLowerCase()) && changeTextCombined.includes("bổ sung"));
            const isModified =
                !isAdded &&
                (diffResult.modifiedCodes.has(codeUpper) ||
                    (codeUpper.length >= 4 && changeTextCombined.includes(codeUpper.toLowerCase())));

            let statusChangeTag = "";
            if (highlightChanges) {
                if (isDisc) statusChangeTag = "🔴 [NGỪNG KINH DOANH]";
                else if (isAvailNoPrice) statusChangeTag = isAdded ? "🟠 [MÃ MỚI - CHƯA CÓ GIÁ]" : "🟠 [AVAILABLE - CHƯA CÓ GIÁ]";
                else if (isAdded) statusChangeTag = "🟢 [MÃ MỚI CẬP NHẬT]";
                else if (isModified) statusChangeTag = "🟡 [ĐIỀU CHỈNH THÔNG TIN/GIÁ]";
                else if (isComing) statusChangeTag = "⏳ [DỰ KIẾN / COMING SOON]";
            }

            const combinedNote = [statusChangeTag, p.notes || ""].filter(Boolean).join(" • ");
            const techInfo = isOligoSheet
                ? (p.purification || p.techSpecs || p.subCategory || "Loại muối (Desalt)")
                : (p.techSpecs || p.appTag || p.subCategory || p.category || "");
            const regAndCfs = [p.registrationNo, p.cfsNo].filter(Boolean).join(" / ") || "—";

            if (department === "sales") {
                const rowObj: Record<string, any> = {
                    "STT": idx + 1,
                    "Mã SP (Code)": p.code,
                    "Tên Sản Phẩm": p.name,
                };
                if (showTech) rowObj[techHeaderLabel] = techInfo;
                rowObj["Quy cách"] = p.specification || p.unit || "";
                rowObj["Tình trạng"] = status;
                rowObj["Giá Bán Lẻ (VNĐ)"] = isAvailNoPrice ? "Chưa có giá" : retailPrice;
                rowObj["Giá Dealer 1 (VNĐ)"] = d1Price;
                rowObj["Giá Dealer 2 (VNĐ)"] = d2Price;
                rowObj["Số ĐKLH / CFS"] = regAndCfs;
                rowObj["Điều kiện bảo quản"] = p.storageCondition || "15-25°C";
                rowObj[`Ghi chú (${verTag})`] = combinedNote;
                return rowObj;
            }

            if (department === "dealer") {
                const rowObj: Record<string, any> = {
                    "STT": idx + 1,
                    "Mã Sản Phẩm": p.code,
                    "Tên Sản Phẩm": p.name,
                };
                if (showTech) rowObj[techHeaderLabel] = techInfo;
                rowObj["Quy cách đóng gói"] = p.specification || p.unit || "";
                rowObj["Tình trạng"] = status;
                rowObj["Giá Đại Lý Cấp 1 (VNĐ)"] = d1Price;
                rowObj["Giá Đại Lý Cấp 2 (VNĐ)"] = d2Price;
                rowObj["Hạn sử dụng"] = p.shelfLife || "12 tháng";
                rowObj[`Ghi chú (${verTag})`] = combinedNote;
                return rowObj;
            }

            if (department === "tender") {
                const rowObj: Record<string, any> = {
                    "STT": idx + 1,
                    "Mã Sản Phẩm": p.code,
                    "Tên Hàng Hóa": p.name,
                };
                if (showTech) {
                    rowObj[isOligoSheet ? "Tinh Sạch Mặc Định" : "Thông Số Kỹ Thuật Chi Tiết"] = techInfo;
                }
                rowObj["Quy Cách"] = p.specification || p.unit || "";
                rowObj["Số Đăng Ký Lưu Hành"] = p.registrationNo || "—";
                rowObj["Giấy Chứng Nhận CFS"] = p.cfsNo || "—";
                rowObj["Chủng Loại"] = p.subCategory || p.category || sheetName;
                rowObj["Hãng / Xuất Xứ"] = [p.brand, p.origin].filter(Boolean).join(" / ") || "ABT / Việt Nam";
                rowObj["Giá Bán Thầu (VNĐ)"] = isAvailNoPrice ? "Chưa có giá" : retailPrice;
                rowObj[`Ghi chú (${verTag})`] = combinedNote;
                return rowObj;
            }

            // department === "all" (Master Catalog)
            const rowObj: Record<string, any> = {
                "STT": idx + 1,
                "Mã SP (Code)": p.code,
                "Tên Sản Phẩm": p.name,
            };
            if (showTech) rowObj[techHeaderLabel] = techInfo;
            rowObj["Quy cách"] = p.specification || p.unit || "";
            rowObj["ĐVT"] = p.unit || "Hộp";
            rowObj["Hạn dùng (HSD)"] = p.shelfLife || "12 tháng";
            rowObj["Số ĐKLH"] = p.registrationNo || "";
            rowObj["Giấy CFS"] = p.cfsNo || "";
            rowObj["Ngành hàng"] = p.subCategory || p.category || sheetName;
            rowObj["Tình trạng"] = status;
            rowObj["Giá Vốn (VNĐ)"] = Number(p.costPrice) || 0;
            rowObj["Giá Bán Lẻ (VNĐ)"] = retailPrice;
            rowObj["Giá Dealer 1 (VNĐ)"] = d1Price;
            rowObj["Giá Dealer 2 (VNĐ)"] = d2Price;
            rowObj["Điều kiện bảo quản"] = p.storageCondition || "15-25°C";
            rowObj[`Ghi chú (${verTag})`] = combinedNote;
            return rowObj;
        });

        const ws = XLSX.utils.json_to_sheet(rows);
        ws["!cols"] = [
            { wch: 6 },
            { wch: 16 },
            { wch: 44 },
            { wch: 30 },
            { wch: 18 },
            { wch: 15 },
            { wch: 18 },
            { wch: 18 },
            { wch: 18 },
            { wch: 24 },
            { wch: 24 },
            { wch: 36 },
        ];
        XLSX.utils.book_append_sheet(wb, ws, sheetName);
    }

    // 3. Nếu xuất Bản Chuẩn Tổng Hợp ("all") thì đính kèm luôn Sheet "Cập nhật 2026" chứa toàn bộ Nhật ký phiên bản
    if (department === "all") {
        const logRows = (versionState.changelog || []).map((c, idx) => ({
            "STT": idx + 1,
            "PHIÊN BẢN": c.version,
            "NGÀY CẬP NHẬT": c.date,
            "SHEET / NGÀNH HÀNG": c.sheet,
            "MÃ SP": c.code || "",
            "NỘI DUNG CẬP NHẬT": c.content,
            "GHI CHÚ": c.note || "",
            "TÀI KHOẢN": c.user || "",
        }));
        const wsLog = XLSX.utils.json_to_sheet(logRows);
        wsLog["!cols"] = [
            { wch: 6 },
            { wch: 14 },
            { wch: 14 },
            { wch: 18 },
            { wch: 14 },
            { wch: 68 },
            { wch: 32 },
            { wch: 24 },
        ];
        XLSX.utils.book_append_sheet(wb, wsLog, "Cập nhật 2026");
    }

    const deptCodeMap: Record<string, string> = {
        sales: "Kinh_Doanh",
        dealer: "Dai_Ly",
        tender: "Dau_Thau_Phap_Che",
        all: "Master_Full_6Sheets",
    };
    const techSuffix = includeTech ? "" : "_Gon";
    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const fileName =
        department === "all"
            ? `BG SP ABT ${verTag} (CFS).xlsx`
            : `Bang_Gia_ABT_${deptCodeMap[department] || department}${techSuffix}_${verTag.replace(/\s+/g, "_")}_${dateTag}.xlsx`;

    XLSX.writeFile(wb, fileName);
    return fileName;
}
