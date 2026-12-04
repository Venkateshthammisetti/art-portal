// Report Maker: GET /api/report-image?url=<Cloudinary image>
// Hands a student's artwork photo to the browser so it can be drawn into the
// report PDF when the browser can't read it from Cloudinary directly (the PDF
// renderer needs the photo to be allowed for other sites). Only Cloudinary
// image addresses, only images, up to 10 MB; nothing else can be fetched.
const express = require("express");

const MAX_BYTES = 10 * 1024 * 1024;
const allowed = (raw) => {
  try {
    const u = new URL(String(raw));
    return u.protocol === "https:" && u.hostname === "res.cloudinary.com" && /^\/[\w-]+\/image\//.test(u.pathname) ? u : null;
  } catch {
    return null;
  }
};

const router = express.Router();
router.get("/report-image", async (req, res) => {
  const url = allowed(req.query.url);
  if (!url) return res.status(400).json({ message: "Only Cloudinary images" });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: "error" });
    const type = r.headers.get("content-type") || "";
    if (!r.ok || !type.startsWith("image/")) return res.status(502).json({ message: "Couldn't load the image" });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) return res.status(413).json({ message: "Image too large" });
    res.set({ "Content-Type": type, "Cache-Control": "private, max-age=3600" });
    res.send(buf);
  } catch {
    res.status(502).json({ message: "Couldn't load the image" });
  } finally {
    clearTimeout(timer);
  }
});

module.exports = { router, allowed };
