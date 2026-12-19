export function CalendarActionNotices({
  error,
  actionError,
  actionMessage,
  onRetry,
  onDismissError,
  onDismissMessage,
}: {
  error: string | null;
  actionError: string | null;
  actionMessage: string | null;
  onRetry(): void;
  onDismissError(): void;
  onDismissMessage(): void;
}) {
  return (
    <>
      {error ? (
        <div role="alert" className="calendar-callout calendar-callout--error">
          {error}{" "}
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : null}
      {actionError ? (
        <div role="alert" className="calendar-callout calendar-callout--error">
          {actionError}
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={onDismissError}
          >
            ×
          </button>
        </div>
      ) : null}
      {actionMessage ? (
        <div role="status" className="calendar-callout">
          {actionMessage}
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={onDismissMessage}
          >
            ×
          </button>
        </div>
      ) : null}
    </>
  );
}
