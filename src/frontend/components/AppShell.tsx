"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  Briefcase,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Code2,
  Cpu,
  Factory,
  FileSpreadsheet,
  FlaskConical,
  LayoutDashboard,
  ListTodo,
  LogOut,
  Maximize2,
  Menu,
  MessageSquare,
  Microscope,
  Minimize2,
  Moon,
  Package,
  PackageCheck,
  PanelLeftClose,
  PanelLeftOpen,
  Scale,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  Sun,
  Warehouse,
  X,
  HeartHandshake,
} from "lucide-react";
import { useTheme } from "@/frontend/contexts/ThemeContext";
import { useAuth } from "@/frontend/contexts/AuthContext";
import { hasAny, useFactoryMe } from "@/frontend/factory/api";
import { NotificationDropdown } from "./NotificationDropdown";
import { AccountSecurityModal } from "./AccountSecurityModal";
import { DepartmentWorkTasksBar } from "./DepartmentWorkTasksBar";
import type { MainTab } from "./Navbar";

interface NavItemDef {
  tab: MainTab;
  label: string;
  shortLabel?: string;
  group: "workspace" | "business" | "orders" | "technical" | "legal" | "comms" | "settings";
  icon: React.ElementType;
  show: boolean;
  keywords?: string;
}

const TAB_DEPT_TASK_MAP: Partial<Record<MainTab, { deptCode: string; deptLabel: string }>> = {
  sales: { deptCode: "Kinh Doanh", deptLabel: "Khối Kinh Doanh" },
  warehouse: { deptCode: "Kho & Vận Hành", deptLabel: "Kho Kinh Doanh & Vận Hành" },
  application: { deptCode: "Application", deptLabel: "Application (Hỗ Trợ Kỹ Thuật & CSKT)" },
  procurement: { deptCode: "Cung Ứng", deptLabel: "Cung Ứng Kinh Doanh" },
  legal: { deptCode: "Pháp Chế", deptLabel: "Pháp Chế & Tuân Thủ" },
  "factory-it": { deptCode: "Phòng IT", deptLabel: "Phòng IT (Phát Triển Phần Mềm)" },
  "factory-orders": { deptCode: "Đơn Nội Bộ", deptLabel: "Điều Phối Đơn Nội Bộ" },
  "factory-purchase": { deptCode: "Cung Ứng Kỹ Thuật", deptLabel: "Cung Ứng Kỹ Thuật (NVL)" },
  "factory-warehouse": { deptCode: "Kho Nhà Máy", deptLabel: "Kho Nhà Máy" },
  "factory-kit": { deptCode: "Sản Xuất Kit", deptLabel: "Sản xuất Kit" },
  "factory-oligo": { deptCode: "Tổng Hợp Oligo", deptLabel: "Tổng hợp Oligo" },
  "factory-rd": { deptCode: "Nghiên Cứu R&D", deptLabel: "Nghiên cứu R&D" },
  "factory-device": { deptCode: "Kỹ Thuật – Thiết Bị", deptLabel: "Kỹ thuật – Thiết bị" },
  "factory-qa": { deptCode: "QA/QC", deptLabel: "QA/QC" },
};

const GROUP_META: Record<
  NavItemDef["group"],
  { title: string; railLabel: string; subtitle: string; icon: React.ElementType }
> = {
  workspace: { title: "Điều Hành", railLabel: "Điều hành", subtitle: "Việc & Lịch phối hợp", icon: LayoutDashboard },
  business: { title: "Khối Kinh Doanh", railLabel: "Khối KD", subtitle: "Bán hàng, Kho KD & App", icon: Briefcase },
  orders: { title: "Đơn Nội Bộ", railLabel: "Đơn NB", subtitle: "KD ↔ Nhà Máy", icon: ClipboardList },
  technical: { title: "Khối Kỹ Thuật", railLabel: "Khối KT", subtitle: "R&D, Sản xuất & Kho NM", icon: FlaskConical },
  legal: { title: "Pháp Chế", railLabel: "Pháp chế", subtitle: "Hợp đồng & Tuân thủ", icon: Scale },
  comms: { title: "Trao Đổi", railLabel: "Trao đổi", subtitle: "Chat nội bộ & Zalo OA", icon: MessageSquare },
  settings: { title: "Cấu Hình", railLabel: "Cấu hình", subtitle: "Nhân sự & Phân quyền", icon: Settings },
};

