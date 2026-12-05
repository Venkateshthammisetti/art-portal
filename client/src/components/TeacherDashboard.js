import React, { useState, useEffect, useRef } from "react";
import axios from "axios";
import { TeacherReportThread } from "./ParentSelf";
import { StudentProfileSheet, TMoreSheet, TeacherInbox, useTeacherThreads, absenceFor, istDateKey, useTodayNotes, ClassNoteSheet, ReportsDueCard, AtRiskCard, reportMonthKey, ReportShareSheet, reportMessage } from "./TeacherExtras";
import notify from "../utils/notify";
import ToastHost from "./ToastHost";
import ClassAttendanceCard from "./ClassAttendanceCard";
import MonthlyAttendanceSummary, { PctCell, statsFor } from "./TeacherAttendanceSummary";
import imageCompression from "browser-image-compression";
import { makeOnePagePdf, usePageFit, fitRatio } from "../utils/onePagePdf";
import "./TeacherDashboard.css";
import BirthdayNotificationBell from "./BirthdayNotifications";
import ListCountHeader from "./ListCountHeader";
import { ArtworkViewer, ArtThumb, useIncrementalList, GridSentinel } from "./ArtworkViewer";

import {
  IconGallery as IconGalleryShared,
  IconLogout as IconLogoutShared,
  IconUpload,
  IconCalendar,
  IconArt,
  IconDownload,
  IconTrash,
  IconSun,
  IconMoon,
  IconBell,
  IconSearch,
  IconSettings,
  IconClipboard,
  IconChart,
  IconOnlineClass,
  IconOfflineClass,
  IconSave,
  IconNote,
  IconInbox,
  IconAttach,
  IconEdit,
  IconTrophy,
  IconCheck,
  IconLaunch,
  IconStar,
  IconGreeting,
  IconSchedule as IconScheduleShared,
  IconMore,
} from "./Icons";

// IMAGES (same as Admin Dashboard)
import logoImg from "./new-logo.png";
import titleImg from "./logo-title-copy.png";

// --- HELPER: Convert VAPID key for push subscription ---
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

// --- CONFIGURATION ---
const GRID_START_HOUR = 6;
const GRID_END_HOUR = 23;
const ROW_HEIGHT = 60;

// ==========================================
// 1. HELPER & TAB COMPONENTS (Defined First)
// ==========================================

