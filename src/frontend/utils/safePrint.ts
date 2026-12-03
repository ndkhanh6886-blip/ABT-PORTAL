/**
 * Shows a print document (built from data such as customer / product names) in a new window
 * without letting it run scripts.
 *
 * The old code wrote the HTML straight into a same-origin popup: a customer name containing
 * <script> would have run with the employee's portal session. Here the popup only holds a small
 * toolbar written by us, and the document itself is rendered in an iframe sandboxed WITHOUT
 * `allow-scripts` (scripts inside it, including injected ones, never run).
 *
 * Toolbar: print, download as a PDF file, portrait / landscape page, close (also Esc).
 */
export function writeSafePrintDocument(
  win: Window,
  html: string,
  opts: {
    autoPrint?: boolean;
    title?: string;
    orientation?: "portrait" | "landscape";
    /** Other versions of the same document (e.g. languages): one toolbar button each swaps the shown document. */
    alternates?: { label: string; html: string }[];
  } = {}
) {
  const autoPrint = opts.autoPrint !== false;
  const doc = win.document;
  doc.open();
  doc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>In tài liệu</title>
<style>
  html, body { margin: 0; height: 100%; background: #e2e8f0; }
  .bar { position: fixed; top: 10px; right: 14px; z-index: 10; display: flex; gap: 8px; }
  .bar button { font: 600 13px system-ui, sans-serif; padding: 8px 14px; border-radius: 10px; border: 0; cursor: pointer; background: #0284c7; color: #fff; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
  .bar button.secondary { background: #fff; color: #334155; }
  iframe { border: 0; width: 100%; height: 100%; background: #fff; display: block; }
  @media print {
    html, body { height: auto !important; background: #fff !important; overflow: visible !important; }
    .bar { display: none !important; }
  }
</style></head><body><div class="bar">
  <button id="tbr-orient-btn" class="secondary" type="button" title="Đổi khổ giấy dọc / ngang"></button>
  <button id="tbr-pdf-btn" class="secondary" type="button" title="Tải bản PDF về máy">⬇️ Tải PDF</button>
  <button id="tbr-print-btn" type="button">🖨 In</button>
  <button id="tbr-close-btn" class="secondary" type="button" title="Đóng (Esc)">✕ Đóng</button>
</div></body></html>`);
  doc.close();
  if (opts.title) doc.title = opts.title;

  const origin =
    (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
      ? window.location.origin
      : "") ||
    (win.location?.origin && win.location.origin !== "null" ? win.location.origin : "");

  const normalizePrintHtml = (rawHtml: string): string => {
    let out = String(rawHtml || "").replace(/\/logo-tbr\.png/g, "/logo-abt.png");
    if (origin && !/<base\s/i.test(out)) {
      if (/<head[^>]*>/i.test(out)) {
        out = out.replace(/<head([^>]*)>/i, `<head$1><base href="${origin}/">`);
      } else {
        out = `<base href="${origin}/">${out}`;
      }
    }
    return out;
  };

  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.setAttribute("title", "Tài liệu in");
  frame.srcdoc = normalizePrintHtml(html);
  doc.body.appendChild(frame);

  let orientation: "portrait" | "landscape" = opts.orientation || "portrait";
  const orientBtn = doc.getElementById("tbr-orient-btn");
  const applyOrientation = () => {
    if (orientBtn) orientBtn.textContent = orientation === "portrait" ? "📄 Khổ dọc" : "📄 Khổ ngang";
    try {
      const fd = frame.contentDocument;
      if (!fd || !fd.head) return;
      let st = fd.getElementById("tbr-orientation") as HTMLStyleElement | null;
      if (!st) {
        st = fd.createElement("style");
        st.id = "tbr-orientation";
        fd.head.appendChild(st);
      }
      // last @page rule wins over the size declared by the document itself
      // the document's own print / close buttons cannot work without scripts: the toolbar replaces them
      st.textContent = `@page { size: A4 ${orientation}; } .no-print { display: none !important; }`;
    } catch {}
  };
  applyOrientation();
  if (orientBtn) orientBtn.addEventListener("click", () => {
    orientation = orientation === "portrait" ? "landscape" : "portrait";
    applyOrientation();
  });

  const printFrame = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      win.print();
    }
  };
  const btn = doc.getElementById("tbr-print-btn");
  if (btn) btn.addEventListener("click", printFrame);

  // Tải PDF: chụp tài liệu đang hiển thị (html2canvas) rồi ghép thành file A4 nhiều trang (jsPDF), không qua hộp thoại in
  const pdfBtn = doc.getElementById("tbr-pdf-btn") as HTMLButtonElement | null;
  const pdfFileName = () => {
    const raw = (opts.title || frame.contentDocument?.title || doc.title || "Tai-lieu").trim();
    return `${raw.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").slice(0, 120) || "Tai-lieu"}.pdf`;
  };
  const savePdf = async () => {
    const fd = frame.contentDocument;
    if (!fd?.body || !pdfBtn) return;
    const label = pdfBtn.textContent;
    pdfBtn.disabled = true;
    pdfBtn.textContent = "⏳ Đang tạo PDF…";
    try {
      const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import("html2canvas"), import("jspdf")]);
      const target = fd.body;
      const canvas = await html2canvas(target, {
        scale: 2,
        useCORS: true,
        allowTaint: false,
        backgroundColor: "#ffffff",
        width: target.scrollWidth,
        height: target.scrollHeight,
        windowWidth: target.scrollWidth,
        windowHeight: target.scrollHeight,
        logging: false,
      });
      const pdf = new jsPDF({ orientation, unit: "mm", format: "a4", compress: true });
      const pageW = orientation === "portrait" ? 210 : 297;
      const pageH = orientation === "portrait" ? 297 : 210;
      const imgH = (canvas.height * pageW) / canvas.width;
      const img = canvas.toDataURL("image/jpeg", 0.92);
      let y = 0;
      pdf.addImage(img, "JPEG", 0, y, pageW, imgH, undefined, "FAST");
      for (let left = imgH - pageH; left > 1.5; left -= pageH) {
        y -= pageH;
        pdf.addPage();
        pdf.addImage(img, "JPEG", 0, y, pageW, imgH, undefined, "FAST");
      }
      pdf.save(pdfFileName());
    } catch (e) {
      win.alert(`Không tạo được file PDF: ${e instanceof Error ? e.message : String(e)}. Hãy dùng nút In và chọn "Lưu dưới dạng PDF".`);
    } finally {
      pdfBtn.disabled = false;
      pdfBtn.textContent = label;
    }
  };
  if (pdfBtn) pdfBtn.addEventListener("click", () => void savePdf());
  const closeBtn = doc.getElementById("tbr-close-btn");
  if (closeBtn) closeBtn.addEventListener("click", () => win.close());
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") win.close(); };
  doc.addEventListener("keydown", onKey);
  let firstLoad = true;
  const bar = doc.querySelector(".bar");
  if (bar && opts.alternates?.length) {
    for (const alt of opts.alternates) {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "secondary";
      b.textContent = alt.label;
      b.addEventListener("click", () => { frame.srcdoc = normalizePrintHtml(alt.html); });
      bar.insertBefore(b, bar.firstChild);
    }
  }
  frame.addEventListener("load", () => {
    try {
      const innerTitle = frame.contentDocument?.title;
      if (innerTitle && !opts.title) doc.title = innerTitle;
      frame.contentDocument?.addEventListener("keydown", onKey);
      frame.contentDocument?.querySelectorAll("img").forEach((img) => {
        if (img.complete && img.naturalWidth === 0) {
          img.style.display = "none";
        } else {
          img.addEventListener("error", () => {
            img.style.display = "none";
          });
        }
      });
    } catch {}
    applyOrientation();
    if (autoPrint && firstLoad) setTimeout(printFrame, 400);
    firstLoad = false;
  });
  win.focus();
}

const escAttr = (s: string) =>
  String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/**
 * In một vùng DOM cụ thể (ví dụ: nội dung Biên bản, Hợp đồng, Bảng kê trong Modal)
 * ra cửa sổ A4 độc lập thay vì gọi `window.print()` trên trang chính (tránh lỗi in ra 3–8 trang giao diện nền).
 */
export function printDomElementA4(
  elementOrId: HTMLElement | string | null,
  title = "In chứng từ A4",
  orientation: "portrait" | "landscape" = "portrait"
) {
  if (typeof window === "undefined") return;
  const el =
    typeof elementOrId === "string" ? document.getElementById(elementOrId) : elementOrId;
  if (!el) return;

  const win = window.open("", "_blank", "width=960,height=860");
  if (!win) {
    window.alert("Trình duyệt đang chặn cửa sổ bật lên (Pop-up). Vui lòng cho phép Pop-up để in chứng từ.");
    return;
  }

  // Clone style sheets from main document so Tailwind utility classes render identically on white paper
  const styleLinks = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
    .map((node) => node.outerHTML)
    .join("\n");

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escAttr(title)}</title>
  ${styleLinks}
  <style>
    @page { size: A4 ${orientation}; margin: 10mm 12mm; }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      height: auto !important;
      min-height: 0 !important;
      background: #ffffff !important;
      color: #0f172a !important;
      overflow: visible !important;
    }
    .print-sheet-wrapper {
      max-width: 100% !important;
      margin: 0 auto !important;
      padding: 8px !important;
      background: #ffffff !important;
      color: #0f172a !important;
      box-shadow: none !important;
    }
    .no-print { display: none !important; }
  </style>
</head>
<body class="bg-white text-slate-900">
  <div class="print-sheet-wrapper">${el.innerHTML}</div>
</body>
</html>`;

  writeSafePrintDocument(win, html, { title, orientation, autoPrint: true });
}

/**
 * In đúng 1 chứng từ / tệp đính kèm đang mở trong trình xem (PDF, Ảnh chụp chứng từ, Word, Excel, Text)
 * mà KHÔNG BAO GIỜ gọi `window.print()` trên trang nền (tránh lỗi in ra 3–8 trang danh sách phía sau modal).
 */
export function printAttachmentFromViewer(opts: {
  url: string;
  viewerUrl?: string;
  name?: string;
  isPdf?: boolean;
  isImg?: boolean;
  pdfIframeId?: string;
  fallbackContainerId?: string;
}) {
  if (typeof window === "undefined") return;
  const name = opts.name || "Chứng từ đính kèm";
  const url = opts.viewerUrl || opts.url || "";

  // 1. Nếu là file PDF: gọi trực tiếp lệnh in của khung PDF iframe (chỉ in đúng các trang của file PDF)
  if (opts.isPdf) {
    const iframe =
      (opts.pdfIframeId ? (document.getElementById(opts.pdfIframeId) as HTMLIFrameElement | null) : null) ||
      (document.querySelector('iframe[data-pdf-viewer="true"]') as HTMLIFrameElement | null);
    if (iframe && iframe.contentWindow) {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
        return;
      } catch {
        // Fallback mở tab PDF riêng để in
      }
    }
    const pdfWin = window.open(url, "_blank");
    if (!pdfWin) {
      window.alert("Trình duyệt đang chặn cửa sổ bật lên (Pop-up). Vui lòng cho phép Pop-up để in PDF.");
    }
    return;
  }

  // 2. Nếu là Ảnh chụp chứng từ / hóa đơn: mở cửa sổ in A4 vừa khít 1 trang giấy duy nhất
  if (opts.isImg) {
    const win = window.open("", "_blank", "width=950,height=850");
    if (!win) {
      window.alert("Trình duyệt đang chặn cửa sổ bật lên (Pop-up). Vui lòng cho phép Pop-up để in ảnh chứng từ.");
      return;
    }
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escAttr(name)}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      text-align: center;
      height: auto !important;
    }
    .img-wrap {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      page-break-inside: avoid;
    }
    img {
      max-width: 100%;
      max-height: 272mm;
      width: auto;
      height: auto;
      object-fit: contain;
      display: block;
      margin: 0 auto;
    }
  </style>
</head>
<body>
  <div class="img-wrap">
    <img src="${escAttr(opts.url)}" alt="${escAttr(name)}" />
  </div>
</body>
</html>`;
    writeSafePrintDocument(win, html, { title: name, orientation: "portrait", autoPrint: true });
    return;
  }

  // 3. Nếu là tài liệu Word (.docx/.doc), Excel (.xlsx/.csv), Text đang hiển thị qua DirectFileViewer
  if (opts.fallbackContainerId) {
    const el = document.getElementById(opts.fallbackContainerId);
    if (el) {
      printDomElementA4(el, name, "portrait");
      return;
    }
  }
  const viewerEl = document.querySelector('[data-direct-file-printable="true"]') as HTMLElement | null;
  if (viewerEl) {
    printDomElementA4(viewerEl, name, "portrait");
  }
}
