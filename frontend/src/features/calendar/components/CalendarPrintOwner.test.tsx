import { fireEvent, render, screen } from "@testing-library/react";

import type { CalendarPageModel } from "../lib/calendarPageModelType";
import { useCalendarExportConsent } from "../hooks/useCalendarExportConsent";
import { useCalendarPagePrint } from "../hooks/useCalendarPagePrint";
import { CalendarSettingsOverlay } from "./CalendarSettingsOverlay";

vi.mock("../hooks/useCalendarExportConsent");
vi.mock("../hooks/useCalendarPagePrint");

const useConsent = vi.mocked(useCalendarExportConsent);
const usePrint = vi.mocked(useCalendarPagePrint);

function model(): CalendarPageModel {
  return {
    actionMessage: null,
    busyAction: false,
    canManage: true,
    importPreview: null,
    importReview: undefined,
    importTimezoneChoices: undefined,
    mode: "week",
    preferences: null,
    setCalendarBrowserPush: vi.fn(),
    setImportReview: vi.fn(),
    setImportTimezoneChoice: vi.fn(),
    setPreferences: vi.fn(),
    setTimeFormat: vi.fn(),
    setToolsOpen: vi.fn(),
    setViewName: vi.fn(),
    setWeekStart: vi.fn(),
    timeFormat: "12h",
    toolsOpen: true,
    viewName: "",
    weekStart: "MO",
  } as unknown as CalendarPageModel;
}

function printState(error: string | null = null) {
  return {
    busy: false,
    closePreview: vi.fn(),
    error,
    message: null,
    openPreview: vi.fn(),
    preview: null,
    printPreview: vi.fn(),
  };
}

function consentState(changingMemberId: string | null = null) {
  return {
    allowed: true,
    changingMemberId,
    error: null,
    isChild: false,
    loading: false,
    refresh: vi.fn(),
    state: {
      actor_member_id: "parent:1",
      can_manage: true,
      items: [],
    },
    update: vi.fn(),
  };
}

describe("Calendar settings print ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConsent.mockReturnValue(consentState());
  });

  it.each([
    "Clear Calendar search before printing the current view.",
    "Could not print or save schedule: Current Calendar management access is required.",
  ])("shows a print error when no preview exists", (error) => {
    usePrint.mockReturnValue(printState(error));

    render(<CalendarSettingsOverlay model={model()} />);

    expect(screen.getByRole("alert")).toHaveTextContent(error);
  });

  it("does not open a preview while a child consent write is pending", () => {
    const print = printState();
    usePrint.mockReturnValue(print);
    useConsent.mockReturnValue(consentState("child:2"));

    render(<CalendarSettingsOverlay model={model()} />);

    const button = screen.getByRole("button", {
      name: "Print current view",
    });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(print.openPreview).not.toHaveBeenCalled();
  });
});
