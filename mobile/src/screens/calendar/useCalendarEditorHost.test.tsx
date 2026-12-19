import { describe, expect, it } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { useCalendarEditorHost } from "./useCalendarEditorHost";

describe("useCalendarEditorHost", () => {
  it("consumes an event intent once and does not reopen it after re-verification", () => {
    const intent = {
      date: "2026-12-18",
      eventId: "event-1",
      kind: "calendar" as const,
      originalOccurrenceKey: "event-1@2026-12-18T10:00",
    };
    const input = {
      accessRevoked: false,
      actorKey: "7:1:PARENT",
      canManage: true,
      initialIntent: intent,
    };
    const view = renderHook(
      (props: typeof input) => useCalendarEditorHost(props),
      { initialProps: input },
    );

    expect(view.result.current[0]).toEqual({
      kind: "edit",
      eventId: "event-1",
      originalOccurrenceKey: "event-1@2026-12-18T10:00",
    });
    act(() => view.result.current[1](null));
    view.rerender({ ...input, accessRevoked: true });
    view.rerender(input);

    expect(view.result.current[0]).toBeNull();
  });

  it("clears editor ownership when the signed-in actor changes", () => {
    const input = {
      accessRevoked: false,
      actorKey: "7:1:PARENT",
      canManage: true,
      initialIntent: null,
    };
    const view = renderHook(
      (props: typeof input) => useCalendarEditorHost(props),
      { initialProps: input },
    );
    act(() =>
      view.result.current[1]({
        kind: "create",
        seed: { date: "2026-12-18" },
      }),
    );
    expect(view.result.current[0]?.kind).toBe("create");

    view.rerender({ ...input, actorKey: "8:2:PARENT" });

    expect(view.result.current[0]).toBeNull();
  });
});
