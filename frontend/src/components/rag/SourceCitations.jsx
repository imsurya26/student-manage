import { useState } from 'react';
import { ChevronDown, ChevronRight, FileText } from 'lucide-react';

function formatSourceLocation(citation) {
  if (typeof citation?.sourceLabel === 'string' && citation.sourceLabel.trim()) {
    return citation.sourceLabel.trim();
  }

  const meta = citation?.metadata;
  if (!meta || typeof meta !== 'object') {
    return '';
  }
  if (Number.isFinite(Number(meta.page))) {
    return `Page ${meta.page}`;
  }
  if (typeof meta.sheet === 'string' && meta.sheet.trim()) {
    if (meta.rowStart != null && meta.rowEnd != null) {
      return `Sheet ${meta.sheet}, rows ${meta.rowStart}-${meta.rowEnd}`;
    }
    return `Sheet ${meta.sheet}`;
  }
  if (Number.isFinite(Number(meta.slide))) {
    return `Slide ${meta.slide}`;
  }
  if (Number.isFinite(Number(meta.lineStart)) && Number.isFinite(Number(meta.lineEnd))) {
    return `Lines ${meta.lineStart}-${meta.lineEnd}`;
  }
  if (typeof meta.section === 'string' && meta.section.trim()) {
    return `Section ${meta.section}`;
  }
  return '';
}

function formatScore(score) {
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0) {
    return null;
  }
  const percent = score <= 1 ? Math.round(score * 100) : Math.round(Math.min(score, 100));
  return `${percent}% match`;
}

export default function SourceCitations({ citations }) {
  const [expandedKeys, setExpandedKeys] = useState(() => new Set());

  if (!Array.isArray(citations) || citations.length === 0) {
    return null;
  }

  function toggleCitation(key) {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  return (
    <section className="smd-rag-citations" aria-label="Source citations">
      <p className="smd-rag-citations__heading">
        Sources ({citations.length})
      </p>

      <ul className="smd-rag-citations__list">
        {citations.map((citation, idx) => {
          const itemKey = citation.chunkId || `${citation.documentId || 'doc'}-${citation.index ?? idx}`;
          const isExpanded = expandedKeys.has(itemKey);
          const displayIndex = citation.index ?? idx + 1;
          const location = formatSourceLocation(citation);
          const scoreLabel = formatScore(citation.score);
          const panelId = `smd-rag-citation-panel-${String(itemKey).replace(/[^a-zA-Z0-9_-]/g, '')}`;
          const hasExcerpt = typeof citation.excerpt === 'string' && citation.excerpt.trim().length > 0;

          return (
            <li key={itemKey} className="smd-rag-citation">
              <button
                type="button"
                className="smd-rag-citation__toggle"
                aria-expanded={isExpanded}
                aria-controls={hasExcerpt ? panelId : undefined}
                disabled={!hasExcerpt}
                onClick={() => toggleCitation(itemKey)}
              >
                <span className="smd-rag-citation__index">[{displayIndex}]</span>
                <FileText size={14} strokeWidth={1.9} className="smd-rag-citation__icon" aria-hidden="true" />
                <span className="smd-rag-citation__copy">
                  <span className="smd-rag-citation__filename">
                    {citation.filename || 'Document'}
                  </span>
                  {location && (
                    <span className="smd-rag-citation__location">{location}</span>
                  )}
                </span>
                {scoreLabel && (
                  <span className="smd-rag-citation__score">{scoreLabel}</span>
                )}
                {hasExcerpt && (
                  <span className="smd-rag-citation__chevron" aria-hidden="true">
                    {isExpanded ? (
                      <ChevronDown size={15} strokeWidth={2} />
                    ) : (
                      <ChevronRight size={15} strokeWidth={2} />
                    )}
                  </span>
                )}
              </button>

              {hasExcerpt && isExpanded && (
                <div id={panelId} className="smd-rag-citation__body">
                  <blockquote className="smd-rag-citation__excerpt">
                    {citation.excerpt}
                  </blockquote>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
