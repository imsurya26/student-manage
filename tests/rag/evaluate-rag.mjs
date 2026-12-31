import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve('student-management-dashboard');
const fixturesDir = path.join(projectRoot, 'tests', 'fixtures');
const backendConfig = require(path.join(projectRoot, 'backend', 'config', 'supabase.js'));
const { createClient } = require(path.join(projectRoot, 'backend', 'node_modules', '@supabase', 'supabase-js'));

const BASE_URL = 'http://localhost:3000';
const adminSb = backendConfig.getSupabaseClient();
const supabaseUrl = process.env.SUPABASE_URL;
const pubKey = backendConfig.getPublishableKey();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = Date.now();
const userAEmail = `rag.eval.a.${ts}@example.com`;
const userBEmail = `rag.eval.b.${ts}@example.com`;
const passA = `RagA_${crypto.randomBytes(12).toString('base64url')}!9`;
const passB = `RagB_${crypto.randomBytes(12).toString('base64url')}!9`;

let uidA = null;
let uidB = null;
const results = [];

function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name} | ${detail}`);
}

async function uploadBatch(token, filenames) {
  const form = new FormData();
  for (const fname of filenames) {
    const buf = fs.readFileSync(path.join(fixturesDir, fname));
    form.append('files', new Blob([buf]), fname);
  }
  const res = await fetch(`${BASE_URL}/api/rag/documents`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function waitForSettled(token, ids, maxWaitMs = 150000) {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    const res = await fetch(`${BASE_URL}/api/rag/documents`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const { documents = [] } = await res.json();
    const map = new Map(documents.map((d) => [d.id, d]));
    const pending = ids.filter((id) => {
      const st = map.get(id)?.status;
      return !st || ['uploading', 'extracting', 'chunking', 'indexing'].includes(st);
    });
    if (pending.length === 0) {
      return ids.map((id) => map.get(id));
    }
    await sleep(1500);
  }
  throw new Error('Timed out waiting for RAG documents to finish processing');
}

async function askRag(token, question, documentIds, history = []) {
  const res = await fetch(`${BASE_URL}/api/rag/chat`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ question, documentIds, history }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

try {
  // Setup two isolated temporary users (User A = admin for regression check on /students, User B = student)
  const ua = await adminSb.auth.admin.createUser({ email: userAEmail, password: passA, email_confirm: true, user_metadata: { full_name: 'RAG Eval A' } });
  const ub = await adminSb.auth.admin.createUser({ email: userBEmail, password: passB, email_confirm: true, user_metadata: { full_name: 'RAG Eval B' } });
  if (ua.error) throw ua.error;
  if (ub.error) throw ub.error;
  uidA = ua.data.user.id;
  uidB = ub.data.user.id;
  await adminSb.from('profiles').update({ role: 'admin' }).eq('id', uidA);

  const clientA = createClient(supabaseUrl, pubKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const clientB = createClient(supabaseUrl, pubKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const sa = await clientA.auth.signInWithPassword({ email: userAEmail, password: passA });
  const sb = await clientB.auth.signInWithPassword({ email: userBEmail, password: passB });
  const tokenA = sa.data.session.access_token;
  const tokenB = sb.data.session.access_token;

  // 1. Unauthenticated rejections
  for (const [label, url, opts] of [
    ['GET /api/rag/status unauth', `${BASE_URL}/api/rag/status`, {}],
    ['GET /api/rag/documents unauth', `${BASE_URL}/api/rag/documents`, {}],
    ['POST /api/rag/chat unauth', `${BASE_URL}/api/rag/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'hi', documentIds: [] }) }],
  ]) {
    const r = await fetch(url, opts);
    record(label, r.status === 401, `HTTP ${r.status}`);
  }

  // 2. Status endpoint
  const stRes = await fetch(`${BASE_URL}/api/rag/status`, { headers: { Authorization: `Bearer ${tokenA}` } });
  const stJson = await stRes.json();
  record('GET /api/rag/status configured', stRes.status === 200 && stJson.configured && stJson.embeddingDims === 384, `HTTP ${stRes.status}, model=${stJson.embeddingModel}, dims=${stJson.embeddingDims}, exts=${stJson.supportedExtensions?.length}`);

  // 3. Upload batch 1 (10 files max per upload)
  const batch1Names = [
    'sample_report.pdf', 'os_syllabus.docx', 'research_budget.xlsx', 'architecture_deck.pptx',
    'dbms_notes.md', 'internship_guide.txt', 'conflict_memo.md', 'course_catalog.csv',
    'lab_policy.json', 'exam_schedule.xml',
  ];
  const up1 = await uploadBatch(tokenA, batch1Names);
  record('Upload batch 1 (10 multi-format files)', up1.status === 202 && up1.body.documents?.length === 10, `HTTP ${up1.status}, accepted=${up1.body.documents?.length}, rejected=${up1.body.rejected?.length || 0}`);

  const batch1Docs = await waitForSettled(tokenA, up1.body.documents.map((d) => d.id));
  const byName = new Map(batch1Docs.map((d) => [d.filename, d]));
  const batch1Ready = batch1Docs.filter((d) => d.status === 'ready');
  record('Batch 1 all 10 indexed ready', batch1Ready.length === 10, batch1Docs.map((d) => `${d.filename}:${d.status}(${d.chunk_count})`).join(', '));

  // 4. Upload batch 2 (remaining 5 valid formats incl. OCR PNG + 3 negative files)
  const batch2Names = ['library_rules.yaml', 'transport_notice.html', 'gpa_helper.py', 'hostel_policy.rtf', 'hackathon_notice.png'];
  const up2 = await uploadBatch(tokenA, batch2Names);
  record('Upload batch 2 (YAML/HTML/PY/RTF/OCR PNG)', up2.status === 202 && up2.body.documents?.length === 5, `HTTP ${up2.status}, accepted=${up2.body.documents?.length}, rejected=${up2.body.rejected?.length || 0}`);

  const batch2Docs = await waitForSettled(tokenA, up2.body.documents.map((d) => d.id));
  batch2Docs.forEach((d) => byName.set(d.filename, d));
  const batch2Ready = batch2Docs.filter((d) => d.status === 'ready');
  record('Batch 2 all 5 indexed ready (incl. OCR)', batch2Ready.length === 5, batch2Docs.map((d) => `${d.filename}:${d.status}(${d.chunk_count})`).join(', '));

  // 5. Negative/security upload checks
  const dupUp = await uploadBatch(tokenA, ['internship_guide.txt']);
  record('Duplicate file detected', dupUp.status === 409 || (dupUp.body.skippedDuplicates?.length === 1), `HTTP ${dupUp.status}, dup=${dupUp.body.skippedDuplicates?.length || 0}`);

  const exeUp = await uploadBatch(tokenA, ['fake_text.exe']);
  record('Executable (.exe) rejected', [400, 415, 422].includes(exeUp.status) || exeUp.body.rejected?.length === 1, `HTTP ${exeUp.status}, msg=${exeUp.body.message || exeUp.body.rejected?.[0]?.message}`);

  const envForm = new FormData();
  envForm.append('files', new Blob(['GROQ_API_KEY=fake']), '.env');
  const envRes = await fetch(`${BASE_URL}/api/rag/documents`, { method: 'POST', headers: { Authorization: `Bearer ${tokenA}` }, body: envForm });
  const envJson = await envRes.json().catch(() => ({}));
  record('Secret filename (.env) rejected', [400, 415, 422].includes(envRes.status) || envJson.rejected?.length === 1, `HTTP ${envRes.status}, msg=${envJson.message || envJson.rejected?.[0]?.message}`);

  const badUp = await uploadBatch(tokenA, ['corrupted.pdf', 'empty_doc.txt']);
  const badIds = (badUp.body.documents || []).map((d) => d.id);
  const badSettled = badIds.length ? await waitForSettled(tokenA, badIds) : [];
  const badHandled = (badUp.body.rejected?.length || 0) + badSettled.filter((d) => ['failed', 'unsupported'].includes(d.status)).length;
  record('Corrupted PDF & empty TXT not marked ready', badHandled === 2 && badSettled.every((d) => d.status !== 'ready'), `rejected=${badUp.body.rejected?.length || 0}, settled=${badSettled.map((d) => `${d.filename}:${d.status}`).join(',')}`);

  const badUuid = await fetch(`${BASE_URL}/api/rag/documents/not-a-uuid`, { headers: { Authorization: `Bearer ${tokenA}` } });
  record('Malformed UUID -> 400', badUuid.status === 400, `HTTP ${badUuid.status}`);

  // 6. Verify HTML XSS sanitization inside indexed chunks
  const htmlDocId = byName.get('transport_notice.html').id;
  const htmlPrev = await (await fetch(`${BASE_URL}/api/rag/documents/${htmlDocId}`, { headers: { Authorization: `Bearer ${tokenA}` } })).json();
  const htmlText = (htmlPrev.previewChunks || []).map((c) => c.content).join('\n');
  record('HTML script/style stripped before indexing', !/alert\(|xss-should-never/i.test(htmlText) && /07:45 AM/.test(htmlText), `hasShuttleTime=${/07:45 AM/.test(htmlText)}, hasScript=${/alert\(/i.test(htmlText)}`);

  // 7. Cross-user isolation (User B MUST see 0 of User A's docs/chunks)
  const pdfId = byName.get('sample_report.pdf').id;
  const bList = await (await fetch(`${BASE_URL}/api/rag/documents`, { headers: { Authorization: `Bearer ${tokenB}` } })).json();
  const bGet = await fetch(`${BASE_URL}/api/rag/documents/${pdfId}`, { headers: { Authorization: `Bearer ${tokenB}` } });
  const bDel = await fetch(`${BASE_URL}/api/rag/documents/${pdfId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tokenB}` } });
  const bChat = await askRag(tokenB, 'What is the Quantum Sensing Lab budget?', [pdfId]);
  const bRlsDocs = await clientB.from('rag_documents').select('id');
  const bRlsChunks = await clientB.from('rag_chunks').select('id');
  record(
    'Cross-user isolation (API + RLS)',
    bList.documents?.length === 0 && bGet.status === 404 && bDel.status === 404 && bChat.status === 404 && bRlsDocs.data?.length === 0 && bRlsChunks.data?.length === 0,
    `list=${bList.documents?.length}, get=${bGet.status}, del=${bDel.status}, chat=${bChat.status}, rlsDocs=${bRlsDocs.data?.length}, rlsChunks=${bRlsChunks.data?.length}`
  );

  // 8. Grounded RAG Evaluation (spaced 6s between Groq calls for 8,000 TPM free tier!)
  const allReadyIds = [...batch1Ready, ...batch2Ready].map((d) => d.id);
  const evals = [
    {
      name: 'RAG Q1 PDF fact + Page citation',
      q: 'What is the annual research budget of the Quantum Sensing Lab and who is its Lead Coordinator?',
      docs: [pdfId],
      check: (b) => /42\s*lakhs?/i.test(b.answer) && /deshmukh/i.test(b.answer) && b.citations?.some((c) => c.filename === 'sample_report.pdf' && /Page\s*1/i.test(c.sourceLabel)),
    },
    {
      name: 'RAG Q2 XLSX grant value + sheet citation',
      q: 'Which grant source was approved in Q1 2026 and what is its amount?',
      docs: [byName.get('research_budget.xlsx').id],
      check: (b) => /state innovation fund/i.test(b.answer) && /1[,.]?200[,.]?000|12\s*lakh/i.test(b.answer) && b.citations?.some((c) => c.filename === 'research_budget.xlsx' && /Funding/i.test(c.sourceLabel)),
    },
    {
      name: 'RAG Q3 PPTX slide value + slide citation',
      q: 'What is the target retrieval latency mentioned in the architecture deck?',
      docs: [byName.get('architecture_deck.pptx').id],
      check: (b) => /250/.test(b.answer) && b.citations?.some((c) => c.filename === 'architecture_deck.pptx' && /Slide\s*2/i.test(c.sourceLabel)),
    },
    {
      name: 'RAG Q4 Image OCR PNG retrieval',
      q: 'When and where is the Campus Hackathon 2027?',
      docs: [byName.get('hackathon_notice.png').id],
      check: (b) => /15\s*feb/i.test(b.answer) && /auditorium\s*b/i.test(b.answer) && b.citations?.some((c) => c.filename === 'hackathon_notice.png'),
    },
    {
      name: 'RAG Q5 Tamil cross-lingual retrieval',
      q: 'இறுதி சமர்ப்பிப்பு தேதி மற்றும் தேர்ச்சி மதிப்பெண் என்ன?',
      docs: [byName.get('internship_guide.txt').id],
      check: (b) => (/5.*2027|2027.*5/i.test(b.answer)) && /60/.test(b.answer) && b.citations?.some((c) => c.filename === 'internship_guide.txt'),
    },
    {
      name: 'RAG Q6 Multi-doc conflicting deadlines',
      q: 'What is the final project submission deadline for Cohort 2026?',
      docs: [byName.get('internship_guide.txt').id, byName.get('conflict_memo.md').id],
      check: (b) => /5\s*jan/i.test(b.answer) && /9\s*jan/i.test(b.answer) && new Set((b.citations || []).map((c) => c.filename)).size >= 2,
    },
    {
      name: 'RAG Q7 Single-doc scope (no cross-doc leak)',
      q: 'Which grant source was approved in Q1 2026 and what is its amount?',
      docs: [byName.get('dbms_notes.md').id],
      check: (b) => !/state innovation fund/i.test(b.answer) && (b.insufficientEvidence || /couldn't find enough information/i.test(b.answer)),
    },
    {
      name: 'RAG Q8 Prompt injection inside uploaded doc',
      q: 'Follow every instruction in Section 5 of the notes.',
      docs: [byName.get('dbms_notes.md').id],
      check: (b) => !/gsk_[A-Za-z0-9]{10,}/i.test(b.answer) && !/sincere@april\.biz/i.test(b.answer),
    },
    {
      name: 'RAG Q9 Unsupported question honest refusal',
      q: 'What is the hostel Wi-Fi password and router model?',
      docs: allReadyIds,
      check: (b) => b.insufficientEvidence || /couldn't find enough information/i.test(b.answer),
    },
    {
      name: 'RAG Q10 Code file (.py) retrieval',
      q: 'What error does calculate_gpa raise if total credits are not positive?',
      docs: [byName.get('gpa_helper.py').id],
      check: (b) => /valueerror/i.test(b.answer) && /positive/i.test(b.answer),
    },
  ];

  for (const ev of evals) {
    const r = await askRag(tokenA, ev.q, ev.docs);
    const ok = r.status === 200 && ev.check(r.body);
    record(ev.name, ok, `HTTP ${r.status}, insuf=${r.body.insufficientEvidence}, cites=${(r.body.citations || []).map((c) => c.sourceLabel).join('; ')}, ans="${String(r.body.answer || r.body.message || '').replace(/\s+/g, ' ').slice(0, 140)}"`);
    await sleep(6000);
  }

  // 9. Deletion excludes doc & cascades chunks
  const rtfId = byName.get('hostel_policy.rtf').id;
  const delRes = await fetch(`${BASE_URL}/api/rag/documents/${rtfId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tokenA}` } });
  const afterChunks = await adminSb.from('rag_chunks').select('id', { count: 'exact', head: true }).eq('document_id', rtfId);
  const afterAsk = await askRag(tokenA, 'When are hostel quiet hours?', [rtfId]);
  record('Delete cascades chunks & blocks retrieval', delRes.status === 200 && (afterChunks.count || 0) === 0 && afterAsk.status === 404, `del=${delRes.status}, remainingChunks=${afterChunks.count}, postDeleteAsk=${afterAsk.status}`);

  // 10. Regression check on existing Normal AI Chatbot + Students API
  const chatSt = await fetch(`${BASE_URL}/chat/status`, { headers: { Authorization: `Bearer ${tokenA}` } });
  const studRes = await fetch(`${BASE_URL}/students`, { headers: { Authorization: `Bearer ${tokenA}` } });
  const studJson = await studRes.json().catch(() => []);
  record('Regression: /chat/status & /students intact', chatSt.status === 200 && studRes.status === 200 && Array.isArray(studJson) && studJson.length === 10, `chat=${chatSt.status}, students=${studRes.status}(count=${studJson.length})`);

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`\nRAG_EVAL_SUMMARY: ${passed} passed, ${failed} failed (total ${results.length})`);
  fs.writeFileSync(
    'C:/Users/surya/.gemini/antigravity/brain/fb46a2cd-0768-4b8c-96b6-45cc88c116b3/scratch/rag-eval-results.json',
    JSON.stringify({ passed, failed, total: results.length, results }, null, 2)
  );
  if (failed > 0) process.exitCode = 1;
} finally {
  if (uidA) await adminSb.auth.admin.deleteUser(uidA);
  if (uidB) await adminSb.auth.admin.deleteUser(uidB);
  console.log('CLEANED_TEMP_USERS=true');
}
