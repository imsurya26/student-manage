const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const ragConfig = require('../config/ragConfig');

const MAX_FILENAME_LENGTH = 200;

function ensureTempDir() {
  fs.mkdirSync(ragConfig.TEMP_DIR, { recursive: true });
}

// Removes directory paths, null bytes, and control characters from client-supplied filenames
// while keeping the extension intact for validation and UI display.
function sanitizeFilename(rawName) {
  if (typeof rawName !== 'string') {
    return 'document';
  }

  let withoutControlChars = '';
  for (let i = 0; i < rawName.length; i += 1) {
    const code = rawName.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      withoutControlChars += rawName[i];
    }
  }
  const baseName = path.posix.basename(withoutControlChars.replace(/\\/g, '/'));
  // Strip Windows trailing dots/spaces and collapse repeated whitespace.
  let cleaned = baseName.replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim();

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'document';
  }

  if (cleaned.length > MAX_FILENAME_LENGTH) {
    const ext = path.extname(cleaned);
    const safeExt = ext.length <= 16 ? ext : '';
    const stemLimit = Math.max(1, MAX_FILENAME_LENGTH - safeExt.length);
    cleaned = `${cleaned.slice(0, stemLimit).trim()}${safeExt}`;
  }

  return cleaned;
}

// Detects .env and .env.* secret files (such as .env.local or .env.production).
function isEnvFilename(filename) {
  const lower = String(filename || '').toLowerCase();
  return lower === '.env' || lower.startsWith('.env.');
}

// Returns the lowercased file extension, normalizing .env* filenames to ".env".
function extractExtension(filename) {
  const cleaned = sanitizeFilename(filename);
  if (isEnvFilename(cleaned)) {
    return '.env';
  }
  return path.extname(cleaned).toLowerCase();
}

function classifyUploadFilename(filename) {
  const cleaned = sanitizeFilename(filename);
  const ext = extractExtension(cleaned);

  if (isEnvFilename(cleaned) || ragConfig.BLOCKED_EXT_SET.has(ext)) {
    return {
      allowed: false,
      filename: cleaned,
      ext,
      status: 415,
      code: 'blocked_file_type',
      reason: `File type "${ext || cleaned}" is blocked for security reasons.`,
    };
  }

  if (!ext || !ragConfig.SUPPORTED_EXT_SET.has(ext)) {
    return {
      allowed: false,
      filename: cleaned,
      ext,
      status: 415,
      code: 'unsupported_file_type',
      reason: `File type "${ext || 'unknown'}" is not supported.`,
    };
  }

  return {
    allowed: true,
    filename: cleaned,
    ext,
  };
}

// Safely deletes a temporary upload file only if its resolved path stays inside TEMP_DIR.
async function removeTempFile(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return;
  }

  const resolvedBase = path.resolve(ragConfig.TEMP_DIR);
  const resolvedTarget = path.resolve(filePath);
  const relative = path.relative(resolvedBase, resolvedTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return;
  }

  try {
    await fs.promises.unlink(resolvedTarget);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      // Log only error code, never paths or document contents.
      console.error(`Failed to remove RAG temp file: ${err?.code || 'unknown'}`);
    }
  }
}

async function cleanupUploadedFiles(files) {
  if (!Array.isArray(files) || files.length === 0) {
    return;
  }
  await Promise.all(files.map((file) => removeTempFile(file?.path)));
}

// Disk storage uses server-generated UUID names with a neutral ".upload" suffix so
// client-supplied filenames can never trigger path traversal or executable associations.
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      ensureTempDir();
      cb(null, ragConfig.TEMP_DIR);
    } catch (err) {
      cb(err);
    }
  },
  filename: (req, file, cb) => {
    cb(null, `${crypto.randomUUID()}.upload`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: ragConfig.MAX_FILE_SIZE_BYTES,
    files: ragConfig.RAG_MAX_FILES_PER_UPLOAD,
  },
  fileFilter: (req, file, cb) => {
    if (!Array.isArray(req.rejectedUploads)) {
      req.rejectedUploads = [];
    }

    const check = classifyUploadFilename(file.originalname);
    if (!check.allowed) {
      // Skip blocked/unsupported files without writing them to disk so valid files
      // in the same multi-file batch can still proceed.
      req.rejectedUploads.push({
        filename: check.filename,
        status: check.status,
        code: check.code,
        reason: check.reason,
      });
      return cb(null, false);
    }

    file.sanitizedName = check.filename;
    file.detectedExt = check.ext;
    return cb(null, true);
  },
});

const arrayUpload = upload.array('files', ragConfig.RAG_MAX_FILES_PER_UPLOAD);

// Express middleware wrapper around Multer that translates upload errors into safe
// HTTP status codes (413 for oversized files, 400 for file count / field errors).
function handleUpload(req, res, next) {
  req.rejectedUploads = [];

  arrayUpload(req, res, async (err) => {
    if (!err) {
      return next();
    }

    // Remove any files already saved earlier in this multipart request before failing.
    await cleanupUploadedFiles(req.files);

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          message: `File exceeds the maximum allowed size of ${ragConfig.RAG_MAX_FILE_SIZE_MB} MB.`,
          code: 'file_too_large',
        });
      }

      if (err.code === 'LIMIT_FILE_COUNT') {
        return res.status(400).json({
          message: `You can upload at most ${ragConfig.RAG_MAX_FILES_PER_UPLOAD} files at once.`,
          code: 'too_many_files',
        });
      }

      if (err.code === 'LIMIT_UNEXPECTED_FILE') {
        return res.status(400).json({
          message: 'Unexpected upload field. Please send files under the "files" field.',
          code: 'unexpected_field',
        });
      }

      return res.status(400).json({
        message: 'Invalid file upload request.',
        code: 'upload_error',
      });
    }

    return next(err);
  });
}

module.exports = {
  sanitizeFilename,
  isEnvFilename,
  extractExtension,
  classifyUploadFilename,
  ensureTempDir,
  removeTempFile,
  handleUpload,
};
