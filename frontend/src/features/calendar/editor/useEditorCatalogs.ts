import type {
  CalendarEventChanges,
  CalendarResource,
  EventWrite,
  FamilyModule,
} from "@family-manager/family-api";
import { useCallback, useEffect, useRef, useState } from "react";

import { apiClient } from "../../../api";
import { loadSourceCatalogs } from "./catalogSources";
import type { CalendarEditorContext } from "./types";
import type { EditorCatalogs, SourceCatalogOption } from "./catalogTypes";

type Access = {
  key: string;
  householdId: number;
  userId: number;
  calendarManage: boolean;
  parentManager: boolean;
  modules: Map<string, FamilyModule>;
};

function message(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "This catalog is unavailable.";
}

function canView(access: Access, key: string): boolean {
  return access.modules.has(key);
}

function canManage(access: Access, key: string): boolean {
  const module = access.modules.get(key);
  return module !== undefined && module.can_manage !== false;
}

function operationId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `calendar-editor-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function sourceModule(
  kind: EventWrite["source_links"][number]["kind"],
): string {
  if (kind === "discovery_activity") return "discovery-lab";
  if (kind === "recipe") return "recipes";
  if (kind === "chore_reservation") return "chores";
  return "family-tree";
}

export function useEditorCatalogs(
  context: CalendarEditorContext,
): EditorCatalogs & {
  verifyWrite: (event: CalendarEventChanges) => Promise<void>;
} {
  const mounted = useRef(true);
  const accessSequence = useRef(0);
  const resourceSequence = useRef(0);
  const subjectSequence = useRef(0);
  const sourceSequence = useRef(0);
  const subjectLoad = useRef<Promise<void> | null>(null);
  const initialAccessKey = useRef<string | null>(null);
  const operationIds = useRef(new Map<string, string>());
  const [access, setAccess] = useState<Access | null>(null);
  const [accessLoading, setAccessLoading] = useState(context.can_manage);
  const [accessInvalidated, setAccessInvalidated] = useState(false);
  const [resources, setResources] = useState<CalendarResource[]>([]);
  const [resourcesLoading, setResourcesLoading] = useState(false);
  const [resourcesError, setResourcesError] = useState<string | null>(null);
  const [subjects, setSubjects] = useState<
    Awaited<ReturnType<typeof apiClient.listHomeschoolSubjects>>
  >([]);
  const [subjectsLoading, setSubjectsLoading] = useState(false);
  const [subjectsError, setSubjectsError] = useState<string | null>(null);
  const [sources, setSources] = useState<SourceCatalogOption[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);

  const clearCatalogs = useCallback(() => {
    setResources([]);
    setSubjects([]);
    setSources([]);
    setResourcesError(null);
    setSubjectsError(null);
    setSourcesError(null);
  }, []);

  const invalidatePending = useCallback(() => {
    ++accessSequence.current;
    ++resourceSequence.current;
    ++subjectSequence.current;
    ++sourceSequence.current;
    operationIds.current.clear();
  }, []);

  const readAccess = useCallback(async (): Promise<Access> => {
    const [session, response] = await Promise.all([
      apiClient.getCurrentSession(),
      apiClient.getMyModules(),
    ]);
    const modules = new Map(response.modules.map((item) => [item.key, item]));
    const calendarManage =
      context.can_manage &&
      modules.get("calendar")?.can_manage !== false &&
      modules.has("calendar");
    const parentManager =
      calendarManage &&
      (session.user.role === "PARENT" || session.user.role === "PARENT_ADMIN");
    const key = JSON.stringify({
      user: session.user.id,
      household: session.user.household_id,
      role: session.user.role,
      modules: [...modules.values()]
        .map((item) => [item.key, item.can_manage ?? null])
        .sort(([left], [right]) => String(left).localeCompare(String(right))),
    });
    return {
      key,
      householdId: session.user.household_id,
      userId: session.user.id,
      calendarManage,
      parentManager,
      modules,
    };
  }, [context.can_manage]);

  const publishAccess = useCallback(
    (next: Access): void => {
      if (!mounted.current) return;
      if (
        initialAccessKey.current !== null &&
        initialAccessKey.current !== next.key
      ) {
        clearCatalogs();
        setAccessInvalidated(true);
      }
      initialAccessKey.current = next.key;
      setAccess(next);
      setAccessLoading(false);
    },
    [clearCatalogs],
  );

  const currentAccess = useCallback(async (): Promise<Access> => {
    const next = await readAccess();
    publishAccess(next);
    return next;
  }, [publishAccess, readAccess]);

  useEffect(() => {
    mounted.current = true;
    if (!context.can_manage) {
      setAccessLoading(false);
      return () => {
        mounted.current = false;
      };
    }
    const call = ++accessSequence.current;
    void readAccess()
      .then((next) => {
        if (mounted.current && accessSequence.current === call)
          publishAccess(next);
      })
      .catch(() => {
        if (mounted.current && accessSequence.current === call) {
          clearCatalogs();
          setAccess(null);
          setAccessLoading(false);
        }
      });
    return () => {
      mounted.current = false;
      invalidatePending();
    };
  }, [
    clearCatalogs,
    context.can_manage,
    invalidatePending,
    publishAccess,
    readAccess,
  ]);

  const schoolAllowed = useCallback(
    (candidate: Access): boolean =>
      candidate.parentManager &&
      canManage(candidate, "homeschool") &&
      (!context.event ||
        context.event.allowed_actions.includes("manage_school_link")),
    [context.event],
  );

  const loadResources = useCallback(async () => {
    setResourcesLoading(true);
    setResourcesError(null);
    const call = ++resourceSequence.current;
    try {
      const current = await currentAccess();
      if (!current.parentManager)
        throw new Error("Shared resources are unavailable.");
      const result = await apiClient.calendarResources();
      const confirmed = await currentAccess();
      if (confirmed.key !== current.key || !confirmed.parentManager) {
        throw new Error(
          "Calendar access changed while resources were loading.",
        );
      }
      if (mounted.current && resourceSequence.current === call) {
        setResources(result.items.filter((item) => item.active));
      }
    } catch (error: unknown) {
      if (mounted.current && resourceSequence.current === call) {
        setResources([]);
        setResourcesError(message(error));
      }
    } finally {
      if (mounted.current && resourceSequence.current === call)
        setResourcesLoading(false);
    }
  }, [currentAccess]);

  const loadSubjects = useCallback((): Promise<void> => {
    if (subjectLoad.current) return subjectLoad.current;
    setSubjectsLoading(true);
    setSubjectsError(null);
    const call = ++subjectSequence.current;
    const request = (async () => {
      try {
        const current = await currentAccess();
        if (!schoolAllowed(current))
          throw new Error("Homeschool planning is unavailable.");
        const result = await apiClient.listHomeschoolSubjects(
          current.householdId,
        );
        const confirmed = await currentAccess();
        if (confirmed.key !== current.key || !schoolAllowed(confirmed)) {
          throw new Error(
            "Homeschool access changed while subjects were loading.",
          );
        }
        if (mounted.current && subjectSequence.current === call) {
          setSubjects(result.filter((item) => item.active));
        }
      } catch (error: unknown) {
        if (mounted.current && subjectSequence.current === call) {
          setSubjects([]);
          setSubjectsError(message(error));
        }
      } finally {
        subjectLoad.current = null;
        if (mounted.current && subjectSequence.current === call)
          setSubjectsLoading(false);
      }
    })();
    subjectLoad.current = request;
    return request;
  }, [currentAccess, schoolAllowed]);

  const loadSources = useCallback(
    async (selectedChildMemberIds: string[]) => {
      setSourcesLoading(true);
      setSourcesError(null);
      const call = ++sourceSequence.current;
      try {
        const current = await currentAccess();
        if (!current.parentManager)
          throw new Error("Linked items are unavailable.");
        const { options, failures } = await loadSourceCatalogs(
          current,
          context,
          selectedChildMemberIds,
        );
        const confirmed = await currentAccess();
        if (confirmed.key !== current.key || !confirmed.parentManager) {
          throw new Error(
            "Module access changed while linked items were loading.",
          );
        }
        if (mounted.current && sourceSequence.current === call) {
          setSources(options);
          setSourcesError(failures.length ? failures.join(" ") : null);
        }
      } catch (error: unknown) {
        if (mounted.current && sourceSequence.current === call) {
          setSources([]);
          setSourcesError(message(error));
        }
      } finally {
        if (mounted.current && sourceSequence.current === call)
          setSourcesLoading(false);
      }
    },
    [context, currentAccess],
  );

  const mutateResource = useCallback(
    async (
      key: string,
      mutation: (operation: string) => Promise<CalendarResource>,
    ) => {
      const current = await currentAccess();
      if (!current.parentManager)
        throw new Error("Shared resources are unavailable.");
      const operation = operationIds.current.get(key) ?? operationId();
      operationIds.current.set(key, operation);
      const resource = await mutation(operation);
      operationIds.current.delete(key);
      setResources((items) =>
        [...items.filter((item) => item.id !== resource.id), resource]
          .filter((item) => item.active)
          .sort((left, right) => left.name.localeCompare(right.name)),
      );
    },
    [currentAccess],
  );

  const createResource = useCallback(
    async (name: string, kind: CalendarResource["kind"]) => {
      const clean = name.trim();
      await mutateResource(
        `create:${kind}:${clean}`,
        async (operation_id) =>
          (
            await apiClient.calendarResourceCreate({
              operation_id,
              name: clean,
              kind,
            })
          ).result,
      );
    },
    [mutateResource],
  );
  const renameResource = useCallback(
    async (resource: CalendarResource, name: string) => {
      const clean = name.trim();
      await mutateResource(
        `rename:${resource.id}:${resource.version}:${clean}`,
        async (operation_id) =>
          (
            await apiClient.calendarResourceUpdate(resource.id, {
              operation_id,
              expected_version: resource.version,
              name: clean,
            })
          ).result,
      );
    },
    [mutateResource],
  );
  const retireResource = useCallback(
    async (resource: CalendarResource) => {
      const current = await currentAccess();
      if (!current.parentManager)
        throw new Error("Shared resources are unavailable.");
      const key = `retire:${resource.id}:${resource.version}`;
      const operation_id = operationIds.current.get(key) ?? operationId();
      operationIds.current.set(key, operation_id);
      await apiClient.calendarResourceDelete(resource.id, {
        operation_id,
        expected_version: resource.version,
      });
      operationIds.current.delete(key);
      setResources((items) => items.filter((item) => item.id !== resource.id));
    },
    [currentAccess],
  );

  const verifyWrite = useCallback(
    async (event: CalendarEventChanges) => {
      const current = await readAccess();
      if (accessInvalidated) {
        throw new Error(
          "Your account or module access changed. Reopen the event to continue.",
        );
      }
      if (!current.calendarManage) {
        throw new Error(
          "Calendar access changed. Review this event before saving.",
        );
      }
      if (
        initialAccessKey.current !== null &&
        initialAccessKey.current !== current.key
      ) {
        publishAccess(current);
        throw new Error(
          "Your account or module access changed. Review the event before saving.",
        );
      }
      publishAccess(current);
      if (event.school_link !== undefined && !schoolAllowed(current)) {
        throw new Error(
          "Homeschool access changed. Review the school plan before saving.",
        );
      }
      const unavailable = event.source_links?.find(
        (link) => !canView(current, sourceModule(link.kind)),
      );
      if (unavailable) {
        throw new Error(
          "Linked-item access changed. Review linked items before saving.",
        );
      }
    },
    [accessInvalidated, publishAccess, readAccess, schoolAllowed],
  );

  return {
    accessLoading,
    accessInvalidated,
    canManageResources: Boolean(access?.parentManager),
    canManageSchool: Boolean(access && schoolAllowed(access)),
    canLinkSources: Boolean(
      access?.parentManager &&
      ["discovery-lab", "recipes", "chores"].some((key) =>
        canView(access, key),
      ),
    ),
    resources,
    resourcesLoading,
    resourcesError,
    subjects,
    subjectsLoading,
    subjectsError,
    sources,
    sourcesLoading,
    sourcesError,
    loadResources,
    loadSubjects,
    loadSources,
    createResource,
    renameResource,
    retireResource,
    verifyWrite,
  };
}
