// Report Maker photo pass-through: only Cloudinary images
const test = require("node:test");
const assert = require("node:assert/strict");
const t = require("./helpers/memdb");
const { router, allowed } = require("../reportImage");

test.after(() => t.closeAll());

test("only Cloudinary image addresses are fetched", () => {
  assert.ok(allowed("https://res.cloudinary.com/dvb9pv3td/image/upload/v1/art-academy-reports/a.jpg"));
  for (const bad of [
    "http://res.cloudinary.com/dvb9pv3td/image/upload/a.jpg", // not https
    "https://evil.com/dvb9pv3td/image/upload/a.jpg",
    "https://res.cloudinary.com.evil.com/x/image/upload/a.jpg",
    "https://res.cloudinary.com/dvb9pv3td/raw/upload/notes.docx", // not an image
    "https://user@res.cloudinary.com@169.254.169.254/x/image/a.jpg",
    "file:///etc/passwd", "", undefined,
  ]) assert.equal(allowed(bad), null, bad);
});

test("endpoint: passes the image through, refuses anything else", async () => {
  const realFetch = global.fetch;
  const asked = [];
  global.fetch = async (url, init) => {
    if (!/^https:\/\/(res\.cloudinary\.com|example\.com)\//.test(String(url))) return realFetch(url, init); // the test's own calls
    asked.push(String(url));
    if (String(url).endsWith("/doc.jpg")) return new Response("<html>", { headers: { "content-type": "text/html" } });
    return new Response(Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
  };
  try {
    const api = await t.serve((app) => app.use("/api", router));
    const ok = await api("GET", `/api/report-image?url=${encodeURIComponent("https://res.cloudinary.com/demo/image/upload/a.jpg")}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/jpeg");
    const bad = await api("GET", `/api/report-image?url=${encodeURIComponent("https://example.com/a.jpg")}`);
    assert.equal(bad.status, 400);
    const notImage = await api("GET", `/api/report-image?url=${encodeURIComponent("https://res.cloudinary.com/demo/image/upload/doc.jpg")}`);
    assert.equal(notImage.status, 502);
    assert.deepEqual(asked, ["https://res.cloudinary.com/demo/image/upload/a.jpg", "https://res.cloudinary.com/demo/image/upload/doc.jpg"], "never fetched the other site");
  } finally {
    global.fetch = realFetch;
  }
});
