"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, ClipboardCheck, FileWarning, FlaskConical, Microscope, ScrollText, Users, Wrench } from "lucide-react";
import { ProductionPlanView } from "../kit/ProductionPlanView";
import { useFactoryMe } from "../api";
import { Empty, SubTabBar } from "../ui";
import { IncidentsView } from "./IncidentsView";
import { CustomerIncidentsBridgeView } from "./CustomerIncidentsBridgeView";
import { NcrView } from "./NcrView";
import { QcMethodsRetentionView } from "./QcMethodsRetentionView";
import { QcTestsView } from "./QcTestsView";
import { ReferenceStandardsView } from "./ReferenceStandardsView";
import { SpecsView } from "./SpecsView";
import { DepartmentEquipmentView } from "../asset/DepartmentEquipmentView";
import { DeptMaterialActionBar } from "../warehouse/DeptMaterialActionBar";

type SubTab = "tests" | "specs" | "standards" | "methods" | "ncr" | "incidents" | "customer_incidents" | "equipment" | "prod_qa";

/** "QA/QC": independent department serving the three production departments and R&D. */
export function FactoryQaModule() {
  const me = useFactoryMe();
  const perms = new Set(me.data?.permissions ?? []);
  const [tab, setTab] = useState<SubTab>("tests");
  const [focusItemId, setFocusItemId] = useState<string>("");
  const [focusItemCode, setFocusItemCode] = useState<string>("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const validSubTabs: SubTab[] = ["tests", "specs", "standards", "methods", "ncr", "incidents", "customer_incidents", "equipment", "prod_qa"];
    const applyPayload = (payload: any) => {
      if (!payload || (payload.tab && payload.tab !== "factory-qa")) return;
      let nextSub = String(payload.subTab || "").trim() as SubTab;
      const idStr = String(payload.id || payload.itemId || "").trim();
      const codeStr = String(payload.code || "").trim();
      const entityType = String(payload.entityType || "").toLowerCase();
      const titleLower = String(payload.title || "").toLowerCase();
      if (!validSubTabs.includes(nextSub)) {
        if (entityType === "customer_incident" || /^INC-/i.test(codeStr || idStr) || titleLower.includes("khiếu nại")) nextSub = "customer_incidents";
        else if (entityType === "ncr" || /^NCR\d*-/i.test(codeStr || idStr) || titleLower.includes("ncr")) nextSub = "ncr";
        else if (entityType === "deviation" || /^DEV\d*-/i.test(codeStr || idStr) || titleLower.includes("sai lệch")) nextSub = "incidents";
        else if (entityType === "qms_controlled_document") nextSub = "methods";
        else nextSub = "tests";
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
        if (!parsed.tab || parsed.tab === "factory-qa") {
          window.sessionStorage.removeItem("factory_open_notification_detail");
          applyPayload(parsed);
        }
      } catch {}
    }
    const handleOpenDetail = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && (!detail.tab || detail.tab === "factory-qa")) {
        window.sessionStorage.removeItem("factory_open_notification_detail");
        applyPayload(detail);
      }
    };
    window.addEventListener("factory-open-notification-detail", handleOpenDetail);
    return () => window.removeEventListener("factory-open-notification-detail", handleOpenDetail);
  }, []);
  const tabs: { key: SubTab; label: string; icon: React.ElementType }[] = [
    { key: "tests", label: "Phiếu QC", icon: ClipboardCheck },
    { key: "specs", label: "Tiêu chuẩn (Specs)", icon: ScrollText },
    { key: "standards", label: "Mẫu chuẩn & Panel", icon: FlaskConical },
    { key: "methods", label: "Phương pháp & Mẫu lưu", icon: Microscope },
    { key: "incidents", label: "Sự cố & CAPA", icon: AlertTriangle },
    { key: "customer_incidents", label: "Khiếu nại KH (KD/App)", icon: AlertTriangle },
    { key: "ncr", label: "Sai lệch & NCR", icon: FileWarning },
    { key: "equipment", label: "Thiết bị & Hiệu chuẩn", icon: Wrench },
    { key: "prod_qa", label: "QA giám sát SX", icon: Users },
  ];
  if (me.isLoading) return <div className="text-sm text-slate-400 p-6">Đang tải…</div>;
  if (!perms.has("qms.qc.view")) return <Empty>Bạn chưa có quyền xem QA/QC. Liên hệ trưởng phòng QA/QC.</Empty>;
  return (
    <div className="flex flex-col gap-3">
      <SubTabBar items={tabs} active={tab} onChange={setTab} />
      <DeptMaterialActionBar
        moduleKey="QMS"
        deptLabel="QA/QC"
        defaultReasonPlaceholder="VD: Chất chuẩn đối chiếu / Hóa chất kiểm nghiệm QC..."
      />
      {tab === "tests" && <QcTestsView focusId={focusItemId} focusCode={focusItemCode} />}
      {tab === "prod_qa" && <ProductionPlanView mode="QA" />}
      {tab === "specs" && <SpecsView />}
      {tab === "standards" && <ReferenceStandardsView />}
      {tab === "methods" && <QcMethodsRetentionView />}
      {tab === "ncr" && <NcrView focusId={focusItemId} focusCode={focusItemCode} />}
      {tab === "incidents" && <IncidentsView moduleKey="QMS" canReport={perms.has("qms.deviation.report")} focusId={focusItemId} focusCode={focusItemCode} />}
      {tab === "customer_incidents" && (
        <CustomerIncidentsBridgeView
          focusCode={focusItemCode || focusItemId}
          canOpenDeviation={perms.has("qms.deviation.report") || perms.has("qms.qc.review")}
          contextLabel="Phòng QA/QC & Khối Kỹ thuật"
        />
      )}
      {tab === "equipment" && <DepartmentEquipmentView deptCode="P-QA" deptLabel="Phòng Đảm bảo & Kiểm soát Chất lượng (QA/QC)" />}
    </div>
  );
}
