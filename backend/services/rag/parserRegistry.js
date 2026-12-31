const fs = require('fs');
const JSZip = require('jszip');
const mammoth = require('mammoth');
const XLSX = require('xlsx');
const YAML = require('yaml');
const htmlparser2 = require('htmlparser2');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const { PDFParse, PasswordException, InvalidPDFException, FormatError } = require('pdf-parse');
const { createWorker, OEM } = require('tesseract.js');
const ragConfig = require('../../config/ragConfig');

const ZIP_OFFICE_EXTENSIONS = new Set(['.docx', '.xlsx', '.pptx', '.odt', '.odp']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const SPREADSHEET_EXTENSIONS = new Set(['.xlsx', '.xls', '.csv', '.tsv']);
const TEXT_CODE_EXTENSIONS = new Set([
  '.txt',
  '.md',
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

const SKIPPED_HTML_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template']);
const BLOCK_HTML_TAGS = new Set([
  'p',
  'div',
  'br',
  'li',
  'tr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'blockquote',
  'pre',
  'table',
]);
const HEADING_HTML_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const LINES_PER_TEXT_SEGMENT = 80;
const MIN_COMPRESSION_RATIO_FLOOR_BYTES = 100 * 1024;

function createParserError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  err.permanent = true;
  return err;
}

function startsWithBytes(buffer, bytes, offset = 0) {
  if (!buffer || buffer.length < offset + bytes.length) {
    return false;
  }
  for (let i = 0; i < bytes.length; i += 1) {
    if (buffer[offset + i] !== bytes[i]) {
      return false;
    }
  }
  return true;
}

function isOleCompoundFile(buffer) {
  return startsWithBytes(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
}

function isZipSignature(buffer) {
  return (
    startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(buffer, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWithBytes(buffer, [0x50, 0x4b, 0x07, 0x08])
  );
}

// Decodes only the five standard predefined XML entities after parsing with
// processEntities: false (which blocks XXE and entity-expansion attacks).
function decodeBasicXmlEntities(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// Validates file extension and magic-byte signatures so renamed executables or encrypted
// containers are rejected before any heavy parser executes.
function validateExtensionAndMagicBytes(buffer, ext) {
  if (ragConfig.BLOCKED_EXT_SET.has(ext) || !ragConfig.SUPPORTED_EXT_SET.has(ext)) {
    throw createParserError(415, 'unsupported_file_type', `Unsupported file type: ${ext || 'unknown'}.`);
  }

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw createParserError(422, 'empty_file', 'The uploaded file is empty.');
  }

  if (ext === '.pdf') {
    const header = buffer.subarray(0, 16);
    if (header.indexOf(Buffer.from('%PDF-')) === -1) {
      throw createParserError(422, 'invalid_pdf', 'The file content does not match a valid PDF.');
    }
    return;
  }

  if (ZIP_OFFICE_EXTENSIONS.has(ext)) {
    if (isOleCompoundFile(buffer)) {
      throw createParserError(
        422,
        'encrypted_file',
        'Password-protected or encrypted Office files are not supported.'
      );
    }
    if (!isZipSignature(buffer)) {
      throw createParserError(
        422,
        'invalid_office_file',
        `The file content does not match a valid ${ext} document.`
      );
    }
    return;
  }

  if (ext === '.xls') {
    if (!isOleCompoundFile(buffer)) {
      throw createParserError(422, 'invalid_xls', 'The file content does not match a valid .xls file.');
    }
    return;
  }

  if (ext === '.png') {
    if (!startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
      throw createParserError(422, 'invalid_image', 'The file content does not match a valid PNG image.');
    }
    return;
  }

  if (ext === '.jpg' || ext === '.jpeg') {
    if (!startsWithBytes(buffer, [0xff, 0xd8, 0xff])) {
      throw createParserError(422, 'invalid_image', 'The file content does not match a valid JPEG image.');
    }
    return;
  }

  if (ext === '.webp') {
    if (
      buffer.length < 12 ||
      buffer.toString('ascii', 0, 4) !== 'RIFF' ||
      buffer.toString('ascii', 8, 12) !== 'WEBP'
    ) {
      throw createParserError(422, 'invalid_image', 'The file content does not match a valid WEBP image.');
    }
    return;
  }

  if (ext === '.rtf') {
    const startText = stripBom(buffer.subarray(0, 32).toString('utf8')).trimStart();
    if (!startText.startsWith('{\\rtf')) {
      throw createParserError(422, 'invalid_rtf', 'The file content does not match a valid RTF document.');
    }
    return;
  }

  if (buffer.includes(0x00)) {
    throw createParserError(
      422,
      'binary_content',
      'Binary content is not allowed for text, markup, or source-code files.'
    );
  }
}

// Loads ZIP-based Office/OpenDocument files with strict entry, total-size, and compression
// ratio checks to prevent zip-bomb memory exhaustion.
async function loadSafeZip(buffer) {
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw createParserError(422, 'corrupted_archive', 'The Office document archive is corrupted.');
  }

  const entries = Object.values(zip.files);
  if (entries.length > ragConfig.MAX_ZIP_ENTRIES) {
    throw createParserError(
      422,
      'archive_too_many_entries',
      `Document archive exceeds the limit of ${ragConfig.MAX_ZIP_ENTRIES} entries.`
    );
  }

  let declaredTotal = 0;
  for (const entry of entries) {
    const uncompressed = Number(entry._data?.uncompressedSize || 0);
    const compressed = Number(entry._data?.compressedSize || 0);
    if (uncompressed > 0) {
      declaredTotal += uncompressed;
      if (declaredTotal > ragConfig.MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw createParserError(
          422,
          'archive_too_large',
          'Document archive exceeds the maximum allowed uncompressed size.'
        );
      }
      if (
        compressed > 0 &&
        uncompressed > MIN_COMPRESSION_RATIO_FLOOR_BYTES &&
        uncompressed / compressed > ragConfig.MAX_ZIP_COMPRESSION_RATIO
      ) {
        throw createParserError(
          422,
          'archive_suspicious_ratio',
          'Document archive compression ratio exceeds safe limits.'
        );
      }
    }
  }

  let actualTotalBytes = 0;

  async function readEntryText(entry) {
    const data = await entry.async('nodebuffer');
    actualTotalBytes += data.length;
    if (actualTotalBytes > ragConfig.MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw createParserError(
        422,
        'archive_too_large',
        'Document archive exceeds the maximum allowed uncompressed size.'
      );
    }

    const compressed = Number(entry._data?.compressedSize || 0);
    if (
      compressed > 0 &&
      data.length > MIN_COMPRESSION_RATIO_FLOOR_BYTES &&
      data.length / compressed > ragConfig.MAX_ZIP_COMPRESSION_RATIO
    ) {
      throw createParserError(
        422,
        'archive_suspicious_ratio',
        'Document archive compression ratio exceeds safe limits.'
      );
    }

    return stripBom(data.toString('utf8'));
  }

  return { zip, readEntryText };
}

function createSafeXmlParser({ preserveOrder = false } = {}) {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    // Disable XML entity processing to eliminate XXE and billion-laughs attacks.
    processEntities: false,
    htmlEntities: false,
    parseTagValue: false,
    trimValues: false,
    preserveOrder,
  });
}

// Runs local Tesseract.js OCR with cached traineddata. Falls back from eng+tam to eng
// if Tamil language data cannot be downloaded or loaded in the current environment.
async function runLocalOcr(imageBuffers) {
  if (!Array.isArray(imageBuffers) || imageBuffers.length === 0) {
    return [];
  }

  fs.mkdirSync(ragConfig.TESSDATA_CACHE_DIR, { recursive: true });
  const configuredLangs = ragConfig.RAG_OCR_LANGS || 'eng';
  let worker = null;

  try {
    try {
      worker = await createWorker(configuredLangs, OEM.LSTM_ONLY, {
        cachePath: ragConfig.TESSDATA_CACHE_DIR,
        logger: () => {},
      });
    } catch {
      if (configuredLangs === 'eng') {
        throw createParserError(422, 'ocr_unavailable', 'Local OCR engine failed to initialize.');
      }
      worker = await createWorker('eng', OEM.LSTM_ONLY, {
        cachePath: ragConfig.TESSDATA_CACHE_DIR,
        logger: () => {},
      });
    }

    const results = [];
    for (const imgBuffer of imageBuffers) {
      const { data } = await worker.recognize(imgBuffer);
      results.push(typeof data?.text === 'string' ? data.text.trim() : '');
    }
    return results;
  } catch (err) {
    if (err?.status) {
      throw err;
    }
    throw createParserError(422, 'ocr_failed', 'Could not extract readable text using local OCR.');
  } finally {
    if (worker) {
      await worker.terminate().catch(() => {});
    }
  }
}

function applyCharBudget(segments) {
  const maxChars = ragConfig.MAX_EXTRACTED_CHARS;
  const bounded = [];
  let totalChars = 0;

  for (const segment of segments) {
    const text = typeof segment?.text === 'string' ? segment.text.trim() : '';
    if (!text) {
      continue;
    }

    const remaining = maxChars - totalChars;
    if (remaining <= 0) {
      break;
    }

    if (text.length <= remaining) {
      bounded.push({ text, metadata: segment.metadata });
      totalChars += text.length;
    } else {
      bounded.push({ text: text.slice(0, remaining).trim(), metadata: segment.metadata });
      break;
    }
  }

  return bounded;
}

function splitLinesIntoSegments(text, filename, { trackMarkdownHeadings = false, extraMeta = {} } = {}) {
  const normalized = stripBom(String(text || '')).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const segments = [];
  let activeHeading = null;

  for (let i = 0; i < lines.length; i += LINES_PER_TEXT_SEGMENT) {
    const slice = lines.slice(i, i + LINES_PER_TEXT_SEGMENT);
    if (trackMarkdownHeadings) {
      for (const line of slice) {
        const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
        if (headingMatch) {
          activeHeading = headingMatch[1].trim().slice(0, 120);
        }
      }
    }

    const blockText = slice.join('\n').trim();
    if (!blockText) {
      continue;
    }

    const lineStart = i + 1;
    const lineEnd = Math.min(lines.length, i + LINES_PER_TEXT_SEGMENT);
    const metadata = {
      ...extraMeta,
      line_start: lineStart,
      line_end: lineEnd,
      source_label: `${filename} — Lines ${lineStart}–${lineEnd}`,
    };
    if (activeHeading) {
      metadata.section_heading = activeHeading;
    }

    segments.push({ text: blockText, metadata });
  }

  return segments;
}

async function parsePdf(buffer, filename) {
  const parser = new PDFParse({ data: buffer });
  let parserUsed = 'pdf-parse';
  const segments = [];
  let totalPages = 0;

  try {
    const textResult = await parser.getText();
    const pages = Array.isArray(textResult?.pages) ? textResult.pages : [];
    totalPages = Number(textResult?.total) || pages.length;

    let totalChars = 0;
    for (const page of pages) {
      const pageNum = Number(page?.num) || segments.length + 1;
      const pageText = typeof page?.text === 'string' ? page.text.replace(/\s+\n/g, '\n').trim() : '';
      totalChars += pageText.replace(/\s+/g, '').length;
      if (pageText) {
        segments.push({
          text: pageText,
          metadata: {
            page_number: pageNum,
            source_label: `${filename} — Page ${pageNum}`,
          },
        });
      }
    }

    // Detect scanned PDFs where embedded text is sparse and fall back to local OCR.
    const avgCharsPerPage = totalPages > 0 ? totalChars / totalPages : 0;
    if (totalPages > 0 && avgCharsPerPage < ragConfig.MIN_PDF_AVG_CHARS_PER_PAGE) {
      try {
        const ocrPageCount = Math.min(totalPages, ragConfig.MAX_OCR_PDF_PAGES);
        const shotResult = await parser.getScreenshot({
          first: ocrPageCount,
          scale: 1.5,
          imageBuffer: true,
          imageDataUrl: false,
        });
        const shotPages = Array.isArray(shotResult?.pages) ? shotResult.pages : [];
        const imgBuffers = shotPages
          .filter((p) => p?.data)
          .map((p) => Buffer.from(p.data));

        if (imgBuffers.length > 0) {
          const ocrTexts = await runLocalOcr(imgBuffers);
          const ocrSegments = [];
          for (let i = 0; i < ocrTexts.length; i += 1) {
            const pageNum = Number(shotPages[i]?.pageNumber) || i + 1;
            if (ocrTexts[i]) {
              ocrSegments.push({
                text: ocrTexts[i],
                metadata: {
                  page_number: pageNum,
                  ocr_used: true,
                  source_label: `${filename} — Page ${pageNum} (OCR)`,
                },
              });
            }
          }

          if (ocrSegments.length > 0) {
            parserUsed = 'pdf-parse+tesseract-ocr';
            return {
              parserUsed,
              pageOrSectionCount: totalPages,
              segments: ocrSegments,
            };
          }
        }
      } catch {
        // Gracefully keep any embedded text extracted above if rendering/OCR fails.
      }
    }
  } catch (err) {
    const errText = `${err?.name || ''} ${err?.message || ''}`.toLowerCase();
    if (err instanceof PasswordException || errText.includes('password') || errText.includes('encrypted')) {
      throw createParserError(
        422,
        'encrypted_pdf',
        'Password-protected or encrypted PDF files are not supported.'
      );
    }
    if (err instanceof InvalidPDFException || err instanceof FormatError) {
      throw createParserError(422, 'corrupted_pdf', 'The PDF file appears to be corrupted or unreadable.');
    }
    throw createParserError(422, 'pdf_parse_failed', 'Could not read text from this PDF file.');
  } finally {
    await parser.destroy().catch(() => {});
  }

  return {
    parserUsed,
    pageOrSectionCount: totalPages || segments.length,
    segments,
  };
}

async function parseDocx(buffer, filename) {
  let rawText = '';
  try {
    const result = await mammoth.extractRawText({ buffer });
    rawText = typeof result?.value === 'string' ? result.value : '';
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('encrypt') || msg.includes('password')) {
      throw createParserError(
        422,
        'encrypted_office_file',
        'Password-protected DOCX files are not supported.'
      );
    }
    throw createParserError(422, 'docx_parse_failed', 'Could not read text from this DOCX file.');
  }

  const paragraphs = rawText
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const segments = [];
  let sectionIndex = 0;
  let activeHeading = null;
  let bufferLines = [];

  function flushSection() {
    if (bufferLines.length === 0) {
      return;
    }
    sectionIndex += 1;
    const text = bufferLines.join('\n\n').trim();
    if (text) {
      const metadata = {
        source_label: activeHeading
          ? `${filename} — Section ${sectionIndex} (${activeHeading})`
          : `${filename} — Section ${sectionIndex}`,
      };
      if (activeHeading) {
        metadata.section_heading = activeHeading;
      }
      segments.push({ text, metadata });
    }
    bufferLines = [];
  }

  for (const para of paragraphs) {
    const isLikelyHeading =
      !para.includes('\n') &&
      para.length <= 80 &&
      !/[.?!,;]$/.test(para) &&
      (para === para.toUpperCase() || /^[A-Z][^\n]+$/.test(para));

    if (isLikelyHeading && bufferLines.length > 0 && bufferLines.join('\n\n').length > 200) {
      flushSection();
    }
    if (isLikelyHeading) {
      activeHeading = para.slice(0, 80);
    }
    bufferLines.push(para);
    if (bufferLines.join('\n\n').length >= 1600) {
      flushSection();
    }
  }
  flushSection();

  return {
    parserUsed: 'mammoth',
    pageOrSectionCount: segments.length,
    segments,
  };
}

