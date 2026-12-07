"use client";

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ArrowRightLeft, Boxes, FileStack, PackagePlus, ShoppingCart } from "lucide-react";
import { api, fmtDate, fmtQty } from "../api";
import { Button, Card, DetailModal, Empty, ErrorNote, Field, inputClass, StatusBadge, Table } from "../ui";
import { openExcelImportTemplate } from "../import/FactoryExcelImportModule";
import { CatalogItemCombobox, type CatalogMasterItemOption } from "./CatalogItemCombobox";
import { DocumentDetail, REASON_VI_LABEL, renderWarehouseFlow } from "./DocumentsView";
import { getPoTrackingMeta } from "../purchase/poTracking";
import { StockCategoryBadge, type StockItemGroup } from "./StockView";
import { DepartmentWorkTasksBar } from "@/frontend/components/DepartmentWorkTasksBar";

const MODULE_IMPORT_TARGET: Record<"RD" | "KIT" | "OLIGO" | "DEVICE" | "QMS", { deptCode: string; warehouseCode: string; taskDeptCode: string }> = {
  OLIGO: { deptCode: "P-OLIGO", warehouseCode: "KHO-OLIGO", taskDeptCode: "Tổng Hợp Oligo" },
  KIT: { deptCode: "P-KIT", warehouseCode: "KHO-KIT", taskDeptCode: "Sản Xuất Kit" },
  RD: { deptCode: "P-RD", warehouseCode: "KHO-RD", taskDeptCode: "Nghiên Cứu R&D" },
  DEVICE: { deptCode: "P-DEVICE", warehouseCode: "KHO-TONG", taskDeptCode: "Kỹ Thuật – Thiết Bị" },
  QMS: { deptCode: "P-QA", warehouseCode: "KHO-QA", taskDeptCode: "QA/QC" },
};

interface WarehouseItem {
  id: string;
  code: string;
  name: string;
  purpose?: string;
  owner_org_unit_id?: string;
  owner_name?: string;
  owner_module_key?: string;
}

interface PrReasonOption {
  id: string;
  category: string;
  label: string;
  value: string;
  entity_type?: string;
  entity_id?: string;
}

interface PrOption {
  id: string;
  code: string;
  name: string;
  module_key?: string;
  warehouses: { id: string; code: string; name: string }[];
  reasons?: PrReasonOption[];
}

type CatalogMasterItem = CatalogMasterItemOption;

interface PrDraftLine {
  mode: "CATALOG" | "NEW" | "OLIGO";
  item_id: string;
  label: string;
  new_item_code: string;
  new_item_name: string;
  mfr_code?: string;
  mfr_name?: string;
  mfr_brand?: string;
  item_type: "RAW_MATERIAL" | "REAGENT" | "CONSUMABLE" | "COMPONENT" | "OLIGO_SERVICE";
  qty: string;
  uom: string;
  est_price: string;
  notes: string;
  oligo_name?: string;
  oligo_sequence?: string;
  oligo_role?: "PRIMER" | "PROBE" | "AMPLICON_LINEAR" | "AMPLICON_PLASMID";
  oligo_scale?: "25NMOL" | "50NMOL" | "100NMOL" | "200NMOL" | "250NMOL" | "500NMOL" | "1000NMOL";
  oligo_purification?: "DESALT" | "OPC" | "HPLC" | "PAGE" | "PCR_GEL" | "PLASMID_DESALT";
  oligo_format?: "LYOPHILIZED" | "LIQUID_100UM" | "LIQUID_10UM";
}

const DEFAULT_UOM_GROUPS: Array<{ group: string; items: Array<{ code: string; label: string }> }> = [
  {
    group: "📦 Đóng gói & Vật chứa Lab",
    items: [
      { code: "Hộp", label: "Hộp" },
      { code: "Lọ", label: "Lọ (Vial)" },
      { code: "Chai", label: "Chai (Bottle)" },
      { code: "Tube", label: "Tube (Ống)" },
      { code: "Ống", label: "Ống" },
      { code: "Bộ", label: "Bộ (Set)" },
      { code: "Kit", label: "Kit" },
      { code: "Gói", label: "Gói (Pack)" },
      { code: "Túi", label: "Túi (Bag)" },
      { code: "Bịch", label: "Bịch" },
      { code: "Thùng", label: "Thùng (Carton)" },
      { code: "Đĩa", label: "Đĩa (Plate)" },
      { code: "Well", label: "Giếng (Well)" },
      { code: "Cột", label: "Cột (Column)" },
    ],
  },
  {
    group: "💧 Thể tích (Chất lỏng / Dung dịch)",
    items: [
      { code: "mL", label: "mL (Mililít)" },
      { code: "µL", label: "µL (Microlít)" },
      { code: "L", label: "L (Lít)" },
    ],
  },
  {
    group: "⚖️ Khối lượng (Hóa chất rắn / Bột)",
    items: [
      { code: "g", label: "g (Gam)" },
      { code: "mg", label: "mg (Miligam)" },
      { code: "µg", label: "µg (Microgam)" },
      { code: "kg", label: "kg (Kilôgam)" },
    ],
  },
  {
    group: "🧬 Sinh học phân tử & Hoạt độ",
    items: [
      { code: "Rxn", label: "Rxn (Phản ứng)" },
      { code: "Test", label: "Test (Xét nghiệm)" },
      { code: "nmol", label: "nmol (Nanomol)" },
      { code: "µmol", label: "µmol (Micromol)" },
      { code: "pmol", label: "pmol (Picomol)" },
      { code: "OD", label: "OD (Mật độ quang)" },
      { code: "U", label: "U (Unit Enzyme)" },
      { code: "kU", label: "kU (1000 Unit)" },
    ],
  },
  {
    group: "⚙️ Thiết bị, Linh kiện & Vật tư",
    items: [
      { code: "Cái", label: "Cái" },
      { code: "Chiếc", label: "Chiếc" },
      { code: "pcs", label: "pcs (Pieces)" },
      { code: "Cuộn", label: "Cuộn (Roll)" },
      { code: "Tấm", label: "Tấm (Sheet)" },
      { code: "Cây", label: "Cây" },
      { code: "m", label: "m (Mét)" },
      { code: "cm", label: "cm" },
      { code: "mm", label: "mm" },
    ],
  },
];

const DEFAULT_UOM_SUGGESTIONS = DEFAULT_UOM_GROUPS.flatMap((g) => g.items.map((i) => i.code));

function createEmptyPrLine(mode: "CATALOG" | "NEW" | "OLIGO" = "CATALOG", idx = 1): PrDraftLine {
  return {
    mode,
    item_id: "",
    label: "",
    new_item_code: "",
    new_item_name: "",
    mfr_code: "",
    mfr_name: "",
    mfr_brand: "",
    item_type: mode === "OLIGO" ? "OLIGO_SERVICE" : "RAW_MATERIAL",
    qty: "1",
    uom: mode === "OLIGO" ? "Ống" : "Hộp",
    est_price: "",
    notes: "",
    oligo_name: mode === "OLIGO" ? `PRIMER-${idx}` : "",
    oligo_sequence: "",
    oligo_role: "PRIMER",
    oligo_scale: "200NMOL",
    oligo_purification: "OPC",
    oligo_format: "LYOPHILIZED",
  };
}

function countOligoBasesSimple(seq?: string): number {
  if (!seq) return 0;
  return seq
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\/[^/]*\//g, "")
    .replace(/[^A-Za-z]/g, "").length;
}

function buildOligoPrLinePayload(l: PrDraftLine) {
  const seqName = (l.oligo_name || l.new_item_name || "Oligo-1").trim();
  const seqStr = (l.oligo_sequence || "").trim().replace(/\s+/g, "");
  const role = l.oligo_role || "PRIMER";
  const scale = l.oligo_scale || "200NMOL";
  const purif = l.oligo_purification || "OPC";
  const format = l.oligo_format || "LYOPHILIZED";
  const roleLabel =
    role === "PROBE"
      ? "Probe"
      : role === "AMPLICON_PLASMID"
      ? "Amplicon Plasmid"
      : role === "AMPLICON_LINEAR"
      ? "Amplicon Linear"
      : "Primer";
  const purifLabel =
    purif === "PCR_GEL"
      ? "Kit PCR/Gel"
      : purif === "PLASMID_DESALT"
      ? "Tách chiết Plasmid+Desalt"
      : purif;
  const itemName = `[OLIGO] ${seqName} (${roleLabel} · ${scale} · ${purifLabel})`;
  const tag = `[OLIGO_SEQ: name=${seqName} | seq=${seqStr} | role=${role} | scale=${scale} | purif=${purif} | format=${format}]`;
  const notes = l.notes.trim() ? `${tag} ${l.notes.trim()}` : tag;
  return {
    item_id: null,
    new_item_code: l.new_item_code.trim() || null,
    new_item_name: itemName.slice(0, 250),
    item_type: "OLIGO_SERVICE" as const,
    notes: notes.slice(0, 500),
  };
}

interface StockRow {
  id: string;
  item_id: string;
  location_id: string;
  lot_id: string | null;
  item_code: string;
  item_name: string;
  item_type?: string;
  item_group?: "RAW" | "SEMI_FINISHED" | "FINISHED";
  base_uom: string;
  lot_code: string | null;
  lot_status: string | null;
  expiry_date: string | null;
  warehouse_code: string;
  location_code: string;
  qty_on_hand: string;
  qty_available: string;
}

interface StockGroupCounts {
  total_lots: number;
  total_items: number;
  raw_lots: number;
  raw_items: number;
  semi_lots: number;
  semi_items: number;
  finished_lots: number;
  finished_items: number;
}

