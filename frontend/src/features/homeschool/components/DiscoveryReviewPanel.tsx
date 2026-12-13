import { useCallback, useState } from "react";
import { apiClient, type HomeschoolSubject } from "../../../api";
import type {
  DiscoveryReviewChoice,
  DiscoveryReview,
} from "@family-manager/family-api/models/discovery-lab";
import { Button, ButtonLink, Card, InlineNotice, FormField } from "../../../ui";
import { formatApiError } from "../../../lib/errors";
import { useDiscoveryRead } from "../../discovery-lab/hooks/useDiscoveryRead";
import { nextSubjectColor } from "../lib/attendance";

type Props =
  | { summary: true }
  | { summary?: false; subjects: HomeschoolSubject[]; refresh: () => void };

export function DiscoveryReviewPanel(props: Props) {
  const review = useDiscoveryRead(
    "attendance",
    useCallback(() => apiClient.listDiscoveryAttendance(), []),
    true,
    true,
  );
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (review.error)
    return (
      <InlineNotice variant="error">
        Could not load Discovery Lab requests.{" "}
        <Button onClick={review.refresh}>Retry</Button>
      </InlineNotice>
    );
  if (!review.data?.total && !notice) return null;
  const total = review.data?.total ?? 0;
  async function resolve(id: number, choice: DiscoveryReviewChoice) {
    if (props.summary || busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const response = await apiClient.reviewDiscoveryAttendance(id, choice);
      setNotice(
        response.state === "dismissed"
          ? "Dismissed without changing attendance."
          : response.state === "preserved"
            ? "Existing attendance was kept."
            : `Attendance recorded for ${response.date}.`,
      );
      review.refresh();
      props.refresh();
    } catch (e) {
      setError(formatApiError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="dashboard-panel">
      <div className="panel-header-row">
        <h2>Discovery Lab attendance</h2>
        {props.summary && (
          <ButtonLink to="/homeschool">
            Review {total} {total === 1 ? "completion" : "completions"}
          </ButtonLink>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && (
        <InlineNotice variant="error">
          {error} <Button onClick={review.refresh}>Refresh requests</Button>
        </InlineNotice>
      )}
      {!props.summary && !!total && (
        <>
          <p>
            Choose a subject to record attendance on the day each exploration
            was finished. Existing entries stay unchanged.
          </p>
          {review.data?.items.map((row) => (
            <Choice
              key={row.id}
              row={row}
              subjects={props.subjects}
              disabled={busy || review.loading}
              onChoose={(choice) => void resolve(row.id, choice)}
            />
          ))}
          {total > 25 && <p>Showing the oldest 25 of {total} completions.</p>}
        </>
      )}
    </Card>
  );
}

function Choice({
  row,
  subjects,
  disabled,
  onChoose,
}: {
  row: DiscoveryReview["items"][number];
  subjects: HomeschoolSubject[];
  disabled: boolean;
  onChoose: (choice: DiscoveryReviewChoice) => void;
}) {
  const [value, setValue] = useState("");
  const canCreate =
    row.subject.length <= 255 &&
    !subjects.some(
      (s) => s.name.trim().toLowerCase() === row.subject.trim().toLowerCase(),
    );
  const choice = value || (canCreate ? "create" : "");
  return (
    <div className="balance-item">
      <div>
        <strong>
          {row.child_name} · {row.date}
        </strong>
        <p>
          {row.title} · {row.subject}
        </p>
        <FormField label="Attendance subject">
          <select
            className="ui-control"
            disabled={disabled}
            value={choice}
            onChange={(e) => setValue(e.target.value)}
          >
            {canCreate ? (
              <option value="create">Create {row.subject}</option>
            ) : (
              <option value="">Choose subject</option>
            )}
            {subjects
              .filter((s) => s.active)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </select>
        </FormField>
      </div>
      <div className="quick-actions">
        <Button
          disabled={disabled || !choice}
          onClick={() =>
            onChoose(
              choice === "create"
                ? { action: "create", color: nextSubjectColor(subjects) }
                : { action: "link", subject_id: Number(choice) },
            )
          }
        >
          {choice === "create"
            ? "Create subject and record"
            : "Record attendance"}
        </Button>
        <Button
          disabled={disabled}
          variant="secondary"
          onClick={() => onChoose({ action: "dismiss" })}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
