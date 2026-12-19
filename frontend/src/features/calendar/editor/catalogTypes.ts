import type {
  CalendarResource,
  CalendarSourceLinkKind,
  HomeschoolSubject,
} from "@family-manager/family-api";

export type SourceCatalogOption = {
  kind: Extract<
    CalendarSourceLinkKind,
    "discovery_activity" | "recipe" | "chore_reservation"
  >;
  id: string;
  label: string;
};

export type EditorCatalogs = {
  accessLoading: boolean;
  accessInvalidated: boolean;
  canManageResources: boolean;
  canManageSchool: boolean;
  canLinkSources: boolean;
  resources: CalendarResource[];
  resourcesLoading: boolean;
  resourcesError: string | null;
  subjects: HomeschoolSubject[];
  subjectsLoading: boolean;
  subjectsError: string | null;
  sources: SourceCatalogOption[];
  sourcesLoading: boolean;
  sourcesError: string | null;
  loadResources: () => Promise<void>;
  loadSubjects: () => Promise<void>;
  loadSources: (selectedChildMemberIds: string[]) => Promise<void>;
  createResource: (
    name: string,
    kind: CalendarResource["kind"],
  ) => Promise<void>;
  renameResource: (resource: CalendarResource, name: string) => Promise<void>;
  retireResource: (resource: CalendarResource) => Promise<void>;
};
