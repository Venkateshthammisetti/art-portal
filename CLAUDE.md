# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

### Frontend (client/)
```bash
cd client && npm start        # Dev server on port 3000
cd client && npm run build    # Production build (outputs to client/build/)
cd client && npm test         # Jest in interactive watch mode
```

### Backend (server/)
```bash
cd server && node index.js         # Start server (port 5000 by default)
cd server && npx nodemon index.js  # Dev with auto-restart
```

### Tests
```bash
cd server && npm test                          # server tests (node:test), no database needed
cd client && npm run build && cd ../e2e && npm install && npm test   # browser smoke test
```
- `server/tests/*.test.js` run route modules and the scheduler against an in-memory stand-in for MongoDB ([server/tests/helpers/memdb.js](server/tests/helpers/memdb.js)); web-push is stubbed and sent messages are captured (`t.pushes()`). [server/tests/helpers/school.js](server/tests/helpers/school.js) builds a small academy dated relative to today. Routes defined inline in `index.js` aren't covered (requiring it connects to Mongo); new features should live in their own router module so they can be tested. `fees.test.js` also checks that `server/fees.js` and `client/src/utils/fees.js` agree.
- `e2e/smoke.js` serves `client/build`, logs in as admin/teacher/parent/CRM with made-up data (every API call is answered locally), clicks every menu item and fails on any JavaScript error.
- GitHub Actions ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs both on every PR and push to main. The client uses `npm install`, not `npm ci`, because `client/package-lock.json` is out of step.

There are no lint scripts. The root `package.json` has no scripts.

## Architecture

A full-stack art academy management portal:
- **Frontend:** React 19 (Create React App) at `client/`
- **Backend:** Express 5 REST API at `server/`
- **Database:** MongoDB Atlas via Mongoose
- **File Storage:** Cloudinary (images + PDF reports)
- **Deployment:** Frontend on Netlify, backend on Render, DB on MongoDB Atlas

### Frontend Structure

[client/src/App.js](client/src/App.js) handles authentication state and routes to one of three role-based dashboards in [client/src/components/](client/src/components/):

| Component | Approx. lines | Role |
|---|---|---|
| `AdminDashboard.js` | ~5800 | Manage users, classes, attendance, fees, gallery |
| `TeacherDashboard.js` | ~2900 | Mark attendance, upload artwork, submit feedback |
| `ParentDashboard.js` | ~2200 | View schedule, reports, attendance, fees, gallery |
| `Login.js` | — | Login form |
| `SplashScreen.js` | — | Onboarding |

Each dashboard is one large component with tabbed navigation, using React Hooks (`useState`, `useEffect`, `useRef`, `useCallback`) for all state. No global state library (Redux etc.) is used. Session state is persisted in `localStorage` under the `user` key.

`App.js` includes a safety check that auto-logs-out if `user._id` or `user.role` is missing — this guards against corrupted localStorage state.

### Backend Structure

[server/index.js](server/index.js) is a monolithic Express server (~800 lines) containing all ~40 route definitions plus Cloudinary, Multer, web-push, and Nodemailer configuration. There is no route splitting into separate files.

[server/scheduler.js](server/scheduler.js) registers two `node-cron` jobs:
- **Fee reminders** — fires daily at 10:00 AM, but only sends notifications on days `1, 5, 10, 15, 20, 25, 30` of each month (skips students with a pass for the current month or who have already paid).
- **Teacher month-end reminders** — fires daily at 9:00 AM, but only sends on the last day, 1 day before, and 3 days before month-end.

**Models** in [server/models/](server/models/): `User`, `Class`, `Attendance`, `Feedback`, `Artwork`.

**Admissions CRM** (role `crm`, created by Admin › Register User): [server/leads.js](server/leads.js) is an Express router mounted at `/api/leads` (model [server/models/Lead.js](server/models/Lead.js)). Leads move `new → contacted → demo_scheduled → demo_done → converted` (or `lost`); every change is appended to `lead.activities`, and routine follow-ups are created automatically (first call on create, confirm the day before a demo, two post-demo follow-ups, reschedule after a no-show). `POST /api/leads/:id/convert` creates the parent `User` (next `TVA` admission number, optional class with two-way `Class.students` sync). The scheduler pushes a 9 AM IST summary to CRM users. Frontend: [client/src/components/CRMDashboard.js](client/src/components/CRMDashboard.js), lazy-loaded in `App.js`.

