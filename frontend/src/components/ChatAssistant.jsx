import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  Maximize2,
  MessageSquare,
  Minimize2,
  RotateCcw,
  SendHorizontal,
  Square,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { fetchChatStatus, streamChat } from '../services/chatApi';
import ChatMessage from './ChatMessage';

const MAX_MESSAGE_LENGTH = 1000;
const NEAR_BOTTOM_THRESHOLD = 80;

const ADMIN_STARTERS = [
  'How many students are currently registered?',
  'Show student distribution by department.',
  'Summarize dashboard statistics.',
  'Show student distribution by city.',
  'Find a student by name.',
];

const STUDENT_STARTERS = [
  'Show my student record.',
  'What department and city are listed for me?',
  'What information can you help me with?',
];

function createMessageId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildApiMessages(messageList) {
  return messageList
    .filter(
      (msg) =>
        (msg.role === 'user' || msg.role === 'assistant') &&
        msg.status !== 'error' &&
        typeof msg.content === 'string' &&
        msg.content.trim().length > 0
    )
    .map((msg) => ({
      role: msg.role,
      content: msg.content.trim(),
    }));
}

function appendUniqueTool(list, name) {
  if (typeof name !== 'string' || !name.trim()) {
    return list;
  }
  const trimmed = name.trim();
  if (list.includes(trimmed)) {
    return list;
  }
  return [...list, trimmed];
}

