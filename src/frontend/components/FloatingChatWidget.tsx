"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  MessageSquare,
  X,
  Minus,
  Send,
  Hash,
  Paperclip,
  ExternalLink,
  Users,
  Search,
  Plus,
  Pin,
  FileText,
  ChevronUp,
  Minimize2
} from "lucide-react";
import { useAuth } from "@/frontend/contexts/AuthContext";
import { useNotification } from "@/frontend/contexts/NotificationContext";
import { MainTab } from "@/frontend/components/Navbar";
import {
  uploadSingleFileSmart,
  computeBrowserFileSha256,
  extractAttachmentContentKey,
  inspectChatEmojiSpam
} from "@/frontend/components/AttachmentPicker";
import { dedupePersonnel, renderChatTextWithLinks } from "@/frontend/components/EnterpriseChatModule";
import {
  formatVietnamTime,
  formatVietnamDate,
  formatVietnamDateTime,
  getVietnamDateLabel
} from "@/backend/services/utils";

const MAX_CHAT_ATTACHMENTS_PER_MESSAGE = 5;
const MAX_DOCK_WINDOWS = 4;

const STANDARD_DEPT_CHANNEL_ORDER = [
  "general",
  "sales",
  "rd",
  "kit",
  "oligo",
  "device",
  "qa",
  "application",
  "warehouse",
  "procurement",
  "legal",
];

interface ChatAttachment {
  name: string;
  url: string;
  size?: number;
  type?: string;
  sha256?: string;
}

interface FloatingChatWindowState {
  channelId: number;
  minimized: boolean;
  openedAt: number;
}

interface FloatingChatWidgetProps {
  activeTab: MainTab;
  setActiveTab: (tab: MainTab) => void;
}

const isDirectChatChannel = (c: any): boolean =>
  c?.channel_type === "DIRECT" || String(c?.channel_code || "").toLowerCase().startsWith("dm-");

const getChannelDisplayNameForUser = (c: any, currentUserName: string): string => {
  if (!c) return "Chat ABT";
  if (isDirectChatChannel(c)) {
    if (Array.isArray(c.members)) {
      const other = c.members.find((m: string) => m !== currentUserName);
      if (other) return other;
    }
    return String(c.name || "").replace(currentUserName, "").replace("&", "").trim() || c.name || "Tin nhắn riêng";
  }
  return `#${c.name}`;
};

const getChannelHeaderGradient = (c: any): string => {
  if (isDirectChatChannel(c)) {
    return "from-sky-600 via-blue-600 to-indigo-600";
  }
  if (c?.channel_type === "GROUP" || c?.channel_type === "PROJECT") {
    return "from-violet-600 via-purple-600 to-indigo-600";
  }
  return "from-indigo-600 via-indigo-700 to-purple-600";
};

const getMaxExpandedForWidth = (width: number): number => {
  if (width < 768) return 1;
  if (width < 1140) return 2;
  if (width < 1480) return 3;
  return 4;
};

const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Không thể đọc tệp"));
    reader.readAsDataURL(file);
  });

// ============================================================================
// INDEPENDENT FLOATING CHAT WINDOW PANE (Supports 2–4 concurrent open panes)
// ============================================================================
interface FloatingChatPaneProps {
  channel: any;
  minimized: boolean;
  highlighted: boolean;
  unreadCount: number;
  pollOffsetMs: number;
  currentUserName: string;
  currentUserRole: string;
  currentUserDept: string;
  draftText: string;
  onDraftChange: (channelId: number, text: string) => void;
  attachments: ChatAttachment[];
  onAttachmentsChange: (channelId: number, updater: (prev: ChatAttachment[]) => ChatAttachment[]) => void;
  onToggleMinimize: (channelId: number) => void;
  onClose: (channelId: number) => void;
  onOpenFullTab: (channel: any) => void;
  onMarkRead: (channelId: number, lastMsgId?: number) => void;
  onUpdateChannelPins: (channelId: number, pinnedMessages: any[]) => void;
  onNavigateTab: (tab: MainTab) => void;
  showToast: (msg: string, type?: any) => void;
}

