import type {
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { useState } from "react";

import { apiClient } from "../../../api";
import { useCalendarPagePrint } from "../hooks/useCalendarPagePrint";
import { useCalendarPrint } from "../hooks/useCalendarPrint";
import type { CalendarPrintParameters } from "../hooks/useCalendarPrint";
import type { CalendarPageModel } from "../lib/calendarPageModelType";
import { CalendarChildPrintAction } from "./CalendarChildPrintAction";
import { CalendarPrintCopy } from "./CalendarPrintCopy";
import { CalendarPrintPreview } from "./CalendarPrintPreview";

const parent: CalendarMember = {
  id: "parent:1",
  kind: "parent",
  display_name: "Alex",
  accent: "#789788",
  active_from: null,
  active_until: null,
  is_self: true,
  can_view: true,
  can_schedule: true,
};

const child: CalendarMember = {
  ...parent,
  id: "child:2",
  kind: "child",
  display_name: "Sam",
  is_self: false,
};

function occurrence(
  id: string,
  title: string,
  changes: Partial<CalendarOccurrence> = {},
): CalendarOccurrence {
  return {
    event_id: id,
    event_version: 1,
    original_occurrence_key: `${id}:key`,
    original_start_local: "2026-12-18T10:00",
    display_start: "2026-12-18T10:00",
    display_end: "2026-12-18T11:00",
    display_start_date: "2026-12-18",
    display_end_date_exclusive: "2026-12-19",
    timezone: "Europe/Berlin",
    all_day: false,
    title,
    scope: "personal",
    status: "confirmed",
    busy_mode: "busy",
    tags: [],
    participant_member_ids: ["parent:1"],
    viewer_member_ids: [],
    driver_member_ids: [],
    has_conflict: false,
    source_kinds: ["event"],
    allowed_actions: ["view"],
    ...changes,
  };
}

function parameters(
  changes: Partial<CalendarPrintParameters> = {},
): CalendarPrintParameters {
  return {
    accountKey: "1:1",
    actorMemberId: "parent:1",
    actorRole: "PARENT",
    enabled: true,
    filter: {
      member_ids: ["parent:1"],
      member_match: "any",
      include_visible_to: false,
      layers: ["events"],
      scopes: [],
      tags: [],
      statuses: [],
      busy_modes: [],
      homeschool_only: false,
      show_completed_chores: false,
    },
    members: [parent, child],
    occurrences: [occurrence("event-1", "Safe title")],
    onAccessRevoked: vi.fn(),
    range: { start: "2026-12-18", end: "2026-12-19" },
    snapshotReady: true,
    timeFormat: "12h",
    timezone: "Europe/Berlin",
    ...changes,
  };
}

function PrintHarness({ input }: { input: CalendarPrintParameters }) {
  const print = useCalendarPrint(input);
  const [, renderAgain] = useState(0);
  return (
    <>
      <button type="button" onClick={print.openPreview}>
        Preview print / save
      </button>
      {print.error && !print.preview ? <p role="alert">{print.error}</p> : null}
      {print.preview ? (
        <CalendarPrintPreview
          busy={print.busy}
          document={print.preview}
          error={print.error}
          message={print.message}
          onCancel={print.closePreview}
          onPrint={print.printPreview}
        />
      ) : null}
      <button type="button" onClick={() => renderAgain((value) => value + 1)}>
        Rerender
      </button>
    </>
  );
}

function PagePrintHarness({ model }: { model: CalendarPageModel }) {
  const print = useCalendarPagePrint(model);
  return (
    <>
      <button type="button" onClick={print.openPreview}>
        Preview current Calendar view
      </button>
      {print.error ? <p role="alert">{print.error}</p> : null}
      {print.preview ? <CalendarPrintCopy document={print.preview} /> : null}
    </>
  );
}

describe("web Calendar print flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows a parent the clean preview before a fresh consent check and print", async () => {
    vi.spyOn(apiClient, "calendarExportConsent").mockResolvedValue({
      actor_member_id: "parent:1",
      can_manage: true,
      items: [],
    });
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    const privateOccurrence = occurrence(
      "event-1",
      "Safe title",
    ) as CalendarOccurrence & {
      address: string;
      private_notes: string;
    };
    privateOccurrence.address = "Private street";
    privateOccurrence.private_notes = "Private note";
    render(
      <PrintHarness input={parameters({ occurrences: [privateOccurrence] })} />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Preview print / save" }),
    );
    const preview = screen.getByRole("dialog", { name: "Print preview" });
    expect(preview).toHaveTextContent("Safe title");
    expect(preview).toHaveTextContent("Europe/Berlin");
    expect(preview).not.toHaveTextContent(/Private street|Private note|Sam/);
    expect(print).not.toHaveBeenCalled();
    expect(apiClient.calendarExportConsent).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Print / Save schedule" }),
    );
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(apiClient.calendarExportConsent).toHaveBeenCalledTimes(1);
  });

  it("shows and prints only the permitted child's own personal plan", async () => {
    vi.spyOn(apiClient, "calendarExportConsent").mockResolvedValue({
      can_manage: false,
      items: [
        {
          member_id: "child:2",
          display_name: "Sam",
          allowed: true,
          version: 2,
        },
      ],
    });
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    render(
      <PrintHarness
        input={parameters({
          accountKey: "1:2",
          actorMemberId: "child:2",
          actorRole: "CHILD",
          filter: { ...parameters().filter, member_ids: [] },
          members: [
            { ...parent, is_self: false },
            { ...child, is_self: true },
            { ...child, id: "child:3", display_name: "Morgan" },
          ],
          occurrences: [
            occurrence("mine", "My plan", {
              participant_member_ids: ["child:2"],
            }),
            occurrence("sibling", "Sibling secret", {
              participant_member_ids: ["child:3"],
            }),
            occurrence("family", "Family title", {
              scope: "family",
              participant_member_ids: ["child:2", "child:3"],
            }),
          ],
        })}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Preview print / save" }),
    );
    const preview = screen.getByRole("dialog", { name: "Print preview" });
    expect(preview).toHaveTextContent("My plan");
    expect(preview).toHaveTextContent("People: Sam");
    expect(preview).not.toHaveTextContent(
      /Alex|Morgan|Sibling secret|Family title/,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Print / Save schedule" }),
    );
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  });

  it("mounts a reachable preview action for a permitted signed-in child", () => {
    const childInput = parameters({
      accountKey: "1:2",
      actorMemberId: "child:2",
      actorRole: "CHILD",
      filter: { ...parameters().filter, member_ids: [] },
      members: [
        { ...parent, is_self: false },
        { ...child, is_self: true },
      ],
      occurrences: [
        occurrence("mine", "My mounted plan", {
          participant_member_ids: ["child:2"],
        }),
      ],
    });
    const model = {
      busyAction: false,
      canManage: false,
      canWrite: true,
      dataStale: false,
      filter: childInput.filter,
      handleAccessLoss: childInput.onAccessRevoked,
      loading: false,
      members: childInput.members,
      occurrences: childInput.occurrences,
      range: childInput.range,
      role: "CHILD",
      sessionKey: childInput.accountKey,
      timeFormat: childInput.timeFormat,
      timezone: childInput.timezone,
    } as CalendarPageModel;
    render(
      <CalendarChildPrintAction
        consent={{ allowed: true, loading: false }}
        model={model}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Preview print / save" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Print preview" }),
    ).toHaveTextContent("My mounted plan");
  });

  it("declines an active Calendar search instead of broadening the printed selection", () => {
    const input = parameters();
    const model = {
      canManage: true,
      canWrite: true,
      dataStale: false,
      filter: input.filter,
      handleAccessLoss: input.onAccessRevoked,
      loading: false,
      members: input.members,
      occurrences: [occurrence("background", "Background plan")],
      range: input.range,
      role: "PARENT",
      searchResults: [occurrence("match", "Only search match")],
      searching: false,
      sessionKey: input.accountKey,
      timeFormat: input.timeFormat,
      timezone: input.timezone,
    } as CalendarPageModel;
    const { rerender } = render(<PagePrintHarness model={model} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Preview current Calendar view" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Clear Calendar search before printing the current view.",
    );
    expect(
      screen.queryByLabelText("Printable schedule"),
    ).not.toBeInTheDocument();

    rerender(
      <PagePrintHarness
        model={{ ...model, searchResults: null, searching: true }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Preview current Calendar view" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Clear Calendar search before printing the current view.",
    );
  });

  it("does not print after consent is revoked while the preview is open", async () => {
    vi.spyOn(apiClient, "calendarExportConsent").mockResolvedValue({
      can_manage: false,
      items: [],
    });
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    render(<PrintHarness input={parameters()} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Preview print / save" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Print / Save schedule" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /management access/i,
    );
    expect(
      screen.queryByLabelText("Printable schedule"),
    ).not.toBeInTheDocument();
    expect(print).not.toHaveBeenCalled();
  });

  it("removes the schedule copy when the preview is dismissed", () => {
    render(<PrintHarness input={parameters()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Preview print / save" }),
    );
    expect(screen.getByLabelText("Printable schedule")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Cancel print preview" }),
    );

    expect(
      screen.queryByLabelText("Printable schedule"),
    ).not.toBeInTheDocument();
    expect(
      document.body.querySelector(".calendar-print-preview-host"),
    ).toBeNull();
  });

  it("blocks stale, partial, or changed snapshots", async () => {
    const consent = vi
      .spyOn(apiClient, "calendarExportConsent")
      .mockResolvedValue({
        actor_member_id: "parent:1",
        can_manage: true,
        items: [],
      });
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    const { rerender } = render(
      <PrintHarness input={parameters({ snapshotReady: false })} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Preview print / save" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/complete.*range/i);

    rerender(<PrintHarness input={parameters()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Preview print / save" }),
    );
    rerender(
      <PrintHarness
        input={parameters({
          occurrences: [occurrence("changed", "Changed after preview")],
        })}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Print / Save schedule" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /changed since this preview/i,
    );
    expect(consent).not.toHaveBeenCalled();
    expect(print).not.toHaveBeenCalled();
  });

  it("does not print after an account change or unmount", async () => {
    let resolveConsent!: (value: {
      actor_member_id: string;
      can_manage: true;
      items: [];
    }) => void;
    vi.spyOn(apiClient, "calendarExportConsent").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConsent = resolve;
        }),
    );
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    const { rerender } = render(<PrintHarness input={parameters()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Preview print / save" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Print / Save schedule" }),
    );
    rerender(
      <PrintHarness
        input={parameters({ accountKey: "2:9", actorMemberId: "parent:9" })}
      />,
    );
    resolveConsent({
      actor_member_id: "parent:1",
      can_manage: true,
      items: [],
    });
    await waitFor(() =>
      expect(apiClient.calendarExportConsent).toHaveBeenCalled(),
    );
    expect(print).not.toHaveBeenCalled();

    let resolveAfterUnmount!: (value: {
      actor_member_id: string;
      can_manage: true;
      items: [];
    }) => void;
    vi.mocked(apiClient.calendarExportConsent).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAfterUnmount = resolve;
        }),
    );
    const mounted = render(<PrintHarness input={parameters()} />);
    fireEvent.click(
      screen.getAllByRole("button", { name: "Preview print / save" }).at(-1)!,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Print / Save schedule" }),
    );
    mounted.unmount();
    resolveAfterUnmount({
      actor_member_id: "parent:1",
      can_manage: true,
      items: [],
    });
    await Promise.resolve();
    expect(print).not.toHaveBeenCalled();
  });

  it.each([
    ["another signed-in parent", "parent:2"],
    ["a legacy response without an owner", undefined],
  ])(
    "tears down a stale preview when consent belongs to %s",
    async (_case, actorMemberId) => {
      vi.spyOn(apiClient, "calendarExportConsent").mockResolvedValue({
        actor_member_id: actorMemberId,
        can_manage: true,
        items: [],
      });
      const print = vi
        .spyOn(window, "print")
        .mockImplementation(() => undefined);
      const onAccessRevoked = vi.fn();
      render(<PrintHarness input={parameters({ onAccessRevoked })} />);

      fireEvent.click(
        screen.getByRole("button", { name: "Preview print / save" }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Print / Save schedule" }),
      );

      expect(await screen.findByRole("alert")).toHaveTextContent(
        /account changed.*reload calendar/i,
      );
      expect(screen.queryByLabelText("Printable schedule")).toBeNull();
      expect(onAccessRevoked).toHaveBeenCalledTimes(1);
      expect(print).not.toHaveBeenCalled();
    },
  );

  it("keeps the page free of an always-mounted print copy and direct settings print", () => {
    const page = readFileSync(
      "src/features/calendar/components/CalendarPageView.tsx",
      "utf8",
    );
    const settings = readFileSync(
      "src/features/calendar/components/CalendarSettingsOverlay.tsx",
      "utf8",
    );
    const legacySettings = readFileSync(
      "src/features/calendar/components/CalendarSettingsHost.tsx",
      "utf8",
    );
    expect(page).toContain("CalendarChildPrintAction");
    expect(page).not.toContain("<CalendarPrintCopy");
    expect(settings).not.toContain("window.print");
    expect(legacySettings).not.toContain("window.print");
    expect(legacySettings).toContain("CalendarSettingsOverlay");
  });
});
