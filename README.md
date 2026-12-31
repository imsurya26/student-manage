# Student Management System (SIS)

A full-stack, AI-powered **Student Management System (SIS)** built as an AGH internship and portfolio project with a cleanly separated **React 19 + Vite 8** frontend (`frontend/`) and **Node.js + Express 5** backend (`backend/`), backed by **Supabase** (PostgreSQL 17 + `pgvector` + Auth + private Storage + Row Level Security), a read-only **Groq AI Student Assistant** (`/chatbot`), and a separate multi-format **RAG Document Assistant** (`/rag`) featuring **10 grounded Study Tools**, local multilingual embeddings (English + Tamil), and local OCR.

## Screenshots

| Academic Dashboard (Recharts & KPIs) | Students Directory |
|---|---|
| ![Academic Dashboard](./docs/screenshots/01-dashboard.png) | ![Students Directory](./docs/screenshots/02-students-directory.png) |

| Student Profile | Attendance Management |
|---|---|
| ![Student Profile](./docs/screenshots/03-student-profile.png) | ![Attendance Management](./docs/screenshots/04-attendance.png) |

| Marks, Grades & GPA | Assignments |
|---|---|
| ![Marks and Grades](./docs/screenshots/05-marks-grades.png) | ![Assignments](./docs/screenshots/06-assignments.png) |

| Weekly Timetable | Academic Analytics |
|---|---|
| ![Weekly Timetable](./docs/screenshots/07-timetable.png) | ![Academic Analytics](./docs/screenshots/08-analytics.png) |

| Reports & CSV Exports | Fee Management (Demo Records) |
|---|---|
| ![Reports and Exports](./docs/screenshots/09-reports.png) | ![Fee Management](./docs/screenshots/10-fees.png) |

| Normal AI Chatbot (`/chatbot`) | RAG Study Tools (`/rag`) |
|---|---|
| ![Normal AI Chatbot](./docs/screenshots/11-normal-ai-chatbot.png) | ![RAG Study Tools](./docs/screenshots/12-rag-study-tools.png) |

| Mobile Responsive View (`390×844`) |
|---|
| ![Mobile Dashboard View](./docs/screenshots/13-mobile-view.png) |

## Feature Modules

### Core & Role-Based Access Control (3 Roles)
- **Supabase Auth & RBAC (`admin`, `faculty`, `student`):** Sign in (`/login`), registration with email verification (`/register`, defaulting new accounts to `student`), forgot/reset password (`/forgot-password`, `/reset-password`), protected routes, persistent sessions, and server-side JWT verification against `public.profiles` and PostgreSQL RLS.
- **Role-Aware Shell:** Grouped collapsible sidebar, global quick-search command palette (`Ctrl+K`), in-app notifications bell (auto-synced via `dedupe_key`), light/dark theme toggle (`localStorage` key `smd-theme`), profile menu, and mobile drawer (`<= 960 px`).

### Academic & Administrative Modules
- **Dashboard (`/dashboard`):** 6 real-time database KPIs, 4 Recharts visualizations (Department Distribution, Attendance Distribution, Subject Performance, Attendance Trend), deterministic rule-based **Smart Academic Insights** (with human-review disclaimer), announcements, and upcoming deadlines.
- **Analytics (`/analytics`):** Department and date-range filters, 4 interactive charts, full threshold insights table, and formula-safe CSV export.
- **Students (`/students`, `/students/:id`):** Server-side pagination, search, department/course/semester filters, sorting, Grid/List toggle, bulk CSV import/export (formula-injection safe), soft archive/restore, full student profiles (`/students/me` for students), and printable summary view.
- **Departments, Courses, Subjects & Faculty (`/departments`, `/courses`, `/subjects`, `/faculty`):** Normalized catalog management, academic years, semesters, class sections, and faculty-subject assignments.
- **Attendance (`/attendance`):** Session creation, bulk marking (`Present`/`Absent`/`Late`/`Excused`), configurable calculation rules (75% threshold, Late counts as present, Excused excluded from denominator), subject & student summaries, bar chart with threshold line, low-attendance alerts, and CSV export.
- **Marks & Grades (`/marks`):** Assessments, validated bulk marks entry, configurable 10-point credit-weighted GPA/CGPA calculation, and printable transcripts.
- **Assignments (`/assignments`):** Assignment publishing, status badges, student submissions, and faculty/admin grading feedback.
- **Timetable (`/timetable`) & Calendar (`/calendar`):** Weekly Mon–Sat schedule grid with automatic `409 Conflict` overlap validation across rooms/sections/faculty, plus monthly academic events calendar.
- **Announcements (`/announcements`) & Notifications:** Scoped notices (`global`, `department`, `section`) synced to in-app notifications.
- **Fee Management (`/fees`):** **Synthetic demonstration fee records only** — decimal balance calculation, demo payment acknowledgments, overdue status, and printable demo receipts (no live payment gateway).
- **Private Documents (`/documents`):** Admin/student private Supabase Storage bucket (`student-documents`, `10 MB` cap, `120 s` signed download URLs), kept separate from personal RAG uploads.
- **Reports (`/reports`) & Activity Logs (`/audit`):** Live report previews, printable layouts, formula-safe CSV exports, and admin audit trail.
- **Profile & Settings (`/profile`, `/settings`):** User profile details plus admin-configurable attendance threshold and grading scale rules.

