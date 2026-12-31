import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  BookOpen,
  Bot,
  Check,
  Copy,
  FileSearch,
  RotateCcw,
  SendHorizontal,
  Square,
  User,
} from 'lucide-react';
import SourceCitations from './SourceCitations';

const MAX_QUESTION_LENGTH = 2000;
const NEAR_BOTTOM_THRESHOLD = 90;

const STUDY_TOOLS = [
  {
    id: 'summarize',
    label: 'Summarize',
    prompt: 'Summarize the selected documents clearly with the main ideas and citations.',
  },
  {
    id: 'study_notes',
    label: 'Study Notes',
    prompt: 'Create structured, exam-ready study notes from the selected documents with headings and bullet points.',
  },
  {
    id: 'revision_qa',
    label: 'Revision Q&A',
    prompt: 'Generate concise revision questions and grounded answers from the selected documents.',
  },
  {
    id: 'explain_simply',
    label: 'Explain Simply',
    prompt: 'Explain the key concepts in the selected documents in plain, beginner-friendly language.',
  },
  {
    id: 'compare',
    label: 'Compare',
    prompt: 'Compare and contrast the main themes, concepts, or viewpoints across the selected documents.',
  },
  {
    id: 'flashcards',
    label: 'Flashcards',
    prompt: 'Create question-and-answer flashcards from the selected documents for quick recall.',
  },
  {
    id: 'practice_quiz',
    label: 'Practice Quiz',
    prompt: 'Create a short practice quiz with answers and brief explanations grounded in the selected documents.',
  },
  {
    id: 'key_definitions',
    label: 'Key Definitions',
    prompt: 'List the important terms and their definitions directly supported by the selected documents.',
  },
  {
    id: 'key_topics',
    label: 'Key Topics',
    prompt: 'Extract the key topics and subtopics covered across the selected documents.',
  },
  {
    id: 'study_plan',
    label: 'Study Plan',
    prompt: 'Organize the material in the selected documents into a practical step-by-step study plan.',
  },
];

const STARTER_QUESTIONS = [
  'Summarize the selected documents.',
  'Explain the important concepts.',
  'Compare these two documents.',
  'Generate questions and answers from this material.',
  'What are the key findings?',
  'இந்த ஆவணத்தின் முக்கிய கருத்துகளை தமிழில் விளக்குக.',
];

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
    <div className="smd-rag-table-wrap">
      <table className="smd-rag-table">{children}</table>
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