function parseSpreadsheet(buffer, ext, filename) {
  let workbook;
  try {
    if (ext === '.csv' || ext === '.tsv') {
      const decoded = stripBom(buffer.toString('utf8'));
      workbook = XLSX.read(decoded, {
        type: 'string',
        FS: ext === '.tsv' ? '\t' : ',',
        cellDates: true,
        cellFormula: false,
        raw: false,
      });
    } else {
      workbook = XLSX.read(buffer, {
        type: 'buffer',
        cellDates: true,
        cellFormula: false,
      });
    }
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('password') || msg.includes('encrypt')) {
      throw createParserError(
        422,
        'encrypted_spreadsheet',
        'Password-protected spreadsheets are not supported.'
      );
    }
    throw createParserError(422, 'spreadsheet_parse_failed', 'Could not read this spreadsheet file.');
  }

  const sheetNames = Array.isArray(workbook?.SheetNames) ? workbook.SheetNames : [];
  const segments = [];

  for (const sheetName of sheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) {
      continue;
    }

    const rows = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      defval: '',
      blankrows: false,
      raw: false,
    });

    const cappedRows = rows.slice(0, ragConfig.MAX_SHEET_ROWS);
    if (cappedRows.length === 0) {
      continue;
    }

    const headers = cappedRows[0].map((cell) => String(cell ?? '').trim());
    const headerLine = headers.some(Boolean) ? `Columns: ${headers.join(' | ')}` : '';
    const dataRows = cappedRows.slice(1);

    if (dataRows.length === 0) {
      if (headerLine) {
        segments.push({
          text: `Sheet: ${sheetName}\n${headerLine}`,
          metadata: {
            sheet_name: sheetName,
            row_range: '1–1',
            source_label: `${filename} — Sheet "${sheetName}", Rows 1–1`,
          },
        });
      }
      continue;
    }

    const groupSize = ragConfig.SHEET_ROWS_PER_SEGMENT;
    for (let i = 0; i < dataRows.length; i += groupSize) {
      const group = dataRows.slice(i, i + groupSize);
      const startRowNum = i + 2;
      const endRowNum = i + group.length + 1;

      const formattedRows = group.map((row, idx) => {
        const values = Array.isArray(row) ? row : [row];
        const parts = [];
        const maxCols = Math.max(headers.length, values.length);
        for (let col = 0; col < maxCols; col += 1) {
          const val = String(values[col] ?? '').trim();
          if (!val) {
            continue;
          }
          const colLabel = headers[col] || `Col ${col + 1}`;
          parts.push(`${colLabel}: ${val}`);
        }
        return `Row ${startRowNum + idx}: ${parts.join(' | ')}`;
      }).filter((line) => !line.endsWith(': '));

      if (formattedRows.length === 0) {
        continue;
      }

      const contentLines = [`Sheet: ${sheetName}`];
      if (headerLine) {
        contentLines.push(headerLine);
      }
      contentLines.push(...formattedRows);

      const rowRange = `${startRowNum}–${endRowNum}`;
      segments.push({
        text: contentLines.join('\n'),
        metadata: {
          sheet_name: sheetName,
          row_range: rowRange,
          source_label: `${filename} — Sheet "${sheetName}", Rows ${rowRange}`,
        },
      });
    }
  }

  return {
    parserUsed: 'xlsx',
    pageOrSectionCount: sheetNames.length,
    segments,
  };
}

