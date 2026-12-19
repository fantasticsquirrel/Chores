import { useRef } from "react";

import { ApiClientError } from "../../../api";
import type { CalendarEditorSubmit } from "./types";

type Attempt = {
  key: string;
  input: CalendarEditorSubmit;
};

function isAuthoritative(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.status < 500 &&
    ![408, 429].includes(error.status)
  );
}

export function useEditorSubmissionAttempt() {
  const attempt = useRef<Attempt | null>(null);

  return {
    clear: () => {
      attempt.current = null;
    },
    matching: (key: string) =>
      attempt.current?.key === key ? attempt.current.input : null,
    remember: (key: string, input: CalendarEditorSubmit) => {
      attempt.current = { key, input };
    },
    rejected: (error: unknown) => {
      if (isAuthoritative(error)) attempt.current = null;
      return isAuthoritative(error);
    },
  };
}
