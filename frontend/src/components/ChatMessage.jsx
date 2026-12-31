import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AlertCircle, Bot, Check, Copy, RotateCcw, User } from 'lucide-react';

const TOOL_LABELS = {
  get_dashboard_stats: 'Dashboard stats',
  get_department_distribution: 'Department stats',
  get_city_distribution: 'City stats',
  list_students: 'Student list',
  get_student_count: 'Student count',
  count_students: 'Student count',
  search_students: 'Student lookup',
  find_student: 'Student lookup',
  get_student_by_id: 'Student record',
  get_my_student_record: 'My record',
  get_my_record: 'My record',
};

function formatToolLabel(name) {
  if (typeof name !== 'string' || !name.trim()) {
    return null;
  }
  const key = name.trim();
  if (TOOL_LABELS[key]) {
    return TOOL_LABELS[key];
  }
  const readable = key.replace(/[_-]+/g, ' ').trim();
  if (!readable) {
    return null;
  }
  return readable.charAt(0).toUpperCase() + readable.slice(1);
}

function getSafeHref(rawHref) {
  if (typeof rawHref !== 'string') {
    return null;
  }
  const trimmed = rawHref.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function formatMessageTime(isoOrMs) {
  if (!isoOrMs) {
    return '';
  }
  const date = typeof isoOrMs === 'number' ? new Date(isoOrMs) : new Date(String(isoOrMs));
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return '';
  }
}

const MARKDOWN_COMPONENTS = {
  a: ({ node: _node, href, children }) => {
    const safeHref = getSafeHref(href);
    if (!safeHref) {
      return <span className="smd-chat-md-link-disabled">{children}</span>;
    }
    return (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        className="smd-chat-md-link"
      >
        {children}
      </a>
    );
  },
  table: ({ node: _node, children }) => (
    <div className="smd-chat-table-wrap">
      <table className="smd-chat-table">{children}</table>
    </div>
  ),
  pre: ({ node: _node, children }) => (
    <pre className="smd-chat-pre">{children}</pre>
  ),
  code: ({ node: _node, className, children }) => (
    <code className={className ? `smd-chat-code ${className}` : 'smd-chat-code'}>
      {children}
    </code>
  ),
};

export default function ChatMessage({ message, statusText, onRetry }) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isUser = message.role === 'user';
  const toolBadges = useMemo(() => {
    const rawList = Array.isArray(message.toolsUsed) ? message.toolsUsed : [];
    const seen = new Set();
    const labels = [];
    for (const toolName of rawList) {
      const label = formatToolLabel(toolName);
      if (label && !seen.has(label)) {
        seen.add(label);
        labels.push(label);
      }
    }
    return labels;
  }, [message.toolsUsed]);

  const timeLabel = formatMessageTime(message.retrievedAt || message.createdAt);
  const canCopy = !isUser && !message.isStreaming && Boolean(message.content?.trim());
  const canRetry = !isUser && !message.isStreaming && Boolean(message.canRetry && onRetry);

  async function handleCopy() {
    if (!canCopy) {
      return;
    }
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <article
      className={
        isUser
          ? 'smd-chat-msg smd-chat-msg--user'
          : 'smd-chat-msg smd-chat-msg--assistant'
      }
      aria-label={isUser ? 'Your message' : 'Assistant message'}
    >
      <div className="smd-chat-msg__head">
        <span
          className={
            isUser
              ? 'smd-chat-msg__avatar smd-chat-msg__avatar--user'
              : 'smd-chat-msg__avatar smd-chat-msg__avatar--assistant'
          }
          aria-hidden="true"
        >
          {isUser ? <User size={14} strokeWidth={2} /> : <Bot size={14} strokeWidth={2} />}
        </span>
        <span className="smd-chat-msg__author">{isUser ? 'You' : 'Assistant'}</span>
        {timeLabel && <time className="smd-chat-msg__time">{timeLabel}</time>}
      </div>

      <div
        className={
          isUser
            ? 'smd-chat-bubble smd-chat-bubble--user'
            : message.status === 'error'
              ? 'smd-chat-bubble smd-chat-bubble--assistant smd-chat-bubble--error'
              : 'smd-chat-bubble smd-chat-bubble--assistant'
        }
      >
        {isUser ? (
          <p className="smd-chat-user-text">{message.content}</p>
        ) : (
          <>
            {message.content ? (
              <div className="smd-chat-md">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={MARKDOWN_COMPONENTS}
                  urlTransform={(url) => getSafeHref(url) || ''}
                >
                  {message.content}
                </ReactMarkdown>
              </div>
            ) : message.isStreaming ? (
              <div className="smd-chat-thinking" role="status" aria-live="polite">
                <span className="smd-spinner smd-chat-spinner" aria-hidden="true" />
                <span>{statusText || 'Thinking…'}</span>
              </div>
            ) : null}

            {message.isStreaming && message.content && statusText && (
              <p className="smd-chat-status-inline" role="status" aria-live="polite">
                {statusText}
              </p>
            )}

            {message.status === 'error' && message.errorMessage && (
              <div className="smd-chat-error-box" role="alert">
                <AlertCircle size={15} strokeWidth={2} aria-hidden="true" />
                <span>{message.errorMessage}</span>
              </div>
            )}

            {message.status === 'stopped' && (
              <p className="smd-chat-stopped-note">Generation stopped.</p>
            )}
          </>
        )}
      </div>

      {!isUser && (toolBadges.length > 0 || canCopy || canRetry) && (
        <div className="smd-chat-msg__meta">
          {toolBadges.length > 0 && (
            <ul className="smd-chat-tools" aria-label="Data sources used">
              {toolBadges.map((label) => (
                <li key={label} className="smd-chat-tool-badge">
                  {label}
                </li>
              ))}
            </ul>
          )}

          <div className="smd-chat-msg__actions">
            {canRetry && (
              <button
                type="button"
                className="smd-chat-action-btn"
                onClick={() => onRetry(message.id)}
                aria-label="Retry this question"
              >
                <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
                <span>Retry</span>
              </button>
            )}

            {canCopy && (
              <button
                type="button"
                className="smd-chat-action-btn"
                onClick={handleCopy}
                aria-label={copied ? 'Response copied' : 'Copy response'}
              >
                {copied ? (
                  <Check size={13} strokeWidth={2.2} aria-hidden="true" />
                ) : (
                  <Copy size={13} strokeWidth={2} aria-hidden="true" />
                )}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