// Walks a preserveOrder fast-xml-parser AST to extract text from named tags while preserving
// paragraph boundaries across nested XML elements.
function collectXmlTextByTags(nodes, textTags, breakTags) {
  const out = [];

  function walk(list) {
    if (!Array.isArray(list)) {
      return;
    }

    for (const node of list) {
      if (!node || typeof node !== 'object') {
        continue;
      }

      for (const [key, value] of Object.entries(node)) {
        if (key === ':@') {
          continue;
        }
        if (key === '#text') {
          out.push(decodeBasicXmlEntities(String(value)));
          continue;
        }
        if (textTags.has(key) && Array.isArray(value)) {
          walk(value);
          continue;
        }
        if (breakTags.has(key)) {
          if (Array.isArray(value)) {
            walk(value);
          }
          out.push('\n');
          continue;
        }
        if (Array.isArray(value)) {
          walk(value);
        }
      }
    }
  }

  walk(nodes);
  return out
    .join('')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function findNodesByTag(nodes, targetTag) {
  const found = [];

  function walk(list) {
    if (!Array.isArray(list)) {
      return;
    }
    for (const node of list) {
      if (!node || typeof node !== 'object') {
        continue;
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === ':@' || key === '#text') {
          continue;
        }
        if (key === targetTag && Array.isArray(value)) {
          found.push(value);
        } else if (Array.isArray(value)) {
          walk(value);
        }
      }
    }
  }

  walk(nodes);
  return found;
}

