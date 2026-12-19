import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { ApiClientError, apiClient } from "../../../api/client";
import { CalendarTrashPanel } from "./CalendarTrashPanel";

const item = {
  event_id: "following-successor",
  title: "Choir",
  version: 18,
  edit_scope: "following" as const,
  original_occurrence_key: "opaque-following",
  occurrence_date: "2026-12-19",
  deleted_at: "2026-12-19T10:00:00Z",
  recoverable_until: "2099-01-18T10:00:00Z",
  restore: {
    event_id: "following-successor",
    expected_version: 18,
    edit_scope: "following" as const,
    original_occurrence_key: "opaque-following",
  },
};

describe("CalendarTrashPanel", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("paginates server trash and restores with the exact successor identity", async () => {
    jest
      .spyOn(apiClient, "calendarTrash")
      .mockResolvedValueOnce({ items: [item], next_cursor: "page-two" })
      .mockResolvedValueOnce({
        items: [
          {
            ...item,
            event_id: "second",
            title: "Piano",
            restore: { ...item.restore, event_id: "second" },
          },
        ],
        next_cursor: null,
      })
      .mockResolvedValueOnce({ items: [], next_cursor: null });
    const restore = jest.spyOn(apiClient, "calendarRestore").mockResolvedValue({
      result: {} as never,
      operation_id: "op",
      replayed: false,
      affected_dates: [],
    });
    render(
      <CalendarTrashPanel
        actorKey="7:1:PARENT"
        onAccessRevoked={jest.fn()}
        onClose={jest.fn()}
        onRestored={jest.fn<() => Promise<void>>().mockResolvedValue(undefined)}
      />,
    );

    expect(await screen.findByText("Choir")).toBeTruthy();
    fireEvent.press(screen.getByText("Load more"));
    expect(await screen.findByText("Piano")).toBeTruthy();
    fireEvent.press(screen.getByText("Restore Choir"));
    await waitFor(() =>
      expect(restore).toHaveBeenCalledWith(
        "following-successor",
        expect.objectContaining({
          expected_version: 18,
          edit_scope: "following",
          original_occurrence_key: "opaque-following",
        }),
      ),
    );
  });

  it("requires explicit Restore anyway for a valid reviewed conflict", async () => {
    jest.spyOn(apiClient, "calendarTrash").mockResolvedValue({
      items: [item],
      next_cursor: null,
    });
    const restore = jest
      .spyOn(apiClient, "calendarRestore")
      .mockRejectedValueOnce(
        new ApiClientError(409, "review", {
          error: {
            code: "conflict_ack_required",
            message: "Review scheduling risk.",
            conflict_token: "native-list-token",
          },
        }),
      )
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce({
        result: {} as never,
        operation_id: "approved",
        replayed: false,
        affected_dates: [],
      });
    render(
      <CalendarTrashPanel
        actorKey="7:1:PARENT"
        onAccessRevoked={jest.fn()}
        onClose={jest.fn()}
        onRestored={jest.fn<() => Promise<void>>().mockResolvedValue(undefined)}
      />,
    );
    fireEvent.press(await screen.findByText("Restore Choir"));
    expect(await screen.findByText(/may overlap another plan/i)).toBeTruthy();
    expect(screen.queryByText("native-list-token")).toBeNull();
    expect(restore).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Restore anyway" }),
      ).not.toBeDisabled(),
    );
    fireEvent.press(screen.getByText("Restore anyway"));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
    expect(restore.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        conflict_acknowledgement_token: "native-list-token",
      }),
    );
    expect(restore.mock.calls[1][1].operation_id).not.toBe(
      restore.mock.calls[0][1].operation_id,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Restore anyway" }),
      ).not.toBeDisabled(),
    );
    fireEvent.press(screen.getByText("Restore anyway"));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(3));
    expect(restore.mock.calls[2]).toEqual(restore.mock.calls[1]);
  });

  it("does not offer override when conflict review has no valid token", async () => {
    jest.spyOn(apiClient, "calendarTrash").mockResolvedValue({
      items: [item],
      next_cursor: null,
    });
    jest.spyOn(apiClient, "calendarRestore").mockRejectedValue(
      new ApiClientError(409, "review unavailable", {
        error: {
          code: "conflict_ack_required",
          message: "Review scheduling risk.",
        },
      }),
    );
    render(
      <CalendarTrashPanel
        actorKey="7:1:PARENT"
        onAccessRevoked={jest.fn()}
        onClose={jest.fn()}
        onRestored={jest.fn<() => Promise<void>>().mockResolvedValue(undefined)}
      />,
    );
    fireEvent.press(await screen.findByText("Restore Choir"));
    expect(await screen.findByText(/fresh review/i)).toBeTruthy();
    expect(screen.queryByText("Restore anyway")).toBeNull();
    expect(apiClient.calendarTrash).toHaveBeenCalledTimes(2);
  });

  it("cancels a review without retaining its token or operation key", async () => {
    jest.spyOn(apiClient, "calendarTrash").mockResolvedValue({
      items: [item],
      next_cursor: null,
    });
    const restore = jest
      .spyOn(apiClient, "calendarRestore")
      .mockRejectedValueOnce(
        new ApiClientError(409, "review", {
          error: {
            code: "conflict_ack_required",
            message: "Review scheduling risk.",
            conflict_token: "cancelled-token",
          },
        }),
      )
      .mockRejectedValueOnce(new Error("offline"));
    render(
      <CalendarTrashPanel
        actorKey="7:1:PARENT"
        onAccessRevoked={jest.fn()}
        onClose={jest.fn()}
        onRestored={jest.fn<() => Promise<void>>().mockResolvedValue(undefined)}
      />,
    );
    fireEvent.press(await screen.findByText("Restore Choir"));
    fireEvent.press(await screen.findByText("Cancel"));
    expect(screen.queryByText("Restore anyway")).toBeNull();
    fireEvent.press(screen.getByText("Restore Choir"));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
    expect(restore.mock.calls[1][1]).not.toHaveProperty(
      "conflict_acknowledgement_token",
    );
    expect(restore.mock.calls[1][1].operation_id).not.toBe(
      restore.mock.calls[0][1].operation_id,
    );
  });

  it("clears revoked rows without fetching parent Trash again", async () => {
    jest.spyOn(apiClient, "calendarTrash").mockResolvedValue({
      items: [item],
      next_cursor: null,
    });
    jest.spyOn(apiClient, "calendarRestore").mockRejectedValue(
      new ApiClientError(403, "revoked", {
        error: { code: "forbidden", message: "revoked" },
      }),
    );
    const onAccessRevoked = jest.fn();
    render(
      <CalendarTrashPanel
        actorKey="7:1:PARENT"
        onAccessRevoked={onAccessRevoked}
        onClose={jest.fn()}
        onRestored={jest.fn<() => Promise<void>>().mockResolvedValue(undefined)}
      />,
    );
    fireEvent.press(await screen.findByText("Restore Choir"));
    await waitFor(() => expect(onAccessRevoked).toHaveBeenCalledTimes(1));
    expect(apiClient.calendarTrash).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Choir")).toBeNull();
  });
});
