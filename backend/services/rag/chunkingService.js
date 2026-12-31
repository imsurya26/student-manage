const ragConfig = require('../../config/ragConfig');

// Conservative character budgets keep chunks safely inside multilingual MiniLM token limits
// so SentencePiece never silently drops the end of a chunk (especially for Tamil script).
const LATIN_MAX_CHARS = 950;
const LATIN_OVERLAP_CHARS = 150;
const NON_ASCII_MAX_CHARS = 450;
const NON_ASCII_OVERLAP_CHARS = 80;
const NON_ASCII_RATIO_THRESHOLD = 0.2;

function normalizeForDedup(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function getNonAsciiRatio(text) {
  if (!text) {
    return 0;
  }
  let nonAscii = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 127) {
      nonAscii += 1;
    }
  }
  return nonAscii / text.length;
}

// Rough token count estimate accounting for denser subword tokenization in non-ASCII scripts.
function estimateTokens(text) {
  const input = String(text || '');
  let asciiCount = 0;
  let nonAsciiCount = 0;
  for (let i = 0; i < input.length; i += 1) {
    if (input.charCodeAt(i) <= 127) {
      asciiCount += 1;
    } else {
      nonAsciiCount += 1;
    }
  }
  return Math.max(1, Math.ceil(asciiCount / 4 + nonAsciiCount / 1.5));
}

function getChunkLimits(text) {
  if (getNonAsciiRatio(text) >= NON_ASCII_RATIO_THRESHOLD) {
    return {
      maxChars: NON_ASCII_MAX_CHARS,
      overlapChars: NON_ASCII_OVERLAP_CHARS,
    };
  }
  return {
    maxChars: LATIN_MAX_CHARS,
    overlapChars: LATIN_OVERLAP_CHARS,
  };
}

// Finds a natural break near maxChars, preferring paragraphs, headings/functions,
// line breaks, sentence endings, and finally spaces.
function findPreferredSplitEnd(text, start, maxChars) {
  const idealEnd = Math.min(text.length, start + maxChars);
  if (idealEnd >= text.length) {
    return text.length;
  }

  const minBreak = start + Math.floor(maxChars * 0.45);
  const windowText = text.slice(start, idealEnd);

  const paragraphBreak = windowText.lastIndexOf('\n\n');
  if (start + paragraphBreak >= minBreak) {
    return start + paragraphBreak + 2;
  }

  // Prefer breaking right before Markdown headings, code definitions, or table rows.
  const structuralMatches = [
    ...windowText.matchAll(
      /\n(?=(?:#{1,6}\s|(?:async\s+)?function\s+|class\s+|def\s+|export\s+|CREATE\s+|Row\s+\d+:))/g
    ),
  ];
  if (structuralMatches.length > 0) {
    const lastMatch = structuralMatches[structuralMatches.length - 1];
    if (start + lastMatch.index >= minBreak) {
      return start + lastMatch.index + 1;
    }
  }

  const lineBreak = windowText.lastIndexOf('\n');
  if (start + lineBreak >= minBreak) {
    return start + lineBreak + 1;
  }

  const sentenceMatches = [...windowText.matchAll(/[.?!।]\s+/g)];
  if (sentenceMatches.length > 0) {
    const lastSentence = sentenceMatches[sentenceMatches.length - 1];
    const endPos = start + lastSentence.index + lastSentence[0].length;
    if (endPos >= minBreak) {
      return endPos;
    }
  }

  const spaceBreak = windowText.lastIndexOf(' ');
  if (start + spaceBreak >= minBreak) {
    return start + spaceBreak + 1;
  }

  return idealEnd;
}

// Re-aligns overlap starts to a clean word/line boundary when possible so chunks do not
// begin mid-word.
function computeNextStart(text, prevStart, splitEnd, overlapChars) {
  if (splitEnd >= text.length) {
    return text.length;
  }

  const rawNext = Math.max(prevStart + 1, splitEnd - overlapChars);
  const searchLimit = Math.min(splitEnd, rawNext + 40);
  const boundaryIdx = text.slice(rawNext, searchLimit).search(/[\s\n]/);
  if (boundaryIdx >= 0) {
    const aligned = rawNext + boundaryIdx + 1;
    if (aligned < splitEnd) {
      return aligned;
    }
  }

  return rawNext;
}

// Splits a single parser segment into overlapping chunks without inventing page numbers.
function splitSegmentText(text, maxChars, overlapChars) {
  const cleaned = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!cleaned) {
    return [];
  }

  if (cleaned.length <= maxChars) {
    return [cleaned];
  }

  const pieces = [];
  let start = 0;

  while (start < cleaned.length) {
    const end = findPreferredSplitEnd(cleaned, start, maxChars);
    const slice = cleaned.slice(start, end).trim();
    if (slice) {
      pieces.push(slice);
    }

    if (end >= cleaned.length) {
      break;
    }

    const nextStart = computeNextStart(cleaned, start, end, overlapChars);
    start = nextStart > start ? nextStart : end;
  }

  return pieces;
}

// Converts parser segments into deduplicated, metadata-rich chunks capped at MAX_CHUNKS_PER_DOC.
function chunkSegments(segments, filename) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return [];
  }

  const chunks = [];
  const seenNormalized = new Set();
  const maxChunks = ragConfig.MAX_CHUNKS_PER_DOC;

  for (const segment of segments) {
    if (chunks.length >= maxChunks) {
      break;
    }

    const rawText = typeof segment?.text === 'string' ? segment.text.trim() : '';
    if (!rawText) {
      continue;
    }

    const { maxChars, overlapChars } = getChunkLimits(rawText);
    const pieces = splitSegmentText(rawText, maxChars, overlapChars);
    const baseMeta = segment?.metadata && typeof segment.metadata === 'object' ? segment.metadata : {};
    const sourceLabel = baseMeta.source_label || filename || 'Document';

    for (const piece of pieces) {
      if (chunks.length >= maxChunks) {
        break;
      }

      const normalized = normalizeForDedup(piece);
      if (!normalized || seenNormalized.has(normalized)) {
        continue;
      }

      seenNormalized.add(normalized);

      const metadata = {
        ...baseMeta,
        source_label: sourceLabel,
      };

      chunks.push({
        chunk_index: chunks.length,
        content: piece,
        token_estimate: estimateTokens(piece),
        metadata,
      });
    }
  }

  return chunks;
}

module.exports = {
  normalizeForDedup,
  estimateTokens,
  chunkSegments,
};
