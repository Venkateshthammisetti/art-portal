require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const multer = require("multer");
const path = require("path");

// Import Models
const cloudinary = require("cloudinary").v2;
const { CloudinaryStorage } = require("multer-storage-cloudinary");
const User = require("./models/User");
const Class = require("./models/Class");
const Attendance = require("./models/Attendance");
const Feedback = require("./models/Feedback");
const Artwork = require("./models/Artwork");
const Certification = require("./models/Certification");
const Expense = require("./models/Expense");
const Spotlight = require("./models/Spotlight");
const ResetRequest = require("./models/ResetRequest");
const nodemailer = require("nodemailer");
const webpush = require("web-push");
const parentPush = require("./parentPush");

const startScheduler = require("./scheduler");
const { router: chatbotRouter, signChatToken } = require("./chatbot");

// ⚡️ KEEP ALIVE SCRIPT ⚡️
// This forces the server to ping itself every 10 minutes to stay awake.
const https = require("https");

const app = express();
app.use(cors({ exposedHeaders: ["X-Auth-Token"] })); // the app reads renewed login passes from this header
// gzip JSON responses (user lists, galleries): several times smaller on phones
app.use(require("compression")());
app.use(express.json());
// Watch-only access check: records which calls the planned rules would refuse (blocks nothing)
const authWatch = require("./authWatch");
app.use(authWatch.middleware);
app.use("/api", authWatch.router);

// 2. Configure Cloudinary (Replace with your actual keys from Step 1)
cloudinary.config({
  cloud_name: "dvb9pv3td",
  api_key: "455651346973742",
  api_secret: "mu0GQEANFqZSDzgwwFZJCPc3ilY",
});

// 3. Configure Storage
const storage = new CloudinaryStorage({
  cloudinary: cloudinary,
  params: {
    folder: "art-academy-reports", // Folder name in Cloudinary
    allowed_formats: ["pdf", "jpg", "png"],
    resource_type: "auto", // Important for detecting PDFs vs Images
  },
});

// Configure VAPID Keys (missing keys disable push instead of crashing startup)
try {
  webpush.setVapidDetails(
    "mailto:thevenkyart@gmail.com", // Your admin email
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY,
  );
} catch (err) {
  console.warn("⚠️ Push notifications disabled:", err.message, "(set VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY in server/.env)");
}

const upload = multer({ storage: storage });

// Serve "uploads" folder publicly so PDFs can be viewed
//app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Configure Multer Storage
// const storage = multer.diskStorage({
//   destination: (req, file, cb) => {
//     cb(null, 'uploads/');
//   },
//   filename: (req, file, cb) => {
//     cb(null, Date.now() + '-' + file.originalname);
//   }
// });
//const upload = multer({ storage: storage });

// --- CONNECT TO DATABASE ---
mongoose
  .connect(process.env.MONGO_URI || "mongodb://localhost:27017/art_academy")
  .then(() => console.log("✅ Connected to MongoDB"))
  .catch((err) => console.error("❌ DB Error:", err));

// --- HELPER FUNCTIONS ---
function escapeRegex(text) {
  if (!text) return "";
  return text.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, "\\$&");
}

// Configure your Gmail "Postman"
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    // 🔒 Use environment variables for security
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_PASS,
  },
});

// ===========================
//        AUTH & USERS
// ===========================

app.post("/api/login", async (req, res) => {
  const { username, password } = req.body;
  const user = await User.findOne({ username, password });
  if (user) {
    // Additive: chatToken is used only by the chatbot (/api/chatbot)
    const chatToken = signChatToken(user);
    const authToken = authWatch.signAuthToken(user); // login pass the app sends on every call
    res.json({ ...user.toObject(), ...(chatToken ? { chatToken } : {}), ...(authToken ? { authToken } : {}) });
  }
  else res.status(401).json({ success: false, message: "Wrong credentials" });
});

app.use("/api/chatbot", chatbotRouter);
// Admissions CRM (leads → demo class → enrolled parent)
app.use("/api/leads", require("./leads").router);

app.post("/api/register", async (req, res) => {
  try {
    const { username } = req.body;
    if (await User.findOne({ username }))
      return res.status(400).json({ message: "Username taken" });
    const newUser = new User(req.body);
    await newUser.save();
    res.json({ message: "User registered successfully!" });
  } catch (err) {
    res.status(500).json({ message: "Server Error" });
  }
});

app.get("/api/users/parent/:phone", async (req, res) => {
  try {
    const parent = await User.findOne({
      phone: req.params.phone,
      role: "parent",
    });
    if (parent) res.json(parent);
    else res.status(404).json({ message: "Parent not found" });
  } catch (err) {
    res.status(500).json({ message: "Server Error" });
  }
});

app.get("/api/users", async (req, res) => {
  try {
    // ?role=parent narrows the list; push subscriptions never leave the server
    const q = {};
    if (["parent", "teacher", "admin", "crm"].includes(req.query.role)) q.role = req.query.role;
    const users = await User.find(q).select("-password").lean();
    res.json(users.map(({ pushSubscription, ...u }) => ({ ...u, hasPush: !!pushSubscription })));
  } catch (err) {
    res.status(500).json({ message: "Server Error" });
  }
});