const FloatingChatPane: React.FC<FloatingChatPaneProps> = React.memo(({
  channel,
  minimized,
  highlighted,
  unreadCount,
  pollOffsetMs,
  currentUserName,
  currentUserRole,
  currentUserDept,
  draftText,
  onDraftChange,
  attachments,
  onAttachmentsChange,
  onToggleMinimize,
  onClose,
  onOpenFullTab,
  onMarkRead,
  onUpdateChannelPins,
  onNavigateTab,
  showToast,
}) => {
  const [messages, setMessages] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastRenderedMsgIdRef = useRef<number>(0);

  const channelId = Number(channel.id);
  const channelCode = String(channel.channel_code || "");
  const displayName = getChannelDisplayNameForUser(channel, currentUserName);
  const headerGradient = getChannelHeaderGradient(channel);
  const isDM = isDirectChatChannel(channel);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    setTimeout(() => {
      messagesEndRef.current?.scrollIntoView({ behavior });
    }, 60);
  }, []);

  // Fetch messages when pane expands (or mounts expanded)
  const fetchMessages = useCallback(
    async (isInitial: boolean) => {
      if (!channelId) return;
      if (isInitial) setIsLoading(true);
      try {
        const res = await fetch(
          `/api/chat?action=messages&channel_id=${channelId}&channel_code=${encodeURIComponent(channelCode)}&user=${encodeURIComponent(currentUserName)}`
        );
        const data = await res.json();
        if (data.messages && Array.isArray(data.messages)) {
          setMessages(data.messages);
          const lastMsg = data.messages[data.messages.length - 1];
          const newestId = Number(lastMsg?.id || 0);
          if (newestId > 0) {
            onMarkRead(channelId, newestId);
          } else if (isInitial) {
            onMarkRead(channelId);
          }
          if (isInitial || (newestId > 0 && newestId !== lastRenderedMsgIdRef.current)) {
            lastRenderedMsgIdRef.current = newestId;
            scrollToBottom(isInitial ? "auto" : "smooth");
          }
        }
      } catch (err) {
        if (isInitial) console.error("FloatingChatPane fetch error:", err);
      } finally {
        if (isInitial) setIsLoading(false);
      }
    },
    [channelId, channelCode, currentUserName, onMarkRead, scrollToBottom]
  );

  useEffect(() => {
    if (minimized) return;
    onMarkRead(channelId);
    fetchMessages(true);
  }, [minimized, channelId, fetchMessages, onMarkRead]);

  // Independent polling ONLY while expanded & browser tab visible
  useEffect(() => {
    if (minimized) return;
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      fetchMessages(false);
    }, 7000 + pollOffsetMs);
    return () => clearInterval(interval);
  }, [minimized, fetchMessages, pollOffsetMs]);

  // Focus input when highlighted
  useEffect(() => {
    if (highlighted && !minimized) {
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [highlighted, minimized]);

  // Independent file & image upload (with SHA-256 dedup & max 5 attachments)
  const handleUploadFiles = async (files: FileList | File[] | null) => {
    if (!files) return;
    const fileList = Array.isArray(files) ? files : Array.from(files);
    if (fileList.length === 0) return;

    if (attachments.length >= MAX_CHAT_ATTACHMENTS_PER_MESSAGE) {
      showToast(
        `Mỗi lần gửi trong chat nội bộ chỉ được đính kèm tối đa ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} hình ảnh / tệp tin!`,
        "warning"
      );
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    const existingDraftKeys = new Set<string>(
      attachments.map((a) => extractAttachmentContentKey(a)).filter(Boolean)
    );

    const nowMs = Date.now();
    const recentChannelKeys = new Set<string>();
    for (let idx = messages.length - 1; idx >= 0 && idx >= messages.length - 12; idx--) {
      const m = messages[idx];
      if (
        !m ||
        String(m.sender_name || "").trim().toLowerCase() !== String(currentUserName || "").trim().toLowerCase()
      ) {
        continue;
      }
      const mTime = m.created_at ? new Date(m.created_at).getTime() : 0;
      if (mTime > 0 && nowMs - mTime > 10 * 60 * 1000) continue;
      if (Array.isArray(m.attachments)) {
        for (const ma of m.attachments) {
          const k = extractAttachmentContentKey(ma);
          if (k) recentChannelKeys.add(k);
        }
      }
    }

    setIsUploading(true);
    try {
      const uploaded: ChatAttachment[] = [];
      let skippedInDraft = 0;
      let skippedRecentDuplicate = 0;
      let skippedOverLimit = 0;

      for (let i = 0; i < fileList.length; i++) {
        if (attachments.length + uploaded.length >= MAX_CHAT_ATTACHMENTS_PER_MESSAGE) {
          skippedOverLimit += fileList.length - i;
          break;
        }

        const file = fileList[i];
        const fileSha256 = await computeBrowserFileSha256(file);
        const contentKey = fileSha256.startsWith("fallback_")
          ? `fallback:${fileSha256}`
          : `sha256:${fileSha256.toLowerCase().slice(0, 32)}`;

        if (existingDraftKeys.has(contentKey)) {
          skippedInDraft++;
          continue;
        }
        if (recentChannelKeys.has(contentKey)) {
          skippedRecentDuplicate++;
          continue;
        }
        existingDraftKeys.add(contentKey);

        let fileUrl = "";
        let fileName = file.name;
        let fileSize = file.size;
        let fileType = file.type || "application/octet-stream";
        let resolvedSha256 = fileSha256.startsWith("fallback_") ? undefined : fileSha256;

        const res = await uploadSingleFileSmart(file);
        if (res.success && res.url) {
          fileUrl = res.url;
          fileName = res.name || file.name;
          fileSize = res.size || file.size;
          fileType = res.type || file.type || fileType;
          if (res.sha256) resolvedSha256 = res.sha256;
        } else if (file.size <= 5 * 1024 * 1024) {
          fileUrl = await readFileAsDataUrl(file);
        }

        if (fileUrl) {
          const uploadedObj: ChatAttachment = {
            name: fileName,
            url: fileUrl,
            size: fileSize,
            type: fileType,
            sha256: resolvedSha256,
          };
          const serverKey = extractAttachmentContentKey(uploadedObj);
          if (serverKey && recentChannelKeys.has(serverKey)) {
            skippedRecentDuplicate++;
            continue;
          }
          uploaded.push(uploadedObj);
        }
      }

      if (uploaded.length > 0) {
        onAttachmentsChange(channelId, (prev) => [...prev, ...uploaded].slice(0, MAX_CHAT_ATTACHMENTS_PER_MESSAGE));
      }
      if (skippedInDraft > 0) {
        showToast(`Đã bỏ qua ${skippedInDraft} hình ảnh/tệp trùng lặp trong cùng lần gửi!`, "warning");
      }
      if (skippedRecentDuplicate > 0) {
        showToast(
          `Đã chặn ${skippedRecentDuplicate} hình ảnh/tệp bạn vừa mới gửi trong cuộc trò chuyện này để tránh gây nặng hệ thống!`,
          "warning"
        );
      }
      if (skippedOverLimit > 0) {
        showToast(`Mỗi lần gửi chỉ được đính kèm tối đa ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} hình ảnh/tệp!`, "warning");
      }
    } catch (err) {
      console.error("Floating chat file upload error:", err);
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  // Independent Ctrl+V image paste
  const handlePaste = async (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items || items.length === 0) return;
    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          const ext = file.type.split("/")[1] || "png";
          const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
          imageFiles.push(new File([file], `screenshot_${timestamp}_${i + 1}.${ext}`, { type: file.type }));
        }
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      await handleUploadFiles(imageFiles);
    }
  };

  // Toggle pin message
  const handleTogglePin = async (messageId: number) => {
    try {
      const res = await fetch("/api/chat?action=toggle_pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message_id: messageId, channel_id: channelId }),
      });
      const data = await res.json();
      if (data.success) {
        setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, is_pinned: data.is_pinned } : m)));
        onUpdateChannelPins(channelId, data.pinned_messages);
      }
    } catch (e) {
      console.error("Toggle pin error:", e);
    }
  };

  // Send message
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftText.trim() && attachments.length === 0) return;

    const cleanedText = draftText.replace(/Đang tải hình ảnh \/ tệp lên\.\.\. Vui lòng đợi/gi, "").trim();
    if (cleanedText) {
      const emojiCheck = inspectChatEmojiSpam(cleanedText);
      if (emojiCheck.blocked) {
        showToast(emojiCheck.reason || "Tin nhắn chứa quá nhiều icon lặp lại!", "warning");
        return;
      }
      if (emojiCheck.isEmojiOnly && attachments.length === 0) {
        const nowMs = Date.now();
        const recentSameEmoji = messages.slice(-6).some((m) => {
          if (
            !m ||
            String(m.sender_name || "").trim().toLowerCase() !== String(currentUserName || "").trim().toLowerCase()
          ) {
            return false;
          }
          const mTime = m.created_at ? new Date(m.created_at).getTime() : 0;
          if (mTime > 0 && nowMs - mTime > 60 * 1000) return false;
          return String(m.content || "").trim() === cleanedText;
        });
        if (recentSameEmoji) {
          showToast("Bạn vừa mới gửi biểu tượng này, hệ thống đã chặn gửi lặp lại liên tiếp!", "warning");
          return;
        }
      }
    }

    const payload = {
      channel_id: channelId,
      channel_code: channelCode,
      sender_name: currentUserName,
      sender_role: currentUserRole,
      sender_dept: currentUserDept,
      content: cleanedText,
      attachments,
    };

    onDraftChange(channelId, "");
    onAttachmentsChange(channelId, () => []);

    try {
      const res = await fetch("/api/chat?action=send_message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.success && data.message) {
        setMessages((prev) => [...prev, data.message]);
        lastRenderedMsgIdRef.current = Number(data.message.id || 0);
        onMarkRead(channelId, data.message.id);
        scrollToBottom("smooth");
      } else if (data.error) {
        showToast(data.error, "warning");
      }
    } catch (err) {
      console.error("FloatingChatPane send error:", err);
    }
  };

  // Minimized bottom bar (keeps component mounted so draft/messages stay intact)
  if (minimized) {
    return (
      <div
        className={`pointer-events-auto w-48 sm:w-52 h-10 rounded-t-xl shadow-lg border border-b-0 flex items-center justify-between gap-1.5 px-2.5 bg-gradient-to-r ${headerGradient} text-white select-none transition-all hover:brightness-110 ${
          unreadCount > 0
            ? "border-rose-400 ring-2 ring-rose-500/70"
            : "border-white/20"
        }`}
      >
        <button
          type="button"
          onClick={() => onToggleMinimize(channelId)}
          className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer py-1"
          title={`Bấm để mở lại hộp thoại ${displayName}`}
        >
          <span className="w-5 h-5 rounded-md bg-white/20 flex items-center justify-center text-[10px] font-bold shrink-0">
            {isDM ? "💬" : channel?.channel_type === "PROJECT" ? "🎯" : <Hash className="w-3 h-3" />}
          </span>
          <span className="text-xs font-bold truncate">{displayName}</span>
          {draftText.trim() && (
            <span className="text-[9px] px-1 py-0.2 rounded bg-white/20 text-white/95 shrink-0" title="Đang có tin gõ dở">
              nháp
            </span>
          )}
        </button>

        <div className="flex items-center gap-1 shrink-0">
          {unreadCount > 0 && (
            <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-extrabold flex items-center justify-center border border-white shadow-xs animate-pulse">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
          <button
            type="button"
            onClick={() => onToggleMinimize(channelId)}
            className="p-1 rounded-md hover:bg-white/20 transition-colors cursor-pointer"
            title="Mở lại khung chat"
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onClose(channelId)}
            className="p-1 rounded-md hover:bg-white/20 transition-colors cursor-pointer"
            title="Đóng hộp chat này"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  // Expanded chat pane
  return (
    <div
      className={`pointer-events-auto w-[calc(100vw-4.5rem)] sm:w-[324px] xl:w-[332px] h-[430px] max-h-[74vh] bg-white dark:bg-slate-900 rounded-t-2xl shadow-2xl border border-b-0 flex flex-col overflow-hidden transition-all duration-150 ${
        highlighted
          ? "border-indigo-500 ring-2 ring-indigo-500/60"
          : "border-slate-200 dark:border-slate-800"
      }`}
    >
      {/* Header */}
      <div
        className={`px-2.5 py-2 bg-gradient-to-r ${headerGradient} text-white flex items-center justify-between gap-1.5 shrink-0 shadow-xs`}
      >
        <button
          type="button"
          onClick={() => onToggleMinimize(channelId)}
          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
          title="Bấm để thu gọn xuống đáy màn hình"
        >
          <div className="w-7 h-7 rounded-lg bg-white/20 flex items-center justify-center font-bold text-xs shrink-0">
            {isDM ? "💬" : channel?.channel_type === "PROJECT" ? "🎯" : <Hash className="w-3.5 h-3.5" />}
          </div>
          <div className="min-w-0">
            <div className="font-bold text-xs truncate leading-tight">{displayName}</div>
            <span className="text-[10px] text-white/80 block truncate">
              {isDM
                ? "Tin nhắn riêng 1-1"
                : channel?.department && channel.department !== "Tin nhắn riêng"
                ? channel.department
                : channel?.channel_type === "PROJECT"
                ? "Nhóm dự án"
                : channel?.channel_type === "GROUP"
                ? "Nhóm chat tự do"
                : "Kênh phòng ban"}
            </span>
          </div>
        </button>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => onToggleMinimize(channelId)}
            className="p-1.5 rounded-lg hover:bg-white/20 text-white transition-colors cursor-pointer"
            title="Thu gọn thành thanh nhỏ dưới đáy (−)"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onOpenFullTab(channel)}
            className="p-1.5 rounded-lg hover:bg-white/20 text-white transition-colors cursor-pointer"
            title="Mở toàn màn hình tại trang Chat"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onClose(channelId)}
            className="p-1.5 rounded-lg hover:bg-white/20 text-white transition-colors cursor-pointer"
            title="Đóng hộp thoại này"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Pinned Messages Banner */}
      {channel?.pinned_messages && channel.pinned_messages.length > 0 && (
        <div className="px-2.5 py-1 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900/50 flex items-center justify-between gap-2 text-[11px] text-amber-900 dark:text-amber-200 shrink-0">
          <div
            onClick={() => {
              const lastPin = channel.pinned_messages[channel.pinned_messages.length - 1];
              if (lastPin?.id) {
                document
                  .getElementById(`floating-msg-${channelId}-${lastPin.id}`)
                  ?.scrollIntoView({ behavior: "smooth", block: "center" });
              }
            }}
            className="flex items-center gap-1.5 truncate cursor-pointer hover:underline"
            title="Bấm để cuộn tới tin nhắn đã ghim"
          >
            <Pin className="w-3 h-3 text-amber-600 shrink-0" />
            <span className="font-bold shrink-0">📌 Ghim ({channel.pinned_messages.length}):</span>
            <span className="truncate">
              {channel.pinned_messages[channel.pinned_messages.length - 1]?.sender_name
                ? `${channel.pinned_messages[channel.pinned_messages.length - 1].sender_name}: `
                : ""}
              {channel.pinned_messages[channel.pinned_messages.length - 1]?.content || "[Tệp đính kèm]"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              const lastPin = channel.pinned_messages[channel.pinned_messages.length - 1];
              if (lastPin?.id) handleTogglePin(lastPin.id);
            }}
            className="text-amber-600 hover:text-rose-600 font-bold px-1 cursor-pointer shrink-0"
            title="Bỏ ghim tin nhắn này"
          >
            ×
          </button>
        </div>
      )}

      {/* Messages Stream */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2 text-xs bg-slate-50/40 dark:bg-slate-950/30">
        {isLoading && messages.length === 0 && (
          <div className="py-6 text-center text-[11px] text-slate-400">Đang tải tin nhắn...</div>
        )}
        {!isLoading && messages.length === 0 && (
          <div className="py-6 text-center text-[11px] text-slate-400">
            Chưa có tin nhắn nào. Hãy bắt đầu cuộc trò chuyện!
          </div>
        )}
        {messages
          .filter((m) => Number(m.channel_id) === channelId)
          .map((m, idx, arr) => {
            const isMe = m.sender_name === currentUserName;
            const prevMsg = idx > 0 ? arr[idx - 1] : null;
            const currentDateStr = formatVietnamDate(m.created_at);
            const prevDateStr = prevMsg ? formatVietnamDate(prevMsg.created_at) : null;
            const isNewDay = !prevDateStr || currentDateStr !== prevDateStr;
            const dateLabel = isNewDay && m.created_at ? getVietnamDateLabel(m.created_at) : "";
            const cleanedContent = String(m.content || "")
              .replace(/Đang tải hình ảnh \/ tệp lên\.\.\. Vui lòng đợi/gi, "")
              .trim();

            return (
              <React.Fragment key={m.id || idx}>
                {isNewDay && dateLabel && (
                  <div className="flex items-center justify-center my-1.5 select-none">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-300/40 dark:border-slate-700/60">
                      📅 {dateLabel}
                    </span>
                  </div>
                )}
                <div
                  id={`floating-msg-${channelId}-${m.id}`}
                  className={`flex flex-col group ${isMe ? "items-end" : "items-start"}`}
                >
                  <div className="flex items-center gap-1 text-[10px] text-slate-400 mb-0.5 px-1">
                    <span className="font-bold">{isMe ? "Bạn" : m.sender_name}</span>
                    <span>•</span>
                    <span
                      className="cursor-help font-medium"
                      title={`Thời gian gửi (Giờ Việt Nam): ${formatVietnamDateTime(m.created_at)}`}
                    >
                      {formatVietnamTime(m.created_at)}
                    </span>
                    {m.is_pinned && (
                      <span className="text-[10px] font-bold text-amber-600 bg-amber-100 dark:bg-amber-950/60 px-1 rounded">
                        📌 Đã ghim
                      </span>
                    )}
                    {m.id && (
                      <button
                        type="button"
                        onClick={() => handleTogglePin(m.id)}
                        className="opacity-0 group-hover:opacity-100 transition-opacity text-[10px] font-semibold text-slate-400 hover:text-amber-600 px-1 cursor-pointer"
                        title={m.is_pinned ? "Bỏ ghim tin nhắn" : "Ghim tin nhắn"}
                      >
                        📌 {m.is_pinned ? "Bỏ ghim" : "Ghim"}
                      </button>
                    )}
                  </div>

                  {cleanedContent && (
                    <div
                      className={`px-2.5 py-2 rounded-2xl max-w-[86%] text-xs leading-relaxed whitespace-pre-line break-words shadow-2xs ${
                        isMe
                          ? "bg-indigo-600 text-white rounded-br-xs"
                          : "bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 rounded-bl-xs border border-slate-200/80 dark:border-slate-700"
                      }`}
                    >
                      {renderChatTextWithLinks(cleanedContent, isMe)}
                    </div>
                  )}

                  {m.related_work && (
                    <button
                      type="button"
                      onClick={() => {
                        const rw = m.related_work as any;
                        const targetTab = (rw.target_tab || "workspace") as MainTab;
                        const resolvedSubTab =
                          rw.subTab ||
                          (rw.type === "PROPOSAL" ? "proposals" : rw.type === "WORKFLOW" ? "workflows" : "tasks");
                        const detailPayload = {
                          id: String(rw.code || ""),
                          code: String(rw.code || ""),
                          title: String(rw.title || ""),
                          subTab: resolvedSubTab,
                          timestamp: Date.now(),
                        };
                        try {
                          localStorage.setItem("workspace_open_task_detail", JSON.stringify(detailPayload));
                          window.dispatchEvent(new CustomEvent("workspace-open-detail", { detail: detailPayload }));
                        } catch {}
                        onNavigateTab(targetTab);
                        window.dispatchEvent(
                          new CustomEvent("tbr-navigate", {
                            detail: { tab: targetTab, subTab: resolvedSubTab, itemId: rw.code },
                          })
                        );
                      }}
                      className="mt-1 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:hover:bg-indigo-900/70 border border-indigo-200 dark:border-indigo-800 text-[10px] font-bold text-indigo-700 dark:text-indigo-300 transition-colors cursor-pointer max-w-[86%]"
                      title="Bấm để mở trực tiếp Đề xuất / Quy trình / Công việc này"
                    >
                      <ExternalLink className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {m.related_work.type === "TASK"
                          ? "Công việc"
                          : m.related_work.type === "WORKFLOW"
                          ? "Quy trình"
                          : m.related_work.type === "PROPOSAL"
                          ? "Đề xuất"
                          : "Hồ sơ"}
                        : {m.related_work.code} — {m.related_work.title} ↗
                      </span>
                    </button>
                  )}

                  {Array.isArray(m.attachments) && m.attachments.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1.5 max-w-[86%]">
                      {m.attachments.map((att: any, aIdx: number) => {
                        const isImg =
                          att.type?.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(att.name || "");
                        return isImg ? (
                          <a key={aIdx} href={att.url} target="_blank" rel="noreferrer" className="block">
                            <img
                              src={att.url}
                              alt={att.name || "image"}
                              className="w-24 h-20 object-cover rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xs hover:opacity-90"
                            />
                          </a>
                        ) : (
                          <a
                            key={aIdx}
                            href={att.url}
                            target="_blank"
                            rel="noreferrer"
                            download={att.name}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-semibold text-indigo-600 dark:text-indigo-400"
                          >
                            <FileText className="w-3 h-3 shrink-0" />
                            <span className="truncate max-w-[120px]">{att.name || "Tệp đính kèm"}</span>
                          </a>
                        );
                      })}
                    </div>
                  )}
                </div>
              </React.Fragment>
            );
          })}
        <div ref={messagesEndRef} />
      </div>

      {/* Attachment Preview & Upload Indicator */}
      {attachments.length > 0 && (
        <div className="px-2 py-1.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-1 max-h-20 overflow-y-auto shrink-0">
          <span className="text-[10px] font-bold text-slate-500">
            📎 {attachments.length}/{MAX_CHAT_ATTACHMENTS_PER_MESSAGE}:
          </span>
          {attachments.map((att, idx) => (
            <div
              key={idx}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10px]"
            >
              <span className="truncate max-w-[100px] font-semibold text-slate-700 dark:text-slate-200">
                {att.name}
              </span>
              <button
                type="button"
                onClick={() => onAttachmentsChange(channelId, (prev) => prev.filter((_, i) => i !== idx))}
                className="text-rose-500 hover:text-rose-700 font-bold cursor-pointer"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {isUploading && (
        <div className="px-2.5 py-1 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-[10px] font-semibold border-t border-indigo-200 dark:border-indigo-900/50 shrink-0">
          ⏳ Đang đính kèm tệp/hình ảnh...
        </div>
      )}

      {/* Independent Mini Input Box */}
      <form
        onSubmit={handleSendMessage}
        className="p-2 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-1.5 shrink-0"
      >
        <input
          type="file"
          multiple
          ref={fileInputRef}
          onChange={(e) => handleUploadFiles(e.target.files)}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="p-1.5 rounded-xl text-slate-500 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          title="Đính kèm hình ảnh hoặc tệp tài liệu"
        >
          <Paperclip className="w-3.5 h-3.5" />
        </button>
        <input
          ref={inputRef}
          type="text"
          value={draftText}
          onChange={(e) => onDraftChange(channelId, e.target.value)}
          onPaste={handlePaste}
          placeholder={`Nhắn tới ${displayName}... (Ctrl+V)`}
          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
        />
        <button
          type="submit"
          disabled={!draftText.trim() && attachments.length === 0}
          className="p-2 rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
          title="Gửi tin nhắn"
        >
          <Send className="w-3.5 h-3.5" />
        </button>
      </form>
    </div>
  );
});
FloatingChatPane.displayName = "FloatingChatPane";

// ============================================================================
// MAIN MULTI-WINDOW FLOATING CHAT DOCK
// ============================================================================
export const FloatingChatWidget: React.FC<FloatingChatWidgetProps> = ({ activeTab, setActiveTab }) => {
  const { user } = useAuth();
  const { showToast } = useNotification();

  const currentUserName = user?.name || (user as any)?.full_name || "Nhân viên ABT";
  const currentUserKey = String((user as any)?.username || currentUserName).trim().toLowerCase();
  const currentUserRole = user?.role || "Thành viên";
  const currentUserDept = (user as any)?.department || "Kinh Doanh";

  const [channels, setChannels] = useState<any[]>([]);
  const [personnel, setPersonnel] = useState<any[]>([]);
  const [openWindows, setOpenWindows] = useState<FloatingChatWindowState[]>([]);
  const [windowsHydrated, setWindowsHydrated] = useState(false);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [filterType, setFilterType] = useState<"ALL" | "DIRECT" | "GROUP">("ALL");
  const [quickSearch, setQuickSearch] = useState("");
  const [highlightedChannelId, setHighlightedChannelId] = useState<number | null>(null);
  const [maxExpandedWindows, setMaxExpandedWindows] = useState<number>(() =>
    typeof window !== "undefined" ? getMaxExpandedForWidth(window.innerWidth) : 3
  );

  // Per-channel independent drafts & attachments (persisted across minimize & tab switches)
  const [draftsByChannel, setDraftsByChannel] = useState<Record<number, string>>({});
  const [attachmentsByChannel, setAttachmentsByChannel] = useState<Record<number, ChatAttachment[]>>({});

  const pickerContainerRef = useRef<HTMLDivElement>(null);

  // Hydrate persisted open windows per user from localStorage
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = localStorage.getItem(`abt_floating_chat_windows_${currentUserKey}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const valid = parsed
            .filter((w: any) => w && Number(w.channelId) > 0)
            .slice(0, MAX_DOCK_WINDOWS)
            .map((w: any) => ({
              channelId: Number(w.channelId),
              minimized: Boolean(w.minimized),
              openedAt: Number(w.openedAt) || Date.now(),
            }));
          setOpenWindows(valid);
        }
      }
    } catch {}
    setWindowsHydrated(true);
  }, [currentUserKey]);

  // Persist open windows whenever changed
  useEffect(() => {
    if (!windowsHydrated || typeof window === "undefined") return;
    try {
      localStorage.setItem(`abt_floating_chat_windows_${currentUserKey}`, JSON.stringify(openWindows));
    } catch {}
  }, [openWindows, windowsHydrated, currentUserKey]);

  // Track viewport width to dynamically limit simultaneously expanded windows (never overflow)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleResize = () => {
      setMaxExpandedWindows(getMaxExpandedForWidth(window.innerWidth));
    };
    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // Auto-minimize oldest expanded windows if screen shrinks below current expanded count
  useEffect(() => {
    setOpenWindows((prev) => {
      const expanded = prev.filter((w) => !w.minimized);
      if (expanded.length <= maxExpandedWindows) return prev;
      const excessCount = expanded.length - maxExpandedWindows;
      const toMinimizeIds = new Set(
        [...expanded]
          .sort((a, b) => a.openedAt - b.openedAt)
          .slice(0, excessCount)
          .map((w) => w.channelId)
      );
      return prev.map((w) => (toMinimizeIds.has(w.channelId) ? { ...w, minimized: true } : w));
    });
  }, [maxExpandedWindows]);

  // Close picker when clicking outside
  useEffect(() => {
    if (!isPickerOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (pickerContainerRef.current && !pickerContainerRef.current.contains(e.target as Node)) {
        setIsPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isPickerOpen]);

  const markChannelAsReadLocal = useCallback(
    (channelId: number, lastMsgId?: number) => {
      if (!channelId || typeof window === "undefined") return;
      try {
        localStorage.setItem(`chat_last_read_${channelId}_${currentUserKey}`, new Date().toISOString());
        if (lastMsgId && Number(lastMsgId) > 0) {
          localStorage.setItem(`chat_last_read_id_${channelId}_${currentUserKey}`, String(lastMsgId));
        }
      } catch {}
      setChannels((prev) => prev.map((c) => (Number(c.id) === channelId ? { ...c, unread_count: 0 } : c)));
      fetch("/api/chat?action=mark_read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel_id: channelId, user: currentUserName, last_message_id: lastMsgId }),
      }).catch(() => {});
    },
    [currentUserKey, currentUserName]
  );

  // A channel is actively being read ONLY when it is open AND NOT minimized (and not hidden by chat tab)
  const isChannelActivelyExpanded = useCallback(
    (channelId: number) =>
      activeTab !== ("chat" as any) &&
      openWindows.some((w) => w.channelId === Number(channelId) && !w.minimized),
    [activeTab, openWindows]
  );

  const getChannelUnreadCount = useCallback(
    (c: any): number => {
      if (!c) return 0;
      if (isChannelActivelyExpanded(Number(c.id))) return 0;
      const apiUnread = Math.max(0, Number(c.unread_count) || 0);
      const lastMsgId = Number(c.last_message_id) || 0;
      if (typeof window !== "undefined" && lastMsgId > 0) {
        try {
          const localReadId = Number(localStorage.getItem(`chat_last_read_id_${c.id}_${currentUserKey}`)) || 0;
          if (localReadId >= lastMsgId) {
            return 0;
          }
        } catch {}
      }
      return apiUnread;
    },
    [currentUserKey, isChannelActivelyExpanded]
  );

  const totalUnreadCount = channels.reduce((sum, c) => sum + getChannelUnreadCount(c), 0);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.dispatchEvent(
        new CustomEvent("tbr-chat-unread-updated", { detail: { count: totalUnreadCount, userKey: currentUserKey } })
      );
    } catch {}
  }, [totalUnreadCount, currentUserKey]);

  // Fetch Channels & Personnel on mount and poll every 12s to keep unread badges & minimized bars fresh
  useEffect(() => {
    const loadChannels = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (activeTab === ("chat" as any)) return;
      fetch(`/api/chat?action=channels&include_meta=0&user=${encodeURIComponent(currentUserName)}`)
        .then((res) => res.json())
        .then((data) => {
          if (data.channels && data.channels.length > 0) {
            setChannels(data.channels);
            setPersonnel(dedupePersonnel(data.personnel || []));
          }
        })
        .catch(() => {});
    };
    loadChannels();
    const interval = setInterval(loadChannels, 12000);
    return () => clearInterval(interval);
  }, [currentUserName, activeTab]);

  // Clean out stale channelIds that no longer exist once channels have loaded
  useEffect(() => {
    if (channels.length === 0) return;
    const validIds = new Set(channels.map((c) => Number(c.id)));
    setOpenWindows((prev) => {
      const filtered = prev.filter((w) => validIds.has(w.channelId));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [channels]);

  const flashHighlight = useCallback((channelId: number) => {
    setHighlightedChannelId(channelId);
    setTimeout(() => {
      setHighlightedChannelId((curr) => (curr === channelId ? null : curr));
    }, 900);
  }, []);

  // Open a channel window (or restore if minimized, auto-managing screen-width limit & 4-window max)
  const openOrFocusChannel = useCallback(
    (channelId: number) => {
      const targetId = Number(channelId);
      if (!targetId) return;
      const now = Date.now();
      let replacedOldest = false;

      setOpenWindows((prev) => {
        const existing = prev.find((w) => w.channelId === targetId);
        let next: FloatingChatWindowState[];

        if (existing) {
          next = prev.map((w) =>
            w.channelId === targetId ? { ...w, minimized: false, openedAt: now } : w
          );
        } else {
          let base = [...prev];
          if (base.length >= MAX_DOCK_WINDOWS) {
            // Prefer replacing oldest minimized window, otherwise oldest window overall
            const minimizedList = base.filter((w) => w.minimized).sort((a, b) => a.openedAt - b.openedAt);
            const dropTarget =
              minimizedList[0] || [...base].sort((a, b) => a.openedAt - b.openedAt)[0];
            if (dropTarget) {
              base = base.filter((w) => w.channelId !== dropTarget.channelId);
              replacedOldest = true;
            }
          }
          next = [...base, { channelId: targetId, minimized: false, openedAt: now }];
        }

        // Enforce responsive expanded count without closing — auto-minimize oldest expanded window
        const expanded = next.filter((w) => !w.minimized && w.channelId !== targetId);
        if (expanded.length + 1 > maxExpandedWindows) {
          const excess = expanded.length + 1 - maxExpandedWindows;
          const toMinimize = new Set(
            [...expanded]
              .sort((a, b) => a.openedAt - b.openedAt)
              .slice(0, excess)
              .map((w) => w.channelId)
          );
          next = next.map((w) => (toMinimize.has(w.channelId) ? { ...w, minimized: true } : w));
        }

        return next;
      });

      if (replacedOldest) {
        showToast(`Đang mở tối đa ${MAX_DOCK_WINDOWS} khung chat — đã thay thế khung cũ nhất.`, "info");
      }
      flashHighlight(targetId);
      setIsPickerOpen(false);
    },
    [maxExpandedWindows, flashHighlight, showToast]
  );

  // Toggle minimize / restore for a single window
  const handleToggleMinimize = useCallback(
    (channelId: number) => {
      const targetId = Number(channelId);
      const now = Date.now();
      setOpenWindows((prev) => {
        const target = prev.find((w) => w.channelId === targetId);
        if (!target) return prev;
        const willExpand = target.minimized;
        let next = prev.map((w) =>
          w.channelId === targetId ? { ...w, minimized: !willExpand, openedAt: willExpand ? now : w.openedAt } : w
        );

        if (willExpand) {
          const otherExpanded = next.filter((w) => !w.minimized && w.channelId !== targetId);
          if (otherExpanded.length + 1 > maxExpandedWindows) {
            const excess = otherExpanded.length + 1 - maxExpandedWindows;
            const toMinimize = new Set(
              [...otherExpanded]
                .sort((a, b) => a.openedAt - b.openedAt)
                .slice(0, excess)
                .map((w) => w.channelId)
            );
            next = next.map((w) => (toMinimize.has(w.channelId) ? { ...w, minimized: true } : w));
          }
        }
        return next;
      });
    },
    [maxExpandedWindows]
  );

  const handleCloseWindow = useCallback((channelId: number) => {
    setOpenWindows((prev) => prev.filter((w) => w.channelId !== Number(channelId)));
  }, []);

  const handleMinimizeAll = useCallback(() => {
    setOpenWindows((prev) => prev.map((w) => ({ ...w, minimized: true })));
    setIsPickerOpen(false);
  }, []);

  const handleCloseAll = useCallback(() => {
    setOpenWindows([]);
    setIsPickerOpen(false);
  }, []);

  const handleDraftChange = useCallback((channelId: number, text: string) => {
    setDraftsByChannel((prev) => (prev[channelId] === text ? prev : { ...prev, [channelId]: text }));
  }, []);

  const handleAttachmentsChange = useCallback(
    (channelId: number, updater: (prev: ChatAttachment[]) => ChatAttachment[]) => {
      setAttachmentsByChannel((prev) => ({
        ...prev,
        [channelId]: updater(prev[channelId] || []),
      }));
    },
    []
  );

  const handleUpdateChannelPins = useCallback((channelId: number, pinnedMessages: any[]) => {
    setChannels((prev) =>
      prev.map((c) => (Number(c.id) === channelId ? { ...c, pinned_messages: pinnedMessages } : c))
    );
  }, []);

  // Open Direct Message 1-1 with a colleague
  const handleStartDM = async (otherName: string) => {
    if (!otherName || otherName === currentUserName) return;
    // If DM channel already exists locally, open immediately
    const existingDm = channels.find(
      (c) =>
        isDirectChatChannel(c) &&
        getChannelDisplayNameForUser(c, currentUserName).toLowerCase() === otherName.toLowerCase()
    );
    if (existingDm) {
      openOrFocusChannel(existingDm.id);
      return;
    }
    try {
      const res = await fetch("/api/chat?action=create_channel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: otherName,
          channel_type: "DIRECT",
          department: "Tin nhắn riêng",
          description: `Cuộc trò chuyện giữa ${currentUserName} và ${otherName}`,
          is_private: true,
          created_by: currentUserName,
          members: [currentUserName, otherName],
        }),
      });
      const data = await res.json();
      if (data.success && data.channel) {
        const cRes = await fetch(`/api/chat?action=channels&user=${encodeURIComponent(currentUserName)}`);
        const cData = await cRes.json();
        if (cData.channels) {
          setChannels(cData.channels);
        } else {
          setChannels((prev) => (prev.some((c) => c.id === data.channel.id) ? prev : [...prev, data.channel]));
        }
        openOrFocusChannel(data.channel.id);
      }
    } catch (err) {
      console.error(err);
    }
  };

  // Maximize a specific channel to full-page Chat tab
  const handleOpenFullTab = useCallback(
    (channel?: any) => {
      if (channel?.channel_code && typeof window !== "undefined") {
        localStorage.setItem("tbr_active_chat_channel", channel.channel_code);
      }
      setIsPickerOpen(false);
      setActiveTab("chat" as any);
    },
    [setActiveTab]
  );

  // Safe early exit AFTER all hooks have executed
  if (activeTab === ("chat" as any)) {
    return null;
  }

  // Group channels cleanly into 3 separated sections for the Quick Picker
  const normalizedSearch = quickSearch.trim().toLowerCase();

  const matchesQuickSearch = (c: any) => {
    if (!normalizedSearch) return true;
    const displayName = getChannelDisplayNameForUser(c, currentUserName).toLowerCase();
    const dept = String(c.department || "").toLowerCase();
    const rawName = String(c.name || "").toLowerCase();
    return displayName.includes(normalizedSearch) || rawName.includes(normalizedSearch) || dept.includes(normalizedSearch);
  };

  const sortByUnreadAndRecent = (a: any, b: any) => {
    const uA = getChannelUnreadCount(a);
    const uB = getChannelUnreadCount(b);
    if (uA > 0 && uB === 0) return -1;
    if (uB > 0 && uA === 0) return 1;
    if (uA !== uB) return uB - uA;
    const tA = new Date(a.last_message_time || a.last_message_at || 0).getTime() || 0;
    const tB = new Date(b.last_message_time || b.last_message_at || 0).getTime() || 0;
    if (tB !== tA) return tB - tA;
    return getChannelDisplayNameForUser(a, currentUserName).localeCompare(
      getChannelDisplayNameForUser(b, currentUserName),
      "vi"
    );
  };

  const deptChannels = channels
    .filter((c) => !isDirectChatChannel(c) && c.channel_type === "CHANNEL" && matchesQuickSearch(c))
    .sort((a, b) => {
      const idxA = STANDARD_DEPT_CHANNEL_ORDER.indexOf(String(a.channel_code || "").toLowerCase());
      const idxB = STANDARD_DEPT_CHANNEL_ORDER.indexOf(String(b.channel_code || "").toLowerCase());
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return getChannelDisplayNameForUser(a, currentUserName).localeCompare(
        getChannelDisplayNameForUser(b, currentUserName),
        "vi"
      );
    });

  const groupChannels = channels
    .filter((c) => !isDirectChatChannel(c) && c.channel_type !== "CHANNEL" && matchesQuickSearch(c))
    .sort(sortByUnreadAndRecent);

  const directChannels = channels
    .filter((c) => isDirectChatChannel(c) && matchesQuickSearch(c))
    .sort(sortByUnreadAndRecent);

  const filteredColleagues = personnel.filter((p) => {
    if (!p?.full_name || p.full_name === currentUserName) return false;
    if (!normalizedSearch) return true;
    return (
      p.full_name.toLowerCase().includes(normalizedSearch) ||
      (p.department && p.department.toLowerCase().includes(normalizedSearch))
    );
  });

  const totalGroupAndDeptCount = deptChannels.length + groupChannels.length;
  const showGroupSections = filterType === "ALL" || filterType === "GROUP";
  const showDirectSection = filterType === "ALL" || filterType === "DIRECT";

  const openWindowByChannelId = new Map<number, FloatingChatWindowState>();
  openWindows.forEach((w) => openWindowByChannelId.set(w.channelId, w));

  const renderPickerRow = (c: any, subtitle?: string) => {
    const chId = Number(c.id);
    const chUnread = getChannelUnreadCount(c);
    const openState = openWindowByChannelId.get(chId);
    const isExpandedOpen = openState && !openState.minimized;
    const isMinimizedOpen = openState && openState.minimized;

    return (
      <button
        key={chId}
        type="button"
        onClick={() => openOrFocusChannel(chId)}
        className={`w-full px-2.5 py-1.5 rounded-lg font-semibold flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
          isExpandedOpen
            ? "bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800"
            : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-indigo-50/70 dark:hover:bg-slate-800 border border-slate-200/70 dark:border-slate-800"
        }`}
      >
        <span className="truncate text-[11px]">{getChannelDisplayNameForUser(c, currentUserName)}</span>
        <div className="flex items-center gap-1 shrink-0">
          {isExpandedOpen && (
            <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 text-[9px] font-bold">
              Đang mở
            </span>
          )}
          {isMinimizedOpen && (
            <span className="px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 text-[9px] font-bold">
              Thu gọn
            </span>
          )}
          {!openState && subtitle && (
            <span className="text-[10px] text-slate-400 dark:text-slate-500 truncate max-w-[78px]">{subtitle}</span>
          )}
          {chUnread > 0 && (
            <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-extrabold flex items-center justify-center">
              {chUnread > 99 ? "99+" : chUnread}
            </span>
          )}
        </div>
      </button>
    );
  };

  // Resolve channels for docked windows
  const dockedItems = openWindows
    .map((win) => ({
      win,
      channel: channels.find((c) => Number(c.id) === win.channelId),
    }))
    .filter((item) => Boolean(item.channel));

  return (
    <div className="fixed bottom-16 right-3 left-3 lg:bottom-0 lg:right-4 lg:left-auto z-40 pointer-events-none flex items-end justify-end gap-2.5">
      {/* Horizontal Multi-Window Chat Dock (2–4 concurrent panes side-by-side) */}
      <div className="flex items-end justify-end gap-2.5 max-w-[calc(100vw-5.5rem)]">
        {dockedItems.map(({ win, channel }, idx) => (
          <FloatingChatPane
            key={win.channelId}
            channel={channel}
            minimized={win.minimized}
            highlighted={highlightedChannelId === win.channelId}
            unreadCount={getChannelUnreadCount(channel)}
            pollOffsetMs={idx * 400}
            currentUserName={currentUserName}
            currentUserRole={currentUserRole}
            currentUserDept={currentUserDept}
            draftText={draftsByChannel[win.channelId] || ""}
            onDraftChange={handleDraftChange}
            attachments={attachmentsByChannel[win.channelId] || []}
            onAttachmentsChange={handleAttachmentsChange}
            onToggleMinimize={handleToggleMinimize}
            onClose={handleCloseWindow}
            onOpenFullTab={handleOpenFullTab}
            onMarkRead={markChannelAsReadLocal}
            onUpdateChannelPins={handleUpdateChannelPins}
            onNavigateTab={setActiveTab}
            showToast={showToast}
          />
        ))}
      </div>

      {/* Bottom-Right Launcher & Quick Picker Popover (+) */}
      <div ref={pickerContainerRef} className="pointer-events-auto relative shrink-0 mb-2 lg:mb-3">
        {/* Quick Picker Popover */}
        {isPickerOpen && (
          <div className="absolute bottom-14 right-0 w-[320px] sm:w-[344px] max-w-[calc(100vw-1.5rem)] max-h-[76vh] bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
            {/* Picker Header */}
            <div className="px-3 py-2.5 bg-gradient-to-r from-indigo-600 via-indigo-700 to-purple-600 text-white flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <div className="font-bold text-xs flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 shrink-0" />
                  <span>Mở hộp thoại chat ({openWindows.length}/{MAX_DOCK_WINDOWS})</span>
                </div>
                <p className="text-[10px] text-white/80 truncate">
                  Chọn kênh phòng ban, nhóm tự do hoặc cá nhân để mở song song
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => handleOpenFullTab()}
                  className="p-1.5 rounded-lg hover:bg-white/20 text-white transition-colors cursor-pointer"
                  title="Mở toàn màn hình trang Chat"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsPickerOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-white/20 text-white transition-colors cursor-pointer"
                  title="Đóng danh sách"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Open Windows Quick Controls */}
            {openWindows.length > 0 && (
              <div className="px-2.5 py-1.5 bg-indigo-50/70 dark:bg-indigo-950/30 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2 text-[10px] shrink-0">
                <span className="font-semibold text-indigo-700 dark:text-indigo-300">
                  Đang mở {openWindows.length} khung (tối đa {maxExpandedWindows} khung bung trên màn hình này)
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleMinimizeAll}
                    className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold hover:text-indigo-600 cursor-pointer"
                    title="Thu gọn tất cả xuống thanh nhỏ dưới đáy"
                  >
                    Thu gọn hết
                  </button>
                  <button
                    type="button"
                    onClick={handleCloseAll}
                    className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900 text-rose-600 font-bold hover:bg-rose-50 cursor-pointer"
                    title="Đóng tất cả hộp thoại chat"
                  >
                    Đóng hết
                  </button>
                </div>
              </div>
            )}

            {/* Search & Filter Pills */}
            <div className="p-2 border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2 text-slate-400" />
                <input
                  type="text"
                  value={quickSearch}
                  onChange={(e) => setQuickSearch(e.target.value)}
                  placeholder="Gõ tìm kênh phòng ban, nhóm chat, đồng nghiệp..."
                  className="w-full pl-7 pr-2.5 py-1.5 rounded-lg text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
                />
              </div>
              <div className="flex items-center gap-1 mt-1.5">
                {[
                  {
                    id: "ALL" as const,
                    label: "Tất cả",
                    count: deptChannels.length + groupChannels.length + directChannels.length,
                  },
                  { id: "GROUP" as const, label: "Phòng & Nhóm", count: totalGroupAndDeptCount },
                  { id: "DIRECT" as const, label: "Cá nhân", count: directChannels.length },
                ].map((tab) => {
                  const active = filterType === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilterType(tab.id)}
                      className={`flex-1 px-1.5 py-1 rounded-md text-[10px] font-bold transition-colors cursor-pointer truncate ${
                        active
                          ? "bg-indigo-600 text-white shadow-xs"
                          : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-800"
                      }`}
                    >
                      {tab.label} ({tab.count})
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Grouped Channel & Colleague List */}
            <div className="flex-1 overflow-y-auto p-2 space-y-2.5 bg-slate-50/40 dark:bg-slate-950/30">
              {/* 1. Kênh Công ty & Phòng ban */}
              {showGroupSections && deptChannels.length > 0 && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between px-1 text-[10px] font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">
                    <span>Kênh Công ty & Phòng ban</span>
                    <span>{deptChannels.length}</span>
                  </div>
                  {deptChannels.map((c) => renderPickerRow(c, c.department))}
                </div>
              )}

              {/* 2. Nhóm chat tự do & Dự án (sát ngay dưới Kênh Phòng ban) */}
              {showGroupSections && groupChannels.length > 0 && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between px-1 pt-0.5 text-[10px] font-bold uppercase tracking-wide text-purple-600 dark:text-purple-400">
                    <span>Nhóm chat tự do & Dự án</span>
                    <span>{groupChannels.length}</span>
                  </div>
                  {groupChannels.map((c) =>
                    renderPickerRow(
                      c,
                      c.channel_type === "PROJECT"
                        ? "Dự án"
                        : c.department && c.department !== "Tin nhắn riêng"
                        ? c.department
                        : "Nhóm tự do"
                    )
                  )}
                </div>
              )}

              {/* 3. Tin nhắn riêng (Cá nhân) — tách riêng bên dưới */}
              {showDirectSection && directChannels.length > 0 && (
                <div
                  className={`space-y-1 ${
                    showGroupSections && (deptChannels.length > 0 || groupChannels.length > 0)
                      ? "pt-2 border-t border-slate-200/80 dark:border-slate-800"
                      : ""
                  }`}
                >
                  <div className="flex items-center justify-between px-1 text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    <span>Tin nhắn riêng (Cá nhân)</span>
                    <span>{directChannels.length}</span>
                  </div>
                  {directChannels.map((c) => renderPickerRow(c, "1-1"))}
                </div>
              )}

              {/* 4. Bắt đầu chat riêng với đồng nghiệp */}
              {showDirectSection && filteredColleagues.length > 0 && (
                <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-1">
                  <div className="flex items-center justify-between px-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                    <span>Chat riêng đồng nghiệp</span>
                    <span>{filteredColleagues.length}</span>
                  </div>
                  {filteredColleagues.map((p, idx) => {
                    const cardColors = [
                      "bg-blue-50/90 hover:bg-blue-100 border border-blue-200/80 text-slate-800 dark:bg-blue-950/35 dark:hover:bg-blue-900/50 dark:border-blue-800/50 dark:text-slate-200",
                      "bg-emerald-50/90 hover:bg-emerald-100 border border-emerald-200/80 text-slate-800 dark:bg-emerald-950/35 dark:hover:bg-emerald-900/50 dark:border-emerald-800/50 dark:text-slate-200",
                      "bg-purple-50/90 hover:bg-purple-100 border border-purple-200/80 text-slate-800 dark:bg-purple-950/35 dark:hover:bg-purple-900/50 dark:border-purple-800/50 dark:text-slate-200",
                      "bg-amber-50/90 hover:bg-amber-100 border border-amber-200/80 text-slate-800 dark:bg-amber-950/35 dark:hover:bg-amber-900/50 dark:border-amber-800/50 dark:text-slate-200",
                      "bg-rose-50/90 hover:bg-rose-100 border border-rose-200/80 text-slate-800 dark:bg-rose-950/35 dark:hover:bg-rose-900/50 dark:border-rose-800/50 dark:text-slate-200",
                      "bg-cyan-50/90 hover:bg-cyan-100 border border-cyan-200/80 text-slate-800 dark:bg-cyan-950/35 dark:hover:bg-cyan-900/50 dark:border-cyan-800/50 dark:text-slate-200",
                    ];
                    return (
                      <button
                        key={p.id || p.full_name}
                        type="button"
                        onClick={() => handleStartDM(p.full_name)}
                        className={`w-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg text-left text-[11px] font-medium cursor-pointer transition-colors ${
                          cardColors[idx % cardColors.length]
                        }`}
                      >
                        <span className="truncate font-semibold">{p.full_name}</span>
                        <span className="text-[10px] text-slate-500 shrink-0">{p.department}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {deptChannels.length === 0 &&
                groupChannels.length === 0 &&
                directChannels.length === 0 &&
                (!showDirectSection || filteredColleagues.length === 0) && (
                  <div className="py-6 text-center text-[11px] text-slate-400">
                    Không tìm thấy kênh hoặc đồng nghiệp phù hợp.
                  </div>
                )}
            </div>
          </div>
        )}

        {/* Right-Corner Floating Trigger / "+" Button */}
        <div className="flex flex-col items-end gap-1.5">
          {openWindows.length > 0 && openWindows.some((w) => !w.minimized) && (
            <button
              type="button"
              onClick={handleMinimizeAll}
              className="w-9 h-9 rounded-xl bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 shadow-md flex items-center justify-center hover:text-indigo-600 hover:border-indigo-300 transition-all cursor-pointer"
              title="Thu gọn tất cả khung chat đang mở"
            >
              <Minimize2 className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsPickerOpen((v) => !v)}
            className="w-11 h-11 lg:w-12 lg:h-12 rounded-2xl bg-gradient-to-tr from-indigo-600 via-indigo-700 to-purple-600 text-white flex items-center justify-center shadow-xl shadow-indigo-600/30 hover:scale-105 active:scale-95 transition-all cursor-pointer relative"
            title={
              openWindows.length > 0
                ? `Mở thêm hộp thoại chat (${openWindows.length}/${MAX_DOCK_WINDOWS} đang mở)`
                : totalUnreadCount > 0
                ? `Bạn có ${totalUnreadCount} tin nhắn mới chưa đọc — Bấm để mở chat`
                : "Mở danh sách chọn nhanh kênh & đồng nghiệp"
            }
          >
            {openWindows.length > 0 ? (
              <Plus className={`w-5 h-5 lg:w-6 lg:h-6 transition-transform ${isPickerOpen ? "rotate-45" : ""}`} />
            ) : (
              <MessageSquare className="w-5 h-5 lg:w-5.5 lg:h-5.5" />
            )}

            {totalUnreadCount > 0 ? (
              <>
                <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 rounded-full bg-rose-600 text-white text-[10px] font-extrabold flex items-center justify-center border-2 border-white dark:border-slate-900 shadow-md z-10 animate-bounce">
                  {totalUnreadCount > 99 ? "99+" : totalUnreadCount}
                </span>
                <span className="absolute inset-0 rounded-2xl bg-rose-500/30 animate-ping pointer-events-none" />
              </>
            ) : openWindows.length > 0 ? (
              <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 rounded-full bg-emerald-600 text-white text-[9px] font-extrabold flex items-center justify-center border-2 border-white dark:border-slate-900 shadow-sm z-10">
                {openWindows.length}/{MAX_DOCK_WINDOWS}
              </span>
            ) : (
              <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 animate-pulse" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
