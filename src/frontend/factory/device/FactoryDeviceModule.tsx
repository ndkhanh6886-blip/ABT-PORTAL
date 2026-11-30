"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Cpu,
  FileCog,
  FlaskConical,
  Hammer,
  ShoppingCart,
  Wrench,
} from "lucide-react";
import { useFactoryMe } from "../api";
import { Empty } from "../ui";
import { DeviceRdTransferView } from "./DeviceRdTransferView";
import { ModelsEcoView } from "./ModelsEcoView";
import { DevicePoMrpView } from "./DevicePoMrpView";
import { AssemblyDhrView } from "./AssemblyDhrView";
import { SubcontractView } from "./SubcontractView";
import { ServiceTicketsView } from "./ServiceTicketsView";
import { IncidentsView } from "../qa/IncidentsView";
import { DeptMaterialActionBar } from "../warehouse/DeptMaterialActionBar";

type TabKey =
  | "rd_transfer"
  | "models"
  | "po_mrp"
  | "assembly"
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
    const validSubTabs: TabKey[] = ["rd_transfer", "models", "po_mrp", "assembly", "subcontract", "service", "incidents"];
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
    { key: "rd_transfer", label: "1. R&D & Chuyển giao", icon: FlaskConical },
    { key: "models", label: "2. Model, BOM & ECO", icon: FileCog },
    { key: "po_mrp", label: "3. Đơn PO & Tách PR/Gia công", icon: ShoppingCart },
    { key: "assembly", label: "4. Lệnh lắp ráp & DHR", icon: Cpu },
    { key: "subcontract", label: "5. Gia công ngoài & IQC", icon: Hammer },
    { key: "service", label: "6. Bảo hành & Bảo trì", icon: Wrench },
    { key: "incidents", label: "7. Sự cố & NCR", icon: AlertTriangle },
  ];

  if (me.isLoading) return <div className="text-sm text-slate-400 p-6">Đang tải…</div>;
  if (!perms.has("device.view")) {
    return <Empty>Bạn chưa có quyền trong phân hệ Kỹ thuật – Công nghệ / Thiết bị.</Empty>;
  }

  return (
    <div className="flex flex-col gap-3">
      <DeptMaterialActionBar
        moduleKey="DEVICE"
        deptLabel="Kỹ thuật – Thiết bị"
        defaultReasonPlaceholder="VD: Linh kiện lắp ráp lệnh DHR / Sửa chữa bảo hành..."
      />

      <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1.5">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
              tab === t.key
                ? "bg-sky-700 text-white"
                : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            }`}
          >
            <t.icon className="w-3.5 h-3.5" />
            {t.label}
          </button>
        ))}
      </div>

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
      {tab === "assembly" && <AssemblyDhrView focusId={focusItemId} focusCode={focusItemCode} />}
      {tab === "subcontract" && <SubcontractView focusId={focusItemId} focusCode={focusItemCode} />}
      {tab === "service" && <ServiceTicketsView focusId={focusItemId} focusCode={focusItemCode} />}
      {tab === "incidents" && <IncidentsView moduleKey="DEVICE" canReport={perms.has("qms.deviation.report")} focusId={focusItemId} focusCode={focusItemCode} />}
    </div>
  );
}

export default FactoryDeviceModule;