interface AppShellProps {
  activeTab: MainTab;
  setActiveTab: (tab: MainTab) => void;
  currentUser?: any;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  activeTab,
  setActiveTab,
  currentUser,
  children,
}) => {
  const { theme, toggleTheme } = useTheme();
  const { user, logout, can } = useAuth();
  const activeUser = user || currentUser;
  const factoryMe = useFactoryMe(Boolean(user));

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return localStorage.getItem("abt_v2_sidebar_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isSecurityOpen, setIsSecurityOpen] = useState(false);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [isCmdOpen, setIsCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [isTasksDrawerOpen, setIsTasksDrawerOpen] = useState(false);
  const [isTasksDrawerFullscreen, setIsTasksDrawerFullscreen] = useState(false);
  const [deptOpenTaskCount, setDeptOpenTaskCount] = useState<number | null>(null);
  const [chatUnreadCount, setChatUnreadCount] = useState(0);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [railFlyout, setRailFlyout] = useState<{ group: NavItemDef["group"]; top: number } | null>(null);
  const [isDeptSwitcherOpen, setIsDeptSwitcherOpen] = useState(false);
  const cmdInputRef = useRef<HTMLInputElement | null>(null);

  const toggleGroupExpand = (g: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [g]: !prev[g] }));
  };

  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("abt_v2_sidebar_collapsed", next ? "1" : "0");
      } catch {}
      return next;
    });
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onUnread = (e: Event) => {
      const cnt = Number((e as CustomEvent)?.detail?.count) || 0;
      setChatUnreadCount(cnt);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsCmdOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setIsCmdOpen(false);
        setIsTasksDrawerOpen(false);
        setIsUserMenuOpen(false);
        setRailFlyout(null);
        setIsDeptSwitcherOpen(false);
      }
    };
    window.addEventListener("tbr-chat-unread-updated", onUnread);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("tbr-chat-unread-updated", onUnread);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (isCmdOpen) {
      setCmdQuery("");
      setTimeout(() => cmdInputRef.current?.focus(), 20);
    }
  }, [isCmdOpen]);

  // Reset open task badge when switching to another department tab
  useEffect(() => {
    setDeptOpenTaskCount(null);
  }, [activeTab]);

  const canFactoryWarehouse = hasAny(factoryMe.data, ["inv", "master"]);
  const canFactorySettings = Boolean(factoryMe.data?.permissions.length);
  const canFactoryIt = hasAny(factoryMe.data, ["it"]);
  const canFactoryRd = hasAny(factoryMe.data, ["rd", "work.plan"]);
  const canFactoryKit = hasAny(factoryMe.data, ["kit"]);
  const canFactoryOligo = hasAny(factoryMe.data, ["oligo"]);
  const canFactoryDevice = hasAny(factoryMe.data, ["device"]);
  const canFactoryQa = hasAny(factoryMe.data, ["qms.qc.view"]);
  const canFactoryAnalytics = hasAny(factoryMe.data, ["analytics.view", "qms.qc.view"]);
  const canFactoryOrders = hasAny(factoryMe.data, ["intake"]);
  const canFactoryPurchase = hasAny(factoryMe.data, ["purchase"]);
  const canInternalOrders = can("sales.view") || canFactoryOrders;

  const allNavItems: NavItemDef[] = useMemo(
    () => [
      {
        tab: "workspace",
        label: "Điều Hành & Công Việc",
        shortLabel: "Điều Hành",
        group: "workspace",
        icon: LayoutDashboard,
        show: true,
        keywords: "bang viec lich tuan quy trinh phoi hop phe duyet workspace",
      },
      // Khối Kinh Doanh
      {
        tab: "sales",
        label: "Kinh Doanh (Sales)",
        shortLabel: "Kinh Doanh",
        group: "business",
        icon: Briefcase,
        show: can("sales.view") || can("catalog.view"),
        keywords: "don hang bao gia khach hang cong no so sales",
      },
      {
        tab: "warehouse",
        label: "Kho Kinh Doanh",
        shortLabel: "Kho KD",
        group: "business",
        icon: Package,
        show: can("warehouse.view"),
        keywords: "ton kho nhap xuat phieu giao kho thuong mai",
      },
      {
        tab: "application",
        label: "Application (CSKT)",
        shortLabel: "Application",
        group: "business",
        icon: FlaskConical,
        show: can("application.view"),
        keywords: "demo ho tro ky thuat app ung dung",
      },
      {
        tab: "customer-care",
        label: "Chăm Sóc KH & Sự Cố",
        shortLabel: "Chăm Sóc KH",
        group: "business",
        icon: HeartHandshake,
        show: can("care.view"),
        keywords: "cham soc khach hang cskh khieu nai su co incident capa",
      },
      {
        tab: "procurement",
        label: "Cung Ứng Kinh Doanh",
        shortLabel: "Cung Ứng KD",
        group: "business",
        icon: ShoppingCart,
        show: can("procurement.view"),
        keywords: "mua hang pr po nha cung cap thuong mai",
      },
      {
        tab: "factory-it",
        label: "Phòng IT",
        shortLabel: "Phòng IT",
        group: "business",
        icon: Code2,
        show: canFactoryIt,
        keywords: "phan mem it he thong",
      },
      // Đơn Nội Bộ
      {
        tab: "factory-orders",
        label: "Đơn Nội Bộ & Giao Hàng",
        shortLabel: "Đơn Nội Bộ",
        group: "orders",
        icon: ClipboardList,
        show: canInternalOrders,
        keywords: "don noi bo phieu giao hang forecast kd nha may",
      },
      // Khối Kỹ Thuật
      {
        tab: "factory-rd",
        label: "Nghiên Cứu R&D",
        shortLabel: "R&D",
        group: "technical",
        icon: Microscope,
        show: canFactoryRd,
        keywords: "nghien cuu eln de tai du an chuyen giao rd",
      },
      {
        tab: "factory-kit",
        label: "Sản Xuất Kit",
        shortLabel: "Sản Xuất Kit",
        group: "technical",
        icon: Factory,
        show: canFactoryKit,
        keywords: "san xuat kit lenh sx ebr bom routing coa",
      },
      {
        tab: "factory-oligo",
        label: "Tổng Hợp Oligo",
        shortLabel: "Oligo",
        group: "technical",
        icon: FlaskConical,
        show: canFactoryOligo,
        keywords: "oligo primer probe trinh tu me tong hop hplc opc",
      },
      {
        tab: "factory-device",
        label: "Kỹ Thuật – Thiết Bị",
        shortLabel: "Thiết Bị",
        group: "technical",
        icon: Cpu,
        show: canFactoryDevice,
        keywords: "thiet bi lap rap dhr bao hanh rma device",
      },
      {
        tab: "factory-qa",
        label: "QA / QC",
        shortLabel: "QA/QC",
        group: "technical",
        icon: ShieldCheck,
        show: canFactoryQa,
        keywords: "kiem nghiem iqc ipqc fqc ncr capa chat luong qa qc",
      },
      {
        tab: "factory-purchase",
        label: "Cung Ứng NVL",
        shortLabel: "Cung Ứng NVL",
        group: "technical",
        icon: ShoppingCart,
        show: canFactoryPurchase,
        keywords: "cung ung nvl pr po mua vat tu hoa chat radar mrp",
      },
      {
        tab: "factory-warehouse",
        label: "Kho Nhà Máy",
        shortLabel: "Kho NM",
        group: "technical",
        icon: Warehouse,
        show: canFactoryWarehouse,
        keywords: "kho nha may kho tong kho kit kho rd lo nhap xuat",
      },
      {
        tab: "factory-analytics",
        label: "Báo Cáo Nhà Máy",
        shortLabel: "Báo Cáo",
        group: "technical",
        icon: BarChart3,
        show: canFactoryAnalytics,
        keywords: "thong ke bao cao analytics",
      },
      {
        tab: "factory-import",
        label: "Nhập Liệu Excel",
        shortLabel: "Nhập Excel",
        group: "technical",
        icon: FileSpreadsheet,
        show: canFactorySettings,
        keywords: "excel import nhap lieu bieu mau thiet bi ton kho",
      },
      // Pháp Chế
      {
        tab: "legal",
        label: "Pháp Chế & Hợp Đồng",
        shortLabel: "Pháp Chế",
        group: "legal",
        icon: Scale,
        show: can("legal.view"),
        keywords: "phap che hop dong ho so thau",
      },
      // Trao đổi
      {
        tab: "chat",
        label: "Chat Nội Bộ",
        shortLabel: "Chat",
        group: "comms",
        icon: MessageSquare,
        show: can("chat.view"),
        keywords: "tin nhan trao doi nhom chat",
      },
      {
        tab: "zalo",
        label: "Zalo OA",
        shortLabel: "Zalo OA",
        group: "comms",
        icon: Smartphone,
        show: can("zalo.view"),
        keywords: "zalo oa tin nhan khach hang",
      },
      // Cấu Hình
      {
        tab: "settings",
        label: "Cấu Hình Chung",
        shortLabel: "Cấu Hình",
        group: "settings",
        icon: Settings,
        show: can("settings.view"),
        keywords: "cai dat nhan su tai khoan phong ban quyen audit",
      },
      {
        tab: "factory-settings",
        label: "Phân Quyền Nhà Máy",
        shortLabel: "Quyền NM",
        group: "settings",
        icon: ShieldCheck,
        show: canFactorySettings,
        keywords: "phan quyen vai tro uy quyen factory settings",
      },
    ],
    [
      can,
      canFactoryIt,
      canInternalOrders,
      canFactoryRd,
      canFactoryKit,
      canFactoryOligo,
      canFactoryDevice,
      canFactoryQa,
      canFactoryAnalytics,
      canFactoryPurchase,
      canFactoryWarehouse,
      canFactorySettings,
    ]
  );

  const visibleItems = useMemo(() => allNavItems.filter((i) => i.show), [allNavItems]);

  const activeItem =
    visibleItems.find((i) => i.tab === activeTab) ??
    allNavItems.find((i) => i.tab === activeTab) ??
    visibleItems[0];
  const activeGroup = activeItem?.group ?? "workspace";
  const activeGroupMeta = GROUP_META[activeGroup];

  const groupItems = useMemo(() => {
    const map: Record<NavItemDef["group"], NavItemDef[]> = {
      workspace: [],
      business: [],
      orders: [],
      technical: [],
      legal: [],
      comms: [],
      settings: [],
    };
    for (const item of visibleItems) {
      map[item.group].push(item);
    }
    return map;
  }, [visibleItems]);

  const railGroups: NavItemDef["group"][] = (
    ["workspace", "business", "orders", "technical", "legal", "comms", "settings"] as const
  ).filter((g) => groupItems[g].length > 0);

  const deptTaskConfig = TAB_DEPT_TASK_MAP[activeTab] ?? null;

  const cmdMatches = useMemo(() => {
    const q = cmdQuery.trim().toLowerCase();
    if (!q) return visibleItems;
    return visibleItems.filter(
      (i) =>
        i.label.toLowerCase().includes(q) ||
        (i.shortLabel && i.shortLabel.toLowerCase().includes(q)) ||
        (i.keywords && i.keywords.toLowerCase().includes(q)) ||
        GROUP_META[i.group].title.toLowerCase().includes(q)
    );
  }, [cmdQuery, visibleItems]);

  const navigateTo = (tab: MainTab, e?: React.MouseEvent) => {
    if (e && (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0)) return;
    if (e) e.preventDefault();
    setActiveTab(tab);
    setIsMobileDrawerOpen(false);
    setIsCmdOpen(false);
    setRailFlyout(null);
    setIsDeptSwitcherOpen(false);
  };

  const userInitials = activeUser?.name
    ? String(activeUser.name).trim().slice(0, 2).toUpperCase()
    : activeUser?.full_name
      ? String(activeUser.full_name).trim().slice(0, 2).toUpperCase()
      : "AB";

  return (
    <div className="abt-v2-shell min-h-screen flex w-full bg-slate-50 dark:bg-slate-950 transition-colors duration-200">
      {/* 1. LEFT APP RAIL (68px with icon + label — Base.vn / Lark pattern) */}
      <aside
        aria-label="Thanh phân hệ chính"
        className="abt-v2-rail hidden md:flex flex-col items-center w-[68px] shrink-0 sticky top-0 h-screen py-2.5 gap-1 z-30 select-none"
      >
        <a
          href="/?tab=workspace"
          onClick={(e) => navigateTo("workspace", e)}
          title="ABT Portal — Trang chủ Điều Hành"
          className="w-9 h-9 rounded-xl bg-white dark:bg-slate-800 flex items-center justify-center shadow-xs ring-1 ring-slate-200 dark:ring-slate-700 overflow-hidden mb-1 shrink-0"
        >
          <img src="/icon.png" alt="ABT" className="w-7 h-7 object-contain" />
        </a>

        <div className="w-8 h-px bg-slate-200 dark:bg-slate-800 my-1" />

        <nav className="flex flex-col items-center gap-1 flex-1 w-full px-1 overflow-y-auto no-scrollbar">
          {railGroups.map((g) => {
            const meta = GROUP_META[g];
            const Icon = meta.icon;
            const itemsInGroup = groupItems[g];
            const firstTab = itemsInGroup[0]?.tab ?? "workspace";
            const isActive = activeGroup === g;
            const isFlyoutOpen = railFlyout?.group === g;
            const hasMultiple = itemsInGroup.length > 1;
            const showUnread = g === "comms" && chatUnreadCount > 0;
            return (
              <a
                key={g}
                href={`/?tab=${isActive ? activeTab : firstTab}`}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  setCollapsedGroups((prev) => ({ ...prev, [g]: false }));
                  if (hasMultiple && sidebarCollapsed) {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const clampedTop = Math.max(52, Math.min(rect.top, window.innerHeight - 320));
                    setRailFlyout((prev) => (prev?.group === g ? null : { group: g, top: clampedTop }));
                  } else {
                    setRailFlyout(null);
                    navigateTo(isActive ? activeTab : firstTab);
                  }
                }}
                title={hasMultiple ? `${meta.title} (${itemsInGroup.length} phân hệ)` : meta.title}
                aria-current={isActive ? "page" : undefined}
                aria-expanded={hasMultiple && sidebarCollapsed ? isFlyoutOpen : undefined}
                className={`abt-v2-rail-btn relative w-full py-1.5 px-1 rounded-xl flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer shrink-0 ${
                  isActive ? "is-active" : isFlyoutOpen ? "is-open" : ""
                }`}
              >
                <Icon className="w-[17px] h-[17px] shrink-0" />
                <span className="text-[10px] font-semibold leading-tight text-center truncate w-full">
                  {meta.railLabel}
                </span>
                {showUnread && (
                  <span className="abt-v2-badge-count absolute top-0.5 right-1 min-w-[15px] h-[15px] px-1 rounded-full text-[9px] font-bold flex items-center justify-center">
                    {chatUnreadCount > 99 ? "99+" : chatUnreadCount}
                  </span>
                )}
              </a>
            );
          })}
        </nav>

        <div className="flex flex-col items-center gap-1 pt-2 border-t border-slate-200 dark:border-slate-800 w-full px-1">
          <button
            type="button"
            onClick={() => setIsCmdOpen(true)}
            title="Tìm nhanh phân hệ (Ctrl + K)"
            className="abt-v2-rail-btn w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer transition-colors"
          >
            <Search className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === "dark" ? "Chuyển sang giao diện Sáng" : "Chuyển sang giao diện Tối"}
            className="abt-v2-rail-btn w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer transition-colors"
          >
            {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </aside>

      {/* 1B. RAIL FLYOUT POPOVER (Chỉ mở khi CLICK vào Khối KD / Khối KT / Trao đổi / Cấu hình khi Sidebar thu gọn) */}
      {sidebarCollapsed && railFlyout && groupItems[railFlyout.group]?.length > 1 && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setRailFlyout(null)} />
          <div
            style={{ top: `${railFlyout.top}px` }}
            className="hidden md:flex flex-col fixed left-[74px] z-40 w-60 max-h-[calc(100vh-64px)] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
          >
            <div className="px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                  {GROUP_META[railFlyout.group].title}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  Chọn phòng ban / phân hệ
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRailFlyout(null);
                  toggleSidebar();
                }}
                title="Ghim mở thanh bên trái"
                className="abt-v2-icon-btn w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer shrink-0"
              >
                <PanelLeftOpen className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="p-2 overflow-y-auto space-y-0.5">
              {groupItems[railFlyout.group].map((item) => {
                const Icon = item.icon;
                const isAct = activeTab === item.tab;
                return (
                  <a
                    key={item.tab}
                    href={`/?tab=${item.tab}`}
                    onClick={(e) => navigateTo(item.tab, e)}
                    className={`abt-v2-nav-item flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                      isAct ? "is-active" : ""
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate flex-1">{item.label}</span>
                  </a>
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* 2. COLLAPSIBLE FULL-TREE LEFT SIDEBAR (236px — hiển thị rõ toàn bộ Khối Kinh Doanh, Khối Kỹ Thuật, Đơn Nội Bộ…) */}
      {!sidebarCollapsed && (
        <aside
          aria-label="Danh mục phòng ban & phân hệ"
          className="abt-v2-sidebar hidden lg:flex flex-col w-[236px] shrink-0 sticky top-0 h-screen z-20 select-none"
        >
          <div className="h-12 px-3.5 flex items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800 shrink-0">
            <div className="min-w-0 leading-tight">
              <div className="text-xs font-extrabold tracking-tight text-slate-900 dark:text-slate-100 truncate">
                ABT PORTAL
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Y Sinh ABT · Kinh Doanh &amp; SX
              </div>
            </div>
            <button
              type="button"
              onClick={toggleSidebar}
              title="Thu gọn thanh bên"
              className="abt-v2-icon-btn w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer shrink-0"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-2.5">
            {railGroups.map((g) => {
              const meta = GROUP_META[g];
              const items = groupItems[g];
              const isSingle = items.length === 1;
              const isExpanded = !collapsedGroups[g];

              if (isSingle) {
                const item = items[0];
                const Icon = item.icon;
                const isAct = activeTab === item.tab;
                return (
                  <a
                    key={g}
                    href={`/?tab=${item.tab}`}
                    onClick={(e) => navigateTo(item.tab, e)}
                    aria-current={isAct ? "page" : undefined}
                    className={`abt-v2-nav-item flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                      isAct ? "is-active" : ""
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate flex-1 font-semibold">{meta.title}</span>
                  </a>
                );
              }

              return (
                <div key={g} className="space-y-0.5 pt-1.5 border-t border-slate-200/70 dark:border-slate-800/70">
                  <button
                    type="button"
                    onClick={() => toggleGroupExpand(g)}
                    className="w-full px-2 py-1 rounded-md flex items-center justify-between gap-1 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <span className="truncate">{meta.title}</span>
                    {isExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-70" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-70" />
                    )}
                  </button>
                  {isExpanded && (
                    <div className="space-y-0.5 pl-0.5">
                      {items.map((item) => {
                        const Icon = item.icon;
                        const isAct = activeTab === item.tab;
                        return (
                          <a
                            key={item.tab}
                            href={`/?tab=${item.tab}`}
                            onClick={(e) => navigateTo(item.tab, e)}
                            aria-current={isAct ? "page" : undefined}
                            className={`abt-v2-nav-item flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                              isAct ? "is-active" : ""
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate flex-1">{item.label}</span>
                            {item.tab === "chat" && chatUnreadCount > 0 && (
                              <span className="abt-v2-badge-count px-1.5 py-0.5 rounded-full text-[10px] font-bold">
                                {chatUnreadCount > 99 ? "99+" : chatUnreadCount}
                              </span>
                            )}
                          </a>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>
      )}

      {/* 3. MAIN WORKSPACE COLUMN */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Slim 48px Topbar (Breadcrumb + Ctrl K + Việc phòng Drawer + Notifications + User) */}
        <header className="abt-v2-topbar sticky top-0 z-30 h-12 px-3 sm:px-5 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={toggleSidebar}
                title="Mở thanh danh mục bên trái"
                className="abt-v2-icon-btn hidden lg:flex w-8 h-8 rounded-lg items-center justify-center cursor-pointer shrink-0"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            )}

            {/* Mobile / narrow viewport menu trigger */}
            <button
              type="button"
              onClick={() => setIsMobileDrawerOpen(true)}
              className="abt-v2-pill-btn lg:hidden h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-semibold cursor-pointer shrink-0"
              title="Mở danh mục Khối Kinh Doanh, Khối Kỹ Thuật và tất cả phân hệ"
            >
              <Menu className="w-4 h-4 shrink-0" />
              <span>Danh mục</span>
            </button>

            <div className="relative flex items-center gap-1.5 min-w-0 text-xs">
              <span className="hidden sm:inline text-slate-400 dark:text-slate-500 font-medium truncate">
                {activeGroupMeta.title}
              </span>
              {activeItem && groupItems[activeGroup].length > 1 ? (
                <>
                  <ChevronRight className="hidden sm:inline w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                  <button
                    type="button"
                    onClick={() => setIsDeptSwitcherOpen((v) => !v)}
                    className="abt-v2-pill-btn h-7 px-2.5 rounded-lg inline-flex items-center gap-1.5 text-xs font-bold cursor-pointer truncate max-w-[230px]"
                    title="Bấm để chuyển nhanh sang phòng ban khác trong cùng khối"
                  >
                    <span className="truncate">{activeItem.label}</span>
                    <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-75" />
                  </button>
                  {isDeptSwitcherOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setIsDeptSwitcherOpen(false)} />
                      <div className="absolute left-0 sm:left-24 top-9 z-50 w-64 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-1.5 space-y-0.5">
                        <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          {activeGroupMeta.title} ({groupItems[activeGroup].length})
                        </div>
                        {groupItems[activeGroup].map((item) => {
                          const Icon = item.icon;
                          const isAct = activeTab === item.tab;
                          return (
                            <a
                              key={item.tab}
                              href={`/?tab=${item.tab}`}
                              onClick={(e) => navigateTo(item.tab, e)}
                              className={`abt-v2-nav-item flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                                isAct ? "is-active" : ""
                              }`}
                            >
                              <Icon className="w-4 h-4 shrink-0" />
                              <span className="truncate flex-1">{item.label}</span>
                            </a>
                          );
                        })}
                      </div>
                    </>
                  )}
                </>
              ) : activeItem && activeItem.label !== activeGroupMeta.title ? (
                <>
                  <ChevronRight className="hidden sm:inline w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                  <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                    {activeItem.label}
                  </span>
                </>
              ) : (
                <span className="sm:hidden font-bold text-slate-900 dark:text-slate-100 truncate">
                  {activeItem?.label}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Quick Command Search trigger */}
            <button
              type="button"
              onClick={() => setIsCmdOpen(true)}
              className="abt-v2-search-trigger hidden md:flex items-center gap-2 h-8 px-2.5 rounded-lg text-xs cursor-pointer transition-colors"
              title="Chuyển nhanh phân hệ (Ctrl + K)"
            >
              <Search className="w-3.5 h-3.5 shrink-0" />
              <span>Chuyển nhanh phân hệ…</span>
              <kbd className="px-1.5 py-0.5 rounded text-[10px] font-mono border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
                Ctrl K
              </kbd>
            </button>

            {/* Unified Department Work Tasks Drawer Button (replaces the permanent 56px horizontal bar!) */}
            {deptTaskConfig && (
              <button
                type="button"
                onClick={() => setIsTasksDrawerOpen(true)}
                className="abt-v2-pill-btn h-8 px-2.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
                title={`Mở bảng Công việc phòng ${deptTaskConfig.deptLabel}`}
              >
                <ListTodo className="w-3.5 h-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                <span className="hidden sm:inline">Việc phòng</span>
                {deptOpenTaskCount !== null && deptOpenTaskCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-sky-100 dark:bg-sky-900/60 text-sky-700 dark:text-sky-300 text-[10px] font-bold">
                    {deptOpenTaskCount}
                  </span>
                )}
              </button>
            )}

            <NotificationDropdown />

            {/* User Profile Dropdown */}
            <div className="relative pl-1 sm:pl-2 border-l border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setIsUserMenuOpen((prev) => !prev)}
                className="flex items-center gap-2 p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-left cursor-pointer"
                title="Tài khoản & Cài đặt cá nhân"
              >
                <div className="w-7 h-7 rounded-full bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300 font-bold flex items-center justify-center text-[11px] border border-sky-200 dark:border-sky-800 shrink-0">
                  {userInitials}
                </div>
                <div className="hidden xl:block text-left text-xs leading-tight max-w-[130px]">
                  <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1">
                    <span className="truncate">
                      {activeUser?.name || activeUser?.full_name || "Cán bộ ABT"}
                    </span>
                    <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
                  </div>
                </div>
              </button>

              {isUserMenuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setIsUserMenuOpen(false)} />
                  <div className="absolute right-0 mt-2 w-72 bg-white dark:bg-slate-900 rounded-xl shadow-xl border border-slate-200 dark:border-slate-800 p-2 z-50 text-xs">
                    <div className="px-3 py-2.5 border-b border-slate-100 dark:border-slate-800 mb-1.5 bg-slate-50 dark:bg-slate-800/50 rounded-lg">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 dark:text-white truncate">
                          {activeUser?.name || activeUser?.full_name || "Người dùng"}
                        </span>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300 font-bold shrink-0">
                          {activeUser?.role || "Thành viên"}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {activeUser?.email || activeUser?.department}
                      </div>
                    </div>
                    <div className="space-y-0.5">
                      {can("settings.view") && (
                        <button
                          type="button"
                          onClick={() => {
                            if (typeof window !== "undefined") {
                              localStorage.setItem("settings_target_subtab", "users");
                              window.dispatchEvent(
                                new CustomEvent("tbr-navigate", {
                                  detail: { tab: "settings", subTab: "users" },
                                })
                              );
                            }
                            setActiveTab("settings");
                            setIsUserMenuOpen(false);
                          }}
                          className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-left font-medium cursor-pointer"
                        >
                          <Settings className="w-4 h-4 text-sky-600" />
                          <span>Quản lý Tài khoản &amp; Phân quyền</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setIsSecurityOpen(true);
                          setIsUserMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-left font-medium cursor-pointer"
                      >
                        <ShieldCheck className="w-4 h-4 text-sky-600" />
                        <span>Bảo mật tài khoản (Mật khẩu, Zalo)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          toggleTheme();
                          setIsUserMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-left font-medium cursor-pointer"
                      >
                        {theme === "dark" ? (
                          <Sun className="w-4 h-4 text-amber-400" />
                        ) : (
                          <Moon className="w-4 h-4 text-slate-500" />
                        )}
                        <span>{theme === "dark" ? "Giao diện Sáng" : "Giao diện Tối"}</span>
                      </button>
                      <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                      <button
                        type="button"
                        onClick={() => {
                          logout();
                          setIsUserMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-left font-semibold cursor-pointer"
                      >
                        <LogOut className="w-4 h-4" />
                        <span>Đăng xuất</span>
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        {/* Main Content Area — significantly more breathing room & vertical space */}
        <main className="flex-1 w-full px-3 sm:px-5 lg:px-6 py-4 pb-24 lg:pb-6 max-w-[1680px] mx-auto">
          {children}
        </main>
      </div>

      {/* MOBILE BOTTOM NAVIGATION BAR (< lg) */}
      <nav
        aria-label="Điều hướng di động"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 px-1.5 py-1 flex items-center justify-around shadow-lg"
      >
        {railGroups.slice(0, 4).map((g) => {
          const meta = GROUP_META[g];
          const Icon = meta.icon;
          const targetTab = groupItems[g][0]?.tab ?? "workspace";
          const isAct = activeGroup === g && !isMobileDrawerOpen;
          return (
            <button
              key={g}
              type="button"
              onClick={() => navigateTo(isAct ? activeTab : targetTab)}
              className={`flex flex-col items-center justify-center py-1 px-2.5 rounded-xl cursor-pointer ${
                isAct
                  ? "text-sky-600 dark:text-sky-400 font-bold"
                  : "text-slate-500 dark:text-slate-400"
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[10px] mt-0.5 truncate max-w-[68px]">
                {g === "business" ? "Khối KD" : g === "technical" ? "Khối KT" : meta.title}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setIsMobileDrawerOpen(true)}
          className="flex flex-col items-center justify-center py-1 px-2.5 rounded-xl text-slate-500 dark:text-slate-400 cursor-pointer"
        >
          <Menu className="w-5 h-5" />
          <span className="text-[10px] mt-0.5">Tất cả</span>
        </button>
      </nav>

      {/* MOBILE LEFT SLIDE-OVER NAVIGATION DRAWER */}
      {isMobileDrawerOpen && (
        <div className="lg:hidden fixed inset-0 z-[70] flex">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
            onClick={() => setIsMobileDrawerOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-white dark:bg-slate-900 h-full shadow-2xl border-r border-slate-200 dark:border-slate-800 flex flex-col z-10">
            <div className="h-12 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <img src="/icon.png" alt="ABT" className="w-6 h-6 object-contain" />
                <span className="text-sm font-extrabold text-slate-900 dark:text-white">ABT PORTAL</span>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileDrawerOpen(false)}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              {railGroups.map((g) => (
                <div key={g} className="space-y-0.5">
                  <div className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {GROUP_META[g].title}
                  </div>
                  {groupItems[g].map((item) => {
                    const Icon = item.icon;
                    const isAct = activeTab === item.tab;
                    return (
                      <a
                        key={item.tab}
                        href={`/?tab=${item.tab}`}
                        onClick={(e) => navigateTo(item.tab, e)}
                        className={`abt-v2-nav-item flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs cursor-pointer ${
                          isAct ? "is-active" : ""
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </a>
                    );
                  })}
                </div>
              ))}
            </div>
          </aside>
        </div>
      )}

      {/* SLIDE-OVER DEPARTMENT WORK TASKS DRAWER */}
      {isTasksDrawerOpen && deptTaskConfig && (
        <div className="fixed inset-0 z-[65] flex justify-end">
          <div
            className="fixed inset-0 bg-slate-950/40 backdrop-blur-[1px]"
            onClick={() => setIsTasksDrawerOpen(false)}
          />
          <aside
            className={`abt-v2-drawer relative w-full bg-white dark:bg-slate-900 h-full shadow-2xl border-l border-slate-200 dark:border-slate-800 flex flex-col z-10 transition-[max-width] duration-150 ${
              isTasksDrawerFullscreen ? "max-w-full border-l-0" : "max-w-[92vw] xl:max-w-[1360px]"
            }`}
          >
            <div className="h-12 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <ListTodo className="w-4 h-4 text-sky-600 shrink-0" />
                <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  Công việc phòng — {deptTaskConfig.deptLabel}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setIsTasksDrawerFullscreen((v) => !v)}
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  title={isTasksDrawerFullscreen ? "Thu gọn khung" : "Phóng to toàn màn hình"}
                >
                  {isTasksDrawerFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => setIsTasksDrawerOpen(false)}
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  title="Đóng (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <DepartmentWorkTasksBar
                key={deptTaskConfig.deptCode}
                deptCode={deptTaskConfig.deptCode}
                deptLabel={deptTaskConfig.deptLabel}
                defaultExpanded
                mode="drawer"
                onOpenCountChange={setDeptOpenTaskCount}
              />
            </div>
          </aside>
        </div>
      )}

      {/* COMMAND PALETTE (Ctrl + K) */}
      {isCmdOpen && (
        <div className="fixed inset-0 z-[80] flex items-start justify-center pt-[12vh] px-4">
          <div
            className="fixed inset-0 bg-slate-950/45 backdrop-blur-[2px]"
            onClick={() => setIsCmdOpen(false)}
          />
          <div className="relative w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden z-10">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2.5">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                ref={cmdInputRef}
                value={cmdQuery}
                onChange={(e) => setCmdQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && cmdMatches.length > 0) {
                    navigateTo(cmdMatches[0].tab);
                  }
                }}
                placeholder="Nhập tên phân hệ, phòng ban (VD: Kit, Oligo, Đơn nội bộ, Kho)..."
                className="w-full bg-transparent outline-none text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
              />
              <button
                type="button"
                onClick={() => setIsCmdOpen(false)}
                className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[10px] font-mono text-slate-400 cursor-pointer"
              >
                ESC
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto p-2 space-y-0.5">
              {cmdMatches.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  Không tìm thấy phân hệ phù hợp.
                </div>
              ) : (
                cmdMatches.map((item) => {
                  const Icon = item.icon;
                  const isAct = activeTab === item.tab;
                  return (
                    <button
                      key={item.tab}
                      type="button"
                      onClick={() => navigateTo(item.tab)}
                      className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
                        isAct
                          ? "bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 font-semibold"
                          : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className="w-4 h-4 shrink-0 opacity-80" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] text-slate-500 dark:text-slate-400 shrink-0">
                        {GROUP_META[item.group].title}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {isSecurityOpen && <AccountSecurityModal onClose={() => setIsSecurityOpen(false)} />}
    </div>
  );
};
