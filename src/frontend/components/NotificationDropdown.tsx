"use client";

import { formatVNDate } from "@/backend/services/dates";
import React, { useState, useRef, useEffect, useMemo } from "react";
import {
    Bell,
    CheckCheck,
    Trash2,
    CheckCircle2,
    AlertCircle,
    Calendar,
    Briefcase,
    FileText,
    Truck,
    Package,
    FlaskConical,
    FileCheck2,
    X,
    ChevronRight,
    Filter,
    Users,
    Clock,
    ArrowUpRight,
    Check,
    Settings,
    Maximize2,
    Minimize2,
    Video,
    MapPin,
    ExternalLink
} from "lucide-react";
import { useNotification, Notification, TBR_PERSONNEL } from "@/frontend/contexts/NotificationContext";
import { useAuth } from "@/frontend/contexts/AuthContext";

interface UpcomingMeetingItem {
    id: string;
    title: string;
    date: string;
    day?: string;
    time: string;
    location?: string;
    category?: string;
    meetingAgenda?: string;
    meetingLink?: string;
    reminderMinutes?: number;
    attendees: string[];
    startMs: number;
    countdownLabel: string;
    isToday: boolean;
    raw: any;
}

function normVnText(v: unknown): string {
    return String(v ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/gi, "d")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
}

function isRealMeetingSchedule(sched: any): boolean {
    if (!sched || typeof sched !== "object") return false;
    if (sched.eventType === "RESOURCE") return false;
    if (sched.eventType === "MEETING") return true;
    if (sched.eventType === "WORK") return false;
    const titleStr = String(sched.title || "").trim();
    if (!titleStr) return false;
    if (/^(?:chuẩn\s*bị|soạn|tổng\s*hợp|lập|viết|gửi|hoàn\s*thiện|báo\s*cáo\s*trước)\b/i.test(titleStr)) {
        return false;
    }
    return /\bhọp\b/i.test(titleStr);
}

