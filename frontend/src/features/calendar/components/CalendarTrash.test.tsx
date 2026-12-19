import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ApiClientError, apiClient } from "../../../api";
import { CalendarTrash } from "./CalendarTrash";

const item = {
  event_id: "detached-id",
  title: "Piano",
  version: 12,
  edit_scope: "following" as const,
  original_occurrence_key: "opaque-key",
  occurrence_date: "2026-12-19",
  deleted_at: "2026-12-19T10:00:00Z",
  recoverable_until: "2099-01-18T10:00:00Z",
  restore: {
    event_id: "detached-id",
    expected_version: 12,
    edit_scope: "following" as const,
    original_occurrence_key: "opaque-key",
  },
};

function props() {
  return {
    canManage: true,
    canUndo: true,
    sessionKey: "family-a:parent-a",
    undo: null,
    undoBusy: false,
    onUndo: vi.fn(),
    onChanged: vi.fn().mockResolvedValue(undefined),
    onAccessLoss: vi.fn(),
  };
}

describe("CalendarTrash", () => {
  afterEach(() => vi.restoreAllMocks());

  it("loads every requested page and restores the canonical scoped item", async () => {
    vi.spyOn(apiClient, "calendarTrash")
      .mockResolvedValueOnce({ items: [item], next_cursor: "next-page" })
      .mockResolvedValueOnce({
        items: [
          {
            ...item,
            event_id: "series-two",
            title: "Choir",
            restore: { ...item.restore, event_id: "series-two" },
          },
        ],
        next_cursor: null,
      })
      .mockResolvedValueOnce({ items: [], next_cursor: null });
    const restore = vi.spyOn(apiClient, "calendarRestore").mockResolvedValue({
      result: {} as never,
      operation_id: "op",
      replayed: false,
      affected_dates: [],
    });
    render(<CalendarTrash {...props()} />);

    const trashButton = screen.getByRole("button", { name: "Trash" });
    expect(trashButton).toHaveAttribute("aria-expanded", "false");
    expect(trashButton).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(trashButton);
    expect(trashButton).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("Piano")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Choir")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Restore Piano" }));

    await waitFor(() =>
      expect(restore).toHaveBeenCalledWith(
        "detached-id",
        expect.objectContaining({
          expected_version: 12,
          edit_scope: "following",
          original_occurrence_key: "opaque-key",
        }),
      ),
    );
  });

  it("clears private rows when the actor changes and ignores the old response", async () => {
    let resolve!: (value: {
      items: (typeof item)[];
      next_cursor: null;
    }) => void;
    vi.spyOn(apiClient, "calendarTrash").mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const input = props();
    const view = render(<CalendarTrash {...input} />);
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    view.rerender(<CalendarTrash {...input} sessionKey="family-b:parent-b" />);
    resolve({ items: [item], next_cursor: null });
    await Promise.resolve();
    expect(screen.queryByText("Piano")).toBeNull();
  });

  it("is unavailable to child/view-only actors", () => {
    render(<CalendarTrash {...props()} canManage={false} canUndo={false} />);
    expect(screen.queryByRole("button", { name: "Trash" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("shows only fresh immediate Undo to a writable child", () => {
    render(
      <CalendarTrash
        {...props()}
        canManage={false}
        canUndo
        undo={{
          restore: item.restore,
          recoverableUntil: item.recoverable_until,
          operationId: "child-restore",
        }}
      />,
    );
    expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Trash" })).toBeNull();
  });

  it("requires an explicit generic confirmation before retrying a reviewed conflict", async () => {
    vi.spyOn(apiClient, "calendarTrash").mockResolvedValue({
      items: [item],
      next_cursor: null,
    });
    const restore = vi
      .spyOn(apiClient, "calendarRestore")
      .mockRejectedValueOnce(
        new ApiClientError(409, "review", {
          error: {
            code: "conflict_ack_required",
            message: "Review scheduling risk.",
            conflict_token: "opaque-server-token",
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
    render(<CalendarTrash {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore Piano" }),
    );

    expect(await screen.findByText(/may overlap another plan/i)).toBeVisible();
    expect(screen.queryByText("opaque-server-token")).toBeNull();
    expect(restore).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Restore anyway" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Restore anyway" }));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
    expect(restore.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        conflict_acknowledgement_token: "opaque-server-token",
        expected_version: 12,
        edit_scope: "following",
        original_occurrence_key: "opaque-key",
      }),
    );
    expect(restore.mock.calls[1][1].operation_id).not.toBe(
      restore.mock.calls[0][1].operation_id,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Restore anyway" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Restore anyway" }));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(3));
    expect(restore.mock.calls[2]).toEqual(restore.mock.calls[1]);
  });

  it("does not offer override when conflict review has no valid token", async () => {
    vi.spyOn(apiClient, "calendarTrash").mockResolvedValue({
      items: [item],
      next_cursor: null,
    });
    vi.spyOn(apiClient, "calendarRestore").mockRejectedValue(
      new ApiClientError(409, "review unavailable", {
        error: {
          code: "conflict_ack_required",
          message: "Review scheduling risk.",
        },
      }),
    );
    render(<CalendarTrash {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore Piano" }),
    );
    expect(await screen.findByText(/fresh review/i)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Restore anyway" })).toBeNull();
    expect(apiClient.calendarTrash).toHaveBeenCalledTimes(2);
  });

  it("cancels a review without retaining its token or operation key", async () => {
    vi.spyOn(apiClient, "calendarTrash").mockResolvedValue({
      items: [item],
      next_cursor: null,
    });
    const restore = vi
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
    render(<CalendarTrash {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore Piano" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Restore anyway" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restore Piano" }));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
    expect(restore.mock.calls[1][1]).not.toHaveProperty(
      "conflict_acknowledgement_token",
    );
    expect(restore.mock.calls[1][1].operation_id).not.toBe(
      restore.mock.calls[0][1].operation_id,
    );
  });

  it("clears revoked rows without fetching parent Trash again", async () => {
    vi.spyOn(apiClient, "calendarTrash").mockResolvedValue({
      items: [item],
      next_cursor: null,
    });
    vi.spyOn(apiClient, "calendarRestore").mockRejectedValue(
      new ApiClientError(403, "revoked", {
        error: { code: "forbidden", message: "revoked" },
      }),
    );
    const input = props();
    render(<CalendarTrash {...input} />);
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore Piano" }),
    );
    await waitFor(() => expect(input.onAccessLoss).toHaveBeenCalledOnce());
    expect(apiClient.calendarTrash).toHaveBeenCalledOnce();
    expect(screen.queryByText("Piano")).toBeNull();
  });

  it("refreshes after a conflict without retrying the restore", async () => {
    vi.spyOn(apiClient, "calendarTrash").mockResolvedValue({
      items: [item],
      next_cursor: null,
    });
    const restore = vi.spyOn(apiClient, "calendarRestore").mockRejectedValue(
      new ApiClientError(409, "changed", {
        error: { code: "stale_version", message: "changed" },
      }),
    );
    render(<CalendarTrash {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore Piano" }),
    );
    expect(
      await screen.findByText(/changed or has new conflicts/),
    ).toBeVisible();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(apiClient.calendarTrash).toHaveBeenCalledTimes(2);
  });

  it("disables expired recovery without sending a restore", async () => {
    vi.spyOn(apiClient, "calendarTrash").mockResolvedValue({
      items: [{ ...item, recoverable_until: "2020-01-01T00:00:00Z" }],
      next_cursor: null,
    });
    const restore = vi.spyOn(apiClient, "calendarRestore");
    render(<CalendarTrash {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    expect(
      await screen.findByRole("button", { name: "Restore Piano" }),
    ).toBeDisabled();
    expect(restore).not.toHaveBeenCalled();
  });
});
