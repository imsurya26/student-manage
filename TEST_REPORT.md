# Student Management System (SIS) — Test & Verification Report

**Date:** 2026-12-30
**Repository:** [imsurya26/AGH-internship-project](https://github.com/imsurya26/AGH-internship-project) (`main`)
**Architecture:** Separated `frontend/` (React 19, Vite 8, Recharts 3) + `backend/` (Express 5, Node `v24.13.1`, Groq `openai/gpt-oss-120b`, Transformers.js `Xenova/paraphrase-multilingual-MiniLM-L12-v2`, Tesseract.js OCR) + Supabase PostgreSQL 17 (`27` public tables, `pgvector` `0.8.2`, Auth/RLS, private Storage bucket `student-documents`).

> **Security Note:** Zero API keys, JWTs, passwords, `.env` contents, or private user emails appear in this report.

## 1. Restructuring, Cleanup & Security Audit

- **Frontend / Backend Separation:** Relocated frontend sources, config, manifests, lockfile, `.env*`, and `node_modules/` into standalone `frontend/`; kept `backend/` independently runnable with its own manifest, lockfile, `.env*`, and scripts; added optional root convenience `package.json`.
- **Backup & Cleanup:** Created recoverable backup outside the repo prior to restructuring. Removed obsolete prior ZIP archives, old root `dist/`, and 5 superseded `2026-12-29` screenshots in `docs/screenshots/`.
- **Supabase Live Migration (`urxhrcduzblhscgttmbz`, `ap-south-1`):** Applied `supabase/migrations/20261230_expand_sis_schema.sql` (23 new tables + RLS + `is_faculty()`/`is_staff()` + private `student-documents` bucket `10 MB` cap) and repeatable `supabase/seed.sql`. Preserved all `10` legacy student rows (IDs `1..10`) alongside `6` synthetic students (`16` total).
- **Supabase Security Advisor:** Expected pattern only — `public.is_admin()`, `public.is_faculty()`, and `public.is_staff()` executable by `authenticated` for RLS policies (zero `anon` access), plus pre-existing Free Auth leaked-password protection warning.
- **Dependency Audit (`npm audit --omit=dev`):**
  - `frontend/`: **`0` vulnerabilities**
  - `backend/`: **`1 high` (`xlsx@0.18.5`)** — GHSA-4r6h-8v6p-xvw6 & GHSA-5pgg-2g8v-p4x9 (no fix published on npm; mitigated via `cellFormula: false`, `5,000`-row cap, `20 MB` upload cap, auth, and rate limiting).
- **Database State After QA:** `students: 16`, `profiles: 3` (pre-existing only — zero leftover QA accounts), `departments: 3`, `courses: 3`, `subjects: 5`, `faculty: 4`, `attendance_sessions: 6`, `attendance_records: 18`, `assessments: 3`, `marks: 9`, `assignments: 3`, `timetable_entries: 8`, `academic_events: 4`, `announcements: 3`, `fee_records: 5`, `payment_records: 3`, `student_documents: 0`, `storage.objects (student-documents): 0`.

## 2. Unit Tests, Lint & Production Build

| Check | Result | Details |
|---|---|---|
| `backend/` `npm test` (`node --test`) | **PASS (6 / 6)** | CSV formula neutralization, CRLF CSV formatting, attendance Late/Excused rules, grade/GPA math (incl. missing subjects), decimal money rounding, strict positive ID parsing (`575 ms`). |
| `backend/` syntax check (`node -c`) | **PASS** | Verified across all backend `.js` modules. |
| `frontend/` `npm run lint` (`oxlint`) | **PASS (0 errors, 30 warnings)** | 48 files, 104 rules (`663 ms`). Advisory React Compiler warnings (`set-state-in-effect`, `purity`, pre-existing `only-export-components`). |
| `frontend/` `npm run build` (`vite build`) | **PASS** | 3,171 modules in `3.17 s`; `dist/assets/index-Dl3CcC72.css` (`94.98 kB`), `dist/assets/index-BBGLF4Z1.js` (`1,549.71 kB`). |

## 3. End-to-End API, 3-Role RBAC, Storage, AI, RAG & Browser QA (`sis-full-qa.mjs`)

Executed against live `http://localhost:3000` (Express) and `http://localhost:5173` (Vite proxy) using disposable Admin, Faculty, and Student accounts deleted in `finally` (`CLEANED_SIS_QA=true`):

**Result: 33 / 33 passed (0 failed)**

- **Unauthenticated guards (4/4):** `/api/departments`, `/api/analytics/overview`, `/api/fees`, `/api/audit` → `HTTP 401`.
- **Student RBAC boundaries (4/4):** `/api/audit`, `POST /students`, `POST /api/fees`, `PUT /api/settings/low_attendance_threshold` → `HTTP 403`.
- **Faculty RBAC boundaries (6/6):** `GET /auth/me` returned `user.role: "faculty"`, `GET /students` `200`, `GET /api/fees`, `/api/documents`, `/api/audit`, `POST /students` → `HTTP 403`.
- **Student Directory & CSV (6/6):** Paginated `GET /students?paginated=true` via Vite proxy (`total=16`), backward-compatible plain-array `GET /students` (`len=16`), create w/ `register_number`, archive, restore, formula-injection neutralized CSV export (`=TEST` escaped).
- **Analytics, Search, Transcripts, Fees, Storage, Audit (11/11):**
  - `GET /api/analytics/overview`: `activeStudents: 16`, `totalDepartments: 3`, `totalFaculty: 4`, `averageAttendance: 76.47`, `pendingAssignments: 2`, `upcomingExams: 1`, `averageScorePct: 79.78`, `assignmentCompletionRate: 50`.
  - `GET /api/analytics/insights`: deterministic rule-based signals (`count=26`).
  - `GET /api/search?q=Aarav`, `GET /api/notifications`, `GET /api/marks/transcript/:id` (`cgpa=9.27`), `GET /api/attendance/summary`.
  - `GET /api/fees/summary`: `due: 180000`, `paid: 75000`, `bal: 105000`.
  - Private Storage `student-documents`: upload (`201`), `120 s` signed URL download (`200`), delete (`200`), `GET /api/audit` (`count=14`).
- **Browser & Mobile Checks (2/2):**
  - Mobile `390×844` @2x dashboard: `w=390`, `sw=390`, header `hdrScrollW=390`, `hdrClientW=390`, `maxBtnRight=378` (zero horizontal overflow or clipping).
  - App browser console errors: **`0` (`[]`)**.

## 4. Bugs Caught & Fixed During Visual / QA Inspection

1. **`FeesPage.jsx` field mismatch:** UI read `amount_paid` instead of backend `total_paid`, showing `0.00` paid and full `180,000.00` balance. Fixed to read `total_paid` and `balance` (`75,000.00` paid, `105,000.00` outstanding).
2. **`AttendancePage.jsx` endpoint & summary key mismatch:** UI requested `/api/attendance/sessions/:id` (`404`) instead of `/api/attendance/sessions/:id/records`, and read `bySubject`/`byStudent` instead of `subjectWise`/`studentWise` + `countedTotal`. Fixed (`Subjects Tracked: 3`, `Below 75% Alert: 1`, zero `404`s).
3. **`MarksPage.jsx` default student:** Defaulted to legacy student #1 (ungraded), displaying `Unavailable`. Updated to select the first student with recorded marks (`GPA 6.27`, `CGPA 6.27`, `3` graded subjects).
4. **Recharts blank initial frames (`Dashboard.jsx`, `AnalyticsPage.jsx`, `AttendancePage.jsx`):** Disabled entrance animation (`isAnimationActive={false}`) so bar, pie, area, and line charts render immediately.
5. **Dashboard KPI layout & RAG Study Tools pills:** Changed 6-KPI row to symmetric 3×2 grid (`.sis-kpi-grid--3`), aligned timetable section badge inline (`align-self: flex-start`), and wrapped all 10 RAG Study Tools pills cleanly into 2 visible rows.
6. **Mobile `390 px` topbar overlap:** Collapsed `Quick search…` label/`Ctrl+K` hint to an icon button and hid the duplicate topbar role pill on `<= 640 px` (role remains in sidebar footer and profile menu).
7. **Earlier integration catches:** Fixed `studentApi.js` dropping `'faculty'` role to `null`, and wired `action` end-to-end across `ragApi.js`, `RagWorkspace.jsx`, and `ragController.js` for all 10 Study Tools.

## 5. Fresh Final Screenshots (`docs/screenshots/`)

1. `01-dashboard.png` — 3×2 KPIs + rendered Recharts bar & donut charts
2. `02-students-directory.png` — paginated SIS directory with filters & actions
3. `03-student-profile.png` — Aarav Nair (`REG2026-001`) profile & attendance summary
4. `04-attendance.png` — live marking panel (`76.5%`, `6` sessions, `3` subjects, `1` alert)
5. `05-marks-grades.png` — bulk marks entry & computed GPA/CGPA (`6.27`)
6. `06-assignments.png` — published assignments & overdue/pending badges
7. `07-timetable.png` — weekly Mon–Sat schedule with compact section badges
8. `08-analytics.png` — filtered academic analytics charts & metrics
9. `09-reports.png` — report preview & formula-safe CSV export
10. `10-fees.png` — demo fee summary (`180,000.00` billed, `75,000.00` paid, `105,000.00` balance)
11. `11-normal-ai-chatbot.png` — live Groq tool call answering `16` registered students
12. `12-rag-study-tools.png` — all 10 wrapped Study Tools pills + grounded Flashcards table w/ `[1]` citations
13. `13-mobile-view.png` — crisp `390×844` @2x dashboard & non-clipping header

## 6. Prior Verified Suites Preserved

- **Live RAG Evaluation (`tests/rag/evaluate-rag.mjs`, 2026-12-29):** **27 / 27 passed** (15 valid formats, `.exe`/`.env` `415`, duplicate `409`, corrupted/empty handling, RLS isolation, Tamil cross-lingual query, multi-doc citations, prompt-injection refusal, delete cascade).
- **RAG Postman Collection (`postman/RAG-API.postman_collection.json`, 2026-12-29):** **9 / 9 passed** via local Node HTTP runner (`docs/rag-postman-results.txt`).
- **Auth/RBAC/RLS Suite (2026-12-23):** **41 / 42 passed** (RFC-reserved `@example.com` rejected by Supabase password-reset email).

## 7. Known Limitations

- `xlsx@0.18.5` high advisory (no npm fix published; mitigated as noted in Section 1).
- Groq free tier: `8,000 TPM` / `100 RPD` on `openai/gpt-oss-120b`.
- Postman Desktop / Newman CLI not installed locally.
- Live email verification / password-reset inbox round-trip requires a real non-`@example.com` email address.
- Synthetic demo data only: fee records and payments are strictly for demonstration.
- Two prior demo Admin test accounts remain in Supabase Auth (`profiles: 3`) until manually removed if no longer needed.
