"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Building2, ChevronDown, ChevronRight, Paperclip } from "lucide-react";
import { Modal } from "@/frontend/components/Modal";
import { uploadSingleFileSmart } from "@/frontend/components/AttachmentPicker";
import { useNotification } from "@/frontend/contexts/NotificationContext";
import {
  customerKey,
  devicesAfterVisit,
  groupByCustomer,
  isoToVi,
  maintenanceState,
  VISIT_TYPE,
  type ServiceVisit,
  type VisitAttachment,
} from "@/shared/customerEquipment";
import type { CustomerDeviceService, CustomerInstalledDevice } from "./CustomerEquipmentService";

const STORE = "app_service_visits";
const todayIso = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date());
const input =
  "w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white";
const btn = "px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer disabled:opacity-50";
const ghost = `${btn} bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100`;
const primary = `${btn} bg-blue-600 hover:bg-blue-500 text-white border-blue-600`;

const DEVICE_STATUS: Record<CustomerInstalledDevice["status"], [string, string]> = {
  HOAT_DONG_TOT: ["Hoạt động tốt", "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400"],
  CAN_BAO_TRI: ["Đến hạn bảo trì", "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400"],
  DANG_CO_SU_CO: ["Đang có sự cố", "bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-400"],
};
const RESULT = { PENDING: "Chưa làm", OK: "Đạt", FAILED: "Chưa đạt" } as const;

interface Props {
  /** Máy còn lại sau ô tìm kiếm / lọc dòng máy. */
  devices: CustomerInstalledDevice[];
  /** Toàn bộ danh bạ: đợt hoàn thành cập nhật trên bản này. */
  allDevices: CustomerInstalledDevice[];
  services: CustomerDeviceService[];
  /** Đang tìm / lọc: chỉ hiện khách có máy khớp. */
  filtering: boolean;
  search: string;
  engineers: string[];
  userName: string;
  categoryOf: (d: CustomerInstalledDevice) => { key: string; name: string; badge: string };
  saveDevices: (list: CustomerInstalledDevice[]) => void;
  onAddDevice: (customer: string, department: string) => void;
  onEditDevice: (d: CustomerInstalledDevice) => void;
  onReportFault: (deviceId: string) => void;
}

type VisitForm = Pick<ServiceVisit, "type" | "title" | "hospitalName" | "scheduledDate" | "assignedEngineer" | "notes"> & { ids: string[] };
type CustomerRecord = { hospitalName: string; visit?: ServiceVisit; ticket?: CustomerDeviceService };

const doneCount = (v: ServiceVisit) => v.machines.filter((m) => m.result !== "PENDING").length;

