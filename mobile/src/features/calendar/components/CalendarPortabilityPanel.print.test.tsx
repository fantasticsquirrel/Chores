import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import * as Print from "expo-print";

import type {
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api/models/calendar";

import { ApiClientError, apiClient } from "../../../api/client";
import { CalendarPortabilityPanel } from "./CalendarPortabilityPanel";

type PrintPreviewProps = React.ComponentProps<
  typeof import("./CalendarPrintPreview").CalendarPrintPreview
>;

const mockPrintPreviewRender = jest.fn<(props: PrintPreviewProps) => void>();

jest.mock("expo-document-picker", () => ({ getDocumentAsync: jest.fn() }));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { Base64: "base64" },
  deleteAsync: jest.fn(),
  getInfoAsync: jest.fn(),
  writeAsStringAsync: jest.fn(),
}));
jest.mock("expo-sharing", () => ({
  isAvailableAsync: jest.fn(),
  shareAsync: jest.fn(),
}));
jest.mock("expo-print", () => ({ printAsync: jest.fn() }));
jest.mock("./CalendarPrintPreview", () => {
  const actual = jest.requireActual<
    typeof import("./CalendarPrintPreview")
  >("./CalendarPrintPreview");
  return {
    CalendarPrintPreview: (props: PrintPreviewProps) => {
      mockPrintPreviewRender(props);
      return actual.CalendarPrintPreview(props);
    },
  };
});

const filter: CalendarFilter = {
  member_ids: [],
  member_match: "any",
  include_visible_to: false,
  layers: ["events"],
  scopes: [],
  tags: [],
  statuses: [],
  busy_modes: [],
  homeschool_only: false,
  show_completed_chores: false,
};
const member: CalendarMember = {
  id: "member-self",
  kind: "child",
  display_name: "Mira",
  accent: "#9b7de5",
  active_from: null,
  active_until: null,
  is_self: true,
  can_view: true,
  can_schedule: true,
};
const occurrence: CalendarOccurrence = {
  event_id: "event-1",
  event_version: 1,
  original_occurrence_key: "2026-12-18T09:00",
  original_start_local: "2026-12-18T09:00",
  display_start: "2026-12-18T09:00",
  display_end: "2026-12-18T10:00",
  display_start_date: "2026-12-18",
  display_end_date_exclusive: "2026-12-19",
  timezone: "Europe/Berlin",
  all_day: false,
  title: "Library club",
  scope: "personal",
  status: "confirmed",
  busy_mode: "busy",
  tags: [],
  participant_member_ids: [member.id],
  viewer_member_ids: [],
  driver_member_ids: [],
  has_conflict: false,
  source_kinds: ["event"],
  allowed_actions: ["view"],
};
const allowed = {
  can_manage: false,
  items: [
    {
      member_id: member.id,
      display_name: member.display_name,
      allowed: true,
      version: 2,
    },
  ],
};

function panel(overrides: Partial<React.ComponentProps<typeof CalendarPortabilityPanel>> = {}) {
  return (
    <CalendarPortabilityPanel
      accountKey="7:2"
      actorMemberId={member.id}
      actorRole="CHILD"
      canImport={false}
      canExport
      canPublish={false}
      filter={filter}
      members={[member]}
      occurrences={[occurrence]}
      onAccessRevoked={jest.fn()}
      onClose={jest.fn()}
      onImported={async () => undefined}
      printSnapshotReady
      range={{ start: "2026-12-18", end: "2026-12-25" }}
      timeFormat="12h"
      timezone="Europe/Berlin"
      {...overrides}
    />
  );
}

async function openPreview() {
  const preview = await screen.findByRole("button", { name: "Preview print / save" });
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.press(preview);
  expect(screen.getByText("Print preview")).toBeTruthy();
}