The CRM **Clients** tab ([client/src/components/CRMClients.js](client/src/components/CRMClients.js)) lists enrolled parents (`/api/users`, role `parent`) with All / Active / Pass / Inactive filters (mutually exclusive: inactive > pass this month > active) plus a "Needs follow-up" filter (inactive or pass, no logged contact in the last 7 days; `FOLLOWUP_DAYS`), a location filter (`location`, falling back to `city`, same as Admin), list/grid views, and per-client details. "Referrals made" is derived on the client: `User.referredBy` is free text, matched ignoring case/punctuation against a family's usernames and admission IDs, then against parent/child names only when the name belongs to exactly one family (siblings are grouped by parent phone). Call / WhatsApp follow-ups use editable message templates and are logged to `User.crmContacts` via `POST /api/leads/clients/:id/contact`.

**Pay by UPI (parent Fees):** [client/src/components/UpiPay.js](client/src/components/UpiPay.js) shows the due months (all ticked), and on phones a `upi://pay` link with the amount and a note ("Aarav fee Oct, Nov 26") opens the parent's UPI app; on computers it opens the QR popup. "I've paid" opens Send payment proof with the same months ticked and the note "Paid by UPI". The UPI ID and payee name live only in [client/src/utils/upi.js](client/src/utils/upi.js); `client/src/components/upi-qr.png` is the matching QR (regenerate it if the ID changes).

**Parent self-service** ([server/parentSelf.js](server/parentSelf.js), mounted at `/api`): referral count (`GET /api/parent/:id/referrals`, same matching as the CRM), contact edits (phone/email/location only), forgot-password requests (push to admins; passwords are never sent), absence notices (`User.absenceNotices`, shown to the teacher as "Parent informed"), report conversations (`Feedback.messages`, parent ↔ teacher, the sender must be that report's parent or teacher), payment proof uploads (`User.paymentProofs`, shown in Admin's Fee Tracker; due months are listed first, "Add another month" allows any earlier month or next month, and the amount is pre-filled but editable), and siblings (`GET /api/parent/:id/family`, children sharing the parent phone's last 10 digits). Frontend pieces live in [client/src/components/ParentSelf.js](client/src/components/ParentSelf.js), [ParentProgress.js](client/src/components/ParentProgress.js) and [ParentExtras.js](client/src/components/ParentExtras.js).

**Install the app (parents):** [client/src/utils/installPrompt.js](client/src/utils/installPrompt.js) (imported first in `src/index.js`) keeps Chrome's `beforeinstallprompt` event; [client/src/components/InstallApp.js](client/src/components/InstallApp.js) shows a card at the top of parent Home: Android/desktop Chrome get an Install button (the browser's own prompt), iPhone/iPad get Add to Home Screen steps (needed there for notifications; an extra "open in Safari" step in Instagram/Facebook browsers). "Not now" hides it for 14 days (`localStorage.installPromptSnoozedAt`); More › Install the app stays until it is installed (standalone display mode).

