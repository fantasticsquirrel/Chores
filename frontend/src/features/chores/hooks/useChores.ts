import { useCallback, useEffect, useRef, useState } from "react";

import { apiClient, type Chore } from "../../../api";
import { formatApiError } from "../../../lib/errors";

type ChoresState = {
  chores: Chore[];
  loading: boolean;
  error: string | null;
  nextCursor: string | null;
};

type UseChoresOptions = {
  householdId: number | null;
  targetDate: string;
  userId: number | null;
};

type UseChoresResult = {
  choresState: ChoresState;
  choresPageNumber: number;
  hasNextChoresPage: boolean;
  hasPreviousChoresPage: boolean;
  loadChores: () => Promise<void>;
  loadMyTasks: () => Promise<void>;
  myTasks: Chore[];
  nextChoresPage: () => void;
  previousChoresPage: () => void;
  setChoresError: (error: unknown) => void;
};

const CHORES_PAGE_LIMIT = 20;

export function useChores({
  householdId,
  targetDate,
  userId,
}: UseChoresOptions): UseChoresResult {
  const [choresState, setChoresState] = useState<ChoresState>({
    chores: [],
    loading: true,
    error: null,
    nextCursor: null,
  });
  const [myTasks, setMyTasks] = useState<Chore[]>([]);
  const [choresPageNumber, setChoresPageNumber] = useState(1);
  const chorePageIndex = useRef(0);
  const chorePageCursors = useRef<Array<string | undefined>>([undefined]);
  const choreRequest = useRef(0);

  const loadChoresAtCursor = useCallback(
    async (cursor: string | undefined): Promise<void> => {
      const ticket = ++choreRequest.current;
      if (householdId === null) {
        setChoresState({
          chores: [],
          loading: false,
          error: "Could not determine household scope.",
          nextCursor: null,
        });
        return;
      }

      setChoresState((previous) => ({
        ...previous,
        loading: true,
        error: null,
      }));
      try {
        const page = await apiClient.listChoresPage({
          household_id: householdId,
          active_only: false,
          limit: CHORES_PAGE_LIMIT,
          cursor,
        });
        if (ticket !== choreRequest.current) return;
        setChoresState({
          chores: page.items,
          loading: false,
          error: null,
          nextCursor: page.next_cursor,
        });
      } catch (error: unknown) {
        if (ticket !== choreRequest.current) return;
        setChoresState({
          chores: [],
          loading: false,
          error: formatApiError(error),
          nextCursor: null,
        });
      }
    },
    [householdId],
  );

  const loadChores = useCallback(async (): Promise<void> => {
    await loadChoresAtCursor(chorePageCursors.current[chorePageIndex.current]);
  }, [loadChoresAtCursor]);

  const loadMyTasks = useCallback(async (): Promise<void> => {
    if (userId === null) return;
    setMyTasks(await apiClient.listMyParentTasks(targetDate));
  }, [targetDate, userId]);

  const setChoresError = useCallback((error: unknown): void => {
    setChoresState((previous) => ({
      ...previous,
      error: formatApiError(error),
    }));
  }, []);

  useEffect(() => {
    chorePageIndex.current = 0;
    chorePageCursors.current = [undefined];
    setChoresPageNumber(1);
    void loadChoresAtCursor(undefined);
  }, [loadChoresAtCursor]);

  useEffect(() => {
    void loadMyTasks();
  }, [loadMyTasks]);

  function nextChoresPage(): void {
    if (choresState.loading || choresState.nextCursor === null) return;
    const nextIndex = chorePageIndex.current + 1;
    chorePageCursors.current = [
      ...chorePageCursors.current.slice(0, nextIndex),
      choresState.nextCursor,
    ];
    chorePageIndex.current = nextIndex;
    setChoresPageNumber(nextIndex + 1);
    void loadChoresAtCursor(choresState.nextCursor);
  }

  function previousChoresPage(): void {
    if (choresState.loading || chorePageIndex.current === 0) return;
    const previousIndex = chorePageIndex.current - 1;
    chorePageIndex.current = previousIndex;
    setChoresPageNumber(previousIndex + 1);
    void loadChoresAtCursor(chorePageCursors.current[previousIndex]);
  }

  return {
    choresState,
    choresPageNumber,
    hasNextChoresPage: choresState.nextCursor !== null,
    hasPreviousChoresPage: choresPageNumber > 1,
    loadChores,
    loadMyTasks,
    myTasks,
    nextChoresPage,
    previousChoresPage,
    setChoresError,
  };
}