describe("CalendarPortabilityPanel native print/save", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(apiClient, "calendarExportConsent").mockResolvedValue(allowed);
    jest.mocked(Print.printAsync).mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("shows the exact privacy-minimal preview before freshly verifying and printing", async () => {
    render(panel());
    await openPreview();

    expect(screen.getByText("2026-12-18 to 2026-12-25 (end exclusive)")).toBeTruthy();
    expect(screen.getByText("Time zone: Europe/Berlin")).toBeTruthy();
    expect(screen.getByText("People: Mira")).toBeTruthy();
    expect(screen.getByText("9:00 AM–10:00 AM · Library club")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));

    await waitFor(() => expect(Print.printAsync).toHaveBeenCalledTimes(1));
    expect(apiClient.calendarExportConsent).toHaveBeenCalledTimes(2);
    expect(Print.printAsync).toHaveBeenCalledWith({
      html: expect.stringContaining("Library club"),
    });
  });

  it("fails closed when consent is revoked after the preview", async () => {
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockResolvedValueOnce(allowed)
      .mockResolvedValueOnce({
        can_manage: false,
        items: [{ ...allowed.items[0]!, allowed: false, version: 3 }],
      });
    render(panel());
    await openPreview();
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));

    expect(await screen.findByText(/current child export consent/)).toBeTruthy();
    expect(Print.printAsync).not.toHaveBeenCalled();
  });

  it("permits only one print attempt during fast repeated presses", async () => {
    let resolveConsent: ((value: typeof allowed) => void) | undefined;
    const pending = new Promise<typeof allowed>((resolve) => {
      resolveConsent = resolve;
    });
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockResolvedValueOnce(allowed)
      .mockImplementationOnce(() => pending);
    render(panel());
    await openPreview();
    const print = screen.getByRole("button", { name: "Print / Save schedule" });
    fireEvent.press(print);
    fireEvent.press(print);
    expect(apiClient.calendarExportConsent).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolveConsent?.(allowed);
      await pending;
    });
    await waitFor(() => expect(Print.printAsync).toHaveBeenCalledTimes(1));
  });

  it("does not print from a detached callback after unmount", async () => {
    let resolveConsent: ((value: typeof allowed) => void) | undefined;
    const pending = new Promise<typeof allowed>((resolve) => {
      resolveConsent = resolve;
    });
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockResolvedValueOnce(allowed)
      .mockImplementationOnce(() => pending);
    const view = render(panel());
    await openPreview();
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));
    view.unmount();
    await act(async () => {
      resolveConsent?.(allowed);
      await pending;
    });
    expect(Print.printAsync).not.toHaveBeenCalled();
  });

  it("ignores a deferred access rejection after unmount even when abort is not honored", async () => {
    let rejectConsent: ((reason: unknown) => void) | undefined;
    let printSignal: AbortSignal | undefined;
    const pending = new Promise<typeof allowed>((_resolve, reject) => {
      rejectConsent = reject;
    });
    const onAccessRevoked = jest.fn();
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockResolvedValueOnce(allowed)
      .mockImplementationOnce((options) => {
        printSignal = options?.signal;
        return pending;
      });
    const view = render(panel({ onAccessRevoked }));
    await openPreview();
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));
    view.unmount();

    expect(printSignal?.aborted).toBe(true);
    await act(async () => {
      rejectConsent?.(
        new ApiClientError(403, "Calendar access is disabled.", {
          error: { code: "forbidden" },
        }),
      );
      await pending.catch(() => undefined);
    });
    expect(onAccessRevoked).not.toHaveBeenCalled();
    expect(Print.printAsync).not.toHaveBeenCalled();
  });

  it("does not print the previous account after an account switch", async () => {
    let resolveConsent: ((value: typeof allowed) => void) | undefined;
    const pending = new Promise<typeof allowed>((resolve) => {
      resolveConsent = resolve;
    });
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockResolvedValueOnce(allowed)
      .mockImplementationOnce(() => pending)
      .mockResolvedValueOnce({ can_manage: false, items: [] });
    const view = render(panel());
    await openPreview();
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));
    view.rerender(panel({ accountKey: "8:9", actorMemberId: "member-new" }));
    await act(async () => {
      resolveConsent?.(allowed);
      await pending;
    });
    expect(Print.printAsync).not.toHaveBeenCalled();
  });

  it("does not render the previous account preview during an account switch", async () => {
    const view = render(panel());
    await openPreview();
    const renderCount = mockPrintPreviewRender.mock.calls.length;
    const detachedPrint = mockPrintPreviewRender.mock.calls.at(-1)?.[0].onPrint;

    view.rerender(panel({ accountKey: "8:9", actorMemberId: "member-new" }));

    expect(mockPrintPreviewRender).toHaveBeenCalledTimes(renderCount);
    expect(screen.queryByText("Print preview")).toBeNull();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Preview print / save" }),
      ).toBeEnabled(),
    );
    await act(async () => {
      detachedPrint?.();
      await Promise.resolve();
    });
    expect(mockPrintPreviewRender).toHaveBeenCalledTimes(renderCount);
    expect(apiClient.calendarExportConsent).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/changed since this preview/)).toBeNull();
  });

  it("ignores a deferred access rejection owned by the previous account", async () => {
    let rejectConsent: ((reason: unknown) => void) | undefined;
    let printSignal: AbortSignal | undefined;
    const pending = new Promise<typeof allowed>((_resolve, reject) => {
      rejectConsent = reject;
    });
    const previousAccessRevoked = jest.fn();
    const currentAccessRevoked = jest.fn();
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockResolvedValueOnce(allowed)
      .mockImplementationOnce((options) => {
        printSignal = options?.signal;
        return pending;
      })
      .mockResolvedValueOnce({ can_manage: false, items: [] });
    const view = render(panel({ onAccessRevoked: previousAccessRevoked }));
    await openPreview();
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));
    view.rerender(
      panel({
        accountKey: "8:9",
        actorMemberId: "member-new",
        onAccessRevoked: currentAccessRevoked,
      }),
    );

    expect(printSignal?.aborted).toBe(true);
    await screen.findByText(
      "Calendar file export is unavailable until a managing parent allows it.",
    );
    await act(async () => {
      rejectConsent?.(
        new ApiClientError(403, "Previous account access is disabled.", {
          error: { code: "forbidden" },
        }),
      );
      await pending.catch(() => undefined);
    });
    expect(previousAccessRevoked).not.toHaveBeenCalled();
    expect(currentAccessRevoked).not.toHaveBeenCalled();
    expect(screen.queryByText(/Previous account access is disabled/)).toBeNull();
    expect(Print.printAsync).not.toHaveBeenCalled();
  });

  it("does not print after sign-out invalidates the authenticated actor", async () => {
    let resolveConsent: ((value: typeof allowed) => void) | undefined;
    const pending = new Promise<typeof allowed>((resolve) => {
      resolveConsent = resolve;
    });
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockResolvedValueOnce(allowed)
      .mockImplementationOnce(() => pending);
    render(panel());
    await openPreview();
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));
    apiClient.clearAuthentication();
    await act(async () => {
      resolveConsent?.(allowed);
      await pending;
    });
    expect(Print.printAsync).not.toHaveBeenCalled();
  });

  it("ignores stale access errors after the authentication generation changes", async () => {
    let rejectConsent: ((reason: unknown) => void) | undefined;
    const pending = new Promise<typeof allowed>((_resolve, reject) => {
      rejectConsent = reject;
    });
    const onAccessRevoked = jest.fn();
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockResolvedValueOnce(allowed)
      .mockImplementationOnce(() => pending);
    render(panel({ onAccessRevoked }));
    await openPreview();
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));
    apiClient.clearAuthentication();

    await act(async () => {
      rejectConsent?.(
        new ApiClientError(401, "Previous session expired.", {
          error: { code: "unauthorized" },
        }),
      );
      await pending.catch(() => undefined);
    });
    expect(onAccessRevoked).not.toHaveBeenCalled();
    expect(screen.queryByText(/Previous session expired/)).toBeNull();
    expect(Print.printAsync).not.toHaveBeenCalled();
  });

  it("does not start printing from a callback detached from a closed preview", async () => {
    render(panel());
    await openPreview();
    const detachedPrint = mockPrintPreviewRender.mock.calls.at(-1)?.[0].onPrint;
    fireEvent.press(screen.getByRole("button", { name: "Cancel print preview" }));
    expect(screen.queryByText("Print preview")).toBeNull();

    await act(async () => {
      detachedPrint?.();
      await Promise.resolve();
    });
    expect(apiClient.calendarExportConsent).toHaveBeenCalledTimes(1);
    expect(Print.printAsync).not.toHaveBeenCalled();
  });

  it("blocks partial or stale snapshots and invalidates a changed preview", async () => {
    const view = render(panel({ printSnapshotReady: false }));
    expect(await screen.findByRole("button", { name: "Preview print / save" })).toBeDisabled();
    expect(screen.getByText(/current, complete calendar range/)).toBeTruthy();

    view.rerender(panel());
    await openPreview();
    view.rerender(
      panel({ occurrences: [{ ...occurrence, event_version: 2, title: "Changed" }] }),
    );
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));
    expect(await screen.findByText(/changed since this preview/)).toBeTruthy();
    expect(Print.printAsync).not.toHaveBeenCalled();
  });

  it("fails closed on access loss and printer/storage failure", async () => {
    const onAccessRevoked = jest.fn();
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockResolvedValueOnce(allowed)
      .mockRejectedValueOnce(
        new ApiClientError(403, "Calendar access is disabled.", {
          error: { code: "forbidden" },
        }),
      );
    const view = render(panel({ onAccessRevoked }));
    await openPreview();
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));
    expect(await screen.findByText(/Could not print or save schedule/)).toBeTruthy();
    expect(onAccessRevoked).toHaveBeenCalledTimes(1);
    expect(Print.printAsync).not.toHaveBeenCalled();

    jest.mocked(apiClient.calendarExportConsent).mockResolvedValue(allowed);
    jest.mocked(Print.printAsync).mockRejectedValueOnce(new Error("Storage unavailable"));
    view.rerender(panel());
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));
    expect(await screen.findByText(/Storage unavailable/)).toBeTruthy();
  });

  it("reports a current 401 when revocation clears the real client authentication", async () => {
    const onAccessRevoked = jest.fn(() => apiClient.clearAuthentication());
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockResolvedValueOnce(allowed)
      .mockRejectedValueOnce(
        new ApiClientError(401, "Session expired.", {
          error: { code: "unauthorized" },
        }),
      );
    render(panel({ onAccessRevoked }));
    await openPreview();
    fireEvent.press(screen.getByRole("button", { name: "Print / Save schedule" }));

    expect(await screen.findByText(/Session expired/)).toBeTruthy();
    expect(onAccessRevoked).toHaveBeenCalledTimes(1);
    expect(Print.printAsync).not.toHaveBeenCalled();
  });
});
