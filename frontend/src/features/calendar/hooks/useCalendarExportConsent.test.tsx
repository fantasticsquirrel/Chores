import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import type { AuthUser } from "../../../api";
import { apiClient } from "../../../api";
import { AuthContext } from "../../../auth/context";
import { useCalendarExportConsent } from "./useCalendarExportConsent";

const firstUser: AuthUser = {
  id: 1,
  household_id: 1,
  email: "first@example.test",
  role: "CHILD",
  is_household_owner: false,
  child_id: 10,
};
const secondUser: AuthUser = {
  ...firstUser,
  id: 2,
  household_id: 2,
  email: "second@example.test",
  child_id: 20,
};

describe("useCalendarExportConsent", () => {
  afterEach(() => vi.restoreAllMocks());

  it("discards a late consent response after the account changes", async () => {
    let activeUser = firstUser;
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
    vi.spyOn(apiClient, "calendarExportConsent")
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
    function wrapper({ children }: { children: ReactNode }) {
      return (
        <AuthContext.Provider
          value={{
            status: "authenticated",
            user: activeUser,
            moduleKeys: ["calendar"],
            manageableModuleKeys: ["calendar"],
            setAuthenticatedSession: vi.fn(),
            refreshModuleAccess: vi.fn(),
            clearSession: vi.fn(),
            logout: vi.fn(),
          }}
        >
          {children}
        </AuthContext.Provider>
      );
    }
    const { result, rerender } = renderHook(() => useCalendarExportConsent(), {
      wrapper,
    });
    await waitFor(() =>
      expect(apiClient.calendarExportConsent).toHaveBeenCalledTimes(1),
    );
    activeUser = secondUser;
    rerender();
    await waitFor(() =>
      expect(result.current.state?.items[0]?.display_name).toBe("Second"),
    );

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
    expect(result.current.state?.items[0]?.display_name).toBe("Second");
    expect(result.current.allowed).toBe(false);
  });
});
