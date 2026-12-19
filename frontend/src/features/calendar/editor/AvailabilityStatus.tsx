import type {
  AvailabilityResponse,
  CalendarMember,
} from "@family-manager/family-api";
import type { ReactElement } from "react";

import { memberLabel } from "./editorAvailability";

export function AvailabilityStatus({
  availability,
  checking,
  error,
  members,
}: {
  availability: AvailabilityResponse | null;
  checking: boolean;
  error: string | null;
  members: CalendarMember[];
}): ReactElement | null {
  if (!checking && !error && !availability) return null;
  return (
    <div
      className="calendar-editor__availability-summary"
      aria-live="polite"
      aria-atomic="true"
    >
      {checking ? <p>Checking current event availability…</p> : null}
      {!checking && error ? (
        <p className="calendar-editor__inline-error">{error}</p>
      ) : null}
      {!checking && availability && !availability.checked_horizon.complete ? (
        <p className="calendar-editor__warning">
          Availability is incomplete. Treat unverified time as unknown.
        </p>
      ) : null}
      {!checking &&
      availability?.checked_horizon.complete &&
      availability.conflicts.length === 0 ? (
        <p className="calendar-editor__clear">
          No conflicts found for the current event.
        </p>
      ) : null}
      {!checking && availability?.conflicts.length ? (
        <div>
          <h3>Conflicts to review</h3>
          <ul>
            {availability.conflicts.map((conflict, index) => (
              <li
                key={`${conflict.subject_kind}-${conflict.subject_id ?? index}-${conflict.start}`}
              >
                <strong>{conflict.label}</strong>{" "}
                <span>
                  {conflict.subject_kind === "member"
                    ? memberLabel(members, conflict.subject_id)
                    : "Shared resource"}
                  {" · "}
                  {conflict.start}–{conflict.end}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