app.put("/api/users/:id", async (req, res) => {
  try {
    const existing = await User.findById(req.params.id);
    if (!existing) return res.status(404).json({ message: "User not found" });

    // Username can be changed in Edit Details: never empty, never someone else's
    if (req.body.username !== undefined) {
      const username = String(req.body.username).trim();
      if (!username) return res.status(400).json({ message: "Username can't be empty" });
      if (username !== existing.username && (await User.exists({ username, _id: { $ne: existing._id } }))) {
        return res.status(400).json({ message: "That username is already taken" });
      }
      req.body.username = username;
    }

    // A new password answers any open "forgot password" request for this account
    if (req.body.password && req.body.password !== existing.password) {
      ResetRequest.updateMany({ userId: existing._id, resolved: false }, { resolved: true, resolvedAt: new Date() })
        .catch((e) => console.error("Reset request resolve error:", e.message));
    }

    const newFee = req.body.monthlyFee !== undefined ? Number(req.body.monthlyFee) : null;
    const feeChanged = newFee !== null && newFee !== Number(existing.monthlyFee);

    if (feeChanged) {
      const currentMonth = new Date().toISOString().slice(0, 7);
      const existingHistory = existing.feeChangeHistory || [];

      // Remove any existing entry for currentMonth to avoid duplicates, then rebuild
      let updatedHistory = existingHistory.filter(h => h.effectiveFrom !== currentMonth);

      if (existingHistory.length === 0) {
        const rawStart = existing.registeredDate || existing.joiningDate || existing.createdAt;
        const startMonth = rawStart
          ? (typeof rawStart === "string" ? rawStart : new Date(rawStart).toISOString()).slice(0, 7)
          : currentMonth;
        // Only seed the old-fee entry if startMonth differs from currentMonth
        if (startMonth !== currentMonth) {
          updatedHistory.push({ effectiveFrom: startMonth, fee: Number(existing.monthlyFee) || 0 });
        }
      }
      updatedHistory.push({ effectiveFrom: currentMonth, fee: newFee });

      const { feeChangeHistory: _drop, ...bodyFields } = req.body;
      const updatedUser = await User.findByIdAndUpdate(
        req.params.id,
        { $set: { ...bodyFields, feeChangeHistory: updatedHistory } },
        { new: true }
      );
      return res.json(updatedUser);
    }

    const updatedUser = await User.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json(updatedUser);
  } catch (err) {
    res.status(500).json({ message: "Error updating user" });
  }
});

app.put("/api/users/:id/status", async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "User not found" });

    const wasActive = user.isActive;
    user.isActive = !wasActive;

    if (wasActive) {
      // Going inactive — record history entry with reason and start month
      const { reason = '', inactiveFrom } = req.body;
      if (!user.inactiveHistory) user.inactiveHistory = [];
      user.inactiveHistory.push({
        inactiveFrom: inactiveFrom || new Date().toISOString().slice(0, 7),
        reason,
        markedAt: new Date(),
      });
    } else {
      // Going active — close the last open inactive period
      if (user.inactiveHistory && user.inactiveHistory.length > 0) {
        const last = user.inactiveHistory[user.inactiveHistory.length - 1];
        if (!last.inactiveTo) {
          // inactiveTo = previous month (fees resume from current month)
          const d = new Date();
          d.setDate(1);
          d.setMonth(d.getMonth() - 1);
          let prevMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
          if (prevMonth < last.inactiveFrom) prevMonth = last.inactiveFrom;
          last.inactiveTo = prevMonth;
        }
      }
    }

    await user.save();
    res.json({ message: "Status updated", isActive: user.isActive, inactiveHistory: user.inactiveHistory });
  } catch (err) {
    res.status(500).json({ message: "Server Error" });
  }
});

app.delete("/api/users/:id", async (req, res) => {
  try {
    await User.findByIdAndDelete(req.params.id);
    res.json({ message: "User deleted" });
  } catch (err) {
    res.status(500).json({ message: "Server Error" });
  }
});

app.get("/api/dashboard/stats", async (req, res) => {
  try {
    // Only active students count towards the dashboard totals
    const totalStudents = await User.countDocuments({ role: "parent", isActive: { $ne: false } });
    const totalTeachers = await User.countDocuments({ role: "teacher" });
    const offlineStudents = await User.countDocuments({ role: "parent", isActive: { $ne: false }, classMode: "offline" });
    const onlineStudents = totalStudents - offlineStudents;
    const revenueResult = await User.aggregate([
      { $match: { role: "parent", isActive: { $ne: false } } }, // inactive students owe no fee
      { $group: { _id: null, totalRevenue: { $sum: "$monthlyFee" } } },
    ]);
    res.json({
      students: totalStudents,
      teachers: totalTeachers,
      onlineStudents,
      offlineStudents,
      revenue: revenueResult[0]?.totalRevenue || 0,
    });
  } catch (err) {
    res.status(500).json({ message: "Error fetching stats" });
  }
});

app.get("/api/users/:id/credentials", async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select("username password");
    if (!user) return res.status(404).json({ message: "User not found" });
    res.json(user);
  } catch (err) {
    res.status(500).json({ message: "Server Error" });
  }
});

// ===========================
//      CLASS MANAGEMENT
// ===========================

app.get("/api/classes", async (req, res) => {
  try {
    const classes = await Class.find()
      .populate("teacher", "fullName username")
      .populate("students", "childName fullName username childAge joiningDate phone absenceNotices");
    res.json(classes);
  } catch (err) {
    res.status(500).json({ message: "Error fetching classes" });
  }
});

app.post("/api/classes", async (req, res) => {
  try {
    const { className } = req.body;
    const nameRegex = new RegExp(`^${escapeRegex(className.trim())}$`, "i");
    if (await Class.findOne({ className: { $regex: nameRegex } })) {
      return res
        .status(400)
        .json({ message: `Class "${className}" already exists.` });
    }
    const newClass = new Class(req.body);
    // Explicitly set classMode so strict mode doesn't silently drop it
    if (req.body.classMode) newClass.set("classMode", req.body.classMode, { strict: false });
    await newClass.save();
    res.json(newClass);
  } catch (err) {
    res.status(500).json({ message: "Error creating class" });
  }
});

