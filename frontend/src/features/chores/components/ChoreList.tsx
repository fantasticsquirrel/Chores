import { useState, type ReactElement } from "react";

import type { Child, Chore } from "../../../api";
import {
  Button,
  Card,
  FormField,
  InlineNotice,
  Select,
  TextInput,
} from "../../../ui";
import {
  buildTimingLabel,
  completionLabel,
  eligibilityLabel,
  scheduleLabel,
} from "../lib/choreLabels";

type ChoresState = {
  chores: Chore[];
  loading: boolean;
  error: string | null;
};

type ChoreListProps = {
  archivingId: number | null;
  children: Child[];
  choresState: ChoresState;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  onArchive: (chore: Chore) => void;
  onCreate: () => void;
  onEdit: (chore: Chore) => void;
  onNextPage: () => void;
  onPreviousPage: () => void;
  pageNumber: number;
  showForm: boolean;
};

export function ChoreList({
  archivingId,
  children,
  choresState,
  hasNextPage,
  hasPreviousPage,
  onArchive,
  onCreate,
  onEdit,
  onNextPage,
  onPreviousPage,
  pageNumber,
  showForm,
}: ChoreListProps): ReactElement {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("active");
  const visible = choresState.chores.filter(
    (chore) =>
      (status === "all" ||
        (status === "active" ? chore.is_active : !chore.is_active)) &&
      chore.name.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <Card className="dashboard-panel">
      <div className="panel-header-row">
        <h2>Chore Management</h2>
        {!showForm ? (
          <Button type="button" onClick={onCreate}>
            Add Chore
          </Button>
        ) : null}
      </div>

      <div className="children-form">
        <p>Search and status filters apply to this page.</p>
        <FormField label="Search chores">
          <TextInput
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </FormField>
        <FormField label="Chore status">
          <Select
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="active">Active</option>
            <option value="archived">Archived</option>
            <option value="all">All</option>
          </Select>
        </FormField>
      </div>
      {!choresState.loading &&
      choresState.error === null &&
      choresState.chores.length > 0 &&
      visible.length === 0 ? (
        <p>No matching chores. Change the search or status filter.</p>
      ) : null}
      {choresState.loading ? <p>Loading chores...</p> : null}
      {!choresState.loading && choresState.error !== null ? (
        <InlineNotice variant="error">
          Could not load chores: {choresState.error}
        </InlineNotice>
      ) : null}
      {!choresState.loading &&
      choresState.error === null &&
      choresState.chores.length === 0 ? (
        <p>
          {pageNumber === 1
            ? "No chores yet. Add one above to get started."
            : "No chores on this page. Go back to review earlier chores."}
        </p>
      ) : null}

      {!choresState.loading &&
      choresState.error === null &&
      choresState.chores.length > 0 ? (
        <ul className="balance-list" aria-label="Chores list">
          {visible.map((chore) => {
            const isArchiving = archivingId === chore.id;
            const timingLabel = buildTimingLabel(chore);
            return (
              <li key={chore.id} className="balance-item">
                <div>
                  <p className="balance-name">
                    {chore.name}
                    {!chore.is_active ? (
                      <span className="muted-inline">archived</span>
                    ) : null}
                  </p>
                  <p className="balance-meta">
                    {scheduleLabel(chore)} -{" "}
                    {completionLabel(chore.completion_mode)}
                  </p>
                  <p className="balance-meta">
                    {chore.owner_user_id === null
                      ? `Reward: $${chore.reward_dollars.toFixed(2)}`
                      : "Personal parent to-do · no finance"}
                  </p>
                  {timingLabel.length > 0 ? (
                    <p className="balance-meta">{timingLabel}</p>
                  ) : null}
                  {chore.owner_user_id === null ? (
                    <p className="balance-meta">
                      Assigned: {eligibilityLabel(chore, children)}
                    </p>
                  ) : null}
                </div>
                {chore.is_active ? (
                  <div className="item-actions">
                    <Button
                      variant="secondary"
                      type="button"
                      onClick={() => onEdit(chore)}
                      disabled={isArchiving}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="secondary"
                      type="button"
                      onClick={() => onArchive(chore)}
                      disabled={isArchiving}
                    >
                      {isArchiving ? "Archiving..." : "Archive"}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      <nav className="quick-actions" aria-label="Managed chores pagination">
        <Button
          type="button"
          variant="secondary"
          onClick={onPreviousPage}
          disabled={choresState.loading || !hasPreviousPage}
        >
          Previous chores
        </Button>
        <span aria-live="polite">Page {pageNumber}</span>
        <Button
          type="button"
          variant="secondary"
          onClick={onNextPage}
          disabled={choresState.loading || !hasNextPage}
        >
          Next chores
        </Button>
      </nav>
    </Card>
  );
}