async function parsePptx(buffer, filename) {
  const { zip, readEntryText } = await loadSafeZip(buffer);
  const xmlParser = createSafeXmlParser({ preserveOrder: true });

  const slideEntries = [];
  zip.forEach((relativePath, entry) => {
    const match = relativePath.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (match && !entry.dir) {
      slideEntries.push({
        slideNumber: Number.parseInt(match[1], 10),
        entry,
      });
    }
  });

  slideEntries.sort((a, b) => a.slideNumber - b.slideNumber);
  const segments = [];

  for (const { slideNumber, entry } of slideEntries) {
    const xml = await readEntryText(entry);
    const ast = xmlParser.parse(xml);
    const textNodes = findNodesByTag(ast, 'a:p');
    const lines = textNodes
      .map((paraNodes) =>
        collectXmlTextByTags(paraNodes, new Set(['a:t', 'a:r', 'a:fld']), new Set(['a:br']))
      )
      .filter(Boolean);

    const slideText = lines.join('\n').trim();
    if (!slideText) {
      continue;
    }

    const title = lines[0]?.slice(0, 120) || null;
    const metadata = {
      slide_number: slideNumber,
      source_label: `${filename} — Slide ${slideNumber}`,
    };
    if (title) {
      metadata.section_heading = title;
    }

    segments.push({ text: slideText, metadata });
  }

  return {
    parserUsed: 'jszip+fast-xml-parser',
    pageOrSectionCount: slideEntries.length,
    segments,
  };
}