app.put("/api/classes/:id", async (req, res) => {
  try {
    const before = await Class.findById(req.params.id).lean();
    // Use $set with strict:false so classMode is saved even if schema cache is stale
    const updatedClass = await Class.findByIdAndUpdate(
      req.params.id,
      { $set: req.body },
      { new: true, strict: false },
    ).populate("teacher");
    res.json(updatedClass);

    // Tell the class's parents when the timetable or joining link changed
    const timetable = (c) => JSON.stringify({
      slots: (c?.schedule || []).map((s) => `${s.day}|${s.time}|${s.link || ""}`).sort(),
      link: c?.meetingLink || "",
    });
    if (before && updatedClass && timetable(before) !== timetable(updatedClass)) {
      parentPush.later("Class change", async () =>
        parentPush.pushToUsers(await parentPush.classParents(updatedClass._id), (u) => ({
          title: `🗓️ Class update: ${updatedClass.className}`,
          body: `${u.childName ? `${u.childName}'s` : "Your"} class timing or joining link has changed. Tap to see the latest schedule.`,
          tag: `class-${updatedClass._id}`,
          url: `${parentPush.APP_URL}/#schedule`,
        }), { pref: "classChanges" }));
    }
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ message: "Error updating class" });
  }
});

app.post("/api/classes/:id/assign", async (req, res) => {
  try {
    const { studentIds } = req.body;
    const classId = req.params.id;

    // Use User collection as source of truth — find every student currently
    // pointing at this class, regardless of whether Class.students is in sync.
    const currentlyAssigned = await User.find({ assignedClass: classId }).select("_id");
    const currentIds = currentlyAssigned.map((s) => s._id.toString());

    // Students being removed = currently assigned but not in the new selection
    const removedStudentIds = currentIds.filter((id) => !studentIds.includes(id));
    if (removedStudentIds.length > 0) {
      await User.updateMany(
        { _id: { $in: removedStudentIds } },
        { $set: { assignedClass: null } },
      );
    }

    // For students being moved FROM another class, pull them out of that class's students array
    const studentsBeingMoved = await User.find({
      _id: { $in: studentIds },
      assignedClass: { $nin: [null, classId] },
    });
    for (const student of studentsBeingMoved) {
      await Class.findByIdAndUpdate(student.assignedClass, {
        $pull: { students: student._id },
      });
    }

    // Point all selected students at this class
    await User.updateMany(
      { _id: { $in: studentIds } },
      { $set: { assignedClass: classId } },
    );

    // Keep Class.students in sync
    const classDoc = await Class.findById(classId);
    classDoc.students = studentIds;
    await classDoc.save();

    res.json({ message: "Students assigned" });
  } catch (err) {
    console.error("Error assigning students:", err);
    res.status(500).json({ message: "Error assigning students" });
  }
});

app.delete("/api/classes/:id", async (req, res) => {
  try {
    await Class.findByIdAndDelete(req.params.id);
    await User.updateMany(
      { assignedClass: req.params.id },
      { $set: { assignedClass: null } },
    );
    res.json({ message: "Class deleted" });
  } catch (err) {
    res.status(500).json({ message: "Error deleting class" });
  }
});

// ===========================
//      FEEDBACK (WITH PDF)
// ===========================

// 1. SUBMIT FEEDBACK (Teacher)
app.post("/api/feedback", upload.single("report"), async (req, res) => {
  try {
    const { studentId, teacherId, month, feedbackText, rating } = req.body;
    const reportFile = req.file ? req.file.path : null;

    const newFeedback = new Feedback({
      studentId,
      teacherId,
      month,
      feedbackText,
      rating,
      reportFile,
    });

    await newFeedback.save();
    res.json({ success: true, message: "Feedback submitted successfully!" });

    parentPush.later("Report ready", async () => {
      const student = await User.findById(studentId).select("childName pushSubscription notifyPrefs role");
      if (!student || student.role !== "parent") return 0;
      return parentPush.pushToUsers([student], {
        title: `📝 ${student.childName ? `${student.childName}'s` : "New"} report is ready`,
        body: `The ${parentPush.monthLabel(month)} progress report from the teacher is ready. Tap to read it.`,
        tag: `report-${newFeedback._id}`,
        url: `${parentPush.APP_URL}/#reports`,
      }, { pref: "reports" });
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error submitting feedback" });
  }
});

// ✨ 2. SUBMIT PARENT COMMENT (New Route)
app.post("/api/feedback/comment", async (req, res) => {
  try {
    const { reportId, comment } = req.body;

    // Update the specific report with the parent's comment
    const updatedFeedback = await Feedback.findByIdAndUpdate(
      reportId,
      { $set: { parentComment: comment } },
      { new: true },
    );

    if (!updatedFeedback) {
      return res.status(404).json({ message: "Report not found" });
    }

    res.json({
      success: true,
      message: "Comment saved",
      feedback: updatedFeedback,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error saving comment" });
  }
});

// 3. GET HISTORY (Teacher)
app.get("/api/feedback/teacher/:teacherId", async (req, res) => {
  try {
    const { month } = req.query;
    const query = { teacherId: req.params.teacherId };

    if (month) {
      query.month = month;
    }

    // Fetches feedbacks (including parentComment if it exists)
    const feedback = await Feedback.find(query)
      .populate("studentId", "childName")
      .sort({ createdAt: -1 });

    res.json(feedback);
  } catch (err) {
    res.status(500).json({ message: "Error fetching feedback history" });
  }
});

// ===========================
//      ATTENDANCE & FEES
// ===========================

app.post("/api/fees/update", async (req, res) => {
  try {
    const { userId, month, status, amount } = req.body;
    const user = await User.findById(userId);
    const idx = user.payments.findIndex((p) => p.month === month);
    if (idx > -1) {
      if (status === "Pending") user.payments.splice(idx, 1);
      else {
        user.payments[idx].status = status;
        user.payments[idx].amount = amount;
      }
    } else if (status === "Paid") {
      user.payments.push({
        month,
        status: "Paid",
        amount,
        paidDate: new Date(),
      });
    }
    await user.save();
    res.json({ success: true, payments: user.payments });
  } catch (err) {
    res.status(500).json({ message: "Error updating fees" });
  }
});

// Sets a one-off custom fee for a single still-unpaid month, without touching
// payment status — used by the Admin "Edit Fee" action so correcting/discounting
// a month's amount doesn't mark it Paid. See User.feeOverrides.
app.post("/api/fees/override", async (req, res) => {
  try {
    const { userId, month, amount } = req.body;
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "Student not found" });

    if (!user.feeOverrides) user.feeOverrides = [];
    const idx = user.feeOverrides.findIndex((o) => o.month === month);
    if (idx > -1) user.feeOverrides[idx].amount = amount;
    else user.feeOverrides.push({ month, amount });

    await user.save();
    res.json({ success: true, feeOverrides: user.feeOverrides });
  } catch (err) {
    res.status(500).json({ message: "Error updating fee override" });
  }
});

// ===========================
//      STUDENT PASS
// ===========================

// Mark a student as Pass for a specific month
app.post("/api/student-pass/mark", async (req, res) => {
  try {
    const { userId, month, reason, markedBy } = req.body;
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "Student not found" });

    // Check if already passed for this month
    const existing = (user.passes || []).find((p) => p.month === month);
    if (existing) {
      return res.status(400).json({ message: "Student already has a pass for this month" });
    }

    user.passes = user.passes || [];
    user.passes.push({ month, reason: reason || "", markedAt: new Date(), markedBy: markedBy || "" });

    // Remove any payment record for this month (set fee to ₹0 effectively)
    user.payments = (user.payments || []).filter((p) => p.month !== month);

    await user.save();
    res.json({ success: true, passes: user.passes, payments: user.payments });
  } catch (err) {
    res.status(500).json({ message: "Error marking student pass" });
  }
});

