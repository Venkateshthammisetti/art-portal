// Report Maker: the monthly report is always one A4 page.
// - The preview is always laid out as an A4 page (210 mm wide), on phones too,
//   and shown scaled down to fit the screen (usePageFit).
// - The PDF is captured with the desktop layout (the window's own width, at least 1280 px), and if the report is longer
//   than one page it is shrunk to fit on a single page instead of spilling
//   onto a second one (makeOnePagePdf).
import { useEffect, useState } from "react";

const MM = 96 / 25.4; // CSS px per mm
export const A4_W_PX = 210 * MM; // ≈ 794
export const A4_H_PX = 297 * MM; // ≈ 1123

// How much the page has to shrink to fit one A4 page (1 = fits as it is)
export const fitRatio = (heightPx) => (heightPx > A4_H_PX + 1 ? A4_H_PX / heightPx : 1);

// Photos come from Cloudinary (another site). The preview shows them from the
// browser's saved copy, which can lack the "allowed for other sites" (CORS)
// header, so the PDF renderer couldn't use them and left empty boxes. Before
// capturing, fetch each photo fresh (skipping that saved copy) and put it into
// the page as data; put the original addresses back afterwards.
const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(blob);
});
const loaded = (img) => (img.complete && img.naturalWidth ? Promise.resolve() : new Promise((resolve) => {
  img.addEventListener("load", resolve, { once: true });
  img.addEventListener("error", resolve, { once: true });
  setTimeout(resolve, 5000);
}));
// viaServer(url) → Blob: fallback through our API (GET /api/report-image)
export const inlineImages = async (element, viaServer = null) => {
  const imgs = [...element.querySelectorAll("img")].filter((img) => {
    const src = img.getAttribute("src") || "";
    return /^https?:/i.test(src) && new URL(src, window.location.href).origin !== window.location.origin;
  });
  const originals = [];
  await Promise.all(imgs.map(async (img) => {
    const src = img.getAttribute("src");
    try {
      let blob = null;
      try {
        const res = await fetch(src, { mode: "cors", cache: "reload" });
        if (res.ok) blob = await res.blob();
      } catch { /* not allowed for other sites: ask our server below */ }
      if (!blob && viaServer) blob = await viaServer(src);
      if (!blob) return;
      const data = await toDataUrl(blob);
      originals.push([img, src]);
      img.setAttribute("src", data);
      await loaded(img);
    } catch { /* leave it: html2canvas tries the address itself */ }
  }));
  const restoreFit = fitImagesToBoxes(element);
  return () => {
    restoreFit();
    originals.forEach(([img, src]) => img.setAttribute("src", src));
  };
};

// html2canvas ignores object-fit and stretches every photo to its box, so
// portrait and landscape artwork came out squashed. Draw each photo at its
// box's exact size first (whole picture on the tile colour for "contain",
// centre-cropped for "cover"), so nothing is left to stretch.
const fitImagesToBoxes = (element) => {
  const undo = [];
  element.querySelectorAll("img").forEach((img) => {
    try {
      const cs = window.getComputedStyle(img);
      const fit = cs.objectFit;
      if (fit !== "contain" && fit !== "cover") return;
      const bw = img.clientWidth;
      const bh = img.clientHeight;
      const iw = img.naturalWidth;
      const ih = img.naturalHeight;
      if (!bw || !bh || !iw || !ih) return;
      if (Math.abs(bw / bh - iw / ih) < 0.01) return; // already the box's shape
      const S = 3; // sharp at the PDF's 2x render
      const c = document.createElement("canvas");
      c.width = Math.round(bw * S);
      c.height = Math.round(bh * S);
      const ctx = c.getContext("2d");
      const bg = cs.backgroundColor;
      ctx.fillStyle = bg && bg !== "transparent" && !/rgba\(.*,\s*0\)$/.test(bg) ? bg : "#ffffff";
      ctx.fillRect(0, 0, c.width, c.height);
      const k = fit === "cover" ? Math.max(c.width / iw, c.height / ih) : Math.min(c.width / iw, c.height / ih);
      const w = iw * k;
      const h = ih * k;
      ctx.drawImage(img, (c.width - w) / 2, (c.height - h) / 2, w, h);
      const data = c.toDataURL("image/jpeg", 0.92);
      undo.push([img, img.getAttribute("src"), img.style.objectFit]);
      img.setAttribute("src", data);
      img.style.objectFit = "fill";
    } catch { /* a photo the browser won't let us read: html2canvas draws it as before */ }
  });
  return () => undo.forEach(([img, src, of]) => { img.setAttribute("src", src); img.style.objectFit = of; });
};

// Build the PDF with html2pdf (loaded from the CDN) and keep it to one page.
// Returns the jsPDF document: .save(name) or .output("blob").
export const makeOnePagePdf = async (html2pdf, element, opt, viaServer = null) => {
  // Capture with the desktop layout (at least 1280 px wide). Never narrower than
  // the real window: html2pdf centres the page in the real window, so a
  // different width on a wide screen shifts the page and cuts off its left side.
  const windowWidth = Math.max(1280, Math.ceil(window.innerWidth || 0), document.documentElement.clientWidth || 0);
  const restore = await inlineImages(element, viaServer);
  let worker;
  let pdf;
  try {
    worker = html2pdf()
      .set({ ...opt, html2canvas: { ...(opt.html2canvas || {}), windowWidth } })
      .from(element)
      .toPdf();
    pdf = await worker.get("pdf");
  } finally {
    restore();
  }
  const pages = pdf.getNumberOfPages();
  if (pages <= 1) return pdf;

  const canvas = await worker.get("canvas");
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const fullH = (canvas.height / canvas.width) * pageW;
  const h = Math.min(pageH, fullH);
  const w = h === fullH ? pageW : (canvas.width / canvas.height) * pageH;

  // Replace every page with one page holding the whole report, shrunk to fit
  pdf.addPage();
  for (let i = pages; i >= 1; i--) pdf.deletePage(i);
  pdf.addImage(canvas.toDataURL("image/jpeg", 0.95), "JPEG", (pageW - w) / 2, 0, w, h);
  return pdf;
};

// Scale the A4 preview down to the space available, and report its length.
export const usePageFit = (panelRef, pageRef, deps = []) => {
  const [fit, setFit] = useState({ scale: 1, height: A4_H_PX });
  useEffect(() => {
    const panel = panelRef.current;
    const page = pageRef.current;
    if (!panel || !page) return undefined;
    const measure = () => {
      const cs = window.getComputedStyle(panel);
      const room = panel.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
      const scale = room > 0 ? Math.min(1, room / A4_W_PX) : 1;
      const height = page.offsetHeight || A4_H_PX;
      setFit((f) => (Math.abs(f.scale - scale) < 0.001 && Math.abs(f.height - height) < 1 ? f : { scale, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(panel);
    ro.observe(page);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return fit;
};