async function parseOdp(buffer, filename) {
  const { zip, readEntryText } = await loadSafeZip(buffer);
  const contentEntry = zip.file('content.xml');
  if (!contentEntry) {
    throw createParserError(422, 'invalid_odp', 'ODP file is missing content.xml.');
  }

  const xmlParser = createSafeXmlParser({ preserveOrder: true });
  const xml = await readEntryText(contentEntry);
  const ast = xmlParser.parse(xml);
  const pageNodes = findNodesByTag(ast, 'draw:page');
  const segments = [];

  for (let i = 0; i < pageNodes.length; i += 1) {
    const slideNumber = i + 1;
    const text = collectXmlTextByTags(
      pageNodes[i],
      new Set(['text:span', 'text:a']),
      new Set(['text:p', 'text:h', 'text:line-break'])
    );
    if (!text) {
      continue;
    }

    const firstLine = text.split('\n')[0]?.slice(0, 120) || null;
    const metadata = {
      slide_number: slideNumber,
      source_label: `${filename} — Slide ${slideNumber}`,
    };
    if (firstLine) {
      metadata.section_heading = firstLine;
    }
    segments.push({ text, metadata });
  }

  return {
    parserUsed: 'jszip+fast-xml-parser',
    pageOrSectionCount: pageNodes.length,
    segments,
  };
}