// Remove a pass for a specific month
app.post("/api/student-pass/remove", async (req, res) => {
  try {
    const { userId, month } = req.body;
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "Student not found" });

    user.passes = (user.passes || []).filter((p) => p.month !== month);
    await user.save();
    res.json({ success: true, passes: user.passes });
  } catch (err) {
    res.status(500).json({ message: "Error removing student pass" });
  }
});

// Get pass history for a student
app.get("/api/student-pass/:userId", async (req, res) => {
  try {
    const user = await User.findById(req.params.userId);
    if (!user) return res.status(404).json({ message: "Student not found" });
    res.json(user.passes || []);
  } catch (err) {
    res.status(500).json({ message: "Error fetching pass history" });
  }
});

// Students in a teacher's classes who missed their last 3 classes
app.get("/api/teacher/:id/at-risk", async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ message: "Not found" });
    const classes = await Class.find({ teacher: req.params.id }).populate("students", "childName isActive checkInAcks").lean();
    const students = classes.flatMap((c) => c.students || []).filter((s) => s && s.isActive !== false);
    if (!students.length) return res.json([]);
    const { absenceStreaks, ackFor } = require("./attention");
    const streaks = await absenceStreaks(students.map((s) => s._id));
    const seen = new Set();
    // every student on a run of misses; `known` = this teacher marked "I'm aware" for this run
    res.json(students
      .filter((s) => streaks.has(String(s._id)) && !seen.has(String(s._id)) && seen.add(String(s._id)))
      .map((s) => {
        const st = streaks.get(String(s._id));
        const mine = ackFor(s, st, (a) => String(a.by) === String(req.params.id));
        return { studentId: s._id, childName: s.childName, ...st, known: !!mine, knownNote: mine?.note || "" };
      })
      .sort((a, b) => b.misses - a.misses));
  } catch (err) {
    console.error("At-risk error:", err);
    res.status(500).json({ message: "Error loading" });
  }
});

app.get("/api/teacher/:id/classes", async (req, res) => {
  try {
    const classes = await Class.find({ teacher: req.params.id }).populate(
      "students",
    );
    res.json(classes);
  } catch (err) {
    res.status(500).json({ message: "Error fetching classes" });
  }
});

