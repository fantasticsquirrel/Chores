import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { ApiClientError, apiClient } from "../../../api/client";
import { useCalendarTrashUndo } from "./useCalendarTrashUndo";

const deleted = {
  restore: {
    event_id: "detached-occurrence",
    expected_version: 14,
    edit_scope: "occurrence" as const,
    original_occurrence_key: "opaque-key",
  },
  recoverableUntil: "2099-01-18T10:00:00Z",
};

describe("useCalendarTrashUndo", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("restores the canonical scoped identity and reuses its operation id on retry", async () => {
    const restore = jest
      .spyOn(apiClient, "calendarRestore")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        result: {} as never,
        operation_id: "op",
        replayed: false,
        affected_dates: [],
      });
    const onRestored = jest
      .fn<() => Promise<void>>()
      .mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useCalendarTrashUndo({
        actorKey: "7:1:PARENT",
        authorized: true,
        writeReady: true,
        onAccessRevoked: jest.fn(),
        onRestored,
      }),
    );
    act(() => result.current.remember(deleted));
    await act(() => result.current.undo());
    await act(() => result.current.undo());

    expect(restore).toHaveBeenCalledTimes(2);
    expect(restore.mock.calls[0]).toEqual(restore.mock.calls[1]);
    expect(restore).toHaveBeenCalledWith(
      "detached-occurrence",
      expect.objectContaining({
        expected_version: 14,
        edit_scope: "occurrence",
        original_occurrence_key: "opaque-key",
      }),
    );
    expect(onRestored).toHaveBeenCalledTimes(1);
  });

  it("clears private recovery state on an actor switch", () => {
    let actorKey = "family-a:parent";
    const { result, rerender } = renderHook(() =>
      useCalendarTrashUndo({
        actorKey,
        authorized: true,
        writeReady: true,
        onAccessRevoked: jest.fn(),
        onRestored: jest.fn<() => Promise<void>>(),
      }),
    );
    act(() => result.current.remember(deleted));
    expect(result.current.recovery).not.toBeNull();
    actorKey = "family-b:viewer";
    rerender(undefined);
    expect(result.current.recovery).toBeNull();
  });

  it("clears recovery on authoritative grant revocation but not transient write staleness", () => {
    let authorized = true;
    let writeReady = true;
    const { result, rerender } = renderHook(() =>
      useCalendarTrashUndo({
        actorKey: "family-a:child",
        authorized,
        writeReady,
        onAccessRevoked: jest.fn(),
        onRestored: jest.fn<() => Promise<void>>(),
      }),
    );
    act(() => result.current.remember(deleted));
    writeReady = false;
    rerender(undefined);
    expect(result.current.recovery).not.toBeNull();
    authorized = false;
    rerender(undefined);
    expect(result.current.recovery).toBeNull();
  });

  it("does not silently retry a stale restore", async () => {
    const restore = jest.spyOn(apiClient, "calendarRestore").mockRejectedValue(
      new ApiClientError(409, "changed", {
        error: { code: "stale_version", message: "changed" },
      }),
    );
    const { result } = renderHook(() =>
      useCalendarTrashUndo({
        actorKey: "7:1:PARENT",
        authorized: true,
        writeReady: true,
        onAccessRevoked: jest.fn(),
        onRestored: jest.fn<() => Promise<void>>(),
      }),
    );
    act(() => result.current.remember(deleted));
    await act(() => result.current.undo());
    expect(restore).toHaveBeenCalledTimes(1);
    expect(result.current.recovery).toBeNull();
    expect(result.current.error).toMatch(/changed or has new conflicts/);
  });

  it("requires an explicit conflict approval and a new operation id", async () => {
    const restore = jest
      .spyOn(apiClient, "calendarRestore")
      .mockRejectedValueOnce(
        new ApiClientError(409, "review", {
          error: {
            code: "conflict_ack_required",
            message: "Review scheduling risk.",
            conflict_token: "native-opaque-token",
          },
        }),
      )
      .mockResolvedValueOnce({
        result: {} as never,
        operation_id: "approved",
        replayed: false,
        affected_dates: [],
      });
    const { result } = renderHook(() =>
      useCalendarTrashUndo({
        actorKey: "7:2:CHILD",
        authorized: true,
        writeReady: true,
        onAccessRevoked: jest.fn(),
        onRestored: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      }),
    );
    act(() => result.current.remember(deleted));
    await act(() => result.current.undo());
    expect(result.current.recovery?.conflictToken).toBe("native-opaque-token");
    expect(restore).toHaveBeenCalledTimes(1);
    await act(() => result.current.undo(true));
    expect(restore).toHaveBeenCalledTimes(2);
    expect(restore.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        conflict_acknowledgement_token: "native-opaque-token",
      }),
    );
    expect(restore.mock.calls[1][1].operation_id).not.toBe(
      restore.mock.calls[0][1].operation_id,
    );
  });

  it("blocks a stale callback when the current range is not write-ready", async () => {
    const restore = jest.spyOn(apiClient, "calendarRestore");
    const { result } = renderHook(() =>
      useCalendarTrashUndo({
        actorKey: "7:2:CHILD",
        authorized: true,
        writeReady: false,
        onAccessRevoked: jest.fn(),
        onRestored: jest.fn<() => Promise<void>>(),
      }),
    );
    act(() => result.current.remember(deleted));
    await act(() => result.current.undo());
    expect(restore).not.toHaveBeenCalled();
    expect(result.current.recovery).not.toBeNull();
  });
});