/** Khách hàng → danh mục thiết bị → từng máy; mỗi đợt lắp đặt / bảo trì gồm nhiều máy và một bộ hồ sơ. */
export function CustomerDevicesView(p: Props) {
  const { showToast } = useNotification();
  const [visits, setVisits] = useState<ServiceVisit[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const [form, setForm] = useState<VisitForm | null>(null);
  const [visitId, setVisitId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const today = todayIso();

  useEffect(() => {
    fetch(`/api/storage?key=${STORE}`)
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
        setVisits(Array.isArray(j?.data) ? j.data : []);
      })
      .catch((e) => setLoadError(`Không tải được các đợt lắp đặt / bảo trì: ${e.message}`));
  }, []);

  /** Lưu cả danh sách; lớp đồng bộ của portal chỉ gửi phần thay đổi nên không đè việc của người khác. */
  const saveVisits = async (next: ServiceVisit[]): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await fetch(`/api/storage?key=${STORE}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: STORE, data: next }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `HTTP ${r.status}`);
      setVisits(next);
      return true;
    } catch (e) {
      showToast(`Không lưu được: ${(e as Error).message}`, "error");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const list = visits ?? [];
  const change = (v: ServiceVisit) => saveVisits(list.map((x) => (x.id === v.id ? v : x)));

  const groups = useMemo(() => {
    const records: CustomerRecord[] = [
      ...(visits ?? []).map((visit) => ({ hospitalName: visit.hospitalName, visit })),
      ...p.services.map((ticket) => ({ hospitalName: ticket.hospitalName, ticket })),
    ];
    const all = groupByCustomer(p.devices, records);
    if (!p.filtering) return all;
    const q = customerKey(p.search);
    return all.filter((g) => g.devices.length > 0 || (q !== "" && g.key.includes(q)));
  }, [visits, p.devices, p.services, p.filtering, p.search]);

  const toggle = (key: string) =>
    setToggled((s) => {
      const n = new Set(s);
      if (!n.delete(key)) n.add(key);
      return n;
    });

  const startVisit = (customer: string, devices: CustomerInstalledDevice[]) =>
    setForm({ type: "BAO_TRI", title: "", hospitalName: customer, scheduledDate: today, assignedEngineer: "", notes: "", ids: devices.map((d) => d.id) });

  const createVisit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || !visits) return;
    const stamp = Date.now();
    const v: ServiceVisit = {
      id: `VIS-${stamp}`,
      code: `DOT-${today.slice(2, 7).replace("-", "")}-${String(stamp).slice(-5)}`,
      type: form.type,
      title: form.title.trim() || `${VISIT_TYPE[form.type]} – ${form.hospitalName}`,
      hospitalName: form.hospitalName,
      scheduledDate: isoToVi(form.scheduledDate),
      assignedEngineer: form.assignedEngineer,
      notes: form.notes?.trim() ?? "",
      machines: p.allDevices
        .filter((d) => form.ids.includes(d.id))
        .map((d) => ({ deviceId: d.id, deviceName: d.deviceName, model: d.model, serialNumber: d.serialNumber, result: "PENDING" as const })),
      attachments: [],
      status: "OPEN",
      createdBy: p.userName,
    };
    if (await saveVisits([v, ...list])) {
      setForm(null);
      setVisitId(v.id);
      showToast(`Đã tạo ${v.code}: ${v.machines.length} máy.`, "success");
    }
  };

  const upload = async (v: ServiceVisit, files: File[], deviceId: string | null) => {
    if (!files.length) return;
    setBusy(true);
    const added: VisitAttachment[] = [];
    for (const f of files) {
      const r = await uploadSingleFileSmart(f);
      if (r.success && r.url) added.push({ name: r.name || f.name, url: r.url, size: r.size, type: r.type, uploadedAt: new Date().toISOString(), deviceId });
      else showToast(r.error || `Không tải lên được ${f.name}`, "error");
    }
    setBusy(false);
    if (added.length) await change({ ...v, attachments: [...v.attachments, ...added] });
  };

  const finish = async (v: ServiceVisit) => {
    if (await change({ ...v, status: "DONE", completedDate: isoToVi(today), completedBy: p.userName })) {
      p.saveDevices(devicesAfterVisit(p.allDevices, v, today));
      showToast(`Đã hoàn thành ${v.code}, cập nhật danh bạ máy.`, "success");
    }
  };

  const visit = list.find((v) => v.id === visitId) ?? null;
  const visitPending = Boolean(visit?.machines.some((m) => m.result === "PENDING"));
  const formDevices = form ? p.allDevices.filter((d) => customerKey(d.hospitalName) === customerKey(form.hospitalName)) : [];

  const fileRow = (v: ServiceVisit, deviceId: string | null) => (
    <div className="flex flex-wrap items-center gap-2 text-[11px]">
      {v.attachments
        .filter((a) => (a.deviceId ?? null) === deviceId)
        .map((a, i) => (
          <span key={`${i}-${a.url}`} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
            <Paperclip className="w-3 h-3" />
            <a href={a.url} target="_blank" rel="noreferrer" className="text-blue-600 dark:text-blue-400 hover:underline">
              {a.name}
            </a>
            <button
              type="button"
              disabled={busy}
              aria-label={`Bỏ ${a.name}`}
              className="text-rose-600 cursor-pointer"
              onClick={() => {
                if (window.confirm(`Bỏ tệp "${a.name}" khỏi hồ sơ?`)) change({ ...v, attachments: v.attachments.filter((x) => x !== a) });
              }}
            >
              ✕
            </button>
          </span>
        ))}
      <label className={ghost}>
        + Đính kèm
        <input
          type="file"
          multiple
          disabled={busy}
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            upload(v, files, deviceId);
          }}
        />
      </label>
    </div>
  );

  return (
    <div className="space-y-3">
      {loadError && (
        <p role="alert" className="text-xs text-rose-600">
          {loadError}
        </p>
      )}
      {groups.length === 0 && (
        <p className="py-12 text-center text-slate-400 text-xs">
          {p.filtering ? "Không có khách hàng / thiết bị khớp bộ lọc." : "Chưa có khách hàng nào. Bấm “+ Thêm thiết bị” để bắt đầu."}
        </p>
      )}

      {groups.map((g) => {
        // đang tìm / lọc: mở sẵn để thấy ngay máy khớp, bấm để thu lại
        const isOpen = toggled.has(g.key) !== p.filtering;
        const states = g.devices.map((d) => maintenanceState(d.nextMaintenanceDate, today));
        const overdue = states.filter((s) => s === "OVERDUE").length;
        const soon = states.filter((s) => s === "SOON").length;
        const faulty = g.devices.filter((d) => d.status === "DANG_CO_SU_CO").length;
        const myVisits = g.records.flatMap((r) => (r.visit ? [r.visit] : []));
        const myTickets = g.records.flatMap((r) => (r.ticket ? [r.ticket] : []));
        const running = myVisits.filter((v) => v.status === "OPEN").length + myTickets.filter((t) => t.status !== "HOAN_THANH").length;
        const cats = new Map<string, { key: string; name: string; badge: string; devices: CustomerInstalledDevice[] }>();
        for (const d of g.devices) {
          const c = p.categoryOf(d);
          if (!cats.has(c.key)) cats.set(c.key, { ...c, devices: [] });
          cats.get(c.key)!.devices.push(d);
        }
        return (
          <section key={g.key || "none"} className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs overflow-hidden">
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => toggle(g.key)}
              className="w-full p-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-left cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40"
            >
              {isOpen ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
              <Building2 className="w-4 h-4 text-blue-600" />
              <span className="font-bold text-sm text-slate-900 dark:text-white">{g.name}</span>
              <span className="text-xs text-slate-500">{g.devices.length} máy</span>
              {[...cats.values()].map((c) => (
                <span key={c.key} className={`px-1.5 rounded text-[11px] font-bold border ${c.badge}`}>
                  {c.name}: {c.devices.length}
                </span>
              ))}
              <span className="ml-auto flex flex-wrap gap-2 text-[11px] font-bold">
                {faulty > 0 && <span className="text-rose-600">{faulty} máy có sự cố</span>}
                {overdue > 0 && <span className="text-rose-600">{overdue} máy quá hạn bảo trì</span>}
                {soon > 0 && <span className="text-amber-600">{soon} máy sắp đến hạn</span>}
                {running > 0 && <span className="text-blue-600">{running} việc đang mở</span>}
              </span>
            </button>

            {isOpen && (
              <div className="p-4 pt-0 space-y-4">
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={primary} disabled={!visits || !g.devices.length} onClick={() => startVisit(g.name, g.devices)}>
                    + Tạo đợt lắp đặt / bảo trì
                  </button>
                  <button type="button" className={ghost} onClick={() => p.onAddDevice(g.key ? g.name : "", g.devices[0]?.department ?? "")}>
                    + Thêm thiết bị
                  </button>
                </div>

                {g.devices.length === 0 && <p className="text-xs text-slate-400">Chưa có thiết bị nào trong danh bạ của khách hàng này.</p>}
                {[...cats.values()].map((c) => (
                  <div key={c.key}>
                    <h4 className="mb-1 text-xs font-bold">
                      <span className={`px-2 py-0.5 rounded border ${c.badge}`}>{c.name}</span> <span className="text-slate-500">{c.devices.length} máy</span>
                    </h4>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                            {["Thiết bị", "Số serial", "Khoa / phòng", "Ngày lắp", "Hạn bảo hành", "Bảo trì tiếp theo", "Tình trạng", ""].map((h) => (
                              <th key={h} className="py-2 pr-3 font-bold">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {c.devices.map((d) => {
                            const st = DEVICE_STATUS[d.status] ?? DEVICE_STATUS.HOAT_DONG_TOT;
                            const ms = maintenanceState(d.nextMaintenanceDate, today);
                            return (
                              <tr key={d.id}>
                                <td className="py-2 pr-3">
                                  <b className="text-slate-900 dark:text-white">{d.deviceName}</b>
                                  <div className="text-[11px] text-slate-400 font-mono">
                                    {d.model} · {d.deviceCode}
                                  </div>
                                </td>
                                <td className="py-2 pr-3 font-mono font-bold whitespace-nowrap">{d.serialNumber}</td>
                                <td className="py-2 pr-3">{d.department}</td>
                                <td className="py-2 pr-3 whitespace-nowrap">{d.installationDate}</td>
                                <td className="py-2 pr-3 whitespace-nowrap">{d.warrantyExpiry}</td>
                                <td className={`py-2 pr-3 whitespace-nowrap font-bold ${ms === "OVERDUE" ? "text-rose-600" : ms === "SOON" ? "text-amber-600" : ""}`}>
                                  {d.nextMaintenanceDate || "—"}
                                  {ms === "OVERDUE" && " (quá hạn)"}
                                </td>
                                <td className="py-2 pr-3 whitespace-nowrap">
                                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${st[1]}`}>{st[0]}</span>
                                </td>
                                <td className="py-2 whitespace-nowrap space-x-1 text-right">
                                  <button type="button" className={ghost} disabled={!visits} onClick={() => startVisit(g.name, [d])}>
                                    Tạo đợt
                                  </button>
                                  <button type="button" className={ghost} onClick={() => p.onReportFault(d.id)}>
                                    Báo lỗi
                                  </button>
                                  <button type="button" className={ghost} onClick={() => p.onEditDevice(d)}>
                                    Sửa
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}

                {(myVisits.length > 0 || myTickets.length > 0) && (
                  <div>
                    <h4 className="mb-1 text-xs font-bold text-slate-700 dark:text-slate-300">Lịch sử làm việc tại khách hàng</h4>
                    <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      {myVisits.map((v) => (
                        <li key={v.id}>
                          <button
                            type="button"
                            onClick={() => setVisitId(v.id)}
                            className="w-full py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-left cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40"
                          >
                            <span className="font-mono font-bold text-blue-600 dark:text-blue-400">{v.code}</span>
                            <b>{v.title}</b>
                            <span className="text-slate-500">
                              {v.scheduledDate} · {v.assignedEngineer || "chưa giao"}
                            </span>
                            <span className="text-slate-500">
                              {doneCount(v)}/{v.machines.length} máy · {v.attachments.length} hồ sơ
                            </span>
                            <span className={`ml-auto font-bold ${v.status === "DONE" ? "text-emerald-600" : "text-amber-600"}`}>
                              {v.status === "DONE" ? `Hoàn thành ${v.completedDate ?? ""}` : "Đang làm"}
                            </span>
                          </button>
                        </li>
                      ))}
                      {myTickets.map((t) => (
                        <li key={t.id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="font-mono font-bold text-slate-500">{t.code}</span>
                          <span>
                            {t.type === "SUA_CHUA_SU_CO" ? "Sửa chữa" : "Bảo trì"}: {t.deviceName} · <span className="font-mono">{t.serialNumber}</span>
                          </span>
                          <span className="text-slate-500">
                            {t.scheduledDate} · {t.assignedEngineer || "chưa giao"}
                          </span>
                          <span className={`ml-auto font-bold ${t.status === "HOAN_THANH" ? "text-emerald-600" : "text-amber-600"}`}>
                            {t.status === "HOAN_THANH" ? `Hoàn thành ${t.completedDate ?? ""}` : "Đang làm"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}

      {form && (
        <Modal isOpen onClose={() => setForm(null)} title={`Đợt làm việc tại ${form.hospitalName}`} size="2xl">
          <form onSubmit={createVisit} className="space-y-3 text-xs">
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="space-y-1 font-bold">
                Loại việc
                <select className={input} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as ServiceVisit["type"] })}>
                  {Object.entries(VISIT_TYPE).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 font-bold">
                Ngày làm *
                <input type="date" required className={input} value={form.scheduledDate} onChange={(e) => setForm({ ...form, scheduledDate: e.target.value })} />
              </label>
              <label className="space-y-1 font-bold">
                Tên đợt
                <input
                  className={input}
                  value={form.title}
                  placeholder={`${VISIT_TYPE[form.type]} – ${form.hospitalName}`}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                />
              </label>
              <label className="space-y-1 font-bold">
                Kỹ sư phụ trách *
                <select required className={input} value={form.assignedEngineer} onChange={(e) => setForm({ ...form, assignedEngineer: e.target.value })}>
                  <option value="">Chọn kỹ sư</option>
                  {p.engineers.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="block space-y-1 font-bold">
              Ghi chú
              <textarea rows={2} className={input} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </label>
            <fieldset className="space-y-1">
              <legend className="font-bold mb-1">
                Máy trong đợt này ({form.ids.length}/{formDevices.length})
              </legend>
              <div className="flex gap-2">
                <button type="button" className={ghost} onClick={() => setForm({ ...form, ids: formDevices.map((d) => d.id) })}>
                  Chọn tất cả
                </button>
                <button type="button" className={ghost} onClick={() => setForm({ ...form, ids: [] })}>
                  Bỏ chọn
                </button>
              </div>
              <div className="max-h-56 overflow-y-auto">
                {formDevices.map((d) => (
                  <label key={d.id} className="flex items-center gap-2 py-1">
                    <input
                      type="checkbox"
                      checked={form.ids.includes(d.id)}
                      onChange={(e) => setForm({ ...form, ids: e.target.checked ? [...form.ids, d.id] : form.ids.filter((x) => x !== d.id) })}
                    />
                    <span>
                      {d.deviceName} · <span className="font-mono">{d.serialNumber}</span> · {d.department}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex justify-end gap-2">
              <button type="button" className={ghost} onClick={() => setForm(null)}>
                Hủy
              </button>
              <button type="submit" className={primary} disabled={busy || !form.ids.length}>
                Tạo đợt ({form.ids.length} máy)
              </button>
            </div>
          </form>
        </Modal>
      )}

      {visit && (
        <Modal isOpen onClose={() => setVisitId(null)} title={`${visit.code} — ${visit.title}`} size="3xl">
          <div className="space-y-4 text-xs" data-no-dirty>
            <p className="text-slate-600 dark:text-slate-300">
              {VISIT_TYPE[visit.type]} · {visit.hospitalName} · Ngày {visit.scheduledDate} · Kỹ sư: <b>{visit.assignedEngineer || "chưa giao"}</b>
              {visit.status === "DONE" && (
                <b className="text-emerald-600">
                  {" "}
                  · Hoàn thành {visit.completedDate} bởi {visit.completedBy}
                </b>
              )}
            </p>
            {visit.notes && <p>{visit.notes}</p>}
            <div className="space-y-1">
              <h4 className="font-bold">Hồ sơ chung của cả đợt</h4>
              {fileRow(visit, null)}
            </div>
            <div className="space-y-2">
              <h4 className="font-bold">
                Từng máy ({doneCount(visit)}/{visit.machines.length})
              </h4>
              {visit.machines.map((m) => {
                const set = (patch: Partial<typeof m>) =>
                  change({ ...visit, machines: visit.machines.map((x) => (x.deviceId === m.deviceId ? { ...x, ...patch } : x)) });
                return (
                  <div key={m.deviceId} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <b>{m.deviceName}</b>
                      <span className="font-mono text-slate-500">
                        {m.model} · {m.serialNumber}
                      </span>
                      <select
                        aria-label={`Kết quả ${m.serialNumber}`}
                        className={`${input} !w-32 ml-auto`}
                        disabled={busy || visit.status === "DONE"}
                        value={m.result}
                        onChange={(e) => set({ result: e.target.value as typeof m.result })}
                      >
                        {Object.entries(RESULT).map(([k, l]) => (
                          <option key={k} value={k}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </div>
                    <input
                      className={input}
                      placeholder="Ghi chú kết quả máy này"
                      defaultValue={m.note ?? ""}
                      disabled={visit.status === "DONE"}
                      onBlur={(e) => {
                        if (e.target.value !== (m.note ?? "")) set({ note: e.target.value });
                      }}
                    />
                    {fileRow(visit, m.deviceId)}
                  </div>
                );
              })}
            </div>
            {visit.status === "OPEN" && (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {visitPending && <span className="text-slate-500">Chọn kết quả cho tất cả máy để hoàn thành đợt.</span>}
                <button
                  type="button"
                  disabled={busy}
                  className={`${ghost} !text-rose-600`}
                  onClick={async () => {
                    if (!window.confirm(`Xóa ${visit.code}? Hồ sơ đính kèm trong đợt này cũng mất khỏi danh sách.`)) return;
                    if (await saveVisits(list.filter((v) => v.id !== visit.id))) setVisitId(null);
                  }}
                >
                  Xóa đợt
                </button>
                <button type="button" className={primary} onClick={() => finish(visit)} disabled={busy || visitPending}>
                  ✓ Hoàn thành đợt
                </button>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