export default function ChatAssistant({ mode = 'drawer' }) {
  const isPageMode = mode === 'page';
  const { accessToken, user, profile, isAdmin, isAuthenticated } = useAuth();
  const userKey = isAuthenticated ? user?.id || profile?.id || null : null;

  const [isOpen, setIsOpen] = useState(isPageMode);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 640px)').matches
      : false
  );

  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [isScrolledUp, setIsScrolledUp] = useState(false);

  const [chatStatus, setChatStatus] = useState(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState('');

  const messagesRef = useRef(messages);
  const accessTokenRef = useRef(accessToken);
  const launcherRef = useRef(null);
  const closeBtnRef = useRef(null);
  const textareaRef = useRef(null);
  const scrollAreaRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const wasOpenRef = useRef(false);
  const prevUserKeyRef = useRef(userKey);
  const streamAbortRef = useRef(null);
  const statusAbortRef = useRef(null);
  const statusFetchedForRef = useRef(null);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(max-width: 640px)');
    const handleChange = (event) => {
      setIsMobile(event.matches);
    };
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  const abortStream = useCallback(() => {
    if (streamAbortRef.current) {
      streamAbortRef.current.abort();
      streamAbortRef.current = null;
    }
  }, []);

  const abortStatusCheck = useCallback(() => {
    if (statusAbortRef.current) {
      statusAbortRef.current.abort();
      statusAbortRef.current = null;
    }
  }, []);

  // Session-scoped history: wipe all private chat state when signed out or user switches.
  useEffect(() => {
    if (prevUserKeyRef.current !== userKey) {
      abortStream();
      abortStatusCheck();
      prevUserKeyRef.current = userKey;
      statusFetchedForRef.current = null;
      setMessages([]);
      setDraft('');
      setIsStreaming(false);
      setStatusText('');
      setIsScrolledUp(false);
      setChatStatus(null);
      setStatusLoading(false);
      setStatusError('');
      setIsOpen(isPageMode);
      setIsFullscreen(false);
    }
  }, [userKey, isPageMode, abortStream, abortStatusCheck]);

  useEffect(() => {
    return () => {
      abortStream();
      abortStatusCheck();
    };
  }, [abortStream, abortStatusCheck]);

  const checkStatus = useCallback(async () => {
    const token = accessTokenRef.current;
    if (!token || !userKey) {
      return;
    }

    abortStatusCheck();
    const controller = new AbortController();
    statusAbortRef.current = controller;
    setStatusLoading(true);
    setStatusError('');

    try {
      const nextStatus = await fetchChatStatus(token, { signal: controller.signal });
      if (statusAbortRef.current !== controller || controller.signal.aborted) {
        return;
      }
      setChatStatus(nextStatus);
      statusFetchedForRef.current = userKey;
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        return;
      }
      if (statusAbortRef.current === controller) {
        setStatusError(err?.message || 'Unable to verify assistant availability right now.');
        setChatStatus(null);
      }
    } finally {
      if (statusAbortRef.current === controller) {
        statusAbortRef.current = null;
        setStatusLoading(false);
      }
    }
  }, [userKey, abortStatusCheck]);

  useEffect(() => {
    if ((isPageMode || isOpen) && userKey && statusFetchedForRef.current !== userKey && !statusLoading && !statusError) {
      checkStatus();
    }
  }, [isPageMode, isOpen, userKey, statusLoading, statusError, checkStatus]);

  // Focus management: focus composer/close on open, return focus to launcher on close (drawer mode only).
  useEffect(() => {
    if (isPageMode) {
      return;
    }
    if (isOpen && !wasOpenRef.current) {
      requestAnimationFrame(() => {
        if (textareaRef.current && !textareaRef.current.disabled) {
          textareaRef.current.focus();
        } else {
          closeBtnRef.current?.focus();
        }
      });
    } else if (!isOpen && wasOpenRef.current) {
      requestAnimationFrame(() => {
        launcherRef.current?.focus();
      });
    }
    wasOpenRef.current = isOpen;
  }, [isPageMode, isOpen]);

  // Escape stops active generation first; otherwise closes the drawer panel.
  useEffect(() => {
    if (!isPageMode && !isOpen) {
      return undefined;
    }

    function handleKeyDown(event) {
      if (event.key !== 'Escape') {
        return;
      }
      if (isStreaming) {
        event.preventDefault();
        event.stopPropagation();
        abortStream();
      } else if (!isPageMode) {
        event.preventDefault();
        event.stopPropagation();
        setIsOpen(false);
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isPageMode, isOpen, isStreaming, abortStream]);

  // Auto-scroll only when the user is already near the bottom.
  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el || (!isPageMode && !isOpen)) {
      return;
    }
    if (isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, statusText, isPageMode, isOpen, isStreaming]);

  // Auto-size textarea smoothly up to CSS max-height.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [draft, isPageMode, isOpen]);

  function handleTranscriptScroll() {
    const el = scrollAreaRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= NEAR_BOTTOM_THRESHOLD;
    isNearBottomRef.current = nearBottom;
    setIsScrolledUp(!nearBottom);
  }

  function scrollToLatest() {
    const el = scrollAreaRef.current;
    if (!el) {
      return;
    }
    isNearBottomRef.current = true;
    el.scrollTop = el.scrollHeight;
    setIsScrolledUp(false);
  }

  function updateAssistantMessage(assistantId, updater) {
    setMessages((prev) =>
      prev.map((msg) => (msg.id === assistantId ? updater(msg) : msg))
    );
  }

  async function runStreamTurn({ apiMessages, assistantId }) {
    const token = accessTokenRef.current;
    if (!token) {
      updateAssistantMessage(assistantId, (msg) => ({
        ...msg,
        isStreaming: false,
        status: 'error',
        errorMessage: 'Your session has expired. Please sign in again.',
        canRetry: false,
      }));
      return;
    }

    abortStream();
    const controller = new AbortController();
    streamAbortRef.current = controller;
    setIsStreaming(true);
    setStatusText('Sending question…');

    let sawTerminalEvent = false;

    try {
      await streamChat({
        messages: apiMessages,
        accessToken: token,
        signal: controller.signal,
        onEvent(eventName, data) {
          if (streamAbortRef.current !== controller) {
            return;
          }

          if (eventName === 'status') {
            if (typeof data?.message === 'string') {
              setStatusText(data.message);
            }
            return;
          }

          if (eventName === 'tool') {
            if (typeof data?.name === 'string' && data.name.trim()) {
              updateAssistantMessage(assistantId, (msg) => ({
                ...msg,
                toolsUsed: appendUniqueTool(msg.toolsUsed || [], data.name),
              }));
            }
            return;
          }

          if (eventName === 'delta') {
            if (typeof data?.text === 'string' && data.text.length > 0) {
              setStatusText('');
              updateAssistantMessage(assistantId, (msg) => ({
                ...msg,
                content: `${msg.content || ''}${data.text}`,
              }));
            }
            return;
          }

          if (eventName === 'meta') {
            updateAssistantMessage(assistantId, (msg) => {
              let nextTools = msg.toolsUsed || [];
              if (Array.isArray(data?.tools_used)) {
                for (const toolName of data.tools_used) {
                  nextTools = appendUniqueTool(nextTools, toolName);
                }
              }
              return {
                ...msg,
                model: typeof data?.model === 'string' ? data.model : msg.model,
                retrievedAt:
                  typeof data?.retrieved_at === 'string' ? data.retrieved_at : msg.retrievedAt,
                toolsUsed: nextTools,
              };
            });
            return;
          }

          if (eventName === 'error') {
            sawTerminalEvent = true;
            setStatusText('');
            updateAssistantMessage(assistantId, (msg) => ({
              ...msg,
              isStreaming: false,
              status: 'error',
              errorMessage:
                typeof data?.message === 'string' && data.message.trim()
                  ? data.message.trim()
                  : 'The assistant encountered an error while answering.',
              canRetry: data?.retryable !== false,
            }));
            return;
          }

          if (eventName === 'done') {
            sawTerminalEvent = true;
            setStatusText('');
            updateAssistantMessage(assistantId, (msg) => ({
              ...msg,
              isStreaming: false,
              status: msg.status === 'error' ? 'error' : 'complete',
            }));
          }
        },
      });

      if (!sawTerminalEvent && streamAbortRef.current === controller) {
        updateAssistantMessage(assistantId, (msg) => ({
          ...msg,
          isStreaming: false,
          status: msg.status === 'error' ? 'error' : 'complete',
        }));
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        updateAssistantMessage(assistantId, (msg) => ({
          ...msg,
          isStreaming: false,
          status: 'stopped',
          canRetry: true,
        }));
        return;
      }

      if (streamAbortRef.current === controller) {
        const isAuthFailure = err?.status === 401 || err?.status === 403;
        updateAssistantMessage(assistantId, (msg) => ({
          ...msg,
          isStreaming: false,
          status: 'error',
          errorMessage: err?.message || 'Unable to reach the assistant. Please try again.',
          canRetry: !isAuthFailure && err?.retryable !== false,
        }));
      }
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
        setIsStreaming(false);
        setStatusText('');
      }
    }
  }

  const isConfigured = chatStatus?.configured === true;
  const isUnconfigured = chatStatus?.configured === false;
  const composerDisabled = isStreaming || statusLoading || isUnconfigured || Boolean(statusError);

  async function handleSend(rawText) {
    const text = (typeof rawText === 'string' ? rawText : draft).trim();
    if (!text || text.length > MAX_MESSAGE_LENGTH || composerDisabled || !isConfigured) {
      return;
    }

    const userMessage = {
      id: createMessageId('user'),
      role: 'user',
      content: text,
      createdAt: Date.now(),
      status: 'complete',
    };

    const assistantId = createMessageId('assistant');
    const assistantPlaceholder = {
      id: assistantId,
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      status: 'streaming',
      isStreaming: true,
      toolsUsed: [],
    };

    const apiMessages = buildApiMessages([...messagesRef.current, userMessage]);

    isNearBottomRef.current = true;
    setIsScrolledUp(false);
    setDraft('');
    setMessages((prev) => [...prev, userMessage, assistantPlaceholder]);

    await runStreamTurn({ apiMessages, assistantId });
  }

  async function handleRetry(assistantId) {
    if (isStreaming || !isConfigured) {
      return;
    }
    const current = messagesRef.current;
    const targetIndex = current.findIndex((msg) => msg.id === assistantId);
    if (targetIndex === -1) {
      return;
    }

    const priorMessages = current.slice(0, targetIndex);
    const hasPrecedingUser = priorMessages.some((msg) => msg.role === 'user');
    if (!hasPrecedingUser) {
      return;
    }

    const apiMessages = buildApiMessages(priorMessages);
    if (apiMessages.length === 0) {
      return;
    }

    isNearBottomRef.current = true;
    setIsScrolledUp(false);
    updateAssistantMessage(assistantId, (msg) => ({
      ...msg,
      content: '',
      status: 'streaming',
      isStreaming: true,
      errorMessage: '',
      canRetry: false,
      toolsUsed: [],
      retrievedAt: null,
    }));

    await runStreamTurn({ apiMessages, assistantId });
  }

  function handleNewConversation() {
    abortStream();
    setIsStreaming(false);
    setStatusText('');
    setMessages([]);
    setDraft('');
    setIsScrolledUp(false);
    isNearBottomRef.current = true;
    requestAnimationFrame(() => {
      if (textareaRef.current && !textareaRef.current.disabled) {
        textareaRef.current.focus();
      }
    });
  }

  function handleComposerKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      handleSend(draft);
    }
  }

  if (!isAuthenticated || !userKey) {
    return null;
  }

  const starterQuestions = isAdmin ? ADMIN_STARTERS : STUDENT_STARTERS;
  const charCount = draft.length;
  const nearCharLimit = charCount >= 950;
  const canSubmit = !composerDisabled && isConfigured && draft.trim().length > 0 && charCount <= MAX_MESSAGE_LENGTH;
  const showJumpToLatest = isScrolledUp && isStreaming && messages.length > 0;

  const panelVisible = isPageMode || isOpen;

  return (
    <div className={isPageMode ? 'smd-chat-root smd-chat-root--page' : 'smd-chat-root'}>
      {!isPageMode && !isOpen && (
        <button
          ref={launcherRef}
          type="button"
          className="smd-chat-launcher"
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-controls="smd-chat-panel"
          aria-label="Open Student Intelligence Assistant"
          onClick={() => setIsOpen(true)}
        >
          <MessageSquare size={18} strokeWidth={2} aria-hidden="true" />
          <span>Assistant</span>
        </button>
      )}

      {panelVisible && (
        <>
          {!isPageMode && (isFullscreen || isMobile) && (
            <div
              className="smd-chat-backdrop"
              aria-hidden="true"
              onClick={() => {
                if (!isStreaming) {
                  setIsOpen(false);
                }
              }}
            />
          )}

          <aside
            id="smd-chat-panel"
            role={isPageMode ? 'region' : 'dialog'}
            aria-modal={isPageMode ? undefined : isFullscreen || isMobile}
            aria-labelledby="smd-chat-title"
            className={
              isPageMode
                ? 'smd-chat-panel smd-chat-panel--page'
                : isFullscreen
                  ? 'smd-chat-panel smd-chat-panel--fullscreen'
                  : 'smd-chat-panel'
            }
          >
            <header className="smd-chat-header">
              <div className="smd-chat-header__copy">
                {isPageMode ? (
                  <h1 id="smd-chat-title" className="smd-chat-header__title smd-chat-header__title--page">
                    Student Intelligence Assistant
                  </h1>
                ) : (
                  <h2 id="smd-chat-title" className="smd-chat-header__title">
                    Student Intelligence Assistant
                  </h2>
                )}
                <div className="smd-chat-header__meta">
                  <span className="smd-chat-pill">Read-only</span>
                  {isConfigured && chatStatus.model && (
                    <span className="smd-chat-model" title={chatStatus.model}>
                      {chatStatus.model}
                    </span>
                  )}
                </div>
              </div>

              <div className="smd-chat-header__actions">
                <button
                  type="button"
                  className="smd-chat-icon-btn"
                  onClick={handleNewConversation}
                  disabled={messages.length === 0 && !isStreaming}
                  aria-label="New conversation"
                  title="New conversation"
                >
                  <RotateCcw size={16} strokeWidth={2} aria-hidden="true" />
                </button>

                {!isPageMode && (
                  <button
                    type="button"
                    className="smd-chat-icon-btn smd-chat-fullscreen-btn"
                    onClick={() => setIsFullscreen((prev) => !prev)}
                    aria-label={isFullscreen ? 'Exit full screen' : 'Expand to full screen'}
                    title={isFullscreen ? 'Exit full screen' : 'Expand to full screen'}
                  >
                    {isFullscreen ? (
                      <Minimize2 size={16} strokeWidth={2} aria-hidden="true" />
                    ) : (
                      <Maximize2 size={16} strokeWidth={2} aria-hidden="true" />
                    )}
                  </button>
                )}

                {!isPageMode && (
                  <button
                    ref={closeBtnRef}
                    type="button"
                    className="smd-chat-icon-btn"
                    onClick={() => setIsOpen(false)}
                    aria-label="Close assistant"
                    title="Close"
                  >
                    <X size={18} strokeWidth={2} aria-hidden="true" />
                  </button>
                )}
              </div>
            </header>

            <div className="smd-chat-body">
              {statusLoading && (
                <div className="smd-chat-notice" role="status" aria-live="polite">
                  <span className="smd-spinner smd-chat-spinner" aria-hidden="true" />
                  <span>Checking assistant availability…</span>
                </div>
              )}

              {isUnconfigured && !statusLoading && (
                <div className="smd-chat-notice smd-chat-notice--warning" role="status">
                  <AlertCircle size={16} strokeWidth={2} aria-hidden="true" />
                  <p>
                    The assistant is not configured yet. Add{' '}
                    <code className="smd-chat-code">GROQ_API_KEY</code> to{' '}
                    <code className="smd-chat-code">backend/.env</code> and restart the backend
                    server to enable live answers.
                  </p>
                </div>
              )}

              {statusError && !statusLoading && (
                <div className="smd-chat-notice smd-chat-notice--error" role="alert">
                  <AlertCircle size={16} strokeWidth={2} aria-hidden="true" />
                  <div className="smd-chat-notice__stack">
                    <p>{statusError}</p>
                    <button
                      type="button"
                      className="smd-chat-action-btn"
                      onClick={checkStatus}
                    >
                      <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
                      <span>Retry check</span>
                    </button>
                  </div>
                </div>
              )}

              <div
                ref={scrollAreaRef}
                className="smd-chat-transcript"
                onScroll={handleTranscriptScroll}
              >
                <div className="smd-chat-transcript__inner">
                  {messages.length === 0 ? (
                    <section className="smd-chat-empty" aria-label="Suggested questions">
                      <p className="smd-chat-empty__lead">
                        Ask read-only questions about the student records you are authorized to
                        view. Conversations stay in this session only.
                      </p>

                      <div className="smd-chat-starters">
                        {starterQuestions.map((question) => (
                          <button
                            key={question}
                            type="button"
                            className="smd-chat-starter"
                            disabled={!isConfigured || isStreaming || statusLoading || Boolean(statusError)}
                            onClick={() => handleSend(question)}
                          >
                            {question}
                          </button>
                        ))}
                      </div>
                    </section>
                  ) : (
                    messages.map((message) => (
                      <ChatMessage
                        key={message.id}
                        message={message}
                        statusText={message.isStreaming ? statusText : ''}
                        onRetry={handleRetry}
                      />
                    ))
                  )}
                </div>
              </div>

              {showJumpToLatest && (
                <button
                  type="button"
                  className="smd-chat-jump"
                  onClick={scrollToLatest}
                  aria-label="Scroll to latest message"
                >
                  <ArrowDown size={14} strokeWidth={2} aria-hidden="true" />
                  <span>Latest</span>
                </button>
              )}
            </div>

            <footer className="smd-chat-footer">
              <form
                className="smd-chat-composer"
                onSubmit={(event) => {
                  event.preventDefault();
                  handleSend(draft);
                }}
              >
                <label htmlFor="smd-chat-input" className="sr-only">
                  Ask a question about student records
                </label>
                <textarea
                  ref={textareaRef}
                  id="smd-chat-input"
                  className="smd-chat-input"
                  rows={1}
                  maxLength={MAX_MESSAGE_LENGTH}
                  value={draft}
                  disabled={composerDisabled}
                  placeholder={
                    isUnconfigured
                      ? 'Configure GROQ_API_KEY in backend/.env to start'
                      : 'Ask a question… (Enter to send)'
                  }
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={handleComposerKeyDown}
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
                    {charCount} / {MAX_MESSAGE_LENGTH}
                  </span>

                  <div className="smd-chat-composer__actions">
                    {isStreaming ? (
                      <button
                        type="button"
                        className="smd-chat-send smd-chat-send--stop"
                        onClick={abortStream}
                        aria-label="Stop generating response"
                      >
                        <Square size={13} strokeWidth={2.2} aria-hidden="true" />
                        <span>Stop</span>
                      </button>
                    ) : (
                      <button
                        type="submit"
                        className="smd-chat-send"
                        disabled={!canSubmit}
                        aria-label="Send message"
                      >
                        <SendHorizontal size={15} strokeWidth={2} aria-hidden="true" />
                        <span>Send</span>
                      </button>
                    )}
                  </div>
                </div>
              </form>
            </footer>
          </aside>
        </>
      )}
    </div>
  );
}
