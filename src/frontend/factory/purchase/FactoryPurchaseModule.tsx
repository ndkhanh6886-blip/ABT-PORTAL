"use client";

import React, { useEffect, useState } from "react";
import { Building, FileText, Inbox, PackageCheck, Radar } from "lucide-react";
import { useFactoryMe } from "../api";
import { Empty } from "../ui";
import { InboxView } from "./InboxView";
import { OrdersView } from "./OrdersView";
import { RequestsView } from "./RequestsView";
import { SuppliersView } from "./SuppliersView";
import { SupplyChainRadarView } from "./SupplyChainRadarView";
import { DepartmentWorkTasksBar } from "@/frontend/components/DepartmentWorkTasksBar";

type SubTab = "radar" | "requests" | "inbox" | "orders" | "suppliers";

/**
 * "Cung Ứng NVL": material purchasing for the factory departments and R&D. Departments raise requests;
 * the purchasing team turns approved lines into orders or dispatches immediately from KHO-TONG;
 * warehouse staff receive into quarantine.
 */
export function FactoryPurchaseModule() {
  const me = useFactoryMe();
  const perms = new Set(me.data?.permissions ?? []);
  const [tab, setTab] = useState<SubTab | null>(null);
  const [openPo, setOpenPo] = useState<string | null>(null);
  const [focusPrId, setFocusPrId] = useState<string>("");
  const [focusPrCode, setFocusPrCode] = useState<string>("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const validSubTabs: SubTab[] = ["radar", "requests", "inbox", "orders", "suppliers"];
    const applyPayload = (payload: any) => {
      if (!payload || (payload.tab && payload.tab !== "factory-purchase")) return;
      let nextSub = String(payload.subTab || "").trim() as SubTab;
      const idStr = String(payload.id || payload.itemId || "").trim();
      const codeStr = String(payload.code || "").trim();
      const entityType = String(payload.entityType || "").toLowerCase();
      const titleLower = String(payload.title || "").toLowerCase();
      if (!validSubTabs.includes(nextSub)) {
        if (entityType === "purchase_request" || /^PR\d*-/i.test(codeStr || idStr) || titleLower.includes("pr ")) nextSub = "requests";
        else if (entityType === "purchase_order" || /^PO\d*-/i.test(codeStr || idStr)) nextSub = "orders";
        else nextSub = "radar";
      }
      if (validSubTabs.includes(nextSub)) setTab(nextSub);
      if (nextSub === "orders" && (idStr || codeStr)) {
        setOpenPo(idStr || codeStr);
      } else if (idStr || codeStr) {
        setFocusPrId(idStr || codeStr);
        setFocusPrCode(codeStr || idStr);
      }
    };
    const raw = window.sessionStorage.getItem("factory_open_notification_detail");
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (!parsed.tab || parsed.tab === "factory-purchase") {
          window.sessionStorage.removeItem("factory_open_notification_detail");
          applyPayload(parsed);
        }
      } catch {}
    }
    const handleOpenDetail = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && (!detail.tab || detail.tab === "factory-purchase")) {
        window.sessionStorage.removeItem("factory_open_notification_detail");
        applyPayload(detail);
      }
    };
    window.addEventListener("factory-open-notification-detail", handleOpenDetail);
    return () => window.removeEventListener("factory-open-notification-detail", handleOpenDetail);
  }, []);
  const tabs: { key: SubTab; label: string; icon: React.ElementType; show: boolean }[] = [
    {
      key: "radar",
      label: "1. Điều phối & Radar MRP",
      icon: Radar,
      show: perms.has("purchase.pr.view") || perms.has("purchase.po.manage"),
    },
    {
      key: "requests",
      label: "2. Đề nghị mua (PR)",
      icon: FileText,
      show: perms.has("purchase.pr.create") || perms.has("purchase.pr.view") || perms.has("purchase.pr.approve"),
    },
    {
      key: "inbox",
      label: "3. Hộp thư Gom PO",
      icon: Inbox,
      show: perms.has("purchase.po.manage"),
    },
    {
      key: "orders",
      label: "4. Đơn mua (PO) & Nhận hàng",
      icon: PackageCheck,
      show: perms.has("purchase.po.view") || perms.has("purchase.po.manage") || perms.has("purchase.receipt.post"),
    },
    {
      key: "suppliers",
      label: "5. Nhà cung cấp (ASL)",
      icon: Building,
      show: perms.has("master.partner.manage") || perms.has("purchase.po.manage"),
    },
  ];
  const visible = tabs.filter((t) => t.show);
  const active = visible.find((t) => t.key === tab)?.key ?? visible[0]?.key;

  if (me.isLoading) return <div className="text-sm text-slate-400 p-6">Đang tải…</div>;
  if (!visible.length) return <Empty>Bạn chưa có quyền trong Cung Ứng NVL.</Empty>;
  return (
    <div className="flex flex-col gap-3">
      <DepartmentWorkTasksBar deptCode="Cung Ứng Kỹ Thuật" deptLabel="Cung Ứng Kỹ Thuật (NVL)" />
      <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1.5">
        {visible.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
              active === t.key ? "bg-sky-700 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            }`}
          >
            <t.icon className="w-3.5 h-3.5" />
            {t.label}
          </button>
        ))}
      </div>
      {active === "radar" && (
        <SupplyChainRadarView
          onGoInbox={() => setTab("inbox")}
          onOpenPo={(id) => {
            setOpenPo(id);
            setTab("orders");
          }}
        />
      )}
      {active === "requests" && <RequestsView focusId={focusPrId} focusCode={focusPrCode} />}
      {active === "inbox" && (
        <InboxView
          onCreated={(id) => {
            setOpenPo(id);
            setTab("orders");
          }}
        />
      )}
      {active === "orders" && <OrdersView openId={openPo} onOpen={setOpenPo} />}
      {active === "suppliers" && <SuppliersView canManage={perms.has("master.partner.manage")} />}
    </div>
  );
}