**Admin & Teacher quick wins:** Edit Details (`EditUserModal` in AdminDashboard.js) has the same fields as Register User for each role, including username (`PUT /api/users/:id` refuses an empty or already-taken username), first/last name (saved joined as `childName`), gender, admission ID, student phone/email (`User.studentPhone`/`studentEmail`), short bio, parent designation and education; Age is worked out from the date of birth. Admin can set a new password in Edit Details (sent only when typed), review parent payment proofs (`GET /api/admin/payment-proofs`, `PUT /api/admin/payment-proofs/:userId/:proofId` approve/reject; `User.paymentProofs[].status`), step through fee reminders, and export CSV (`client/src/utils/csv.js`). `client/src/utils/notify.js` + `ToastHost` replace `alert()`. Teachers get a student profile sheet, working per-slot class links (`PUT /api/classes/:id` with the full `schedule`), a Join button, a parent-messages inbox with unread tracking (`GET /api/feedback/teacher/:id/threads`, `PUT /api/feedback/:id/read`, `Feedback.teacherReadAt`), `#feedback/<reportId>` deep links, and per-photo upload retry. Teachers deliberately do not see parent phone numbers in their lists; the report Share button looks up one number at tap time (`GET /api/feedback/:id/whatsapp?userId=`, only for the report's teacher or an admin) and loads the PDF, then `ReportShareSheet` (TeacherExtras.js) takes two taps: open that parent's WhatsApp chat with the message (like Admin's fee reminder; wa.me can't carry a file), then send the real PDF through the share sheet (download on computers), where that chat is now at the top. It falls back to the share sheet / any-chat link when no usable number is on file.

**Needs attention / class notes / speed:** [server/attention.js](server/attention.js) computes the Admin home "Needs attention today" list (`GET /api/admin/attention`: pending payment proofs, open resets, fees overdue 30+ days, students who missed their last 3 classes, classes with no attendance after they ended, today's absence notices) and the 9:05 AM IST admin push; [server/fees.js](server/fees.js) is the server copy of `client/src/utils/fees.js` (keep them in step). Teachers post one class note per class per day ([server/classNotes.js](server/classNotes.js), model `ClassNote`, pushes parents unless `notifyPrefs.classNotes` is off); teachers also get a push 15 min before class and `GET /api/teacher/:id/at-risk`. `GET /api/users` accepts `?role=` and never returns `password` or `pushSubscription` (it returns `hasPush`); Admin tabs share it through `client/src/utils/usersCache.js` (60 s, cleared by any write). The service worker ([client/public/sw.js](client/public/sw.js), registered in `src/index.js` in production) keeps the app, the parent's own read-only data and artwork images for offline use; logout clears the saved data.

**Teacher monthly attendance %:** Attendance › Monthly Sheet shows Present / Absent / Missed and each student's % (Present ÷ classes marked; unmarked days left out; under 75% flagged), a summary bar (class average, who is below 75%) and Export CSV with every day's mark ([client/src/components/TeacherAttendanceSummary.js](client/src/components/TeacherAttendanceSummary.js)). It uses the existing `GET /api/attendance/monthly`; the CSV has no phone numbers.

**Class progress card:** [server/classAttendance.js](server/classAttendance.js) (`GET /api/attendance/class-summary?month=YYYY-MM&teacherId=`) returns, per class for the month, classes held (days attendance was marked), target (the most common "Classes / Month" — `User.monthlyClassesTarget` — among the class's active students, 8 by default) and balance (target − held, never below 0), most left to do first, plus totals and the teachers list. Each class also has `studentList` (names only, no contact details): each active student's attended / absent / missed, own target and balance (target − attended). [client/src/components/ClassAttendanceCard.js](client/src/components/ClassAttendanceCard.js) shows a held/target bar and Held · Target · Balance per class with month arrows, and an arrow on each class that opens its students' attendance: on Teacher Home for the teacher's own classes, and at the bottom of Admin Overview for all classes with an assigned-teacher filter.

**Report Maker is one page:** the report preview is always an A4 page (210 mm, two columns), shown scaled to fit the screen on phones too, with a note when it is longer than one page. [client/src/utils/onePagePdf.js](client/src/utils/onePagePdf.js) captures it with the desktop layout (`windowWidth: 1280`) and, if html2pdf made more than one page, replaces them with a single A4 page holding the whole report shrunk to fit. Download and Save & Send both use it. It renders at the window's own width (at least 1280 px; a fixed width shifted the page on wide screens), and the frame's gold line is a `::before` border (html2canvas paints inset box-shadows as solid blocks). Artwork photos are fetched fresh (`cache: "reload"`) and inlined as data URLs before capture, because the preview's cached copy may lack CORS headers and html2canvas would leave empty boxes; if the browser can't read a photo at all, it comes through `GET /api/report-image?url=` ([server/reportImage.js](server/reportImage.js), Cloudinary image URLs only, ≤10 MB). Portfolio photos use `object-fit: contain` on a paper-coloured tile (whole artwork, portrait or landscape); because html2canvas ignores object-fit, each photo is redrawn at its box's exact size before capture (`fitImagesToBoxes`) and put back afterwards.

**Check-ins & report month:** "I'm aware" on a missed-classes item (Teacher "Needs a check-in", Admin "Missed last 3 classes") is stored in `User.checkInAcks` (`POST/DELETE /api/checkins/:studentId`, [server/checkins.js](server/checkins.js)) with the run's `streakStart`, so it hides that run only; the student shows again after attending and missing 3 in a row again. Teacher marks are per teacher, admin marks are shared by admins, and the teacher's note shows on the Admin card. Monthly reports are written for the previous month (October's report in November): Teacher report screens default to `reportMonthKey()` (last month, never a saved draft's month), the due list counts only students active that month, and teachers get a reminder push at 9:15 AM IST on the 1st, 3rd and 5th; the month-end reminder is about artwork only.

**Insights (Admin):** [server/insights.js](server/insights.js) (`GET /api/admin/insights?month=YYYY-MM&months=6`) and [client/src/components/AdminInsights.js](client/src/components/AdminInsights.js) (sidebar "Insights", More › Reports on phones). Per month: active students (started by then and not inactive), joined (joining date, as Revenue's New Joins), left (`inactiveHistory.inactiveFrom`), came back, fees expected vs collected for that fee month (Fee Tracker rules: passes and inactive months left out), attendance % (Present ÷ all marked). For the chosen month: attendance by class (lowest first, under 75% flagged) and per-teacher classes, students, sessions, attendance and reports written for that month. Each table exports CSV. Rupee detail stays on Revenue Analytics.

**Academic Resources** (Admin sidebar): [server/resources.js](server/resources.js) is a router at `/api/resources` (model [server/models/ResourceFolder.js](server/models/ResourceFolder.js), items embedded in the folder: `link | note | image | file`). Links get a best-effort page title fetched server-side; uploads (≤10 MB) go to Cloudinary folder `art-academy-resources` — images/PDFs/video as `auto`, everything else as `raw` with the extension kept in the public id. Deleting an item leaves the Cloudinary asset, like artwork. Frontend: [client/src/components/AdminResources.js](client/src/components/AdminResources.js) (paste/type/upload/drop/paste-image into a folder; pinned items show at the top for one-tap Copy / WhatsApp).

### Key Data Relationships

- A `Class` has one `teacher` (User ref) and many `students` (User refs); also stores its own `schedule[]` of `{day, time, link}` slots.
- `User.assignedClass` (Class ref) is the source-of-truth pointer for student-to-class mapping. The `Class.students[]` array is kept in sync but should be treated as a denormalized cache.
- `POST /api/classes/:id/assign` ([server/index.js:241](server/index.js#L241)) reconciles assignments by reading `User.assignedClass` first, removing students no longer in the new selection, pulling moved students out of their previous class's `students[]`, then updating both sides. When editing, preserve this two-way sync.
- `Attendance` has a unique compound index on `[date, studentId, classId]` to prevent duplicate records. Writes use `bulkWrite` with `upsert: true`.
- `User.payments[]` holds fee history with `{month: "YYYY-MM", status, amount, paidDate}`. Setting status to `Pending` deletes the entry rather than updating it ([server/index.js:387](server/index.js#L387)).
- `User.passes[]` records months where the fee is waived. Marking a pass also removes any existing payment record for that month ([server/index.js:412](server/index.js#L412)). The fee-reminder cron skips students with a pass for the current month.
- Fee-history calculations in dashboards start from `User.registeredDate` forward, not from `joiningDate`.

### Backend ↔ Frontend wiring

- Production backend: `https://art-portal-7n6r.onrender.com`
- This URL is **hardcoded inline at every `axios` / `fetch` call site** across the dashboards — there is no shared constant. When changing the backend URL, search-and-replace across all four files in [client/src/](client/src/) (`App.js` plus the three dashboards).
- The server pings `/ping` on itself every 10 minutes to prevent Render free-tier cold starts ([server/index.js:783](server/index.js#L783)).

### File Uploads

- Artwork images and PDF feedback reports upload directly to Cloudinary via Multer + `multer-storage-cloudinary` (folder `art-academy-reports`, `resource_type: "auto"` so PDFs and images are both accepted).
- The frontend compresses images client-side to ≤0.3 MB with `browser-image-compression` before upload.
- `Artwork.imageUrl` and `Feedback.reportFile` store the Cloudinary URL returned in `req.file.path`.
- Deleting an `Artwork` row only removes the DB record; the Cloudinary asset is intentionally left in place ([server/index.js:692](server/index.js#L692)).

### Push Notifications

- Web Push API with VAPID keys from `server/.env`.
- Subscriptions saved to `User.pushSubscription`; the service worker is [client/public/sw.js](client/public/sw.js).
- Triggered on artwork upload (`/api/notifications/batch-alert`) and by the two cron jobs above.
- Cron jobs handle expired subscriptions: on `statusCode` 404 or 410 they null out `User.pushSubscription`.
- Parent pushes go through [server/parentPush.js](server/parentPush.js) (`pushToUsers`, honours `User.notifyPrefs`; missing = on): report ready (`POST /api/feedback`), certificate issued, newly marked Absent (only for the last 2 days), class timetable/link changed (`PUT /api/classes/:id`), and a reminder 30 min before each class (scheduler, every minute, IST). Parents choose types in Notifications (`PUT /api/users/:id/notify-prefs`); fee reminders and birthday wishes are always sent. Fee reminders go only to active parents.

**Access check (watch only):** [server/authWatch.js](server/authWatch.js) is step 1 of protecting the API. `/api/login` (and `/api/parent/:id/family` for siblings) return a signed `authToken` (HMAC, 30 days, `AUTH_SECRET`, falling back to `CHATBOT_SECRET`; the chatbot's `chatToken` is accepted too). `client/src/utils/authHeader.js` sends it as `Authorization: Bearer` on every axios call to the API (unless a call sets its own). Passes are renewed while in use: when a genuine pass is a chatbot pass, has under 15 days left, or expired less than 60 days ago, the response carries a fresh one in `X-Auth-Token` (exposed through `cors({ exposedHeaders })`), and `authHeader.js` saves it into the stored user (only if it is for the same account). The middleware judges each finished request against `RULES` (`"public"`, `"any"`, a role list, or `{ roles, self: ":param" }` where a parent may also open a sibling's data) (`HEAD` is judged as `GET`; `/ping` keep-awake calls are not counted) and only **counts** would-be refusals per IST day — `no-token`, `bad-token` (not genuine), `expired-token` (expired over 60 days ago), `wrong-role`, `not-own`, `no-rule` — (`AuthWatch` model, flushed once a minute, kept 35 days). **Nothing is blocked.** Admin sees them in the "Security check" card on the home screen (`GET /api/admin/auth-watch?days=`). Every new route needs a `RULES` entry: `server/tests/auth-watch.test.js` fails otherwise (it finds every `app.get/post/…` and every `app.use("/api…", require("./file"))` router in `index.js` automatically).

## Environment Variables

Backend requires `server/.env`:
```
MONGO_URI=
GMAIL_USER=
GMAIL_PASS=
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
CHATBOT_SECRET=      # signs chatbot tokens (server/chatbot.js)
AUTH_SECRET=         # signs login passes (server/authWatch.js); falls back to CHATBOT_SECRET
ANTHROPIC_API_KEY=   # Claude API key for the chatbot (console.anthropic.com)
ANTHROPIC_MODEL=     # optional, defaults to claude-haiku-5-5
ANTHROPIC_EFFORT=    # optional: low | medium (default) | high
```

If `MONGO_URI` is missing, the server falls back to `mongodb://localhost:27017/art_academy`.

## Known Limitations

- Passwords are stored as plaintext — no hashing.
- No authentication is enforced on API routes — all endpoints are publicly accessible. The watch-only check (server/authWatch.js) records what the planned rules would refuse.
- Cloudinary credentials are hardcoded in [server/index.js](server/index.js) rather than read from `.env`.
