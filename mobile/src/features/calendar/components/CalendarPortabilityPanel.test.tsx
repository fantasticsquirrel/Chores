import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { Alert } from "react-native";

import { apiClient } from "../../../api/client";
import { CalendarPortabilityPanel } from "./CalendarPortabilityPanel";

jest.mock("expo-document-picker", () => ({ getDocumentAsync: jest.fn() }));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { Base64: "base64" },
  getInfoAsync: jest.fn(),
  deleteAsync: jest.fn(),
  writeAsStringAsync: jest.fn(),
}));
jest.mock("expo-sharing", () => ({
  isAvailableAsync: jest.fn(),
  shareAsync: jest.fn(),
}));

const filter = {
  member_ids: ["child:2"],
  member_match: "only" as const,
  include_visible_to: false,
  layers: ["events" as const],
  scopes: ["personal" as const],
  tags: [],
  statuses: [],
  busy_modes: [],
  homeschool_only: false,
  show_completed_chores: false,
};
const printProps = {
  actorMemberId: null,
  actorRole: "PARENT" as const,
  members: [],
  occurrences: [],
  printSnapshotReady: false,
  timeFormat: "12h" as const,
};
const preview = {
  id: "preview-1",
  expires_at: "2026-12-18T23:00:00Z",
  timezone_choices_required: [
    { source_tzid: "Custom/Zone", candidates: ["Europe/Berlin"] },
  ],
  items: [
    {
      id: "new",
      title: "New plan",
      source_tzid: "Custom/Zone",
      time: {
        all_day: false as const,
        start: "2026-12-20T09:00",
        end: "2026-12-20T10:00",
        timezone: "UTC",
      },
      recurrence: null,
      exception_count: 0,
      duplicate: false,
      conflict_count: 1,
      warnings: ["Alarm ignored"],
      action: "create" as const,
    },
    {
      id: "duplicate",
      title: "Existing plan",
      source_tzid: null,
      time: {
        all_day: true as const,
        start: "2026-12-21",
        end: "2026-12-22",
        timezone: "Europe/Berlin",
      },
      recurrence: null,
      exception_count: 0,
      duplicate: true,
      conflict_count: 0,
      warnings: [],
      action: "review_update" as const,
    },
  ],
  skipped: [{ component_index: 3, reason: "Invitation ignored" }],
};

