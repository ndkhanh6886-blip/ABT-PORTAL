"use client";

import React, { useState, useMemo, useEffect } from "react";
import {
    History,
    Send,
    GitBranch,
    FileSpreadsheet,
    CheckCircle2,
    Clock,
    FolderOpen,
    ShieldCheck,
    RefreshCw,
    Copy,
    Check,
    Download,
    Plus,
    X,
    Sparkles,
    Bell,
    Briefcase,
    Users,
    Scale,
    Layers,
    AlertTriangle,
    Tag,
} from "lucide-react";
import {
    CatalogStandardSheet,
    CATALOG_STANDARD_SHEETS,
    CatalogVersionState,
    CatalogChangelogEntry,
    CatalogVersionSnapshot,
    resolveCatalogSheet,
    resolveCatalogReleaseStatus,
    resolveTuPhaSubType,
    nextCatalogVersionName,
    computeCatalogAutoDiff,
    generateCatalogReleaseEmail,
    exportCatalogForDepartmentExcel,
    buildProductSnapshotMap,
} from "@/frontend/utils/catalogVersionManager";

interface CatalogVersionControlSectionProps {
    products: any[];
    versionState: CatalogVersionState;
    onUpdateVersionState: (updater: (prev: CatalogVersionState) => CatalogVersionState) => void;
    activeSheetFilter: "all" | CatalogStandardSheet;
    onSelectSheetFilter: (sheet: "all" | CatalogStandardSheet) => void;
    activeTuPhaSubFilter: "" | "PIP" | "POP" | "AMP" | "OTHER";
    onSelectTuPhaSubFilter: (sub: "" | "PIP" | "POP" | "AMP" | "OTHER") => void;
    activeReleaseStatusFilter: "all" | "Available" | "available_no_price" | "Coming soon" | "Ngừng kinh doanh";
    onSelectReleaseStatusFilter: (st: "all" | "Available" | "available_no_price" | "Coming soon" | "Ngừng kinh doanh") => void;
    currentUserName: string;
    onShowToast: (msg: string, type?: "success" | "error" | "info" | "warning") => void;
    onBroadcastReleaseNotification?: (payload: { version: string; subject: string; summary: string; fileName: string }) => void;
    openModalTrigger?: { type: "changelog" | "release" | "version" | "export"; ts: number } | null;
}

