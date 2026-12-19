import type { CalendarIcsImportPreview } from "@family-manager/family-api";
import {
  changeCalendarImportReview,
  type CalendarImportReview,
  type CalendarImportReviewItem,
  type CalendarImportTimezoneChoices,
} from "@family-manager/family-api/models/calendar-import-review";
import { useCallback, useState } from "react";

export function useCalendarImportReview() {
  const [preview, setPreview] = useState<CalendarIcsImportPreview | null>(null);
  const [review, setReviewState] = useState<CalendarImportReview>({});
  const [timezoneChoices, setTimezoneChoices] =
    useState<CalendarImportTimezoneChoices>({});
  const changeReview = useCallback(
    (itemId: string, change: Partial<CalendarImportReviewItem>) => {
      if (!preview) return;
      setReviewState((current) =>
        changeCalendarImportReview(preview, current, itemId, change),
      );
    },
    [preview],
  );
  const reset = useCallback(() => {
    setPreview(null);
    setReviewState({});
    setTimezoneChoices({});
  }, []);
  const setTimezoneChoice = useCallback(
    (sourceTzid: string, choice: string) => {
      setTimezoneChoices((current) => ({ ...current, [sourceTzid]: choice }));
    },
    [],
  );
  return {
    preview,
    review,
    timezoneChoices,
    setPreview,
    setReviewState,
    setTimezoneChoices,
    changeReview,
    setTimezoneChoice,
    reset,
  };
}
