"use client";

import React, { useState } from "react";
import { Building2, KeyRound, ShieldCheck, SlidersHorizontal, UserCog, UsersRound } from "lucide-react";
import { useFactoryMe } from "../api";
import { ErrorNote, SubTabBar } from "../ui";
import { DelegationsView } from "./DelegationsView";
import { OrgUnitsView } from "./OrgUnitsView";
import { ParamsView } from "./ParamsView";
import { PinView } from "./PinView";
import { RolesView } from "./RolesView";
import { UsersView } from "./UsersView";

type SubTab = "pin" | "delegations" | "users" | "roles" | "org" | "params";

/** "Cấu hình Nhà Máy": own signature PIN for everyone; org structure, roles and grants for administrators. */
export function FactorySettingsModule() {
  const me = useFactoryMe();
  const perms = new Set(me.data?.permissions ?? []);
  const manageRoles = perms.has("core.role.manage");
  const tabs: { key: SubTab; label: string; icon: React.ElementType; show: boolean }[] = [
    { key: "pin", label: "PIN chữ ký của tôi", icon: KeyRound, show: true },
    { key: "delegations", label: "Ủy quyền", icon: UserCog, show: true },
    { key: "users", label: "Người dùng & quyền", icon: UsersRound, show: manageRoles },
    { key: "roles", label: "Vai trò", icon: ShieldCheck, show: manageRoles },
    { key: "org", label: "Cơ cấu tổ chức", icon: Building2, show: perms.has("core.org.manage") },
    { key: "params", label: "Tham số (COA …)", icon: SlidersHorizontal, show: perms.has("core.setting.manage") },
  ];
  const visible = tabs.filter((t) => t.show);
  const [tab, setTab] = useState<SubTab>("pin");
  const active = visible.find((t) => t.key === tab)?.key ?? "pin";

  if (me.isLoading) return <div className="text-sm text-slate-400 p-6">Đang tải…</div>;
  if (me.error) return <ErrorNote error={me.error} />;

  return (
    <div className="flex flex-col gap-3">
      {me.data?.is_root && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 px-4 py-2 text-xs text-amber-900 dark:text-amber-200">
          Bạn là <b>Root admin</b>: có toàn bộ quyền của nhà máy ở mọi phòng và cấp vai trò cho người khác. Các bước cần ký vẫn yêu cầu PIN, và vẫn không được tự duyệt hồ sơ do chính mình thực hiện.
        </div>
      )}
      <SubTabBar items={visible} active={active} onChange={setTab} />
      {active === "pin" && <PinView />}
      {active === "delegations" && <DelegationsView canManage={manageRoles} />}
      {active === "users" && <UsersView />}
      {active === "roles" && <RolesView />}
      {active === "org" && <OrgUnitsView />}
      {active === "params" && <ParamsView />}
    </div>
  );
}