async function parseOdt(buffer, filename) {
  const { zip, readEntryText } = await loadSafeZip(buffer);
  const contentEntry = zip.file('content.xml');
  if (!contentEntry) {
    throw createParserError(422, 'invalid_odt', 'ODT file is missing content.xml.');
  }

  const xmlParser = createSafeXmlParser({ preserveOrder: true });
  const xml = await readEntryText(contentEntry);
  const ast = xmlParser.parse(xml);

  const segments = [];
  let sectionIndex = 0;
  let activeHeading = null;
  let currentLines = [];

  function flush() {
    if (currentLines.length === 0) {
      return;
    }
    sectionIndex += 1;
    const metadata = {
      source_label: activeHeading
        ? `${filename} — Section ${sectionIndex} (${activeHeading})`
        : `${filename} — Section ${sectionIndex}`,
    };
    if (activeHeading) {
      metadata.section_heading = activeHeading;
    }
    segments.push({ text: currentLines.join('\n\n'), metadata });
    currentLines = [];
  }

  function walk(nodes) {
    if (!Array.isArray(nodes)) {
      return;
    }
    for (const node of nodes) {
      if (!node || typeof node !== 'object') {
        continue;
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === ':@' || key === '#text') {
          continue;
        }
        if (key === 'text:h' && Array.isArray(value)) {
          const heading = collectXmlTextByTags(value, new Set(['text:span', 'text:a']), new Set(['text:line-break']));
          if (heading) {
            if (currentLines.length > 0) {
              flush();
            }
            activeHeading = heading.slice(0, 120);
            currentLines.push(heading);
          }
        } else if (key === 'text:p' && Array.isArray(value)) {
          const para = collectXmlTextByTags(value, new Set(['text:span', 'text:a']), new Set(['text:line-break']));
          if (para) {
            currentLines.push(para);
            if (currentLines.join('\n\n').length >= 1600) {
              flush();
            }
          }
        } else if (Array.isArray(value)) {
          walk(value);
        }
      }
    }
  }

  walk(ast);
  flush();

  return {
    parserUsed: 'jszip+fast-xml-parser',
    pageOrSectionCount: segments.length,
    segments,
  };
}

// Pure-JS RTF text extractor that skips font/color/image metadata groups and decodes
// standard hex and Unicode escapes without invoking external binaries.
function parseRtf(buffer, filename) {
  const input = buffer.toString('latin1');
  const skipDestinations = new Set([
    'fonttbl',
    'colortbl',
    'stylesheet',
    'info',
    'pict',
    'object',
    'header',
    'footer',
    'fldinst',
  ]);

  const stack = [];
  let skipDepth = 0;
  let ucSkipCount = 1;
  let out = '';

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];

    if (ch === '{') {
      stack.push({ ucSkipCount, skipping: skipDepth > 0 });
      if (skipDepth > 0) {
        skipDepth += 1;
      }
      continue;
    }

    if (ch === '}') {
      const prev = stack.pop();
      if (skipDepth > 0) {
        skipDepth -= 1;
      }
      if (prev) {
        ucSkipCount = prev.ucSkipCount;
      }
      continue;
    }

    if (ch === '\\') {
      const next = input[i + 1];
      if (!next) {
        break;
      }

      if (next === '*') {
        if (skipDepth === 0) {
          skipDepth = 1;
        }
        i += 1;
        continue;
      }

      if (next === '\\' || next === '{' || next === '}') {
        if (skipDepth === 0) {
          out += next;
        }
        i += 1;
        continue;
      }

      if (next === '\'') {
        const hex = input.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex) && skipDepth === 0) {
          out += Buffer.from(hex, 'hex').toString('latin1');
        }
        i += 3;
        continue;
      }

      if (next === '\n' || next === '\r') {
        if (skipDepth === 0) {
          out += '\n';
        }
        i += 1;
        continue;
      }

      const ctrlMatch = input.slice(i + 1).match(/^([a-zA-Z]+)(-?\d+)? ?/);
      if (ctrlMatch) {
        const word = ctrlMatch[1];
        const param = ctrlMatch[2] !== undefined ? Number.parseInt(ctrlMatch[2], 10) : null;
        i += ctrlMatch[0].length;

        if (skipDepth === 0 && skipDestinations.has(word)) {
          skipDepth = 1;
          continue;
        }

        if (word === 'uc' && Number.isFinite(param)) {
          ucSkipCount = Math.max(0, param);
        } else if (skipDepth === 0) {
          if (word === 'par' || word === 'line' || word === 'sect') {
            out += '\n';
          } else if (word === 'tab') {
            out += '\t';
          } else if (word === 'u' && Number.isFinite(param)) {
            const codeUnit = param < 0 ? param + 65536 : param;
            out += String.fromCharCode(codeUnit);
            i += ucSkipCount;
          }
        }
      }
      continue;
    }

    if (ch !== '\r' && ch !== '\n' && skipDepth === 0) {
      out += ch;
    }
  }

  const cleaned = out.replace(/\n{3,}/g, '\n\n').trim();
  const segments = splitLinesIntoSegments(cleaned, filename);

  return {
    parserUsed: 'rtf-extractor',
    pageOrSectionCount: segments.length,
    segments,
  };
}