### AI & RAG Workspaces (Strictly Separated)
| Aspect | Normal AI Chatbot (`/chatbot` & drawer) | RAG Document Assistant (`/rag`) |
|---|---|---|
| Data source | **10** read-only RLS tools on `students`, attendance, marks, deadlines & announcements | Owner-only `public.rag_documents` & `public.rag_chunks` (`pgvector`) |
| Backend routes | `GET /chat/status`, `POST /chat/stream` (SSE) | `GET /api/rag/status`, `/api/rag/documents*`, `POST /api/rag/chat` |
| Capabilities | Live SIS Q&A, streaming, Stop/Retry/Copy, rate limiting (`15 req / 60 s`) | Multi-format drag-and-drop uploads, local OCR, EN/TA embeddings, citations, **10 Study Tools** (`Summarize`, `Study Notes`, `Revision Q&A`, `Explain Simply`, `Compare`, `Flashcards`, `Practice Quiz`, `Key Definitions`, `Key Topics`, `Study Plan`) |
| Isolation | Cannot read uploaded RAG documents | Cannot access SIS database tables |
| Chat history | Independent session-only `useState` | Independent session-only `useState` |

## Technology Stack

- **Frontend (`frontend/`):** React 19, Vite 8, React Router DOM 7, Recharts 3, JavaScript (ES6+/JSX), plain CSS3 custom properties, `@supabase/supabase-js`, `react-markdown`, `remark-gfm`, `lucide-react`, Oxlint
- **Backend (`backend/`):** Node.js (`v24.13.1`), Express 5 (CommonJS), `@supabase/supabase-js`, `groq-sdk`, `multer`, `cors`, `dotenv`, `node --test`
- **RAG & Parsing:** `pdf-parse`, `mammoth`, `xlsx`, `jszip`, `fast-xml-parser`, `yaml`, `htmlparser2`, pure-JS `.rtf` extractor, `tesseract.js`
- **Embeddings & Database:** `@huggingface/transformers` (`Xenova/paraphrase-multilingual-MiniLM-L12-v2`, `q8`, CPU, 384 dims), Supabase PostgreSQL 17 + `pgvector` `0.8.2` + `pg_trgm` `1.6` + private Storage

## Project Structure

