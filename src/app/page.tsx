"use client";

import React, { useState, useEffect } from "react";
import dynamic from "next/dynamic";
import { Navbar, MainTab } from "@/frontend/components/Navbar";
import { useAuth } from "@/frontend/contexts/AuthContext";
import { LoginScreen } from "@/frontend/components/LoginScreen";
import { SearchableSelectEnhancer } from "@/frontend/components/SearchableSelectEnhancer";
import { DataSyncGate } from "@/frontend/components/DataSyncGate";
import { AccountSecurityModal } from "@/frontend/components/AccountSecurityModal";
import { AnomalyWeeklyReminder } from "@/frontend/components/AnomalyWeeklyReminder";
import { BUSINESS_TABS, BusinessTabs, TECHNICAL_TABS, TechnicalTabs, SETTINGS_TABS, SettingsTabs } from "@/frontend/components/GroupTabs";
import { DepartmentWorkTasksBar } from "@/frontend/components/DepartmentWorkTasksBar";

// Modules kept mounted in hidden tabs (visitedTabs): React.memo so switching the main tab does not re-render every
// visited module (Kinh doanh ~42k lines, Điều hành ~19k…). They still re-render on their own state / context changes.
function importWithRetry<T>(loader: () => Promise<T>, retries = 2): Promise<T> {
  return loader().catch((err) => {
    if (retries > 0) {
      return new Promise<T>((resolve) => setTimeout(resolve, 1200)).then(() =>
        importWithRetry(loader, retries - 1)
      );
    }
    if (typeof window !== "undefined") {
      try {
        const lastReload = Number(sessionStorage.getItem("abt_chunk_reload_at") || "0");
        if (Date.now() - lastReload > 15_000) {
          sessionStorage.setItem("abt_chunk_reload_at", String(Date.now()));
          window.location.reload();
        }
      } catch {}
    }
    throw err;
  });
}

function TabLoadingFallback() {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "55vh", color: "#475569", fontSize: 13 }}>
      <div style={{ textAlign: "center" }}>
        <div style={{ width: 28, height: 28, border: "2.5px solid #e2e8f0", borderTopColor: "#2563eb", borderRadius: "50%", animation: "spin 0.8s linear infinite", margin: "0 auto 10px" }} />
        <div>Đang tải phân hệ...</div>
      </div>
    </div>
  );
}

const SalesFullABT = React.memo(dynamic(() => importWithRetry(() => import("@/frontend/components/SalesFullABT").then(m => m.SalesFullABT)), { ssr: false, loading: () => <TabLoadingFallback /> }));
const WarehouseModule = React.memo(dynamic(() => importWithRetry(() => import("@/frontend/components/WarehouseModule").then(m => m.WarehouseModule)), { ssr: false, loading: () => <TabLoadingFallback /> }));
const ApplicationFullABT = React.memo(dynamic(() => importWithRetry(() => import("@/frontend/components/ApplicationFullABT").then(m => m.ApplicationFullABT)), { ssr: false, loading: () => <TabLoadingFallback /> }));
const ProcurementModule = React.memo(dynamic(() => importWithRetry(() => import("@/frontend/components/ProcurementModule").then(m => m.ProcurementModule)), { ssr: false, loading: () => <TabLoadingFallback /> }));
const LegalModule = React.memo(dynamic(() => importWithRetry(() => import("@/frontend/components/LegalModule").then(m => m.LegalModule)), { ssr: false, loading: () => <TabLoadingFallback /> }));
const SettingsModule = React.memo(dynamic(() => importWithRetry(() => import("@/frontend/components/SettingsModule").then(m => m.SettingsModule)), { ssr: false, loading: () => <TabLoadingFallback /> }));
const UnifiedWorkspace = React.memo(dynamic(() => importWithRetry(() => import("@/frontend/components/UnifiedWorkspace").then(m => m.UnifiedWorkspace)), { ssr: false, loading: () => <TabLoadingFallback /> }));
const EnterpriseChatModule = React.memo(dynamic(() => importWithRetry(() => import("@/frontend/components/EnterpriseChatModule").then(m => m.EnterpriseChatModule)), { ssr: false, loading: () => <TabLoadingFallback /> }));
const ZaloOperationsHub = React.memo(dynamic(() => importWithRetry(() => import("@/frontend/components/ZaloOperationsHub").then(m => m.ZaloOperationsHub)), { ssr: false, loading: () => <TabLoadingFallback /> }));
const FloatingChatWidget = dynamic(() => importWithRetry(() => import("@/frontend/components/FloatingChatWidget").then(m => m.FloatingChatWidget)), { ssr: false });

const FactoryWarehouseModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/warehouse/FactoryWarehouseModule").then(m => m.FactoryWarehouseModule)), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactorySettingsModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/settings/FactorySettingsModule").then(m => m.FactorySettingsModule)), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactoryPurchaseModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/purchase/FactoryPurchaseModule").then(m => m.FactoryPurchaseModule)), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactoryOrdersModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/orders/FactoryOrdersModule").then(m => m.FactoryOrdersModule)), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactoryOligoModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/oligo/FactoryOligoModule").then(m => m.FactoryOligoModule)), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactoryQaModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/qa/FactoryQaModule").then(m => m.FactoryQaModule)), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactoryRdModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/rd/FactoryRdModule").then(m => m.FactoryRdModule)), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactoryDeviceModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/device/FactoryDeviceModule")), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactoryItModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/it/FactoryItModule")), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactoryKitModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/kit/FactoryKitModule")), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactoryAnalyticsModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/analytics/FactoryAnalyticsModule")), { ssr: false, loading: () => <TabLoadingFallback /> });
const FactoryExcelImportModule = dynamic(() => importWithRetry(() => import("@/frontend/factory/import/FactoryExcelImportModule")), { ssr: false, loading: () => <TabLoadingFallback /> });

const VALID_TABS: MainTab[] = [
  "workspace", "sales", "warehouse", "application", "procurement", "legal", "chat", "zalo", "settings",
  "factory-warehouse", "factory-settings", "factory-qa", "factory-purchase", "factory-orders",
  "factory-oligo", "factory-rd", "factory-device", "factory-it", "factory-kit", "factory-analytics", "factory-import"
];

