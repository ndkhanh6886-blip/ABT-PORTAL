"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Boxes, ClipboardList, ShieldCheck, Wrench } from "lucide-react";
import { api, useFactoryMe } from "../api";
import { Empty, ErrorNote } from "../ui";
import { BomRoutingView } from "./BomRoutingView";
import { OrdersEbrView } from "./OrdersEbrView";
import { AccessorySetsPanel } from "./AccessorySetsPanel";
import { QualityTraceView } from "./QualityTraceView";
import { DepartmentEquipmentView } from "../asset/DepartmentEquipmentView";
import { DeptMaterialActionBar } from "../warehouse/DeptMaterialActionBar";
import type { KitOptions } from "./shared";

const EMPTY_OPTIONS: KitOptions = {
  units: [],
  warehouses: [],
  items: [],
  assets: [],
  lots: [],
};

type TabKey = "orders" | "bom" | "quality" | "equipment";

export default function FactoryKitModule() {
  const me = useFactoryMe();
  const perms = new Set(me.data?.permissions ?? []);
  const [tab, setTab] = useState<TabKey>("orders");
  const [focusOrderId, setFocusOrderId] = useState<string>("");
  const [focusBomOrRoutingId, setFocusBomOrRoutingId] = useState<string>("");
  const [focusEntityType, setFocusEntityType] = useState<string>("");
  const [options, setOptions] = useState<KitOptions>(EMPTY_OPTIONS);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const validSubTabs: TabKey[] = ["orders", "bom", "quality", "equipment"];
    const applyPayload = (payload: any) => {
      if (!payload || (payload.tab && payload.tab !== "factory-kit")) return;
      let nextSub = String(payload.subTab || "").trim() as TabKey;
      const idStr = String(payload.id || payload.itemId || "").trim();
      const codeStr = String(payload.code || "").trim();
      const entityType = String(payload.entityType || "").toLowerCase();
      const titleLower = String(payload.title || "").toLowerCase();
      if (!validSubTabs.includes(nextSub)) {
        if (entityType === "kit_bom" || entityType === "kit_routing" || titleLower.includes("bom") || titleLower.includes("routing")) nextSub = "bom";
        else nextSub = "orders";
      }
      if (validSubTabs.includes(nextSub)) setTab(nextSub);
      if (nextSub === "bom") {
        setFocusBomOrRoutingId(idStr || codeStr);
        setFocusEntityType(entityType);
      } else if (idStr || codeStr) {
        setFocusOrderId(idStr || codeStr);
      }
    };
    const raw = window.sessionStorage.getItem("factory_open_notification_detail");
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (!parsed.tab || parsed.tab === "factory-kit") {
          window.sessionStorage.removeItem("factory_open_notification_detail");
          applyPayload(parsed);
        }
      } catch {}
    }
    const handleOpenDetail = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && (!detail.tab || detail.tab === "factory-kit")) {
        window.sessionStorage.removeItem("factory_open_notification_detail");
        applyPayload(detail);
      }
    };
    window.addEventListener("factory-open-notification-detail", handleOpenDetail);
    return () => window.removeEventListener("factory-open-notification-detail", handleOpenDetail);
  }, []);

  const lastOptionsLoadRef = useRef(0);
  const loadOptions = useCallback(async () => {
    setError(null);
    try {
      const res = await api<KitOptions>("/api/factory/kit/options");
      lastOptionsLoadRef.current = Date.now();
      setOptions(res);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    loadOptions();
  }, [loadOptions]);

  const tabs: { key: TabKey; label: string; icon: React.ElementType }[] = [
    { key: "orders", label: "1. Lệnh Sản Xuất & EBR", icon: ClipboardList },
    { key: "bom", label: "2. Định Mức BOM, Nhãn & Quy Trình", icon: Boxes },
    { key: "quality", label: "3. Truy Xuất Lô, COA & Độ Ổn Định", icon: ShieldCheck },
    { key: "equipment", label: "4. Thiết Bị & Đề Xuất Bảo Trì", icon: Wrench },
  ];

  if (me.isLoading) return <div className="text-sm text-slate-400 p-6">Đang tải…</div>;
  if (!perms.has("kit.view")) {
    return <Empty>Bạn chưa có quyền trong phân hệ Sản xuất Kit Sinh học Phân tử.</Empty>;
  }

  return (
    <div className="flex flex-col gap-3">
      <DeptMaterialActionBar
        moduleKey="KIT"
        deptLabel="Sản xuất Kit"
        defaultReasonPlaceholder="VD: Bù nguyên vật liệu cho Lệnh sản xuất Kit..."
      />
      <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1.5">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => {
              setError(null);
              setTab(t.key);
              // Chỉ nạp lại danh mục nặng khi chưa có dữ liệu hoặc đã cũ > 60 giây (tránh tải lại mỗi lần bấm tab)
              const stale = Date.now() - lastOptionsLoadRef.current > 60_000;
              if (options.units.length === 0 || ((t.key === "bom" || t.key === "orders") && stale)) {
                void loadOptions();
              }
            }}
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

      <ErrorNote error={error} />
      {tab === "orders" && (
        <OrdersEbrView
          options={options}
          onRefreshOptions={loadOptions}
          focusOrderId={focusOrderId}
          onClearFocusOrder={() => setFocusOrderId("")}
        />
      )}
      {tab === "bom" && <AccessorySetsPanel canEdit={perms.has("kit.bom.manage")} />}
      {tab === "bom" && (
        <BomRoutingView
          options={options}
          onRefreshOptions={loadOptions}
          focusId={focusBomOrRoutingId}
          focusEntityType={focusEntityType}
          onJumpToOrder={(orderId: string) => {
            setFocusOrderId(orderId);
            setTab("orders");
          }}
        />
      )}
      {tab === "quality" && <QualityTraceView options={options} />}
      {tab === "equipment" && <DepartmentEquipmentView deptCode="P-KIT" deptLabel="Phòng Sản xuất Kit Chẩn đoán" />}
    </div>
  );
}