describe("CalendarPortabilityPanel", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .mocked(FileSystem.deleteAsync)
      .mockImplementation(() => Promise.resolve());
    jest.mocked(DocumentPicker.getDocumentAsync).mockResolvedValue({
      canceled: false,
      assets: [
        {
          uri: "file:///cache/input.ics",
          name: "input.ics",
          mimeType: "text/calendar",
          size: 120,
          file: undefined,
          lastModified: 0,
        },
      ],
    });
    jest
      .spyOn(apiClient, "calendarImportPreview")
      .mockResolvedValue({ preview });
    jest.spyOn(apiClient, "calendarExportConsent").mockResolvedValue({
      can_manage: true,
      items: [
        {
          member_id: "11111111-1111-1111-1111-111111111111",
          display_name: "Mira",
          allowed: false,
          version: 0,
        },
      ],
    });
    jest.spyOn(apiClient, "calendarExportConsentUpdate").mockResolvedValue({
      result: {
        member_id: "11111111-1111-1111-1111-111111111111",
        display_name: "Mira",
        allowed: true,
        version: 1,
      },
      operation_id: "allow",
      replayed: false,
      affected_dates: [],
    });
    jest.spyOn(apiClient, "calendarImportCommit").mockResolvedValue({
      result: {
        created_event_ids: ["event-1"],
        updated_event_ids: [],
        skipped_count: 1,
      },
      operation_id: "op",
      replayed: false,
      affected_dates: ["2026-12-20"],
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("cleans the picked cache file and posts only explicit item and source-zone choices", async () => {
    render(
      <CalendarPortabilityPanel
        {...printProps}
        accountKey="1:1"
        canImport
        canExport
        canPublish
        filter={filter}
        range={{ start: "2026-12-18", end: "2026-12-25" }}
        timezone="Europe/Berlin"
        onClose={jest.fn()}
        onImported={async () => undefined}
        onAccessRevoked={jest.fn()}
      />,
    );
    fireEvent.press(screen.getByRole("button", { name: "Choose .ics file" }));
    expect(await screen.findByText("New plan")).toBeTruthy();
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
      "file:///cache/input.ics",
      { idempotent: true },
    );
    expect(
      screen.getAllByRole("radio", { name: "Skip" })[1]?.props
        .accessibilityState.checked,
    ).toBe(true);
    fireEvent.press(screen.getByRole("radio", { name: "Europe/Berlin" }));
    fireEvent(
      screen.getByLabelText("Publish New plan to family"),
      "valueChange",
      true,
    );
    fireEvent.press(
      screen.getByRole("button", { name: "Import reviewed items" }),
    );
    await waitFor(() =>
      expect(apiClient.calendarImportCommit).toHaveBeenCalledWith(
        "preview-1",
        expect.objectContaining({
          selections: [
            {
              item_id: "new",
              action: "create",
              publish: true,
              timezone: "Europe/Berlin",
            },
            { item_id: "duplicate", action: "skip", publish: false },
          ],
        }),
      ),
    );
  });

  it("shows allowed child export without exposing parent import or publication", async () => {
    jest.mocked(apiClient.calendarExportConsent).mockResolvedValue({
      can_manage: false,
      items: [
        {
          member_id: "11111111-1111-1111-1111-111111111111",
          display_name: "Mira",
          allowed: true,
          version: 1,
        },
      ],
    });
    render(
      <CalendarPortabilityPanel
        {...printProps}
        accountKey="1:2"
        canImport={false}
        canExport
        canPublish={false}
        filter={filter}
        range={{ start: "2026-12-18", end: "2026-12-25" }}
        timezone="Europe/Berlin"
        onClose={jest.fn()}
        onImported={async () => undefined}
        onAccessRevoked={jest.fn()}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Choose .ics file" }),
    ).toBeNull();
    expect(
      await screen.findByRole("button", {
        name: "Export visible range (.ics)",
      }),
    ).toBeEnabled();
  });

  it("keeps child export unavailable when explicit consent is missing", async () => {
    jest.mocked(apiClient.calendarExportConsent).mockResolvedValue({
      can_manage: false,
      items: [
        {
          member_id: "11111111-1111-1111-1111-111111111111",
          display_name: "Mira",
          allowed: false,
          version: 0,
        },
      ],
    });
    render(
      <CalendarPortabilityPanel
        {...printProps}
        accountKey="1:2"
        canImport={false}
        canExport
        canPublish={false}
        filter={filter}
        range={{ start: "2026-12-18", end: "2026-12-25" }}
        timezone="Europe/Berlin"
        onClose={jest.fn()}
        onImported={async () => undefined}
        onAccessRevoked={jest.fn()}
      />,
    );
    expect(
      await screen.findByText(
        "Calendar file export is unavailable until a managing parent allows it.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Export visible range (.ics)" }),
    ).toBeDisabled();
  });

  it("lets a managing parent deliberately allow a named child", async () => {
    render(
      <CalendarPortabilityPanel
        {...printProps}
        accountKey="1:1"
        canImport
        canExport
        canPublish
        filter={filter}
        range={{ start: "2026-12-18", end: "2026-12-25" }}
        timezone="Europe/Berlin"
        onClose={jest.fn()}
        onImported={async () => undefined}
        onAccessRevoked={jest.fn()}
      />,
    );
    fireEvent(
      await screen.findByLabelText("Allow Mira to export their personal plans"),
      "valueChange",
      true,
    );
    await waitFor(() =>
      expect(apiClient.calendarExportConsentUpdate).toHaveBeenCalledWith(
        "11111111-1111-1111-1111-111111111111",
        expect.objectContaining({ expected_version: 0, enabled: true }),
      ),
    );
  });

  it("discards a late consent response after the account changes", async () => {
    let resolveFirst:
      | ((value: {
          can_manage: false;
          items: Array<{
            member_id: string;
            display_name: string;
            allowed: boolean;
            version: number;
          }>;
        }) => void)
      | null = null;
    const first = new Promise<{
      can_manage: false;
      items: Array<{
        member_id: string;
        display_name: string;
        allowed: boolean;
        version: number;
      }>;
    }>((resolve) => {
      resolveFirst = resolve;
    });
    jest
      .mocked(apiClient.calendarExportConsent)
      .mockImplementationOnce(() => first)
      .mockResolvedValueOnce({
        can_manage: false,
        items: [
          {
            member_id: "22222222-2222-2222-2222-222222222222",
            display_name: "Second",
            allowed: false,
            version: 0,
          },
        ],
      });
    const panel = (accountKey: string) => (
      <CalendarPortabilityPanel
        {...printProps}
        accountKey={accountKey}
        canImport={false}
        canExport
        canPublish={false}
        filter={filter}
        range={{ start: "2026-12-18", end: "2026-12-25" }}
        timezone="Europe/Berlin"
        onClose={jest.fn()}
        onImported={async () => undefined}
        onAccessRevoked={jest.fn()}
      />
    );
    const view = render(panel("1:1"));
    await waitFor(() =>
      expect(apiClient.calendarExportConsent).toHaveBeenCalledTimes(1),
    );
    view.rerender(panel("2:2"));
    expect(
      await screen.findByText(
        "Calendar file export is unavailable until a managing parent allows it.",
      ),
    ).toBeTruthy();
    await act(async () => {
      resolveFirst?.({
        can_manage: false,
        items: [
          {
            member_id: "11111111-1111-1111-1111-111111111111",
            display_name: "First",
            allowed: true,
            version: 1,
          },
        ],
      });
      await first;
    });
    expect(
      screen.getByRole("button", { name: "Export visible range (.ics)" }),
    ).toBeDisabled();
  });

  it("confirms an exact filtered export and removes its temporary share file", async () => {
    jest
      .spyOn(Alert, "alert")
      .mockImplementation((_title, _message, buttons) => {
        buttons?.[1]?.onPress?.();
      });
    jest.spyOn(apiClient, "calendarExport").mockResolvedValue({
      bytes: new Uint8Array([65]).buffer,
      content_type: "text/calendar",
      filename: "plans.ics",
    });
    jest.mocked(Sharing.isAvailableAsync).mockResolvedValue(true);
    jest.mocked(Sharing.shareAsync).mockResolvedValue(undefined);
    jest.mocked(FileSystem.writeAsStringAsync).mockResolvedValue(undefined);
    jest.mocked(apiClient.calendarExportConsent).mockResolvedValue({
      can_manage: false,
      items: [
        {
          member_id: "11111111-1111-1111-1111-111111111111",
          display_name: "Mira",
          allowed: true,
          version: 1,
        },
      ],
    });
    render(
      <CalendarPortabilityPanel
        {...printProps}
        accountKey="1:2"
        canImport={false}
        canExport
        canPublish={false}
        filter={filter}
        range={{ start: "2026-12-18", end: "2026-12-25" }}
        timezone="Europe/Berlin"
        onClose={jest.fn()}
        onImported={async () => undefined}
        onAccessRevoked={jest.fn()}
      />,
    );
    const exportButton = await screen.findByRole("button", {
      name: "Export visible range (.ics)",
    });
    await waitFor(() => expect(exportButton).toBeEnabled());
    fireEvent.press(exportButton);
    await waitFor(() =>
      expect(apiClient.calendarExport).toHaveBeenCalledWith(
        expect.objectContaining({ filter }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
      "file:///cache/plans.ics",
      { idempotent: true },
    );
  });

  it("does not write or share an export response owned by the previous account", async () => {
    jest
      .spyOn(Alert, "alert")
      .mockImplementation((_title, _message, buttons) => {
        buttons?.[1]?.onPress?.();
      });
    jest.mocked(apiClient.calendarExportConsent).mockResolvedValue({
      can_manage: false,
      items: [
        {
          member_id: "11111111-1111-1111-1111-111111111111",
          display_name: "Mira",
          allowed: true,
          version: 1,
        },
      ],
    });
    let resolveExport:
      | ((value: {
          bytes: ArrayBuffer;
          content_type: string;
          filename: string;
        }) => void)
      | null = null;
    const pending = new Promise<{
      bytes: ArrayBuffer;
      content_type: string;
      filename: string;
    }>((resolve) => {
      resolveExport = resolve;
    });
    jest.spyOn(apiClient, "calendarExport").mockImplementation(() => pending);
    const panel = (accountKey: string) => (
      <CalendarPortabilityPanel
        {...printProps}
        accountKey={accountKey}
        canImport={false}
        canExport
        canPublish={false}
        filter={filter}
        range={{ start: "2026-12-18", end: "2026-12-25" }}
        timezone="Europe/Berlin"
        onClose={jest.fn()}
        onImported={async () => undefined}
        onAccessRevoked={jest.fn()}
      />
    );
    const view = render(panel("1:2"));
    const button = await screen.findByRole("button", {
      name: "Export visible range (.ics)",
    });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.press(button);
    await waitFor(() => expect(apiClient.calendarExport).toHaveBeenCalled());
    view.rerender(panel("2:3"));
    await act(async () => {
      resolveExport?.({
        bytes: new Uint8Array([65]).buffer,
        content_type: "text/calendar",
        filename: "old.ics",
      });
      await pending;
    });
    expect(FileSystem.writeAsStringAsync).not.toHaveBeenCalled();
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
  });
});