function parseJson(buffer, filename) {
  let parsed;
  try {
    parsed = JSON.parse(stripBom(buffer.toString('utf8')));
  } catch {
    throw createParserError(422, 'invalid_json', 'The JSON file contains syntax errors.');
  }

  const pretty = JSON.stringify(parsed, null, 2);
  const segments = splitLinesIntoSegments(pretty, filename);
  return {
    parserUsed: 'json',
    pageOrSectionCount: segments.length,
    segments,
  };
}

function formatXmlObject(value, indent = 0) {
  const pad = '  '.repeat(indent);
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value !== 'object') {
    return decodeBasicXmlEntities(String(value)).trim();
  }
  if (Array.isArray(value)) {
    return value.map((item) => formatXmlObject(item, indent)).filter(Boolean).join('\n');
  }

  const lines = [];
  for (const [key, val] of Object.entries(value)) {
    if (key.startsWith('@_')) {
      lines.push(`${pad}${key.slice(2)}: ${decodeBasicXmlEntities(String(val))}`);
    } else if (key === '#text') {
      const text = decodeBasicXmlEntities(String(val)).trim();
      if (text) {
        lines.push(`${pad}${text}`);
      }
    } else if (typeof val === 'object' && val !== null) {
      const nested = formatXmlObject(val, indent + 1);
      if (nested) {
        lines.push(`${pad}${key}:\n${nested}`);
      }
    } else {
      const text = decodeBasicXmlEntities(String(val)).trim();
      if (text) {
        lines.push(`${pad}${key}: ${text}`);
      }
    }
  }
  return lines.join('\n');
}

function parseXml(buffer, filename) {
  const raw = stripBom(buffer.toString('utf8'));
  const validation = XMLValidator.validate(raw);
  if (validation !== true) {
    throw createParserError(422, 'invalid_xml', 'The XML file is malformed.');
  }

  const parser = createSafeXmlParser({ preserveOrder: false });
  const parsed = parser.parse(raw);
  const formatted = formatXmlObject(parsed);
  const segments = splitLinesIntoSegments(formatted || raw, filename);

  return {
    parserUsed: 'fast-xml-parser',
    pageOrSectionCount: segments.length,
    segments,
  };
}

function parseYaml(buffer, filename) {
  const raw = stripBom(buffer.toString('utf8'));
  let parsed;
  try {
    parsed = YAML.parse(raw);
  } catch {
    throw createParserError(422, 'invalid_yaml', 'The YAML file contains syntax errors.');
  }

  const formatted = typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2);
  const segments = splitLinesIntoSegments(formatted, filename);

  return {
    parserUsed: 'yaml',
    pageOrSectionCount: segments.length,
    segments,
  };
}