app.get("/api/attendance/daily", async (req, res) => {
  try {
    const { classes, date, students } = req.query;
    if (!classes || !date)
      return res.json({ statusMap: {}, isScheduled: false });
    const classIds = classes.split(",");
    let attendanceQuery;
    if (students) {
      const studentIds = students.split(",");
      attendanceQuery = { date, $or: [{ classId: { $in: classIds } }, { studentId: { $in: studentIds } }] };
    } else {
      attendanceQuery = { date, classId: { $in: classIds } };
    }
    const records = await Attendance.find(attendanceQuery);
    const statusMap = {};
    records.forEach((r) => {
      if (r.studentId) statusMap[r.studentId.toString()] = r.status;
    });
    const dayName = new Date(date).toLocaleDateString("en-US", {
      weekday: "long",
    });
    const isScheduled = await Class.exists({
      _id: { $in: classIds },
      "schedule.day": dayName,
    });
    res.json({ statusMap, isScheduled: !!isScheduled });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/attendance/monthly", async (req, res) => {
  try {
    const { classes, month, students } = req.query;
    if (!classes || !month) return res.json([]);
    const classIds = classes.split(",");
    const dateFilter = { date: { $regex: `^${month}` } };
    let query;
    if (students) {
      const studentIds = students.split(",");
      query = { ...dateFilter, $or: [{ classId: { $in: classIds } }, { studentId: { $in: studentIds } }] };
    } else {
      query = { ...dateFilter, classId: { $in: classIds } };
    }
    const records = await Attendance.find(query);
    res.json(records);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/attendance", async (req, res) => {
  try {
    const { date, records } = req.body;
    if (!records || records.length === 0) return res.json({ success: true });
    const operations = records
      .map((rec) => {
        if (!rec.studentId || !rec.classId) return null;
        return {
          updateOne: {
            filter: {
              date: date,
              studentId: rec.studentId,
              classId: rec.classId,
            },
            update: { $set: { status: rec.status } },
            upsert: true,
          },
        };
      })
      .filter((op) => op !== null);
    // Who is newly marked Absent (not already Absent before this save)
    const absentIds = records.filter((r) => r.status === "Absent" && r.studentId && r.classId).map((r) => String(r.studentId));
    let newlyAbsent = [];
    if (absentIds.length) {
      const prev = await Attendance.find({ date, studentId: { $in: absentIds } }).select("studentId status").lean();
      const wasAbsent = new Set(prev.filter((p) => p.status === "Absent").map((p) => String(p.studentId)));
      newlyAbsent = absentIds.filter((id) => !wasAbsent.has(id));
    }
    if (operations.length > 0) await Attendance.bulkWrite(operations);
    res.json({ success: true });

    // Only for classes in the last two days (not when old registers are tidied up)
    const istToday = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const ageDays = (Date.parse(istToday) - Date.parse(String(date).slice(0, 10))) / 86400000;
    if (newlyAbsent.length && ageDays >= 0 && ageDays <= 2) {
      const when = ageDays === 0 ? "today" : ageDays === 1 ? "yesterday" : `on ${new Date(String(date).slice(0, 10)).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
      parentPush.later("Absent", async () => {
        const parents = await User.find({ _id: { $in: newlyAbsent }, role: "parent" }).select("childName pushSubscription notifyPrefs");
        return parentPush.pushToUsers(parents, (u) => ({
          title: `📋 ${u.childName || "Your child"} was marked absent`,
          body: `${u.childName || "Your child"} was marked absent ${when}. If this wasn't planned, please let us know.`,
          tag: `absent-${u._id}-${String(date).slice(0, 10)}`,
          url: `${parentPush.APP_URL}/#attendance`,
        }), { pref: "attendance" });
      });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===========================
//      PARENT / STUDENT ROUTES
// ===========================

// 1. GET STUDENT DETAILS
app.get("/api/student/:id/profile", async (req, res) => {
  try {
    const student = await User.findById(req.params.id);
    if (!student) return res.status(404).json({ message: "Student not found" });

    let classDetails = null;
    if (student.assignedClass) {
      classDetails = await Class.findById(student.assignedClass).populate(
        "teacher",
        "fullName",
      );
    }

    res.json({ student, classDetails });
  } catch (err) {
    res.status(500).json({ message: "Error fetching profile" });
  }
});

// 2. GET STUDENT FEEDBACK (Reports)
app.get("/api/feedback/student/:studentId", async (req, res) => {
  try {
    // This will now include the parentComment field if it was saved via the new POST route
    const feedback = await Feedback.find({ studentId: req.params.studentId })
      .populate("teacherId", "fullName")
      .sort({ createdAt: -1 });
    res.json(feedback);
  } catch (err) {
    res.status(500).json({ message: "Error fetching reports" });
  }
});

// 3. GET STUDENT ATTENDANCE (History)
app.get("/api/attendance/student/:studentId", async (req, res) => {
  try {
    const records = await Attendance.find({ studentId: req.params.studentId });
    res.json(records);
  } catch (err) {
    res.status(500).json({ message: "Error fetching attendance" });
  }
});

// 3b. GET CLASS ATTENDANCE (every record for a class — used by Class Attendance Analysis)
app.get("/api/attendance/class/:classId", async (req, res) => {
  try {
    const records = await Attendance.find({ classId: req.params.classId });
    res.json(records);
  } catch (err) {
    res.status(500).json({ message: "Error fetching attendance" });
  }
});

// ✨ 4. EDIT FEEDBACK (Update PDF or Text)
app.put("/api/feedback/:id", upload.single("report"), async (req, res) => {
  try {
    const { feedbackText, rating, month } = req.body;

    // Find the existing feedback
    const feedback = await Feedback.findById(req.params.id);
    if (!feedback)
      return res.status(404).json({ message: "Feedback not found" });

    // Update text fields
    if (feedbackText) feedback.feedbackText = feedbackText;
    if (rating) feedback.rating = rating;
    // ✨ Update month so the report moves to the correct month bucket
    if (month) feedback.month = month;

    // ✨ If a new file is uploaded, replace the old path
    if (req.file) {
      feedback.reportFile = req.file.path;
    }

    await feedback.save();
    res.json({ success: true, message: "Report updated successfully!" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error updating feedback" });
  }
});

// ✨ 5. DELETE FEEDBACK
app.delete("/api/feedback/:id", async (req, res) => {
  try {
    const feedback = await Feedback.findByIdAndDelete(req.params.id);
    if (!feedback)
      return res.status(404).json({ message: "Feedback not found" });
    res.json({ success: true, message: "Report deleted successfully!" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error deleting feedback" });
  }
});

// ===========================
//       ART GALLERY ROUTES 🎨
// ===========================

// 1. UPLOAD ARTWORK (Teacher/Admin)
app.post("/api/gallery/upload", upload.single("image"), async (req, res) => {
  try {
    const { studentId, teacherId, title, medium, dateCreated } = req.body;

    // Check if file was uploaded to Cloudinary
    if (!req.file) {
      return res.status(400).json({ message: "No image file uploaded" });
    }

    const newArtwork = new Artwork({
      studentId,
      teacherId,
      imageUrl: req.file.path, // Cloudinary URL
      title,
      medium,
      dateCreated,
    });

    await newArtwork.save();
    res.json({
      success: true,
      message: "Artwork uploaded successfully!",
      artwork: newArtwork,
    });
  } catch (err) {
    console.error("Gallery Upload Error:", err);
    res.status(500).json({ message: "Error uploading artwork" });
  }
});

// 1. GET ALL ARTWORK (For Admin Gallery "All" View)
app.get("/api/gallery", async (req, res) => {
  try {
    // .populate() grabs the 'childName' from the User table using the studentId
    const artwork = await Artwork.find()
      .populate("studentId", "childName fullName")
      .sort({ dateCreated: -1 }); // Newest first
    res.json(artwork);
  } catch (err) {
    res.status(500).json({ message: "Error fetching all gallery items" });
  }
});

// 2. GET ARTWORK FOR A SPECIFIC STUDENT (For Parents/Profile)
app.get("/api/gallery/student/:studentId", async (req, res) => {
  try {
    const artwork = await Artwork.find({
      studentId: req.params.studentId,
    })
      .populate("teacherId", "fullName") // parents see who taught it
      .sort({ dateCreated: -1 }); // Newest first
    res.json(artwork);
  } catch (err) {
    res.status(500).json({ message: "Error fetching gallery" });
  }
});

// 3. DELETE ARTWORK (Admin/Teacher)
app.delete("/api/gallery/:id", async (req, res) => {
  try {
    await Artwork.findByIdAndDelete(req.params.id);
    // Note: This deletes from DB. To delete from Cloudinary (Free Tier),
    // we usually just leave it or handle it separately to avoid complexity.
    res.json({ success: true, message: "Artwork deleted" });
  } catch (err) {
    res.status(500).json({ message: "Error deleting artwork" });
  }
});

// 4. BULK DELETE ARTWORKS (Admin/Teacher)
app.post("/api/gallery/bulk-delete", async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ message: "No artwork IDs provided" });
    }
    const result = await Artwork.deleteMany({ _id: { $in: ids } });
    res.json({ success: true, message: `${result.deletedCount} artworks deleted` });
  } catch (err) {
    res.status(500).json({ message: "Error deleting artworks" });
  }
});