export default function Home() {
  const [activeTab, setActiveTabState] = useState<MainTab>(() => {
    if (typeof window !== "undefined") {
      try {
        const params = new URLSearchParams(window.location.search);
        const tabParam = params.get("tab") as MainTab | null;
        if (tabParam && VALID_TABS.includes(tabParam)) {
          return tabParam;
        }
      } catch {}
    }
    return "workspace";
  });
  const [visitedTabs, setVisitedTabs] = useState<Record<string, boolean>>(() => ({ [activeTab]: true }));
  const { user, loading, can } = useAuth();
  const [mounted, setMounted] = useState(false);

  const setActiveTab = (nextTab: MainTab) => {
    setActiveTabState(nextTab);
    setVisitedTabs(prev => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }));
    if (typeof window !== "undefined") {
      try {
        window.dispatchEvent(new CustomEvent("tbr:tab-activated", { detail: { tab: nextTab } }));
      } catch {}
      try {
        const url = new URL(window.location.href);
        const prevTab = url.searchParams.get("tab");
        url.searchParams.set("tab", nextTab);
        if (prevTab && prevTab !== nextTab && nextTab !== "sales") {
          url.searchParams.delete("sub");
        }
        window.history.replaceState({}, "", url.toString());
      } catch {}
    }
  };

  useEffect(() => {
    setMounted(true);
    if (typeof window !== "undefined") {
      try {
        const params = new URLSearchParams(window.location.search);
        const tabParam = params.get("tab") as MainTab | null;
        const initial = tabParam && VALID_TABS.includes(tabParam) ? tabParam : activeTab;
        setActiveTabState(initial);
        setVisitedTabs(prev => ({ ...prev, [initial]: true }));
      } catch {}
    }
  }, []);

  useEffect(() => {
    if (!user || user.mustChangePassword) return;
    const t = setTimeout(() => {
      try {
        if (activeTab !== "workspace") fetch("/api/workflows?action=overview").catch(() => {});
        if (activeTab !== "warehouse" && can("warehouse.view")) fetch("/api/inventory?action=overview").catch(() => {});
        if (activeTab !== "sales" && can("sales.view")) fetch("/api/sales?action=overview").catch(() => {});
        if (activeTab !== "procurement" && can("procurement.view")) fetch("/api/procurement?action=overview").catch(() => {});
      } catch {}
    }, 1200);
    return () => clearTimeout(t);
  }, [user]);

  useEffect(() => {
    if (!user || typeof window === "undefined") return;
    const resetKey = "tbr_clean_slate_2026_purge_all_v4";
    if (!localStorage.getItem(resetKey)) {
      const preservePrefixes = [
        "tbr_theme",
        "tbr_user",
        "tbr_current_user",
        "current_user",
        "tbr_org_",
        "sales_company_"
      ];
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && !preservePrefixes.some(p => k.startsWith(p)) && k !== resetKey) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach(k => localStorage.removeItem(k));
      localStorage.setItem(resetKey, "true");
      window.dispatchEvent(new Event("storage"));
    }
  }, [user]);

  const [settingsSubTab, setSettingsSubTab] = useState<"personnel" | "users" | "departments" | "audit" | "notifications" | "finance" | "factory" | "anomalies">("users");

  useEffect(() => {
    const handleNav = (e: any) => {
      if (e.detail && e.detail.tab) {
        setActiveTab(e.detail.tab as MainTab);
        if (e.detail.tab === "settings" && e.detail.subTab) {
          const validSubTabs = ["personnel", "users", "departments", "audit", "notifications", "finance", "factory", "anomalies"];
          if (validSubTabs.includes(e.detail.subTab)) {
            setSettingsSubTab(e.detail.subTab);
          }
        }
      }
    };
    window.addEventListener("tbr-navigate" as any, handleNav);
    return () => window.removeEventListener("tbr-navigate" as any, handleNav);
  }, []);

  useEffect(() => {
    if (!user) return;
    const tabPermissionMap: Record<string, string> = {
      sales: "sales.view",
      warehouse: "warehouse.view",
      application: "application.view",
      procurement: "procurement.view",
      legal: "legal.view",
      zalo: "zalo.view",
      settings: "settings.view"
    };

    const requiredPerm = tabPermissionMap[activeTab];
    if (requiredPerm && !can(requiredPerm)) {
      setActiveTab("workspace");
    }
  }, [activeTab, user, can]);

  if (!mounted || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-900 text-slate-300">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-3 border-sky-500 border-t-transparent rounded-full animate-spin" />
          <span className="text-xs font-mono">Đang kết nối ABT Portal...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginScreen />;
  }

  if (user.mustChangePassword) {
    return <AccountSecurityModal forced />;
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 transition-colors duration-200 w-full">
      <Navbar activeTab={activeTab} setActiveTab={setActiveTab} currentUser={user} />

      <main className="flex-1 w-full px-2 sm:px-4 lg:px-6 py-3.5 sm:py-4 pb-24 lg:pb-5">
        {can("settings.view") && (
          <AnomalyWeeklyReminder
            userKey={String(user.username || user.id || "")}
            onOpen={() => window.dispatchEvent(new CustomEvent("tbr-navigate", { detail: { tab: "settings", subTab: "anomalies" } }))}
          />
        )}
        <DataSyncGate key={user.username || user.id}>
          {BUSINESS_TABS.includes(activeTab) && <BusinessTabs active={activeTab} onChange={setActiveTab} />}
          {TECHNICAL_TABS.includes(activeTab) && <TechnicalTabs active={activeTab} onChange={setActiveTab} />}
          {SETTINGS_TABS.includes(activeTab) && <SettingsTabs active={activeTab} onChange={setActiveTab} />}

          {(activeTab === "workspace" || visitedTabs.workspace) && (
            <div className={activeTab === "workspace" ? "block" : "hidden"}>
              <UnifiedWorkspace />
            </div>
          )}
          {can("sales.view") && (activeTab === "sales" || visitedTabs.sales) && (
            <div className={activeTab === "sales" ? "block" : "hidden"}>
              <div className="mb-3">
                <DepartmentWorkTasksBar deptCode="Kinh Doanh" deptLabel="Khối Kinh Doanh" />
              </div>
              <SalesFullABT />
            </div>
          )}
          {can("warehouse.view") && (activeTab === "warehouse" || visitedTabs.warehouse) && (
            <div className={activeTab === "warehouse" ? "block" : "hidden"}>
              <div className="mb-3">
                <DepartmentWorkTasksBar deptCode="Kho & Vận Hành" deptLabel="Kho Kinh Doanh & Vận Hành" />
              </div>
              <WarehouseModule />
            </div>
          )}
          {can("application.view") && (activeTab === "application" || visitedTabs.application) && (
            <div className={activeTab === "application" ? "block" : "hidden"}>
              <div className="mb-3">
                <DepartmentWorkTasksBar deptCode="Application" deptLabel="Application (Hỗ Trợ Kỹ Thuật & CSKT)" />
              </div>
              <ApplicationFullABT />
            </div>
          )}
          {can("procurement.view") && (activeTab === "procurement" || visitedTabs.procurement) && (
            <div className={activeTab === "procurement" ? "block" : "hidden"}>
              <div className="mb-3">
                <DepartmentWorkTasksBar deptCode="Cung Ứng" deptLabel="Cung Ứng Kinh Doanh" />
              </div>
              <ProcurementModule />
            </div>
          )}
          {can("legal.view") && (activeTab === "legal" || visitedTabs.legal) && (
            <div className={activeTab === "legal" ? "block" : "hidden"}>
              <div className="mb-3">
                <DepartmentWorkTasksBar deptCode="Pháp Chế" deptLabel="Pháp Chế & Tuân Thủ" />
              </div>
              <LegalModule />
            </div>
          )}
          {(activeTab === "chat" || visitedTabs.chat) && (
            <div className={activeTab === "chat" ? "block" : "hidden"}>
              <EnterpriseChatModule />
            </div>
          )}
          {can("zalo.view") && (activeTab === "zalo" || visitedTabs.zalo) && (
            <div className={activeTab === "zalo" ? "block" : "hidden"}>
              <ZaloOperationsHub />
            </div>
          )}
          {can("settings.view") && (activeTab === "settings" || visitedTabs.settings) && (
            <div className={activeTab === "settings" ? "block" : "hidden"}>
              <SettingsModule initialSubTab={settingsSubTab} />
            </div>
          )}

          {activeTab === "factory-warehouse" && <FactoryWarehouseModule />}
          {activeTab === "factory-settings" && <FactorySettingsModule />}
          {activeTab === "factory-orders" && <FactoryOrdersModule />}
          {activeTab === "factory-oligo" && <FactoryOligoModule />}
          {activeTab === "factory-rd" && <FactoryRdModule />}
          {activeTab === "factory-device" && <FactoryDeviceModule />}
          {activeTab === "factory-it" && <FactoryItModule />}
          {activeTab === "factory-kit" && <FactoryKitModule />}
          {activeTab === "factory-purchase" && <FactoryPurchaseModule />}
          {activeTab === "factory-qa" && <FactoryQaModule />}
          {activeTab === "factory-analytics" && <FactoryAnalyticsModule />}
          {activeTab === "factory-import" && <FactoryExcelImportModule />}
        </DataSyncGate>
      </main>

      <FloatingChatWidget activeTab={activeTab} setActiveTab={setActiveTab} />
      <SearchableSelectEnhancer />
    </div>
  );
}