function parseHtml(buffer, filename) {
  const raw = stripBom(buffer.toString('utf8'));
  let skipDepth = 0;
  let inHeading = false;
  let currentHeading = '';
  let lastHeading = null;
  let out = '';

  const parser = new htmlparser2.Parser(
    {
      onopentag(name) {
        const tag = name.toLowerCase();
        if (SKIPPED_HTML_TAGS.has(tag)) {
          skipDepth += 1;
          return;
        }
        if (skipDepth > 0) {
          return;
        }
        if (BLOCK_HTML_TAGS.has(tag)) {
          out += '\n';
        }
        if (HEADING_HTML_TAGS.has(tag)) {
          inHeading = true;
          currentHeading = '';
        }
      },
      ontext(text) {
        if (skipDepth > 0) {
          return;
        }
        out += text;
        if (inHeading) {
          currentHeading += text;
        }
      },
      onclosetag(name) {
        const tag = name.toLowerCase();
        if (SKIPPED_HTML_TAGS.has(tag)) {
          skipDepth = Math.max(0, skipDepth - 1);
          return;
        }
        if (skipDepth > 0) {
          return;
        }
        if (HEADING_HTML_TAGS.has(tag)) {
          const heading = currentHeading.replace(/\s+/g, ' ').trim();
          if (heading) {
            lastHeading = heading.slice(0, 120);
          }
          inHeading = false;
          currentHeading = '';
        }
        if (BLOCK_HTML_TAGS.has(tag)) {
          out += '\n';
        }
      },
    },
    { decodeEntities: true }
  );

  parser.write(raw);
  parser.end();

  const cleaned = out
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

  const segments = splitLinesIntoSegments(cleaned, filename, {
    extraMeta: lastHeading ? { section_heading: lastHeading } : {},
  });

  return {
    parserUsed: 'htmlparser2',
    pageOrSectionCount: segments.length,
    segments,
  };
}

async function parseImage(buffer, filename) {
  const [ocrText] = await runLocalOcr([buffer]);
  if (!ocrText) {
    throw createParserError(
      422,
      'empty_ocr_result',
      'No readable text could be detected in this image.'
    );
  }

  return {
    parserUsed: 'tesseract-ocr',
    pageOrSectionCount: 1,
    segments: [
      {
        text: ocrText,
        metadata: {
          page_number: 1,
          ocr_used: true,
          source_label: `${filename} — Image (OCR)`,
        },
      },
    ],
  };
}

// Dispatches validated files to the matching local parser. Never executes uploaded code or
// sends document bytes to third-party OCR APIs.
async function parseDocument({ buffer, ext, filename }) {
  const normalizedExt = String(ext || '').toLowerCase();
  validateExtensionAndMagicBytes(buffer, normalizedExt);

  let result;
  if (normalizedExt === '.pdf') {
    result = await parsePdf(buffer, filename);
  } else if (normalizedExt === '.docx') {
    result = await parseDocx(buffer, filename);
  } else if (SPREADSHEET_EXTENSIONS.has(normalizedExt)) {
    result = parseSpreadsheet(buffer, normalizedExt, filename);
  } else if (normalizedExt === '.pptx') {
    result = await parsePptx(buffer, filename);
  } else if (normalizedExt === '.odp') {
    result = await parseOdp(buffer, filename);
  } else if (normalizedExt === '.odt') {
    result = await parseOdt(buffer, filename);
  } else if (normalizedExt === '.rtf') {
    result = parseRtf(buffer, filename);
  } else if (IMAGE_EXTENSIONS.has(normalizedExt)) {
    result = await parseImage(buffer, filename);
  } else if (normalizedExt === '.json') {
    result = parseJson(buffer, filename);
  } else if (normalizedExt === '.xml') {
    result = parseXml(buffer, filename);
  } else if (normalizedExt === '.yaml' || normalizedExt === '.yml') {
    result = parseYaml(buffer, filename);
  } else if (normalizedExt === '.html' || normalizedExt === '.htm') {
    result = parseHtml(buffer, filename);
  } else if (TEXT_CODE_EXTENSIONS.has(normalizedExt)) {
    const text = stripBom(buffer.toString('utf8'));
    const segments = splitLinesIntoSegments(text, filename, {
      trackMarkdownHeadings: normalizedExt === '.md',
    });
    result = {
      parserUsed: normalizedExt === '.md' ? 'markdown-text' : 'utf8-text',
      pageOrSectionCount: segments.length,
      segments,
    };
  } else {
    throw createParserError(415, 'unsupported_file_type', `Unsupported file type: ${normalizedExt}.`);
  }

  const boundedSegments = applyCharBudget(result.segments);
  if (boundedSegments.length === 0) {
    throw createParserError(
      422,
      'empty_extracted_text',
      'No readable text could be extracted from this file.'
    );
  }

  return {
    parserUsed: result.parserUsed,
    pageOrSectionCount: Math.max(1, Number(result.pageOrSectionCount) || boundedSegments.length),
    segments: boundedSegments,
  };
}

module.exports = {
  createParserError,
  validateExtensionAndMagicBytes,
  parseDocument,
};
