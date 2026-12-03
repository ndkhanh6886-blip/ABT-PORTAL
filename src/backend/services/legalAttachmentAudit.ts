import { itemIdentity } from "@/backend/services/storagePatch";

/**
 * Hồ sơ Pháp chế lưu trong app_storage có danh sách tệp đính kèm (attachments). Khi một lần lưu thêm hoặc bớt tệp,
 * máy chủ ghi một dòng nhật ký kiểm toán (audit_logs) cho từng hồ sơ: ai đính kèm / gỡ tệp nào khỏi hồ sơ nào.
 * Hiện áp dụng cho yêu cầu thẩm định công văn khách hàng (QT-PKD-05) / giấy tờ pháp lý (QT-NB-47).
 */
export const LEGAL_ATTACHMENT_AUDIT_KEYS = new Set(["legal_dispatches"]);

export type AttachmentAuditEntry = { action: "ATTACH_FILE" | "REMOVE_FILE"; details: string };

type AnyItem = Record<string, any>;

function attachmentKey(att: AnyItem): string {
  return String(att?.id || att?.dataUrl || att?.url || att?.name || "");
}

function attachmentsOf(item: AnyItem | undefined): Map<string, AnyItem> {
  const out = new Map<string, AnyItem>();
  const list = Array.isArray(item?.attachments) ? item!.attachments : [];
  for (const att of list) {
    const k = attachmentKey(att);
    if (k) out.set(k, att);
  }
  return out;
}

function label(item: AnyItem): string {
  const code = String(item?.code || item?.id || "").trim();
  const title = String(item?.title || "").trim();
  return title ? `${code} — ${title}` : code;
}

function names(list: AnyItem[]): string {
  return list.map((a) => `"${String(a?.name || "tệp").slice(0, 200)}"`).join(", ");
}

/** So sánh danh sách hồ sơ trước / sau khi lưu, trả về các dòng nhật ký thêm / gỡ tệp đính kèm. */
export function describeAttachmentChanges(key: string, prevList: unknown, nextList: unknown): AttachmentAuditEntry[] {
  if (!LEGAL_ATTACHMENT_AUDIT_KEYS.has(key) || !Array.isArray(nextList)) return [];
  const prevById = new Map<string, AnyItem>();
  if (Array.isArray(prevList)) {
    for (const item of prevList) {
      const id = itemIdentity(item);
      if (id) prevById.set(id, item);
    }
  }
  const entries: AttachmentAuditEntry[] = [];
  for (const item of nextList as AnyItem[]) {
    const id = itemIdentity(item);
    if (!id) continue;
    const before = attachmentsOf(prevById.get(id));
    const after = attachmentsOf(item);
    const added = [...after.entries()].filter(([k]) => !before.has(k)).map(([, a]) => a);
    const removed = [...before.entries()].filter(([k]) => !after.has(k)).map(([, a]) => a);
    if (added.length) {
      entries.push({ action: "ATTACH_FILE", details: `${key}: hồ sơ ${label(item)} — đính kèm ${added.length} tệp: ${names(added)}` });
    }
    if (removed.length) {
      entries.push({ action: "REMOVE_FILE", details: `${key}: hồ sơ ${label(item)} — gỡ ${removed.length} tệp: ${names(removed)}` });
    }
  }
  return entries;
}