// 5. UPDATE ARTWORK DATE — SINGLE (Admin/Teacher)
app.put("/api/gallery/:id/date", async (req, res) => {
  try {
    const { dateCreated } = req.body;
    if (!dateCreated) {
      return res.status(400).json({ message: "dateCreated is required" });
    }
    const updated = await Artwork.findByIdAndUpdate(
      req.params.id,
      { dateCreated },
      { new: true },
    );
    if (!updated) {
      return res.status(404).json({ message: "Artwork not found" });
    }
    res.json({ success: true, artwork: updated });
  } catch (err) {
    res.status(500).json({ message: "Error updating artwork date" });
  }
});

// 6. UPDATE ARTWORK DATE — BULK (Admin/Teacher)
app.post("/api/gallery/bulk-update-date", async (req, res) => {
  try {
    const { ids, dateCreated } = req.body;
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ message: "No artwork IDs provided" });
    }
    if (!dateCreated) {
      return res.status(400).json({ message: "dateCreated is required" });
    }
    const result = await Artwork.updateMany(
      { _id: { $in: ids } },
      { dateCreated },
    );
    res.json({
      success: true,
      message: `${result.modifiedCount} artworks updated`,
    });
  } catch (err) {
    res.status(500).json({ message: "Error updating artwork dates" });
  }
});

// ===========================
//     CERTIFICATION ROUTES 🏆
// ===========================

// 1. UPLOAD CERTIFICATION (Teacher/Admin)
app.post("/api/certifications/upload", upload.single("file"), async (req, res) => {
  try {
    const { studentId, teacherId, title, issuer, dateIssued } = req.body;

    if (!req.file) {
      return res.status(400).json({ message: "No file uploaded" });
    }

    const newCertification = new Certification({
      studentId,
      teacherId,
      fileUrl: req.file.path, // Cloudinary URL
      title,
      issuer,
      dateIssued,
    });

    await newCertification.save();
    res.json({
      success: true,
      message: "Certification uploaded successfully!",
      certification: newCertification,
    });

    parentPush.later("Certificate", async () => {
      const student = await User.findById(studentId).select("childName pushSubscription notifyPrefs role");
      if (!student || student.role !== "parent") return 0;
      return parentPush.pushToUsers([student], {
        title: `🏅 New certificate for ${student.childName || "your child"}`,
        body: title ? `"${title}" has been added. Tap to view and download it.` : "A new certificate has been added. Tap to view and download it.",
        tag: `cert-${newCertification._id}`,
        url: `${parentPush.APP_URL}/#certifications`,
      }, { pref: "certificates" });
    });
  } catch (err) {
    console.error("Certification Upload Error:", err);
    res.status(500).json({ message: "Error uploading certification" });
  }
});

// 2. GET ALL CERTIFICATIONS (Admin)
app.get("/api/certifications", async (req, res) => {
  try {
    const certifications = await Certification.find()
      .populate("studentId", "childName fullName")
      .sort({ dateIssued: -1 });
    res.json(certifications);
  } catch (err) {
    res.status(500).json({ message: "Error fetching certifications" });
  }
});

// 3. GET CERTIFICATIONS FOR A SPECIFIC STUDENT (For Parents)
app.get("/api/certifications/student/:studentId", async (req, res) => {
  try {
    const certifications = await Certification.find({
      studentId: req.params.studentId,
    }).sort({ dateIssued: -1 });
    res.json(certifications);
  } catch (err) {
    res.status(500).json({ message: "Error fetching certifications" });
  }
});

// 4. GET CERTIFICATIONS UPLOADED BY A TEACHER (Sent History)
app.get("/api/certifications/teacher/:teacherId", async (req, res) => {
  try {
    const certifications = await Certification.find({
      teacherId: req.params.teacherId,
    })
      .populate("studentId", "childName fullName")
      .sort({ createdAt: -1 });
    res.json(certifications);
  } catch (err) {
    res.status(500).json({ message: "Error fetching certifications" });
  }
});

// 5. DELETE CERTIFICATION (Admin/Teacher)
app.delete("/api/certifications/:id", async (req, res) => {
  try {
    await Certification.findByIdAndDelete(req.params.id);
    // Note: This deletes from DB only; the Cloudinary asset is left in place
    // (same tradeoff as artwork deletion).
    res.json({ success: true, message: "Certification deleted" });
  } catch (err) {
    res.status(500).json({ message: "Error deleting certification" });
  }
});

