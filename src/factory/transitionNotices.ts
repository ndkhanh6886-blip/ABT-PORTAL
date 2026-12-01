// Workflow-step notices of the Khối Kỹ thuật – Nhà máy (see TRANSITION_NOTICES): one outbox handler per step.
import { notifyUsers, usersWithPermission, usersWithPermissionAnywhere } from "./core/notifications";
import { getMachine } from "./core/stateMachine";
import { onEvent } from "./core/worker";
import { TRANSITION_NOTICES, transitionNoticeType } from "./noticeMatrix";
// the machines behind the notices (registered on import)
import "./rd/ideas";
import "./rd/projects";
import "./rd/eln";
import "./rd/transfer";
import "./rd/software";
import "./rd/workPlans";
import "./oligo/batches";
import "./oligo/sequences";
import "./device/models";
import "./device/assembly";
import "./device/serviceTickets";
import "./device/subcontract";
import "./kit/bomRouting";
import "./kit/ordersEbr";
import "./qms/qcTests";
import "./qms/ncr";
import "./qms/documents";
import "./inv/lots";
import "./purchase/requests";

const TAB: Record<string, string> = {
  "Nghiên cứu R&D": "factory-rd",
  "Tổng hợp Oligo": "factory-oligo",
  "Kỹ thuật – Thiết bị": "factory-device",
  "Sản xuất Kit": "factory-kit",
  "QA/QC": "factory-qa",
  "Kho Nhà máy": "factory-warehouse",
  "Mua hàng Nhà máy": "factory-purchase",
};

const ENTITY_SUBTAB: Record<string, string> = {
  rd_idea: "ideas",
  rd_project_gate: "projects",
  rd_project: "projects",
  rd_experiment: "eln",
  rd_tech_transfer: "transfer",
  work_plan: "projects",
  synthesis_batch: "batches",
  oligo_sequence: "post",
  device_eco: "models",
  device_model_revision: "models",
  device_order: "assembly",
  device_unit: "assembly",
  device_service_ticket: "service",
  device_subcontract_order: "subcontract",
  rd_sw_problem: "rd_transfer",
  rd_sw_validation: "rd_transfer",
  kit_bom: "bom",
  kit_routing: "bom",
  kit_production_step: "orders",
  kit_production_order: "orders",
  qc_test: "tests",
  ncr: "ncr",
  qms_controlled_document: "methods",
  lot: "stock",
  purchase_request: "requests",
};

for (const n of TRANSITION_NOTICES) {
  onEvent(`${n.entity}.${n.action}`, async (tx, ev) => {
    const machine = getMachine(n.entity);
    if (!machine) return;
    const row = (await tx.query(`SELECT * FROM ${machine.table} WHERE id = $1`, [ev.payload.id])).rows[0];
    if (!row) return;
    const scope = await machine.scopeOf?.(row, tx);
    const users = scope ? await usersWithPermission(tx, n.notify, scope) : await usersWithPermissionAnywhere(tx, n.notify);
    const label = row.code ?? row.serial_no ?? row.lot_no ?? row.batch_code ?? row.order_code ?? row.ticket_code ?? row.doc_code ?? row.name ?? row.title ?? "";
    const directAssignee = n.entity === "device_unit" && n.action === "to_fqc" ? Number(row.fqc_assignee_id ?? 0) : 0;
    const targetId =
      n.entity === "rd_project_gate" && row.project_id
        ? String(row.project_id)
        : n.entity === "kit_production_step" && row.order_id
        ? String(row.order_id)
        : String(row.id);
    const tabKey = TAB[n.dept];
    const subTabKey = ENTITY_SUBTAB[n.entity];
    const linkUrl = tabKey
      ? `/?tab=${tabKey}${subTabKey ? `&sub=${subTabKey}` : ""}&id=${encodeURIComponent(targetId)}${label ? `&code=${encodeURIComponent(String(label))}` : ""}`
      : null;
    await notifyUsers(
      tx,
      users.filter((u) => u !== ev.payload.by && (!directAssignee || u !== directAssignee)),
      {
        type: transitionNoticeType(n.entity, n.action),
        title: label ? `${n.name}: ${label}` : n.name,
        body: row.title && row.title !== label ? row.title : null,
        entityType: n.entity,
        entityId: targetId,
        orgUnitId: scope ?? null,
        link: linkUrl,
        sourceKey: `notice_${ev.id}`,
      }
    );
  });
}
