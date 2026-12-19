import type {
  CalendarDisplayPairingDetails,
  CalendarDisplayPolicy,
} from "@family-manager/family-api";
import { act, renderHook } from "@testing-library/react";

import { apiClient } from "../../../api";
import { useCalendarDisplayManagementActions } from "./useCalendarDisplayManagementActions";

const policy: CalendarDisplayPolicy = {
  preset: "week",
  orientation: "portrait",
  font_scale: "extra_large",
  member_ids: ["child:2"],
  layers: ["events", "chore_counts"],
  theme: "night",
  sleep_schedule: {
    enabled: true,
    start: "22:00",
    end: "06:30",
    timezone: "Europe/Berlin",
  },
  rotate_presets: ["today", "month"],
  chime: true,
};
const details: CalendarDisplayPairingDetails = {
  pairing_id: "pair-1",
  code: "ABCDEFGH",
  device_name: "Kitchen",
  expires_at: "2026-12-18T23:00:00Z",
  expected_challenge: "challenge",
  preview: {
    generated_at: "2026-12-18T20:00:00Z",
    valid_until: "2026-12-18T20:05:00Z",
    credential_expires_at: "2027-01-18T20:00:00Z",
    household_date: "2026-12-18",
    timezone: "Europe/Berlin",
    preset: "week",
    policy,
    policy_version: 1,
    items: [],
  },
};

function context() {
  return {
    pairingCode: "ABCDEFGH",
    pairingDetails: details,
    pairingPolicy: policy,
    pairingDeviceName: "Approved kitchen",
    pairingPreviewCurrent: true,
    pairingApprovalConfirmed: true,
    setActionError: vi.fn(),
    setActionMessage: vi.fn(),
    setBusyAction: vi.fn(),
    setDisplays: vi.fn(),
    setPairingCode: vi.fn(),
    setPairingDetails: vi.fn(),
    setPairingPolicy: vi.fn(),
    setPairingDeviceName: vi.fn(),
    setPairingPreviewCurrent: vi.fn(),
    setPairingApprovalConfirmed: vi.fn(),
  } satisfies Parameters<typeof useCalendarDisplayManagementActions>[0];
}

describe("useCalendarDisplayManagementActions", () => {
  afterEach(() => vi.restoreAllMocks());
  it("refreshes the preview with the complete changed policy", async () => {
    vi.spyOn(apiClient, "calendarDisplayPairLookup").mockResolvedValue(details);
    const c = context();
    const { result } = renderHook(() => useCalendarDisplayManagementActions(c));
    await act(() => result.current.refreshPairingPreview());
    expect(apiClient.calendarDisplayPairLookup).toHaveBeenCalledWith({
      user_code: "ABCDEFGH",
      policy,
    });
    expect(c.setPairingPolicy).toHaveBeenCalledWith(details.preview.policy);
    expect(c.setPairingPreviewCurrent).toHaveBeenLastCalledWith(true);
  });
  it("approves the exact current preview policy, challenge and named device", async () => {
    vi.spyOn(apiClient, "calendarDisplayApprove").mockResolvedValue({
      result: {
        id: "display-1",
        version: 1,
        name: "Approved kitchen",
        status: "active",
        policy,
        policy_version: 1,
        last_contact_at: null,
        credential_expires_at: null,
      },
      operation_id: "op",
      replayed: false,
      affected_dates: [],
    });
    const c = context();
    const { result } = renderHook(() => useCalendarDisplayManagementActions(c));
    await act(() => result.current.approvePairing());
    expect(apiClient.calendarDisplayApprove).toHaveBeenCalledWith(
      "pair-1",
      expect.objectContaining({
        expected_challenge: "challenge",
        device_name: "Approved kitchen",
        policy: details.preview.policy,
      }),
    );
  });
  it("ignores a stale lookup that finishes after a newer exact preview", async () => {
    let resolveOld!: (value: CalendarDisplayPairingDetails) => void;
    const old = new Promise<CalendarDisplayPairingDetails>((resolve) => {
      resolveOld = resolve;
    });
    const latest = { ...details, device_name: "Latest kitchen" };
    vi.spyOn(apiClient, "calendarDisplayPairLookup")
      .mockReturnValueOnce(old)
      .mockResolvedValueOnce(latest);
    const c = context();
    const { result } = renderHook(() => useCalendarDisplayManagementActions(c));
    let oldRequest!: Promise<void>;
    act(() => {
      oldRequest = result.current.lookupPairing();
    });
    await act(() => result.current.lookupPairing());
    await act(async () => {
      resolveOld(details);
      await oldRequest;
    });
    expect(c.setPairingDetails).toHaveBeenCalledWith(latest);
    expect(c.setPairingDetails).not.toHaveBeenCalledWith(details);
  });
});
