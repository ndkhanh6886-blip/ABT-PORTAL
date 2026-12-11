"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Cpu,
  FileCog,
  FlaskConical,
  Hammer,
  PackagePlus,
  ShoppingCart,
  Wrench,
} from "lucide-react";
import { useFactoryMe } from "../api";
import { Empty, SubTabBar } from "../ui";
import { DeviceRdTransferView } from "./DeviceRdTransferView";
import { ModelsEcoView } from "./ModelsEcoView";
import { DevicePoMrpView } from "./DevicePoMrpView";
import { AssemblyDhrView } from "./AssemblyDhrView";
import { StockIntakeView } from "./StockIntakeView";
import { SubcontractView } from "./SubcontractView";
import { ServiceTicketsView } from "./ServiceTicketsView";
import { IncidentsView } from "../qa/IncidentsView";
import { DeptMaterialActionBar } from "../warehouse/DeptMaterialActionBar";
import { DepartmentForecastView } from "../orders/DepartmentForecastView";

type TabKey =
  | "rd_transfer"
  | "models"
  | "po_mrp"
  | "forecast"
  | "assembly"
  | "stock_in"
  | "subcontract"
  | "service"
  | "incidents";

export function FactoryDeviceModule() {
  const me = useFactoryMe();
  const perms = new Set(me.data?.permissions ?? []);
  const [tab, setTab] = useState<TabKey>("rd_transfer");
  const [initialPoId, setInitialPoId] = useState<string | null>(null);
  const [focusItemId, setFocusItemId] = useState<string>("");
  const [focusItemCode, setFocusItemCode] = useState<string>("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const pendingPoId = window.sessionStorage.getItem("factory_open_device_po_id");
    if (pendingPoId) {
      window.sessionStorage.removeItem("factory_open_device_po_id");
      setInitialPoId(pendingPoId);
      setTab("po_mrp");
    }
    const validSubTabs: TabKey[] = ["rd_transfer", "models", "po_mrp", "forecast", "assembly", "stock_in", "subcontract", "service", "incidents"];
    const applyPayload = (payload: any) => {
      if (!payload || (payload.tab && payload.tab !== "factory-device")) return;
      let nextSub = String(payload.subTab || "").trim() as TabKey;
      const idStr = String(payload.id || payload.itemId || "").trim();
      const codeStr = String(payload.code || "").trim();
      const entityType = String(payload.entityType || "").toLowerCase();
      const titleLower = String(payload.title || "").toLowerCase();
      if (!validSubTabs.includes(nextSub)) {
        if (entityType === "device_eco" || entityType === "device_model_revision" || /^ECO\d*-/i.test(codeStr || idStr)) nextSub = "models";
        else if (entityType === "device_subcontract_order" || /^SUB\d*-/i.test(codeStr || idStr) || titleLower.includes("gia công")) nextSub = "subcontract";
        else if (entityType === "device_service_ticket" || entityType === "asset_event" || /^SVC\d*-/i.test(codeStr || idStr)) nextSub = "service";
        else nextSub = "assembly";
      }
      if (validSubTabs.includes(nextSub)) setTab(nextSub);
      if (idStr || codeStr) {
        setFocusItemId(idStr || codeStr);
        setFocusItemCode(codeStr || idStr);
      }
    };
    const raw = window.sessionStorage.getItem("factory_open_notification_detail");
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (!parsed.tab || parsed.tab === "factory-device") {
          window.sessionStorage.removeItem("factory_open_notification_detail");
          applyPayload(parsed);
        }
      } catch {}
    }
    const handleOpenDevicePo = (e: Event) => {
      const custom = e as CustomEvent<{ poId?: string }>;
      if (custom.detail?.poId) {
        setInitialPoId(custom.detail.poId);
      }
      setTab("po_mrp");
    };
    const handleOpenDetail = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && (!detail.tab || detail.tab === "factory-device")) {
        window.sessionStorage.removeItem("factory_open_notification_detail");
        applyPayload(detail);
      }
    };
    window.addEventListener("factory-open-device-po", handleOpenDevicePo);
    window.addEventListener("factory-open-notification-detail", handleOpenDetail);
    return () => {
      window.removeEventListener("factory-open-device-po", handleOpenDevicePo);
      window.removeEventListener("factory-open-notification-detail", handleOpenDetail);
    };
  }, []);

  const tabs: { key: TabKey; label: string; icon: React.ElementType }[] = [
    { key: "rd_transfer", label: "R&D & Chuyển giao", icon: FlaskConical },
    { key: "models", label: "Model, BOM & ECO", icon: FileCog },
    { key: "po_mrp", label: "Đơn PO & Tách PR", icon: ShoppingCart },
    { key: "forecast", label: "Forecast & Dự trù NVL", icon: BarChart3 },
    { key: "assembly", label: "Lệnh lắp ráp & DHR", icon: Cpu },
    { key: "stock_in", label: "Nhập máy tồn / trả về", icon: PackagePlus },
    { key: "subcontract", label: "Gia công ngoài & IQC", icon: Hammer },
    { key: "service", label: "Bảo hành & Bảo trì", icon: Wrench },
    { key: "incidents", label: "Sự cố & NCR", icon: AlertTriangle },
  ];

  if (me.isLoading) return <div className="text-sm text-slate-400 p-6">Đang tải…</div>;
  if (!perms.has("device.view")) {
    return <Empty>Bạn chưa có quyền trong phân hệ Kỹ thuật – Công nghệ / Thiết bị.</Empty>;
  }

  return (
    <div className="flex flex-col gap-3">
      <SubTabBar items={tabs} active={tab} onChange={setTab} />
      <DeptMaterialActionBar
        moduleKey="DEVICE"
        deptLabel="Kỹ thuật – Thiết bị"
        defaultReasonPlaceholder="VD: Linh kiện lắp ráp lệnh DHR / Sửa chữa bảo hành..."
      />

      {tab === "rd_transfer" && (
        <DeviceRdTransferView onOpenCatalog={() => setTab("models")} />
      )}
      {tab === "models" && (
        <ModelsEcoView
          canManage={perms.has("device.model.manage")}
          canEcoPropose={perms.has("device.eco.propose")}
        />
      )}
      {tab === "po_mrp" && (
        <DevicePoMrpView
          initialPoId={initialPoId}
          onNavigateTab={(target) => {
            setTab(target);
          }}
        />
      )}
      {tab === "forecast" && (
        <DepartmentForecastView moduleKey="DEVICE" deptLabel="Phòng Kỹ thuật – Thiết bị" />
      )}
      {tab === "assembly" && <AssemblyDhrView focusId={focusItemId} focusCode={focusItemCode} />}
      {tab === "stock_in" && (
        <StockIntakeView
          canExisting={perms.has("device.order.manage")}
          canReturn={perms.has("device.order.manage") || perms.has("device.service.manage")}
        />
      )}
      {tab === "subcontract" && <SubcontractView focusId={focusItemId} focusCode={focusItemCode} />}
      {tab === "service" && <ServiceTicketsView focusId={focusItemId} focusCode={focusItemCode} />}
      {tab === "incidents" && <IncidentsView moduleKey="DEVICE" canReport={perms.has("qms.deviation.report")} focusId={focusItemId} focusCode={focusItemCode} />}
    </div>
  );
}

export default FactoryDeviceModule;