function RagMessageItem({ message, onRetry }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const isUser = message.role === 'user';
  const timeLabel = formatMessageTime(message.retrievedAt || message.createdAt);
  const canCopy = !isUser && !message.isLoading && Boolean(message.content?.trim());
  const canRetry = !isUser && !message.isLoading && Boolean(message.canRetry && onRetry);

  async function handleCopy() {
    if (!canCopy) {
      return;
    }
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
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
      aria-label={isUser ? 'Your question' : 'Document assistant answer'}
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
        <span className="smd-chat-msg__author">
          {isUser ? 'You' : 'RAG Assistant'}
        </span>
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
            {message.isLoading ? (
              <div className="smd-chat-thinking" role="status" aria-live="polite">
                <span className="smd-spinner smd-chat-spinner" aria-hidden="true" />
                <span>Searching selected documents and generating answer…</span>
              </div>
            ) : message.content ? (
              <div className="smd-chat-md">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={MARKDOWN_COMPONENTS}
                  urlTransform={(url) => getSafeHref(url) || ''}
                >
                  {message.content}
                </ReactMarkdown>
              </div>
            ) : null}

            {!message.isLoading && message.insufficientEvidence && (
              <div className="smd-rag-insufficient" role="status">
                <AlertCircle size={14} strokeWidth={2} aria-hidden="true" />
                <span>Insufficient evidence found in the selected documents for parts of this question.</span>
              </div>
            )}

            {message.status === 'error' && message.errorMessage && (
              <div className="smd-chat-error-box" role="alert">
                <AlertCircle size={15} strokeWidth={2} aria-hidden="true" />
                <span>{message.errorMessage}</span>
              </div>
            )}

            {message.status === 'stopped' && (
              <p className="smd-chat-stopped-note">Request cancelled.</p>
            )}

            {!message.isLoading && Array.isArray(message.citations) && message.citations.length > 0 && (
              <SourceCitations citations={message.citations} />
            )}
          </>
        )}
      </div>

      {!isUser && !message.isLoading && (message.retrievedCount > 0 || canCopy || canRetry) && (
        <div className="smd-chat-msg__meta">
          {message.retrievedCount > 0 && (
            <span className="smd-chat-tool-badge">
              {message.retrievedCount} {message.retrievedCount === 1 ? 'excerpt' : 'excerpts'} retrieved
            </span>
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

export default function RagChat({
  messages,
  draft,
  onDraftChange,
  onSend,
  onStop,
  onRetryMessage,
  onNewChat,
  isSending,
  selectedCount,
  readyCount,
  ragConfigured,
  ragModel,
  statusLoading,
  statusError,
  onRetryStatus,
  onOpenKnowledgeBase,
}) {
  const scrollAreaRef = useRef(null);
  const textareaRef = useRef(null);
  const isNearBottomRef = useRef(true);

  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el) {
      return;
    }
    if (isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, isSending]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [draft]);

  function handleTranscriptScroll() {
    const el = scrollAreaRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom <= NEAR_BOTTOM_THRESHOLD;
  }

  function handleKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSubmit) {
        onSend(draft);
      }
    }
  }

  const isConfigured = ragConfigured === true;
  const isUnconfigured = ragConfigured === false;
  const hasSelection = selectedCount > 0;
  const composerDisabled =
    isSending || statusLoading || isUnconfigured || Boolean(statusError) || !hasSelection;
  const charCount = draft.length;
  const nearCharLimit = charCount >= 1850;
  const canSubmit =
    !composerDisabled && isConfigured && draft.trim().length > 0 && charCount <= MAX_QUESTION_LENGTH;

  return (
    <section className="smd-rag-chat" aria-labelledby="smd-rag-chat-title">
      <header className="smd-rag-chat__header">
        <div className="smd-rag-chat__title-group">
          <div className="smd-rag-chat__heading-row">
            <h1 id="smd-rag-chat-title" className="smd-rag-chat__title">
              RAG Document Assistant
            </h1>
            <span
              className={
                hasSelection
                  ? 'smd-rag-count-badge smd-rag-count-badge--active'
                  : 'smd-rag-count-badge'
              }
            >
              {selectedCount} selected
            </span>
          </div>
          <div className="smd-rag-chat__meta">
            <span className="smd-chat-pill">Grounded citations</span>
            {isConfigured && ragModel && (
              <span className="smd-chat-model" title={ragModel}>
                {ragModel}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          className="smd-btn smd-btn--secondary smd-btn--sm"
          onClick={onNewChat}
          disabled={messages.length === 0 && !isSending}
        >
          <RotateCcw size={14} strokeWidth={2} aria-hidden="true" />
          <span>New Chat</span>
        </button>
      </header>

      <div className="smd-rag-chat__body">
        {statusLoading && (
          <div className="smd-chat-notice" role="status" aria-live="polite">
            <span className="smd-spinner smd-chat-spinner" aria-hidden="true" />
            <span>Checking RAG assistant availability…</span>
          </div>
        )}

        {isUnconfigured && !statusLoading && (
          <div className="smd-chat-notice smd-chat-notice--warning" role="status">
            <AlertCircle size={16} strokeWidth={2} aria-hidden="true" />
            <p>
              RAG chat is not configured yet. Add{' '}
              <code className="smd-chat-code">GROQ_API_KEY</code> to{' '}
              <code className="smd-chat-code">backend/.env</code> and restart the backend server.
            </p>
          </div>
        )}

        {statusError && !statusLoading && (
          <div className="smd-chat-notice smd-chat-notice--error" role="alert">
            <AlertCircle size={16} strokeWidth={2} aria-hidden="true" />
            <div className="smd-chat-notice__stack">
              <p>{statusError}</p>
              <button type="button" className="smd-chat-action-btn" onClick={onRetryStatus}>
                <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
                <span>Retry check</span>
              </button>
            </div>
          </div>
        )}

        {!statusLoading && !isUnconfigured && !statusError && !hasSelection && (
          <div className="smd-rag-selection-notice" role="status">
            <FileSearch size={16} strokeWidth={2} aria-hidden="true" />
            <div className="smd-rag-selection-notice__copy">
              <p>
                {readyCount > 0
                  ? 'Select at least one Ready document in the Knowledge Base to start asking questions.'
                  : 'Upload a document and wait until its status is Ready, then select it to ask questions.'}
              </p>
              <button
                type="button"
                className="smd-btn smd-btn--secondary smd-btn--sm smd-rag-mobile-open-btn"
                onClick={onOpenKnowledgeBase}
              >
                <BookOpen size={14} strokeWidth={2} aria-hidden="true" />
                <span>Open Knowledge Base</span>
              </button>
            </div>
          </div>
        )}

        <div
          ref={scrollAreaRef}
          className="smd-rag-chat__transcript"
          onScroll={handleTranscriptScroll}
        >
          <div className="smd-rag-chat__transcript-inner">
            {messages.length === 0 ? (
              <section className="smd-chat-empty" aria-label="Starter questions">
                <p className="smd-chat-empty__lead">
                  Ask questions in English or Tamil about your selected documents. Answers include expandable citations and session history clears when you sign out.
                </p>

                <div className="smd-rag-starters">
                  {STARTER_QUESTIONS.map((question) => (
                    <button
                      key={question}
                      type="button"
                      className="smd-chat-starter"
                      disabled={composerDisabled || !isConfigured}
                      onClick={() => onSend(question)}
                    >
                      {question}
                    </button>
                  ))}
                </div>
              </section>
            ) : (
              messages.map((message) => (
                <RagMessageItem
                  key={message.id}
                  message={message}
                  onRetry={onRetryMessage}
                />
              ))
            )}
          </div>
        </div>
      </div>

      <footer className="smd-chat-footer">
        {hasSelection && isConfigured && !statusLoading && !statusError && (
          <div className="sis-rag-actions" role="group" aria-label="Study tools">
            <span className="sis-rag-actions__label">Study Tools</span>
            <div className="sis-rag-actions__pills">
              {STUDY_TOOLS.map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  className="sis-rag-action-pill"
                  disabled={composerDisabled || !isConfigured}
                  onClick={() => onSend(tool.prompt, tool.id)}
                >
                  {tool.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <form
          className="smd-chat-composer"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) {
              onSend(draft);
            }
          }}
        >
          <label htmlFor="smd-rag-input" className="sr-only">
            Ask a question about selected documents
          </label>
          <textarea
            ref={textareaRef}
            id="smd-rag-input"
            className="smd-chat-input"
            rows={1}
            maxLength={MAX_QUESTION_LENGTH}
            value={draft}
            disabled={composerDisabled}
            placeholder={
              isUnconfigured
                ? 'Configure GROQ_API_KEY in backend/.env to start'
                : !hasSelection
                  ? 'Select a Ready document first…'
                  : 'Ask about selected documents…'
            }
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={handleKeyDown}
          />

          <div className="smd-chat-composer__bar">
            <span
              className={
                nearCharLimit
                  ? 'smd-chat-counter smd-chat-counter--warn'
                  : 'smd-chat-counter'
              }
              aria-live={nearCharLimit ? 'polite' : 'off'}
            >
              {charCount} / {MAX_QUESTION_LENGTH}
            </span>

            <div className="smd-chat-composer__actions">
              {isSending ? (
                <button
                  type="button"
                  className="smd-chat-send smd-chat-send--stop"
                  onClick={onStop}
                  aria-label="Cancel request"
                >
                  <Square size={13} strokeWidth={2.2} aria-hidden="true" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  className="smd-chat-send"
                  disabled={!canSubmit}
                  aria-label="Send question"
                >
                  <SendHorizontal size={15} strokeWidth={2} aria-hidden="true" />
                  <span>Send</span>
                </button>
              )}
            </div>
          </div>
        </form>
      </footer>
    </section>
  );
}