export function DeptMaterialActionBar({
  moduleKey,
  deptLabel,
  defaultReasonPlaceholder,
}: {
  moduleKey: "RD" | "KIT" | "OLIGO" | "DEVICE" | "QMS";
  deptLabel: string;
  defaultReasonPlaceholder?: string;
}) {
  const qc = useQueryClient();
  const [panel, setPanel] = useState<"none" | "stock" | "history" | "transfer" | "requisition" | "pr">("none");
  const [historyFlow, setHistoryFlow] = useState<"" | "PURCHASE_IN" | "SUPPLY_TRANSFER" | "PRODUCTION_OUT">("");
  const [historyQ, setHistoryQ] = useState("");
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);

  const warehouses = useQuery({
    queryKey: ["factory", "warehouses"],
    queryFn: () => api<WarehouseItem[]>("/api/factory/master/warehouses"),
  });

  const centralWarehouse = React.useMemo(
    () =>
      (warehouses.data ?? []).find((w) => w.code === "KHO-TONG") ??
      (warehouses.data ?? []).find((w) => `${w.code} ${w.name}`.toUpperCase().includes("TỔNG")) ??
      null,
    [warehouses.data]
  );

  const deptWarehouses = (warehouses.data ?? []).filter((w) => {
    if (w.owner_module_key === moduleKey) return true;
    const text = `${w.code} ${w.name} ${w.owner_name ?? ""}`.toUpperCase();
    if (moduleKey === "RD") return text.includes("RD") || text.includes("R&D") || text.includes("NGHIÊN CỨU");
    if (moduleKey === "KIT") return text.includes("KIT");
    if (moduleKey === "OLIGO") return text.includes("OLIGO");
    if (moduleKey === "DEVICE") return text.includes("DEV") || text.includes("THIẾT BỊ") || text.includes("KỸ THUẬT");
    if (moduleKey === "QMS") return text.includes("QC") || text.includes("QA");
    return false;
  });

  const activeDeptWhId = deptWarehouses[0]?.id ?? "";
  const [selectedWhId, setSelectedWhId] = useState("");
  const currentWhId = selectedWhId || activeDeptWhId;

  // Quick Stock View state
  const [stockQ, setStockQ] = useState("");
  const [stockGroup, setStockGroup] = useState<StockItemGroup>("");
  const deptStock = useQuery({
    queryKey: ["factory", "dept-quick-stock", currentWhId, stockQ, stockGroup],
    queryFn: () =>
      api<{ rows: StockRow[]; total: number; group_counts?: StockGroupCounts }>(
        `/api/factory/inv/stock?page_size=25${currentWhId ? `&warehouse_id=${currentWhId}` : ""}${stockGroup ? `&item_group=${stockGroup}` : ""}${stockQ.trim() ? `&q=${encodeURIComponent(stockQ.trim())}` : ""}`
      ),
    enabled: panel === "stock" || panel === "requisition",
  });

  // Quick Department Warehouse Receipt / Issue / Supply History
  const deptHistory = useQuery({
    queryKey: ["factory", "dept-quick-history", currentWhId, historyFlow, historyQ],
    queryFn: () =>
      api<{ rows: any[]; total: number }>(
        `/api/factory/inv/documents?view=ledger&page_size=30${currentWhId ? `&warehouse_id=${currentWhId}` : ""}${historyFlow ? `&flow=${historyFlow}` : ""}${historyQ.trim() ? `&q=${encodeURIComponent(historyQ.trim())}` : ""}`
      ),
    enabled: panel === "history",
  });

  // Quick Inter-Warehouse Transfer (Kho Trung Tâm KHO-TONG -> Kho Phòng Ban) state
  const GENERAL_USAGE_PRESETS = React.useMemo(
    () => [
      `Dự trữ & sử dụng chung tại ${deptLabel} (Chưa có Lệnh SX / Dự án cụ thể)`,
      `Bổ sung tồn kho nhánh ${deptLabel} để sử dụng thường xuyên`,
      `Pha chế dung dịch đệm / Bán thành phẩm / Hóa chất dùng chung tại ${deptLabel}`,
      `Chuẩn bị vật tư tiêu hao / Thử nghiệm & đánh giá nội bộ ${deptLabel}`,
    ],
    [deptLabel]
  );
  const [transferSrcWhId, setTransferSrcWhId] = useState("");
  const [transferDstWhId, setTransferDstWhId] = useState("");
  const effectiveTransferSrcWhId = transferSrcWhId || centralWarehouse?.id || "";
  const effectiveTransferDstWhId =
    transferDstWhId ||
    activeDeptWhId ||
    (warehouses.data ?? []).find((w) => w.id !== effectiveTransferSrcWhId)?.id ||
    "";
  const [transferReasonPreset, setTransferReasonPreset] = useState<string>("__GENERAL_0__");
  const [transferNotes, setTransferNotes] = useState<string>(
    () => `Dự trữ & sử dụng chung tại ${deptLabel} (Chưa có Lệnh SX / Dự án cụ thể)`
  );
  const [transferPickQ, setTransferPickQ] = useState("");
  const [transferLines, setTransferLines] = useState<{ row: StockRow; qty: string }[]>([]);
  const [transferSuccessMsg, setTransferSuccessMsg] = useState<string | null>(null);

  const transferStockPick = useQuery({
    queryKey: ["factory", "stock", "quick-transfer-pick", effectiveTransferSrcWhId, transferPickQ],
    queryFn: () =>
      api<{ rows: StockRow[] }>(
        `/api/factory/inv/stock?warehouse_id=${effectiveTransferSrcWhId}&status=RELEASED&page_size=25${
          transferPickQ.trim() ? `&q=${encodeURIComponent(transferPickQ.trim())}` : ""
        }`
      ),
    enabled: panel === "transfer" && Boolean(effectiveTransferSrcWhId) && Boolean(transferPickQ.trim()),
  });

  const hubTransferOverview = useQuery({
    queryKey: ["factory", "warehouse-hub-ops"],
    queryFn: () =>
      api<{
        can_approve_transfer?: boolean;
        pending_transfer_requests?: {
          id: string;
          code: string;
          status: string;
          created_at: string;
          notes: string | null;
          source_warehouse_code: string;
          target_warehouse_ids?: string[];
          target_warehouse_codes?: string[];
          created_by_name: string | null;
          line_summaries: string[];
        }[];
      }>("/api/factory/inv/ops"),
    enabled: panel === "transfer" || panel === "history",
  });

  const deptPendingTransfers = React.useMemo(() => {
    const all = hubTransferOverview.data?.pending_transfer_requests ?? [];
    const deptWhIds = new Set(deptWarehouses.map((w) => w.id));
    const deptWhCodes = new Set(deptWarehouses.map((w) => w.code));
    if (deptWhIds.size === 0 && deptWhCodes.size === 0) return all;
    return all.filter(
      (t) =>
        (t.target_warehouse_ids ?? []).some((id) => deptWhIds.has(id)) ||
        (t.target_warehouse_codes ?? []).some((code) => deptWhCodes.has(code))
    );
  }, [hubTransferOverview.data?.pending_transfer_requests, deptWarehouses]);

  const postTransferMut = useMutation({
    mutationFn: async () => {
      const validLines = transferLines
        .map((l) => ({
          item_id: l.row.item_id,
          lot_id: l.row.lot_id,
          qty: Number(String(l.qty || "").replace(",", ".")),
        }))
        .filter((l) => l.qty > 0);
      return api<{
        document: { code: string };
        status?: "DRAFT" | "POSTED";
        pending_approval?: boolean;
        from_warehouse: string;
        to_warehouse: string;
        lines_count?: number;
      }>("/api/factory/inv/ops", {
        method: "POST",
        idempotent: true,
        json: {
          op: "dispatch_inter_warehouse",
          source_warehouse_id: effectiveTransferSrcWhId,
          target_warehouse_id: effectiveTransferDstWhId,
          lines: validLines,
          auto_post: false,
          notes:
            transferNotes.trim() ||
            `Đề xuất chuyển NVL từ Kho Trung Tâm về Kho ${deptLabel} (Dự trữ / sử dụng chung, chưa gắn Lệnh SX / Dự án cụ thể)`,
        },
      });
    },
    onSuccess: (res) => {
      const docCode = res.document?.code || "Phiếu mới";
      setTransferLines([]);
      setTransferPickQ("");
      setTransferSuccessMsg(
        `⏳ Đã gửi Phiếu đề xuất chuyển kho ${docCode} (${res.from_warehouse} ➔ ${res.to_warehouse}). Phiếu đang ở trạng thái CHỜ THỦ KHO / TRƯỞNG PHÒNG CUNG ỨNG DUYỆT XUẤT KHO.`
      );
      qc.invalidateQueries({ queryKey: ["factory", "warehouse-hub-ops"] });
      qc.invalidateQueries({ queryKey: ["factory", "supply-chain-ops"] });
      qc.invalidateQueries({ queryKey: ["factory", "stock"] });
      qc.invalidateQueries({ queryKey: ["factory", "dept-quick-stock"] });
      qc.invalidateQueries({ queryKey: ["factory", "dept-quick-history"] });
      qc.invalidateQueries({ queryKey: ["factory", "documents"] });
    },
  });

  const approveTransferMut = useMutation({
    mutationFn: (document_id: string) =>
      api<{ code: string }>("/api/factory/inv/ops", {
        method: "POST",
        idempotent: true,
        json: { op: "approve_transfer_request", document_id },
      }),
    onSuccess: (res) => {
      setTransferSuccessMsg(`✅ Thủ kho / Cung ứng đã phê duyệt & xuất cấp phát phiếu ${res.code} về kho phòng ban!`);
      qc.invalidateQueries({ queryKey: ["factory", "warehouse-hub-ops"] });
      qc.invalidateQueries({ queryKey: ["factory", "supply-chain-ops"] });
      qc.invalidateQueries({ queryKey: ["factory", "stock"] });
      qc.invalidateQueries({ queryKey: ["factory", "dept-quick-stock"] });
      qc.invalidateQueries({ queryKey: ["factory", "dept-quick-history"] });
      qc.invalidateQueries({ queryKey: ["factory", "documents"] });
    },
  });

  const rejectTransferMut = useMutation({
    mutationFn: (payload: { document_id: string; reason?: string }) =>
      api<{ code: string }>("/api/factory/inv/ops", {
        method: "POST",
        idempotent: true,
        json: { op: "reject_transfer_request", ...payload },
      }),
    onSuccess: (res) => {
      setTransferSuccessMsg(`Đã hủy / từ chối phiếu yêu cầu chuyển kho ${res.code}.`);
      qc.invalidateQueries({ queryKey: ["factory", "warehouse-hub-ops"] });
      qc.invalidateQueries({ queryKey: ["factory", "supply-chain-ops"] });
      qc.invalidateQueries({ queryKey: ["factory", "dept-quick-history"] });
      qc.invalidateQueries({ queryKey: ["factory", "documents"] });
    },
  });

  // Quick Issue / Requisition state
  const [issueWhId, setIssueWhId] = useState("");
  const targetIssueWhId = issueWhId || currentWhId || warehouses.data?.[0]?.id || "";
  const [issueReason, setIssueReason] = useState(moduleKey === "RD" ? "RND" : moduleKey === "QMS" ? "QC_SAMPLE" : "PRODUCTION");
  const [issueNotes, setIssueNotes] = useState(
    () => `Dự trữ & sử dụng chung tại ${deptLabel} (Chưa có Lệnh SX / Dự án cụ thể)`
  );
  const [issuePickQ, setIssuePickQ] = useState("");
  const [issueLines, setIssueLines] = useState<{ row: StockRow; qty: string }[]>([]);

  const issueStockPick = useQuery({
    queryKey: ["factory", "stock", "quick-issue-pick", targetIssueWhId, issuePickQ],
    queryFn: () =>
      api<{ rows: StockRow[] }>(
        `/api/factory/inv/stock?warehouse_id=${targetIssueWhId}&status=RELEASED&page_size=20${issuePickQ.trim() ? `&q=${encodeURIComponent(issuePickQ.trim())}` : ""}`
      ),
    enabled: panel === "requisition" && Boolean(targetIssueWhId) && Boolean(issuePickQ.trim()),
  });

  const postIssueMut = useMutation({
    mutationFn: () =>
      api("/api/factory/inv/documents", {
        method: "POST",
        idempotent: true,
        json: {
          doc_type: "ISSUE",
          reason_code: issueReason,
          warehouse_id: targetIssueWhId,
          notes: issueNotes || `Xuất sử dụng tại ${deptLabel}`,
          post: true,
          lines: issueLines.map((l) => ({
            item_id: l.row.item_id,
            lot_id: l.row.lot_id,
            from_location_id: l.row.location_id,
            qty: Number(l.qty.replace(",", ".")),
            uom: l.row.base_uom,
          })),
        },
      }),
    onSuccess: () => {
      setIssueLines([]);
      setIssueNotes("");
      qc.invalidateQueries({ queryKey: ["factory", "stock"] });
      qc.invalidateQueries({ queryKey: ["factory", "dept-quick-stock"] });
      qc.invalidateQueries({ queryKey: ["factory", "documents"] });
      setPanel("none");
    },
  });

  // Quick PR (Purchase Requisition) state
  const prOptions = useQuery({
    queryKey: ["factory", "pr-options"],
    queryFn: () => api<PrOption[]>("/api/factory/purchase/request-options"),
    enabled: panel === "pr" || panel === "transfer" || panel === "requisition",
  });
  const uoms = useQuery({
    queryKey: ["factory", "uoms"],
    queryFn: () => api<{ code: string }[]>("/api/factory/master/uoms"),
    enabled: panel === "pr",
  });
  const deptScopeParam = moduleKey === "QMS" ? "QA" : moduleKey;
  const allCatalogItems = useQuery({
    queryKey: ["factory", "items", "pr-catalog-dept", deptScopeParam],
    queryFn: () =>
      api<{ rows: CatalogMasterItem[]; total: number }>(`/api/factory/master/items?page_size=2000&status=ACTIVE&dept_scope=${deptScopeParam}`),
    enabled: panel === "pr",
  });
  const [prSubTab, setPrSubTab] = useState<"create" | "list">("list");
  const [prListFilter, setPrListFilter] = useState<"ALL" | "OPEN" | "ORDERED" | "DONE" | "REJECTED">("ALL");
  const [prListSearch, setPrListSearch] = useState("");
  const [selectedPrId, setSelectedPrId] = useState<string | null>(null);
  const [justSubmittedPrCode, setJustSubmittedPrCode] = useState<string | null>(null);

  const [prOrgUnitId, setPrOrgUnitId] = useState("");
  const [prWhId, setPrWhId] = useState("");
  const [prNeededBy, setPrNeededBy] = useState("");
  const [prReasonPreset, setPrReasonPreset] = useState("");
  const [prReason, setPrReason] = useState("");
  const [prPurposeEntityType, setPrPurposeEntityType] = useState<string | null>(null);
  const [prPurposeEntityId, setPrPurposeEntityId] = useState<string | null>(null);
  const [prLines, setPrLines] = useState<PrDraftLine[]>(() => [createEmptyPrLine("CATALOG")]);

  interface DeptPrRow {
    id: string;
    code: string;
    org_unit_id: string;
    org_unit_name: string;
    warehouse_code: string;
    status: string;
    est_total: string;
    needed_by: string | null;
    reason: string;
    requires_bod: boolean;
    created_at: string;
    requester_name: string | null;
    line_count: number;
    ordered_line_count?: number;
    received_line_count?: number;
    po_codes?: string[];
    latest_po_status?: string | null;
    latest_po_tracking_stage?: string | null;
    latest_po_mfr_sent_date?: string | null;
    latest_po_tracking_note?: string | null;
    expected_date?: string | null;
    item_summary?: string;
  }

  interface DeptPrDetail extends DeptPrRow {
    warehouse_name?: string;
    approver_name?: string | null;
    lines: Array<{
      id: string;
      line_no: number;
      item_id: string;
      item_code: string;
      item_name: string;
      qty: string;
      uom: string;
      est_price: string | null;
      qty_ordered: string;
      qty_received?: string;
      notes: string | null;
      linked_po_code?: string | null;
      linked_po_status?: string | null;
      linked_po_expected_date?: string | null;
      linked_po_tracking_stage?: string | null;
      linked_po_mfr_sent_date?: string | null;
      linked_po_mfr_code?: string | null;
      linked_po_tracking_note?: string | null;
      linked_mo_code?: string | null;
      linked_mo_status?: string | null;
    }>;
  }

  const deptPrs = useQuery({
    queryKey: ["factory", "dept-prs", moduleKey, prOrgUnitId],
    queryFn: () => {
      const qs = prOrgUnitId ? `?org_unit_id=${encodeURIComponent(prOrgUnitId)}` : "";
      return api<DeptPrRow[]>(`/api/factory/purchase/requests${qs}`);
    },
    enabled: panel === "pr" && Boolean(prOrgUnitId),
    refetchInterval: panel === "pr" ? 30_000 : false,
  });

  const prDetail = useQuery({
    queryKey: ["factory", "dept-pr-detail", selectedPrId],
    queryFn: () => api<DeptPrDetail>(`/api/factory/purchase/requests/${selectedPrId}`),
    enabled: Boolean(selectedPrId),
  });

  React.useEffect(() => {
    if (!prOptions.data?.length || prOrgUnitId) return;
    const matched = prOptions.data.find((o) => {
      const t = `${o.code} ${o.name} ${o.module_key ?? ""}`.toUpperCase();
      if (moduleKey === "RD") return t.includes("RD") || t.includes("R&D") || t.includes("NGHIÊN CỨU");
      if (moduleKey === "KIT") return t.includes("KIT");
      if (moduleKey === "OLIGO") return t.includes("OLIGO");
      if (moduleKey === "DEVICE") return t.includes("DEV") || t.includes("THIẾT BỊ") || t.includes("KỸ THUẬT");
      if (moduleKey === "QMS") return t.includes("QC") || t.includes("QA") || t.includes("QMS");
      return false;
    }) ?? prOptions.data[0];
    if (matched) {
      setPrOrgUnitId(matched.id);
      if (matched.warehouses[0]) setPrWhId(matched.warehouses[0].id);
      if (!prReason && matched.reasons?.[0]) {
        setPrReasonPreset(matched.reasons[0].id);
        setPrReason(matched.reasons[0].value);
        setPrPurposeEntityType(matched.reasons[0].entity_type ?? null);
        setPrPurposeEntityId(matched.reasons[0].entity_id ?? null);
      }
    }
  }, [prOptions.data, prOrgUnitId, moduleKey, prReason]);

  const mergedUomOptions = React.useMemo(() => {
    const fromDb = (uoms.data ?? []).map((u) => u.code);
    return Array.from(new Set([...fromDb, ...DEFAULT_UOM_SUGGESTIONS]));
  }, [uoms.data]);

  const updatePrLine = (idx: number, patch: Partial<PrDraftLine>) => {
    setPrLines((prev) => prev.map((item, j) => (j === idx ? { ...item, ...patch } : item)));
  };

  const validPrLines = prLines.filter((l) => {
    const q = Number(String(l.qty || "").replace(",", "."));
    if (!(q > 0)) return false;
    if (l.mode === "CATALOG") return Boolean(l.item_id);
    if (l.mode === "OLIGO") {
      return Boolean((l.oligo_name || "").trim() && countOligoBasesSimple(l.oligo_sequence) >= 4);
    }
    return Boolean(l.new_item_name.trim() || l.new_item_code.trim());
  });

  const createPrMut = useMutation({
    mutationFn: () =>
      api<{ id: string; code: string }>("/api/factory/purchase/requests", {
        method: "POST",
        idempotent: true,
        json: {
          org_unit_id: prOrgUnitId,
          target_warehouse_id: prWhId,
          needed_by: prNeededBy || null,
          reason: prReason.trim(),
          purpose_entity_type: prPurposeEntityType,
          purpose_entity_id: prPurposeEntityId,
          auto_submit: true,
          lines: validPrLines.map((l) => {
            if (l.mode === "OLIGO") {
              const oligoPayload = buildOligoPrLinePayload(l);
              return {
                ...oligoPayload,
                qty: Number(l.qty.replace(",", ".")),
                uom: l.uom || "Ống",
                est_price: l.est_price ? Number(l.est_price) : null,
              };
            }
            return {
              item_id: l.mode === "CATALOG" ? l.item_id : null,
              new_item_code: l.mode === "NEW" ? l.new_item_code.trim() || null : null,
              new_item_name: l.mode === "NEW" ? l.new_item_name.trim() || null : null,
              mfr_code: (l.mfr_code || "").trim() || null,
              mfr_name: (l.mfr_name || "").trim() || null,
              mfr_brand: (l.mfr_brand || "").trim() || null,
              item_type: l.mode === "NEW" ? l.item_type : null,
              qty: Number(l.qty.replace(",", ".")),
              uom: l.uom || "Hộp",
              est_price: l.est_price ? Number(l.est_price) : null,
              notes: l.notes.trim() || null,
            };
          }),
        },
      }),
    onSuccess: (created) => {
      setPrLines([createEmptyPrLine("CATALOG")]);
      qc.invalidateQueries({ queryKey: ["factory", "prs"] });
      qc.invalidateQueries({ queryKey: ["factory", "dept-prs"] });
      qc.invalidateQueries({ queryKey: ["factory", "items"] });
      setJustSubmittedPrCode(created?.code ?? "PR mới");
      setPrSubTab("list");
    },
  });

  const selectedPrUnit = prOptions.data?.find((o) => o.id === prOrgUnitId);
  const groupedReasons = React.useMemo(() => {
    const groups = new Map<string, PrReasonOption[]>();
    for (const r of selectedPrUnit?.reasons ?? []) {
      const list = groups.get(r.category) ?? [];
      list.push(r);
      groups.set(r.category, list);
    }
    return Array.from(groups.entries());
  }, [selectedPrUnit]);

  const navigateToHub = (tab: "factory-warehouse" | "factory-purchase" | "factory-import") => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("tbr-navigate", { detail: { tab } }));
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <Boxes className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="font-semibold text-slate-600 dark:text-slate-300">Kho {deptLabel}:</span>
          {deptWarehouses.length > 0 ? (
            deptWarehouses.map((w) => (
              <span
                key={w.id}
                className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300"
              >
                {w.code}
              </span>
            ))
          ) : (
            <span className="text-slate-400">Kho Nhà Máy</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPanel(panel === "stock" ? "none" : "stock")}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
              panel === "stock"
                ? "bg-sky-600 text-white"
                : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700"
            }`}
          >
            <Boxes className="w-3.5 h-3.5" />
            Tồn kho phòng
          </button>

          <button
            type="button"
            onClick={() => setPanel(panel === "history" ? "none" : "history")}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
              panel === "history"
                ? "bg-sky-600 text-white"
                : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700"
            }`}
          >
            <FileStack className="w-3.5 h-3.5" />
            Lịch sử kho
          </button>

          <button
            type="button"
            onClick={() => setPanel(panel === "requisition" ? "none" : "requisition")}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold transition-colors cursor-pointer ${
              panel === "requisition"
                ? "bg-emerald-600 text-white"
                : "bg-white dark:bg-slate-800 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/50"
            }`}
            title="Xuất tiêu hao nguyên vật liệu đang có sẵn tại kho nhánh của phòng ban"
          >
            <PackagePlus className="w-3.5 h-3.5" />
            Xuất sử dụng
          </button>

          <button
            type="button"
            onClick={() => setPanel(panel === "pr" ? "none" : "pr")}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold transition-colors cursor-pointer ${
              panel === "pr"
                ? "bg-sky-600 text-white"
                : "bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800 hover:bg-sky-100 dark:hover:bg-sky-900/50"
            }`}
            title="Lập đề nghị cấp / mua vật tư tập trung gửi về Cung ứng & Kho"
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            Đề nghị cấp / Mua (PR)
          </button>

          <button
            type="button"
            onClick={() => {
              const t = MODULE_IMPORT_TARGET[moduleKey];
              openExcelImportTemplate({
                templateKey: "INVENTORY_STOCK",
                deptFilter: t.deptCode,
                targetDeptCode: t.deptCode,
                targetWarehouseCode: t.warehouseCode,
              });
            }}
            className="flex items-center gap-1 px-2 py-1 rounded-lg font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            title="Mở Trung tâm Nhập liệu Excel & Biểu mẫu chuẩn"
          >
            Nhập Excel <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Bảng quản lý Công việc Phòng & Của tôi (liên thông 2 chiều với tab Điều Hành & Nhật ký Daily) */}
      <DepartmentWorkTasksBar
        deptCode={MODULE_IMPORT_TARGET[moduleKey].taskDeptCode}
        deptLabel={deptLabel}
      />

      {/* 1. Quick Department Stock Lookup Drawer */}
      {panel === "stock" && (
        <Card
          title={`Tồn kho khả dụng — ${deptLabel}`}
          actions={<Button variant="ghost" onClick={() => setPanel("none")}>Đóng</Button>}
        >
          <div className="flex flex-wrap items-center gap-1.5 mb-2.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mr-1">Phân loại:</span>
            <button
              type="button"
              onClick={() => setStockGroup("")}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                stockGroup === ""
                  ? "bg-slate-800 text-white border-slate-800 dark:bg-slate-100 dark:text-slate-900"
                  : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100"
              }`}
            >
              Tất cả{deptStock.data?.group_counts ? ` (${deptStock.data.group_counts.total_lots})` : ""}
            </button>
            <button
              type="button"
              onClick={() => setStockGroup("RAW")}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                stockGroup === "RAW"
                  ? "bg-sky-700 text-white border-sky-700"
                  : "bg-white dark:bg-slate-800 text-sky-800 dark:text-sky-300 border-sky-200 dark:border-sky-800/70 hover:bg-sky-50"
              }`}
            >
              🧪 Nguyên liệu{deptStock.data?.group_counts ? ` (${deptStock.data.group_counts.raw_lots})` : ""}
            </button>
            <button
              type="button"
              onClick={() => setStockGroup("SEMI_FINISHED")}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                stockGroup === "SEMI_FINISHED"
                  ? "bg-violet-700 text-white border-violet-700"
                  : "bg-white dark:bg-slate-800 text-violet-800 dark:text-violet-300 border-violet-200 dark:border-violet-800/70 hover:bg-violet-50"
              }`}
            >
              ⚗️ Bán thành phẩm{deptStock.data?.group_counts ? ` (${deptStock.data.group_counts.semi_lots})` : ""}
            </button>
            <button
              type="button"
              onClick={() => setStockGroup("FINISHED")}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                stockGroup === "FINISHED"
                  ? "bg-emerald-700 text-white border-emerald-700"
                  : "bg-white dark:bg-slate-800 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70 hover:bg-emerald-50"
              }`}
            >
              📦 Thành phẩm{deptStock.data?.group_counts ? ` (${deptStock.data.group_counts.finished_lots})` : ""}
            </button>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 mb-3">
            <select
              className={inputClass}
              value={currentWhId}
              onChange={(e) => setSelectedWhId(e.target.value)}
            >
              <option value="">Tất cả kho được phép xem</option>
              {(warehouses.data ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))}
            </select>
            <input
              className={inputClass}
              placeholder="Gõ tìm nhanh tên hóa chất, mã vật tư, số lô..."
              value={stockQ}
              onChange={(e) => setStockQ(e.target.value)}
            />
          </div>
          <ErrorNote error={deptStock.error} />
          {deptStock.data?.rows.length === 0 && <Empty>Không có lô tồn kho nào khớp bộ lọc.</Empty>}
          {deptStock.data && deptStock.data.rows.length > 0 && (
            <Table head={["Số lô", "Trạng thái", "Hạn dùng", "Kho · Vị trí", "Tồn", "Khả dụng", "Lịch sử"]}>
              {deptStock.data.rows.map((r, idx) => {
                const rows = deptStock.data!.rows;
                const prevRow = idx > 0 ? rows[idx - 1] : null;
                const isFirstOfItemGroup = !prevRow || prevRow.item_id !== r.item_id;
                let itemGroupLotCount = 0;
                let itemGroupTotalAvail = 0;
                if (isFirstOfItemGroup) {
                  for (let j = idx; j < rows.length && rows[j].item_id === r.item_id; j++) {
                    itemGroupLotCount += 1;
                    itemGroupTotalAvail += Number(rows[j].qty_available) || 0;
                  }
                }
                return (
                  <React.Fragment key={r.id}>
                    {isFirstOfItemGroup && (
                      <tr className="bg-slate-100/85 dark:bg-slate-800/75 border-t-2 border-slate-200 dark:border-slate-700">
                        <td colSpan={7} className="py-1.5 px-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <span className="font-mono font-extrabold text-xs px-2 py-0.5 rounded-md bg-sky-100 dark:bg-sky-950 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800 shrink-0">
                                {r.item_code}
                              </span>
                              <span className="font-bold text-xs text-slate-900 dark:text-slate-100 break-words">
                                {r.item_name}
                              </span>
                              <StockCategoryBadge itemType={r.item_type} itemGroup={r.item_group} />
                            </div>
                            {itemGroupLotCount > 1 && (
                              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0">
                                {itemGroupLotCount} lô · Tổng khả dụng: <b className="text-emerald-700 dark:text-emerald-400">{fmtQty(String(itemGroupTotalAvail))} {r.base_uom}</b>
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                    <tr>
                      <td className="py-1.5 pl-3 pr-3 font-mono text-xs whitespace-nowrap">{r.lot_code ?? "—"}</td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{r.lot_status ? <StatusBadge status={r.lot_status} /> : "—"}</td>
                      <td className="py-1.5 pr-3 text-xs whitespace-nowrap">{fmtDate(r.expiry_date)}</td>
                      <td className="py-1.5 pr-3 text-xs whitespace-nowrap">{r.warehouse_code} · {r.location_code}</td>
                      <td className="py-1.5 pr-3 text-right text-xs whitespace-nowrap">{fmtQty(r.qty_on_hand)} {r.base_uom}</td>
                      <td className="py-1.5 pr-3 text-right text-xs font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                        {fmtQty(r.qty_available)} {r.base_uom}
                      </td>
                      <td className="py-1.5 pr-2 text-xs whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setHistoryQ(r.item_code);
                            setPanel("history");
                          }}
                          className="text-indigo-600 dark:text-indigo-400 font-bold hover:underline cursor-pointer"
                        >
                          📜 Lịch sử
                        </button>
                      </td>
                    </tr>
                  </React.Fragment>
                );
              })}
            </Table>
          )}
        </Card>
      )}

      {/* 1B. Quick Department Warehouse Receipt / Supply / Issue History Drawer */}
      {panel === "history" && (
        <div className="space-y-3">
          {selectedDocId && (
            <DetailModal onClose={() => setSelectedDocId(null)}>
              <DocumentDetail key={selectedDocId} id={selectedDocId} onClose={() => setSelectedDocId(null)} />
            </DetailModal>
          )}
          <Card
            title={`📜 Phiếu Nhập / Xuất & Lịch sử Cấp phát Kho — ${deptLabel}`}
            actions={<Button variant="ghost" onClick={() => setPanel("none")}>Đóng</Button>}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setHistoryFlow("")}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    historyFlow === ""
                      ? "bg-indigo-700 text-white border-indigo-700"
                      : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                  }`}
                >
                  📋 Tất cả giao dịch
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryFlow("SUPPLY_TRANSFER")}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    historyFlow === "SUPPLY_TRANSFER"
                      ? "bg-sky-700 text-white border-sky-700"
                      : "bg-white dark:bg-slate-800 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800"
                  }`}
                >
                  🚚 Lịch sử Cấp phát (Kho Tổng ➔ Kho Phòng)
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryFlow("PURCHASE_IN")}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    historyFlow === "PURCHASE_IN"
                      ? "bg-emerald-700 text-white border-emerald-700"
                      : "bg-white dark:bg-slate-800 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800"
                  }`}
                >
                  📥 Nhập mua hàng / Pha chế mới
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryFlow("PRODUCTION_OUT")}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    historyFlow === "PRODUCTION_OUT"
                      ? "bg-rose-700 text-white border-rose-700"
                      : "bg-white dark:bg-slate-800 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800"
                  }`}
                >
                  📤 Phiếu Xuất tiêu hao tại phòng
                </button>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2 mb-3">
              <select
                className={inputClass}
                value={currentWhId}
                onChange={(e) => setSelectedWhId(e.target.value)}
              >
                <option value="">🌐 Tất cả các kho (Tra cứu cả Kho Tổng &amp; Kho Phòng)</option>
                {(warehouses.data ?? []).map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </select>
              <input
                className={inputClass}
                placeholder="🔍 Tìm mã vật tư, tên hóa chất, số lô, mã phiếu..."
                value={historyQ}
                onChange={(e) => setHistoryQ(e.target.value)}
              />
            </div>

            <ErrorNote error={deptHistory.error} />
            {deptHistory.data?.rows.length === 0 && (
              <Empty>Chưa có lịch sử phiếu nhập / cấp phát / phiếu xuất nào khớp bộ lọc.</Empty>
            )}
            {deptHistory.data && deptHistory.data.rows.length > 0 && (
              <Table
                head={[
                  "Ngày giờ",
                  "Mã phiếu",
                  "Nghiệp vụ",
                  "Vật tư / Hóa chất",
                  "Số lô",
                  "Từ Kho ➔ Đến Kho",
                  "Số lượng",
                  "Người thực hiện",
                ]}
              >
                {deptHistory.data.rows.map((mv) => (
                  <tr
                    key={mv.line_id}
                    onClick={() => setSelectedDocId(mv.document_id)}
                    className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 text-xs align-top"
                  >
                    <td className="py-2 pr-3 whitespace-nowrap text-slate-500">
                      {new Date(mv.occurred_at).toLocaleString("vi-VN", {
                        timeZone: "Asia/Ho_Chi_Minh",
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </td>
                    <td className="py-2 pr-3 font-mono font-bold text-sky-700 dark:text-sky-400 whitespace-nowrap">
                      {mv.document_code}
                    </td>
                    <td className="py-2 pr-3">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {REASON_VI_LABEL[mv.reason_code] ?? mv.reason_code}
                      </div>
                      {mv.notes && <div className="text-[11px] text-slate-500">{mv.notes}</div>}
                    </td>
                    <td className="py-2 pr-3">
                      <b>{mv.item_code}</b> — {mv.item_name}
                    </td>
                    <td className="py-2 pr-3 font-mono">{mv.lot_code ?? "—"}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {renderWarehouseFlow(mv.doc_type, mv.doc_warehouse_code, mv)}
                    </td>
                    <td
                      className={`py-2 pr-3 font-mono font-bold whitespace-nowrap ${
                        mv.doc_type === "RECEIPT" || mv.doc_type === "RETURN"
                          ? "text-emerald-700 dark:text-emerald-400"
                          : mv.doc_type === "ISSUE"
                            ? "text-rose-700 dark:text-rose-400"
                            : "text-sky-700 dark:text-sky-400"
                      }`}
                    >
                      {mv.doc_type === "RECEIPT" || mv.doc_type === "RETURN"
                        ? "+"
                        : mv.doc_type === "ISSUE"
                          ? "-"
                          : "➔ "}
                      {fmtQty(mv.qty)} {mv.uom}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">{mv.performed_by_name ?? "Hệ thống"}</td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        </div>
      )}

      {/* 2A. Quick Inter-Warehouse Material Transfer Drawer (Kho Trung Tâm KHO-TONG -> Kho Phòng Ban) */}
      {panel === "transfer" && (
        <Card
          title={`🚚 Đề xuất chuyển nguyên vật liệu từ Kho Trung Tâm về Kho ${deptLabel} (Chờ Thủ kho / Trưởng phòng Cung ứng duyệt)`}
          actions={<Button variant="ghost" onClick={() => setPanel("none")}>Đóng</Button>}
        >
          <form
            className="flex flex-col gap-3 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              setTransferSuccessMsg(null);
              postTransferMut.mutate();
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-teal-50/80 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800/80">
              <div className="text-[11px] text-teal-900 dark:text-teal-200">
                🔒 <b>Quy trình kiểm soát Kho Tổng (KHO-TONG ➔ Kho Phòng Ban):</b> Khi phòng ban gửi đề xuất chuyển kho tại đây, hệ thống sẽ tạo <b>Phiếu yêu cầu chuyển kho (Chờ duyệt)</b>. Tồn Kho Tổng chỉ được xuất chuyển sang <b>Kho nhánh {deptLabel}</b> sau khi <b>Thủ kho</b> hoặc <b>Trưởng bộ phận Cung ứng Kho</b> phê duyệt xuất cấp phát.
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPanel("requisition")}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white dark:bg-slate-800 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-50 cursor-pointer"
                >
                  📤 Chuyển sang Xuất tiêu hao tại kho
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!prReason || prReason.includes("[MO") || prReason.includes("[PRJ")) {
                      setPrReason(transferNotes);
                      setPrPurposeEntityType(null);
                      setPrPurposeEntityId(null);
                    }
                    setPanel("pr");
                  }}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white dark:bg-slate-800 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-50 cursor-pointer"
                >
                  🛒 Kho Tổng hết hàng? Lập Đề nghị mua (PR)
                </button>
              </div>
            </div>

            {deptPendingTransfers.length > 0 && (
              <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-amber-900 dark:text-amber-200 text-xs">
                    ⏳ Phiếu yêu cầu chuyển kho từ Kho Tổng đang chờ Thủ kho / Trưởng phòng Cung ứng duyệt ({deptPendingTransfers.length} phiếu)
                  </span>
                  {!hubTransferOverview.data?.can_approve_transfer && (
                    <span className="text-[11px] text-amber-700 dark:text-amber-300">
                      Liên hệ Thủ kho hoặc Trưởng phòng Cung ứng để phê duyệt xuất kho
                    </span>
                  )}
                </div>
                <Table head={["Mã phiếu", "Người đề xuất", "Chi tiết vật tư & Lô đề xuất chuyển", "Lý do / Mục đích", "Trạng thái", "Thao tác"]}>
                  {deptPendingTransfers.map((t) => (
                    <tr key={t.id}>
                      <td className="py-1.5 pr-3 font-mono font-bold text-sky-700 dark:text-sky-400 whitespace-nowrap">{t.code}</td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{t.created_by_name ?? "Nhân sự phòng"}</td>
                      <td className="py-1.5 pr-3 text-xs font-mono">{t.line_summaries.join(" · ")}</td>
                      <td className="py-1.5 pr-3 text-xs text-slate-600 dark:text-slate-300">{t.notes ?? "—"}</td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">
                        <StatusBadge status="QUARANTINE" label="Chờ Thủ kho / Cung ứng duyệt" />
                      </td>
                      <td className="py-1.5 pr-2 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {hubTransferOverview.data?.can_approve_transfer && (
                            <Button
                              type="button"
                              onClick={() => approveTransferMut.mutate(t.id)}
                              disabled={approveTransferMut.isPending}
                            >
                              ✅ Duyệt &amp; Xuất kho
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => rejectTransferMut.mutate({ document_id: t.id, reason: "Hủy yêu cầu chuyển kho" })}
                            disabled={rejectTransferMut.isPending}
                          >
                            ✕ Hủy phiếu
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </Table>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-12">
              <div className="lg:col-span-3">
                <Field label="Từ Kho nguồn (Kho Trung Tâm) *">
                  <select
                    className={inputClass}
                    value={effectiveTransferSrcWhId}
                    onChange={(e) => {
                      setTransferSrcWhId(e.target.value);
                      setTransferLines([]);
                    }}
                    required
                  >
                    {(warehouses.data ?? []).map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} — {w.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="lg:col-span-3">
                <Field label="Về Kho nhánh Phòng ban nhận *">
                  <select
                    className={inputClass}
                    value={effectiveTransferDstWhId}
                    onChange={(e) => setTransferDstWhId(e.target.value)}
                    required
                  >
                    {(warehouses.data ?? [])
                      .filter((w) => w.id !== effectiveTransferSrcWhId)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.code} — {w.name}
                        </option>
                      ))}
                  </select>
                </Field>
              </div>

              <div className="lg:col-span-6">
                <Field label="Chọn nhanh Mục đích chuyển kho (Không bắt buộc có Lệnh SX / Dự án) *">
                  <select
                    className={inputClass}
                    value={transferReasonPreset}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTransferReasonPreset(val);
                      if (val.startsWith("__GENERAL_")) {
                        const idx = Number(val.replace("__GENERAL_", "").replace("__", ""));
                        if (GENERAL_USAGE_PRESETS[idx]) {
                          setTransferNotes(GENERAL_USAGE_PRESETS[idx]);
                        }
                        return;
                      }
                      const found = selectedPrUnit?.reasons?.find((r) => r.id === val);
                      if (found) {
                        setTransferNotes(found.value);
                      }
                    }}
                  >
                    <optgroup label="📦 Dự trữ & Sử dụng chung tại phòng ban (Chưa có Lệnh SX / Dự án cụ thể)">
                      {GENERAL_USAGE_PRESETS.map((text, idx) => (
                        <option key={idx} value={`__GENERAL_${idx}__`}>
                          📦 {text}
                        </option>
                      ))}
                    </optgroup>
                    {groupedReasons.map(([cat, items]) => (
                      <optgroup key={cat} label={cat}>
                        {items.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    <option value="__CUSTOM__">✍️ Tự gõ lý do / mục đích khác ở ô bên dưới...</option>
                  </select>
                </Field>
              </div>
            </div>

            <div>
              <Field label="Chi tiết Lý do / Ghi chú phiếu chuyển kho * (Mặc định: Dự trữ & sử dụng chung tại phòng ban)">
                <input
                  className={inputClass}
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  placeholder={`VD: Dự trữ & sử dụng chung tại ${deptLabel} (Chưa có Lệnh SX / Dự án cụ thể)...`}
                  required
                />
              </Field>
            </div>

            <div>
              <Field label="Tìm & bấm chọn lô nguyên vật liệu đã duyệt (RELEASED) tại Kho Trung Tâm để chuyển về kho phòng:">
                <input
                  className={inputClass}
                  placeholder="🔍 Gõ mã vật tư, tên hóa chất, số lô trong Kho Trung Tâm rồi bấm vào dòng bên dưới để thêm..."
                  value={transferPickQ}
                  onChange={(e) => setTransferPickQ(e.target.value)}
                />
              </Field>
              {transferPickQ.trim().length > 0 && (
                <ul className="mt-1 max-h-44 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800 text-xs divide-y divide-slate-100 dark:divide-slate-800/60">
                  {transferStockPick.isLoading && (
                    <li className="px-3 py-2 text-slate-400">Đang tìm lô khả dụng tại kho nguồn…</li>
                  )}
                  {!transferStockPick.isLoading && transferStockPick.data?.rows.length === 0 && (
                    <li className="px-3 py-2 text-slate-500">
                      Không tìm thấy lô khả dụng (RELEASED) nào tại kho nguồn khớp từ khóa.
                    </li>
                  )}
                  {transferStockPick.data?.rows.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        className="w-full text-left px-3 py-1.5 hover:bg-teal-50 dark:hover:bg-teal-950/40 cursor-pointer flex flex-wrap items-center justify-between gap-2"
                        onClick={() => {
                          setTransferLines((prev) =>
                            prev.some((x) => x.row.id === r.id) ? prev : [...prev, { row: r, qty: "1" }]
                          );
                        }}
                      >
                        <span>
                          <b>{r.item_code}</b> — {r.item_name} · Lô <span className="font-mono font-semibold">{r.lot_code ?? "—"}</span> ({r.warehouse_code} · {r.location_code})
                          {r.expiry_date ? ` · HSD: ${fmtDate(r.expiry_date)}` : ""}
                        </span>
                        <span className="font-bold text-teal-700 dark:text-teal-400">
                          Khả dụng: {fmtQty(r.qty_available)} {r.base_uom} ＋ Chọn
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {transferLines.length > 0 && (
              <Table head={["Nguyên vật liệu · Lô · Vị trí tại Kho nguồn", "Số lượng chuyển về Kho phòng", ""]}>
                {transferLines.map((l, idx) => (
                  <tr key={l.row.id}>
                    <td className="py-1.5 pr-3">
                      <b>{l.row.item_code}</b> — {l.row.item_name} · Lô <span className="font-mono">{l.row.lot_code ?? "—"}</span> ({l.row.warehouse_code} · {l.row.location_code})
                    </td>
                    <td className="py-1.5 pr-3 w-48">
                      <div className="flex items-center gap-1.5">
                        <input
                          className={inputClass}
                          inputMode="decimal"
                          placeholder={`Tối đa ${fmtQty(l.row.qty_available)}`}
                          value={l.qty}
                          onChange={(e) =>
                            setTransferLines(
                              transferLines.map((item, j) => (j === idx ? { ...item, qty: e.target.value } : item))
                            )
                          }
                          required
                        />
                        <span className="text-[11px] font-semibold text-slate-500 whitespace-nowrap">
                          / {fmtQty(l.row.qty_available)} {l.row.base_uom}
                        </span>
                      </div>
                    </td>
                    <td className="py-1.5 pr-3 text-right">
                      <button
                        type="button"
                        className="text-rose-600 font-bold cursor-pointer"
                        onClick={() => setTransferLines(transferLines.filter((_, j) => j !== idx))}
                      >
                        Xóa
                      </button>
                    </td>
                  </tr>
                ))}
              </Table>
            )}

            {transferSuccessMsg && (
              <div className="px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 font-semibold">
                ✅ {transferSuccessMsg}
              </div>
            )}
            <ErrorNote error={postTransferMut.error ?? approveTransferMut.error ?? rejectTransferMut.error} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setPanel("none")}>Hủy</Button>
              <Button
                type="submit"
                disabled={
                  postTransferMut.isPending ||
                  transferLines.length === 0 ||
                  !effectiveTransferSrcWhId ||
                  !effectiveTransferDstWhId ||
                  effectiveTransferSrcWhId === effectiveTransferDstWhId
                }
              >
                {postTransferMut.isPending
                  ? "Đang gửi yêu cầu…"
                  : `📨 Gửi yêu cầu chuyển kho chờ Thủ kho / Cung ứng duyệt (${transferLines.length} dòng)`}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* 2B. Quick Material Issue / Consumption Drawer */}
      {panel === "requisition" && (
        <Card
          title={`Lập phiếu xuất / lĩnh vật tư nhanh (${deptLabel})`}
          actions={<Button variant="ghost" onClick={() => setPanel("none")}>Đóng</Button>}
        >
          <form
            className="flex flex-col gap-3 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              postIssueMut.mutate();
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/70">
              <span className="text-[11px] text-emerald-900 dark:text-emerald-200">
                💡 <b>Xuất tiêu hao tại kho phòng:</b> Ghi nhận vật tư đang có sẵn tại kho nhánh {deptLabel} xuất ra sử dụng ngay. Nếu kho phòng chưa có sẵn vật tư (cần cấp từ Kho Tổng, luân chuyển từ kho phòng khác, pha chế mới hoặc mua ngoài), hãy bấm nút bên phải:
              </span>
              <button
                type="button"
                onClick={() => setPanel("pr")}
                className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-600 hover:bg-amber-700 text-white cursor-pointer"
              >
                🛒 + Đề nghị cấp / Mua vật tư (PR)
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Kho xuất *">
                <select className={inputClass} value={targetIssueWhId} onChange={(e) => { setIssueWhId(e.target.value); setIssueLines([]); }}>
                  {(warehouses.data ?? []).map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Mục đích xuất *">
                <select className={inputClass} value={issueReason} onChange={(e) => setIssueReason(e.target.value)}>
                  <option value="PRODUCTION">Xuất cho sản xuất / pha chế / sử dụng tại phòng</option>
                  <option value="RND">Xuất cho nghiên cứu R&amp;D / thử nghiệm</option>
                  <option value="QC_SAMPLE">Xuất mẫu kiểm nghiệm QC/QA</option>
                  <option value="OTHER">Sử dụng chung / Mục đích khác (Chưa gắn Lệnh SX)</option>
                </select>
              </Field>
              <Field label="Chọn nhanh Lý do (Không bắt buộc có Lệnh SX / Dự án)">
                <select
                  className={inputClass}
                  value=""
                  onChange={(e) => {
                    if (e.target.value) setIssueNotes(e.target.value);
                  }}
                >
                  <option value="">-- Chọn nhanh lý do sử dụng chung hoặc Lệnh SX / Dự án --</option>
                  <optgroup label="📦 Sử dụng chung (Chưa có Lệnh SX / Dự án cụ thể)">
                    {GENERAL_USAGE_PRESETS.map((text, idx) => (
                      <option key={idx} value={text}>
                        📦 {text}
                      </option>
                    ))}
                  </optgroup>
                  {groupedReasons.map(([cat, items]) => (
                    <optgroup key={cat} label={cat}>
                      {items.map((r) => (
                        <option key={r.id} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </Field>
            </div>

            <div>
              <Field label="Lý do xuất / Ghi chú mục đích sử dụng (Hoặc Mã Lệnh SX / Dự án nếu có) *">
                <input
                  className={inputClass}
                  value={issueNotes}
                  onChange={(e) => setIssueNotes(e.target.value)}
                  placeholder={defaultReasonPlaceholder ?? `VD: Sử dụng chung tại ${deptLabel} (Chưa có Lệnh SX / Dự án cụ thể)...`}
                  required
                />
              </Field>
            </div>

            <div>
              <input
                className={inputClass}
                placeholder="Tìm lô đã duyệt (RELEASED) trong kho rồi bấm để chọn xuất..."
                value={issuePickQ}
                onChange={(e) => setIssuePickQ(e.target.value)}
              />
              {issuePickQ.trim().length > 0 && (
                <ul className="mt-1 max-h-40 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800 text-xs divide-y divide-slate-100 dark:divide-slate-800/60">
                  {issueStockPick.isLoading && (
                    <li className="px-3 py-2 text-slate-400">Đang tìm lô khả dụng…</li>
                  )}
                  {!issueStockPick.isLoading && issueStockPick.data?.rows.length === 0 && (
                    <li className="px-3 py-2 text-slate-500">
                      Không tìm thấy lô khả dụng (RELEASED) nào khớp từ khóa.
                    </li>
                  )}
                  {issueStockPick.data?.rows.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        className="w-full text-left px-3 py-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                        onClick={() => setIssueLines([...issueLines, { row: r, qty: "" }])}
                      >
                        <b>{r.item_code}</b> — {r.item_name} · Lô <span className="font-mono">{r.lot_code ?? "—"}</span> ({r.location_code}) · Khả dụng: <b>{fmtQty(r.qty_available)} {r.base_uom}</b>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {issueLines.length > 0 && (
              <Table head={["Vật tư · Lô · Vị trí", "Số lượng xuất", ""]}>
                {issueLines.map((l, idx) => (
                  <tr key={idx}>
                    <td className="py-1.5 pr-3">
                      <b>{l.row.item_code}</b> — {l.row.item_name} · Lô <span className="font-mono">{l.row.lot_code ?? "—"}</span> ({l.row.location_code})
                    </td>
                    <td className="py-1.5 pr-3 w-40">
                      <input
                        className={inputClass}
                        inputMode="decimal"
                        placeholder={`Tối đa ${fmtQty(l.row.qty_available)} ${l.row.base_uom}`}
                        value={l.qty}
                        onChange={(e) =>
                          setIssueLines(issueLines.map((item, j) => (j === idx ? { ...item, qty: e.target.value } : item)))
                        }
                        required
                      />
                    </td>
                    <td className="py-1.5 pr-3 text-right">
                      <button
                        type="button"
                        className="text-rose-600 cursor-pointer"
                        onClick={() => setIssueLines(issueLines.filter((_, j) => j !== idx))}
                      >
                        Xóa
                      </button>
                    </td>
                  </tr>
                ))}
              </Table>
            )}

            <ErrorNote error={postIssueMut.error} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setPanel("none")}>Hủy</Button>
              <Button type="submit" disabled={postIssueMut.isPending || issueLines.length === 0}>
                {postIssueMut.isPending ? "Đang ghi sổ…" : "Ghi sổ phiếu xuất"}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* 3. Contextual Quick Purchase Requisition (PR) Drawer */}
      {panel === "pr" && (
        <Card
          title={`Đề nghị cấp / Mua nguyên vật liệu (PR) — ${deptLabel}`}
          actions={
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPrSubTab("list")}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  prSubTab === "list"
                    ? "bg-sky-600 text-white border-sky-600"
                    : "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50"
                }`}
              >
                📋 Theo dõi PR đã gửi ({deptPrs.data?.length ?? 0})
              </button>
              <button
                type="button"
                onClick={() => {
                  setJustSubmittedPrCode(null);
                  setPrSubTab("create");
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  prSubTab === "create"
                    ? "bg-emerald-600 text-white border-emerald-600"
                    : "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50"
                }`}
              >
                ➕ Lập đề nghị mới
              </button>
              <Button variant="ghost" onClick={() => setPanel("none")}>Đóng</Button>
            </div>
          }
        >
          {justSubmittedPrCode && (
            <div className="mb-3 p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-2">
              <span>
                ✅ Đã gửi đề nghị mua <b className="font-mono">{justSubmittedPrCode}</b> sang <b>Phòng Cung ứng &amp; Kho</b>. Tiến độ duyệt, lập PO và nhận hàng sẽ tự động cập nhật ngay tại bảng bên dưới.
              </span>
              <button
                type="button"
                onClick={() => setJustSubmittedPrCode(null)}
                className="text-[11px] font-bold text-emerald-700 hover:underline cursor-pointer shrink-0"
              >
                Ẩn
              </button>
            </div>
          )}

          {prSubTab === "list" ? (
            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { key: "ALL", label: "Tất cả" },
                      { key: "OPEN", label: "⏳ Chờ duyệt / Chờ PO" },
                      { key: "ORDERED", label: "🚚 Đã lập PO / Đang giao" },
                      { key: "DONE", label: "✅ Đã nhận / Đóng" },
                      { key: "REJECTED", label: "❌ Từ chối / Hủy" },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setPrListFilter(f.key)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                        prListFilter === f.key
                          ? "bg-slate-800 text-white border-slate-800 dark:bg-slate-100 dark:text-slate-900"
                          : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    className={`${inputClass} w-56`}
                    placeholder="Tìm mã PR, tên vật tư, lý do..."
                    value={prListSearch}
                    onChange={(e) => setPrListSearch(e.target.value)}
                  />
                  <Button type="button" variant="ghost" onClick={() => deptPrs.refetch()}>
                    ↻ Làm mới
                  </Button>
                </div>
              </div>

              <ErrorNote error={deptPrs.error} />
              {deptPrs.isLoading && (
                <div className="py-6 text-center text-slate-500">Đang tải danh sách đề nghị cấp / mua...</div>
              )}
              {!deptPrs.isLoading && (() => {
                const q = prListSearch.trim().toLowerCase();
                const filtered = (deptPrs.data ?? []).filter((r) => {
                  const allReceived = r.line_count > 0 && Number(r.received_line_count ?? 0) >= r.line_count;
                  if (prListFilter === "OPEN" && !["DRAFT", "SUBMITTED", "PENDING_BOD", "APPROVED"].includes(r.status)) return false;
                  if (prListFilter === "ORDERED" && !(r.status === "ORDERED" && !allReceived)) return false;
                  if (prListFilter === "DONE" && !(r.status === "CLOSED" || allReceived)) return false;
                  if (prListFilter === "REJECTED" && !["REJECTED", "CANCELLED"].includes(r.status)) return false;
                  if (q) {
                    const hay = `${r.code} ${r.reason || ""} ${r.item_summary || ""} ${(r.po_codes || []).join(" ")} ${r.requester_name || ""}`.toLowerCase();
                    if (!hay.includes(q)) return false;
                  }
                  return true;
                });

                if (filtered.length === 0) {
                  return (
                    <Empty>
                      Chưa có đề nghị cấp / mua nào khớp bộ lọc.{" "}
                      <button
                        type="button"
                        onClick={() => setPrSubTab("create")}
                        className="text-sky-600 font-bold hover:underline cursor-pointer"
                      >
                        Bấm lập đề nghị mới →
                      </button>
                    </Empty>
                  );
                }

                const renderSupplyProgress = (r: DeptPrRow) => {
                  const total = r.line_count || 0;
                  const ordered = Number(r.ordered_line_count ?? 0);
                  const received = Number(r.received_line_count ?? 0);
                  const pos = r.po_codes ?? [];
                  if (r.status === "REJECTED" || r.status === "CANCELLED") {
                    return <span className="text-rose-600 font-semibold">Đã dừng xử lý</span>;
                  }
                  if (r.status === "DRAFT" || r.status === "SUBMITTED" || r.status === "PENDING_BOD") {
                    return <span className="text-amber-700 dark:text-amber-400">Chờ duyệt trước khi chuyển Cung ứng</span>;
                  }
                  if (total > 0 && received >= total) {
                    return (
                      <div className="space-y-0.5">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                          ✅ Đã nhận đủ {received}/{total} mục
                        </span>
                        {pos.length > 0 && <div className="text-[10px] font-mono text-slate-500">{pos.join(", ")}</div>}
                      </div>
                    );
                  }
                  if (pos.length > 0 || ordered > 0) {
                    const poTrk = getPoTrackingMeta(r.latest_po_tracking_stage, r.latest_po_status);
                    return (
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                            PO ({ordered}/{total}) · Nhận {received}/{total}
                          </span>
                          {poTrk && (
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold border ${poTrk.badgeClass}`}
                              title={r.latest_po_tracking_note || poTrk.description}
                            >
                              {poTrk.icon} {poTrk.shortLabel}
                              {r.latest_po_mfr_sent_date ? ` (${fmtDate(r.latest_po_mfr_sent_date)})` : ""}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] font-mono text-slate-600 dark:text-slate-400">
                          {pos.join(", ")}
                          {r.expected_date ? ` · ETA: ${fmtDate(r.expected_date)}` : ""}
                        </div>
                        {r.latest_po_tracking_note && (
                          <div className="text-[10px] text-slate-500 truncate max-w-[240px]" title={r.latest_po_tracking_note}>
                            📝 {r.latest_po_tracking_note}
                          </div>
                        )}
                      </div>
                    );
                  }
                  if (r.status === "CLOSED") {
                    return <span className="text-emerald-700 font-semibold">Đã hoàn tất / đóng phiếu</span>;
                  }
                  return <span className="text-indigo-700 dark:text-indigo-300 font-semibold">Đã duyệt — Cung ứng đang xử lý / lập PO</span>;
                };

                return (
                  <Table head={["Mã PR", "Ngày lập / Cần", "Nội dung & Vật tư", "Trạng thái PR", "Tiến độ Cung ứng", ""]}>
                    {filtered.map((r) => (
                      <tr key={r.id}>
                        <td className="py-2 pr-3 font-mono font-bold text-sky-700 dark:text-sky-300 whitespace-nowrap">
                          {r.code}
                          <div className="text-[10px] font-sans font-normal text-slate-500">{r.requester_name || "—"}</div>
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap text-[11px]">
                          <div>Lập: {fmtDate(r.created_at)}</div>
                          <div className="text-slate-500">Cần: {fmtDate(r.needed_by)}</div>
                        </td>
                        <td className="py-2 pr-3 max-w-xs">
                          <div className="font-semibold text-slate-900 dark:text-slate-100 truncate" title={r.reason}>
                            {r.reason}
                          </div>
                          {r.item_summary && (
                            <div className="text-[11px] text-slate-500 truncate" title={r.item_summary}>
                              {r.item_summary}
                              {r.line_count > 2 ? ` (+${r.line_count - 2} mục)` : ""}
                            </div>
                          )}
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="py-2 pr-3 text-[11px]">{renderSupplyProgress(r)}</td>
                        <td className="py-2 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setSelectedPrId(r.id)}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 cursor-pointer"
                          >
                            👁️ Chi tiết
                          </button>
                        </td>
                      </tr>
                    ))}
                  </Table>
                );
              })()}
            </div>
          ) : (
            <>
          <div className="mb-3 p-2.5 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/80 text-[11px] text-amber-900 dark:text-amber-200">
            💡 <b>Một đầu mối đề nghị duy nhất:</b> Nhân viên chỉ cần kê khai tất cả các mã vật tư/hóa chất/bán thành phẩm hoặc <b>gõ trình tự Oligo (Primer / Probe / Amplicon 5&apos;→3&apos;)</b> đang cần vào phiếu này. Khi chuyển về <b>Phòng Cung ứng &amp; Kho</b>, hệ thống sẽ tự động kiểm tra tồn kho để: <b>(1) Cấp từ Kho Tổng (KHO-TONG)</b> nếu có sẵn, <b>(2) Luân chuyển từ Kho nhánh khác (VD: KHO-KIT)</b>, <b>(3) Phân luồng SX nội bộ cho P.Oligo tổng hợp / P.Sản xuất pha chế</b>, hoặc <b>(4) Tạo PO mua ngoài</b>.
          </div>
          <form
            className="flex flex-col gap-3.5 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              createPrMut.mutate();
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-12">
              <div className="lg:col-span-3">
                <Field label="Phòng đề nghị *">
                  <select
                    className={inputClass}
                    value={prOrgUnitId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setPrOrgUnitId(nextId);
                      const u = prOptions.data?.find((o) => o.id === nextId);
                      setPrWhId(u?.warehouses[0]?.id ?? "");
                      if (u?.reasons?.[0]) {
                        setPrReasonPreset(u.reasons[0].id);
                        setPrReason(u.reasons[0].value);
                        setPrPurposeEntityType(u.reasons[0].entity_type ?? null);
                        setPrPurposeEntityId(u.reasons[0].entity_id ?? null);
                      }
                    }}
                    required
                  >
                    <option value="">Chọn phòng</option>
                    {prOptions.data?.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.code} — {o.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="lg:col-span-3">
                <Field label="Kho nhánh nhận hàng *">
                  <select className={inputClass} value={prWhId} onChange={(e) => setPrWhId(e.target.value)} required>
                    <option value="">Chọn kho nhận</option>
                    {selectedPrUnit?.warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} — {w.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="lg:col-span-2">
                <Field label="Cần trước ngày">
                  <input className={inputClass} type="date" value={prNeededBy} onChange={(e) => setPrNeededBy(e.target.value)} />
                </Field>
              </div>
              <div className="lg:col-span-4">
                <Field label="Chọn Lý do / Mã Lệnh SX / Dự án từ danh mục *">
                  <select
                    className={inputClass}
                    value={prReasonPreset}
                    onChange={(e) => {
                      const valId = e.target.value;
                      setPrReasonPreset(valId);
                      if (valId === "__CUSTOM__") {
                        setPrPurposeEntityType(null);
                        setPrPurposeEntityId(null);
                        return;
                      }
                      const found = selectedPrUnit?.reasons?.find((r) => r.id === valId);
                      if (found) {
                        setPrReason(found.value);
                        setPrPurposeEntityType(found.entity_type ?? null);
                        setPrPurposeEntityId(found.entity_id ?? null);
                      }
                    }}
                  >
                    <option value="">-- Chọn từ danh mục Lý do / Dự án / Lệnh SX có sẵn --</option>
                    {groupedReasons.map(([cat, items]) => (
                      <optgroup key={cat} label={cat}>
                        {items.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    <option value="__CUSTOM__">✍️ Tự nhập lý do / mã tham chiếu khác...</option>
                  </select>
                </Field>
              </div>
            </div>

            <div>
              <Field label="Chi tiết Lý do / Mã Lệnh SX / Dự án / Ghi chú mục đích mua * (Có thể chọn ở trên hoặc gõ bổ sung)">
                <input
                  className={inputClass}
                  value={prReason}
                  onChange={(e) => setPrReason(e.target.value)}
                  placeholder={defaultReasonPlaceholder ?? `VD: Phục vụ dự án ${deptLabel} / Thí nghiệm ELN / Bổ sung định mức kho...`}
                  required
                />
              </Field>
            </div>

            {/* Thanh tiêu đề & nút thêm dòng đề nghị mua */}
            <div className="p-3 rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/50 dark:bg-amber-950/20">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  🧪 Danh sách Nguyên vật liệu / Hóa chất đề nghị mua ({prLines.length} dòng)
                  {allCatalogItems.data?.total ? (
                    <span className="font-normal text-[11px] text-slate-500 dark:text-slate-400">
                      · {allCatalogItems.data.total.toLocaleString("vi-VN")} mã trong danh mục
                    </span>
                  ) : null}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPrLines((prev) => [...prev, createEmptyPrLine("CATALOG", prev.length + 1)])}
                    className="px-3 py-1.5 rounded-xl text-xs font-bold bg-sky-600 hover:bg-sky-700 text-white shadow-2xs cursor-pointer transition-colors"
                  >
                    + Thêm dòng chọn từ DS có sẵn
                  </button>
                  <button
                    type="button"
                    onClick={() => setPrLines((prev) => [...prev, createEmptyPrLine("NEW", prev.length + 1)])}
                    className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-2xs cursor-pointer transition-colors"
                  >
                    ✨ + Gõ mã mới / Tên nguyên liệu mới
                  </button>
                  <button
                    type="button"
                    onClick={() => setPrLines((prev) => [...prev, createEmptyPrLine("OLIGO", prev.length + 1)])}
                    className="px-3 py-1.5 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white shadow-2xs cursor-pointer transition-colors"
                  >
                    🧬 + Gõ trình tự Oligo (Primer / Probe / Amplicon)
                  </button>
                </div>
              </div>
            </div>

            {prLines.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 font-bold border-b border-slate-200 dark:border-slate-700">
                      <th className="py-2 px-2.5 w-8 text-center">#</th>
                      <th className="py-2 px-2.5 w-36">Nguồn chọn</th>
                      <th className="py-2 px-2.5 min-w-[320px]">Mã &amp; Tên Nguyên vật liệu / Trình tự Oligo (5&apos;→3&apos;) *</th>
                      <th className="py-2 px-2.5 w-24 text-center">Số lượng *</th>
                      <th className="py-2 px-2.5 w-28 text-center">ĐVT *</th>
                      <th className="py-2 px-2.5 w-36 text-right">Đơn giá dự kiến</th>
                      <th className="py-2 px-2.5 w-44">Quy cách / Ghi chú dòng</th>
                      <th className="py-2 px-2 w-12 text-center"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {prLines.map((l, idx) => (
                      <tr key={idx} className="align-top hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="py-2 px-2.5 text-center font-mono text-slate-400 pt-3">{idx + 1}</td>
                        <td className="py-2 px-2.5">
                          <select
                            className={inputClass}
                            value={l.mode}
                            onChange={(e) => {
                              const mode = e.target.value as "CATALOG" | "NEW" | "OLIGO";
                              updatePrLine(idx, {
                                mode,
                                ...(mode === "OLIGO"
                                  ? {
                                      uom: "Ống",
                                      item_type: "OLIGO_SERVICE",
                                      oligo_name: l.oligo_name || `PRIMER-${idx + 1}`,
                                      oligo_role: l.oligo_role || "PRIMER",
                                      oligo_scale: l.oligo_scale || "200NMOL",
                                      oligo_purification: l.oligo_purification || "OPC",
                                      oligo_format: l.oligo_format || "LYOPHILIZED",
                                    }
                                  : {}),
                              });
                            }}
                          >
                            <option value="CATALOG">📚 DS có sẵn</option>
                            <option value="NEW">✨ Gõ mã/tên mới</option>
                            <option value="OLIGO">🧬 Trình tự Oligo</option>
                          </select>
                        </td>
                        <td className="py-2 px-2.5">
                          {l.mode === "CATALOG" ? (
                            <div className="space-y-1.5">
                              <CatalogItemCombobox
                                value={l.item_id}
                                selectedLabel={l.label}
                                items={allCatalogItems.data?.rows ?? []}
                                totalCatalogCount={allCatalogItems.data?.total}
                                onSelect={(it) => {
                                  const rawNotes = String((it as any).notes || "");
                                  const mfrMatch = rawNotes.match(/\[MFR_INFO:\s*([^\]]+)\]/i);
                                  const kv: Record<string, string> = {};
                                  if (mfrMatch?.[1]) {
                                    for (const part of mfrMatch[1].split("|")) {
                                      const eq = part.indexOf("=");
                                      if (eq > 0) kv[part.slice(0, eq).trim().toLowerCase()] = part.slice(eq + 1).trim();
                                    }
                                  }
                                  updatePrLine(idx, {
                                    item_id: it.id,
                                    label: `${it.code} — ${it.name}`,
                                    uom:
                                      it.base_uom && !/^[-–—]+$/.test(it.base_uom.trim())
                                        ? it.base_uom
                                        : l.uom || "Hộp",
                                    ...(kv.code ? { mfr_code: kv.code } : {}),
                                    ...(kv.name ? { mfr_name: kv.name } : {}),
                                    ...(kv.brand ? { mfr_brand: kv.brand } : {}),
                                  });
                                }}
                                onClear={() => updatePrLine(idx, { item_id: "", label: "", mfr_code: "", mfr_name: "", mfr_brand: "" })}
                                onSwitchToNew={(typed) => {
                                  const isCodeLike =
                                    /^[A-Za-z0-9._-]{2,30}$/.test(typed) && /[0-9._-]/.test(typed);
                                  updatePrLine(idx, {
                                    mode: "NEW",
                                    item_id: "",
                                    label: "",
                                    new_item_code: isCodeLike ? typed.toUpperCase() : "",
                                    new_item_name: isCodeLike ? "" : typed,
                                  });
                                }}
                              />
                              <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 p-1.5 rounded-lg bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/80 dark:border-sky-800/70">
                                <div className="sm:col-span-4">
                                  <input
                                    className={inputClass}
                                    placeholder="Mã gốc NSX / Catalog (VD: 1.00983)"
                                    value={l.mfr_code || ""}
                                    onChange={(e) => updatePrLine(idx, { mfr_code: e.target.value })}
                                    title="Mã sản phẩm gốc / Catalog No. của Nhà sản xuất để Cung ứng đặt hàng"
                                  />
                                </div>
                                <div className="sm:col-span-5">
                                  <input
                                    className={inputClass}
                                    placeholder="Tên gốc của Nhà sản xuất"
                                    value={l.mfr_name || ""}
                                    onChange={(e) => updatePrLine(idx, { mfr_name: e.target.value })}
                                    title="Tên đầy đủ theo hãng sản xuất gốc"
                                  />
                                </div>
                                <div className="sm:col-span-3">
                                  <input
                                    className={inputClass}
                                    placeholder="Hãng gốc / NSX (VD: Merck)"
                                    value={l.mfr_brand || ""}
                                    onChange={(e) => updatePrLine(idx, { mfr_brand: e.target.value })}
                                    title="Tên hãng sản xuất gốc (Merck, Sigma, Thermo, Bio-Rad...)"
                                  />
                                </div>
                              </div>
                            </div>
                          ) : l.mode === "OLIGO" ? (
                            <div className="p-2 rounded-xl border border-purple-200 dark:border-purple-800/80 bg-purple-50/50 dark:bg-purple-950/25 flex flex-col gap-1.5">
                              <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5">
                                <div className="sm:col-span-4">
                                  <label className="block text-[10px] font-bold text-purple-900 dark:text-purple-200 mb-0.5">
                                    Tên trình tự *
                                  </label>
                                  <input
                                    className={`${inputClass} font-semibold`}
                                    placeholder={`VD: PRIMER-F${idx + 1} / PROBE-1`}
                                    value={l.oligo_name ?? ""}
                                    onChange={(e) => updatePrLine(idx, { oligo_name: e.target.value })}
                                    required={l.mode === "OLIGO"}
                                  />
                                </div>
                                <div className="sm:col-span-8">
                                  <label className="block text-[10px] font-bold text-purple-900 dark:text-purple-200 mb-0.5">
                                    Trình tự 5&apos; → 3&apos; ({countOligoBasesSimple(l.oligo_sequence)} nt) *
                                  </label>
                                  <input
                                    className={`${inputClass} font-mono`}
                                    placeholder="VD: GAGTGTGGATTCGCACTCCT hoặc [FAM]CCAYTCRTCCBGCRGGBTR[BHQ1]"
                                    value={l.oligo_sequence ?? ""}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      const isMod = /\[[^\]]+\]/.test(val) || /\/[^/]+\//.test(val);
                                      updatePrLine(idx, {
                                        oligo_sequence: val,
                                        ...(isMod && (!l.oligo_role || l.oligo_role === "PRIMER")
                                          ? { oligo_role: "PROBE", oligo_purification: "HPLC" }
                                          : {}),
                                      });
                                    }}
                                    spellCheck={false}
                                    required={l.mode === "OLIGO"}
                                  />
                                </div>
                              </div>
                              <div className="grid grid-cols-2 sm:grid-cols-12 gap-1.5">
                                <div className="sm:col-span-4">
                                  <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 mb-0.5">
                                    Phân loại
                                  </label>
                                  <select
                                    className={inputClass}
                                    value={l.oligo_role || "PRIMER"}
                                    onChange={(e) => {
                                      const role = e.target.value as NonNullable<PrDraftLine["oligo_role"]>;
                                      const defaultPurif: NonNullable<PrDraftLine["oligo_purification"]> =
                                        role === "PROBE"
                                          ? "HPLC"
                                          : role === "AMPLICON_LINEAR"
                                          ? "PCR_GEL"
                                          : role === "AMPLICON_PLASMID"
                                          ? "PLASMID_DESALT"
                                          : "OPC";
                                      updatePrLine(idx, { oligo_role: role, oligo_purification: defaultPurif });
                                    }}
                                  >
                                    <option value="PRIMER">🧬 Primer (Mồi)</option>
                                    <option value="PROBE">🔬 Probe (Đầu dò)</option>
                                    <option value="AMPLICON_LINEAR">🧪 Amplicon Linear (Mạch thẳng)</option>
                                    <option value="AMPLICON_PLASMID">🧬 Amplicon Plasmid (Gắn vector)</option>
                                  </select>
                                </div>
                                <div className="sm:col-span-2">
                                  <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 mb-0.5">
                                    Scale
                                  </label>
                                  <select
                                    className={inputClass}
                                    value={l.oligo_scale || "200NMOL"}
                                    onChange={(e) =>
                                      updatePrLine(idx, {
                                        oligo_scale: e.target.value as NonNullable<PrDraftLine["oligo_scale"]>,
                                      })
                                    }
                                  >
                                    <option value="25NMOL">25 nmol</option>
                                    <option value="50NMOL">50 nmol</option>
                                    <option value="100NMOL">100 nmol</option>
                                    <option value="200NMOL">200 nmol</option>
                                    <option value="250NMOL">250 nmol</option>
                                    <option value="500NMOL">500 nmol</option>
                                    <option value="1000NMOL">1000 nmol</option>
                                  </select>
                                </div>
                                <div className="sm:col-span-3">
                                  <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 mb-0.5">
                                    Tinh sạch
                                  </label>
                                  <select
                                    className={inputClass}
                                    value={l.oligo_purification || "OPC"}
                                    onChange={(e) =>
                                      updatePrLine(idx, {
                                        oligo_purification: e.target.value as NonNullable<
                                          PrDraftLine["oligo_purification"]
                                        >,
                                      })
                                    }
                                  >
                                    <option value="DESALT">DESALT (Khử muối)</option>
                                    <option value="OPC">OPC (Cartridge)</option>
                                    <option value="HPLC">HPLC</option>
                                    <option value="PAGE">PAGE</option>
                                    <option value="PCR_GEL">Kit PCR / Gel (Amplicon Linear)</option>
                                    <option value="PLASMID_DESALT">Tách chiết Plasmid + Khử muối</option>
                                  </select>
                                </div>
                                <div className="sm:col-span-3">
                                  <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 mb-0.5">
                                    Định dạng
                                  </label>
                                  <select
                                    className={inputClass}
                                    value={l.oligo_format || "LYOPHILIZED"}
                                    onChange={(e) =>
                                      updatePrLine(idx, {
                                        oligo_format: e.target.value as NonNullable<PrDraftLine["oligo_format"]>,
                                      })
                                    }
                                  >
                                    <option value="LYOPHILIZED">Đông khô</option>
                                    <option value="LIQUID_100UM">Dung dịch 100 µM</option>
                                    <option value="LIQUID_10UM">Dung dịch 10 µM</option>
                                  </select>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5">
                                <div className="sm:col-span-4">
                                  <input
                                    className={inputClass}
                                    placeholder="Mã nhập kho ABT (VD: NVL-RD-01)"
                                    value={l.new_item_code}
                                    onChange={(e) => updatePrLine(idx, { new_item_code: e.target.value.toUpperCase() })}
                                    title="Mã nhập kho nội bộ ABT (để trống hệ thống tự cấp mã)"
                                  />
                                </div>
                                <div className="sm:col-span-5">
                                  <input
                                    className={inputClass}
                                    placeholder="Tên nhập kho ABT *"
                                    value={l.new_item_name}
                                    onChange={(e) => updatePrLine(idx, { new_item_name: e.target.value })}
                                    required={l.mode === "NEW"}
                                  />
                                </div>
                                <div className="sm:col-span-3">
                                  <select
                                    className={inputClass}
                                    value={l.item_type}
                                    onChange={(e) =>
                                      updatePrLine(idx, {
                                        item_type: e.target.value as PrDraftLine["item_type"],
                                      })
                                    }
                                    title="Phân loại vật tư mới"
                                  >
                                    <option value="RAW_MATERIAL">Nguyên liệu</option>
                                    <option value="REAGENT">Hóa chất/Thuốc thử</option>
                                    <option value="CONSUMABLE">Vật tư tiêu hao</option>
                                    <option value="COMPONENT">Linh kiện</option>
                                  </select>
                                </div>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 p-1.5 rounded-lg bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/80 dark:border-sky-800/70">
                                <div className="sm:col-span-4">
                                  <input
                                    className={inputClass}
                                    placeholder="Mã gốc NSX / Catalog (VD: 1.00983)"
                                    value={l.mfr_code || ""}
                                    onChange={(e) => updatePrLine(idx, { mfr_code: e.target.value })}
                                    title="Mã sản phẩm gốc / Catalog No. của Nhà sản xuất để Cung ứng đặt hàng"
                                  />
                                </div>
                                <div className="sm:col-span-5">
                                  <input
                                    className={inputClass}
                                    placeholder="Tên gốc của Nhà sản xuất"
                                    value={l.mfr_name || ""}
                                    onChange={(e) => updatePrLine(idx, { mfr_name: e.target.value })}
                                    title="Tên đầy đủ theo hãng sản xuất gốc"
                                  />
                                </div>
                                <div className="sm:col-span-3">
                                  <input
                                    className={inputClass}
                                    placeholder="Hãng gốc / NSX (VD: Merck)"
                                    value={l.mfr_brand || ""}
                                    onChange={(e) => updatePrLine(idx, { mfr_brand: e.target.value })}
                                    title="Tên hãng sản xuất gốc (Merck, Sigma, Thermo, Bio-Rad...)"
                                  />
                                </div>
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2.5">
                          <input
                            className={`${inputClass} text-center font-bold`}
                            inputMode="decimal"
                            placeholder="SL"
                            value={l.qty}
                            onChange={(e) => updatePrLine(idx, { qty: e.target.value })}
                            required
                          />
                        </td>
                        <td className="py-2 px-2.5">
                          <select
                            className={`${inputClass} font-semibold`}
                            value={
                              mergedUomOptions.includes(l.uom) || !l.uom
                                ? l.uom || "Hộp"
                                : l.uom
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === "__CUSTOM_UOM__") {
                                const custom = window.prompt("Nhập Đơn vị tính (ĐVT) khác:", l.uom || "");
                                if (custom && custom.trim()) {
                                  updatePrLine(idx, { uom: custom.trim() });
                                }
                                return;
                              }
                              updatePrLine(idx, { uom: val });
                            }}
                            required
                          >
                            {l.uom && !DEFAULT_UOM_SUGGESTIONS.includes(l.uom) && (
                              <option value={l.uom}>{l.uom}</option>
                            )}
                            {DEFAULT_UOM_GROUPS.map((grp) => (
                              <optgroup key={grp.group} label={grp.group}>
                                {grp.items.map((it) => (
                                  <option key={it.code} value={it.code}>
                                    {it.label}
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                            {(uoms.data ?? [])
                              .filter((u) => !DEFAULT_UOM_SUGGESTIONS.includes(u.code))
                              .map((u) => (
                                <option key={u.code} value={u.code}>
                                  {u.code}
                                </option>
                              ))}
                            <option value="__CUSTOM_UOM__">✍️ + Gõ ĐVT khác...</option>
                          </select>
                        </td>
                        <td className="py-2 px-2.5">
                          <input
                            className={`${inputClass} text-right font-mono`}
                            inputMode="numeric"
                            placeholder="0"
                            value={l.est_price}
                            onChange={(e) => updatePrLine(idx, { est_price: e.target.value.replace(/\D/g, "") })}
                          />
                        </td>
                        <td className="py-2 px-2.5">
                          <input
                            className={inputClass}
                            placeholder="Quy cách, hãng, CAS..."
                            value={l.notes}
                            onChange={(e) => updatePrLine(idx, { notes: e.target.value })}
                          />
                        </td>
                        <td className="py-2 px-2 text-center pt-3">
                          <button
                            type="button"
                            className="text-rose-600 hover:text-rose-700 font-bold cursor-pointer"
                            onClick={() =>
                              setPrLines((prev) =>
                                prev.length > 1 ? prev.filter((_, j) => j !== idx) : [createEmptyPrLine("CATALOG")]
                              )
                            }
                            title="Xóa dòng này"
                          >
                            Xóa
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <datalist id={`pr-uom-list-${moduleKey}`}>
                  {mergedUomOptions.map((code) => (
                    <option key={code} value={code} />
                  ))}
                </datalist>
              </div>
            )}

            <ErrorNote error={createPrMut.error ?? prOptions.error} />
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-500">
                💡 Bạn có thể chọn vật tư có sẵn trong kho hoặc chuyển cột <b>Nguồn chọn</b> sang <b>✨ Gõ mã/tên mới</b> để đề nghị mua vật tư mới chưa có trong danh mục.
              </span>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setPrSubTab("list")}>Xem danh sách PR</Button>
                <Button type="submit" disabled={createPrMut.isPending || validPrLines.length === 0 || !prReason.trim()}>
                  {createPrMut.isPending ? "Đang gửi…" : `Lưu đề nghị mua (${validPrLines.length} mục → Chuyển sang Cung Ứng NVL)`}
                </Button>
              </div>
            </div>
          </form>
            </>
          )}
        </Card>
      )}

      {selectedPrId && (
        <DetailModal onClose={() => setSelectedPrId(null)} maxWidth="max-w-4xl">
          <div className="flex items-center justify-between gap-2 pb-2 mb-3 border-b border-slate-200 dark:border-slate-700">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {prDetail.data ? `Chi tiết đề nghị mua ${prDetail.data.code}` : "Đang tải chi tiết PR..."}
            </h3>
            <Button type="button" variant="ghost" onClick={() => setSelectedPrId(null)}>Đóng</Button>
          </div>
          <ErrorNote error={prDetail.error} />
          {prDetail.isLoading && <div className="py-6 text-center text-xs text-slate-500">Đang tải chi tiết phiếu PR...</div>}
          {prDetail.data && (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                <div>
                  <div className="text-[10px] text-slate-500">Trạng thái PR</div>
                  <div className="mt-0.5"><StatusBadge status={prDetail.data.status} /></div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Người lập / Người duyệt</div>
                  <div className="font-semibold">{prDetail.data.requester_name || "—"}</div>
                  {prDetail.data.approver_name && <div className="text-[10px] text-emerald-700">Duyệt: {prDetail.data.approver_name}</div>}
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Phòng / Kho nhận</div>
                  <div className="font-semibold">{prDetail.data.org_unit_name}</div>
                  <div className="text-[10px] font-mono text-slate-500">{prDetail.data.warehouse_code}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Ngày lập / Ngày cần</div>
                  <div>{fmtDate(prDetail.data.created_at)}</div>
                  <div className="text-[10px] text-slate-500">Cần: {fmtDate(prDetail.data.needed_by)}</div>
                </div>
              </div>

              <div className="p-2.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
                <b>Mục đích / Lý do:</b> {prDetail.data.reason}
              </div>

              <Table head={["#", "Vật tư / Hóa chất", "SL đề nghị", "Đã đặt PO", "Đã nhận kho", "PO / SX liên kết", "Ghi chú"]}>
                {prDetail.data.lines.map((l) => {
                  const reqQty = Number(l.qty) || 0;
                  const ordQty = Number(l.qty_ordered) || 0;
                  const recQty = Number(l.qty_received) || 0;
                  return (
                    <tr key={l.id}>
                      <td className="py-2 pr-2 font-mono">{l.line_no}</td>
                      <td className="py-2 pr-3">
                        <div className="font-mono font-bold text-sky-700 dark:text-sky-300">{l.item_code}</div>
                        <div className="text-slate-800 dark:text-slate-200">{l.item_name}</div>
                      </td>
                      <td className="py-2 pr-3 font-semibold whitespace-nowrap">{fmtQty(l.qty)} {l.uom}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <span className={ordQty >= reqQty && reqQty > 0 ? "text-sky-700 font-bold" : "text-slate-600"}>
                          {fmtQty(l.qty_ordered)} {l.uom}
                        </span>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <span className={recQty >= reqQty && reqQty > 0 ? "text-emerald-700 font-bold" : recQty > 0 ? "text-amber-700 font-bold" : "text-slate-400"}>
                          {fmtQty(String(recQty))} {l.uom}
                        </span>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {l.linked_po_code ? (
                          <div className="space-y-0.5">
                            <div className="font-mono font-bold text-indigo-700 dark:text-indigo-300">{l.linked_po_code}</div>
                            {l.linked_po_status && <StatusBadge status={l.linked_po_status} />}
                            {(() => {
                              const tm = getPoTrackingMeta(l.linked_po_tracking_stage, l.linked_po_status);
                              return tm ? (
                                <div className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border ${tm.badgeClass}`}>
                                  {tm.icon} {tm.label}
                                </div>
                              ) : null;
                            })()}
                            {l.linked_po_mfr_sent_date && (
                              <div className="text-[10px] text-sky-700 dark:text-sky-300">
                                Gửi hãng: {fmtDate(l.linked_po_mfr_sent_date)}
                                {l.linked_po_mfr_code ? ` (#${l.linked_po_mfr_code})` : ""}
                              </div>
                            )}
                            {l.linked_po_expected_date && (
                              <div className="text-[10px] text-slate-500">ETA: {fmtDate(l.linked_po_expected_date)}</div>
                            )}
                            {l.linked_po_tracking_note && (
                              <div className="text-[10px] italic text-slate-500">📝 {l.linked_po_tracking_note}</div>
                            )}
                          </div>
                        ) : l.linked_mo_code ? (
                          <div className="space-y-0.5">
                            <div className="font-mono font-bold text-violet-700 dark:text-violet-300">{l.linked_mo_code}</div>
                            {l.linked_mo_status && <StatusBadge status={l.linked_mo_status} />}
                          </div>
                        ) : (
                          <span className="text-slate-400">Chưa lập PO</span>
                        )}
                      </td>
                      <td className="py-2 text-[11px] text-slate-600 dark:text-slate-400">{l.notes || "—"}</td>
                    </tr>
                  );
                })}
              </Table>
            </div>
          )}
        </DetailModal>
      )}
    </div>
  );
}