function parseUpcomingMeeting(sched: any, nowMs: number): UpcomingMeetingItem | null {
    if (!isRealMeetingSchedule(sched)) return null;
    const dateStr = String(sched.date || sched.startDate || "").trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;

    const [y, m, d] = dateStr.split("-").map(Number);
    const timeStr = String(sched.time || "").trim();
    const timeMatch = timeStr.match(/(\d{1,2})\s*[:hH]\s*(\d{2})/);
    const startHour = timeMatch ? Math.min(23, Math.max(0, Number(timeMatch[1]))) : 23;
    const startMin = timeMatch ? Math.min(59, Math.max(0, Number(timeMatch[2]))) : 59;

    const startDate = new Date(y, m - 1, d, startHour, startMin, 0, 0);
    const startMs = startDate.getTime();
    if (!Number.isFinite(startMs) || startMs <= nowMs) return null;

    const nowDate = new Date(nowMs);
    const todayMid = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
    const mtgMid = new Date(y, m - 1, d).getTime();
    const diffDays = Math.round((mtgMid - todayMid) / 86_400_000);
    const diffMins = Math.max(1, Math.round((startMs - nowMs) / 60_000));

    let countdownLabel = "";
    if (diffDays === 0) {
        if (diffMins < 60) countdownLabel = `Hôm nay · còn ${diffMins} phút`;
        else {
            const hrs = Math.floor(diffMins / 60);
            const remMins = diffMins % 60;
            countdownLabel = remMins > 0 ? `Hôm nay · còn ${hrs}g${remMins}p` : `Hôm nay · còn ${hrs} giờ`;
        }
    } else if (diffDays === 1) {
        countdownLabel = "Ngày mai";
    } else {
        countdownLabel = `Còn ${diffDays} ngày`;
    }

    const weekdayNames = ["CN", "Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7"];
    const dayLabel = String(sched.day || weekdayNames[startDate.getDay()] || "");

    const rawActors = String(sched.actor || "")
        .split(/[,;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const coList = Array.isArray(sched.coActors)
        ? sched.coActors.map((x: unknown) => String(x || "").trim()).filter(Boolean)
        : [];
    const attendees = Array.from(new Set([...rawActors, ...coList]));

    return {
        id: String(sched.id || `${dateStr}-${timeStr}-${sched.title || ""}`),
        title: String(sched.title || "Cuộc họp"),
        date: dateStr,
        day: dayLabel,
        time: timeStr || "Chưa rõ giờ",
        location: sched.location ? String(sched.location) : undefined,
        category: sched.category ? String(sched.category) : undefined,
        meetingAgenda: sched.meetingAgenda ? String(sched.meetingAgenda) : undefined,
        meetingLink: sched.meetingLink ? String(sched.meetingLink) : undefined,
        reminderMinutes: Number(sched.reminderMinutes || 0) || undefined,
        attendees,
        startMs,
        countdownLabel,
        isToday: diffDays === 0,
        raw: sched,
    };
}

export const NotificationDropdown: React.FC = () => {
    const { user } = useAuth();
    const {
        notifications,
        filteredNotifications,
        unreadCount,
        totalCount,
        markAsRead,
        markAllAsRead,
        deleteNotification,
        clearAllNotifications,
        selectedEmployeeFilter,
        setSelectedEmployeeFilter,
        personnelList,
        navigateTo
    } = useNotification();

    const [isOpen, setIsOpen] = useState(false);
    const [isExpanded, setIsExpanded] = useState(false);
    const [selectedCategory, setSelectedCategory] = useState<string>("all");
    const [rawSchedules, setRawSchedules] = useState<any[]>([]);
    const [loadingMeetings, setLoadingMeetings] = useState(false);
    const [meetingScope, setMeetingScope] = useState<"FILTERED" | "COMPANY">("FILTERED");
    const dropdownRef = useRef<HTMLDivElement>(null);

    const userRoleLower = String(user?.role || "").toLowerCase();
    const userPosLower = String((user as any)?.position || "").toLowerCase();
    const userDeptName = String(user?.department || "").trim();
    const isDirectorOrAdmin =
        userRoleLower === "admin" ||
        userRoleLower === "director" ||
        Boolean((user as any)?.isRootAdmin) ||
        userDeptName.toLowerCase().includes("ban giám đốc") ||
        userPosLower.includes("giám đốc");
    const isDeptManager =
        !isDirectorOrAdmin &&
        (userRoleLower.includes("head") ||
            userRoleLower.includes("lead") ||
            userRoleLower.includes("manager") ||
            userPosLower.includes("trưởng") ||
            userPosLower.includes("phó") ||
            userPosLower.includes("quản lý"));

    useEffect(() => {
        if (!isDirectorOrAdmin && !isDeptManager && selectedEmployeeFilter !== "MINE") {
            setSelectedEmployeeFilter("MINE");
        } else if (isDeptManager && !isDirectorOrAdmin && selectedEmployeeFilter === "all") {
            setSelectedEmployeeFilter("MINE");
        }
    }, [isDirectorOrAdmin, isDeptManager, selectedEmployeeFilter, setSelectedEmployeeFilter]);

    // Close on outside click
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };
        if (isOpen) {
            document.addEventListener("mousedown", handleClickOutside);
        }
        return () => {
            document.removeEventListener("mousedown", handleClickOutside);
        };
    }, [isOpen]);

    // Close on escape key
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") setIsOpen(false);
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, []);

    // Load upcoming meetings from unified_weekly_schedule whenever dropdown opens
    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        try {
            const cached = typeof window !== "undefined" ? localStorage.getItem("unified_weekly_schedule") : null;
            if (cached) {
                const parsed = JSON.parse(cached);
                if (Array.isArray(parsed)) setRawSchedules(parsed);
            }
        } catch {}

        setLoadingMeetings(true);
        fetch("/api/storage?key=unified_weekly_schedule", { headers: { "x-no-cache": "1" } })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
                if (cancelled) return;
                const list = Array.isArray(data?.value)
                    ? data.value
                    : Array.isArray(data)
                    ? data
                    : null;
                if (list) setRawSchedules(list);
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setLoadingMeetings(false);
            });
        return () => {
            cancelled = true;
        };
    }, [isOpen]);

    const allUpcomingMeetings = useMemo(() => {
        const nowMs = Date.now();
        const items: UpcomingMeetingItem[] = [];
        for (const s of rawSchedules) {
            const parsed = parseUpcomingMeeting(s, nowMs);
            if (parsed) items.push(parsed);
        }
        items.sort((a, b) => a.startMs - b.startMs);
        return items;
    }, [rawSchedules, isOpen]);

    const filteredUpcomingMeetings = useMemo(() => {
        if (selectedEmployeeFilter === "all") return allUpcomingMeetings;

        let targetNames: string[] = [];
        if (selectedEmployeeFilter === "MINE") {
            targetNames = [
                user?.name || "",
                (user as any)?.full_name || "",
                user?.username || "",
            ].filter(Boolean);
        } else {
            const found = personnelList.find(
                (p) => p.employee_id === selectedEmployeeFilter || p.full_name === selectedEmployeeFilter
            );
            targetNames = [found?.full_name || "", selectedEmployeeFilter].filter(Boolean);
        }
        const normTargets = targetNames.map(normVnText).filter(Boolean);
        if (normTargets.length === 0) return allUpcomingMeetings;

        return allUpcomingMeetings.filter((m) => {
            const hayList = [
                ...m.attendees,
                String(m.raw?.createdBy || ""),
            ]
                .map(normVnText)
                .filter(Boolean);
            return normTargets.some((t) => hayList.some((h) => h === t || h.includes(t) || t.includes(h)));
        });
    }, [allUpcomingMeetings, selectedEmployeeFilter, user, personnelList]);

    const displayedUpcomingMeetings = useMemo(() => {
        if (isDirectorOrAdmin && selectedEmployeeFilter === "MINE" && meetingScope === "COMPANY") {
            return allUpcomingMeetings;
        }
        return filteredUpcomingMeetings;
    }, [isDirectorOrAdmin, selectedEmployeeFilter, meetingScope, allUpcomingMeetings, filteredUpcomingMeetings]);

    const handleOpenMeetingInPlanner = (mtg: UpcomingMeetingItem) => {
        const detailPayload = {
            id: mtg.id,
            code: mtg.id,
            entityType: "meeting",
            tab: "workspace",
            subTab: "planner",
            title: mtg.title,
            message: mtg.meetingAgenda || "",
            meetingDate: mtg.date,
            timestamp: Date.now(),
        };
        if (typeof window !== "undefined") {
            localStorage.setItem("workspace_open_task_detail", JSON.stringify(detailPayload));
            window.dispatchEvent(new CustomEvent("workspace-open-detail", { detail: detailPayload }));
        }
        navigateTo("workspace", "planner", mtg.id);
        setIsOpen(false);
    };

    const activeReaderTokens = useMemo(() => {
        if (selectedEmployeeFilter === "MINE" || selectedEmployeeFilter === "all") {
            return Array.from(
                new Set(
                    [
                        user?.email || "",
                        user?.username || "",
                        user?.name || "",
                        (user as any)?.full_name || "",
                        "current_viewer",
                        "mine_viewer",
                    ].filter(Boolean)
                )
            );
        }
        return [selectedEmployeeFilter, "current_viewer"];
    }, [selectedEmployeeFilter, user]);

    const normName = (v?: string | null) =>
        String(v || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/đ/g, "d")
            .replace(/Đ/g, "D")
            .toLowerCase()
            .trim();

    const activePersonNames = useMemo(() => {
        if (selectedEmployeeFilter === "MINE" || selectedEmployeeFilter === "all") {
            return Array.from(
                new Set(
                    [
                        user?.name || "",
                        (user as any)?.full_name || "",
                    ]
                        .map((s) => normName(s))
                        .filter(Boolean)
                )
            );
        }
        const found = personnelList.find(
            (p) => p.employee_id === selectedEmployeeFilter || p.full_name === selectedEmployeeFilter
        );
        return Array.from(
            new Set([normName(found?.full_name), normName(selectedEmployeeFilter)].filter(Boolean))
        );
    }, [selectedEmployeeFilter, user, personnelList]);

    // Classify approval state of a notification:
    // - Chỉ các mục thực sự cần phê duyệt / ký duyệt (Đề xuất, ELN, Stage-Gate, PR, QC/QA, BOM/Routing, NCR, ECO...) mới được tính là duyệt.
    // - Lịch họp, nhắc họp, lịch công tác tuần, báo cáo ngày, sinh nhật, tin nhắn thảo luận, thông báo nghỉ phép đã duyệt... tuyệt đối KHÔNG phải mục chờ duyệt.
    const classifyApprovalInfo = (n: Notification): {
        isPendingApproval: boolean;
        isNeedMyApproval: boolean;
        isWaitingApproval: boolean;
        isApprovedResult: boolean;
        isRejectedOrReturned: boolean;
        badgeLabel: string;
    } => {
        const titleLower = String(n.title || "").toLowerCase();
        const msgLower = String(n.message || "").toLowerCase();
        const text = `${titleLower} ${msgLower}`;
        const evKey = String(n.eventKey || "").toLowerCase();
        const catLower = String(n.category || "").toLowerCase();
        const meta = (n.metadata && typeof n.metadata === "object") ? (n.metadata as any) : {};

        // 1. Loại trừ tuyệt đối các thông báo thông tin / lịch họp / kế hoạch tuần / báo cáo ngày / tin nhắn / sinh nhật / ủy quyền
        const isNonApprovalNotice =
            catLower === "plan" ||
            catLower === "daily" ||
            catLower === "system" ||
            evKey === "plan_weekly_submit" ||
            evKey === "daily_report_submitted" ||
            evKey === "hr_birthday_celebration" ||
            evKey === "task_assigned" ||
            evKey === "task_status_updated" ||
            evKey === "workflow_cross_dept" ||
            titleLower.includes("thông báo lịch họp") ||
            titleLower.includes("nhắc lịch họp") ||
            text.includes("[mời họp]") ||
            text.includes("[nhắc họp]") ||
            titleLower.includes("lịch công tác") ||
            titleLower.includes("nhật ký ngày") ||
            titleLower.includes("tin nhắn mới") ||
            text.includes("vừa nhắn trong") ||
            titleLower.includes("mời theo dõi") ||
            titleLower.includes("ủy quyền") ||
            titleLower.includes("thông báo nghỉ phép") ||
            titleLower.includes("sinh nhật") ||
            String(n.id || "").startsWith("LIVE-TASK-") ||
            String(n.id || "").startsWith("LIVE-WF-") ||
            String(n.id || "").startsWith("LIVE-DAILY-") ||
            String(n.id || "").startsWith("LIVE-BDAY-");

        if (isNonApprovalNotice) {
            return {
                isPendingApproval: false,
                isNeedMyApproval: false,
                isWaitingApproval: false,
                isApprovedResult: false,
                isRejectedOrReturned: false,
                badgeLabel: "",
            };
        }

        // Nếu metadata đã đồng bộ trạng thái thực tế của Đề xuất / ELN và không còn ở trạng thái chờ duyệt
        const metaStatus = String(meta.status || "").toUpperCase();
        const isMetaAlreadyApproved =
            metaStatus === "APPROVED" ||
            metaStatus === "EXECUTED" ||
            metaStatus === "TRANSFERRED" ||
            metaStatus === "COMPLETED";
        const isMetaRejectedOrReturned =
            metaStatus === "REJECTED" ||
            metaStatus === "RETURNED" ||
            metaStatus === "NEEDS_INFO" ||
            metaStatus === "WITHDRAWN";

        const isApprovedResult =
            isMetaAlreadyApproved ||
            /\[đã phê duyệt\]|\[đã thực thi\]|\[approved\]|đã phê duyệt hoàn tất|đã phê duyệt bước|đã thực thi đề xuất|đã được duyệt|cổng giai đoạn đạt|ipqc đạt|đạt qa — sẵn sàng giao|qc đạt — sẵn sàng giao|sản xuất đã tiếp nhận chuyển giao/i.test(text) ||
            /_approve$|_decide_go$|_qa_pass$|_qc_passed$|_accept$/i.test(evKey);

        const isRejectedOrReturned =
            isMetaRejectedOrReturned ||
            /\[từ chối\]|\[trả lại chỉnh sửa\]|\[returned\]|\[rejected\]|\[cần bổ sung\]|yêu cầu bổ sung|từ chối đề xuất|bị trả lại|bị từ chối|không đạt|yêu cầu sửa/i.test(text) ||
            /_return$|_return_draft$|_reject$|_fail_qc$|_fail_fqc$|_qc_failed$/i.test(evKey);

        // Nếu meta.isPendingApproval đã được xác định rõ là false (ví dụ đề xuất/ELN đã được duyệt xong trên hệ thống)
        if (meta.isPendingApproval === false || isApprovedResult || isRejectedOrReturned) {
            return {
                isPendingApproval: false,
                isNeedMyApproval: false,
                isWaitingApproval: false,
                isApprovedResult,
                isRejectedOrReturned,
                badgeLabel: isApprovedResult ? "ĐÃ DUYỆT" : isRejectedOrReturned ? "CẦN BỔ SUNG / TỪ CHỐI" : "",
            };
        }

        const hasPendingKeyword =
            meta.isPendingApproval === true ||
            /chờ duyệt|chờ phê duyệt|đang chờ .+ phê duyệt|trình duyệt \[|chờ xem xét|chờ hội đồng xét duyệt|chờ tiếp nhận|chờ kiểm tra độc lập|chờ qa giải phóng|trình bgđ phê duyệt|\[chờ phê duyệt\]|\[submitted\]|\[pending_review\]|\[pending_bod\]/i.test(text) ||
            /(?:factory_rd_idea_submit|factory_rd_idea_complete_evaluation|factory_rd_project_gate_submit|factory_rd_experiment_submit|factory_rd_tech_transfer_submit|factory_device_eco_submit_approval|factory_device_unit_to_fqc|factory_kit_bom_submit_review|factory_kit_routing_submit_review|factory_kit_production_step_complete_for_check|factory_kit_ipc_gate_request|factory_kit_production_order_pass_qc|factory_qc_test_submit_results|factory_ncr_propose|factory_ncr_qa_approve_concession|factory_qms_controlled_document_submit_review|factory_purchase_request_submit|factory_purchase_request_escalate|quote_approval_request|procurement_pr_approval)$/i.test(evKey);

        if (!hasPendingKeyword) {
            return {
                isPendingApproval: false,
                isNeedMyApproval: false,
                isWaitingApproval: false,
                isApprovedResult: false,
                isRejectedOrReturned: false,
                badgeLabel: "",
            };
        }

        const senderNorm = normName(meta.requesterName || n.creator || n.sender?.name || "");
        const isSentByActivePerson =
            activePersonNames.length > 0 &&
            Boolean(senderNorm) &&
            activePersonNames.some((meName) => senderNorm === meName || senderNorm.includes(meName) || meName.includes(senderNorm));

        // Xác định người duyệt đích danh của bước hiện tại (nếu có):
        // 1. Ưu tiên tuyệt đối meta.approverName / n.assignee (đã đồng bộ trực tiếp với bước PENDING_NOW hiện tại của phiếu)
        // 2. Chỉ dùng tên tách từ nội dung thông báo khi chưa có meta.approverName / n.assignee
        const fullTextRaw = `${n.title || ""} ${n.message || ""}`;
        const waitingPersonMatch =
            fullTextRaw.match(/Đang chờ\s+([^.(·\n]+?)\s+phê duyệt/i) ||
            fullTextRaw.match(/Chờ\s*(?:phê\s*)?duyệt\s*:\s*([^·\n(\]]+)/i);
        const parsedApproverFromText = waitingPersonMatch?.[1] ? normName(waitingPersonMatch[1]) : "";
        const validParsedApprover =
            parsedApproverFromText && parsedApproverFromText !== "anh/chi" && parsedApproverFromText !== "ban"
                ? parsedApproverFromText
                : "";

        const liveApprover = normName(meta.approverName) || normName(n.assignee);
        const explicitStepApprovers = liveApprover
            ? [liveApprover]
            : validParsedApprover
            ? [validParsedApprover]
            : [];

        let isNeedMyApproval = false;
        if (selectedEmployeeFilter === "all") {
            // Khi xem toàn công ty ("Tất cả nhân sự"), hiển thị mọi mục đang chờ duyệt
            isNeedMyApproval = true;
        } else if (explicitStepApprovers.length > 0) {
            // Khi thông báo đã có người duyệt đích danh ở bước hiện tại (ví dụ: "Đang chờ Đỗ Ngọc Diễm Trúc phê duyệt"):
            // CHỈ đúng người đó mới hiện là "Cần duyệt". Các thành viên BGĐ khác hoặc người theo dõi sẽ KHÔNG bị gắn "Cần duyệt".
            isNeedMyApproval =
                activePersonNames.length > 0 &&
                explicitStepApprovers.some((ap) =>
                    activePersonNames.some((meName) => ap === meName || ap.includes(meName) || meName.includes(ap))
                );
        } else {
            // Với thông báo duyệt từ hệ thống nhà máy không ghi tên người duyệt trong câu nhưng gửi tới danh sách người nhận có thẩm quyền
            const targetCandidates = [
                ...(Array.isArray(n.assignees) ? n.assignees : []),
                ...(Array.isArray(n.targetEmployeeNames) ? n.targetEmployeeNames : []),
            ]
                .map((s) => normName(s))
                .filter(Boolean);

            const isTargetedToActivePerson =
                activePersonNames.length > 0 &&
                targetCandidates.some((ap) =>
                    activePersonNames.some((meName) => ap === meName || ap.includes(meName) || meName.includes(ap))
                );

            isNeedMyApproval = !isSentByActivePerson && isTargetedToActivePerson;
        }

        return {
            isPendingApproval: true,
            isNeedMyApproval,
            isWaitingApproval: true,
            isApprovedResult: false,
            isRejectedOrReturned: false,
            badgeLabel: isNeedMyApproval ? "⚡ CẦN DUYỆT" : "⏳ ĐANG CHỜ DUYỆT",
        };
    };

    const approvalCounts = useMemo(() => {
        let needApproval = 0;
        for (const n of filteredNotifications) {
            const info = classifyApprovalInfo(n);
            if (info.isNeedMyApproval) {
                needApproval++;
            }
        }
        return { needApproval };
    }, [filteredNotifications, activePersonNames, selectedEmployeeFilter]);

    // Filter by Category
    const displayList = useMemo(() => {
        let list = filteredNotifications;
        if (selectedCategory === "unread") {
            list = list.filter(n => !(n.readBy || []).some(r => activeReaderTokens.includes(r)));
        } else if (selectedCategory === "need_approval") {
            list = list.filter(n => classifyApprovalInfo(n).isNeedMyApproval);
        } else if (selectedCategory === "task") {
            list = list.filter(n => n.category === "task" || n.category === "workflow");
        } else if (selectedCategory === "plan_daily") {
            list = list.filter(n => n.category === "plan" || n.category === "daily");
        }
        return list;
    }, [filteredNotifications, selectedCategory, selectedEmployeeFilter, user, activeReaderTokens]);

    const formatRelativeTime = (isoString: string) => {
        try {
            const date = new Date(isoString);
            const now = new Date();
            const diffMs = now.getTime() - date.getTime();
            const diffMins = Math.floor(diffMs / (60 * 1000));
            const diffHours = Math.floor(diffMs / (60 * 60 * 1000));
            const diffDays = Math.floor(diffMs / (24 * 60 * 60 * 1000));

            if (diffMins < 1) return "Vừa xong";
            if (diffMins < 60) return `${diffMins} phút trước`;
            if (diffHours < 24) return `${diffHours} giờ trước`;
            if (diffDays === 1) return "Hôm qua";
            if (diffDays < 7) return `${diffDays} ngày trước`;
            return formatVNDate(date).slice(0, 5);
        } catch (e) {
            return "Vừa xong";
        }
    };

    const getCategoryIcon = (category: string) => {
        switch (category) {
            case "task":
                return <Briefcase className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />;
            case "plan":
                return <Calendar className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />;
            case "daily":
                return <FileText className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />;
            case "delivery":
                return <Truck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />;
            case "warehouse":
            case "order":
                return <Package className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />;
            case "application":
            case "factory_rd":
            case "factory_kit":
            case "factory_oligo":
                return <FlaskConical className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />;
            case "quality":
            case "factory_device":
            case "factory_warehouse":
            case "factory_procurement":
            case "factory_intake":
                return <FileCheck2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />;
            default:
                return <Bell className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />;
        }
    };

    const handleItemClick = (item: Notification) => {
        markAsRead(item.id);

        const combinedText = `${item.title || ""} ${item.message || ""}`;
        const codeMatch = combinedText.match(
            /\b((?:WF\d*|TSK|TASK|PR\d*|PO\d*|BG\d*|SO\d*|HD\d*|DX[A-Z0-9]*|DNTT|DNTU|QTHU|DNXHD|DKTC|QT|TTR|TBNP|EXP\d*|PRJ\d*|IDEA\d*|TT\d*|OLI\d*|BAT\d*|SEQ\d*|KIT\d*|BOM\d*|RT\d*|QCT\d*|NCR\d*|DEV\d*|ECO\d*|DMO\d*|SVC\d*|SUB\d*|NOI\d*|LOT\d*|GR\d*)-[A-Z0-9-]+)\b/i
        );
        const extractedCode = codeMatch ? codeMatch[1] : String(item.metadata?.code || "");
        const meetingTitleMatch = (item.title || "").match(/(?:Thông báo lịch họp|Nhắc lịch họp)\s*:\s*(.+)$/i);
        const quoteMatch =
            combinedText.match(/"([^"]{3,120})"/) ||
            combinedText.match(/\[(?!(?:MỜI HỌP|NHẮC HỌP|THÔNG BÁO[^\]]*|NHẮC LỊCH[^\]]*|BÁO ĐỘNG[^\]]*)\])([^\]]{3,120})\]/i);
        const extractedTitle = meetingTitleMatch ? meetingTitleMatch[1].trim() : quoteMatch ? quoteMatch[1] : "";

        let linkUrlTab = "";
        let linkUrlSubTab = "";
        let linkUrlItemId = "";
        if (item.linkUrl && typeof window !== "undefined") {
            try {
                const parsed = new URL(item.linkUrl, window.location.origin);
                linkUrlTab = parsed.searchParams.get("tab") || "";
                linkUrlSubTab = parsed.searchParams.get("sub") || parsed.searchParams.get("subTab") || "";
                linkUrlItemId = parsed.searchParams.get("id") || parsed.searchParams.get("lot") || parsed.searchParams.get("code") || "";
            } catch {}
        }

        const rawTab = item.link?.tab || linkUrlTab || "";
        const titleLower = combinedText.toLowerCase();
        const isFactoryDirectTab = /^(?:factory-|internal-orders)/i.test(rawTab);
        const isPlannerNotif =
            !isFactoryDirectTab && (
                item.category === "plan" ||
                item.link?.subTab === "planner" ||
                item.link?.subTab === "plans" ||
                titleLower.includes("thông báo lịch họp") ||
                titleLower.includes("nhắc lịch họp") ||
                titleLower.includes("[mời họp]") ||
                titleLower.includes("[nhắc họp]")
            );
        const isProposalNotif =
            !isFactoryDirectTab && !isPlannerNotif && (
                rawTab === "proposals" ||
                item.link?.subTab === "proposals" ||
                /^(?:DX[A-Z0-9]*|DNTT|DNTU|QTHU|DNXHD|DKTC|QT|TTR|TBNP)-/i.test(extractedCode) ||
                titleLower.includes("trình duyệt") ||
                titleLower.includes("nghỉ phép") ||
                titleLower.includes("trong đề xuất")
            );
        const isWorkflowNotif =
            !isFactoryDirectTab && !isProposalNotif && !isPlannerNotif && (
                item.category === "workflow" ||
                rawTab === "workflows" ||
                item.link?.subTab === "workflows" ||
                Boolean(item.workflowId || item.workflowCode) ||
                extractedCode.toUpperCase().startsWith("WF-") ||
                titleLower.includes("phối hợp") ||
                titleLower.includes("quy trình") ||
                titleLower.includes("stage-gate")
            );

        let targetTab = rawTab === "internal-orders" ? "factory-orders" : rawTab;
        let targetSubTab =
            item.link?.subTab === "plans"
                ? "planner"
                : item.link?.subTab || linkUrlSubTab || (isPlannerNotif ? "planner" : isProposalNotif ? "proposals" : undefined);

        if (isFactoryDirectTab) {
            targetTab = rawTab === "internal-orders" ? "factory-orders" : rawTab;
            if (!targetSubTab) {
                const et = String(item.metadata?.entityType || "").toLowerCase();
                if (targetTab === "factory-rd") {
                    if (et === "rd_experiment" || /^EXP\d*-/i.test(extractedCode) || titleLower.includes("eln") || titleLower.includes("nhật ký thí nghiệm")) targetSubTab = "eln";
                    else if (et === "rd_idea" || /^IDEA\d*-/i.test(extractedCode) || titleLower.includes("ý tưởng")) targetSubTab = "ideas";
                    else if (et === "rd_tech_transfer" || /^TT\d*-/i.test(extractedCode) || titleLower.includes("chuyển giao")) targetSubTab = "transfer";
                    else targetSubTab = "projects";
                } else if (targetTab === "factory-qa") {
                    if (et === "ncr" || /^NCR\d*-/i.test(extractedCode) || titleLower.includes("ncr")) targetSubTab = "ncr";
                    else if (et === "deviation" || /^DEV\d*-/i.test(extractedCode) || titleLower.includes("sai lệch")) targetSubTab = "incidents";
                    else if (et === "qms_controlled_document") targetSubTab = "methods";
                    else targetSubTab = "tests";
                } else if (targetTab === "factory-kit") {
                    if (et === "kit_bom" || et === "kit_routing" || titleLower.includes("bom") || titleLower.includes("routing")) targetSubTab = "bom";
                    else targetSubTab = "orders";
                } else if (targetTab === "factory-oligo") {
                    if (et === "synthesis_batch" || /^BAT\d*-/i.test(extractedCode) || titleLower.includes("mẻ tổng hợp")) targetSubTab = "batches";
                    else if (et === "oligo_sequence" || /^SEQ\d*-/i.test(extractedCode) || titleLower.includes("trình tự")) targetSubTab = "post";
                    else targetSubTab = "orders";
                } else if (targetTab === "factory-device") {
                    if (et === "device_eco" || et === "device_model_revision" || /^ECO\d*-/i.test(extractedCode)) targetSubTab = "models";
                    else if (et === "device_subcontract_order" || /^SUB\d*-/i.test(extractedCode) || titleLower.includes("gia công")) targetSubTab = "subcontract";
                    else if (et === "device_service_ticket" || et === "asset_event" || /^SVC\d*-/i.test(extractedCode)) targetSubTab = "service";
                    else targetSubTab = "assembly";
                } else if (targetTab === "factory-purchase") {
                    if (et === "purchase_request" || /^PR\d*-/i.test(extractedCode) || titleLower.includes("pr ")) targetSubTab = "requests";
                    else if (/^PO\d*-/i.test(extractedCode)) targetSubTab = "orders";
                    else targetSubTab = "radar";
                } else if (targetTab === "factory-warehouse") {
                    targetSubTab = "stock";
                }
            }
        } else if (!targetTab || targetTab === "tasks" || targetTab === "workflows" || targetTab === "proposals" || targetTab === "planner" || targetTab === "plans") {
            if (targetTab === "tasks" || targetTab === "workflows" || targetTab === "proposals") {
                targetSubTab = targetTab;
                targetTab = "workspace";
            } else if (targetTab === "planner" || targetTab === "plans" || isPlannerNotif) {
                targetTab = "workspace";
                targetSubTab = "planner";
            } else if (isProposalNotif) {
                targetTab = "workspace";
                targetSubTab = "proposals";
            } else if (item.category === "delivery" || item.category === "warehouse") {
                targetTab = "warehouse";
            } else if (item.category === "order" || item.category === "quote") {
                targetTab = "sales";
                if (!targetSubTab) {
                    targetSubTab = /^BG\d*-/i.test(extractedCode) || item.category === "quote" || titleLower.includes("báo giá") ? "quotations" : "orders";
                }
            } else if (item.category === "procurement") {
                targetTab = "procurement";
                if (!targetSubTab) {
                    targetSubTab = /^PR\d*-/i.test(extractedCode) || titleLower.includes("đề xuất mua") || titleLower.includes("(pr)") ? "pr" : "orders";
                }
            } else if (item.category === "application") {
                targetTab = "application";
                if (!targetSubTab && (titleLower.includes("sự cố") || titleLower.includes("incident"))) {
                    targetSubTab = "issues";
                }
            } else {
                targetTab = "workspace";
                targetSubTab = isWorkflowNotif ? "workflows" : item.category === "plan" ? "planner" : item.category === "daily" ? "reports" : "tasks";
            }
        } else if (targetTab === "workspace" && !targetSubTab) {
            targetSubTab = isPlannerNotif ? "planner" : isProposalNotif ? "proposals" : isWorkflowNotif ? "workflows" : "tasks";
        } else if (targetTab === "sales" && !targetSubTab) {
            targetSubTab = /^BG\d*-/i.test(extractedCode) || item.category === "quote" || titleLower.includes("báo giá") ? "quotations" : "orders";
        } else if (targetTab === "procurement" && !targetSubTab) {
            targetSubTab = /^PR\d*-/i.test(extractedCode) || titleLower.includes("đề xuất mua") || titleLower.includes("(pr)") ? "pr" : "orders";
        }

        const resolvedItemId =
            item.taskId ||
            item.workflowId ||
            item.workflowCode ||
            item.metadata?.entityId ||
            item.targetId ||
            item.orderCode ||
            item.link?.itemId ||
            linkUrlItemId ||
            extractedCode ||
            "";

        const detailPayload = {
            id: resolvedItemId ? String(resolvedItemId) : "",
            code: String(item.workflowCode || item.orderCode || extractedCode || item.metadata?.code || item.link?.itemId || ""),
            entityType: String(item.metadata?.entityType || ""),
            tab: targetTab,
            title: extractedTitle || item.title || "",
            message: item.message || "",
            subTab: targetSubTab || (isWorkflowNotif ? "workflows" : "tasks"),
            notification: item,
            timestamp: Date.now()
        };

        if (typeof window !== "undefined") {
            localStorage.setItem("workspace_open_task_detail", JSON.stringify(detailPayload));
            window.dispatchEvent(new CustomEvent("workspace-open-detail", { detail: detailPayload }));
            if (isFactoryDirectTab) {
                window.sessionStorage.setItem("factory_open_notification_detail", JSON.stringify(detailPayload));
                setTimeout(() => {
                    window.dispatchEvent(new CustomEvent("factory-open-notification-detail", { detail: detailPayload }));
                }, 80);
            }
        }

        navigateTo(targetTab, targetSubTab, detailPayload.id || detailPayload.code || undefined);
        setIsOpen(false);
    };

    const selectedStaffName = useMemo(() => {
        if (selectedEmployeeFilter === "MINE") return user?.name ? `Của tôi (${user.name})` : "Hoạt động của tôi & Liên quan";
        if (selectedEmployeeFilter === "all") return "Tất cả nhân sự";
        const found = personnelList.find(p => p.employee_id === selectedEmployeeFilter);
        return found ? `${found.full_name} (${found.employee_id})` : selectedEmployeeFilter;
    }, [selectedEmployeeFilter, personnelList, user]);

    return (
        <div className="relative inline-block" ref={dropdownRef}>
            {/* Bell Trigger Button */}
            <button
                onClick={() => setIsOpen(!isOpen)}
                className={`relative p-2 rounded-xl transition-all cursor-pointer ${
                    isOpen
                        ? "bg-orange-600 text-white shadow-md shadow-orange-500/30"
                        : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white"
                }`}
                title="Thông báo hoạt động nhân viên"
                aria-label={unreadCount > 0 ? `Thông báo, ${unreadCount} chưa đọc` : "Thông báo"}
                aria-haspopup="true"
                aria-expanded={isOpen}
            >
                <Bell className="w-5 h-5" />
                {unreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-extrabold text-white shadow-md shadow-red-600/40 ring-2 ring-white dark:ring-slate-900 animate-pulse">
                        {unreadCount > 99 ? "99+" : unreadCount}
                    </span>
                )}
            </button>

            {/* Dropdown Panel */}
            {isOpen && (
                <div
                    className={`fixed sm:absolute right-2 sm:right-0 top-14 sm:top-full mt-2 w-[96vw] ${
                        isExpanded
                            ? "sm:w-[760px] lg:w-[880px]"
                            : "sm:w-[600px] md:w-[680px]"
                    } max-w-[96vw] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl z-50 overflow-hidden flex flex-col transition-all duration-200`}
                >
                    
                    {/* Header */}
                    <div className="px-4 py-3.5 border-b border-slate-150 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/70 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <div className="w-7 h-7 rounded-lg bg-orange-600/10 text-orange-600 dark:text-orange-400 flex items-center justify-center font-bold">
                                <Bell className="w-4 h-4" />
                            </div>
                            <div>
                                <div className="flex items-center gap-2">
                                    <h3 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                                        Thông Báo Hoạt Động
                                    </h3>
                                    {unreadCount > 0 && (
                                        <span className="text-[10px] bg-red-500/10 text-red-600 dark:text-red-400 font-bold px-2 py-0.5 rounded-full border border-red-500/20">
                                            {unreadCount} mới
                                        </span>
                                    )}
                                </div>
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">
                                    Cập nhật từng hoạt động cho nhân viên liên quan
                                </span>
                            </div>
                        </div>

                        {/* Top Actions */}
                        <div className="flex items-center gap-1">
                            {unreadCount > 0 && (
                                <button
                                    onClick={() => markAllAsRead()}
                                    className="p-1.5 text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-200/60 dark:hover:bg-slate-800 rounded-lg text-xs font-medium flex items-center gap-1 transition-colors cursor-pointer"
                                    title="Đánh dấu tất cả đã đọc"
                                >
                                    <CheckCheck className="w-3.5 h-3.5" />
                                    <span className="hidden sm:inline text-[11px]">Đọc hết</span>
                                </button>
                            )}
                            <button
                                onClick={() => setIsExpanded((prev) => !prev)}
                                className="hidden sm:flex p-1.5 text-slate-500 hover:text-orange-600 dark:hover:text-orange-400 hover:bg-slate-200/60 dark:hover:bg-slate-800 rounded-lg text-xs font-medium items-center gap-1 transition-colors cursor-pointer"
                                title={isExpanded ? "Thu gọn khung thông báo" : "Mở rộng khung thông báo"}
                            >
                                {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                                <span className="text-[11px]">{isExpanded ? "Thu gọn" : "Mở rộng"}</span>
                            </button>
                            {filteredNotifications.length > 0 && (
                                <button
                                    onClick={clearAllNotifications}
                                    className="p-1.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-200/60 dark:hover:bg-slate-800 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                                    title="Xóa danh sách thông báo này"
                                >
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                            )}
                            <button
                                onClick={() => setIsOpen(false)}
                                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                    </div>

                    {/* Employee Filter Bar */}
                    <div className="px-4 py-2.5 bg-orange-50/50 dark:bg-slate-950/40 border-b border-slate-150 dark:border-slate-800">
                        <div className="flex items-center gap-2 mb-1">
                            <Users className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400 shrink-0" />
                            <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                                Xem thông báo của nhân sự:
                            </span>
                        </div>
                        <select
                            value={selectedEmployeeFilter}
                            onChange={(e) => setSelectedEmployeeFilter(e.target.value)}
                            disabled={!isDirectorOrAdmin && !isDeptManager}
                            className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-200 font-semibold focus:outline-none focus:border-orange-500 shadow-xs disabled:opacity-80"
                        >
                            <option value="MINE">-- 📌 Hoạt động của tôi &amp; Liên quan đến tôi {user?.name ? `(${user.name})` : ""} --</option>
                            {isDirectorOrAdmin && (
                                <option value="all">-- 👥 Tất cả hoạt động toàn công ty ({notifications.length}) --</option>
                            )}
                            {(isDirectorOrAdmin || isDeptManager) &&
                                Array.from(
                                    new Set(
                                        personnelList
                                            .filter((p) =>
                                                isDirectorOrAdmin ||
                                                !userDeptName ||
                                                String(p.department || "").toLowerCase() === userDeptName.toLowerCase()
                                            )
                                            .map((p) => p.department)
                                            .filter(Boolean)
                                    )
                                ).map((dept) => (
                                    <optgroup key={dept} label={dept}>
                                        {personnelList
                                            .filter((p) => p.department === dept)
                                            .map((p) => (
                                                <option key={p.employee_id || p.full_name} value={p.employee_id || p.full_name}>
                                                    {p.full_name} {p.position ? `(${p.position})` : ""}
                                                </option>
                                            ))}
                                    </optgroup>
                                ))}
                        </select>
                    </div>

                    {/* Filter Category Tabs */}
                    <div className="px-3 py-1.5 border-b border-slate-150 dark:border-slate-800 flex items-center gap-1 overflow-x-auto bg-slate-50/70 dark:bg-slate-950/40 text-[11px] font-semibold no-scrollbar">
                        <button
                            onClick={() => setSelectedCategory("all")}
                            className={`px-2.5 py-1 rounded-lg shrink-0 transition-colors cursor-pointer ${
                                selectedCategory === "all"
                                    ? "bg-slate-800 dark:bg-slate-700 text-white font-bold"
                                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                            }`}
                        >
                            Tất cả ({filteredNotifications.length})
                        </button>
                        <button
                            onClick={() => setSelectedCategory("unread")}
                            className={`px-2.5 py-1 rounded-lg shrink-0 transition-colors cursor-pointer flex items-center gap-1 ${
                                selectedCategory === "unread"
                                    ? "bg-red-600 text-white font-bold shadow-xs"
                                    : unreadCount > 0
                                    ? "bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/70 font-bold"
                                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                            }`}
                        >
                            🔴 Chưa đọc ({unreadCount})
                        </button>
                        <button
                            onClick={() => setSelectedCategory("need_approval")}
                            className={`px-2.5 py-1 rounded-lg shrink-0 transition-colors cursor-pointer flex items-center gap-1 ${
                                selectedCategory === "need_approval"
                                    ? "bg-amber-600 text-white font-bold shadow-xs"
                                    : approvalCounts.needApproval > 0
                                    ? "bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800 font-bold"
                                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                            }`}
                            title="Các đề xuất, sổ ELN, cổng Stage-Gate, PR, phiếu QC/NCR cần bạn phê duyệt"
                        >
                            ✍️ Cần duyệt ({approvalCounts.needApproval})
                        </button>
                        <button
                            onClick={() => setSelectedCategory("task")}
                            className={`px-2.5 py-1 rounded-lg shrink-0 transition-colors cursor-pointer flex items-center gap-1 ${
                                selectedCategory === "task"
                                    ? "bg-orange-600 text-white font-bold"
                                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                            }`}
                        >
                            💼 Việc
                        </button>
                        <button
                            onClick={() => setSelectedCategory("plan_daily")}
                            className={`px-2.5 py-1 rounded-lg shrink-0 transition-colors cursor-pointer flex items-center gap-1 ${
                                selectedCategory === "plan_daily"
                                    ? "bg-purple-600 text-white font-bold"
                                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                            }`}
                        >
                            📅 Kế hoạch
                        </button>
                        <button
                            onClick={() => setSelectedCategory("meetings")}
                            className={`px-2.5 py-1 rounded-lg shrink-0 transition-colors cursor-pointer flex items-center gap-1 ${
                                selectedCategory === "meetings"
                                    ? "bg-rose-600 text-white font-bold shadow-xs"
                                    : displayedUpcomingMeetings.length > 0
                                    ? "bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70 font-bold"
                                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                            }`}
                            title="Danh sách các lịch họp sắp tới (chưa diễn ra)"
                        >
                            🎥 Lịch họp ({displayedUpcomingMeetings.length})
                        </button>
                    </div>

                    {/* Notification Items List OR Upcoming Meetings List */}
                    <div
                        className={`overflow-y-auto ${
                            isExpanded ? "max-h-[75vh]" : "max-h-[65vh] sm:max-h-[520px]"
                        } divide-y divide-slate-150 dark:divide-slate-800/60 p-2 space-y-1.5`}
                    >
                        {selectedCategory === "meetings" ? (
                            <div className="space-y-2 p-1">
                                {isDirectorOrAdmin && selectedEmployeeFilter === "MINE" && (
                                    <div className="flex items-center justify-between gap-2 pb-1">
                                        <div className="inline-flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold">
                                            <button
                                                type="button"
                                                onClick={() => setMeetingScope("FILTERED")}
                                                className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                                                    meetingScope === "FILTERED"
                                                        ? "bg-rose-600 text-white shadow-2xs"
                                                        : "text-slate-600 dark:text-slate-300 hover:text-slate-900"
                                                }`}
                                            >
                                                Lịch họp của tôi ({filteredUpcomingMeetings.length})
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setMeetingScope("COMPANY")}
                                                className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                                                    meetingScope === "COMPANY"
                                                        ? "bg-rose-600 text-white shadow-2xs"
                                                        : "text-slate-600 dark:text-slate-300 hover:text-slate-900"
                                                }`}
                                            >
                                                Toàn công ty ({allUpcomingMeetings.length})
                                            </button>
                                        </div>
                                        {loadingMeetings && (
                                            <span className="text-[10px] text-slate-400">Đang đồng bộ...</span>
                                        )}
                                    </div>
                                )}

                                {loadingMeetings && displayedUpcomingMeetings.length === 0 ? (
                                    <div className="py-10 text-center text-xs text-slate-400">
                                        Đang tải danh sách lịch họp sắp tới...
                                    </div>
                                ) : displayedUpcomingMeetings.length === 0 ? (
                                    <div className="py-10 text-center px-4">
                                        <div className="w-10 h-10 mx-auto rounded-full bg-rose-50 dark:bg-rose-950/50 flex items-center justify-center text-rose-500 mb-2">
                                            <Video className="w-5 h-5" />
                                        </div>
                                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                                            Không có lịch họp nào sắp diễn ra
                                        </p>
                                        <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                                            Tất cả các cuộc họp chưa diễn ra sẽ tự động hiển thị theo thứ tự thời gian gần nhất tại đây.
                                        </p>
                                    </div>
                                ) : (
                                    displayedUpcomingMeetings.map((mtg) => (
                                        <div
                                            key={mtg.id}
                                            onClick={() => handleOpenMeetingInPlanner(mtg)}
                                            className={`p-3 rounded-xl border transition-all cursor-pointer space-y-1.5 ${
                                                mtg.isToday
                                                    ? "bg-rose-50/70 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 border-l-[5px] border-l-rose-600 hover:bg-rose-50"
                                                    : "bg-white dark:bg-slate-900/70 border-slate-200 dark:border-slate-800 border-l-[5px] border-l-indigo-500 hover:bg-slate-50 dark:hover:bg-slate-800/70"
                                            }`}
                                        >
                                            <div className="flex items-center justify-between gap-2 flex-wrap">
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                    <span className="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300 font-mono font-extrabold text-[10px]">
                                                        📅 {mtg.day} ({mtg.date.slice(8, 10)}/{mtg.date.slice(5, 7)}) • ⏰ {mtg.time}
                                                    </span>
                                                    <span
                                                        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold ${
                                                            mtg.isToday
                                                                ? "bg-rose-600 text-white"
                                                                : "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300"
                                                        }`}
                                                    >
                                                        {mtg.countdownLabel}
                                                    </span>
                                                </div>
                                                {mtg.category && (
                                                    <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                                                        {mtg.category}
                                                    </span>
                                                )}
                                            </div>

                                            <div className="text-xs font-extrabold text-slate-900 dark:text-white leading-snug">
                                                {mtg.title}
                                            </div>

                                            {mtg.meetingAgenda && (
                                                <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2">
                                                    📝 {mtg.meetingAgenda}
                                                </p>
                                            )}

                                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                                                <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
                                                    <span className="inline-flex items-center gap-1 font-semibold">
                                                        <MapPin className="w-3 h-3 text-rose-500 shrink-0" />
                                                        {mtg.location || "Phòng họp"}
                                                    </span>
                                                    {mtg.meetingLink && (
                                                        <a
                                                            href={
                                                                mtg.meetingLink.startsWith("http")
                                                                    ? mtg.meetingLink
                                                                    : `https://${mtg.meetingLink}`
                                                            }
                                                            target="_blank"
                                                            rel="noreferrer"
                                                            onClick={(e) => e.stopPropagation()}
                                                            className="inline-flex items-center gap-1 font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                                                        >
                                                            <ExternalLink className="w-3 h-3" />
                                                            Link họp online
                                                        </a>
                                                    )}
                                                </div>
                                                <span className="inline-flex items-center gap-0.5 font-bold text-sky-700 dark:text-sky-400">
                                                    Đi tới lịch họp <ArrowUpRight className="w-3 h-3" />
                                                </span>
                                            </div>

                                            {mtg.attendees.length > 0 && (
                                                <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                                                    <span className="text-[10px] font-semibold text-slate-500">
                                                        👥 Thành viên ({mtg.attendees.length}):
                                                    </span>
                                                    {mtg.attendees.slice(0, 6).map((att, idx) => (
                                                        <span
                                                            key={att}
                                                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                                                idx === 0
                                                                    ? "bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300"
                                                                    : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                                                            }`}
                                                        >
                                                            {att}
                                                        </span>
                                                    ))}
                                                    {mtg.attendees.length > 6 && (
                                                        <span className="text-[10px] font-semibold text-slate-400">
                                                            +{mtg.attendees.length - 6} khác
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    ))
                                )}
                            </div>
                        ) : displayList.length === 0 ? (
                            <div className="py-10 text-center px-4">
                                <div className="w-10 h-10 mx-auto rounded-full bg-slate-150 dark:bg-slate-800 flex items-center justify-center text-slate-400 mb-2">
                                    <Bell className="w-5 h-5" />
                                </div>
                                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                                    Không có thông báo hoạt động nào
                                </p>
                                <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                                    Các hoạt động giao việc, tiến độ, xuất kho, kế hoạch sẽ tự động thông báo tại đây.
                                </p>
                            </div>
                        ) : (
                            displayList.map((item) => {
                                const isItemUnread = !(item.readBy || []).some(r => activeReaderTokens.includes(r));
                                const approvalInfo = classifyApprovalInfo(item);
                                const isPendingAppr = approvalInfo.isPendingApproval;
                                const isNeedMyAppr = approvalInfo.isNeedMyApproval;
                                const fullTooltip = [
                                    item.title,
                                    item.message,
                                    item.sender?.name ? `Người thực hiện: ${item.sender.name}` : "",
                                    item.targetEmployeeNames?.length ? `Liên quan: ${item.targetEmployeeNames.join(", ")}` : ""
                                ].filter(Boolean).join("\n");

                                const cardStyleClass = isNeedMyAppr && isItemUnread
                                    ? "bg-gradient-to-r from-amber-50 via-orange-50/90 to-amber-50/50 dark:from-amber-950/60 dark:via-slate-800/95 dark:to-slate-900 hover:from-amber-100/90 hover:to-orange-50 border-2 border-amber-400 dark:border-amber-500/80 border-l-[6px] border-l-rose-600 shadow-md ring-1 ring-amber-400/30"
                                    : isNeedMyAppr
                                    ? "bg-amber-50/60 dark:bg-amber-950/30 hover:bg-amber-100/60 dark:hover:bg-slate-800 border border-amber-300 dark:border-amber-700/80 border-l-[6px] border-l-amber-500 shadow-xs"
                                    : isItemUnread
                                    ? "bg-sky-50/90 dark:bg-slate-800/95 hover:bg-sky-100/80 dark:hover:bg-slate-800 border-2 border-sky-300 dark:border-sky-500/50 border-l-[6px] border-l-sky-600 shadow-sm"
                                    : "bg-slate-50/50 dark:bg-slate-900/30 hover:bg-slate-100/80 dark:hover:bg-slate-800/60 border border-slate-200/60 dark:border-slate-800/60 opacity-70 hover:opacity-100";

                                return (
                                    <div
                                        key={item.id}
                                        onClick={() => handleItemClick(item)}
                                        title={fullTooltip}
                                        className={`group p-3.5 rounded-xl transition-all cursor-pointer flex items-start gap-3 ${cardStyleClass}`}
                                    >
                                        {/* Category Icon */}
                                        <div className="shrink-0 mt-0.5 relative">
                                            <div
                                                className={`w-8 h-8 rounded-lg flex items-center justify-center shadow-xs border ${
                                                    isNeedMyAppr
                                                        ? "bg-amber-100 dark:bg-amber-900/70 border-amber-300 dark:border-amber-700"
                                                        : isItemUnread
                                                        ? "bg-sky-100 dark:bg-sky-900/70 border-sky-300 dark:border-sky-700"
                                                        : "bg-slate-100 dark:bg-slate-800 border-slate-200/80 dark:border-slate-700"
                                                }`}
                                            >
                                                {getCategoryIcon(item.category)}
                                            </div>
                                            {isItemUnread && (
                                                <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-rose-600 ring-2 ring-white dark:ring-slate-900 animate-pulse" />
                                            )}
                                        </div>

                                        {/* Content */}
                                        <div className="flex-1 min-w-0">
                                            {/* Status Pills Row for Unread & Pending Approval */}
                                            {(isItemUnread || isPendingAppr || approvalInfo.isApprovedResult || approvalInfo.isRejectedOrReturned) && (
                                                <div className="flex flex-wrap items-center gap-1.5 mb-1">
                                                    {isItemUnread ? (
                                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-600 text-white text-[9px] font-extrabold uppercase tracking-wider shadow-2xs">
                                                            ● Chưa đọc
                                                        </span>
                                                    ) : (
                                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-[9px] font-semibold">
                                                            ✓ Đã xem
                                                        </span>
                                                    )}
                                                    {isPendingAppr && (
                                                        <span
                                                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[9px] font-extrabold uppercase tracking-wider shadow-2xs ${
                                                                isNeedMyAppr
                                                                    ? "bg-amber-500 text-slate-950 ring-1 ring-amber-600/40"
                                                                    : "bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                                                            }`}
                                                        >
                                                            {approvalInfo.badgeLabel}
                                                        </span>
                                                    )}
                                                    {!isPendingAppr && approvalInfo.isApprovedResult && (
                                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 text-[9px] font-bold">
                                                            ✅ Đã duyệt
                                                        </span>
                                                    )}
                                                    {!isPendingAppr && approvalInfo.isRejectedOrReturned && (
                                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-800 text-[9px] font-bold">
                                                            ↩ Cần bổ sung / Trả lại
                                                        </span>
                                                    )}
                                                </div>
                                            )}

                                            <div className="flex items-start justify-between gap-2 mb-1">
                                                <h4
                                                    className={`text-xs break-words leading-snug ${
                                                        isItemUnread || isNeedMyAppr
                                                            ? "font-extrabold text-slate-950 dark:text-white"
                                                            : "font-semibold text-slate-700 dark:text-slate-300"
                                                    }`}
                                                >
                                                    {item.title}
                                                </h4>
                                                <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                                                    <span className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-0.5 font-medium">
                                                        <Clock className="w-2.5 h-2.5" />
                                                        {formatRelativeTime(item.createdAt)}
                                                    </span>
                                                </div>
                                            </div>

                                            <p
                                                className={`text-xs whitespace-pre-line break-words leading-relaxed mb-2.5 ${
                                                    isItemUnread || isNeedMyAppr
                                                        ? "text-slate-800 dark:text-slate-100 font-medium"
                                                        : "text-slate-600 dark:text-slate-400 font-normal"
                                                }`}
                                            >
                                                {item.message}
                                            </p>

                                            {/* Metadata Tags */}
                                            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                                {item.sender && (
                                                    <span className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-2 py-0.5 rounded-md font-medium border border-slate-200 dark:border-slate-700">
                                                        👤 {item.sender.name}
                                                    </span>
                                                )}
                                                {item.targetEmployeeNames && item.targetEmployeeNames.length > 0 && (
                                                    <span className="bg-orange-100/80 dark:bg-orange-950/60 text-orange-800 dark:text-orange-300 px-2 py-0.5 rounded-md font-medium border border-orange-200 dark:border-orange-800/60">
                                                        🎯 {item.targetEmployeeNames.join(", ")}
                                                    </span>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        handleItemClick(item);
                                                    }}
                                                    className={`ml-auto font-bold flex items-center gap-0.5 cursor-pointer px-2 py-0.5 rounded-md transition-colors ${
                                                        isNeedMyAppr
                                                            ? "bg-amber-600 hover:bg-amber-700 text-white shadow-2xs"
                                                            : isItemUnread
                                                            ? "bg-sky-600 hover:bg-sky-700 text-white shadow-2xs"
                                                            : "text-orange-600 dark:text-orange-400 hover:underline"
                                                    }`}
                                                >
                                                    {isNeedMyAppr ? "Mở duyệt ngay" : "Đi tới xem"} <ArrowUpRight className="w-3 h-3" />
                                                </button>
                                            </div>
                                        </div>

                                        {/* Action buttons on item */}
                                        <div className="shrink-0 flex flex-col items-center gap-1">
                                            <button
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    deleteNotification(item.id);
                                                }}
                                                className="p-1 text-slate-400 hover:text-rose-600 dark:text-slate-500 dark:hover:text-rose-400 rounded-md transition-colors cursor-pointer"
                                                title="Xóa thông báo"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>

                    {/* Footer */}
                    <div className="px-4 py-2 border-t border-slate-150 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex items-center justify-between text-[10px] text-slate-600 dark:text-slate-400">
                        <span>Đang xem: <strong className="text-slate-900 dark:text-slate-200">{selectedStaffName}</strong></span>
                        <div className="flex items-center gap-2">
                            <span className="font-medium">{filteredNotifications.length} hoạt động</span>
                            <button
                                onClick={() => {
                                    navigateTo("settings", "notifications");
                                    setIsOpen(false);
                                }}
                                className="px-2 py-0.5 rounded-md bg-orange-100 hover:bg-orange-200 dark:bg-orange-950/60 dark:hover:bg-orange-900 text-orange-700 dark:text-orange-300 font-bold transition-colors flex items-center gap-1 cursor-pointer"
                                title="Mở ma trận cài đặt thông báo"
                            >
                                <Settings className="w-3 h-3" /> Cài đặt ma trận
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