// --- TAB: GALLERY (MULTI-UPLOAD & VIEW) ---
const TeacherGalleryTab = ({ students, teacherId }) => {
  // -- Upload States --
  const [selectedStudent, setSelectedStudent] = useState("");
  const [title, setTitle] = useState("");
  const [medium, setMedium] = useState("Painting");
  const [artworkDate, setArtworkDate] = useState(
    new Date().toISOString().split("T")[0]
  );

  // Handle Arrays for Multiple Files
  const [imageFiles, setImageFiles] = useState([]);
  const [previewUrls, setPreviewUrls] = useState([]);
  // per-photo upload state: "queued" | "uploading" | "done" | "failed"
  const [fileStatus, setFileStatus] = useState([]);

  const [uploading, setUploading] = useState(false);
  const [progressMsg, setProgressMsg] = useState("");

  // -- Multi-Select States --
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // -- Edit Date States (single + bulk) --
  const [dateEditTarget, setDateEditTarget] = useState(null); // { type: "single", id } | { type: "bulk", ids }
  const [dateEditValue, setDateEditValue] = useState(
    new Date().toISOString().split("T")[0],
  );
  const [savingDate, setSavingDate] = useState(false);

  // -- Gallery View States --
  const [artwork, setArtwork] = useState([]);
  const [loadingGallery, setLoadingGallery] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(null);

  // -- Date Filters --
  const [filterYear, setFilterYear] = useState(
    new Date().getFullYear().toString(),
  );
  const [filterMonth, setFilterMonth] = useState("all");

  // 1. Fetch Artwork
  useEffect(() => {
    setLoadingGallery(true);
    let url = "";
    // NOTE: Use http://localhost:5000 if running locally
    const baseUrl = "https://art-portal-7n6r.onrender.com";

    if (selectedStudent && selectedStudent !== "all") {
      url = `${baseUrl}/api/gallery/student/${selectedStudent}`;
    } else {
      url = `${baseUrl}/api/gallery`;
    }

    axios
      .get(url)
      .then((res) => setArtwork(res.data))
      .catch((err) => console.error("Gallery fetch error:", err))
      .finally(() => setLoadingGallery(false));
  }, [selectedStudent]);

  // 2. Filter Logic
  const filteredArtwork = artwork.filter((art) => {
    if (!art.dateCreated) return false;
    const date = new Date(art.dateCreated);
    const artYear = date.getFullYear().toString();
    const artMonth = date.getMonth();

    const yearMatch = filterYear === "all" || artYear === filterYear;
    const monthMatch =
      filterMonth === "all" || artMonth === parseInt(filterMonth);

    return yearMatch && monthMatch;
  });
  // Long galleries render in batches as you scroll (1,000+ artworks in "All")
  const { visible: visibleArtwork, hasMore: hasMoreArt, showMore: showMoreArt } = useIncrementalList(filteredArtwork);

  // 3. Multi-Image Compression
  const handleFileChange = async (e) => {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;

    const newPreviews = files.map((file) => URL.createObjectURL(file));
    setPreviewUrls(newPreviews);
    setImageFiles([]);
    setFileStatus(files.map(() => "queued"));

    const options = {
      maxSizeMB: 0.3,
      maxWidthOrHeight: 1200,
      useWebWorker: true,
    };
    const compressedBatch = [];

    setProgressMsg("Compressing images...");

    try {
      for (const file of files) {
        const compressed = await imageCompression(file, options);
        compressedBatch.push(compressed);
      }
      setImageFiles(compressedBatch);
      setProgressMsg(`${compressedBatch.length} images ready to upload.`);
    } catch (error) {
      notify.info("Couldn't shrink some photos, so the originals will be uploaded.");
      setImageFiles(files);
    }
  };

  // 4. Multi-Image Upload. Each photo has its own status; "Retry failed" only
  // re-sends the photos that did not go through, and the parent is notified
  // once, when the whole batch is in.
  const handleUpload = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    if (!selectedStudent || selectedStudent === "all") {
      notify.error("Please select a specific student.");
      return;
    }
    if (imageFiles.length === 0) {
      notify.error("Please choose images.");
      return;
    }

    setUploading(true);
    const status = imageFiles.map((_, i) => (fileStatus[i] === "done" ? "done" : "queued"));
    setFileStatus([...status]);
    const todo = status.map((st, i) => (st === "done" ? -1 : i)).filter((i) => i >= 0);

    for (let n = 0; n < todo.length; n++) {
      const i = todo[n];
      status[i] = "uploading";
      setFileStatus([...status]);
      setProgressMsg(`Uploading ${n + 1} of ${todo.length}...`);

      const formData = new FormData();
      formData.append("studentId", selectedStudent);
      formData.append("teacherId", teacherId);
      formData.append("title", imageFiles.length > 1 ? `${title} (${i + 1})` : title);
      formData.append("medium", medium);
      formData.append("image", imageFiles[i]);
      // Use the date selected by the teacher (defaults to today)
      formData.append("dateCreated", new Date(`${artworkDate}T12:00:00`).toISOString());

      try {
        const res = await axios.post(
          "https://art-portal-7n6r.onrender.com/api/gallery/upload",
          formData,
          { headers: { "Content-Type": "multipart/form-data" } },
        );
        setArtwork((prev) => [res.data.artwork, ...prev]);
        status[i] = "done";
      } catch (err) {
        console.error("Upload failed for one image", err);
        status[i] = "failed";
      }
      setFileStatus([...status]);
    }

    setUploading(false);
    const doneCount = status.filter((st) => st === "done").length;
    const failedCount = status.length - doneCount;
    if (failedCount > 0) {
      setProgressMsg(`⚠️ ${doneCount} of ${status.length} uploaded. ${failedCount} failed.`);
      notify.error(`${failedCount} photo${failedCount === 1 ? "" : "s"} didn't upload.`, { retry: handleUpload });
      return;
    }

    setProgressMsg("✅ All uploaded!");
    try {
      await axios.post("https://art-portal-7n6r.onrender.com/api/notifications/batch-alert", {
        studentId: selectedStudent,
        count: doneCount,
      });
      notify.success(`Uploaded ${doneCount} photo${doneCount === 1 ? "" : "s"}. The parent has been told.`);
    } catch (err) {
      console.error("Failed to send notification", err);
      notify.info(`Uploaded ${doneCount} photo${doneCount === 1 ? "" : "s"}, but the parent notification didn't send.`);
    }
    setTitle("");
    setArtworkDate(new Date().toISOString().split("T")[0]);
    setImageFiles([]);
    setPreviewUrls([]);
    setFileStatus([]);
    setTimeout(() => setProgressMsg(""), 3000);
  };

  // 5. Delete Handler
  const handleDelete = async (e, artId) => {
    e.stopPropagation();
    if (window.confirm("Delete this artwork?")) {
      try {
        await axios.delete(
          `https://art-portal-7n6r.onrender.com/api/gallery/${artId}`,
        );
        setArtwork(artwork.filter((art) => art._id !== artId));
        if (lightboxIndex !== null) setLightboxIndex(null);
      } catch (err) {
        notify.error("Error deleting.");
      }
    }
  };

  // 5b. Multi-Select Toggle
  const toggleSelectId = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSelectAll = () => {
    if (selectedIds.length === filteredArtwork.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredArtwork.map((a) => a._id));
    }
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds([]);
  };

  // 5c. Bulk Delete Handler
  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    if (
      !window.confirm(
        `Delete ${selectedIds.length} artwork${selectedIds.length > 1 ? "s" : ""}? This cannot be undone.`
      )
    )
      return;

    setBulkDeleting(true);
    try {
      await axios.post(
        "https://art-portal-7n6r.onrender.com/api/gallery/bulk-delete",
        { ids: selectedIds }
      );
      setArtwork((prev) => prev.filter((a) => !selectedIds.includes(a._id)));
      setSelectedIds([]);
      setSelectMode(false);
    } catch (err) {
      notify.error("Error deleting artworks.");
    } finally {
      setBulkDeleting(false);
    }
  };

  // Selection only makes sense for what's on screen — drop it when the view changes
  useEffect(() => {
    setSelectedIds([]);
  }, [selectedStudent, filterYear, filterMonth]);

  // 5d. Edit Date — open (single artwork or bulk-selected)
  // Local YYYY-MM-DD (toISOString would shift the day in non-UTC timezones)
  const toDateInputValue = (date) => {
    const d = new Date(date);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  const openEditDate = (e, art) => {
    if (e) e.stopPropagation();
    setDateEditValue(toDateInputValue(art.dateCreated));
    setDateEditTarget({ type: "single", id: art._id });
  };

  const openBulkEditDate = () => {
    if (selectedIds.length === 0) return;
    // Prefill with the shared date if every selected artwork has the same one
    const selectedDates = artwork
      .filter((a) => selectedIds.includes(a._id))
      .map((a) => toDateInputValue(a.dateCreated));
    const allSame = selectedDates.every((d) => d === selectedDates[0]);
    setDateEditValue(
      allSame && selectedDates[0] ? selectedDates[0] : toDateInputValue(new Date()),
    );
    setDateEditTarget({ type: "bulk", ids: selectedIds });
  };

  const closeEditDate = () => setDateEditTarget(null);

  // 5e. Edit Date — save (single PUT or bulk POST)
  const saveEditDate = async () => {
    if (!dateEditTarget || !dateEditValue) return;
    // Local noon keeps the chosen day intact across timezones
    const isoDate = new Date(`${dateEditValue}T12:00:00`).toISOString();
    setSavingDate(true);
    try {
      if (dateEditTarget.type === "single") {
        await axios.put(
          `https://art-portal-7n6r.onrender.com/api/gallery/${dateEditTarget.id}/date`,
          { dateCreated: isoDate },
        );
        // Merge only the date — the response isn't populated, so replacing
        // the whole object would drop studentId.childName in the "all" view
        setArtwork((prev) =>
          prev.map((a) =>
            a._id === dateEditTarget.id ? { ...a, dateCreated: isoDate } : a,
          ),
        );
      } else {
        await axios.post(
          "https://art-portal-7n6r.onrender.com/api/gallery/bulk-update-date",
          { ids: dateEditTarget.ids, dateCreated: isoDate },
        );
        setArtwork((prev) =>
          prev.map((a) =>
            dateEditTarget.ids.includes(a._id)
              ? { ...a, dateCreated: isoDate }
              : a,
          ),
        );
        setSelectedIds([]);
        setSelectMode(false);
      }
      setDateEditTarget(null);
    } catch (err) {
      notify.error("Error updating date.");
    } finally {
      setSavingDate(false);
    }
  };

  // 6. Download Handler
  const handleDownload = async (e, imageUrl, title) => {
    e.stopPropagation();
    try {
      const response = await fetch(imageUrl);
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      const extension = blob.type.split("/")[1] || "jpg";
      link.download = `${title || "artwork"}.${extension}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (err) {
      notify.error("Couldn't download the image. It may be blocked by the browser.");
    }
  };

  // Years that have artwork (plus this year, the default filter), newest first
  const years = [...new Set([
    new Date().getFullYear(),
    ...artwork.map((a) => a.dateCreated && new Date(a.dateCreated).getFullYear()).filter(Boolean),
  ])].sort((x, y) => y - x);
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  return (
    <div className="form-wrapper gallery-wrapper">
      {/* MODERN FILTER BAR */}
      <div className="gallery-filter-bar">
        <h3 className="gallery-filter-title">
          <IconGalleryShared /> Gallery Manager
          <span className="gallery-count-badge">{filteredArtwork.length}</span>
        </h3>
        <div className="gallery-filter-controls">
          <select className="gallery-filter-select" value={selectedStudent} onChange={(e) => setSelectedStudent(e.target.value)} style={{ minWidth: "150px" }}>
            <option value="all">All Students</option>
            <option disabled>──────────</option>
            {/* Active and inactive students both get artwork surfaced here — grouped
                so an inactive student's gallery stays easy to find, not just present. */}
            <optgroup label="Active">
              {students.filter((s) => s.isActive !== false).sort((a, b) => (a.childName || "").localeCompare(b.childName || "")).map((s) => (
                <option key={s._id} value={s._id}>{s.childName}</option>
              ))}
            </optgroup>
            {students.some((s) => s.isActive === false) && (
              <optgroup label="Inactive">
                {students.filter((s) => s.isActive === false).sort((a, b) => (a.childName || "").localeCompare(b.childName || "")).map((s) => (
                  <option key={s._id} value={s._id}>{s.childName}</option>
                ))}
              </optgroup>
            )}
          </select>
          <select className="gallery-filter-select" value={filterYear} onChange={(e) => setFilterYear(e.target.value)}>
            <option value="all">All Years</option>
            {years.map((y) => (<option key={y} value={y}>{y}</option>))}
          </select>
          <select className="gallery-filter-select" value={filterMonth} onChange={(e) => setFilterMonth(e.target.value)}>
            <option value="all">All Months</option>
            {months.map((m, i) => (<option key={i} value={i}>{m}</option>))}
          </select>
        </div>
      </div>

      {/* UPLOAD SECTION */}
      {selectedStudent && selectedStudent !== "all" && (
        <div
          className="gallery-upload"
          style={{
            background: "#eff6ff",
            padding: "20px",
            borderRadius: "12px",
            marginBottom: "30px",
            border: "1px border #bfdbfe",
          }}
        >
          <h4 style={{ marginTop: 0, color: "#1e40af" }}><IconUpload /> Batch Upload</h4>
          <div
            className="gallery-upload-grid"
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "20px",
            }}
          >
            <form
              onSubmit={handleUpload}
              style={{ display: "flex", flexDirection: "column", gap: "10px" }}
            >
              <input
                type="text"
                placeholder="Title (e.g. Sketching)"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                style={{
                  padding: "10px",
                  borderRadius: "6px",
                  border: "1px solid #cbd5e1",
                }}
              />
              <select
                value={medium}
                onChange={(e) => setMedium(e.target.value)}
                style={{
                  padding: "10px",
                  borderRadius: "6px",
                  border: "1px solid #cbd5e1",
                }}
              >
                <option>Painting</option>
                <option>Pencil</option>
                <option>Color Pencil</option>
                <option>Charcoal Pencil</option>
                <option>Oil Pastel</option>
                <option>Mixed Media</option>
              </select>
              <input
                type="date"
                value={artworkDate}
                onChange={(e) => setArtworkDate(e.target.value)}
                style={{
                  padding: "10px",
                  borderRadius: "6px",
                  border: "1px solid #cbd5e1",
                }}
              />
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={handleFileChange}
                required
                style={{
                  padding: "10px",
                  background: "var(--bg-card)",
                  borderRadius: "6px",
                }}
              />
              <button
                type="submit"
                disabled={uploading}
                className="save-btn"
                style={{ opacity: uploading ? 0.7 : 1 }}
              >
                {uploading
                  ? "Processing..."
                  : fileStatus.some((st) => st === "failed")
                    ? `Retry ${fileStatus.filter((st) => st === "failed").length} failed`
                    : `Upload ${imageFiles.length > 0 ? imageFiles.length + " Images" : ""}`}
              </button>
              {progressMsg && (
                <div
                  style={{
                    color: "#2563eb",
                    fontWeight: "bold",
                    fontSize: "0.9rem",
                  }}
                >
                  {progressMsg}
                </div>
              )}
            </form>
            {/* PREVIEW */}
            <div
              className="gallery-preview"
              style={{
                background: "#fff",
                borderRadius: "8px",
                padding: "10px",
                border: "2px dashed #cbd5e1",
                minHeight: "150px",
              }}
            >
              {previewUrls.length > 0 ? (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(80px, 1fr))",
                    gap: "8px",
                  }}
                >
                  {previewUrls.map((url, i) => (
                    <div key={i} className={`up-thumb ${fileStatus[i] || ""}`}>
                      <img
                        src={url}
                        alt={`Preview ${i + 1}${fileStatus[i] === "failed" ? " (upload failed)" : fileStatus[i] === "done" ? " (uploaded)" : ""}`}
                        style={{
                          width: "100%",
                          height: "80px",
                          objectFit: "cover",
                          borderRadius: "4px",
                          border: "1px solid #e2e8f0",
                        }}
                      />
                      {fileStatus[i] && fileStatus[i] !== "queued" && (
                        <span className={`up-badge ${fileStatus[i]}`} aria-hidden="true">
                          {fileStatus[i] === "done" ? "✓" : fileStatus[i] === "failed" ? "!" : "…"}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  style={{
                    height: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "var(--muted-ui, #64748b)",
                  }}
                >
                  Preview Area
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* PORTFOLIO HEADER + SELECT MODE */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px", flexWrap: "wrap", gap: "10px" }}>
        <ListCountHeader
          label={selectedStudent === "all" ? "Class Portfolio" : "Student Portfolio"}
          count={filteredArtwork.length}
          total={artwork.length}
          style={{ padding: 0 }}
        />
        {filteredArtwork.length > 0 && (
          <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
            {selectMode && (
              <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--text-muted)" }}>
                {selectedIds.length} selected
              </span>
            )}
            {selectMode ? (
              <>
                <button onClick={handleSelectAll} style={{ background: "none", border: "1px solid #cbd5e1", borderRadius: "8px", padding: "6px 12px", fontSize: "0.8rem", fontWeight: 600, cursor: "pointer", color: "#2563eb" }}>
                  {selectedIds.length === filteredArtwork.length ? "Deselect All" : "Select All"}
                </button>
                <button onClick={openBulkEditDate} disabled={selectedIds.length === 0}
                  style={{ background: "none", border: "1px solid #cbd5e1", borderRadius: "8px", padding: "6px 12px", fontSize: "0.8rem", fontWeight: 600, cursor: selectedIds.length > 0 ? "pointer" : "not-allowed", color: "#2563eb", opacity: selectedIds.length === 0 ? 0.5 : 1 }}>
                  <IconCalendar /> Change Date{selectedIds.length > 0 ? ` (${selectedIds.length})` : ""}
                </button>
                <button onClick={handleBulkDelete} disabled={selectedIds.length === 0 || bulkDeleting}
                  style={{ background: selectedIds.length > 0 ? "#ef4444" : "#fca5a5", color: "white", border: "none", borderRadius: "8px", padding: "6px 14px", fontSize: "0.8rem", fontWeight: 700, cursor: selectedIds.length > 0 ? "pointer" : "not-allowed", opacity: bulkDeleting ? 0.6 : 1 }}>
                  {bulkDeleting ? "Deleting..." : `Delete${selectedIds.length > 0 ? ` (${selectedIds.length})` : ""}`}
                </button>
                <button onClick={exitSelectMode} style={{ background: "none", border: "1px solid #cbd5e1", borderRadius: "8px", padding: "6px 12px", fontSize: "0.8rem", fontWeight: 600, cursor: "pointer", color: "var(--text-muted)" }}>Cancel</button>
              </>
            ) : (
              <button onClick={() => setSelectMode(true)} style={{ background: "none", border: "1px solid #cbd5e1", borderRadius: "8px", padding: "6px 12px", fontSize: "0.8rem", fontWeight: 600, cursor: "pointer", color: "var(--text-muted)" }}>Select</button>
            )}
          </div>
        )}
      </div>

      {/* GALLERY GRID */}
      <div className="gal-grid">
        {loadingGallery ? (
          Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="gallery-skeleton-card">
              <div className="gallery-skeleton-img" />
              <div className="gallery-skeleton-info">
                <div className="gallery-skeleton-line" />
                <div className="gallery-skeleton-line short" />
                <div className="gallery-skeleton-line xs" />
              </div>
            </div>
          ))
        ) : filteredArtwork.length === 0 ? (
          <div className="gallery-empty-state">
            <div className="gallery-empty-icon"><IconArt size={40} /></div>
            <p className="gallery-empty-title">No artwork found</p>
            <p className="gallery-empty-sub">Upload some artwork or adjust filters</p>
          </div>
        ) : (
          visibleArtwork.map((art, index) => (
            <div
              key={art._id}
              className={`gal-card${selectMode && selectedIds.includes(art._id) ? " gal-selected" : ""}`}
              onClick={() => selectMode ? toggleSelectId(art._id) : setLightboxIndex(index)}
            >
              {selectMode && (
                <div className={`gal-select-badge${selectedIds.includes(art._id) ? " active" : ""}`}>
                  {selectedIds.includes(art._id) && "✓"}
                </div>
              )}
              <ArtThumb
                src={art.imageUrl}
                alt={art.title}
                className="gal-card-img"
                style={selectMode && selectedIds.includes(art._id) ? { filter: "brightness(0.85)" } : undefined}
              />
              <div className="gal-card-overlay">
                {selectedStudent === "all" && art.studentId && (
                  <div className="gal-card-overlay-student">{art.studentId.childName}</div>
                )}
                <div className="gal-card-overlay-title">{art.title || "Untitled"}</div>
                <div className="gal-card-overlay-sub">{art.medium} • {new Date(art.dateCreated).toLocaleDateString()}</div>
              </div>
              {!selectMode && (
                <div className="gal-card-actions">
                  <button className="gal-action-btn date" onClick={(e) => openEditDate(e, art)} title="Change Date"><IconCalendar /></button>
                  <button className="gal-action-btn download" onClick={(e) => handleDownload(e, art.imageUrl, art.title)} title="Download"><IconDownload /></button>
                  <button className="gal-action-btn delete" onClick={(e) => handleDelete(e, art._id)} title="Delete"><IconTrash /></button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
      {!loadingGallery && hasMoreArt && <GridSentinel key={visibleArtwork.length} onVisible={showMoreArt} />}

      {/* Full-screen viewer: swipe, swipe down to close, pinch / double-tap zoom */}
      {lightboxIndex !== null && filteredArtwork[lightboxIndex] && (
        <ArtworkViewer
          items={filteredArtwork}
          index={lightboxIndex}
          onIndexChange={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
          showStudent={selectedStudent === "all"}
          renderActions={(art) => (
            <>
              <button
                type="button"
                className="av-action"
                onClick={(e) => {
                  setLightboxIndex(null); // the date form opens on the gallery, not under the viewer
                  openEditDate(e, art);
                }}
              >
                <IconCalendar /> Date
              </button>
              <button type="button" className="av-action" onClick={(e) => handleDownload(e, art.imageUrl, art.title)}>
                <IconDownload /> Download
              </button>
              <button type="button" className="av-action danger" onClick={(e) => handleDelete(e, art._id)}>
                <IconTrash /> Delete
              </button>
            </>
          )}
        />
      )}

      {/* EDIT DATE MODAL — single artwork or bulk-selected */}
      {dateEditTarget && (
        <div className="modal-overlay" onClick={closeEditDate}>
          <div
            className="class-detail-modal"
            style={{ width: "360px" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3>
                {dateEditTarget.type === "bulk"
                  ? `Change Date (${dateEditTarget.ids.length} artwork${dateEditTarget.ids.length > 1 ? "s" : ""})`
                  : "Change Artwork Date"}
              </h3>
              <button className="close-btn" onClick={closeEditDate}>
                ×
              </button>
            </div>
            <div className="control-group">
              <label>Uploaded Date</label>
              <input
                type="date"
                value={dateEditValue}
                onChange={(e) => setDateEditValue(e.target.value)}
              />
            </div>
            <div
              className="modal-actions"
              style={{ display: "flex", gap: "10px" }}
            >
              <button
                onClick={closeEditDate}
                style={{
                  flex: 1,
                  padding: "12px",
                  borderRadius: "8px",
                  border: "1px solid #cbd5e1",
                  background: "var(--bg-card)",
                  cursor: "pointer",
                  fontWeight: 600,
                  color: "var(--text-main)",
                }}
              >
                Cancel
              </button>
              <button
                onClick={saveEditDate}
                disabled={savingDate}
                className="save-btn"
                style={{ flex: 1, opacity: savingDate ? 0.7 : 1 }}
              >
                {savingDate ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
// ==========================================
// 2. MAIN COMPONENT (Defined LAST)
// ==========================================

const TeacherDashboard = ({ user, onLogout }) => {
  const currentUser = user;
  const [loading, setLoading] = useState(true);
  const TEACHER_TABS = ["overview", "students", "schedule", "attendance", "feedback", "gallery", "certifications", "report-maker"];
  // "#feedback/<reportId>" (from a tapped push) opens that tab and conversation
  const readHash = () => {
    const [tab, param] = window.location.hash.replace("#", "").split("/");
    return { tab: TEACHER_TABS.includes(tab) ? tab : null, param: param || null };
  };
  const [activeTab, setActiveTab] = useState(() => readHash().tab || "overview");
  const [hashParam, setHashParam] = useState(() => readHash().param);
  const [classes, setClasses] = useState([]);
  const [myStudents, setMyStudents] = useState([]);
  const [scheduleViewMode, setScheduleViewMode] = useState("grid");
  const [studentViewMode, setStudentViewMode] = useState("list");
  const [showMobileLogout, setShowMobileLogout] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(
    () => localStorage.getItem("teacher_theme") === "dark",
  );

  // ICONS (matching Admin Dashboard)
  const IconHome = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path>
    </svg>
  );
  const IconStudents = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
      <circle cx="9" cy="7" r="4"></circle>
      <path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>
      <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
    </svg>
  );
  const IconSchedule = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
      <line x1="16" y1="2" x2="16" y2="6"></line>
      <line x1="8" y1="2" x2="8" y2="6"></line>
      <line x1="3" y1="10" x2="21" y2="10"></line>
    </svg>
  );
  const IconAttendance = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
      <polyline points="14 2 14 8 20 8"></polyline>
      <line x1="16" y1="13" x2="8" y2="13"></line>
      <line x1="16" y1="17" x2="8" y2="17"></line>
      <polyline points="10 9 9 9 8 9"></polyline>
    </svg>
  );
  const IconFeedback = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
    </svg>
  );
  const IconGallery = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
      <circle cx="8.5" cy="8.5" r="1.5"></circle>
      <polyline points="21 15 16 10 5 21"></polyline>
    </svg>
  );
  const IconCertificate = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <circle cx="12" cy="8" r="6"></circle>
      <path d="M9 13.5 7 22l5-3 5 3-2-8.5"></path>
    </svg>
  );
  const IconReportMaker = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
      <polyline points="14 2 14 8 20 8"></polyline>
      <line x1="9" y1="15" x2="15" y2="15"></line>
      <line x1="9" y1="11" x2="15" y2="11"></line>
    </svg>
  );
  const IconMenu = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <line x1="3" y1="6" x2="21" y2="6"></line>
      <line x1="3" y1="12" x2="21" y2="12"></line>
      <line x1="3" y1="18" x2="21" y2="18"></line>
    </svg>
  );
  const IconClose = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <line x1="18" y1="6" x2="6" y2="18"></line>
      <line x1="6" y1="6" x2="18" y2="18"></line>
    </svg>
  );
  const IconLogout = () => (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
      <polyline points="16 17 21 12 16 7"></polyline>
      <line x1="21" y1="12" x2="9" y2="12"></line>
    </svg>
  );
  // Overview stat-card icons — same stroke language as the sidebar icons above,
  // used in place of emoji so the stat row doesn't mix icon styles.
  const IconClasses = () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>
    </svg>
  );
  const IconGlobe = () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="10"></circle>
      <line x1="2" y1="12" x2="22" y2="12"></line>
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>
    </svg>
  );
  const IconBuilding = () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="4" y="2" width="16" height="20" rx="1"></rect>
      <rect x="8" y="6" width="2.5" height="2.5"></rect>
      <rect x="13.5" y="6" width="2.5" height="2.5"></rect>
      <rect x="8" y="11" width="2.5" height="2.5"></rect>
      <rect x="13.5" y="11" width="2.5" height="2.5"></rect>
      <path d="M9 22v-4h6v4"></path>
    </svg>
  );
  // Brand mark (fixed shape, not the outline nav language) so a "share to
  // WhatsApp" affordance stays instantly recognizable next to Edit/Delete.
  const IconWhatsApp = () => (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
      <path d="M17.47 14.38c-.29-.15-1.71-.84-1.98-.94-.27-.1-.46-.15-.66.15-.19.29-.75.94-.92 1.13-.17.19-.34.22-.63.07-.29-.15-1.22-.45-2.32-1.43-.86-.76-1.44-1.71-1.6-2-.17-.29-.02-.45.13-.6.13-.13.29-.34.44-.51.15-.17.19-.29.29-.48.1-.19.05-.36-.02-.51-.07-.15-.66-1.59-.9-2.18-.24-.57-.48-.5-.66-.5-.17-.01-.36-.01-.56-.01-.19 0-.51.07-.78.36-.27.29-1.02 1-1.02 2.43 0 1.43 1.04 2.82 1.19 3.01.15.19 2.04 3.11 4.94 4.36.69.3 1.23.48 1.65.61.69.22 1.32.19 1.82.11.55-.08 1.71-.7 1.95-1.37.24-.68.24-1.26.17-1.38-.07-.12-.26-.19-.55-.34z"></path>
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.87.51 3.62 1.4 5.12L2 22l5.13-1.5a9.86 9.86 0 0 0 4.9 1.32h.01c5.46 0 9.9-4.45 9.9-9.91C21.94 6.45 17.5 2 12.04 2zm0 18.13h-.01a8.2 8.2 0 0 1-4.19-1.15l-.3-.18-3.11.91.92-3.02-.2-.31a8.17 8.17 0 0 1-1.26-4.37c0-4.52 3.68-8.2 8.21-8.2 2.19 0 4.25.85 5.8 2.4a8.15 8.15 0 0 1 2.4 5.81c0 4.52-3.68 8.21-8.26 8.21z"></path>
    </svg>
  );
  const [searchText, setSearchText] = useState("");
  const [studentModeFilter, setStudentModeFilter] = useState("all");
  const [studentClassFilter, setStudentClassFilter] = useState("all");
  const [sortConfig, setSortConfig] = useState({
    key: "childName",
    direction: "asc",
  });
  const [visibleColumns, setVisibleColumns] = useState({
    name: true,
    id: true,
    className: true,
    gender: true,
    mode: true,
    phone: true,
  });
  const [isColMenuOpen, setIsColMenuOpen] = useState(false);
  const [currentDate, setCurrentDate] = useState(new Date());
  const [mobileSelectedDay, setMobileSelectedDay] = useState(new Date());
  const [modalData, setModalData] = useState(null);
  const [profileStudent, setProfileStudent] = useState(null);
  const inbox = useTeacherThreads(currentUser._id);
  const todayNotes = useTodayNotes(currentUser._id);
  const [noteFor, setNoteFor] = useState(null); // class whose note sheet is open
  const [rmQueue, setRmQueue] = useState([]); // students still due a report, in order
  const pickDueStudent = (st, due) => {
    setRmQueue(due.map((x) => x._id));
    setRmForm((prev) => ({ ...prev, studentId: st._id, month: reportMonthKey() }));
    openReportMaker();
  };
  useEffect(() => {
    const onHash = () => { const h = readHash(); if (h.tab) { setActiveTab(h.tab); setHashParam(h.param); } };
    const onSw = (e) => { if (e.data?.type === "navigate" && e.data.hash) window.location.hash = e.data.hash; };
    window.addEventListener("hashchange", onHash);
    if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", onSw);
    return () => {
      window.removeEventListener("hashchange", onHash);
      if ("serviceWorker" in navigator) navigator.serviceWorker.removeEventListener("message", onSw);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [showMore, setShowMore] = useState(false);
  const [savingLink, setSavingLink] = useState(false);
  const [editingLink, setEditingLink] = useState("");
  const [isLinkInputVisible, setIsLinkInputVisible] = useState(false);
  const [editFeedbackData, setEditFeedbackData] = useState(null);
  const [attendanceView, setAttendanceView] = useState("daily");
  const [selectedClassIds, setSelectedClassIds] = useState([]);
  const [isMultiSelectOpen, setIsMultiSelectOpen] = useState(false);
  const [attendanceDate, setAttendanceDate] = useState(
    new Date().toISOString().slice(0, 10),
  );
  const [selectedMonth, setSelectedMonth] = useState(
    new Date().toISOString().slice(0, 7),
  );
  const [attendanceList, setAttendanceList] = useState([]);
  const [attendanceStatus, setAttendanceStatus] = useState({});
  const [monthlyData, setMonthlyData] = useState([]);
  const [monthDays, setMonthDays] = useState([]);
  const [msg, setMsg] = useState("");
  const [isClassScheduled, setIsClassScheduled] = useState(true);
  const [forceExtraSession, setForceExtraSession] = useState(false);
  const [feedbackStudent, setFeedbackStudent] = useState("");
  // reports are written for last month (October's report is sent in November)
  const [feedbackMonth, setFeedbackMonth] = useState(reportMonthKey);
  const [feedbackText, setFeedbackText] = useState("");
  const [rating, setRating] = useState(5);
  const [reportFile, setReportFile] = useState(null);
  const [feedbackHistory, setFeedbackHistory] = useState([]);
  const [historyMonth, setHistoryMonth] = useState(reportMonthKey);
  const [sharingReportId, setSharingReportId] = useState(null);
  const [reportShare, setReportShare] = useState(null); // open "Send report" sheet

  // --- CERTIFICATIONS ---
  const [certStudent, setCertStudent] = useState("");
  const [certTitle, setCertTitle] = useState("");
  const [certIssuer, setCertIssuer] = useState("Thevenkyart Art Academy");
  const [certDateIssued, setCertDateIssued] = useState(
    new Date().toISOString().split("T")[0],
  );
  const [certFile, setCertFile] = useState(null);
  const [uploadingCert, setUploadingCert] = useState(false);
  const [certHistory, setCertHistory] = useState([]);
  const [loadingCertHistory, setLoadingCertHistory] = useState(false);

  // --- REPORT MAKER (in-app art report generator) ---
  const [rmGenerating, setRmGenerating] = useState(false);
  const [rmLibReady, setRmLibReady] = useState(!!window.html2pdf);
  // Saved draft so filled-in content survives tab switches, student changes and reloads
  const rmDraft = (() => {
    try {
      return JSON.parse(localStorage.getItem("rmDraft")) || {};
    } catch {
      return {};
    }
  })();
  const [rmForm, setRmForm] = useState({
    attendance: "",
    fee: "Paid",
    topics: "",
    skills: "",
    homework: "",
    feedback: "",
    overall: "EXCELLENT",
    ...rmDraft.form,
    month: reportMonthKey(), // always last month, never an old draft's month
    studentId: "",
  });
  const [rmRatings, setRmRatings] = useState({
    regularity: 5,
    focus: 5,
    attention: 5,
    participation: 5,
    patience: 5,
    creativity: 5,
    homework: 5,
    ...rmDraft.ratings,
  });
  const [rmAttendanceLoading, setRmAttendanceLoading] = useState(false);
  const [rmImages, setRmImages] = useState([]);
  const [rmStudentGallery, setRmStudentGallery] = useState([]);
  const [rmGalleryLoading, setRmGalleryLoading] = useState(false);
  const rmPreviewRef = useRef(null);
  const rmPanelRef = useRef(null);
  const [attendanceReminders, setAttendanceReminders] = useState([]);
  const checkedAttendanceRef = useRef({});
  const [mobileNotifSwipeY, setMobileNotifSwipeY] = useState(0);
  const [mobileNotifTracking, setMobileNotifTracking] = useState(false);
  const mobileNotifTouchStartY = useRef(null);

  const dropdownRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsMultiSelectOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // --- INITIAL FETCH ---
  useEffect(() => {
    if (currentUser?._id) fetchData();
  }, [currentUser]);

  // --- LOAD PDF ENGINE FOR REPORT MAKER (lazy, on demand) ---
  useEffect(() => {
    if (window.html2pdf) {
      setRmLibReady(true);
      return;
    }
    let script = document.getElementById("html2pdf-script");
    if (!script) {
      script = document.createElement("script");
      script.id = "html2pdf-script";
      script.src =
        "https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js";
      script.async = true;
      document.body.appendChild(script);
    }
    script.addEventListener("load", () => setRmLibReady(true));
  }, []);

  const fetchData = async () => {
    setLoading(true);
    try {
      const classRes = await axios.get(
        `https://art-portal-7n6r.onrender.com/api/teacher/${currentUser._id}/classes`,
      );
      setClasses(classRes.data);
      const allStudents = [];
      const seenIds = new Set();
      classRes.data.forEach((cls) => {
        cls.students.forEach((std) => {
          if (!seenIds.has(std._id)) {
            seenIds.add(std._id);
            const mockGender = Math.random() > 0.5 ? "Female" : "Male";
            allStudents.push({
              ...std,
              className: cls.className,
              level: cls.level,
              gender: std.gender || mockGender,
            });
          }
        });
      });
      setMyStudents(allStudents);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  // --- AUTO-SUBSCRIBE TO PUSH NOTIFICATIONS ---
  useEffect(() => {
    const autoSubscribePush = async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
      try {
        const register = await navigator.serviceWorker.register("/sw.js");
        const existingSub = await register.pushManager.getSubscription();
        if (existingSub) {
          // Already subscribed — save to backend in case it's new
          await axios.post(
            "https://art-portal-7n6r.onrender.com/api/notifications/subscribe",
            { userId: currentUser._id, subscription: existingSub }
          );
          return;
        }
        // Ask permission and subscribe
        const permission = await Notification.requestPermission();
        if (permission !== "granted") return;

        const publicVapidKey =
          "BC0ajb0fFmrJohj0JlE5fseL4l4BU2gNRP8cPkQXVlAaXw4W6uGAevDqLgrD9Qzy4-W-FQvR-DNf0ccmo0YYkmM";
        const subscription = await register.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicVapidKey),
        });
        await axios.post(
          "https://art-portal-7n6r.onrender.com/api/notifications/subscribe",
          { userId: currentUser._id, subscription }
        );
      } catch (err) {
        console.log("Push subscription skipped:", err.message);
      }
    };
    if (currentUser?._id) autoSubscribePush();
  }, [currentUser._id]);

  // --- FETCH FEEDBACK HISTORY ---
  useEffect(() => {
    if (activeTab === "feedback") fetchHistory();
  }, [activeTab, historyMonth, currentUser._id]);

  const fetchHistory = async () => {
    try {
      const res = await axios.get(
        `https://art-portal-7n6r.onrender.com/api/feedback/teacher/${currentUser._id}?month=${historyMonth}`,
      );
      setFeedbackHistory(res.data);
    } catch (err) {
      console.error(err);
    }
  };

  // --- FETCH CERTIFICATION HISTORY ---
  useEffect(() => {
    if (activeTab === "certifications") fetchCertHistory();
  }, [activeTab, currentUser._id]);

  const fetchCertHistory = async () => {
    setLoadingCertHistory(true);
    try {
      const res = await axios.get(
        `https://art-portal-7n6r.onrender.com/api/certifications/teacher/${currentUser._id}`,
      );
      setCertHistory(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingCertHistory(false);
    }
  };

  const changeHistoryMonth = (offset) => {
    const [year, month] = historyMonth.split("-").map(Number);
    const date = new Date(year, month - 1 + offset, 1);
    const newStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    setHistoryMonth(newStr);
  };

  const formatMonthName = (isoStr) => {
    const [year, month] = isoStr.split("-");
    const date = new Date(year, month - 1);
    return date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  };

  const formatTime12 = (timeStr) => {
    const [h, m] = timeStr.split(":").map(Number);
    const ampm = h >= 12 ? "PM" : "AM";
    return `${h % 12 || 12}:${String(m || 0).padStart(2, "0")} ${ampm}`;
  };

  const formatEndTime = (endH, endM) => {
    const ampm = endH >= 12 ? "PM" : "AM";
    return `${endH % 12 || 12}:${String(endM).padStart(2, "0")} ${ampm}`;
  };

  const dismissMobileNotif = (classId) => {
    const todayStr = new Date().toISOString().slice(0, 10);
    checkedAttendanceRef.current[`${classId}_${todayStr}`] = true;
    setAttendanceReminders((prev) => prev.filter((x) => x.classId !== classId));
    setMobileNotifSwipeY(0);
    setMobileNotifTracking(false);
    mobileNotifTouchStartY.current = null;
  };

  const onNotifTouchStart = (e) => {
    mobileNotifTouchStartY.current = e.touches[0].clientY;
    setMobileNotifTracking(true);
  };

  const onNotifTouchMove = (e) => {
    if (mobileNotifTouchStartY.current === null) return;
    const dy = e.touches[0].clientY - mobileNotifTouchStartY.current;
    if (dy < 0) setMobileNotifSwipeY(dy);
  };

  const onNotifTouchEnd = () => {
    setMobileNotifTracking(false);
    if (mobileNotifSwipeY < -60) {
      setMobileNotifSwipeY(-400);
      setTimeout(() => {
        if (attendanceReminders.length > 0)
          dismissMobileNotif(attendanceReminders[0].classId);
        setMobileNotifSwipeY(0);
      }, 220);
    } else {
      setMobileNotifSwipeY(0);
    }
    mobileNotifTouchStartY.current = null;
  };

  const getSentiment = (rating) => {
    if (rating >= 5) return { label: "Excellent", color: "green" };
    if (rating >= 4) return { label: "Good", color: "blue" };
    if (rating === 3) return { label: "Average", color: "orange" };
    return { label: "Concern", color: "red" };
  };

  // --- ATTENDANCE SYNC ---
  useEffect(() => {
    if (selectedClassIds.length === 0) {
      setAttendanceList([]);
      setMonthlyData([]);
      return;
    }

    const combinedStudents = classes
      .filter((c) => selectedClassIds.includes(c._id))
      .flatMap((c) =>
        c.students.map((s) => ({
          ...s,
          parentClassId: c._id,
          className: c.className,
        })),
      );
    setAttendanceList(combinedStudents);

    const fetchAttendanceData = async () => {
      try {
        const classQuery = selectedClassIds.join(",");
        const studentQuery = combinedStudents.map((s) => s._id).join(",");

        if (attendanceView === "daily") {
          const url = `https://art-portal-7n6r.onrender.com/api/attendance/daily?classes=${classQuery}&date=${attendanceDate}&students=${studentQuery}`;
          const res = await axios.get(url);
          setAttendanceStatus(res.data.statusMap || {});
          setIsClassScheduled(
            res.data.isScheduled !== undefined ? res.data.isScheduled : true,
          );
        } else {
          const [year, month] = selectedMonth.split("-").map(Number);
          const daysInMonth = new Date(year, month, 0).getDate();
          const daysArr = [];
          for (let i = 1; i <= daysInMonth; i++) {
            const d = new Date(year, month - 1, i);
            const dayOfWeek = d.getDay();
            daysArr.push({
              date: i,
              isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
              fullDateStr: `${year}-${String(month).padStart(2, "0")}-${String(i).padStart(2, "0")}`,
            });
          }
          setMonthDays(daysArr);
          setMonthlyData([]);

          const url = `https://art-portal-7n6r.onrender.com/api/attendance/monthly?classes=${classQuery}&month=${selectedMonth}&students=${studentQuery}`;
          const res = await axios.get(url);
          const records = res.data;
          const lookup = {};
          records.forEach((r) => {
            lookup[`${r.studentId}_${r.date}`] = r.status;
          });

          const generatedSheet = combinedStudents.map((s) => {
            const history = daysArr.map((dayObj) => {
              const status = lookup[`${s._id}_${dayObj.fullDateStr}`];
              if (status === "Present") return "P";
              if (status === "Absent") return "A";
              if (status === "Missed") return "M";
              return null;
            });
            return { ...s, history };
          });
          setMonthlyData(generatedSheet);
        }
      } catch (error) {
        console.error("Error fetching attendance:", error);
      }
    };
    fetchAttendanceData();
  }, [
    attendanceView,
    selectedClassIds,
    attendanceDate,
    selectedMonth,
    classes,
  ]);

  // --- ATTENDANCE REMINDERS ---
  useEffect(() => {
    if (!classes.length) return;

    const DAYS_OF_WEEK = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
    const REMINDER_BEFORE_MIN = 10;  // show banner 10 min before class ends
    const REMINDER_EXPIRE_HRS = 3;   // stop showing 3 hours after class ends
    const CLASS_DURATION_MIN = 60;   // assumed class length

    const evaluate = async () => {
      const now = new Date();
      const todayDay = DAYS_OF_WEEK[now.getDay()];
      const todayStr = now.toISOString().slice(0, 10);
      const reminders = [];

      for (const cls of classes) {
        const todaySlots = cls.schedule.filter((s) => s.day === todayDay);
        for (const slot of todaySlots) {
          const [sh, sm] = slot.time.split(":").map(Number);
          const totalEndMin = sh * 60 + (sm || 0) + CLASS_DURATION_MIN;
          const endH = Math.floor(totalEndMin / 60);
          const endM = totalEndMin % 60;

          if (endH >= 24) continue;

          const endMs = new Date(now).setHours(endH, endM, 0, 0);
          const windowStart = endMs - REMINDER_BEFORE_MIN * 60 * 1000;
          const windowEnd = endMs + REMINDER_EXPIRE_HRS * 60 * 60 * 1000;

          if (now.getTime() < windowStart || now.getTime() > windowEnd) continue;

          const cacheKey = `${cls._id}_${todayStr}`;
          if (checkedAttendanceRef.current[cacheKey] === true) continue;

          if (checkedAttendanceRef.current[cacheKey] === undefined) {
            try {
              const studentIds = cls.students.map((s) => s._id).join(",");
              const res = await axios.get(
                `https://art-portal-7n6r.onrender.com/api/attendance/daily?classes=${cls._id}&date=${todayStr}&students=${studentIds}`
              );
              const done = Object.keys(res.data.statusMap || {}).length > 0;
              checkedAttendanceRef.current[cacheKey] = done;
              if (done) continue;
            } catch {
              checkedAttendanceRef.current[cacheKey] = false;
            }
          }

          reminders.push({
            classId: cls._id,
            className: cls.className,
            startTime: slot.time,
            endH,
            endM,
          });
        }
      }

      setAttendanceReminders(reminders);
    };

    evaluate();
    const id = setInterval(evaluate, 60_000);
    return () => clearInterval(id);
  }, [classes]);

  // --- ACTIONS ---
  const toggleClassSelection = (classId) => {
    setSelectedClassIds((prev) =>
      prev.includes(classId)
        ? prev.filter((id) => id !== classId)
        : [...prev, classId],
    );
  };

  const toggleStatus = (studentId) => {
    setAttendanceStatus((prev) => {
      const current = prev[studentId];
      if (!current) return { ...prev, [studentId]: "Present" };
      if (current === "Present") return { ...prev, [studentId]: "Absent" };
      if (current === "Absent") return { ...prev, [studentId]: "Missed" };
      const newState = { ...prev };
      delete newState[studentId];
      return newState;
    });
  };

  const markAll = (status) => {
    const newStatus = { ...attendanceStatus };
    attendanceList.forEach((s) => (newStatus[s._id] = status));
    setAttendanceStatus(newStatus);
  };

  // Students whose parent said (for this date and class) they can't attend
  const informedStudents = attendanceList.filter((s) => absenceFor(s, attendanceDate, s.parentClassId));
  const markInformedAbsent = () => {
    const next = { ...attendanceStatus };
    informedStudents.forEach((s) => { if (!next[s._id]) next[s._id] = "Absent"; });
    setAttendanceStatus(next);
    notify.info(`Marked ${informedStudents.filter((s) => !attendanceStatus[s._id]).length} as Absent. Check, then Save.`);
  };

  const submitAttendance = async () => {
    if (selectedClassIds.length === 0) return;
    try {
      const validRecords = attendanceList
        .filter((s) => s._id && s.parentClassId && attendanceStatus[s._id])
        .map((student) => ({
          studentId: student._id,
          classId: student.parentClassId,
          status: attendanceStatus[student._id],
        }));

      if (validRecords.length === 0) {
        setMsg("⚠️ No changes to save");
        setTimeout(() => setMsg(""), 3000);
        return;
      }

      const payload = { date: attendanceDate, records: validRecords };
      await axios.post(
        "https://art-portal-7n6r.onrender.com/api/attendance",
        payload,
      );
      setMsg("✅ Saved!");
      setTimeout(() => setMsg(""), 3000);
      // Clear reminders for the classes whose attendance was just saved
      const todayStr = new Date().toISOString().slice(0, 10);
      selectedClassIds.forEach((id) => {
        checkedAttendanceRef.current[`${id}_${todayStr}`] = true;
      });
      setAttendanceReminders((prev) =>
        prev.filter((r) => !selectedClassIds.includes(r.classId))
      );
    } catch (error) {
      setMsg("❌ Error Saving");
      setTimeout(() => setMsg(""), 3000);
    }
  };

  const sendFeedback = async (e) => {
    e.preventDefault();
    try {
      const formData = new FormData();
      formData.append("studentId", feedbackStudent);
      formData.append("teacherId", currentUser._id);
      formData.append("month", feedbackMonth);
      formData.append("feedbackText", feedbackText);
      formData.append("rating", rating);
      if (reportFile) formData.append("report", reportFile);
      await axios.post(
        "https://art-portal-7n6r.onrender.com/api/feedback",
        formData,
        { headers: { "Content-Type": "multipart/form-data" } },
      );
      setMsg("Report Sent!");
      setFeedbackText("");
      setRating(5);
      setReportFile(null);
      fetchHistory();
      setTimeout(() => setMsg(""), 3000);
    } catch (err) {
      console.error(err);
      notify.error("Couldn't send the report.", { retry: () => sendFeedback({ preventDefault() {} }) });
    }
  };

  const handleUpdateFeedback = async (e) => {
    e.preventDefault();
    if (!editFeedbackData) return;
    try {
      const formData = new FormData();
      formData.append("feedbackText", editFeedbackData.feedbackText);
      formData.append("rating", editFeedbackData.rating);
      formData.append("month", editFeedbackData.month);
      if (editFeedbackData.newFile) {
        formData.append("report", editFeedbackData.newFile);
      }
      await axios.put(
        `https://art-portal-7n6r.onrender.com/api/feedback/${editFeedbackData._id}`,
        formData,
        {
          headers: { "Content-Type": "multipart/form-data" },
        },
      );
      setMsg("Report Updated!");
      setEditFeedbackData(null);
      // Switch history view to the report's new month so it appears there
      setHistoryMonth(editFeedbackData.month);
      setTimeout(() => setMsg(""), 3000);
    } catch (err) {
      console.error("Update failed", err);
      setMsg("❌ Failed to update");
    }
  };

  const handleDeleteFeedback = async (id) => {
    if (!window.confirm("Delete this report? This cannot be undone.")) return;
    try {
      await axios.delete(
        `https://art-portal-7n6r.onrender.com/api/feedback/${id}`,
      );
      setFeedbackHistory((prev) => prev.filter((item) => item._id !== id));
      setMsg("Report Deleted!");
      setTimeout(() => setMsg(""), 3000);
    } catch (err) {
      console.error("Delete failed", err);
      setMsg("❌ Failed to delete");
    }
  };

  // Share a feedback report's actual PDF (not just a link) via WhatsApp.
  // WhatsApp's web/deep-link API (wa.me) can only pre-fill a text message —
  // it has no way to accept an attached file through a URL — so getting the
  // real PDF into the chat needs the browser's native Web Share API instead,
  // which lets the OS list WhatsApp as a share target for a File object.
  // That's only supported on some mobile browsers though, so on desktop /
  // unsupported browsers we do the next best thing: download the PDF to the
  // teacher's device and open WhatsApp with the customised message, ready
  // for them to attach the file that just landed in Downloads.
  //
  // First choice, like Admin's fee reminder: send it to the parent's own
  // WhatsApp chat. The number is looked up for this one report when Share is
  // tapped, the PDF is loaded at the same time, and ReportShareSheet walks the
  // teacher through opening the chat and then sending the PDF into it. The
  // steps above are used only when no usable number is on file.
  const shareFeedbackOnWhatsApp = async (item) => {
    if (!item.reportFile || sharingReportId) return;

    const studentName = item.studentId?.childName || "your child";
    const monthLabel = item.month ? formatMonthName(item.month) : "";
    const fileName = `${studentName.replace(/\s+/g, "_")}_Report${
      monthLabel ? `_${monthLabel.replace(/\s+/g, "_")}` : ""
    }.pdf`;

    setSharingReportId(item._id);
    const [parentRes, fileRes] = await Promise.allSettled([
      axios.get(
        `https://art-portal-7n6r.onrender.com/api/feedback/${item._id}/whatsapp`,
        { params: { userId: currentUser._id } },
      ),
      fetch(item.reportFile).then(async (res) => {
        if (!res.ok) throw new Error(`Download failed: ${res.status}`);
        const blob = await res.blob();
        return new File([blob], fileName, { type: blob.type || "application/pdf" });
      }),
    ]);
    setSharingReportId(null);
    const parent = parentRes.status === "fulfilled" ? parentRes.value.data : null;
    if (parentRes.status === "rejected") console.error("Couldn't load the parent's WhatsApp number", parentRes.reason);
    if (fileRes.status === "rejected") console.error("Couldn't load the report PDF", fileRes.reason);
    if (parent?.number) {
      setReportShare({
        number: parent.number,
        parentName: parent.parentName,
        childName: parent.childName || studentName,
        month: monthLabel,
        file: fileRes.status === "fulfilled" ? fileRes.value : null,
        reportFile: item.reportFile,
      });
      return;
    }
    notify.error(`No usable WhatsApp number on file for ${studentName}'s parent. Choose the chat yourself, and ask the office to fix the number.`);
    await sharePdfAnyChat(item, studentName, monthLabel);
  };

  // No parent number: share the PDF itself and let the teacher pick the chat.
  const sharePdfAnyChat = async (item, studentName, monthLabel) => {
    // Same wording as the parent-chat message; the PDF goes with it here.
    const message = reportMessage({ childName: studentName, month: monthLabel })
      .replace(" The report PDF is in the next message.", "");
    const fileName = `${studentName.replace(/\s+/g, "_")}_Report${
      monthLabel ? `_${monthLabel.replace(/\s+/g, "_")}` : ""
    }.pdf`;

    const openWhatsAppLink = (text) => {
      window.open(
        `https://wa.me/?text=${encodeURIComponent(text)}`,
        "_blank",
        "noopener,noreferrer",
      );
    };

    setSharingReportId(item._id);
    try {
      // Pull the PDF bytes down so we have a real File to attach/download —
      // just linking to item.reportFile isn't "sending the PDF" itself.
      const res = await fetch(item.reportFile);
      if (!res.ok) throw new Error(`Download failed: ${res.status}`);
      const blob = await res.blob();
      const file = new File([blob], fileName, {
        type: blob.type || "application/pdf",
      });

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        // Native share sheet — WhatsApp (if installed) shows up as a target
        // and receives the actual file plus the customised message.
        await navigator.share({
          files: [file],
          title: "Art Progress Report",
          text: message,
        });
        return;
      }

      // No native file-share support here (typical on desktop browsers):
      // download the PDF locally, then hand off to WhatsApp with the
      // message pre-filled so the teacher just has to attach the file.
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);

      openWhatsAppLink(
        `${message}\n\n📎 The report PDF (${fileName}) just downloaded — attach it to this chat before sending.`,
      );
    } catch (err) {
      if (err?.name === "AbortError") {
        // User cancelled the native share sheet — nothing to do.
        return;
      }
      console.error("WhatsApp share failed, falling back to link", err);
      // Couldn't fetch/attach the file (e.g. network/CORS) — fall back to
      // sharing the hosted link as text so the report can still reach them.
      openWhatsAppLink(`${message}\n${item.reportFile}`);
    } finally {
      setSharingReportId(null);
    }
  };

  const uploadCertification = async (e) => {
    e.preventDefault();
    if (!certStudent) return notify.error("Please select a student.");
    if (!certFile) return notify.error("Please choose a certificate file.");

    setUploadingCert(true);
    try {
      const formData = new FormData();
      formData.append("studentId", certStudent);
      formData.append("teacherId", currentUser._id);
      formData.append("title", certTitle || "Certificate of Achievement");
      formData.append("issuer", certIssuer || "Thevenkyart Art Academy");
      formData.append("dateIssued", certDateIssued);
      formData.append("file", certFile);

      const res = await axios.post(
        "https://art-portal-7n6r.onrender.com/api/certifications/upload",
        formData,
        { headers: { "Content-Type": "multipart/form-data" } },
      );
      setCertHistory((prev) => [res.data.certification, ...prev]);
      setMsg("✅ Certification uploaded!");
      setCertTitle("");
      setCertFile(null);
      setCertDateIssued(new Date().toISOString().split("T")[0]);
      setTimeout(() => setMsg(""), 3000);
    } catch (err) {
      console.error("Certification upload failed", err);
      setMsg("❌ Failed to upload certification");
      setTimeout(() => setMsg(""), 3000);
    } finally {
      setUploadingCert(false);
    }
  };

  const handleDeleteCertification = async (id) => {
    if (!window.confirm("Delete this certification? This cannot be undone."))
      return;
    try {
      await axios.delete(
        `https://art-portal-7n6r.onrender.com/api/certifications/${id}`,
      );
      setCertHistory((prev) => prev.filter((item) => item._id !== id));
      setMsg("Certification Deleted!");
      setTimeout(() => setMsg(""), 3000);
    } catch (err) {
      console.error("Delete failed", err);
      setMsg("❌ Failed to delete certification");
      setTimeout(() => setMsg(""), 3000);
    }
  };

  // --- REPORT MAKER HELPERS ---
  const rmRatingFields = [
    { key: "regularity", label: "Regularity & Punctuality" },
    { key: "focus", label: "Focus & Concentration" },
    { key: "attention", label: "Attention to Detail" },
    { key: "participation", label: "Class Participation" },
    { key: "patience", label: "Patience" },
    { key: "creativity", label: "Creativity" },
    { key: "homework", label: "Homework Completion" },
  ];

  // After sending a report, only the student is cleared — the written content
  // stays so the teacher can reuse it for the next student until they edit it
  const resetRmForm = () => {
    setRmForm((prev) => ({ ...prev, studentId: "", attendance: "" }));
    setRmImages([]);
    setRmStudentGallery([]);
  };

  const openReportMaker = () => {
    handleNavClick("report-maker");
  };

  // Persist the draft (everything except the student-specific fields)
  useEffect(() => {
    const { studentId, attendance, month, ...form } = rmForm;
    try {
      localStorage.setItem("rmDraft", JSON.stringify({ form, ratings: rmRatings }));
    } catch {
      // storage unavailable — draft just won't survive a reload
    }
  }, [rmForm, rmRatings]);

  // Auto-fill attendance from the selected student's records for the selected month
  useEffect(() => {
    if (!rmForm.studentId || !rmForm.month) {
      setRmForm((prev) => ({ ...prev, attendance: "" }));
      return;
    }
    let cancelled = false;
    setRmAttendanceLoading(true);
    axios
      .get(
        `https://art-portal-7n6r.onrender.com/api/attendance/student/${rmForm.studentId}`,
      )
      .then((res) => {
        if (cancelled) return;
        const inMonth = res.data.filter((r) =>
          (r.date || "").startsWith(rmForm.month),
        );
        // "Held" = Present + Absent + Missed, matching the Attendance Analysis panel
        const present = inMonth.filter((r) => r.status === "Present").length;
        setRmForm((prev) => ({
          ...prev,
          attendance: `${present}/${inMonth.length} Classes`,
        }));
      })
      .catch((err) => {
        console.error("Report attendance fetch error:", err);
        if (!cancelled) setRmForm((prev) => ({ ...prev, attendance: "" }));
      })
      .finally(() => {
        if (!cancelled) setRmAttendanceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rmForm.studentId, rmForm.month]);

  // Pull the selected student's whole gallery whenever they change
  useEffect(() => {
    if (!rmForm.studentId) {
      setRmStudentGallery([]);
      return;
    }
    setRmGalleryLoading(true);
    axios
      .get(
        `https://art-portal-7n6r.onrender.com/api/gallery/student/${rmForm.studentId}`,
      )
      .then((res) => setRmStudentGallery(res.data))
      .catch((err) => {
        console.error(err);
        setRmStudentGallery([]);
      })
      .finally(() => setRmGalleryLoading(false));
  }, [rmForm.studentId]);

  // Auto-populate the portfolio with that student's gallery images for the selected month
  useEffect(() => {
    const monthImages = rmStudentGallery.filter(
      (a) => (a.dateCreated || "").slice(0, 7) === rmForm.month,
    );
    setRmImages(
      monthImages.map((a) => ({
        _id: a._id,
        imageUrl: a.imageUrl,
        title: a.title,
      })),
    );
  }, [rmStudentGallery, rmForm.month]);

  const removeRmImage = (index) => {
    setRmImages((prev) => prev.filter((_, i) => i !== index));
  };

  const rmSelectedStudent = myStudents.find(
    (s) => s._id === rmForm.studentId,
  );
  const rmHomeworkItems = rmForm.homework
    .split(/\n|\./)
    .map((item) => item.trim())
    .filter(Boolean);
  const rmRatingValues = Object.values(rmRatings);
  const rmAvgRating = Math.round(
    rmRatingValues.reduce((sum, v) => sum + v, 0) / rmRatingValues.length,
  );
  const rmMonthLabel = rmForm.month
    ? new Date(`${rmForm.month}-01`).toLocaleString("default", {
        month: "long",
        year: "numeric",
      })
    : "";

  const rmPageFit = usePageFit(rmPanelRef, rmPreviewRef, [activeTab, loading]);
  const rmFitPct = Math.floor(fitRatio(rmPageFit.height) * 100);

  const buildRmPdfOptions = () => ({
    margin: 0,
    filename: `${(rmSelectedStudent?.childName || "report").replace(/\s+/g, "_")}-${rmForm.month}.pdf`,
    image: { type: "jpeg", quality: 0.95 },
    html2canvas: { scale: 2, useCORS: true, backgroundColor: "#ffffff" },
    jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
  });

  // Artwork photo through our server, for when the browser can't read it from Cloudinary directly
  const rmImageViaServer = (url) =>
    axios
      .get("https://art-portal-7n6r.onrender.com/api/report-image", { params: { url }, responseType: "blob" })
      .then((r) => r.data)
      .catch(() => null);

  const handleDownloadReport = () => {
    if (!rmLibReady || !window.html2pdf) {
      setMsg("PDF engine still loading, try again in a moment");
      setTimeout(() => setMsg(""), 3000);
      return;
    }
    const opt = buildRmPdfOptions();
    makeOnePagePdf(window.html2pdf, rmPreviewRef.current, opt, rmImageViaServer)
      .then((pdf) => pdf.save(opt.filename))
      .catch(() => { setMsg("❌ Couldn't make the PDF, try again"); setTimeout(() => setMsg(""), 3000); });
  };

  const handleGenerateReport = async () => {
    if (!rmForm.studentId) {
      setMsg("❌ Select a student first");
      setTimeout(() => setMsg(""), 3000);
      return;
    }
    if (!rmLibReady || !window.html2pdf) {
      setMsg("PDF engine still loading, try again in a moment");
      setTimeout(() => setMsg(""), 3000);
      return;
    }
    setRmGenerating(true);
    try {
      const opt = buildRmPdfOptions();
      const pdfBlob = (await makeOnePagePdf(window.html2pdf, rmPreviewRef.current, opt, rmImageViaServer)).output("blob");

      const formData = new FormData();
      formData.append("studentId", rmForm.studentId);
      formData.append("teacherId", currentUser._id);
      formData.append("month", rmForm.month);
      formData.append(
        "feedbackText",
        rmForm.feedback || `${rmForm.overall} progress this month.`,
      );
      formData.append("rating", rmAvgRating);
      formData.append(
        "report",
        new File([pdfBlob], opt.filename, { type: "application/pdf" }),
      );

      await axios.post(
        "https://art-portal-7n6r.onrender.com/api/feedback",
        formData,
        { headers: { "Content-Type": "multipart/form-data" } },
      );

      setMsg("✅ Report generated & sent to parent!");
      const sentId = rmForm.studentId;
      resetRmForm();
      fetchHistory();
      setTimeout(() => setMsg(""), 3000);
      // working through this month's list: move straight on to the next student
      const rest = rmQueue.filter((id) => id !== sentId);
      setRmQueue(rest);
      if (rest.length) {
        setRmForm((prev) => ({ ...prev, studentId: rest[0] }));
        const next = myStudents.find((x) => x._id === rest[0]);
        notify.success(`Sent! Next: ${next?.childName || "next student"} (${rest.length} left)`);
      } else if (rmQueue.length) {
        notify.success("Sent! That was the last report due this month.");
      }
    } catch (err) {
      console.error(err);
      setMsg("❌ Failed to generate report");
      setTimeout(() => setMsg(""), 3000);
    } finally {
      setRmGenerating(false);
    }
  };

  const openEditModal = (item) => {
    setEditFeedbackData({
      _id: item._id,
      studentName: item.studentId?.childName,
      feedbackText: item.feedbackText,
      rating: item.rating,
      month: item.month,
      currentFile: item.reportFile,
      newFile: null,
    });
  };

  // Opens a class slot. The joining link belongs to the slot (day + time);
  // older classes only have one link for the whole class.
  const handleBlockClick = (cls, t, day) => {
    const slot =
      (cls.schedule || []).find((x) => x.time === t && (!day || x.day === day)) ||
      (cls.schedule || []).find((x) => x.time === t);
    const link = slot?.link || cls.meetingLink || "";
    setModalData({ ...cls, time: t, day: slot?.day || day, slotLink: link });
    setEditingLink(link);
    setIsLinkInputVisible(!link);
  };
  const handleSaveLink = async () => {
    const link = editingLink.trim();
    if (!/^https?:\/\/\S+$/i.test(link)) {
      notify.error("Paste the full link, starting with https://");
      return;
    }
    const cls = classes.find((c) => c._id === modalData._id);
    if (!cls) return;
    const schedule = (cls.schedule || []).map((x) => (x.time === modalData.time && (!modalData.day || x.day === modalData.day) ? { ...x, link } : x));
    setSavingLink(true);
    try {
      const res = await axios.put(`https://art-portal-7n6r.onrender.com/api/classes/${cls._id}`, { schedule });
      const nextSchedule = res.data?.schedule || schedule;
      setClasses((list) => list.map((c) => (c._id === cls._id ? { ...c, schedule: nextSchedule } : c)));
      setModalData((m) => ({ ...m, schedule: nextSchedule, slotLink: link }));
      setIsLinkInputVisible(false);
      notify.success("Class link saved. Parents will be told.");
    } catch (err) {
      notify.error("Couldn't save the link.", { retry: handleSaveLink });
    } finally {
      setSavingLink(false);
    }
  };

  // --- HELPERS ---
  const dayNamesFull = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ];
  const timeSlots = Array.from(
    { length: GRID_END_HOUR - GRID_START_HOUR + 1 },
    (_, i) => i + GRID_START_HOUR,
  );

  const getBlockStyle = (dayName, timeStr) => {
    const [h, m] = timeStr.split(":").map(Number);
    const dayOrder = {
      Monday: 0,
      Tuesday: 1,
      Wednesday: 2,
      Thursday: 3,
      Friday: 4,
      Saturday: 5,
      Sunday: 6,
    };
    const dayIndex = dayOrder[dayName];
    if (dayIndex === undefined) return null;
    const topPx = (h - GRID_START_HOUR) * ROW_HEIGHT + (m / 60) * ROW_HEIGHT;
    const colWidth = 100 / 7;
    const leftPercent = dayIndex * colWidth;
    return {
      top: `${topPx}px`,
      left: `${leftPercent}%`,
      width: `${colWidth}%`,
      height: "55px",
      position: "absolute",
    };
  };

  const getAllScheduledClasses = () => {
    let allSessions = [];
    classes.forEach((cls) => {
      cls.schedule.forEach((s) => {
        allSessions.push({ ...cls, day: s.day, time: s.time });
      });
    });
    const dayOrder = {
      Monday: 1,
      Tuesday: 2,
      Wednesday: 3,
      Thursday: 4,
      Friday: 5,
      Saturday: 6,
      Sunday: 7,
    };
    return allSessions.sort(
      (a, b) =>
        dayOrder[a.day] - dayOrder[b.day] || a.time.localeCompare(b.time),
    );
  };

  const getTodayClasses = () =>
    classes.filter((c) =>
      c.schedule.some((s) => s.day === dayNamesFull[new Date().getDay()]),
    );
  const getUpcomingClasses = () => {
    const upcoming = [];
    const todayIndex = new Date().getDay();
    for (let i = 1; i <= 3; i++) {
      const checkDayName = dayNamesFull[(todayIndex + i) % 7];
      const foundClasses = classes.filter((c) =>
        c.schedule.some((s) => s.day === checkDayName),
      );
      foundClasses.forEach((cls) => {
        upcoming.push({
          ...cls,
          upcomingDay: checkDayName,
          upcomingTime: cls.schedule.find((s) => s.day === checkDayName).time,
          isTomorrow: i === 1,
        });
      });
    }
    return upcoming.slice(0, 4);
  };

  const getWeekDates = (baseDate) => {
    const d = new Date(baseDate);
    const day = d.getDay();
    const diff = d.getDate() - day + (day === 0 ? -6 : 1);
    return Array.from({ length: 7 }, (_, i) => {
      const t = new Date(d);
      t.setDate(diff + i);
      return t;
    });
  };
  const changeWeek = (off) => {
    const d = new Date(currentDate);
    d.setDate(d.getDate() + off * 7);
    setCurrentDate(d);
  };

  // --- MOBILE CALENDAR VIEW (day-strip + card list) ---
  const getWeekDatesSunFirst = (baseDate) => {
    const d = new Date(baseDate);
    const sunday = new Date(d);
    sunday.setDate(d.getDate() - d.getDay());
    return Array.from({ length: 7 }, (_, i) => {
      const t = new Date(sunday);
      t.setDate(sunday.getDate() + i);
      return t;
    });
  };
  const changeMobileWeek = (off) => {
    const d = new Date(mobileSelectedDay);
    d.setDate(d.getDate() + off * 7);
    setMobileSelectedDay(d);
  };
  const getClassesForDay = (date) => {
    const dayName = dayNamesFull[date.getDay()];
    const sessions = [];
    classes.forEach((cls) => {
      cls.schedule.forEach((s) => {
        if (s.day === dayName) sessions.push({ ...cls, time: s.time, day: dayName });
      });
    });
    return sessions.sort((a, b) => {
      const [ah, am] = a.time.split(":").map(Number);
      const [bh, bm] = b.time.split(":").map(Number);
      return ah * 60 + (am || 0) - (bh * 60 + (bm || 0));
    });
  };
  const formatTimeRange = (timeStr) => {
    const [h, m] = timeStr.split(":").map(Number);
    const totalEnd = h * 60 + (m || 0) + 60; // assume 60-min classes (matches attendance reminder logic)
    const endH = Math.floor(totalEnd / 60) % 24;
    const endM = totalEnd % 60;
    return `${formatTime12(timeStr)} - ${formatEndTime(endH, endM)}`;
  };
  const presentCount = Object.values(attendanceStatus).filter(
    (s) => s === "Present",
  ).length;
  const getClassColor = (name) => {
    const colors = ["blue", "green", "purple", "orange"];
    let val = 0;
    for (let i = 0; i < name.length; i++) val += name.charCodeAt(i);
    return colors[val % colors.length];
  };

  const getGenderStats = () => {
    const boys = myStudents.filter((s) => s.gender === "Male").length;
    const girls = myStudents.filter((s) => s.gender === "Female").length;
    return { boys, girls, total: myStudents.length };
  };
  const getClassStats = () => {
    const counts = {};
    myStudents.forEach((s) => {
      counts[s.className] = (counts[s.className] || 0) + 1;
    });
    return Object.entries(counts).map(([name, count]) => ({ name, count }));
  };

  const handleSort = (key) => {
    let direction = "asc";
    if (sortConfig.key === key && sortConfig.direction === "asc")
      direction = "desc";
    setSortConfig({ key, direction });
  };

  const getProcessedStudents = () => {
    let filtered = myStudents.filter((s) => {
      const matchesSearch = s.childName.toLowerCase().includes(searchText.toLowerCase());
      const matchesMode = studentModeFilter === "all" || (s.classMode || "online") === studentModeFilter;
      const matchesClass = studentClassFilter === "all" || s.className === studentClassFilter;
      return matchesSearch && matchesMode && matchesClass;
    });
    if (sortConfig.key) {
      filtered.sort((a, b) => {
        const valA = a[sortConfig.key]?.toString().toLowerCase() || "";
        const valB = b[sortConfig.key]?.toString().toLowerCase() || "";
        return sortConfig.direction === "asc"
          ? valA.localeCompare(valB)
          : valB.localeCompare(valA);
      });
    }
    return filtered;
  };

  const handleNavClick = (tab) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  if (loading) {
    return (
      <div className="art-loading-screen">
        <div className="paint-loader">
          <div className="paint-drop red"></div>
          <div className="paint-drop yellow"></div>
          <div className="paint-drop blue"></div>
          <div className="paint-drop green"></div>
        </div>
        <p className="loading-text">Preparing your creative space...</p>
      </div>
    );
  }

  return (
    <div className="teacher-container" data-theme={darkMode ? "dark" : "light"}>
      {mobileMenuOpen && (
        <div
          className="mobile-menu-backdrop"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}
      {/* SIDEBAR */}
      <aside className={`teacher-sidebar${mobileMenuOpen ? " mobile-open" : ""}`}>
        <div className="sidebar-brand">
          <img src={logoImg} alt="Logo" className="sidebar-logo-img" />
          <img src={titleImg} alt="Venky Art" className="sidebar-title-img" />
          <button
            className="mobile-only sidebar-close-btn"
            onClick={() => setMobileMenuOpen(false)}
            title="Close menu"
          >
            <IconClose />
          </button>
        </div>
        <div className="t-nav">
          <button
            className={activeTab === "overview" ? "active" : ""}
            onClick={() => handleNavClick("overview")}
          >
            <IconHome /> <span>Dashboard</span>
          </button>
          <button
            className={activeTab === "students" ? "active" : ""}
            onClick={() => handleNavClick("students")}
          >
            <IconStudents /> <span>Students</span>
          </button>
          <button
            className={activeTab === "schedule" ? "active" : ""}
            onClick={() => handleNavClick("schedule")}
          >
            <IconSchedule /> <span>My Schedule</span>
          </button>
          <button
            className={activeTab === "attendance" ? "active" : ""}
            onClick={() => handleNavClick("attendance")}
          >
            <IconAttendance /> <span>Attendance</span>
          </button>
          <button
            className={activeTab === "feedback" ? "active" : ""}
            onClick={() => handleNavClick("feedback")}
          >
            <IconFeedback /> <span>Feedback</span>
            {inbox.unread > 0 && <span className="sidebar-badge" aria-label={`${inbox.unread} new parent messages`}>{inbox.unread}</span>}
          </button>
          {/* ✨ GALLERY LINK */}
          <button
            className={activeTab === "gallery" ? "active" : ""}
            onClick={() => handleNavClick("gallery")}
          >
            <IconGallery /> <span>Gallery</span>
          </button>
          {/* ✨ CERTIFICATIONS LINK */}
          <button
            className={activeTab === "certifications" ? "active" : ""}
            onClick={() => handleNavClick("certifications")}
          >
            <IconCertificate /> <span>Certifications</span>
          </button>
          {/* ✨ REPORT MAKER (in-app) */}
          <button
            className={activeTab === "report-maker" ? "active" : ""}
            onClick={openReportMaker}
          >
            <IconReportMaker /> <span>Report Maker</span>
          </button>
        </div>
        <div className="sidebar-footer">
          <p>Teacher Portal v1.0</p>
        </div>
      </aside>

      <main className="teacher-main">
        <header className="t-header">
          <div className="t-header-left">
            <button
              className="mobile-only hamburger-btn"
              onClick={() => setMobileMenuOpen(true)}
              title="Open menu"
            >
              <IconMenu />
            </button>
            <div className="t-header-title">
              <h2>
                {activeTab === "students"
                  ? "Student Directory"
                  : activeTab === "attendance"
                    ? "Attendance Register"
                    : activeTab === "schedule"
                      ? "Class Schedule"
                      : activeTab === "gallery"
                        ? "Upload Artwork"
                        : activeTab === "certifications"
                          ? "Certifications"
                          : activeTab === "report-maker"
                            ? "Report Maker"
                            : "Teacher Dashboard"}
              </h2>
              <p>Welcome back, {currentUser.fullName}</p>
            </div>
          </div>
          <div className="t-header-right">
            <BirthdayNotificationBell
              students={myStudents}
              storageKey={`teacher_bday_notif_read_${currentUser._id}`}
              autoPopup
              holdPopup={loading || attendanceReminders.length > 0}
            />
            <label
              className="theme-toggle-label desktop-only"
              title={darkMode ? "Switch to Light Mode" : "Switch to Dark Mode"}
            >
              <span aria-hidden="true">{darkMode ? <IconSun /> : <IconMoon />}</span>
              <button
                className="theme-toggle-btn"
                role="switch"
                aria-checked={darkMode}
                aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
                onClick={() => {
                  const next = !darkMode;
                  setDarkMode(next);
                  localStorage.setItem(
                    "teacher_theme",
                    next ? "dark" : "light",
                  );
                }}
              />
            </label>
            <div
              className="header-profile"
              role="button"
              tabIndex={0}
              aria-haspopup="true"
              aria-expanded={showMobileLogout}
              aria-label="Account menu"
              onClick={() => setShowMobileLogout(!showMobileLogout)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setShowMobileLogout(!showMobileLogout);
                }
              }}
            >
              <div className="avatar">
                {currentUser.fullName?.charAt(0) || "T"}
              </div>
            </div>
            <button
              onClick={onLogout}
              className="header-logout-btn desktop-only"
              title="Logout"
            >
              <IconLogout />
            </button>
            {showMobileLogout && (
              <div className="mobile-logout-dropdown">
                <button
                  className="dropdown-action-btn"
                  onClick={() => {
                    const next = !darkMode;
                    setDarkMode(next);
                    localStorage.setItem(
                      "teacher_theme",
                      next ? "dark" : "light",
                    );
                    setShowMobileLogout(false);
                  }}
                >
                  {darkMode ? <><IconSun /> Light Mode</> : <><IconMoon /> Dark Mode</>}
                </button>
                <button className="dropdown-logout-btn" onClick={onLogout}>
                  <IconLogoutShared /> Logout
                </button>
              </div>
            )}
          </div>
        </header>

        <div className="t-content">
          {msg && <div className="success-toast">{msg}</div>}

          {/* ATTENDANCE REMINDERS */}
          {attendanceReminders.length > 0 && (
            <div className="att-reminder-bar">
              {attendanceReminders.map((r) => (
                <div key={r.classId} className="att-reminder-card">
                  <span className="att-reminder-bell"><IconBell /></span>
                  <div className="att-reminder-text">
                    <strong>Don't forget attendance!</strong>
                    <span>
                      {r.className} &bull; {formatTime12(r.startTime)} &ndash;{" "}
                      {formatEndTime(r.endH, r.endM)}
                    </span>
                  </div>
                  <button
                    className="att-reminder-action"
                    onClick={() => {
                      setActiveTab("attendance");
                      setAttendanceView("daily");
                      setSelectedClassIds([r.classId]);
                      setAttendanceDate(new Date().toISOString().slice(0, 10));
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  >
                    Mark Now
                  </button>
                  <button
                    className="att-reminder-dismiss"
                    title="Dismiss"
                    aria-label={`Dismiss attendance reminder for ${r.className}`}
                    onClick={() => {
                      const todayStr = new Date().toISOString().slice(0, 10);
                      checkedAttendanceRef.current[`${r.classId}_${todayStr}`] = true;
                      setAttendanceReminders((prev) =>
                        prev.filter((x) => x.classId !== r.classId)
                      );
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* OVERVIEW */}
          {activeTab === "overview" && (
            <div className="overview-view">
              <div className="hero-banner">
                <div>
                  <p className="hero-date">
                    {new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}
                  </p>
                  <h1>Good {new Date().getHours() < 12 ? "Morning" : new Date().getHours() < 17 ? "Afternoon" : "Evening"}, {currentUser.fullName?.split(" ")[0]} <IconGreeting /></h1>
                  <p>Here is what's happening in your classes today.</p>
                </div>
              </div>
              <div className="stats-grid">
                <div
                  className="stat-card stat-card-clickable"
                  role="button"
                  tabIndex={0}
                  aria-label={`Total students: ${myStudents.length}. View student directory.`}
                  onClick={() => setActiveTab("students")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setActiveTab("students");
                    }
                  }}
                >
                  <div className="icon-circle blue"><IconStudents /></div>
                  <div>
                    <div className="stat-value">{myStudents.length}</div>
                    <div className="stat-label">Total Students</div>
                  </div>
                </div>
                <div className="stat-card">
                  <div className="icon-circle green"><IconClasses /></div>
                  <div>
                    <div className="stat-value">{classes.length}</div>
                    <div className="stat-label">My Classes</div>
                  </div>
                </div>
                <div
                  className="stat-card stat-card-clickable"
                  role="button"
                  tabIndex={0}
                  aria-label={`Online students: ${myStudents.filter((s) => (s.classMode || "online") === "online").length}. View student directory filtered to online.`}
                  onClick={() => { setStudentModeFilter("online"); setStudentClassFilter("all"); setActiveTab("students"); }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setStudentModeFilter("online"); setStudentClassFilter("all"); setActiveTab("students");
                    }
                  }}
                >
                  <div className="icon-circle violet"><IconGlobe /></div>
                  <div>
                    <div className="stat-value">
                      {myStudents.filter((s) => (s.classMode || "online") === "online").length}
                    </div>
                    <div className="stat-label">Online Students</div>
                  </div>
                </div>
                <div
                  className="stat-card stat-card-clickable"
                  role="button"
                  tabIndex={0}
                  aria-label={`Offline students: ${myStudents.filter((s) => s.classMode === "offline").length}. View student directory filtered to offline.`}
                  onClick={() => { setStudentModeFilter("offline"); setStudentClassFilter("all"); setActiveTab("students"); }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setStudentModeFilter("offline"); setStudentClassFilter("all"); setActiveTab("students");
                    }
                  }}
                >
                  <div className="icon-circle amber"><IconBuilding /></div>
                  <div>
                    <div className="stat-value">
                      {myStudents.filter((s) => s.classMode === "offline").length}
                    </div>
                    <div className="stat-label">Offline Students</div>
                  </div>
                </div>
              </div>
              <AtRiskCard teacherId={currentUser._id} students={myStudents} onOpen={setProfileStudent} />
              <ClassAttendanceCard teacherId={currentUser._id} />
              <h3 className="section-title">Today's Agenda</h3>
              {getTodayClasses().length === 0 ? (
                <div className="empty-state">No classes scheduled today.</div>
              ) : (
                <div className="today-grid">
                  {getTodayClasses().map((cls) => {
                    const slot = cls.schedule.find((x) => x.day === dayNamesFull[new Date().getDay()]);
                    const link = slot?.link || cls.meetingLink || "";
                    // class times are IST: compare with India time
                    const ist = new Date(Date.now() + 330 * 60000);
                    const nowMin = ist.getUTCHours() * 60 + ist.getUTCMinutes();
                    const [sh, sm] = String(slot?.time || "0:0").split(":").map(Number);
                    const startMin = sh * 60 + (sm || 0);
                    const until = startMin - nowMin;
                    const live = until <= 0 && until > -60;
                    const soon = until > 0 && until <= 30;
                    const away = (cls.students || []).filter((st) => absenceFor(st, istDateKey(), cls._id, slot?.time));
                    return (
                      <div key={cls._id} className="today-card">
                        <div className="tc-header">
                          <span className="tc-time">{slot?.time}</span>
                          <span className={`tc-badge${live || soon ? " live" : ""}`}>{live ? "Live now" : soon ? `In ${until} min` : "Active"}</span>
                        </div>
                        <div className="tc-body">
                          <h4>{cls.className}</h4>
                          <p>{cls.students.length} Students</p>
                          {away.length > 0 && (
                            <p className="tc-away" title={away.map((x) => x.childName).join(", ")}>
                              {away.length} told us they can't attend: {away.map((x) => String(x.childName || "").split(" ")[0]).join(", ")}
                            </p>
                          )}
                        </div>
                        <div className="tc-actions">
                          {link && (
                            <a href={link} target="_blank" rel="noreferrer" className={`tc-btn tc-join${live || soon ? " pulse" : ""}`}>
                              <IconLaunch /> Join class
                            </a>
                          )}
                          <button
                            onClick={() => {
                              setActiveTab("attendance");
                              setSelectedClassIds([cls._id]);
                              setAttendanceDate(new Date().toISOString().slice(0, 10));
                            }}
                            className="tc-btn"
                          >
                            Mark Attendance
                          </button>
                          <button type="button" className={`tc-btn tc-note${todayNotes.notes[String(cls._id)] ? " done" : ""}`} onClick={() => setNoteFor(cls)}>
                            {todayNotes.notes[String(cls._id)] ? "✓ Class note sent" : "Class note & homework"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <h3 className="section-title" style={{ marginTop: "40px" }}>
                Upcoming Sessions
              </h3>{" "}
              {getUpcomingClasses().length === 0 ? (
                <div className="empty-state">No upcoming classes.</div>
              ) : (
                <div className="upcoming-list">
                  {getUpcomingClasses().map((cls, idx) => (
                    <div key={idx} className="upcoming-row">
                      <div className="uc-date">
                        <span className="uc-day">
                          {cls.isTomorrow ? "Tomorrow" : cls.upcomingDay}
                        </span>
                      </div>
                      <div className="uc-info">
                        <h4>{cls.className}</h4>
                        <span>{cls.level}</span>
                      </div>
                      <div className="uc-time">{cls.upcomingTime}</div>
                      <div className="uc-action">
                        <button
                          className="icon-btn-sm"
                          onClick={() => setActiveTab("schedule")}
                        >
                          <IconScheduleShared />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* STUDENTS */}
          {activeTab === "students" && (
            <div className="students-view">
              <div className="std-toolbar">
                <div className="std-search">
                  <span className="search-icon"><IconSearch /></span>
                  <input
                    type="text"
                    placeholder="Search..."
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                  />
                </div>
                <div className="std-filters">
                  <select
                    className="std-filter-select"
                    value={studentModeFilter}
                    onChange={(e) => setStudentModeFilter(e.target.value)}
                  >
                    <option value="all">All Modes</option>
                    <option value="online">Online</option>
                    <option value="offline">Offline</option>
                  </select>
                  <select
                    className="std-filter-select"
                    value={studentClassFilter}
                    onChange={(e) => setStudentClassFilter(e.target.value)}
                  >
                    <option value="all">All Classes</option>
                    {[...new Set(myStudents.map((s) => s.className))].sort().map((cn) => (
                      <option key={cn} value={cn}>{cn}</option>
                    ))}
                  </select>
                </div>
                <div className="std-actions">
                  <div
                    className="col-menu-wrapper"
                    style={{ position: "relative" }}
                  >
                    <button
                      className="personalize-btn"
                      onClick={() => setIsColMenuOpen(!isColMenuOpen)}
                    >
                      <IconSettings /> Columns
                    </button>
                    {isColMenuOpen && (
                      <div className="col-dropdown">
                        <label>
                          <input
                            type="checkbox"
                            checked={visibleColumns.name}
                            onChange={() =>
                              setVisibleColumns({
                                ...visibleColumns,
                                name: !visibleColumns.name,
                              })
                            }
                          />{" "}
                          Name
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={visibleColumns.id}
                            onChange={() =>
                              setVisibleColumns({
                                ...visibleColumns,
                                id: !visibleColumns.id,
                              })
                            }
                          />{" "}
                          ID
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={visibleColumns.className}
                            onChange={() =>
                              setVisibleColumns({
                                ...visibleColumns,
                                className: !visibleColumns.className,
                              })
                            }
                          />{" "}
                          Class
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={visibleColumns.gender}
                            onChange={() =>
                              setVisibleColumns({
                                ...visibleColumns,
                                gender: !visibleColumns.gender,
                              })
                            }
                          />{" "}
                          Gender
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={visibleColumns.mode}
                            onChange={() =>
                              setVisibleColumns({
                                ...visibleColumns,
                                mode: !visibleColumns.mode,
                              })
                            }
                          />{" "}
                          Mode
                        </label>
                        {/* <label>
                          <input
                            type="checkbox"
                            checked={visibleColumns.phone}
                            onChange={() =>
                              setVisibleColumns({
                                ...visibleColumns,
                                phone: !visibleColumns.phone,
                              })
                            }
                          />{" "}
                          Phone
                        </label> */}
                      </div>
                    )}
                  </div>
                  <div className="view-switcher">
                    <button
                      className={studentViewMode === "list" ? "active" : ""}
                      onClick={() => setStudentViewMode("list")}
                    >
                      <IconClipboard /> List
                    </button>
                    <button
                      className={
                        studentViewMode === "analytics" ? "active" : ""
                      }
                      onClick={() => setStudentViewMode("analytics")}
                    >
                      <IconChart /> Analytics
                    </button>
                  </div>
                </div>
              </div>
              {studentViewMode === "list" ? (
                <>
                <ListCountHeader
                  label="Students"
                  count={getProcessedStudents().length}
                  total={myStudents.length}
                  style={{ padding: "4px 0 10px" }}
                />
                <div className="std-table-wrapper">
                  <table className="std-table">
                    <thead>
                      <tr>
                        {visibleColumns.name && (
                          <th onClick={() => handleSort("childName")}>Name</th>
                        )}
                        {visibleColumns.id && (
                          <th onClick={() => handleSort("username")}>ID</th>
                        )}
                        {visibleColumns.className && (
                          <th onClick={() => handleSort("className")}>Class</th>
                        )}
                        {visibleColumns.gender && (
                          <th onClick={() => handleSort("gender")}>Gender</th>
                        )}
                        {visibleColumns.mode && <th>Mode</th>}
                        {/* {visibleColumns.phone && <th>Phone</th>} */}
                      </tr>
                    </thead>
                    <tbody>
                      {getProcessedStudents().map((s) => (
                        <tr key={s._id}>
                          {visibleColumns.name && (
                            <td data-label="Name">
                              <div className="std-name-cell">
                                <button type="button" className="std-name-btn" onClick={() => setProfileStudent(s)} aria-label={`Open ${s.childName}'s profile`}>
                                  <span className="s-avatar-sm">{s.childName.charAt(0)}</span>
                                  <span className="std-name-text">{s.childName}</span>
                                </button>
                              </div>
                            </td>
                          )}
                          {visibleColumns.id && <td data-label="ID">{s.username}</td>}
                          {visibleColumns.className && (
                            <td data-label="Class">
                              <span className="class-badge">{s.className}</span>
                            </td>
                          )}
                          {visibleColumns.gender && <td data-label="Gender">{s.gender}</td>}
                          {visibleColumns.mode && (
                            <td data-label="Mode">
                              <span className={`mode-badge ${s.classMode || "online"}`}>
                                {s.classMode === "offline" ? <><IconOfflineClass /> Offline</> : <><IconOnlineClass /> Online</>}
                              </span>
                            </td>
                          )}
                          {/* {visibleColumns.phone && <td>+91 98765 43210</td>} */}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                </>
              ) : (
                <div className="analytics-container">
                  <div className="chart-card">
                    <h4>Gender</h4>
                    <div className="pie-chart-wrapper">
                      <div
                        className="pie-chart"
                        style={{
                          background: `conic-gradient(#3b82f6 0% ${(getGenderStats().boys / getGenderStats().total) * 100}%, #ec4899 ${(getGenderStats().boys / getGenderStats().total) * 100}% 100%)`,
                        }}
                      >
                        <div className="pie-hole"></div>
                      </div>
                      <div className="chart-legend">
                        <div className="legend-item">
                          <span className="dot blue"></span>Boys:{" "}
                          {getGenderStats().boys}
                        </div>
                        <div className="legend-item">
                          <span className="dot pink"></span>Girls:{" "}
                          {getGenderStats().girls}
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="chart-card">
                    <h4>Classes</h4>
                    <div className="bar-chart">
                      {getClassStats().map((stat, i) => (
                        <div key={i} className="bar-row">
                          <div className="bar-label">{stat.name}</div>
                          <div className="bar-track">
                            <div
                              className="bar-fill"
                              style={{
                                width: `${(stat.count / myStudents.length) * 100}%`,
                              }}
                            ></div>
                          </div>
                          <div className="bar-value">{stat.count}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SCHEDULE */}
          {activeTab === "schedule" && (
            <>
              {/* MOBILE CALENDAR VIEW — day-strip + card list (see .mobile-cal-view CSS) */}
              <div className="mobile-cal-view">
                <div className="mobile-cal-header">
                  <button
                    className="mobile-cal-nav-btn"
                    onClick={() => changeMobileWeek(-1)}
                    aria-label="Previous week"
                  >
                    ‹
                  </button>
                  <div className="mobile-cal-month">
                    {mobileSelectedDay.toLocaleDateString("en-US", { month: "long" })}
                  </div>
                  <button
                    className="mobile-cal-nav-btn"
                    onClick={() => changeMobileWeek(1)}
                    aria-label="Next week"
                  >
                    ›
                  </button>
                </div>
                <div className="mobile-cal-strip">
                  {getWeekDatesSunFirst(mobileSelectedDay).map((date, i) => {
                    const isSelected =
                      date.toDateString() === mobileSelectedDay.toDateString();
                    const isToday =
                      date.toDateString() === new Date().toDateString();
                    return (
                      <button
                        key={i}
                        className={`mobile-cal-day${isSelected ? " selected" : ""}${isToday && !isSelected ? " today" : ""}`}
                        onClick={() => setMobileSelectedDay(date)}
                      >
                        <span className="mcd-label">
                          {dayNamesFull[date.getDay()].slice(0, 3).toUpperCase()}
                        </span>
                        <span className="mcd-num">{date.getDate()}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="mobile-cal-events">
                  {getClassesForDay(mobileSelectedDay).length === 0 ? (
                    <div className="mobile-cal-empty">
                      <IconArt />
                      <p>No classes scheduled</p>
                    </div>
                  ) : (
                    getClassesForDay(mobileSelectedDay).map((cls, i) => {
                      const studentNames = (cls.students || [])
                        .map((s) => s.childName)
                        .filter(Boolean)
                        .join(" and ");
                      return (
                        <div
                          key={`${cls._id}-${i}`}
                          className={`mobile-cal-event ${getClassColor(cls.className)}`}
                          onClick={() => handleBlockClick(cls, cls.time, cls.day)}
                        >
                          <div className="mce-bar"></div>
                          <div className="mce-body">
                            <span className="mce-time">{formatTimeRange(cls.time)}</span>
                            <h4 className="mce-title">
                              {cls.className}
                              {studentNames ? ` : ${studentNames}` : ""}
                            </h4>
                          </div>
                          <div className="mce-avatar">
                            {currentUser.fullName?.charAt(0) || "T"}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* DESKTOP / TABLET SCHEDULE VIEW (grid & list toggle) */}
            <div className="timetable-container desktop-schedule-view">
              <div className="tt-toolbar">
                {scheduleViewMode === "grid" ? (
                  <>
                    <div className="tt-date-display">
                      <h3>Weekly Schedule</h3>
                      <span>
                        {getWeekDates(currentDate)[0].toLocaleDateString()} -{" "}
                        {getWeekDates(currentDate)[6].toLocaleDateString()}
                      </span>
                    </div>
                    <div className="week-nav">
                      <button onClick={() => changeWeek(-1)}>‹ Prev</button>
                      <button
                        className="nav-btn"
                        onClick={() => setCurrentDate(new Date())}
                      >
                        Today
                      </button>
                      <button onClick={() => changeWeek(1)}>Next ›</button>
                    </div>
                  </>
                ) : (
                  <h3>All Classes ({getAllScheduledClasses().length})</h3>
                )}
                <button
                  className="view-toggle-btn"
                  onClick={() =>
                    setScheduleViewMode(
                      scheduleViewMode === "grid" ? "list" : "grid",
                    )
                  }
                >
                  {scheduleViewMode === "grid"
                    ? <><IconClipboard /> List View</>
                    : <><IconCalendar /> Grid View</>}
                </button>
              </div>
              {scheduleViewMode === "grid" ? (
                <div className="tt-grid-wrapper">
                  <div className="tt-time-col">
                    <div className="tt-header-placeholder"></div>
                    {timeSlots.map((h) => (
                      <div
                        key={h}
                        className="tt-time-label"
                        style={{ height: `${ROW_HEIGHT}px` }}
                      >
                        <span>{h}:00</span>
                      </div>
                    ))}
                  </div>
                  <div className="tt-main-area">
                    <div className="tt-header-row">
                      {getWeekDates(currentDate).map((date, i) => (
                        <div
                          key={i}
                          className={`tt-header-cell ${new Date().toDateString() === date.toDateString() ? "active" : ""}`}
                        >
                          <div className="day-name">
                            {dayNamesFull[date.getDay()].slice(0, 3)}
                          </div>
                          <div className="day-num">{date.getDate()}</div>
                        </div>
                      ))}
                    </div>
                    <div className="tt-grid-body">
                      {timeSlots.map((h) => (
                        <div
                          key={h}
                          className="tt-grid-row"
                          style={{ height: `${ROW_HEIGHT}px` }}
                        ></div>
                      ))}
                      {classes.map((cls) =>
                        cls.schedule.map((sch, idx) => {
                          const style = getBlockStyle(sch.day, sch.time);
                          if (!style) return null;
                          return (
                            <div
                              key={`${cls._id}-${idx}`}
                              className={`tt-event-block ${getClassColor(cls.className)}`}
                              style={style}
                              onClick={() => handleBlockClick(cls, sch.time, sch.day)}
                            >
                              <div className="ev-time">{sch.time}</div>
                              <div className="ev-title">{cls.className}</div>
                            </div>
                          );
                        }),
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="schedule-list-view-wrapper">
                  <div className="list-header-row table-header">
                    <div className="col-day">Day</div>
                    <div className="col-time">Time</div>
                    <div className="col-details">Class Details</div>
                    <div className="col-action">Action</div>
                  </div>
                  <div className="schedule-list-body">
                    {getAllScheduledClasses().map((cls, i) => (
                      <div key={i} className="schedule-list-item">
                        <div className="sli-day">{cls.day}</div>
                        <div className="sli-time">{cls.time}</div>
                        <div className="sli-info">
                          <h4>{cls.className}</h4>
                          <span>
                            {cls.level} • {cls.students.length} Students
                          </span>
                        </div>
                        <div className="sli-action">
                          <button
                            className="sli-btn"
                            onClick={() => handleBlockClick(cls, cls.time, cls.day)}
                          >
                            Details
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
            </>
          )}

          {/* ATTENDANCE */}
          {activeTab === "attendance" && (
            <div className="attendance-view">
              <div className="att-control-bar">
                <div className="att-filters">
                  <div className="filter-item" ref={dropdownRef}>
                    <label>Select Classes ({selectedClassIds.length})</label>
                    <div
                      className="multi-select-box"
                      onClick={() => setIsMultiSelectOpen(!isMultiSelectOpen)}
                    >
                      <span>
                        {selectedClassIds.length > 0
                          ? `${selectedClassIds.length} Selected`
                          : "-- Choose Class --"}
                      </span>
                      <span className="arrow">▼</span>
                    </div>
                    {isMultiSelectOpen && (
                      <div className="multi-select-dropdown">
                        {classes.map((c) => (
                          <div
                            key={c._id}
                            className="ms-item"
                            onClick={() => toggleClassSelection(c._id)}
                          >
                            <input
                              type="checkbox"
                              checked={selectedClassIds.includes(c._id)}
                              readOnly
                            />
                            <span>
                              {c.className} ({c.level})
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {attendanceView === "daily" ? (
                    <div className="filter-item">
                      <label>Date</label>
                      <input
                        type="date"
                        value={attendanceDate}
                        onChange={(e) => setAttendanceDate(e.target.value)}
                      />
                    </div>
                  ) : (
                    <div className="filter-item">
                      <label>Report Month</label>
                      <input
                        type="month"
                        value={selectedMonth}
                        onChange={(e) => setSelectedMonth(e.target.value)}
                      />
                    </div>
                  )}
                </div>
                <div className="view-switcher">
                  <button
                    className={attendanceView === "daily" ? "active" : ""}
                    onClick={() => setAttendanceView("daily")}
                  >
                    Daily Log
                  </button>
                  <button
                    className={attendanceView === "monthly" ? "active" : ""}
                    onClick={() => setAttendanceView("monthly")}
                  >
                    Monthly Sheet
                  </button>
                </div>
              </div>

              {selectedClassIds.length > 0 ? (
                <>
                  {attendanceView === "daily" &&
                    (!isClassScheduled && !forceExtraSession ? (
                      <div className="schedule-warning-box animate-fade-in">
                        <div className="warning-icon"><IconCalendar size={34} /></div>
                        <h3>No Class Scheduled</h3>
                        <p>Selected classes not scheduled for today.</p>
                        <button
                          className="force-btn"
                          onClick={() => setForceExtraSession(true)}
                        >
                          Mark Extra Session
                        </button>
                      </div>
                    ) : (
                      <div className="daily-container animate-fade-in">
                        <div className="daily-header">
                          <div className="dh-stats">
                            <div className="stat-block">
                              <span className="label">Present</span>
                              <span className="value green">
                                {presentCount}
                              </span>
                            </div>
                            <div className="stat-block">
                              <span className="label">Total</span>
                              <span className="value">
                                {attendanceList.length}
                              </span>
                            </div>
                          </div>
                          <div className="dh-actions">
                            <span className="action-label">Quick Actions:</span>
                            {informedStudents.length > 0 && (
                              <button className="bulk-btn informed" onClick={markInformedAbsent} title="Parents who said they can't attend">
                                Mark {informedStudents.length} informed as Absent
                              </button>
                            )}
                            <button
                              className="bulk-btn present"
                              onClick={() => markAll("Present")}
                            >
                              Mark All Present
                            </button>
                            <button
                              className="bulk-btn absent"
                              onClick={() => markAll("Absent")}
                            >
                              Mark All Absent
                            </button>
                            <button
                              className="bulk-btn missed"
                              onClick={() => markAll("Missed")}
                            >
                              Mark All Missed
                            </button>
                          </div>
                        </div>
                        <div className="modern-student-list">
                          <div className="list-header-row">
                            <div className="col-name">Student Name</div>
                            <div className="col-id">Class</div>
                            <div className="col-status">Status</div>
                          </div>
                          {attendanceList.map((s) => {
                            const status = attendanceStatus[s._id];
                            let switchClass = "neutral";
                            if (status === "Present") switchClass = "on";
                            else if (status === "Absent") switchClass = "off";
                            else if (status === "Missed")
                              switchClass = "missed";
                            return (
                              <div
                                key={s._id}
                                className={`modern-student-row`}
                                onClick={() => toggleStatus(s._id)}
                              >
                                <div className="col-name">
                                  <div className="s-avatar-sm">
                                    {s.childName.charAt(0)}
                                  </div>
                                  {s.childName}
                                  {(() => {
                                    const n = absenceFor(s, attendanceDate, s.parentClassId);
                                    return n ? (
                                      <span className="informed-chip" title={n.reason ? `Reason: ${n.reason}` : "The parent said they can't attend"}>
                                        Parent informed{n.reason ? `: ${n.reason}` : ""}
                                      </span>
                                    ) : null;
                                  })()}
                                </div>
                                <div className="col-id">{s.className}</div>
                                <div className="col-status">
                                  <div
                                    className={`status-switch ${switchClass}`}
                                  >
                                    <div className="switch-knob"></div>
                                    <span className="switch-text">
                                      {status || "Mark"}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        <button
                          className="save-attendance-btn"
                          onClick={submitAttendance}
                        >
                          <IconSave /> Save Daily Log
                        </button>
                      </div>
                    ))}
                  {attendanceView === "monthly" && (
                    <div className="monthly-sheet-container animate-fade-in">
                      <MonthlyAttendanceSummary rows={monthlyData} days={monthDays} month={selectedMonth} />
                      <div className="sheet-wrapper">
                        <table className="sheet-table with-pct">
                          <thead>
                            <tr>
                              <th className="sticky-col name-col">
                                Student Name
                              </th>
                              {monthDays.map((d) => (
                                <th
                                  key={d.date}
                                  className={`date-col ${d.isWeekend ? "weekend-col" : ""} ${d.isToday ? "today-col" : ""}`}
                                >
                                  {d.date}
                                </th>
                              ))}
                              <th className="summary-col present">P</th>
                              <th className="summary-col absent">A</th>
                              <th className="summary-col missed" title="Missed">M</th>
                              <th className="summary-col pct" title="Attendance %">%</th>
                            </tr>
                          </thead>
                          <tbody>
                            {monthlyData.map((s) => {
                              const { p: presentCount, a: absentCount, m: missedCount } = statsFor(s.history);
                              return (
                                <tr key={s._id}>
                                  <td className="sticky-col name-col">
                                    <div className="row-name">
                                      {s.childName}
                                    </div>
                                    <div className="row-sub">{s.className}</div>
                                  </td>
                                  {s.history.map((status, idx) => {
                                    const dayInfo = monthDays[idx];
                                    if (!dayInfo) return null;
                                    return (
                                      <td
                                        key={idx}
                                        className={`cell-status ${status || ""} ${dayInfo.isWeekend ? "weekend-cell" : ""}`}
                                      >
                                        {status}
                                      </td>
                                    );
                                  })}
                                  <td className="summary-col present-val">
                                    {presentCount}
                                  </td>
                                  <td className="summary-col absent-val">
                                    {absentCount}
                                  </td>
                                  <td className="summary-col missed-val">
                                    {missedCount}
                                  </td>
                                  <PctCell history={s.history} />
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="empty-state">
                  Select classes to view registers.
                </div>
              )}
            </div>
          )}

          {/* FEEDBACK (With History & Upload) */}
          {activeTab === "feedback" && (
            <div className="feedback-view">
              <TeacherInbox inbox={inbox} teacherId={currentUser._id} openId={hashParam} />
              <ReportsDueCard students={myStudents} teacherId={currentUser._id} onPick={pickDueStudent} refreshKey={feedbackHistory.length} />
              <div className="feedback-container-grid">
                <div className="form-card">
                  <h3><IconNote /> New Report</h3>
                  <form onSubmit={sendFeedback}>
                    <div className="controls-row">
                      <div className="control-group">
                        <label>Student</label>
                        <select
                          value={feedbackStudent}
                          onChange={(e) => setFeedbackStudent(e.target.value)}
                          required
                        >
                          <option value="">-- Choose --</option>
                          {myStudents.map((s) => (
                            <option key={s._id} value={s._id}>
                              {s.childName}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="control-group">
                        <label>Month</label>
                        <input
                          type="month"
                          value={feedbackMonth}
                          onChange={(e) => setFeedbackMonth(e.target.value)}
                          required
                        />
                      </div>
                    </div>
                    <div className="control-group">
                      <label>Upload Report (PDF)</label>
                      <input
                        type="file"
                        accept="application/pdf"
                        onChange={(e) => setReportFile(e.target.files[0])}
                        className="file-input"
                      />
                    </div>
                    <div className="control-group">
                      <label>Rating</label>
                      <div className="star-rating">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <span
                            key={star}
                            onClick={() => setRating(star)}
                            style={{
                              color: star <= rating ? "#f59e0b" : "#e2e8f0",
                            }}
                          >
                            <IconStar fill="currentColor" />
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="control-group">
                      <label>Remarks</label>
                      <textarea
                        rows="4"
                        value={feedbackText}
                        onChange={(e) => setFeedbackText(e.target.value)}
                        required
                      ></textarea>
                    </div>
                    <button type="submit" className="submit-feedback-btn">
                      Send Report
                    </button>
                  </form>
                </div>
                <div className="history-card">
                  <div className="history-header-row">
                    <h3>Sent History</h3>
                    <div className="month-nav-mini">
                      <button type="button" aria-label="Previous month" onClick={() => changeHistoryMonth(-1)}>‹</button>
                      <span>{formatMonthName(historyMonth)}</span>
                      <button type="button" aria-label="Next month" onClick={() => changeHistoryMonth(1)}>›</button>
                    </div>
                  </div>
                  <div className="history-list">
                    {feedbackHistory.length === 0 ? (
                      <div className="empty-history">
                        No reports sent in {formatMonthName(historyMonth)}.
                      </div>
                    ) : (
                      feedbackHistory.map((item) => {
                        const sent = getSentiment(item.rating);
                        return (
                          <div key={item._id} className="history-item">
                            <div className="h-header">
                              <span className="h-name">
                                {item.studentId?.childName || "Unknown"}
                              </span>
                              <span className={`h-sentiment ${sent.color}`}>
                                {sent.label}
                              </span>
                            </div>
                            <div className="h-rating">
                              {Array.from({ length: item.rating }, (_, i) => <IconStar key={i} fill="currentColor" />)}
                              <span className="grey">
                                {Array.from({ length: 5 - item.rating }, (_, i) => <IconStar key={i} fill="currentColor" />)}
                              </span>
                            </div>
                            <p className="h-text">"{item.feedbackText}"</p>
                            <div className="teacher-reply-view">
                              <strong><IconInbox /> Conversation with the parent</strong>
                              {inbox.threads.some((t) => t._id === item._id) ? (
                                // already listed under "Parent messages" above: open it there, not twice
                                <button
                                  type="button"
                                  className="rc-action-btn comment"
                                  onClick={() => {
                                    setHashParam(item._id);
                                    document.getElementById("parent-messages")?.scrollIntoView({ behavior: "smooth", block: "start" });
                                  }}
                                >
                                  Open conversation ({inbox.threads.find((t) => t._id === item._id).messages.length})
                                </button>
                              ) : (
                                <TeacherReportThread
                                  report={item}
                                  teacherId={currentUser._id}
                                  allowStart
                                  onUpdated={(next) => { setFeedbackHistory((list) => list.map((r) => (r._id === next._id ? { ...r, ...next } : r))); inbox.refresh(); }}
                                />
                              )}
                            </div>
                            <div className="history-actions">
                              {item.reportFile && (
                                <a
                                  href={item.reportFile}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="view-pdf-link"
                                >
                                  <IconAttach /> View PDF
                                </a>
                              )}

                              {/* ✨ SHARE VIA WHATSAPP */}
                              {item.reportFile && (
                                <button
                                  className="share-whatsapp-btn"
                                  onClick={() => shareFeedbackOnWhatsApp(item)}
                                  disabled={sharingReportId === item._id}
                                  title="Share report via WhatsApp"
                                  aria-label={`Share ${item.studentId?.childName || "student"}'s report via WhatsApp`}
                                >
                                  {sharingReportId === item._id ? (
                                    <>
                                      <span className="share-whatsapp-spinner" /> Preparing…
                                    </>
                                  ) : (
                                    <>
                                      <IconWhatsApp /> Share
                                    </>
                                  )}
                                </button>
                              )}

                              {/* ✨ EDIT BUTTON */}
                              <button
                                className="edit-feedback-btn"
                                onClick={() => openEditModal(item)}
                              >
                                <IconEdit /> Edit
                              </button>

                              {/* ✨ DELETE BUTTON */}
                              <button
                                className="delete-feedback-btn"
                                onClick={() => handleDeleteFeedback(item._id)}
                              >
                                <IconTrash /> Delete
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* CERTIFICATIONS (With History & Upload) */}
          {activeTab === "certifications" && (
            <div className="feedback-view">
              <div className="feedback-container-grid">
                <div className="form-card">
                  <h3><IconTrophy /> New Certification</h3>
                  <form onSubmit={uploadCertification}>
                    <div className="controls-row">
                      <div className="control-group">
                        <label>Student</label>
                        <select
                          value={certStudent}
                          onChange={(e) => setCertStudent(e.target.value)}
                          required
                        >
                          <option value="">-- Choose --</option>
                          {myStudents.map((s) => (
                            <option key={s._id} value={s._id}>
                              {s.childName}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="control-group">
                        <label>Date Issued</label>
                        <input
                          type="date"
                          value={certDateIssued}
                          onChange={(e) => setCertDateIssued(e.target.value)}
                          required
                        />
                      </div>
                    </div>
                    <div className="control-group">
                      <label>Certificate Title</label>
                      <input
                        type="text"
                        placeholder="e.g. Certificate of Excellence in Watercolor"
                        value={certTitle}
                        onChange={(e) => setCertTitle(e.target.value)}
                      />
                    </div>
                    <div className="control-group">
                      <label>Issuer</label>
                      <input
                        type="text"
                        placeholder="e.g. Thevenkyart Art Academy"
                        value={certIssuer}
                        onChange={(e) => setCertIssuer(e.target.value)}
                      />
                    </div>
                    <div className="control-group">
                      <label>Upload Certificate (PDF or Image)</label>
                      <input
                        type="file"
                        accept="application/pdf,image/*"
                        onChange={(e) => setCertFile(e.target.files[0])}
                        className="file-input"
                        required
                      />
                    </div>
                    <button
                      type="submit"
                      className="submit-feedback-btn"
                      disabled={uploadingCert}
                    >
                      {uploadingCert ? "Uploading..." : "Upload Certification"}
                    </button>
                  </form>
                </div>
                <div className="history-card">
                  <div className="history-header-row">
                    <h3>Sent History</h3>
                  </div>
                  <div className="history-list">
                    {loadingCertHistory ? (
                      <div className="empty-history">Loading...</div>
                    ) : certHistory.length === 0 ? (
                      <div className="empty-history">
                        No certifications uploaded yet.
                      </div>
                    ) : (
                      certHistory.map((item) => (
                        <div key={item._id} className="history-item">
                          <div className="h-header">
                            <span className="h-name">
                              {item.studentId?.childName || "Unknown"}
                            </span>
                            <span className="h-sentiment grey">
                              {new Date(item.dateIssued).toLocaleDateString()}
                            </span>
                          </div>
                          <p className="h-text">
                            "{item.title || "Certificate of Achievement"}"
                          </p>
                          {item.issuer && (
                            <p className="h-text">Issued by: {item.issuer}</p>
                          )}
                          <div className="history-actions">
                            <a
                              href={item.fileUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="view-pdf-link"
                            >
                              <IconAttach /> View Certificate
                            </a>
                            <button
                              className="delete-feedback-btn"
                              onClick={() =>
                                handleDeleteCertification(item._id)
                              }
                            >
                              <IconTrash /> Delete
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ✨✨✨ INTEGRATED GALLERY TAB ✨✨✨ */}
          {activeTab === "gallery" && (
            <TeacherGalleryTab
              students={myStudents}
              teacherId={currentUser._id}
            />
          )}

          {/* ✨ REPORT MAKER */}
          {activeTab === "report-maker" && (
            <div className="report-maker-container">
              {rmQueue.length > 0 && (
                <div className="rm-queue" role="status">
                  <span>Monthly reports: <strong>{rmQueue.length} left</strong>{rmForm.studentId ? ` · now: ${myStudents.find((x) => x._id === rmForm.studentId)?.childName || ""}` : ""}</span>
                  {rmQueue.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        const i = rmQueue.indexOf(rmForm.studentId);
                        const next = rmQueue[(i + 1) % rmQueue.length];
                        setRmForm((prev) => ({ ...prev, studentId: next, attendance: "" }));
                      }}
                    >
                      Skip to next
                    </button>
                  )}
                  <button type="button" className="ghost" onClick={() => setRmQueue([])}>Stop</button>
                </div>
              )}
              <div className="report-maker-body">
                {/* LEFT: FORM */}
                <div className="rm-form-panel">
                  <div className="rm-field-group">
                    <h4>Student Details</h4>
                    <div className="rm-row">
                      <div className="control-group">
                        <label>Student</label>
                        <select
                          value={rmForm.studentId}
                          onChange={(e) =>
                            setRmForm({ ...rmForm, studentId: e.target.value })
                          }
                        >
                          <option value="">-- Choose --</option>
                          {myStudents.map((s) => (
                            <option key={s._id} value={s._id}>
                              {s.childName}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="control-group">
                        <label>Month</label>
                        <input
                          type="month"
                          value={rmForm.month}
                          onChange={(e) =>
                            setRmForm({ ...rmForm, month: e.target.value })
                          }
                        />
                      </div>
                    </div>
                    <div className="rm-row">
                      <div className="control-group">
                        <label>Attendance</label>
                        <input
                          type="text"
                          placeholder={
                            rmAttendanceLoading
                              ? "Loading attendance..."
                              : rmForm.studentId
                                ? "e.g. 6/8 Classes"
                                : "Select a student"
                          }
                          value={rmAttendanceLoading ? "" : rmForm.attendance}
                          onChange={(e) =>
                            setRmForm({
                              ...rmForm,
                              attendance: e.target.value,
                            })
                          }
                        />
                      </div>
                      <div className="control-group">
                        <label>Fee</label>
                        <select
                          value={rmForm.fee}
                          onChange={(e) =>
                            setRmForm({ ...rmForm, fee: e.target.value })
                          }
                        >
                          <option value="Paid">Paid</option>
                          <option value="Pending">Pending</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="rm-field-group">
                    <h4>Curriculum</h4>
                    <div className="control-group">
                      <label>Topics Covered</label>
                      <textarea
                        rows="2"
                        value={rmForm.topics}
                        onChange={(e) =>
                          setRmForm({ ...rmForm, topics: e.target.value })
                        }
                      ></textarea>
                    </div>
                    <div className="control-group">
                      <label>Skills Learned</label>
                      <textarea
                        rows="2"
                        value={rmForm.skills}
                        onChange={(e) =>
                          setRmForm({ ...rmForm, skills: e.target.value })
                        }
                      ></textarea>
                    </div>
                    <div className="control-group">
                      <label>Homework / Assignments</label>
                      <textarea
                        rows="2"
                        value={rmForm.homework}
                        onChange={(e) =>
                          setRmForm({ ...rmForm, homework: e.target.value })
                        }
                      ></textarea>
                    </div>
                  </div>

                  <div className="rm-field-group">
                    <h4>Evaluation (1-5)</h4>
                    <div className="rm-ratings-grid">
                      {rmRatingFields.map((f) => (
                        <div key={f.key} className="control-group">
                          <label>{f.label}</label>
                          <input
                            type="number"
                            min="1"
                            max="5"
                            value={rmRatings[f.key]}
                            onChange={(e) =>
                              setRmRatings({
                                ...rmRatings,
                                [f.key]: Math.min(
                                  5,
                                  Math.max(1, Number(e.target.value) || 1),
                                ),
                              })
                            }
                          />
                        </div>
                      ))}
                    </div>
                    <div className="control-group">
                      <label>Overall Grade</label>
                      <select
                        value={rmForm.overall}
                        onChange={(e) =>
                          setRmForm({ ...rmForm, overall: e.target.value })
                        }
                      >
                        <option value="EXCELLENT">Excellent</option>
                        <option value="VERY GOOD">Very Good</option>
                        <option value="GOOD">Good</option>
                        <option value="SATISFACTORY">Satisfactory</option>
                        <option value="NEEDS IMPROVEMENT">
                          Needs Improvement
                        </option>
                      </select>
                    </div>
                  </div>

                  <div className="rm-field-group">
                    <h4>Teacher's Note</h4>
                    <textarea
                      rows="3"
                      value={rmForm.feedback}
                      onChange={(e) =>
                        setRmForm({ ...rmForm, feedback: e.target.value })
                      }
                      placeholder="Write feedback for the parent..."
                    ></textarea>
                  </div>

                  <div className="rm-field-group">
                    <div className="rm-portfolio-header">
                      <h4>Art Portfolio ({rmImages.length})</h4>
                      {rmImages.length > 0 && (
                        <button
                          type="button"
                          className="rm-clear-images"
                          onClick={() => setRmImages([])}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {!rmForm.studentId ? (
                      <p className="rm-hint">
                        Choose a student above to pull in their gallery
                        images.
                      </p>
                    ) : rmGalleryLoading ? (
                      <p className="rm-hint">Loading gallery…</p>
                    ) : rmImages.length === 0 ? (
                      <p className="rm-hint">
                        No gallery images found for{" "}
                        {rmSelectedStudent?.childName || "this student"} in{" "}
                        {rmMonthLabel}. Upload artwork from the Gallery tab
                        first.
                      </p>
                    ) : (
                      <>
                        <div className="rm-gallery-pick-grid">
                          {rmImages.map((img, i) => (
                            <div key={img._id || i} className="rm-gallery-pick-thumb">
                              <img
                                src={img.imageUrl}
                                alt={img.title || `Artwork ${i + 1}`}
                              />
                              <button
                                type="button"
                                className="rm-gallery-pick-remove"
                                onClick={() => removeRmImage(i)}
                                title="Leave out of report"
                              >
                                ×
                              </button>
                            </div>
                          ))}
                        </div>
                        <p className="rm-hint">
                          Pulled automatically from{" "}
                          {rmSelectedStudent?.childName}'s gallery for{" "}
                          {rmMonthLabel}. Click × to leave one out of the
                          report.
                        </p>
                      </>
                    )}
                  </div>

                  <div className="rm-actions">
                    <button
                      type="button"
                      className="rm-download-btn"
                      onClick={handleDownloadReport}
                      disabled={!rmLibReady}
                    >
                      <IconDownload /> Download PDF
                    </button>
                    <button
                      type="button"
                      className="rm-send-btn"
                      disabled={rmGenerating || !rmLibReady}
                      onClick={handleGenerateReport}
                    >
                      {rmGenerating
                        ? "Generating..."
                        : <><IconCheck /> Save & Send to Parent</>}
                    </button>
                  </div>
                </div>

                {/* RIGHT: LIVE PREVIEW (this is what gets captured to PDF).
                    Always an A4 page, scaled down to fit narrow screens. */}
                <div className="rm-preview-panel" ref={rmPanelRef}>
                  {rmFitPct < 100 ? (
                    <p className={`rm-page-note${rmFitPct < 75 ? " warn" : ""}`} role="status">
                      A bit long for one page, so the PDF will be shrunk to {rmFitPct}% to fit.
                      {rmFitPct < 85 ? " Remove a photo or shorten the text to keep it full size." : ""}
                    </p>
                  ) : (
                    <p className="rm-page-note ok" role="status">✓ Fits on one page</p>
                  )}
                  <div className="rm-page-fit" style={{ width: `${Math.round(rmPageFit.scale * 794)}px`, height: `${Math.ceil(rmPageFit.height * rmPageFit.scale)}px` }}>
                  <div className="rm-page-scaler" style={{ transform: `scale(${rmPageFit.scale})` }}>
                  <div className="rm-report-preview" ref={rmPreviewRef}>
                    <div className="rm-art-frame">
                      <header className="rm-report-header">
                        <img
                          src={titleImg}
                          alt="Venky Art"
                          className="rm-report-logo"
                        />
                        <div className="rm-header-right">
                          <h2>Art Progress Report</h2>
                          <p>{rmMonthLabel}</p>
                        </div>
                      </header>

                      <div className="rm-summary-row">
                        <div>
                          <p className="rm-summary-label">Student</p>
                          <p className="rm-summary-value">
                            {rmSelectedStudent?.childName || "—"}
                          </p>
                        </div>
                        <div className="rm-summary-center">
                          <p className="rm-summary-label">Attendance</p>
                          <p className="rm-summary-value">
                            {rmForm.attendance}
                          </p>
                        </div>
                        <div className="rm-summary-right">
                          <p className="rm-summary-label">Fee Status</p>
                          <p
                            className={`rm-summary-value ${
                              rmForm.fee === "Paid"
                                ? "rm-fee-paid"
                                : "rm-fee-pending"
                            }`}
                          >
                            {rmForm.fee}
                          </p>
                        </div>
                      </div>

                      <div className="rm-content-grid">
                        <div>
                          <div className="rm-section">
                            <h3>Topics Covered</h3>
                            <p>{rmForm.topics}</p>
                          </div>
                          <div className="rm-section">
                            <h3>Skills Acquired</h3>
                            <p>{rmForm.skills}</p>
                          </div>
                          <div className="rm-section">
                            <h3>Homework</h3>
                            <ul>
                              {rmHomeworkItems.map((item, i) => (
                                <li key={i}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        </div>
                        <div>
                          <h3>Performance Metrics</h3>
                          <div className="rm-ratings-list">
                            {rmRatingFields.map((f) => (
                              <div key={f.key} className="rm-rating-row">
                                <span>{f.label}</span>
                                <div className="rm-stars">
                                  {[1, 2, 3, 4, 5].map((i) => (
                                    <span
                                      key={i}
                                      className={`rm-star${
                                        i <= rmRatings[f.key] ? " filled" : ""
                                      }`}
                                    >
                                      <IconStar fill="currentColor" />
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>

                      {rmImages.length > 0 && (
                        <div className="rm-portfolio-section">
                          <h3>Student Portfolio</h3>
                          <div className="rm-portfolio-grid">
                            {rmImages.map((img, i) => (
                              <div
                                key={img._id || i}
                                className="rm-portfolio-thumb"
                                onClick={() => removeRmImage(i)}
                                title="Click to remove"
                              >
                                <img
                                  src={img.imageUrl}
                                  alt={img.title || `Artwork ${i + 1}`}
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="rm-note-section">
                        <h3>Art Teacher's Note</h3>
                        <p>{rmForm.feedback ? `"${rmForm.feedback}"` : ""}</p>
                      </div>

                      <footer className="rm-report-footer">
                        <div>
                          <p className="rm-footer-label">Art Teacher</p>
                          <p className="rm-footer-signature">
                            {currentUser?.fullName || "Teacher"}
                          </p>
                        </div>
                        <div className="rm-footer-right">
                          <p className="rm-footer-label">
                            Overall Performance
                          </p>
                          <p className="rm-footer-overall">
                            {rmForm.overall}
                          </p>
                        </div>
                      </footer>
                    </div>
                  </div>
                  </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* MOBILE BOTTOM NAVIGATION */}
      <nav className="mobile-bottom-nav" aria-label="Main">
        <button className={activeTab === "overview" ? "nav-item active" : "nav-item"} onClick={() => handleNavClick("overview")}>
          <IconHome /><span className="nav-label">Home</span>
        </button>
        <button className={activeTab === "schedule" ? "nav-item active" : "nav-item"} onClick={() => handleNavClick("schedule")}>
          <IconSchedule /><span className="nav-label">Schedule</span>
        </button>
        <button className={activeTab === "attendance" ? "nav-item active" : "nav-item"} onClick={() => handleNavClick("attendance")} style={{ position: "relative" }}>
          <IconAttendance /><span className="nav-label">Attendance</span>
          {attendanceReminders.length > 0 && <span className="nav-reminder-dot" />}
        </button>
        <button className={activeTab === "students" ? "nav-item active" : "nav-item"} onClick={() => handleNavClick("students")}>
          <IconStudents /><span className="nav-label">Students</span>
        </button>
        <button
          className={["feedback", "gallery", "certifications", "report-maker"].includes(activeTab) || showMore ? "nav-item active" : "nav-item"}
          aria-haspopup="dialog"
          onClick={() => setShowMore(true)}
          style={{ position: "relative" }}
        >
          <IconMore /><span className="nav-label">More</span>
          {inbox.unread > 0 && <span className="nav-unread-dot" aria-label={`${inbox.unread} new parent messages`}>{inbox.unread}</span>}
        </button>
      </nav>

      {noteFor && (
        <ClassNoteSheet
          cls={noteFor}
          teacherId={currentUser._id}
          existing={todayNotes.notes[String(noteFor._id)]}
          dark={darkMode}
          onClose={() => setNoteFor(null)}
          onSaved={(note, created) => { todayNotes.set(noteFor._id, note); notify.success(created ? "Sent to parents" : "Note updated"); }}
        />
      )}
      {reportShare && (
        <ReportShareSheet share={reportShare} dark={darkMode} onClose={() => setReportShare(null)} />
      )}
      {profileStudent && (
        <StudentProfileSheet
          student={profileStudent}
          dark={darkMode}
          onClose={() => setProfileStudent(null)}
          onWriteReport={(st) => {
            setProfileStudent(null);
            setRmForm((prev) => ({ ...prev, studentId: st._id }));
            openReportMaker();
          }}
        />
      )}
      {showMore && (
        <TMoreSheet
          dark={darkMode}
          active={activeTab}
          onClose={() => setShowMore(false)}
          onPick={(key) => { setShowMore(false); if (key === "report-maker") openReportMaker(); else handleNavClick(key); }}
          items={[
            { key: "feedback", label: inbox.unread > 0 ? `Feedback (${inbox.unread} new)` : "Feedback", hint: "Reports and conversations with parents", icon: <IconFeedback /> },
            { key: "gallery", label: "Gallery", hint: "Upload and manage artwork", icon: <IconGallery /> },
            { key: "certifications", label: "Certificates", hint: "Issue certificates", icon: <IconTrophy /> },
            { key: "report-maker", label: "Report Maker", hint: "Build a monthly report PDF", icon: <IconClipboard /> },
          ]}
        />
      )}
      <ToastHost />

      {/* MODAL */}
      {modalData && (
        <div className="modal-overlay" onClick={() => setModalData(null)}>
          <div
            className="class-detail-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3>{modalData.className}</h3>
              <button className="close-btn" onClick={() => setModalData(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="info-row">
                <span className="label">Time:</span>
                <span className="value">{modalData.time}</span>
              </div>
              <div className="info-row">
                <span className="label">Level:</span>
                <span className="value">{modalData.level}</span>
              </div>
              <div className="modal-actions">
                {modalData.slotLink ? (
                  !isLinkInputVisible ? (
                    <div className="launch-group">
                      <a
                        href={modalData.slotLink}
                        target="_blank"
                        rel="noreferrer"
                        className="launch-btn"
                      >
                        <IconLaunch /> Launch Class
                      </a>
                      <button
                        className="edit-link-icon"
                        onClick={() => setIsLinkInputVisible(true)}
                      >
                        <IconEdit />
                      </button>
                    </div>
                  ) : (
                    <div className="link-input-group">
                      <input
                        type="text"
                        placeholder="Paste Zoom Link..."
                        value={editingLink}
                        onChange={(e) => setEditingLink(e.target.value)}
                      />
                      <button
                        className="save-link-btn"
                        onClick={handleSaveLink}
                        disabled={savingLink}
                      >
                        {savingLink ? "Saving…" : "Save"}
                      </button>
                    </div>
                  )
                ) : (
                  <div className="link-input-group">
                    <input
                      type="text"
                      placeholder="Paste Zoom Link..."
                      value={editingLink}
                      onChange={(e) => setEditingLink(e.target.value)}
                    />
                    <button className="save-link-btn" onClick={handleSaveLink} disabled={savingLink}>
                      {savingLink ? "Saving…" : "Save Link"}
                    </button>
                  </div>
                )}
                <button
                  className="mark-att-btn"
                  onClick={() => {
                    setModalData(null);
                    setActiveTab("attendance");
                    setSelectedClassIds([modalData._id]);
                    setAttendanceDate(new Date().toISOString().slice(0, 10));
                  }}
                >
                  <IconNote /> Mark Attendance
                </button>
                <button
                  type="button"
                  className="mark-att-btn"
                  onClick={() => { const c = classes.find((x) => x._id === modalData._id); setModalData(null); if (c) setNoteFor(c); }}
                >
                  <IconEdit /> {todayNotes.notes[String(modalData._id)] ? "Edit today's class note" : "Class note & homework"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ✨ EDIT FEEDBACK MODAL */}
      {editFeedbackData && (
        <div
          className="modal-overlay"
          onClick={() => setEditFeedbackData(null)}
        >
          <div
            className="class-detail-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3>Edit Report: {editFeedbackData.studentName}</h3>
              <button
                className="close-btn"
                onClick={() => setEditFeedbackData(null)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <form
                onSubmit={handleUpdateFeedback}
                className="edit-form-wrapper"
              >
                <div className="control-group">
                  <label>Report Month</label>
                  <input
                    type="month"
                    value={editFeedbackData.month}
                    onChange={(e) =>
                      setEditFeedbackData({
                        ...editFeedbackData,
                        month: e.target.value,
                      })
                    }
                    required
                  />
                </div>

                <div className="control-group">
                  <label>Update Remarks</label>
                  <textarea
                    rows="3"
                    value={editFeedbackData.feedbackText}
                    onChange={(e) =>
                      setEditFeedbackData({
                        ...editFeedbackData,
                        feedbackText: e.target.value,
                      })
                    }
                    required
                  ></textarea>
                </div>

                <div className="control-group">
                  <label>Update Rating</label>
                  <div className="star-rating">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <span
                        key={star}
                        onClick={() =>
                          setEditFeedbackData({
                            ...editFeedbackData,
                            rating: star,
                          })
                        }
                        style={{
                          color:
                            star <= editFeedbackData.rating
                              ? "#f59e0b"
                              : "#e2e8f0",
                        }}
                      >
                        <IconStar fill="currentColor" />
                      </span>
                    ))}
                  </div>
                </div>

                <div className="control-group">
                  <label>Replace PDF (Optional)</label>
                  <input
                    type="file"
                    accept="application/pdf"
                    onChange={(e) =>
                      setEditFeedbackData({
                        ...editFeedbackData,
                        newFile: e.target.files[0],
                      })
                    }
                    className="file-input"
                  />
                  {editFeedbackData.currentFile &&
                    !editFeedbackData.newFile && (
                      <small
                        style={{
                          display: "block",
                          marginTop: "5px",
                          color: "var(--text-muted)",
                        }}
                      >
                        Current file: Exists
                      </small>
                    )}
                </div>

                <button type="submit" className="submit-feedback-btn">
                  Update Report
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* MOBILE NOTIFICATION BANNER — fixed top, payment-reminder style */}
      {attendanceReminders.length > 0 && (
        <div
          className="mobile-att-notification"
          onTouchStart={onNotifTouchStart}
          onTouchMove={onNotifTouchMove}
          onTouchEnd={onNotifTouchEnd}
          style={{
            transform: `translateY(${mobileNotifSwipeY}px)`,
            opacity: mobileNotifSwipeY < 0
              ? Math.max(0, 1 + mobileNotifSwipeY / 160)
              : 1,
            transition: mobileNotifTracking
              ? "none"
              : "transform 0.25s ease, opacity 0.25s ease",
          }}
        >
          <div className="man-accent-bar" />
          <div className="man-header">
            <div className="man-app-identity">
              <span className="man-app-icon"><IconArt /></span>
              <span className="man-app-name">Art Portal</span>
              <span className="man-dot">•</span>
              <span className="man-timestamp">now</span>
            </div>
            <button
              className="man-header-close"
              onClick={() => dismissMobileNotif(attendanceReminders[0].classId)}
            >
              ×
            </button>
          </div>

          <div className="man-body">
            <div className="man-title">Don't forget attendance!</div>
            <div className="man-desc">
              <strong>{attendanceReminders[0].className}</strong>
              {" "}&bull;{" "}
              {formatTime12(attendanceReminders[0].startTime)}{" "}–{" "}
              {formatEndTime(attendanceReminders[0].endH, attendanceReminders[0].endM)}
            </div>
          </div>

          {attendanceReminders.length > 1 && (
            <div className="man-more-badge">
              +{attendanceReminders.length - 1} more class
              {attendanceReminders.length > 2 ? "es" : ""} pending
            </div>
          )}

          <div className="man-actions">
            <button
              className="man-dismiss-btn"
              onClick={() => dismissMobileNotif(attendanceReminders[0].classId)}
            >
              Dismiss
            </button>
            <button
              className="man-action-btn"
              onClick={() => {
                const r = attendanceReminders[0];
                setActiveTab("attendance");
                setAttendanceView("daily");
                setSelectedClassIds([r.classId]);
                setAttendanceDate(new Date().toISOString().slice(0, 10));
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            >
              Mark Now
            </button>
          </div>

          <div className="man-swipe-hint">swipe up to dismiss</div>
        </div>
      )}
    </div>
  );
};

export default TeacherDashboard;
