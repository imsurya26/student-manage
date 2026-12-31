const os = require('os');
const path = require('path');
const dotenv = require('dotenv');

// Load backend/.env once so configuration works even if this module is imported directly in tests.
dotenv.config({
  path: path.join(__dirname, '..', '.env'),
  quiet: true,
});

function parsePositiveInt(rawValue, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number.parseInt(String(rawValue ?? '').trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

function parseBoundedFloat(rawValue, fallback, { min = 0, max = 1 } = {}) {
  const parsed = Number.parseFloat(String(rawValue ?? '').trim());
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

// Explicit allowlist of supported document, spreadsheet, presentation, image, and text formats.
const SUPPORTED_EXTENSIONS = Object.freeze([
  '.pdf',
  '.docx',
  '.txt',
  '.md',
  '.rtf',
  '.odt',
  '.xlsx',
  '.xls',
  '.csv',
  '.tsv',
  '.pptx',
  '.odp',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.json',
  '.xml',
  '.yaml',
  '.yml',
  '.html',
  '.htm',
  '.py',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.sql',
  '.css',
  '.go',
  '.rs',
  '.rb',
  '.php',
  '.sh',
  '.ini',
  '.toml',
]);

// Explicit denylist for executables, archives, legacy binary Office files, and secret env files.
const BLOCKED_EXTENSIONS = Object.freeze([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.msi',
  '.bin',
  '.zip',
  '.tar',
  '.gz',
  '.7z',
  '.rar',
  '.doc',
  '.ppt',
  '.env',
]);

const RAG_MAX_FILE_SIZE_MB = parsePositiveInt(process.env.RAG_MAX_FILE_SIZE_MB, 20, {
  min: 1,
  max: 100,
});

const ragConfig = {
  // Local multilingual embedding model (384-dim vectors, runs completely on CPU with no API cost).
  RAG_EMBEDDING_MODEL:
    (process.env.RAG_EMBEDDING_MODEL || '').trim() ||
    'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
  RAG_EMBEDDING_DTYPE: (process.env.RAG_EMBEDDING_DTYPE || '').trim() || 'q8',
  EMBEDDING_DIMS: parsePositiveInt(process.env.EMBEDDING_DIMS, 384, { min: 1, max: 4096 }),

  // Upload and processing limits to protect disk, memory, and request latency.
  RAG_MAX_FILE_SIZE_MB,
  MAX_FILE_SIZE_BYTES: RAG_MAX_FILE_SIZE_MB * 1024 * 1024,
  RAG_MAX_FILES_PER_UPLOAD: parsePositiveInt(process.env.RAG_MAX_FILES_PER_UPLOAD, 10, {
    min: 1,
    max: 25,
  }),
  MAX_CHUNKS_PER_DOC: parsePositiveInt(process.env.MAX_CHUNKS_PER_DOC, 400, {
    min: 10,
    max: 2000,
  }),
  MAX_EXTRACTED_CHARS: parsePositiveInt(process.env.MAX_EXTRACTED_CHARS, 600000, {
    min: 10000,
    max: 5000000,
  }),

  // Retrieval defaults balanced for multilingual hybrid vector + keyword matching.
  RAG_TOP_K: parsePositiveInt(process.env.RAG_TOP_K, 5, { min: 1, max: 20 }),
  RAG_MIN_SIMILARITY: parseBoundedFloat(process.env.RAG_MIN_SIMILARITY, 0.18, {
    min: 0,
    max: 1,
  }),
  SUMMARY_MAX_CHUNKS: 12,
  MAX_HISTORY_MESSAGES: 6,
  MAX_DOCUMENT_IDS_PER_CHAT: 20,

  // Local OCR configuration (defaults to English + Tamil traineddata cached locally).
  RAG_OCR_LANGS: (process.env.RAG_OCR_LANGS || '').trim() || 'eng+tam',
  MAX_OCR_PDF_PAGES: 8,
  MIN_PDF_AVG_CHARS_PER_PAGE: 30,

  // Archive and spreadsheet resource caps to guard against zip bombs and huge tables.
  MAX_ZIP_ENTRIES: 500,
  MAX_ZIP_UNCOMPRESSED_BYTES: 50 * 1024 * 1024,
  MAX_ZIP_COMPRESSION_RATIO: 100,
  MAX_SHEET_ROWS: 5000,
  SHEET_ROWS_PER_SEGMENT: 25,

  // Batching, concurrency, and retry temp-file retention.
  CHUNK_BATCH_SIZE: 50,
  EMBEDDING_BATCH_SIZE: 16,
  MAX_CONCURRENT_JOBS: 2,
  RETRY_TEMP_TTL_MS: 30 * 60 * 1000,

  // Local cache and isolated temporary upload directories.
  CACHE_DIR: path.join(__dirname, '..', '.cache', 'transformers'),
  TESSDATA_CACHE_DIR: path.join(__dirname, '..', '.cache', 'tessdata'),
  TEMP_DIR: path.join(os.tmpdir(), 'smd-rag-temp'),

  SUPPORTED_EXTENSIONS,
  BLOCKED_EXTENSIONS,
  SUPPORTED_EXT_SET: new Set(SUPPORTED_EXTENSIONS),
  BLOCKED_EXT_SET: new Set(BLOCKED_EXTENSIONS),
};

module.exports = ragConfig;
