"use client";

import React, { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Boxes, FileStack, ListTree, Network, Warehouse } from "lucide-react";
import { api, useFactoryMe } from "../api";
import { Empty, ErrorNote } from "../ui";
import { DocumentsView } from "./DocumentsView";
import { ItemsView } from "./ItemsView";
import { StockView } from "./StockView";
import { WarehouseHubView } from "./WarehouseHubView";
import { WarehousesView, type WarehouseRow } from "./WarehousesView";
import { DepartmentWorkTasksBar } from "@/frontend/components/DepartmentWorkTasksBar";

type SubTab = "hub" | "stock" | "documents" | "items" | "warehouses";

/** "Kho Nhà Máy": stock of the factory warehouses, fully separate from the Kinh doanh warehouse. */
export function FactoryWarehouseModule() {
  const me = useFactoryMe();
  const perms = new Set(me.data?.permissions ?? []);
  const warehouses = useQuery({
    queryKey: ["factory", "warehouses"],
    queryFn: () => api<WarehouseRow[]>("/api/factory/master/warehouses"),
    enabled: me.isSuccess,
  });
  const tabs: { key: SubTab; label: string; icon: React.ElementType; show: boolean }[] = [
    { key: "hub", label: "1. Điều phối 6 Kho & FEFO", icon: Network, show: perms.has("inv.stock.view") },
    { key: "stock", label: "2. Tồn kho theo lô", icon: Boxes, show: perms.has("inv.stock.view") },
    { key: "documents", label: "3. Phiếu Nhập / Xuất / Chuyển", icon: FileStack, show: perms.has("inv.stock.view") },
    { key: "items", label: "4. Danh mục vật tư", icon: ListTree, show: perms.has("master.data.view") || perms.has("master.item.manage") },
    { key: "warehouses", label: "5. Cấu hình Kho & Vị trí", icon: Warehouse, show: perms.has("inv.stock.view") || perms.has("master.warehouse.manage") },
  ];
  const visible = tabs.filter((t) => t.show);
  const [tab, setTab] = useState<SubTab | null>(null);
  // warehouse & optional lot status chosen on the hub ("Chi tiết →" / "Biệt trữ BT" / "Kệ A1")
  const [stockWarehouse, setStockWarehouse] = useState("");
  const [stockStatus, setStockStatus] = useState("");
  const [focusLotId, setFocusLotId] = useState("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const validSubTabs: SubTab[] = ["hub", "stock", "documents", "items", "warehouses"];
    const applyPayload = (payload: any) => {
      if (!payload || (payload.tab && payload.tab !== "factory-warehouse")) return;
      let nextSub = String(payload.subTab || "").trim() as SubTab;
      const idStr = String(payload.id || payload.itemId || "").trim();
      const codeStr = String(payload.code || "").trim();
      if (!validSubTabs.includes(nextSub)) {
        nextSub = "stock";
      }
      setTab(nextSub);
      if (idStr || codeStr) {
        setFocusLotId(idStr || codeStr);
      }
    };
    const raw = window.sessionStorage.getItem("factory_open_notification_detail");
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (!parsed.tab || parsed.tab === "factory-warehouse") {
          window.sessionStorage.removeItem("factory_open_notification_detail");
          applyPayload(parsed);
        }
      } catch {}
    }
    const handleOpenDetail = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && (!detail.tab || detail.tab === "factory-warehouse")) {
        window.sessionStorage.removeItem("factory_open_notification_detail");
        applyPayload(detail);
      }
    };
    window.addEventListener("factory-open-notification-detail", handleOpenDetail);
    return () => window.removeEventListener("factory-open-notification-detail", handleOpenDetail);
  }, []);
  const active = visible.find((t) => t.key === tab)?.key ?? visible[0]?.key;

  if (me.isLoading) return <div className="text-sm text-slate-400 p-6">Đang tải…</div>;
  if (me.error) return <ErrorNote error={me.error} />;
  if (!visible.length) return <Empty>Bạn chưa được cấp quyền nào trong Kho Nhà Máy. Liên hệ trưởng phòng hoặc quản trị viên.</Empty>;

  return (
    <div className="flex flex-col gap-3">
      <DepartmentWorkTasksBar deptCode="Kho Nhà Máy" deptLabel="Kho Nhà Máy" />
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
      {active === "hub" && (
        <WarehouseHubView
          onOpenStock={(id, status) => {
            setStockWarehouse(id);
            setStockStatus(status ?? "");
            setTab("stock");
          }}
        />
      )}
      {active === "stock" && (
        <StockView
          key={`${stockWarehouse}:${stockStatus}`}
          warehouses={warehouses.data ?? []}
          initialWarehouseId={stockWarehouse}
          initialStatus={stockStatus}
          focusLotId={focusLotId}
        />
      )}
      {active === "documents" && <DocumentsView warehouses={warehouses.data ?? []} canCreate={perms.has("inv.document.create") && perms.has("inv.document.post")} />}
      {active === "items" && <ItemsView canManage={perms.has("master.item.manage")} />}
      {active === "warehouses" && <WarehousesView warehouses={warehouses.data ?? []} canManage={perms.has("master.warehouse.manage")} error={warehouses.error} />}
    </div>
  );
}
