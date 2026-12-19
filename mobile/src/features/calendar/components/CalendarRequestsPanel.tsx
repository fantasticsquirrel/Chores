import type {
  CalendarMember,
  CalendarRequest,
} from "@family-manager/family-api/models/calendar";
import { Text, TextInput, View } from "react-native";

import { ActionButton } from "../../../components/ActionButton";
import { InlineNotice } from "../../../components/InlineNotice";
import { SectionCard } from "../../../components/SectionCard";
import { colors } from "../../../styles/colors";
import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import { useCalendarRequestPanel } from "../hooks/useCalendarRequestPanel";
import {
  draftFromCalendarRequest,
  recurrenceApprovalLabel,
  requestAudienceLabel,
  requestTimeLabel,
  validRequestDraft,
} from "../lib/calendarRequestPanel";
import { calendarStyles } from "../styles";
import { CalendarRequestDraftFields as DraftFields } from "./CalendarRequestDraftFields";

export function CalendarRequestsPanel({
  requests,
  canReview,
  canWrite,
  defaultMemberId,
  error,
  members = [],
  timezone = "UTC",
  onAccessRevoked,
  onClose,
  onReload,
}: {
  requests: CalendarRequest[];
  canReview: boolean;
  canWrite: boolean;
  error: string | null;
  defaultMemberId?: string | null;
  members?: CalendarMember[];
  timezone?: string;
  onAccessRevoked: () => void;
  onClose: () => void;
  onReload: () => Promise<void>;
}) {
  const actions = useCalendarRequestPanel({
    requests,
    canReview,
    canWrite,
    defaultMemberId,
    timezone,
    onAccessRevoked,
    onReload,
  });
  const {
    actionError,
    busy,
    conflict,
    createIdea,
    decide,
    idea,
    message,
    notes,
    reviewTitles,
    revision,
    revise,
    sendDecision,
    setActionError,
    setConflict,
    setIdea,
    setNotes,
    setReviewTitles,
    setRevision,
    setTimeOverrides,
    withdraw,
  } = actions;

  const sorted = [...requests].sort((a, b) =>
    a.proposal.time.start.localeCompare(b.proposal.time.start),
  );
  return (
    <SectionCard
      title="Calendar requests"
      subtitle={
        canReview
          ? "Review children’s plans separately from chore approvals."
          : canWrite
            ? "Track plans you asked your parents to share."
            : "View-only requests. Management controls are hidden."
      }
    >
      {error ? (
        <InlineNotice tone="error" message={`Requests unavailable: ${error}`} />
      ) : null}
      {actionError ? <InlineNotice tone="error" message={actionError} /> : null}
      {message ? <InlineNotice tone="success" message={message} /> : null}
      {canWrite && !canReview ? (
        <View style={calendarStyles.requestCard}>
          <Text style={calendarStyles.sectionTitle}>Ask to share a plan</Text>
          <DraftFields
            draft={idea}
            members={members}
            onChange={(next) => {
              setIdea(next);
              setActionError(null);
            }}
          />
          <ActionButton
            disabled={busy !== null || !defaultMemberId}
            label="Send request"
            onPress={() => void createIdea()}
            requiresManage
          />
        </View>
      ) : null}
      {sorted.length === 0 ? (
        <Text style={shellStyles.mutedText}>No calendar requests.</Text>
      ) : (
        sorted.map((request) => (
          <View key={request.id} style={calendarStyles.requestCard}>
            <Text style={calendarStyles.eventTime}>
              {request.state.replace("_", " ").toUpperCase()} ·{" "}
              {requestTimeLabel(request)}
            </Text>
            <Text style={calendarStyles.eventTitle}>
              {request.proposal.title}
            </Text>
            <Text style={calendarStyles.eventMeta}>
              {request.requester_member.display_name} ·{" "}
              {requestAudienceLabel(request, members)} ·{" "}
              {request.proposal.needs_ride
                ? "Ride needed"
                : "No ride requested"}
            </Text>
            {recurrenceApprovalLabel(request) ? (
              <Text style={shellStyles.mutedText}>
                Approval covers: {recurrenceApprovalLabel(request)}
              </Text>
            ) : null}
            {request.proposal.private_fields_present ? (
              <Text style={shellStyles.mutedText}>
                Private details stay private and are not included in the shared
                event.
              </Text>
            ) : null}
            {request.kind !== "new_event" ? (
              <Text style={shellStyles.mutedText}>
                {request.kind === "promote_event"
                  ? "Shares the existing personal plan; approval does not create a duplicate."
                  : request.kind === "cancel_event"
                    ? "Requests permission to miss or cancel this plan."
                    : "Proposed change to an existing plan."}
              </Text>
            ) : null}
            {request.requester_note ? (
              <Text style={shellStyles.mutedText}>
                Requester note: {request.requester_note}
              </Text>
            ) : null}
            {request.decision_note ? (
              <Text style={shellStyles.mutedText}>
                Parent note: {request.decision_note}
              </Text>
            ) : null}
            {canReview && request.allowed_actions.includes("decide") ? (
              <>
                <TextInput
                  accessibilityLabel={`Reviewed title for ${request.proposal.title}`}
                  maxLength={80}
                  onChangeText={(title) => {
                    setReviewTitles((old) => ({ ...old, [request.id]: title }));
                    setConflict(null);
                  }}
                  placeholder={request.proposal.title}
                  placeholderTextColor={colors.textSubtle}
                  style={formStyles.input}
                  value={reviewTitles[request.id] ?? ""}
                />
                <TextInput
                  accessibilityLabel={`Decision note for ${request.proposal.title}`}
                  multiline
                  maxLength={500}
                  onChangeText={(value) => {
                    setNotes((old) => ({ ...old, [request.id]: value }));
                    setConflict(null);
                  }}
                  placeholder="Private note to requester (optional)"
                  placeholderTextColor={colors.textSubtle}
                  style={[formStyles.input, formStyles.multilineInput]}
                  value={notes[request.id] ?? ""}
                />
                <View style={formStyles.inlineButtons}>
                  <ActionButton
                    compact
                    disabled={busy !== null}
                    label={`Approve ${request.proposal.title}`}
                    onPress={() => void decide(request, "approve")}
                    requiresManage
                  />
                  <ActionButton
                    compact
                    disabled={busy !== null}
                    label="Edit & approve"
                    onPress={() => void decide(request, "edit_and_approve")}
                    requiresManage
                  />
                  <ActionButton
                    compact
                    disabled={busy !== null}
                    label="Suggest change"
                    variant="secondary"
                    onPress={() => void decide(request, "suggest_change")}
                    requiresManage
                  />
                  <ActionButton
                    compact
                    disabled={busy !== null}
                    label="Decline"
                    variant="danger"
                    onPress={() => void decide(request, "decline")}
                    requiresManage
                  />
                </View>
              </>
            ) : null}
            {canWrite &&
            !canReview &&
            request.allowed_actions.includes("revise") ? (
              revision?.id === request.id ? (
                <>
                  <DraftFields
                    draft={revision.draft}
                    members={members}
                    onChange={(draft) => setRevision({ id: request.id, draft })}
                  />
                  <View style={formStyles.inlineButtons}>
                    <ActionButton
                      compact
                      disabled={
                        busy !== null || !validRequestDraft(revision.draft)
                      }
                      label="Send revised request"
                      onPress={() => void revise(request, revision.draft)}
                      requiresManage
                    />
                    <ActionButton
                      compact
                      label="Keep current request"
                      variant="secondary"
                      onPress={() => setRevision(null)}
                    />
                  </View>
                </>
              ) : (
                <ActionButton
                  compact
                  label={`Revise ${request.proposal.title}`}
                  onPress={() =>
                    setRevision({
                      id: request.id,
                      draft: draftFromCalendarRequest(request),
                    })
                  }
                  requiresManage
                />
              )
            ) : null}
            {canWrite &&
            !canReview &&
            request.allowed_actions.includes("withdraw") ? (
              <ActionButton
                compact
                disabled={busy !== null}
                label={`Withdraw ${request.proposal.title}`}
                variant="danger"
                onPress={() => void withdraw(request)}
                requiresManage
              />
            ) : null}
          </View>
        ))
      )}
      {conflict ? (
        <View style={calendarStyles.requestCard}>
          <Text style={calendarStyles.sectionTitle}>
            Review current conflict
          </Text>
          {conflict.conflicts.map((item, index) => (
            <Text
              key={`${item.subject_kind}:${item.start}:${index}`}
              style={shellStyles.mutedText}
            >
              {item.label} · {item.reason.replace("_", " ")} ·{" "}
              {item.start.replace("T", " ")}–{item.end.slice(11, 16)}
            </Text>
          ))}
          {conflict.alternatives.map((alternative) => (
            <ActionButton
              compact
              key={`${alternative.start}:${alternative.end}`}
              label={`Use alternative ${alternative.start.replace("T", " ")}–${alternative.end.slice(11, 16)}`}
              variant="secondary"
              onPress={() => {
                setTimeOverrides((old) => ({
                  ...old,
                  [conflict.request.id]: {
                    all_day: false,
                    start: alternative.start,
                    end: alternative.end,
                    timezone: alternative.timezone,
                  },
                }));
                setConflict(null);
                setActionError(
                  "Alternative applied. Review it, then choose Edit & approve.",
                );
              }}
            />
          ))}
          <ActionButton
            disabled={busy !== null}
            label="Acknowledge conflict and approve"
            onPress={() => void sendDecision(conflict, conflict.token)}
            requiresManage
          />
          <ActionButton
            label="Keep reviewing"
            variant="secondary"
            onPress={() => setConflict(null)}
          />
        </View>
      ) : null}
      <View style={formStyles.inlineButtons}>
        <ActionButton
          label="Refresh requests"
          disabled={busy !== null}
          variant="secondary"
          onPress={() => void onReload()}
        />
        <ActionButton label="Done" onPress={onClose} />
      </View>
    </SectionCard>
  );
}
