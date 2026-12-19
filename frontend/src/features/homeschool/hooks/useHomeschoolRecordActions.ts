import type { FormEvent } from "react";
import { useState } from "react";

import { apiClient } from "../../../api";
import { formatApiError } from "../../../lib/errors";

type DayCommentDraft = { childId: string; date: string; comment: string };
type GradeDraft = {
  childId: string;
  subjectId: string;
  semesterId: string;
  grade: string;
};

export function useHomeschoolRecordActions({
  dayComment,
  grade,
  householdId,
  refresh,
}: {
  dayComment: DayCommentDraft;
  grade: GradeDraft;
  householdId: number | null;
  refresh: () => Promise<boolean>;
}) {
  const [attendanceSaving, setAttendanceSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  async function clearAttendance(attendanceId: number): Promise<void> {
    if (householdId === null || !window.confirm("Clear this attendance entry?"))
      return;
    setActionError(null);
    setActionMessage(null);
    try {
      await apiClient.deleteHomeschoolAttendance(attendanceId, householdId);
      setActionMessage("Cleared attendance entry.");
      void refresh();
    } catch (error: unknown) {
      setActionError(formatApiError(error));
    }
  }

  async function clearDayComment(commentId: number): Promise<void> {
    if (householdId === null || !window.confirm("Clear this day comment?"))
      return;
    setActionError(null);
    setActionMessage(null);
    try {
      await apiClient.deleteHomeschoolDayComment(commentId, householdId);
      setActionMessage("Cleared day comment.");
      void refresh();
    } catch (error: unknown) {
      setActionError(formatApiError(error));
    }
  }

  async function saveDayComment(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();
    if (householdId === null || dayComment.childId === "") return;
    setActionError(null);
    setActionMessage(null);
    try {
      await apiClient.upsertHomeschoolDayComment({
        household_id: householdId,
        child_id: Number(dayComment.childId),
        date: dayComment.date,
        comment: dayComment.comment,
      });
      setActionMessage("Saved day comment.");
      void refresh();
    } catch (error: unknown) {
      setActionError(formatApiError(error));
    }
  }

  async function clearGrade(gradeId: number): Promise<void> {
    if (householdId === null || !window.confirm("Clear this grade?")) return;
    setActionError(null);
    setActionMessage(null);
    try {
      await apiClient.deleteHomeschoolGrade(gradeId, householdId);
      setActionMessage("Cleared grade.");
      void refresh();
    } catch (error: unknown) {
      setActionError(formatApiError(error));
    }
  }

  async function saveGrade(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (householdId === null || grade.childId === "" || grade.subjectId === "")
      return;
    setActionError(null);
    setActionMessage(null);
    try {
      await apiClient.upsertHomeschoolGrade({
        household_id: householdId,
        child_id: Number(grade.childId),
        subject_id: Number(grade.subjectId),
        semester_id: grade.semesterId === "" ? null : Number(grade.semesterId),
        grade: grade.grade,
      });
      setActionMessage("Saved grade.");
      void refresh();
    } catch (error: unknown) {
      setActionError(formatApiError(error));
    }
  }

  return {
    actionError,
    actionMessage,
    attendanceSaving,
    clearAttendance,
    clearDayComment,
    clearGrade,
    saveDayComment,
    saveGrade,
    setActionError,
    setActionMessage,
    setAttendanceSaving,
  };
}