// ✨ BATCH NOTIFICATION (EMAIL + PUSH)
app.post("/api/notifications/batch-alert", async (req, res) => {
  const { studentId, count } = req.body;

  try {
    const student = await User.findById(studentId);

    // 1. Send Email (Your existing logic)
    const recipientEmail = student.parentEmail || student.email;
    if (recipientEmail) {
      // ... (Keep your existing transporter.sendMail logic here) ...
      // I'm skipping the full email code to save space, but KEEP IT!
      const mailOptions = {
        from: `"Venky Art Academy" <${process.env.GMAIL_USER}>`,
        to: recipientEmail,
        subject: `🎨 Monthly Art Update: ${count} New Artworks!`,
        html: `<p>Check out the ${count} new artworks in the gallery!</p>`,
      };
      transporter
        .sendMail(mailOptions)
        .catch((err) => console.log("Email failed:", err));
    }

    // 2. ✨ SEND PUSH NOTIFICATION (New Logic)
    if (student.pushSubscription && parentPush.wants(student, "artwork")) {
      const payload = JSON.stringify({
        title: `🎨 New Artworks Added!`,
        body: `${student.childName} just has ${count} new photos in the gallery. Tap to view!`,
        url: "https://art-portal.netlify.app/#gallery", // Link to open
      });

      try {
        await webpush.sendNotification(student.pushSubscription, payload);
        console.log("✅ Push Notification Sent!");
      } catch (error) {
        console.error("❌ Push Failed:", error);
      }
    }

    res.json({ message: "Notifications sent!" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server Error" });
  }
});

// NOTIFICATION SETTINGS (Parent) — which kinds of push the parent wants
app.put("/api/users/:id/notify-prefs", async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ message: "User not found" });
    const incoming = req.body?.prefs || {};
    const $set = {};
    parentPush.PREF_KEYS.forEach((k) => { if (typeof incoming[k] === "boolean") $set[`notifyPrefs.${k}`] = incoming[k]; });
    if (!Object.keys($set).length) return res.status(400).json({ message: "Nothing to update" });
    const user = await User.findByIdAndUpdate(req.params.id, { $set }, { new: true }).select("notifyPrefs");
    if (!user) return res.status(404).json({ message: "User not found" });
    res.json({ notifyPrefs: user.notifyPrefs });
  } catch (err) {
    res.status(500).json({ message: "Error saving notification settings" });
  }
});

// Parent self-service: referrals, contact details, forgot password, absence
// notices, report conversations, payment proof, siblings
app.use("/api", require("./parentSelf")(upload));
// Class notes & homework (teacher → parents)
app.use("/api", require("./classNotes"));
// "I'm aware" on the missed-classes check-in lists
app.use("/api", require("./checkins"));
// Attendance progress per class (Teacher home, Admin overview): server/classAttendance.js
app.use("/api", require("./classAttendance").router);
// Admin Insights: students, fees, attendance by class and teacher (server/insights.js)
app.use("/api", require("./insights").router);
// Report Maker: artwork photos for the report PDF (server/reportImage.js)
app.use("/api", require("./reportImage").router);
// Admin › Academic Resources: folders of links, notes and files (server/resources.js)
app.use("/api/resources", require("./resources"));

// Admin home: what needs attention today (proofs, resets, overdue fees,
// students missing classes, classes without attendance, absence notices)
app.get("/api/admin/attention", async (req, res) => {
  try {
    res.json(await require("./attention").computeAttention());
  } catch (err) {
    console.error("Attention error:", err);
    res.status(500).json({ message: "Error loading" });
  }
});

// ✨ SAVE SUBSCRIPTION
app.post("/api/notifications/subscribe", async (req, res) => {
  const { userId, subscription } = req.body;
  try {
    await User.findByIdAndUpdate(userId, { pushSubscription: subscription });
    res.status(201).json({});
  } catch (err) {
    res.status(500).json({ error: "Could not save subscription" });
  }
});

// ===========================
//   POSTERS: SPOTLIGHT, GREETINGS & ANNOUNCEMENTS 🌟
// ===========================

// Push notification text for each poster type.
const spotlightPushText = (sp) => {
  const message = (sp.description || "").replace(/\s+/g, " ").trim();
  const short = message.length > 120 ? `${message.slice(0, 117)}…` : message;
  if (sp.category === "festival_greeting") {
    return { title: `🎉 ${sp.achievementTitle}`, body: short || "Warm wishes from Thevenkyart Art Academy" };
  }
  if (sp.category === "announcement") {
    return { title: `📢 Announcement: ${sp.achievementTitle}`, body: short || "Tap to read the full announcement" };
  }
  return { title: `🌟 Artist Spotlight: ${sp.studentName}`, body: sp.achievementTitle };
};

// 1. LIST POSTERS (newest first) — used by the Admin history tab and by the
//    notification bell on every dashboard.
app.get("/api/spotlights", async (req, res) => {
  try {
    const spotlights = await Spotlight.find().sort({ publishedAt: -1 });
    res.json(spotlights);
  } catch (err) {
    res.status(500).json({ message: "Error fetching spotlights" });
  }
});