export const CatalogVersionControlSection: React.FC<CatalogVersionControlSectionProps> = ({
    products,
    versionState,
    onUpdateVersionState,
    activeSheetFilter,
    onSelectSheetFilter,
    activeTuPhaSubFilter,
    onSelectTuPhaSubFilter,
    activeReleaseStatusFilter,
    onSelectReleaseStatusFilter,
    currentUserName,
    onShowToast,
    onBroadcastReleaseNotification,
    openModalTrigger,
}) => {
    const [isChangelogOpen, setIsChangelogOpen] = useState(false);
    const [isReleaseOpen, setIsReleaseOpen] = useState(false);
    const [isNewVersionOpen, setIsNewVersionOpen] = useState(false);
    const [isExportOpen, setIsExportOpen] = useState(false);

    // Changelog modal states
    const [changelogVerFilter, setChangelogVerFilter] = useState<string>("all");
    const [changelogSearch, setChangelogSearch] = useState<string>("");
    const [manualLogSheet, setManualLogSheet] = useState<string>("Kit test");
    const [manualLogCode, setManualLogCode] = useState<string>("");
    const [manualLogText, setManualLogText] = useState<string>("");

    // New Version modal states
    const [newVerName, setNewVerName] = useState<string>("");
    const [newVerDate, setNewVerDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
    const [newVerSummary, setNewVerSummary] = useState<string>("");
    const [autoDownloadNewVerExcel, setAutoDownloadNewVerExcel] = useState<boolean>(true);

    // Export modal states
    const [selectedExportDept, setSelectedExportDept] = useState<"sales" | "dealer" | "tender" | "all">("sales");
    const [expIncludeTech, setExpIncludeTech] = useState<boolean>(true);
    const [expIncludeReleaseSheet, setExpIncludeReleaseSheet] = useState<boolean>(true);
    const [expHighlightChanges, setExpHighlightChanges] = useState<boolean>(true);

    // Release modal states
    const [releaseTab, setReleaseTab] = useState<"summary" | "email" | "download">("summary");
    const [relIncludeTech, setRelIncludeTech] = useState<boolean>(true);
    const [copiedField, setCopiedField] = useState<string | null>(null);

    // Compute stats across 6 standard sheets and release status
    const catalogStats = useMemo(() => {
        const sheetCounts: Record<CatalogStandardSheet, number> = {
            "Thiết bị": 0,
            "Kit test": 0,
            "Hóa chất": 0,
            "Vật tư": 0,
            "Oligo": 0,
            "Giải pháp tự pha": 0,
        };
        const tuPhaCounts = { PIP: 0, POP: 0, AMP: 0, OTHER: 0, total: 0 };
        let availableCount = 0;
        let availableNoPriceCount = 0;
        let comingSoonCount = 0;
        let discontinuedCount = 0;

        (products || []).forEach((p) => {
            if (!p || !p.code) return;
            const sheet = resolveCatalogSheet(p);
            sheetCounts[sheet] = (sheetCounts[sheet] || 0) + 1;
            if (sheet === "Giải pháp tự pha") {
                const sub = resolveTuPhaSubType(p.code);
                tuPhaCounts[sub] = (tuPhaCounts[sub] || 0) + 1;
                tuPhaCounts.total += 1;
            }
            const st = resolveCatalogReleaseStatus(p);
            if (st === "Coming soon") {
                comingSoonCount += 1;
            } else if (st === "Ngừng kinh doanh") {
                discontinuedCount += 1;
            } else {
                availableCount += 1;
                if (!p.price || Number(p.price) === 0) {
                    availableNoPriceCount += 1;
                }
            }
        });

        return {
            total: (products || []).length,
            sheetCounts,
            tuPhaCounts,
            availableCount,
            availableNoPriceCount,
            comingSoonCount,
            discontinuedCount,
        };
    }, [products]);

    const autoDiff = useMemo(
        () => computeCatalogAutoDiff(products, versionState),
        [products, versionState]
    );

    const releaseEmail = useMemo(
        () => generateCatalogReleaseEmail(versionState, autoDiff),
        [versionState, autoDiff]
    );

    const handleOpenNewVersionModal = () => {
        const suggested = nextCatalogVersionName(versionState.currentVersion);
        setNewVerName(suggested);
        setNewVerDate(new Date().toISOString().slice(0, 10));
        setNewVerSummary(autoDiff.summary);
        setIsNewVersionOpen(true);
    };

    useEffect(() => {
        if (!openModalTrigger) return;
        if (openModalTrigger.type === "changelog") setIsChangelogOpen(true);
        else if (openModalTrigger.type === "release") {
            setReleaseTab("summary");
            setIsReleaseOpen(true);
        } else if (openModalTrigger.type === "version") {
            handleOpenNewVersionModal();
        } else if (openModalTrigger.type === "export") {
            setIsExportOpen(true);
        }
    }, [openModalTrigger]); // eslint-disable-line react-hooks/exhaustive-deps

    const handleCreateNewVersion = () => {
        const cleanVer = newVerName.trim();
        if (!cleanVer) {
            onShowToast("Vui lòng nhập mã phiên bản mới (VD: Ver 05_2026)!", "warning");
            return;
        }
        if ((versionState.versions || []).some((v) => v.version.toLowerCase() === cleanVer.toLowerCase())) {
            onShowToast(`Phiên bản "${cleanVer}" đã tồn tại trong lịch sử. Vui lòng nhập mã phiên bản mới!`, "warning");
            return;
        }

        const nowVN = new Date().toLocaleString("vi-VN");
        const todayVN = new Date().toLocaleDateString("vi-VN");
        const nextFileName = `BG SP ABT ${cleanVer} (CFS).xlsx`;
        const snapshotMap = buildProductSnapshotMap(products);

        const newSnapshot: CatalogVersionSnapshot = {
            version: cleanVer,
            fileName: nextFileName,
            applyDate: newVerDate || new Date().toISOString().slice(0, 10),
            createdAt: nowVN,
            createdBy: currentUserName || "Quản trị hệ thống",
            totalProducts: catalogStats.total,
            availableCount: catalogStats.availableCount,
            comingSoonCount: catalogStats.comingSoonCount,
            discontinuedCount: catalogStats.discontinuedCount,
            summary: newVerSummary.trim() || autoDiff.summary || `Phát hành phiên bản ${cleanVer}`,
            addedCount: autoDiff.addedCount,
            modifiedCount: autoDiff.modifiedCount,
            removedCount: autoDiff.removedCount,
            snapshotMap,
        };

        const releaseEntry: CatalogChangelogEntry = {
            id: `chg-ver-${Date.now()}`,
            version: cleanVer,
            date: todayVN,
            sheet: "Chung",
            action: "version",
            content: `Khởi tạo & ban hành phiên bản mới ${cleanVer} (Áp dụng: ${newVerDate || todayVN}) — ${
                newVerSummary.trim().split("\n")[0] || "Chuẩn hóa danh mục & bảng giá"
            }`,
            note: `File chính thức: ${nextFileName}`,
            user: currentUserName || "Quản trị hệ thống",
        };

        const nextState: CatalogVersionState = {
            ...versionState,
            currentVersion: cleanVer,
            activeFileName: nextFileName,
            lastModified: nowVN,
            changelog: [releaseEntry, ...(versionState.changelog || [])],
            versions: [newSnapshot, ...(versionState.versions || [])],
            sessionChanges: [],
        };

        onUpdateVersionState(() => nextState);
        setIsNewVersionOpen(false);

        if (autoDownloadNewVerExcel) {
            try {
                exportCatalogForDepartmentExcel(products, nextState, {
                    department: "all",
                    includeTech: true,
                    includeReleaseSheet: true,
                    highlightChanges: true,
                });
            } catch (e) {
                console.error("Failed to auto-download new version Excel:", e);
            }
        }

        onShowToast(
            `🎉 Đã khởi tạo thành công phiên bản "${cleanVer}" (${nextFileName}) và lưu bản sao dự phòng (Auto-Backup)!`,
            "success"
        );
    };

    const handleTriggerDeptExport = (deptOverride?: "sales" | "dealer" | "tender" | "all", includeTechOverride?: boolean) => {
        const targetDept = deptOverride || selectedExportDept;
        const useTech = includeTechOverride !== undefined ? includeTechOverride : expIncludeTech;
        try {
            const outName = exportCatalogForDepartmentExcel(products, versionState, {
                department: targetDept,
                includeTech: useTech,
                includeReleaseSheet: deptOverride ? true : expIncludeReleaseSheet,
                highlightChanges: deptOverride ? true : expHighlightChanges,
            });
            onShowToast(`Đã xuất file Excel "${outName}" thành công!`, "success");
            if (!deptOverride) setIsExportOpen(false);
        } catch (err: any) {
            onShowToast(`Lỗi khi xuất file Excel: ${err?.message || "Không xác định"}`, "error");
        }
    };

    const handleCopyText = (key: string, text: string) => {
        if (typeof navigator !== "undefined" && navigator.clipboard) {
            navigator.clipboard.writeText(text);
            setCopiedField(key);
            setTimeout(() => setCopiedField(null), 2000);
            onShowToast("Đã sao chép nội dung vào Clipboard! Bạn có thể dán (Ctrl+V) vào Email hoặc Zalo/Chat.", "success");
        }
    };

    const handleAddManualChangelog = () => {
        if (!manualLogText.trim()) {
            onShowToast("Vui lòng nhập nội dung ghi chú cập nhật!", "warning");
            return;
        }
        const todayVN = new Date().toLocaleDateString("vi-VN");
        const nowVN = new Date().toLocaleString("vi-VN");
        const entry: CatalogChangelogEntry = {
            id: `chg-man-${Date.now()}`,
            version: versionState.currentVersion,
            date: todayVN,
            sheet: manualLogSheet,
            action: "update",
            code: manualLogCode.trim().toUpperCase() || undefined,
            content: `Sheet ${manualLogSheet}${manualLogCode.trim() ? ` [${manualLogCode.trim().toUpperCase()}]` : ""}: ${manualLogText.trim()}`,
            note: `Ghi nhận trực tiếp vào ${versionState.currentVersion}`,
            user: currentUserName || "Quản trị hệ thống",
        };
        onUpdateVersionState((prev) => ({
            ...prev,
            lastModified: nowVN,
            changelog: [entry, ...(prev.changelog || [])],
            sessionChanges: [entry, ...(prev.sessionChanges || [])],
        }));
        setManualLogCode("");
        setManualLogText("");
        onShowToast("Đã ghi thêm mục mới vào Nhật ký phiên bản!", "success");
    };

    const filteredChangelogs = useMemo(() => {
        const q = changelogSearch.trim().toLowerCase();
        return (versionState.changelog || []).filter((c) => {
            if (changelogVerFilter !== "all" && c.version !== changelogVerFilter) return false;
            if (q) {
                const hay = `${c.version} ${c.date} ${c.sheet} ${c.code || ""} ${c.content} ${c.note || ""} ${c.user || ""}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }, [versionState.changelog, changelogVerFilter, changelogSearch]);

    const allKnownVersions = useMemo(() => {
        const set = new Set<string>();
        set.add(versionState.currentVersion);
        (versionState.versions || []).forEach((v) => set.add(v.version));
        (versionState.changelog || []).forEach((c) => {
            if (c.version) set.add(c.version);
        });
        return Array.from(set);
    }, [versionState]);

    return (
        <div className="space-y-3.5">
            {/* THANH QUẢN LÝ PHIÊN BẢN DANH MỤC & BẢNG GIÁ (TÍCH HỢP TỪ ABT PRICE & CATALOG MANAGER) */}
            <div className="bg-gradient-to-r from-blue-950/70 via-slate-900 to-indigo-950/70 border border-blue-700/50 rounded-2xl p-3.5 sm:p-4 shadow-md space-y-3">
                <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 border-b border-slate-800/90 pb-3">
                    {/* Left: Version Identity, Active File & Auto-Backup Status */}
                    <div className="flex items-start sm:items-center gap-3 flex-wrap">
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-500 flex items-center justify-center text-white font-black text-base shadow-md shadow-blue-500/20 shrink-0">
                            A
                        </div>
                        <div>
                            <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs sm:text-sm font-extrabold text-white tracking-tight">
                                    Quản Lý Phiên Bản Danh Mục &amp; Bảng Giá (Price &amp; Catalog Release Manager)
                                </span>
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-extrabold bg-blue-500/20 text-blue-300 border border-blue-400/50 font-mono">
                                    <GitBranch className="w-3 h-3 text-blue-400" />
                                    {versionState.currentVersion}
                                </span>
                                {versionState.sessionChanges?.length > 0 && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                                        ⚡ {versionState.sessionChanges.length} thay đổi mới trong kỳ
                                    </span>
                                )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400 mt-0.5">
                                <span className="inline-flex items-center gap-1 font-mono text-emerald-300 font-semibold">
                                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                                    {versionState.activeFileName}
                                </span>
                                <span>• Cập nhật: <strong className="text-slate-300">{versionState.lastModified}</strong></span>
                                <span className="inline-flex items-center gap-1 text-sky-300">
                                    <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
                                    {versionState.workingFolder}
                                </span>
                                <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                                    <ShieldCheck className="w-3.5 h-3.5" />
                                    Auto-Backup bật ({versionState.versions?.length || 4} bản lưu)
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Right: 4 Core Version & Release Action Buttons from Image 1 */}
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setIsChangelogOpen(true)}
                            className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs"
                            title="Xem Nhật ký cập nhật phiên bản (Sheet Cập nhật 2026)"
                        >
                            <History className="w-3.5 h-3.5 text-purple-400" />
                            <span>Nhật Ký ({versionState.changelog?.length || 0})</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => {
                                setReleaseTab("summary");
                                setIsReleaseOpen(true);
                            }}
                            className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-emerald-600/25 hover:bg-emerald-600/40 text-emerald-200 border border-emerald-500/50 flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs"
                            title="Mở Phiếu phát hành bảng giá, mẫu email thông báo & gửi bảng mã kèm ghi chú thay đổi cho các bộ phận"
                        >
                            <Send className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Gửi Bảng Mã &amp; Ghi Chú</span>
                        </button>

                        <button
                            type="button"
                            onClick={handleOpenNewVersionModal}
                            className="px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-600/25 hover:bg-blue-600/40 text-blue-200 border border-blue-500/50 flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs"
                            title="Khởi tạo phiên bản bảng giá mới (VD: Ver 05_2026), tự động quét thay đổi & sao lưu phiên bản cũ"
                        >
                            <GitBranch className="w-3.5 h-3.5 text-blue-400" />
                            <span>Tạo Version Mới</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => setIsExportOpen(true)}
                            className="px-3.5 py-1.5 rounded-xl text-xs font-extrabold bg-indigo-600 hover:bg-indigo-500 text-white flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                            title="Xuất file Excel chuyên biệt cho Phòng Kinh Doanh, Đại Lý, Đấu Thầu & Pháp Chế hoặc Bản Chuẩn 6 Sheet kèm Sheet Thông báo thay đổi"
                        >
                            <FileSpreadsheet className="w-3.5 h-3.5" />
                            <span>Xuất Cho Bộ Phận</span>
                        </button>
                    </div>
                </div>

                {/* Hàng 2: Thanh Tab 6 Sheet Ngành Hàng Chuẩn + Bộ lọc Trạng thái Ban hành (Available / Coming Soon / Ngừng KD) */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0 no-scrollbar text-xs">
                        <button
                            type="button"
                            onClick={() => {
                                onSelectSheetFilter("all");
                                onSelectTuPhaSubFilter("");
                            }}
                            className={`px-3 py-1.5 rounded-xl font-bold whitespace-nowrap transition-all cursor-pointer ${
                                activeSheetFilter === "all"
                                    ? "bg-blue-600 text-white shadow-xs"
                                    : "bg-slate-800/80 text-slate-300 hover:bg-slate-700 border border-slate-700/80"
                            }`}
                        >
                            Tất cả ({catalogStats.total})
                        </button>
                        {CATALOG_STANDARD_SHEETS.map((sheetName) => {
                            const cnt = catalogStats.sheetCounts[sheetName] || 0;
                            const isActive = activeSheetFilter === sheetName;
                            return (
                                <button
                                    key={sheetName}
                                    type="button"
                                    onClick={() => {
                                        onSelectSheetFilter(isActive ? "all" : sheetName);
                                        if (sheetName !== "Giải pháp tự pha") {
                                            onSelectTuPhaSubFilter("");
                                        }
                                    }}
                                    className={`px-3 py-1.5 rounded-xl font-bold whitespace-nowrap transition-all cursor-pointer ${
                                        isActive
                                            ? "bg-blue-600 text-white shadow-xs"
                                            : "bg-slate-800/80 text-slate-300 hover:bg-slate-700 border border-slate-700/80"
                                    }`}
                                >
                                    {sheetName} ({cnt})
                                </button>
                            );
                        })}
                    </div>

                    {/* Quick Status Filter Pills (Available / Coming Soon / Ngừng KD) */}
                    <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                        <button
                            type="button"
                            onClick={() =>
                                onSelectReleaseStatusFilter(
                                    activeReleaseStatusFilter === "Available" ? "all" : "Available"
                                )
                            }
                            className={`px-2.5 py-1 rounded-lg font-bold border transition-all cursor-pointer flex items-center gap-1 ${
                                activeReleaseStatusFilter === "Available"
                                    ? "bg-emerald-600 text-white border-emerald-500"
                                    : "bg-emerald-950/50 text-emerald-300 border-emerald-700/60 hover:bg-emerald-900/50"
                            }`}
                            title="Lọc các mã có trạng thái Available (Sẵn sàng xuất hàng)"
                        >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Available: {catalogStats.availableCount}</span>
                        </button>

                        <button
                            type="button"
                            onClick={() =>
                                onSelectReleaseStatusFilter(
                                    activeReleaseStatusFilter === "Coming soon" ? "all" : "Coming soon"
                                )
                            }
                            className={`px-2.5 py-1 rounded-lg font-bold border transition-all cursor-pointer flex items-center gap-1 ${
                                activeReleaseStatusFilter === "Coming soon"
                                    ? "bg-amber-500 text-slate-950 border-amber-400"
                                    : "bg-amber-950/50 text-amber-300 border-amber-700/60 hover:bg-amber-900/50"
                            }`}
                            title="Lọc các mã Coming Soon / Dự kiến (Đang làm hồ sơ / thử nghiệm)"
                        >
                            <Clock className="w-3 h-3" />
                            <span>Coming Soon: {catalogStats.comingSoonCount}</span>
                        </button>

                        {catalogStats.discontinuedCount > 0 && (
                            <button
                                type="button"
                                onClick={() =>
                                    onSelectReleaseStatusFilter(
                                        activeReleaseStatusFilter === "Ngừng kinh doanh" ? "all" : "Ngừng kinh doanh"
                                    )
                                }
                                className={`px-2.5 py-1 rounded-lg font-bold border transition-all cursor-pointer flex items-center gap-1 ${
                                    activeReleaseStatusFilter === "Ngừng kinh doanh"
                                        ? "bg-rose-600 text-white border-rose-500"
                                        : "bg-rose-950/50 text-rose-300 border-rose-700/60 hover:bg-rose-900/50"
                                }`}
                            >
                                <span>Ngừng KD: {catalogStats.discontinuedCount}</span>
                            </button>
                        )}

                        <select
                            value={activeReleaseStatusFilter}
                            onChange={(e) => onSelectReleaseStatusFilter(e.target.value as any)}
                            className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-[11px] font-bold text-slate-200 focus:outline-none focus:border-blue-500 cursor-pointer"
                        >
                            <option value="all">Mọi trạng thái ban hành</option>
                            <option value="Available">✓ Available (Tất cả: {catalogStats.availableCount})</option>
                            <option value="available_no_price">⚠️ Available - Chưa có giá ({catalogStats.availableNoPriceCount})</option>
                            <option value="Coming soon">⏳ Coming soon / Dự kiến ({catalogStats.comingSoonCount})</option>
                            <option value="Ngừng kinh doanh">🔴 Ngừng kinh doanh ({catalogStats.discontinuedCount})</option>
                        </select>
                    </div>
                </div>

                {/* Sub-tabs khi đang chọn Sheet "Giải pháp tự pha" (PIP / POP / AMP) */}
                {activeSheetFilter === "Giải pháp tự pha" && (
                    <div className="pt-2 border-t border-blue-800/50 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center flex-wrap gap-1.5">
                            <span className="font-bold text-blue-300 mr-1">🧪 Phân loại Giải pháp tự pha:</span>
                            {[
                                { id: "" as const, label: `Tất cả Tự Pha (${catalogStats.tuPhaCounts.total})` },
                                { id: "PIP" as const, label: `🧬 PIP - Primer Pack (${catalogStats.tuPhaCounts.PIP})` },
                                { id: "POP" as const, label: `🧪 POP - Probe Pack (${catalogStats.tuPhaCounts.POP})` },
                                { id: "AMP" as const, label: `🔬 AMP - Amplicon (${catalogStats.tuPhaCounts.AMP})` },
                                { id: "OTHER" as const, label: `Khác (${catalogStats.tuPhaCounts.OTHER})` },
                            ].map((st) => (
                                <button
                                    key={st.id || "all"}
                                    type="button"
                                    onClick={() => onSelectTuPhaSubFilter(st.id)}
                                    className={`px-2.5 py-1 rounded-lg font-bold transition-all cursor-pointer ${
                                        activeTuPhaSubFilter === st.id
                                            ? "bg-blue-600 text-white shadow-2xs"
                                            : "bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-700"
                                    }`}
                                >
                                    {st.label}
                                </button>
                            ))}
                        </div>
                        <span className="text-[11px] text-blue-300/80">
                            Lọc tức thì theo tiền tố mã <b>PIP</b>, <b>POP</b>, <b>AMP</b>
                        </span>
                    </div>
                )}
            </div>

            {/* ========================================================================= */}
            {/* MODAL 1: NHẬT KÝ CẬP NHẬT PHIÊN BẢN (CHANGELOG - SHEET CẬP NHẬT 2026)     */}
            {/* ========================================================================= */}
            {isChangelogOpen && (
                <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
                    <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl max-w-3xl w-full overflow-hidden flex flex-col max-h-[88vh] text-slate-100">
                        <div className="px-5 py-4 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between">
                            <div className="flex items-center gap-2.5">
                                <div className="w-9 h-9 rounded-xl bg-purple-500/20 border border-purple-500/40 text-purple-300 flex items-center justify-center">
                                    <History className="w-5 h-5" />
                                </div>
                                <div>
                                    <h3 className="text-sm sm:text-base font-extrabold text-white">
                                        Nhật Ký Cập Nhật Phiên Bản Danh Mục &amp; Bảng Giá (Changelog)
                                    </h3>
                                    <p className="text-[11px] text-slate-400">
                                        Tự động ghi nhận mọi thay đổi thêm mã, đổi giá, ngừng kinh doanh &amp; đồng bộ trực tiếp với Sheet &ldquo;Cập nhật 2026&rdquo;
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsChangelogOpen(false)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        {/* Filter & Quick Add Log */}
                        <div className="p-4 border-b border-slate-800 bg-slate-950/40 space-y-3 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                                <select
                                    value={changelogVerFilter}
                                    onChange={(e) => setChangelogVerFilter(e.target.value)}
                                    className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold text-blue-300 focus:outline-none focus:border-blue-500"
                                >
                                    <option value="all">📚 Tất cả phiên bản ({versionState.changelog?.length || 0} bản ghi)</option>
                                    {allKnownVersions.map((v) => (
                                        <option key={v} value={v}>
                                            🏷️ {v}
                                        </option>
                                    ))}
                                </select>
                                <input
                                    type="text"
                                    value={changelogSearch}
                                    onChange={(e) => setChangelogSearch(e.target.value)}
                                    placeholder="Tìm theo mã SP, tên, người cập nhật, nội dung..."
                                    className="flex-1 min-w-[200px] bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                                />
                            </div>

                            {/* Form ghi thêm nhật ký thủ công */}
                            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/80">
                                <select
                                    value={manualLogSheet}
                                    onChange={(e) => setManualLogSheet(e.target.value)}
                                    className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 font-semibold"
                                >
                                    {CATALOG_STANDARD_SHEETS.map((s) => (
                                        <option key={s} value={s}>
                                            Sheet: {s}
                                        </option>
                                    ))}
                                    <option value="Chung">Sheet: Chung</option>
                                </select>
                                <input
                                    type="text"
                                    value={manualLogCode}
                                    onChange={(e) => setManualLogCode(e.target.value)}
                                    placeholder="Mã SP (Tùy chọn)"
                                    className="w-32 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white font-mono uppercase"
                                />
                                <input
                                    type="text"
                                    value={manualLogText}
                                    onChange={(e) => setManualLogText(e.target.value)}
                                    placeholder="Ghi thêm nội dung cập nhật vào nhật ký phiên bản hiện tại..."
                                    className="flex-1 min-w-[200px] bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-white"
                                />
                                <button
                                    type="button"
                                    onClick={handleAddManualChangelog}
                                    className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs flex items-center gap-1 cursor-pointer"
                                >
                                    <Plus className="w-3.5 h-3.5" />
                                    <span>Ghi Nhật Ký</span>
                                </button>
                            </div>
                        </div>

                        {/* Changelog Entries List */}
                        <div className="p-4 overflow-y-auto space-y-2.5 flex-1 text-xs">
                            {filteredChangelogs.length === 0 ? (
                                <div className="text-center py-10 text-slate-500">
                                    Không tìm thấy bản ghi nhật ký nào phù hợp.
                                </div>
                            ) : (
                                filteredChangelogs.map((log, idx) => {
                                    const actionBadge =
                                        log.action === "add" ? (
                                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                                                + Bổ sung mã
                                            </span>
                                        ) : log.action === "delete" ? (
                                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">
                                                - Ngừng KD / Hủy
                                            </span>
                                        ) : log.action === "version" ? (
                                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">
                                                🌿 Phát hành Version
                                            </span>
                                        ) : (
                                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                                                ~ Điều chỉnh / Giá
                                            </span>
                                        );

                                    return (
                                        <div
                                            key={log.id || idx}
                                            className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 hover:border-slate-700 transition space-y-1.5"
                                        >
                                            <div className="flex items-center justify-between gap-2 flex-wrap">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <span className="px-2 py-0.5 rounded text-[10px] font-extrabold font-mono bg-blue-500/20 text-blue-300 border border-blue-500/40">
                                                        {log.version}
                                                    </span>
                                                    {actionBadge}
                                                    {log.sheet && (
                                                        <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-800 text-slate-300">
                                                            Sheet: {log.sheet}
                                                        </span>
                                                    )}
                                                    {log.code && (
                                                        <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-sky-950 text-sky-300 border border-sky-700/50">
                                                            {log.code}
                                                        </span>
                                                    )}
                                                    <span className="font-bold text-slate-300">{log.date}</span>
                                                </div>
                                                <span className="text-[11px] text-blue-400 font-semibold">
                                                    👤 {log.user || "Quản trị hệ thống"}
                                                </span>
                                            </div>
                                            <p className="text-slate-200 font-medium leading-relaxed whitespace-pre-line">
                                                {log.content}
                                            </p>
                                            {log.note && (
                                                <p className="text-[11px] text-slate-400 italic">📝 Ghi chú: {log.note}</p>
                                            )}
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        <div className="px-5 py-3 bg-slate-950 border-t border-slate-800 flex items-center justify-between text-xs">
                            <span className="text-[11px] text-slate-400">
                                Tổng số: <strong className="text-white">{filteredChangelogs.length}</strong> mục nhật ký
                            </span>
                            <button
                                type="button"
                                onClick={() => setIsChangelogOpen(false)}
                                className="px-4 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold cursor-pointer"
                            >
                                Đóng
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ========================================================================= */}
            {/* MODAL 2: TẠO PHIÊN BẢN BẢNG GIÁ MỚI (CREATE NEW VERSION & AUTO-DIFF)      */}
            {/* ========================================================================= */}
            {isNewVersionOpen && (
                <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
                    <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl max-w-xl w-full overflow-hidden flex flex-col max-h-[90vh] text-slate-100">
                        <div className="px-5 py-4 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between">
                            <div className="flex items-center gap-2.5">
                                <div className="w-9 h-9 rounded-xl bg-blue-500/20 border border-blue-500/40 text-blue-300 flex items-center justify-center">
                                    <GitBranch className="w-5 h-5" />
                                </div>
                                <div>
                                    <h3 className="text-sm sm:text-base font-extrabold text-white">
                                        Tạo Phiên Bản Danh Mục &amp; Bảng Giá Mới
                                    </h3>
                                    <p className="text-[11px] text-slate-400">
                                        Tự động sao lưu phiên bản hiện tại ({versionState.currentVersion}) và khởi tạo phiên bản mới
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsNewVersionOpen(false)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        <div className="p-5 overflow-y-auto space-y-4 text-xs">
                            <div className="bg-blue-950/50 border border-blue-700/60 text-blue-200 rounded-xl p-3 text-[11px] leading-relaxed">
                                💡 Bản lưu của phiên bản hiện tại (<strong>{versionState.currentVersion}</strong>) sẽ được giữ an toàn trong lịch sử Snapshot. Hệ thống sẽ kích hoạt phiên bản mới làm bảng mã chính thức và ghi nhận toàn bộ nội dung thay đổi vào Nhật ký.
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                                <div>
                                    <label className="block font-bold text-slate-300 mb-1">Mã phiên bản mới *</label>
                                    <input
                                        type="text"
                                        value={newVerName}
                                        onChange={(e) => setNewVerName(e.target.value)}
                                        placeholder="VD: Ver 05_2026"
                                        className="w-full px-3 py-2 rounded-xl border border-slate-700 bg-slate-950 font-extrabold text-blue-300 font-mono focus:outline-none focus:border-blue-500"
                                    />
                                    <p className="text-[10px] text-slate-400 mt-1">
                                        Tên file chuẩn:{" "}
                                        <span className="font-mono text-emerald-300">
                                            BG SP ABT {newVerName.trim() || "..."} (CFS).xlsx
                                        </span>
                                    </p>
                                </div>

                                <div>
                                    <label className="block font-bold text-slate-300 mb-1">Ngày áp dụng chính thức</label>
                                    <input
                                        type="date"
                                        value={newVerDate}
                                        onChange={(e) => setNewVerDate(e.target.value)}
                                        className="w-full px-3 py-2 rounded-xl border border-slate-700 bg-slate-950 text-white font-semibold focus:outline-none focus:border-blue-500"
                                    />
                                </div>
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label className="block font-bold text-slate-300">
                                        Tóm tắt nội dung thay đổi đợt này:
                                    </label>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setNewVerSummary(autoDiff.summary);
                                            onShowToast("Đã quét và tổng hợp lại các thay đổi tự động!", "info");
                                        }}
                                        className="text-[11px] font-bold text-blue-400 hover:text-blue-300 flex items-center gap-1 cursor-pointer"
                                    >
                                        <RefreshCw className="w-3 h-3" />
                                        <span>Quét lại tự động</span>
                                    </button>
                                </div>

                                <div className="flex items-center gap-2 flex-wrap mb-2">
                                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                                        +{autoDiff.addedCount} mã mới
                                    </span>
                                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                                        ~{autoDiff.modifiedCount} mã sửa/đổi giá
                                    </span>
                                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">
                                        -{autoDiff.removedCount} mã ngừng bán
                                    </span>
                                    <span className="text-[10px] text-slate-400 italic ml-auto">
                                        {autoDiff.sourceLabel}
                                    </span>
                                </div>

                                <textarea
                                    rows={6}
                                    value={newVerSummary}
                                    onChange={(e) => setNewVerSummary(e.target.value)}
                                    placeholder="Hệ thống tự động phân tích so sánh với phiên bản trước..."
                                    className="w-full px-3 py-2 rounded-xl border border-slate-700 bg-slate-950 text-xs text-slate-200 leading-relaxed focus:outline-none focus:border-blue-500"
                                />
                                <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1">
                                    <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                                    <span>
                                        Nội dung trên được <b>tự động tổng hợp từ các thay đổi</b>. Bạn có thể chỉnh sửa hoặc bổ sung ghi chú trước khi phát hành.
                                    </span>
                                </p>
                            </div>

                            <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-950 border border-slate-800 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={autoDownloadNewVerExcel}
                                    onChange={(e) => setAutoDownloadNewVerExcel(e.target.checked)}
                                    className="w-4 h-4 rounded accent-blue-600"
                                />
                                <span className="text-xs font-semibold text-slate-200">
                                    Tự động xuất &amp; tải về máy file Excel chuẩn{" "}
                                    <strong className="text-emerald-300 font-mono">
                                        BG SP ABT {newVerName.trim() || "..."} (CFS).xlsx
                                    </strong>{" "}
                                    ngay khi tạo
                                </span>
                            </label>
                        </div>

                        <div className="px-5 py-3.5 bg-slate-950 border-t border-slate-800 flex items-center justify-end gap-2 text-xs">
                            <button
                                type="button"
                                onClick={() => setIsNewVersionOpen(false)}
                                className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 font-bold cursor-pointer"
                            >
                                Hủy
                            </button>
                            <button
                                type="button"
                                onClick={handleCreateNewVersion}
                                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-extrabold flex items-center gap-1.5 shadow-md shadow-blue-500/20 cursor-pointer"
                            >
                                <Check className="w-4 h-4" />
                                <span>Xác Nhận Tạo Phiên Bản Mới</span>
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ========================================================================= */}
            {/* MODAL 3: XUẤT BẢNG MÃ & BẢNG GIÁ THEO BỘ PHẬN (DEPARTMENT EXPORT)         */}
            {/* ========================================================================= */}
            {isExportOpen && (
                <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
                    <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl max-w-xl w-full overflow-hidden flex flex-col max-h-[90vh] text-slate-100">
                        <div className="px-5 py-4 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between">
                            <div className="flex items-center gap-2.5">
                                <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-500/40 text-indigo-300 flex items-center justify-center">
                                    <FileSpreadsheet className="w-5 h-5" />
                                </div>
                                <div>
                                    <h3 className="text-sm sm:text-base font-extrabold text-white">
                                        Xuất Bảng Mã &amp; Bảng Giá Theo Bộ Phận ({versionState.currentVersion})
                                    </h3>
                                    <p className="text-[11px] text-slate-400">
                                        Hệ thống tự động chia 6 Sheet ngành hàng, lọc cột phù hợp và đính kèm Sheet Thông báo thay đổi
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsExportOpen(false)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        <div className="p-5 overflow-y-auto space-y-3 text-xs">
                            {[
                                {
                                    id: "sales" as const,
                                    title: "1. Dành cho Phòng Kinh Doanh (Sales / Commercial)",
                                    desc: "Đầy đủ Giá bán lẻ niêm yết (End User), Giá Dealer 1, Giá Dealer 2, Tình trạng hàng, Số ĐKLH/CFS và Thông số kỹ thuật.",
                                },
                                {
                                    id: "dealer" as const,
                                    title: "2. Dành gửi Đại Lý Phân Phối (Dealers)",
                                    desc: "Chỉ bao gồm Mã, Tên, Quy cách, Giá Đại lý Cấp 1 & 2, Tình trạng và Hạn sử dụng (ẩn toàn bộ giá vốn/nội bộ).",
                                },
                                {
                                    id: "tender" as const,
                                    title: "3. Dành cho Bộ phận Đấu Thầu & Pháp Chế (Tender)",
                                    desc: "Bao gồm Mã, Tên, Số Đăng Ký Lưu Hành (ĐKLH), Giấy CFS, Thông số kỹ thuật chi tiết, Chủng loại và Giá bán thầu.",
                                },
                                {
                                    id: "all" as const,
                                    title: "4. Xuất Bảng Chuẩn Tổng Hợp (Master Catalog - 6 Sheet + Nhật ký)",
                                    desc: `Xuất file chuẩn "${versionState.activeFileName}" gồm đầy đủ 6 Sheet ngành hàng, Giá vốn, Giá bán và Sheet "Cập nhật 2026".`,
                                },
                            ].map((opt) => {
                                const isSel = selectedExportDept === opt.id;
                                return (
                                    <div
                                        key={opt.id}
                                        onClick={() => setSelectedExportDept(opt.id)}
                                        className={`rounded-xl p-3.5 border transition-all cursor-pointer flex items-start gap-3 ${
                                            isSel
                                                ? "bg-indigo-950/60 border-indigo-400 ring-1 ring-indigo-400/40"
                                                : "bg-slate-950/50 border-slate-800 hover:border-slate-700"
                                        }`}
                                    >
                                        <input
                                            type="radio"
                                            checked={isSel}
                                            readOnly
                                            className="mt-1 accent-indigo-500"
                                        />
                                        <div className="flex-1">
                                            <div className="font-extrabold text-white">{opt.title}</div>
                                            <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">{opt.desc}</p>
                                        </div>
                                    </div>
                                );
                            })}

                            <div className="pt-2 border-t border-slate-800 space-y-2.5">
                                <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-blue-950/40 border border-blue-800/50 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={expIncludeTech}
                                        onChange={(e) => setExpIncludeTech(e.target.checked)}
                                        className="mt-0.5 w-4 h-4 rounded accent-blue-600"
                                    />
                                    <div className="flex-1">
                                        <span className="font-bold text-blue-200 block">
                                            Bao gồm cột &ldquo;Thông tin kỹ thuật / Ứng dụng&rdquo;
                                        </span>
                                        <span className="text-[11px] text-slate-400">
                                            Bỏ chọn nếu bạn muốn file Excel ngắn gọn, chỉ hiển thị Mã, Tên, Quy cách và Giá bán
                                        </span>
                                    </div>
                                </label>

                                <label className="flex items-center gap-2.5 cursor-pointer px-1">
                                    <input
                                        type="checkbox"
                                        checked={expIncludeReleaseSheet}
                                        onChange={(e) => setExpIncludeReleaseSheet(e.target.checked)}
                                        className="w-4 h-4 rounded accent-indigo-600"
                                    />
                                    <span className="font-semibold text-slate-200">
                                        Tự động đính kèm Sheet <b>&ldquo;THÔNG BÁO THAY ĐỔI&rdquo;</b> ở trang đầu tiên
                                    </span>
                                </label>

                                <label className="flex items-center gap-2.5 cursor-pointer px-1">
                                    <input
                                        type="checkbox"
                                        checked={expHighlightChanges}
                                        onChange={(e) => setExpHighlightChanges(e.target.checked)}
                                        className="w-4 h-4 rounded accent-indigo-600"
                                    />
                                    <span className="text-slate-300">
                                        Đánh dấu nổi bật: <b>Mã mới</b>, <b>Mã sửa/đổi giá</b>, <b>Ngừng kinh doanh</b> &amp; <b>Available chưa có giá</b>
                                    </span>
                                </label>
                            </div>
                        </div>

                        <div className="px-5 py-3.5 bg-slate-950 border-t border-slate-800 flex items-center justify-between gap-2 text-xs">
                            <button
                                type="button"
                                onClick={() => {
                                    setIsExportOpen(false);
                                    setReleaseTab("email");
                                    setIsReleaseOpen(true);
                                }}
                                className="text-emerald-400 hover:text-emerald-300 font-bold flex items-center gap-1.5 cursor-pointer"
                            >
                                <Send className="w-3.5 h-3.5" />
                                <span>Xem Mẫu Email &amp; Báo Cáo Phát Hành</span>
                            </button>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setIsExportOpen(false)}
                                    className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 font-bold cursor-pointer"
                                >
                                    Đóng
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleTriggerDeptExport()}
                                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold flex items-center gap-1.5 shadow-md shadow-indigo-500/20 cursor-pointer"
                                >
                                    <Download className="w-4 h-4" />
                                    <span>Tải File Excel Về Máy</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* ========================================================================= */}
            {/* MODAL 4: PHIẾU PHÁT HÀNH BẢNG GIÁ & GỬI BẢNG MÃ KÈM GHI CHÚ THAY ĐỔI      */}
            {/* ========================================================================= */}
            {isReleaseOpen && (
                <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
                    <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl max-w-3xl w-full overflow-hidden flex flex-col max-h-[90vh] text-slate-100">
                        <div className="px-5 py-4 border-b border-slate-800 bg-emerald-950/40 flex items-center justify-between">
                            <div className="flex items-center gap-2.5">
                                <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-md shadow-emerald-600/20">
                                    <Send className="w-4 h-4" />
                                </div>
                                <div>
                                    <h3 className="text-sm sm:text-base font-extrabold text-white">
                                        Phiếu Phát Hành Bảng Giá &amp; Ghi Chú Thay Đổi ({versionState.currentVersion})
                                    </h3>
                                    <p className="text-[11px] text-slate-400">
                                        Gửi thông báo ban hành và xuất bảng mã kèm ghi chú thay đổi cụ thể đến từng bộ phận
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsReleaseOpen(false)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        {/* Tabs inside Release Modal */}
                        <div className="flex border-b border-slate-800 px-5 pt-2.5 bg-slate-950/60 gap-4 text-xs font-bold overflow-x-auto">
                            {[
                                { id: "summary" as const, label: "1. Bảng Kê Thay Đổi Phiên Bản" },
                                { id: "email" as const, label: "2. Mẫu Email & Phát Thông Báo Nội Bộ" },
                                { id: "download" as const, label: "3. Tải File Excel Theo Bộ Phận" },
                            ].map((t) => (
                                <button
                                    key={t.id}
                                    type="button"
                                    onClick={() => setReleaseTab(t.id)}
                                    className={`pb-2.5 border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                                        releaseTab === t.id
                                            ? "border-emerald-400 text-emerald-300 font-extrabold"
                                            : "border-transparent text-slate-400 hover:text-slate-200"
                                    }`}
                                >
                                    {t.label}
                                </button>
                            ))}
                        </div>

                        <div className="p-5 overflow-y-auto space-y-4 flex-1 text-xs">
                            {releaseTab === "summary" && (
                                <div className="space-y-4">
                                    <div className="bg-blue-950/50 border border-blue-700/60 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                                        <div>
                                            <span className="text-[10px] font-bold text-blue-300 uppercase tracking-wider">
                                                Phiên bản đang ban hành:
                                            </span>
                                            <div className="text-lg font-black text-white font-mono mt-0.5">
                                                {versionState.currentVersion}
                                            </div>
                                            <p className="text-[11px] text-blue-200/80">
                                                File chuẩn: <span className="font-mono">{versionState.activeFileName}</span>
                                            </p>
                                        </div>
                                        <div className="flex flex-wrap gap-2">
                                            <span className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold">
                                                +{autoDiff.addedCount} mã mới
                                            </span>
                                            <span className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/40 font-bold">
                                                ~{autoDiff.modifiedCount} sửa giá / thông số
                                            </span>
                                            <span className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/40 font-bold">
                                                -{autoDiff.removedCount} ngừng bán
                                            </span>
                                        </div>
                                    </div>

                                    <div className="space-y-2">
                                        <h4 className="font-extrabold text-slate-200">
                                            📋 Chi tiết nội dung điều chỉnh trong phiên bản {versionState.currentVersion}:
                                        </h4>
                                        {autoDiff.items.length === 0 ? (
                                            <div className="p-6 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">
                                                Chưa có ghi chú thay đổi nào được ghi nhận cho phiên bản này.
                                            </div>
                                        ) : (
                                            <div className="space-y-2">
                                                {autoDiff.items.map((it, idx) => (
                                                    <div
                                                        key={it.id || idx}
                                                        className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 flex items-start justify-between gap-3"
                                                    >
                                                        <div className="space-y-1 flex-1">
                                                            <div className="flex items-center gap-2 flex-wrap">
                                                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-500/20 text-blue-300">
                                                                    {it.sheet || "Chung"}
                                                                </span>
                                                                {it.code && (
                                                                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-slate-800 text-sky-300">
                                                                        {it.code}
                                                                    </span>
                                                                )}
                                                                {it.date && (
                                                                    <span className="font-bold text-slate-400">{it.date}</span>
                                                                )}
                                                            </div>
                                                            <div className="text-slate-200 font-medium leading-relaxed">
                                                                {it.content}
                                                            </div>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}

                            {releaseTab === "email" && (
                                <div className="space-y-3.5">
                                    <div>
                                        <label className="block font-bold text-slate-300 mb-1">Tiêu đề Thông báo / Email:</label>
                                        <div className="flex items-center gap-2">
                                            <input
                                                type="text"
                                                readOnly
                                                value={releaseEmail.subject}
                                                className="w-full px-3 py-2 rounded-xl border border-slate-700 bg-slate-950 font-bold text-white text-xs"
                                            />
                                            <button
                                                type="button"
                                                onClick={() => handleCopyText("subject", releaseEmail.subject)}
                                                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold whitespace-nowrap flex items-center gap-1.5 cursor-pointer"
                                            >
                                                {copiedField === "subject" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                                                <span>Copy Tiêu Đề</span>
                                            </button>
                                        </div>
                                    </div>

                                    <div>
                                        <div className="flex items-center justify-between mb-1">
                                            <label className="block font-bold text-slate-300">
                                                Nội dung thư thông báo gửi các bộ phận:
                                            </label>
                                            <button
                                                type="button"
                                                onClick={() => handleCopyText("body", releaseEmail.body)}
                                                className="text-xs font-bold text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
                                            >
                                                {copiedField === "body" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                                                <span>Sao chép toàn bộ thư</span>
                                            </button>
                                        </div>
                                        <textarea
                                            rows={11}
                                            readOnly
                                            value={releaseEmail.body}
                                            className="w-full px-3 py-2.5 rounded-xl border border-slate-700 bg-slate-950 text-xs text-slate-200 leading-relaxed"
                                        />
                                    </div>

                                    {onBroadcastReleaseNotification && (
                                        <div className="p-3.5 rounded-xl bg-emerald-950/40 border border-emerald-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                            <div className="space-y-0.5">
                                                <div className="font-extrabold text-emerald-300 flex items-center gap-1.5">
                                                    <Bell className="w-4 h-4" />
                                                    <span>Phát Thông Báo Ban Hành Trực Tiếp Trên ABT Portal</span>
                                                </div>
                                                <p className="text-[11px] text-slate-300">
                                                    Gửi thông báo chuông đến Phòng Kinh Doanh, Đấu Thầu – Pháp Chế, Kho Vận &amp; Ban Giám Đốc ngay trên phần mềm.
                                                </p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    onBroadcastReleaseNotification({
                                                        version: versionState.currentVersion,
                                                        subject: releaseEmail.subject,
                                                        summary: autoDiff.summary,
                                                        fileName: versionState.activeFileName,
                                                    });
                                                }}
                                                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs whitespace-nowrap cursor-pointer shadow-sm"
                                            >
                                                📢 Gửi Thông Báo Nội Bộ Ngay
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}

                            {releaseTab === "download" && (
                                <div className="space-y-4">
                                    <div className="p-3.5 rounded-xl border border-slate-800 bg-slate-950/60 space-y-1.5">
                                        <h4 className="font-extrabold text-white text-xs">
                                            Cấu trúc file Excel khi xuất gửi các bộ phận:
                                        </h4>
                                        <ul className="space-y-1 text-slate-300 list-disc list-inside text-[11px]">
                                            <li>
                                                <b>Sheet 1 (Trang bìa):</b> Tự động chèn bảng <span className="text-blue-300 font-bold">&ldquo;THÔNG BÁO THAY ĐỔI&rdquo;</span> tổng hợp danh sách mã mới, mã sửa giá, mã ngừng kinh doanh.
                                            </li>
                                            <li>
                                                <b>6 Sheet Ngành hàng chuẩn:</b> <code>Thiết bị</code>, <code>Kit test</code>, <code>Hóa chất</code>, <code>Vật tư</code>, <code>Oligo</code>, <code>Giải pháp tự pha</code>.
                                            </li>
                                            <li>
                                                <b>Cột cuối cùng:</b> Tự động đính kèm cột <b>&ldquo;Ghi chú ({versionState.currentVersion})&rdquo;</b> đánh dấu trạng thái thay đổi của từng mã.
                                            </li>
                                        </ul>
                                    </div>

                                    <label className="flex items-start gap-2.5 p-3 rounded-xl bg-blue-950/40 border border-blue-800/50 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={relIncludeTech}
                                            onChange={(e) => setRelIncludeTech(e.target.checked)}
                                            className="mt-0.5 w-4 h-4 rounded accent-blue-600"
                                        />
                                        <div className="flex-1">
                                            <span className="font-bold text-blue-200 block">
                                                Bao gồm cột &ldquo;Thông tin kỹ thuật / Ứng dụng&rdquo; trong file xuất
                                            </span>
                                            <span className="text-[11px] text-slate-400">
                                                Bỏ chọn nếu bạn muốn bảng giá ngắn gọn, ẩn cột thông số kỹ thuật
                                            </span>
                                        </div>
                                    </label>

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <button
                                            type="button"
                                            onClick={() => handleTriggerDeptExport("sales", relIncludeTech)}
                                            className="p-3.5 rounded-xl border border-slate-800 bg-slate-950/70 hover:border-blue-500 hover:bg-blue-950/30 text-left transition flex items-center gap-3 cursor-pointer"
                                        >
                                            <div className="w-9 h-9 rounded-lg bg-blue-500/20 text-blue-300 flex items-center justify-center shrink-0">
                                                <Briefcase className="w-4 h-4" />
                                            </div>
                                            <div>
                                                <div className="font-extrabold text-white">Bảng Gửi Phòng Kinh Doanh</div>
                                                <p className="text-[11px] text-slate-400 mt-0.5">Kèm giá niêm yết, giá Dealer 1 &amp; 2</p>
                                            </div>
                                        </button>

                                        <button
                                            type="button"
                                            onClick={() => handleTriggerDeptExport("dealer", relIncludeTech)}
                                            className="p-3.5 rounded-xl border border-slate-800 bg-slate-950/70 hover:border-emerald-500 hover:bg-emerald-950/30 text-left transition flex items-center gap-3 cursor-pointer"
                                        >
                                            <div className="w-9 h-9 rounded-lg bg-emerald-500/20 text-emerald-300 flex items-center justify-center shrink-0">
                                                <Users className="w-4 h-4" />
                                            </div>
                                            <div>
                                                <div className="font-extrabold text-white">Bảng Gửi Đại Lý / Phân Phối</div>
                                                <p className="text-[11px] text-slate-400 mt-0.5">Chỉ hiển thị giá đại lý được duyệt</p>
                                            </div>
                                        </button>

                                        <button
                                            type="button"
                                            onClick={() => handleTriggerDeptExport("tender", relIncludeTech)}
                                            className="p-3.5 rounded-xl border border-slate-800 bg-slate-950/70 hover:border-purple-500 hover:bg-purple-950/30 text-left transition flex items-center gap-3 cursor-pointer"
                                        >
                                            <div className="w-9 h-9 rounded-lg bg-purple-500/20 text-purple-300 flex items-center justify-center shrink-0">
                                                <Scale className="w-4 h-4" />
                                            </div>
                                            <div>
                                                <div className="font-extrabold text-white">Bảng Đấu Thầu &amp; Pháp Chế</div>
                                                <p className="text-[11px] text-slate-400 mt-0.5">Kèm Số ĐKLH, CFS, Thông số chi tiết</p>
                                            </div>
                                        </button>

                                        <button
                                            type="button"
                                            onClick={() => handleTriggerDeptExport("all", relIncludeTech)}
                                            className="p-3.5 rounded-xl border border-slate-800 bg-slate-950/70 hover:border-indigo-500 hover:bg-indigo-950/30 text-left transition flex items-center gap-3 cursor-pointer"
                                        >
                                            <div className="w-9 h-9 rounded-lg bg-indigo-500/20 text-indigo-300 flex items-center justify-center shrink-0">
                                                <Layers className="w-4 h-4" />
                                            </div>
                                            <div>
                                                <div className="font-extrabold text-white">Bản Chuẩn Tổng Hợp Toàn Bộ</div>
                                                <p className="text-[11px] text-slate-400 mt-0.5">Đầy đủ 6 Sheet ngành hàng &amp; Nhật ký</p>
                                            </div>
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>

                        <div className="px-5 py-3 bg-slate-950 border-t border-slate-800 flex items-center justify-between text-xs">
                            <span className="text-[11px] text-slate-500">
                                ABT Price &amp; Catalog Manager Release Engine • {versionState.currentVersion}
                            </span>
                            <button
                                type="button"
                                onClick={() => setIsReleaseOpen(false)}
                                className="px-4 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold cursor-pointer"
                            >
                                Đóng
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
