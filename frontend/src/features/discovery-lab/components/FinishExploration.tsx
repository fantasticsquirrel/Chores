import { useCallback, useState } from "react";
import type { DiscoveryCompletion } from "@family-manager/family-api/models/discovery-lab";
import { useAuth } from "../../../auth/useAuth";
import { apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";
import { Button, ButtonLink, FormField, InlineNotice } from "../../../ui";
import { useDiscoveryRead } from "../hooks/useDiscoveryRead";

export function FinishExploration({
  id,
  subject,
}: {
  id: string;
  subject: string;
}) {
  const { user, manageableModuleKeys } = useAuth();
  const parent = user?.role !== "CHILD";
  const manage = manageableModuleKeys.includes("discovery-lab");
  const teacher = parent && manageableModuleKeys.includes("homeschool");
  const [child, setChild] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<DiscoveryCompletion | null>(null);
  const [error, setError] = useState("");
  const list = useDiscoveryRead(
    "finish-" + id,
    useCallback(() => apiClient.listDiscoveryChildren(), []),
    parent && manage,
    true,
  );
  if (parent && !manage) return null;
  async function finish() {
    setSaving(true);
    setError("");
    try {
      setResult(
        await apiClient.completeDiscoveryExploration(
          id,
          parent ? Number(child) : undefined,
        ),
      );
    } catch (e) {
      setError(formatApiError(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="discovery-finish">
      {parent && (
        <FormField label="Completed by">
          <select
            className="ui-control"
            value={child}
            disabled={saving}
            onChange={(e) => {
              setChild(e.target.value);
              setResult(null);
              setError("");
            }}
          >
            <option value="">Choose a child</option>
            {list.data
              ?.filter((c) => c.active)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        </FormField>
      )}
      {list.error && (
        <InlineNotice variant="error">
          {list.error} <Button onClick={list.refresh}>Retry children</Button>
        </InlineNotice>
      )}
      {result ? (
        <div role="status">
          <strong>Exploration finished · {result.date}</strong>
          {result.state === "pending" && (
            <p>
              {teacher
                ? `No unique subject match for ${subject}. Create it or choose an existing subject in Homeschool.`
                : "A parent can review the subject in Homeschool."}
            </p>
          )}
          {result.state === "recorded" && (
            <p>Attendance recorded for {subject}.</p>
          )}
          {result.state === "preserved" && <p>Existing attendance was kept.</p>}
          {teacher && result.state === "pending" && (
            <ButtonLink to="/homeschool">Review subject</ButtonLink>
          )}
        </div>
      ) : (
        <Button
          disabled={saving || (parent && !child)}
          onClick={() => void finish()}
        >
          {saving ? "Saving…" : "Finish exploration"}
        </Button>
      )}
      {error && <InlineNotice variant="error">{error}</InlineNotice>}
    </section>
  );
}