```text
student-management-dashboard/
├── frontend/                   # Standalone React + Vite app (own package.json & lockfile)
│   ├── public/favicon.svg
│   ├── src/
│   │   ├── components/
│   │   │   ├── layout/         # AppShell (sidebar, Ctrl+K search, notifications, mobile drawer)
│   │   │   ├── rag/            # RagWorkspace, DocumentUpload, DocumentList, RagChat (10 Study Tools), SourceCitations
│   │   │   └── *.jsx           # Auth pages, ProtectedRoute, Dashboard, StudentCard/List/Form, ChatAssistant, Footer
│   │   ├── context/AuthContext.jsx
│   │   ├── lib/supabase.js
│   │   ├── pages/              # 15 SIS module pages (Analytics, Students, Profile, Attendance, Marks, etc.)
│   │   ├── services/           # studentApi.js, sisApi.js, chatApi.js, ragApi.js
│   │   ├── utils/validation.js
│   │   ├── App.jsx
│   │   ├── index.css
│   │   └── main.jsx
│   ├── .env.example
│   ├── package.json
│   ├── package-lock.json
│   └── vite.config.js
├── backend/                    # Standalone Express + Supabase + Groq + RAG API (own package.json & lockfile)
│   ├── ai/                     # groqClient.js, systemPrompt.js, studentTools.js (10 tools), chatService.js
│   ├── config/                 # supabase.js, ragConfig.js
│   ├── controllers/            # studentController.js, chatController.js, ragController.js
│   ├── middleware/             # auth.js, errorHandler.js, rateLimiter.js, uploadMiddleware.js, validateChat.js, validateStudent.js
│   ├── routes/                 # authRoutes.js, studentRoutes.js, academicsRoutes.js, opsRoutes.js, chatRoutes.js, ragRoutes.js
│   ├── services/
│   │   ├── rag/                # parserRegistry.js, chunkingService.js, embeddingService.js, documentService.js, retrievalService.js, ragChatService.js
│   │   └── studentService.js
│   ├── tests/sis-helpers.test.js
│   ├── utils/sisHelpers.js
│   ├── server.js
│   ├── .env.example
│   ├── package.json
│   └── package-lock.json
├── supabase/
│   ├── migrations/             # 6 ordered SQL migrations (students -> Auth/RLS -> RAG -> expanded SIS schema)
│   └── seed.sql                # Repeatable synthetic academic seed data (idempotent)
├── postman/                    # Student-Management-API & RAG-API Postman v2.1 collections
├── tests/
│   ├── fixtures/               # 18 synthetic RAG test documents
│   └── rag/evaluate-rag.mjs    # Live RAG evaluation & RLS isolation suite
├── docs/
│   ├── AI_ARCHITECTURE.md      # Student-DB Groq AI architecture & model benchmark
│   ├── rag-postman-results.txt # Local HTTP runner log for RAG Postman collection (9/9)
│   └── screenshots/            # 13 fresh genuine application screenshots
├── .gitignore
├── package.json                # Optional root convenience scripts
├── README.md
└── TEST_REPORT.md
```

## Prerequisites & Setup

