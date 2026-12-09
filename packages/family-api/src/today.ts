import type { RequestOptions } from "./client-core";
import type { ParentToday, TodaySectionKey } from "./models/today";

export type ParentTodayState = {
  data: ParentToday | null;
  loading: boolean;
  error: string | null;
  retrying: Partial<Record<TodaySectionKey, boolean>>;
};

export type ParentTodayRequest = (
  section?: TodaySectionKey,
  options?: RequestOptions,
) => Promise<ParentToday>;

export type ParentTodayController = {
  subscribe(listener: () => void): () => void;
  getSnapshot(): ParentTodayState;
  refresh(): Promise<void>;
  retry(section: TodaySectionKey): Promise<void>;
  clear(): void;
};

type ActiveRetry = {
  controller: AbortController;
  generation: number;
  id: number;
};

function emptyState(): ParentTodayState {
  return { data: null, loading: false, error: null, retrying: {} };
}

export function createParentTodayController(
  request: ParentTodayRequest,
): ParentTodayController {
  const listeners = new Set<() => void>();
  const activeRetries = new Map<TodaySectionKey, ActiveRetry>();
  let state = emptyState();
  let generation = 0;
  let retryId = 0;
  let fullController: AbortController | null = null;

  const publish = (nextState: ParentTodayState): void => {
    state = nextState;
    listeners.forEach((listener) => listener());
  };

  const invalidateAll = (): number => {
    generation += 1;
    fullController?.abort();
    fullController = null;
    activeRetries.forEach(({ controller }) => controller.abort());
    activeRetries.clear();
    return generation;
  };

  const clear = (): void => {
    invalidateAll();
    publish(emptyState());
  };

  const refresh = async (): Promise<void> => {
    const requestGeneration = invalidateAll();
    const controller = new AbortController();
    fullController = controller;
    publish({ data: null, loading: true, error: null, retrying: {} });

    try {
      const data = await request(undefined, { signal: controller.signal });
      if (requestGeneration !== generation || fullController !== controller) {
        return;
      }
      fullController = null;
      publish({ data, loading: false, error: null, retrying: {} });
    } catch (error) {
      if (requestGeneration !== generation || fullController !== controller) {
        return;
      }
      fullController = null;
      if (isAuthorizationError(error)) {
        clear();
        return;
      }
      publish({
        data: null,
        loading: false,
        error: errorMessage(error),
        retrying: {},
      });
    }
  };

  const retry = async (section: TodaySectionKey): Promise<void> => {
    const baseline = state.data;
    if (baseline === null) {
      await refresh();
      return;
    }

    activeRetries.get(section)?.controller.abort();
    const controller = new AbortController();
    const active: ActiveRetry = {
      controller,
      generation,
      id: ++retryId,
    };
    activeRetries.set(section, active);
    publish({
      ...state,
      retrying: { ...state.retrying, [section]: true },
    });

    try {
      const response = await request(section, { signal: controller.signal });
      if (!isCurrentRetry(activeRetries, section, active, generation)) {
        return;
      }

      const returnedSection = response.sections[section];
      if (
        response.date !== baseline.date ||
        response.timezone !== baseline.timezone ||
        returnedSection === undefined
      ) {
        await refresh();
        return;
      }

      const current = state.data;
      if (
        current === null ||
        current.date !== baseline.date ||
        current.timezone !== baseline.timezone
      ) {
        await refresh();
        return;
      }

      activeRetries.delete(section);
      publish({
        ...state,
        data: {
          ...current,
          next_day_at: response.next_day_at,
          sections: {
            ...current.sections,
            [section]: returnedSection,
          },
          household: section === "due" ? response.household : current.household,
        },
        retrying: withoutSection(state.retrying, section),
      });
    } catch (error) {
      if (!isCurrentRetry(activeRetries, section, active, generation)) {
        return;
      }
      activeRetries.delete(section);
      if (isAuthorizationError(error)) {
        clear();
        return;
      }

      const current = state.data;
      publish({
        ...state,
        data:
          current === null
            ? null
            : {
                ...current,
                sections: {
                  ...current.sections,
                  [section]: { status: "unavailable" },
                },
              },
        retrying: withoutSection(state.retrying, section),
      });
    }
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot() {
      return state;
    },
    refresh,
    retry,
    clear,
  };
}

function isCurrentRetry(
  activeRetries: ReadonlyMap<TodaySectionKey, ActiveRetry>,
  section: TodaySectionKey,
  active: ActiveRetry,
  generation: number,
): boolean {
  const current = activeRetries.get(section);
  return (
    active.generation === generation &&
    current?.id === active.id &&
    current.controller === active.controller
  );
}

function withoutSection(
  retrying: ParentTodayState["retrying"],
  section: TodaySectionKey,
): ParentTodayState["retrying"] {
  const next = { ...retrying };
  delete next[section];
  return next;
}

function isAuthorizationError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("status" in error)) {
    return false;
  }
  const status = (error as { status?: unknown }).status;
  return status === 401 || status === 403;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return "Could not load today.";
}