// 2. PUBLISH POSTER (Admin) — saves the poster to Cloudinary, then sends a push
//    notification to every active user (all roles) with a saved device.
app.post("/api/spotlights", upload.single("poster"), async (req, res) => {
  try {
    const { studentName, studentId, achievementTitle, description, publishedBy } = req.body;
    const category = Spotlight.CATEGORIES.includes(req.body.category) ? req.body.category : "artist_spotlight";
    if (!req.file) return res.status(400).json({ message: "Poster image is required" });
    if (!achievementTitle?.trim()) return res.status(400).json({ message: "Title is required" });
    if (category === "artist_spotlight" && (!studentName?.trim() || !description?.trim())) {
      return res.status(400).json({ message: "Student name and description are required" });
    }
    if (category === "announcement" && !description?.trim()) {
      return res.status(400).json({ message: "Announcement message is required" });
    }

    const spotlight = new Spotlight({
      category,
      studentName: category === "artist_spotlight" ? studentName : "",
      studentId: category === "artist_spotlight" && mongoose.Types.ObjectId.isValid(studentId) ? studentId : null,
      achievementTitle,
      description: description || "",
      posterUrl: req.file.path, // Cloudinary URL
      publishedBy: publishedBy || "",
    });
    await spotlight.save();

    const allRecipients = await User.find({
      pushSubscription: { $ne: null },
      isActive: { $ne: false },
    }).select("pushSubscription notifyPrefs childName");
    // The spotlighted child's family always hears about it; others can turn posters off
    const featuredId = spotlight.studentId ? String(spotlight.studentId) : null;
    const recipients = allRecipients.filter((u) => String(u._id) === featuredId || parentPush.wants(u, "posters"));

    const { title, body } = spotlightPushText(spotlight);
    const basePayload = {
      title,
      body,
      image: spotlight.posterUrl, // shown as a large picture on Android
      tag: `spotlight-${spotlight._id}`,
      spotlightId: spotlight._id.toString(),
      url: `https://art-portal.netlify.app/?spotlight=${spotlight._id}`,
    };
    const payload = JSON.stringify(basePayload);
    const payloadFor = (u) => (String(u._id) === featuredId
      ? JSON.stringify({ ...basePayload, title: `🌟 ${u.childName || spotlight.studentName} is in the Artist Spotlight!`, body: `${spotlight.achievementTitle} — tap to see the poster and share it.` })
      : payload);

    // urgency "high" asks the push service to wake the phone right away
    const results = await Promise.allSettled(
      recipients.map((u) => webpush.sendNotification(u.pushSubscription, payloadFor(u), { urgency: "high", TTL: 86400 })),
    );
    let sent = 0;
    const expiredIds = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") sent++;
      else if (r.reason?.statusCode === 404 || r.reason?.statusCode === 410) {
        expiredIds.push(recipients[i]._id);
      } else {
        console.error("Spotlight push failed:", r.reason?.statusCode, r.reason?.body || r.reason?.message);
      }
    });
    if (expiredIds.length > 0) {
      await User.updateMany({ _id: { $in: expiredIds } }, { $set: { pushSubscription: null } });
    }

    spotlight.pushSentCount = sent;
    await spotlight.save();

    res.json({ success: true, spotlight, pushSent: sent });
  } catch (err) {
    console.error("Spotlight Publish Error:", err);
    res.status(500).json({ message: "Error publishing spotlight" });
  }
});

// 3. REACT TO A POSTER (Parent/Teacher) — one reaction per user. Sending the
//    same emoji again, or an empty one, removes it; a different emoji replaces it.
app.post("/api/spotlights/:id/react", async (req, res) => {
  try {
    const { userId, emoji } = req.body;
    if (emoji && !Spotlight.REACTIONS.includes(emoji)) {
      return res.status(400).json({ message: "Unsupported reaction" });
    }
    const user = await User.findById(userId).select("role fullName childName username");
    if (!user) return res.status(404).json({ message: "User not found" });
    if (user.role !== "parent" && user.role !== "teacher") {
      return res.status(403).json({ message: "Only parents and teachers can react" });
    }

    const spotlight = await Spotlight.findById(req.params.id);
    if (!spotlight) return res.status(404).json({ message: "Spotlight not found" });

    const existing = spotlight.reactions.find((r) => r.userId.toString() === user._id.toString());
    const removing = !emoji || (existing && existing.emoji === emoji);
    spotlight.reactions = spotlight.reactions.filter((r) => r.userId.toString() !== user._id.toString());
    if (!removing) {
      spotlight.reactions.push({
        userId: user._id,
        name: user.role === "parent" ? (user.childName ? `${user.childName}'s parent` : user.fullName || user.username) : user.fullName || user.username,
        role: user.role,
        emoji,
      });
    }
    await spotlight.save();
    res.json({ success: true, reactions: spotlight.reactions });
  } catch (err) {
    res.status(500).json({ message: "Error saving reaction" });
  }
});

// 4. DELETE POSTER (Admin) — removes the DB record only; the Cloudinary
//    poster is left in place (same tradeoff as artwork deletion).
app.delete("/api/spotlights/:id", async (req, res) => {
  try {
    const deleted = await Spotlight.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ message: "Spotlight not found" });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: "Error deleting spotlight" });
  }
});

// ===========================
//        EXPENSES
// ===========================

app.get("/api/expenses", async (req, res) => {
  try {
    const expenses = await Expense.find().sort({ date: -1 });
    res.json(expenses);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/expenses", async (req, res) => {
  try {
    const expense = new Expense(req.body);
    await expense.save();
    res.json(expense);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/expenses/:id", async (req, res) => {
  try {
    const expense = await Expense.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json(expense);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/expenses/:id", async (req, res) => {
  try {
    await Expense.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/ping", (req, res) => {
  res.status(200).send("Pong! Server is awake 🤖");
});

// Start the Cron Job
startScheduler();

// 2️⃣ SELF-PING (The "Caffeine")
// Keeps the server busy so Render thinks it's active.
// We ping the /ping route, NOT the home page, to save resources.
const PING_URL = "https://art-portal-7n6r.onrender.com/ping";

function keepAlive() {
  const https = require("https");
  https
    .get(PING_URL, (res) => {
      console.log(`⚡️ Keep-Alive Ping: Status ${res.statusCode}`);
    })
    .on("error", (e) => {
      console.error(`⚡️ Keep-Alive Error: ${e.message}`);
    });
}

// Ping every 10 minutes
setInterval(keepAlive, 600000);

// Run once immediately on start
keepAlive();

// Start Server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`✅ Server running on port ${PORT}`));