- Node.js `v20+` (verified on `v24.13.1`) and npm
- A free [Supabase](https://supabase.com/) project
- A [Groq](https://console.groq.com/) API key

### 1. Environment Variables
Copy the safe templates locally (never commit or zip actual `.env` files, and never use a `VITE_` prefix for server secrets):

**Frontend — `frontend/.env`**
```env
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=<your-publishable-or-anon-key>
VITE_API_BASE_URL=
```

**Backend — `backend/.env`**
```env
PORT=3000
SUPABASE_URL=https://<your-project-ref>.supabase.co
SUPABASE_SECRET_KEY=<your-secret-or-service-role-key>
SUPABASE_PUBLISHABLE_KEY=<your-publishable-or-anon-key>
GROQ_API_KEY=<your-groq-api-key>
GROQ_MODEL=openai/gpt-oss-120b

# Optional RAG defaults
RAG_EMBEDDING_MODEL=Xenova/paraphrase-multilingual-MiniLM-L12-v2
RAG_EMBEDDING_DTYPE=q8
RAG_MAX_FILE_SIZE_MB=20
RAG_MAX_FILES_PER_UPLOAD=10
RAG_TOP_K=5
RAG_MIN_SIMILARITY=0.18
RAG_OCR_LANGS=eng+tam
```

### 2. Supabase Migrations & Seed
Run in order in Supabase **SQL Editor**:
1. `supabase/migrations/20261221_create_students_table.sql`
2. `supabase/migrations/20261221_seed_students.sql` *(optional 10 sample records)*
3. `supabase/migrations/20261223_add_auth_profiles_and_rls.sql`
4. `supabase/migrations/20261223_harden_function_grants.sql`
5. `supabase/migrations/20261229_create_rag_schema.sql`
6. `supabase/migrations/20261230_expand_sis_schema.sql` *(adds 23 normalized SIS tables, `faculty`/`staff` helpers, RLS policies, and private `student-documents` bucket)*
7. `supabase/seed.sql` *(optional repeatable synthetic departments, courses, subjects, faculty, 6 students, attendance, marks, assignments, timetable, events, announcements, and demo fees)*

Under **Authentication → URL Configuration**, add Site URL `http://localhost:5173` and Redirect URLs `http://localhost:5173/login`, `http://localhost:5173/reset-password`. To promote a verified user to Admin or Faculty:
```sql
update public.profiles set role = 'admin' where lower(btrim(email)) = lower('<your-email>');
-- or 'faculty'
```

### 3. Install & Run Locally
You can run `frontend/` and `backend/` independently, or use the root convenience scripts:

```bash
# Independent execution:
# Terminal 1 — Backend (http://localhost:3000)
cd backend && npm install && npm start

# Terminal 2 — Frontend (http://localhost:5173)
cd frontend && npm install && npm run dev

# Or via optional root scripts:
npm run install:all
npm run dev:backend
npm run dev:frontend
```

First embedding request downloads and caches `Xenova/paraphrase-multilingual-MiniLM-L12-v2` into `backend/.cache/transformers` (`~144 MB` incl. OCR cache); `backend/.cache/` is gitignored and excluded from submission archives.

### 4. Testing & Build Commands
```bash
npm run test:backend            # Node unit tests (backend/tests/sis-helpers.test.js)
npm run lint                    # frontend oxlint check
npm run build                   # frontend production build -> frontend/dist/
node tests/rag/evaluate-rag.mjs # live RAG evaluation + RLS isolation (requires running backend)
```

## API Route Groups

| Group | Prefix / Routes | Access |
|---|---|---|
| Health & Auth | `GET /`, `GET /auth/me` | Public `/` · Authenticated `/auth/me` |
| Students | `/students`, `/api/students` (incl. `paginated=true`, `/export`, `/bulk-import`, `/:id/profile`, `/:id/archive`, `/:id/restore`) | Auth reads · Admin writes |
| Academics | `/api/departments`, `/courses`, `/subjects`, `/academic-years`, `/semesters`, `/sections`, `/faculty`, `/faculty-assignments`, `/attendance/*`, `/assessments`, `/marks/*`, `/assignments/*`, `/timetable`, `/events` | Auth reads · Staff/Admin writes |
| Operations | `/api/announcements`, `/notifications`, `/fees/*`, `/documents/*`, `/analytics/overview`, `/analytics/insights`, `/reports/*`, `/profile`, `/settings`, `/audit`, `/search` | Role-scoped (Admin/Faculty/Student) |
| Normal AI | `GET /chat/status`, `POST /chat/stream` (SSE, 10 read-only tools) | Authenticated (`15 req / 60 s`) |
| RAG | `GET /api/rag/status`, `/api/rag/documents*`, `POST /api/rag/chat` (10 Study Tools `action` modes) | Authenticated owner-only |

## Security, Privacy & Known Limitations

- **Server-only secrets & RLS:** `SUPABASE_SECRET_KEY` and `GROQ_API_KEY` remain strictly in `backend/.env`. User-facing AI/RAG database calls use user-scoped JWT clients under PostgreSQL RLS (`owner_id = auth.uid()` for RAG uploads).
- **Synthetic demo data:** Seeded students, marks, and fee records (`fee_records` / `payment_records`) are fictional demonstration data. No real payments are processed.
- **CSV injection protection:** `escapeCsvCell` neutralizes leading `=`, `+`, `-`, `@`, `\t`, and `\r` characters across all exports.
- **Dependency advisory (`xlsx@0.18.5`):** `npm audit --omit=dev` reports **0** vulnerabilities in `frontend/` and **1 high** advisory in `backend/` (`xlsx@0.18.5`, no upstream npm fix published; mitigated via `cellFormula: false`, `5,000`-row cap, `20 MB` upload cap, auth, and rate limiting).
- **Groq free tier:** `openai/gpt-oss-120b` enforces `8,000 TPM` and `100 RPD`.
- **Testing & Auth notes:** Postman Desktop / Newman CLI are not installed locally (`RAG-API.postman_collection.json` was verified via a local Node HTTP runner). Email verification / password-reset inbox round-trips require a real email address.
- See [`TEST_REPORT.md`](./TEST_REPORT.md) and [`docs/AI_ARCHITECTURE.md`](./docs/AI_ARCHITECTURE.md) for verification logs.

## Author

Built by **[@imsurya26](https://github.com/imsurya26)** — [AGH-internship-project](https://github.com/imsurya26/AGH-internship-project).
