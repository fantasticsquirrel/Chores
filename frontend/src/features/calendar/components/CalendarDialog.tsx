import { useRef, type ReactElement, type ReactNode } from "react";

import { useCalendarDialogFocus } from "./useCalendarDialogFocus";

type CalendarDialogProps = {
  title: string;
  eyebrow?: string;
  children: ReactNode;
  className?: string;
  dismissDisabled?: boolean;
  onClose: () => void;
};

export function CalendarDialog({
  title,
  eyebrow,
  children,
  className = "",
  dismissDisabled = false,
  onClose,
}: CalendarDialogProps): ReactElement {
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const requestClose = (): void => {
    if (!dismissDisabled) onClose();
  };
  useCalendarDialogFocus(dialogRef, requestClose, closeRef);
  return (
    <div
      className="calendar-overlay"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) requestClose();
      }}
    >
      <section
        ref={dialogRef}
        className={`calendar-dialog ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <header className="calendar-dialog__head">
          <div>
            {eyebrow ? <p className="calendar-eyebrow">{eyebrow}</p> : null}
            <h2>{title}</h2>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="calendar-icon-button"
            aria-label={`Close ${title}`}
            disabled={dismissDisabled}
            onClick={requestClose}
          >
            ×
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
