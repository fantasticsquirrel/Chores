import { useCallback, useEffect, useRef, useState } from "react";

import type {
  AuthSessionResponse,
  CalendarMember,
  CalendarResource,
  HomeschoolSubject,
} from "@family-manager/family-api/models";

import { apiClient } from "../../../api/client";
import { formatError } from "../../../utils/format";
import { newOperationId, type CalendarEditorDraft } from "./editorState";
import {
  catalogAccess,
  choreOptions,
  discoveryOptions,
  EMPTY_CATALOG_ACCESS,
  recipeOptions,
  sourceKindAllowed,
  type EditorCatalogAccess,
  type EditorSourceOption,
} from "./editorCatalogs";

export type { EditorCatalogAccess, EditorSourceOption } from "./editorCatalogs";

type CatalogState = "idle" | "loading" | "ready" | "unavailable";
type ResourceOperation = { key: string; id: string } | null;

export function useEditorCatalogs(input: {
  canManage: boolean;
  modeKey: string;
  writeLocked?: boolean;
}) {
  const [access, setAccess] =
    useState<EditorCatalogAccess>(EMPTY_CATALOG_ACCESS);
  const [detailsState, setDetailsState] = useState<CatalogState>("idle");
  const [resourceState, setResourceState] = useState<CatalogState>("idle");
  const [resources, setResources] = useState<CalendarResource[]>([]);
  const [subjects, setSubjects] = useState<HomeschoolSubject[]>([]);
  const [sourceOptions, setSourceOptions] = useState<EditorSourceOption[]>([]);
  const [catalogErrors, setCatalogErrors] = useState<string[]>([]);
  const [resourceError, setResourceError] = useState<string | null>(null);
  const [resourceBusy, setResourceBusy] = useState(false);
  const alive = useRef(true);
  const request = useRef({ details: 0, resources: 0 });
  const readingSession = useRef(false);
  const resourceOperation = useRef<ResourceOperation>(null);

  const clear = useCallback(() => {
    request.current.details += 1;
    request.current.resources += 1;
    setAccess(EMPTY_CATALOG_ACCESS);
    setDetailsState("idle");
    setResourceState("idle");
    setResources([]);
    setSubjects([]);
    setSourceOptions([]);
    setCatalogErrors([]);
    setResourceError(null);
    setResourceBusy(false);
    resourceOperation.current = null;
  }, []);

  useEffect(() => {
    alive.current = true;
    clear();
    const unsubscribe = apiClient.subscribeAuthentication(() => {
      if (!readingSession.current) clear();
    });
    return () => {
      alive.current = false;
      clear();
      unsubscribe();
    };
  }, [clear, input.modeKey, input.writeLocked]);

  const withAccess = useCallback(
    async <T>(
      current: () => boolean,
      task: (
        session: AuthSessionResponse,
        checked: EditorCatalogAccess,
      ) => Promise<T>,
    ): Promise<T> => {
      if (input.writeLocked)
        throw new Error("Calendar access is being refreshed.");
      readingSession.current = true;
      let session: AuthSessionResponse;
      try {
        session = await apiClient.getCurrentSession();
      } finally {
        readingSession.current = false;
      }
      const authenticationGeneration = apiClient.authenticationGeneration;
      return apiClient.withAuthentication(
        authenticationGeneration,
        async () => {
          const modules = (await apiClient.getMyModules()).modules;
          const checked = catalogAccess(session, modules, input.canManage);
          return task(session, checked);
        },
        () => alive.current && current(),
      );
    },
    [input.canManage, input.writeLocked],
  );

  const loadResources = useCallback(async () => {
    const id = ++request.current.resources;
    setResourceState("loading");
    setResourceError(null);
    try {
      const result = await withAccess(
        () => id === request.current.resources,
        async (_session, checked) => {
          if (!checked.parentManager) return { checked, items: [] };
          const response = await apiClient.calendarResources();
          return {
            checked,
            items: response.items.filter(
              (item) => item.active && item.allowed_actions.includes("manage"),
            ),
          };
        },
      );
      if (!alive.current || id !== request.current.resources) return;
      setAccess(result.checked);
      setResources(result.items);
      setResourceState(result.checked.parentManager ? "ready" : "unavailable");
    } catch (caught) {
      if (!alive.current || id !== request.current.resources) return;
      setResources([]);
      setResourceState("unavailable");
      setResourceError(formatError(caught));
    }
  }, [withAccess]);

  const loadDetails = useCallback(
    async (draft: CalendarEditorDraft, members: CalendarMember[]) => {
      const id = ++request.current.details;
      setDetailsState("loading");
      setCatalogErrors([]);
      try {
        const result = await withAccess(
          () => id === request.current.details,
          async (session, checked) => {
            if (!checked.parentManager) {
              return { checked, subjects: [], options: [], errors: [] };
            }
            const subjectTask: Promise<HomeschoolSubject[]> =
              checked.homeschoolManage
                ? apiClient.listHomeschoolSubjects(session.user.household_id)
                : Promise.resolve([]);
            const discoveryTask: Promise<EditorSourceOption[]> =
              checked.discoveryView
                ? discoveryOptions(draft, members)
                : Promise.resolve([]);
            const recipeTask: Promise<EditorSourceOption[]> =
              checked.recipesView
                ? recipeOptions(session)
                : Promise.resolve([]);
            const choreTask: Promise<EditorSourceOption[]> = checked.choresView
              ? choreOptions(draft, members)
              : Promise.resolve([]);
            const tasks = await Promise.allSettled([
              subjectTask,
              discoveryTask,
              recipeTask,
              choreTask,
            ] as const);
            const errors: string[] = [];
            if (tasks[0].status === "rejected")
              errors.push(
                "Could not load Homeschool subjects. Your event changes are kept.",
              );
            if (tasks[1].status === "rejected")
              errors.push(
                "Could not load Discovery activities. Your event changes are kept.",
              );
            if (tasks[2].status === "rejected")
              errors.push(
                "Could not load recipes. Your event changes are kept.",
              );
            if (tasks[3].status === "rejected")
              errors.push(
                "Could not load Chore reservations. Your event changes are kept.",
              );
            return {
              checked,
              subjects:
                tasks[0].status === "fulfilled"
                  ? tasks[0].value.filter((subject) => subject.active)
                  : [],
              options: [
                ...(tasks[1].status === "fulfilled" ? tasks[1].value : []),
                ...(tasks[2].status === "fulfilled" ? tasks[2].value : []),
                ...(tasks[3].status === "fulfilled" ? tasks[3].value : []),
              ],
              errors,
            };
          },
        );
        if (!alive.current || id !== request.current.details) return;
        setAccess(result.checked);
        setSubjects(result.subjects);
        setSourceOptions(result.options);
        setCatalogErrors(result.errors);
        setDetailsState(result.checked.parentManager ? "ready" : "unavailable");
      } catch {
        if (!alive.current || id !== request.current.details) return;
        setAccess(EMPTY_CATALOG_ACCESS);
        setSubjects([]);
        setSourceOptions([]);
        setCatalogErrors([
          "Could not verify linked modules. Your event changes are kept.",
        ]);
        setDetailsState("unavailable");
      }
    },
    [withAccess],
  );

  const prepareDraftForSave = useCallback(
    async (draft: CalendarEditorDraft): Promise<CalendarEditorDraft> => {
      const usesCatalog =
        draft.schoolEnabled ||
        draft.sourceLinks.length > 0 ||
        draft.resourceReservations.length > 0 ||
        draft.transportLegs.some((leg) => leg.resource_ids.length > 0);
      if (!usesCatalog) return draft;
      return withAccess(
        () => alive.current,
        async (session, checked) => {
          if (!checked.calendarManage) {
            throw new Error("Calendar management access is unavailable.");
          }
          if (!checked.parentManager) {
            return withoutCatalogLinks(draft);
          }
          let next: CalendarEditorDraft = {
            ...draft,
            sourceLinks: draft.sourceLinks.filter((link) =>
              sourceKindAllowed(link.kind, checked),
            ),
          };
          if (!checked.homeschoolManage) {
            next = {
              ...next,
              schoolEnabled: false,
              schoolStudentMemberIds: [],
              schoolSubjectIds: [],
            };
          } else if (next.schoolEnabled && next.schoolSubjectIds.length > 0) {
            const currentSubjects = await apiClient.listHomeschoolSubjects(
              session.user.household_id,
            );
            const activeIds = new Set(
              currentSubjects
                .filter((item) => item.active)
                .map((item) => String(item.id)),
            );
            if (next.schoolSubjectIds.some((id) => !activeIds.has(id))) {
              throw new Error(
                "A Homeschool subject is no longer available. Review Homeschool details.",
              );
            }
          }
          const resourceIds = new Set([
            ...next.resourceReservations.map((item) => item.resource_id),
            ...next.transportLegs.flatMap((leg) => leg.resource_ids),
          ]);
          if (resourceIds.size > 0) {
            const response = await apiClient.calendarResources();
            const activeIds = new Set(
              response.items
                .filter((item) => item.active)
                .map((item) => item.id),
            );
            if ([...resourceIds].some((id) => !activeIds.has(id))) {
              throw new Error(
                "A shared resource is no longer available. Review shared resources.",
              );
            }
          }
          if (alive.current) setAccess(checked);
          return next;
        },
      );
    },
    [withAccess],
  );

  async function createResource(name: string, kind: CalendarResource["kind"]) {
    const normalized = name.trim();
    if (!normalized || resourceBusy) return false;
    return resourceMutation(
      `create:${normalized}:${kind}`,
      async (operationId) =>
        (
          await apiClient.calendarResourceCreate({
            operation_id: operationId,
            name: normalized,
            kind,
          })
        ).result,
    );
  }

  async function renameResource(resource: CalendarResource, name: string) {
    const normalized = name.trim();
    if (!normalized || normalized === resource.name || resourceBusy)
      return false;
    return resourceMutation(
      `rename:${resource.id}:${resource.version}:${normalized}`,
      async (operationId) =>
        (
          await apiClient.calendarResourceUpdate(resource.id, {
            operation_id: operationId,
            expected_version: resource.version,
            name: normalized,
          })
        ).result,
    );
  }

  async function retireResource(resource: CalendarResource) {
    if (resourceBusy) return false;
    return resourceMutation(
      `retire:${resource.id}:${resource.version}`,
      async (operationId) => {
        await apiClient.calendarResourceDelete(resource.id, {
          operation_id: operationId,
          expected_version: resource.version,
        });
        return null;
      },
    );
  }

  async function resourceMutation(
    key: string,
    mutate: (operationId: string) => Promise<CalendarResource | null>,
  ): Promise<boolean> {
    setResourceBusy(true);
    setResourceError(null);
    try {
      const result = await withAccess(
        () => alive.current,
        async (_session, checked) => {
          if (!checked.parentManager)
            throw new Error("Calendar resource management is unavailable.");
          return { checked, resource: await mutate(resourceOperationId(key)) };
        },
      );
      if (!alive.current) return false;
      setAccess(result.checked);
      setResources((old) =>
        result.resource === null
          ? old.filter((item) => !key.startsWith(`retire:${item.id}:`))
          : [
              ...old.filter((item) => item.id !== result.resource?.id),
              result.resource,
            ]
              .filter(
                (item): item is CalendarResource =>
                  item !== null && item.active,
              )
              .sort((a, b) => a.name.localeCompare(b.name)),
      );
      resourceOperation.current = null;
      return true;
    } catch (caught) {
      if (alive.current) setResourceError(formatError(caught));
      return false;
    } finally {
      if (alive.current) setResourceBusy(false);
    }
  }

  function resourceOperationId(key: string) {
    if (resourceOperation.current?.key === key)
      return resourceOperation.current.id;
    resourceOperation.current = { key, id: newOperationId() };
    return resourceOperation.current.id;
  }

  return {
    access,
    catalogErrors,
    createResource,
    detailsLoading: detailsState === "loading",
    detailsReady: detailsState === "ready" || detailsState === "unavailable",
    loadDetails,
    loadResources,
    prepareDraftForSave,
    renameResource,
    resourceBusy,
    resourceError,
    resources,
    resourcesLoading: resourceState === "loading",
    resourcesReady:
      resourceState === "ready" || resourceState === "unavailable",
    retireResource,
    sourceOptions,
    subjects,
  };
}

function withoutCatalogLinks(draft: CalendarEditorDraft): CalendarEditorDraft {
  return {
    ...draft,
    schoolEnabled: false,
    schoolStudentMemberIds: [],
    schoolSubjectIds: [],
    sourceLinks: [],
    resourceReservations: [],
    transportLegs: draft.transportLegs.map((leg) => ({
      ...leg,
      resource_ids: [],
    })),
  };
}
