import type {
  CalendarDisplayPairingDetails,
  CalendarDisplayPolicy,
} from "@family-manager/family-api";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef, useState } from "react";

import { CalendarDialog } from "./CalendarDialog";
import { CalendarDisplayDialog } from "./CalendarDisplayDialog";
import { CalendarPairingPreview } from "./CalendarPairingPreview";
import { useCalendarDialogFocus } from "./useCalendarDialogFocus";

const policy: CalendarDisplayPolicy = {
  preset: "week",
  orientation: "landscape",
  font_scale: "large",
  member_ids: [],
  layers: ["events"],
  theme: "day",
  sleep_schedule: {
    enabled: false,
    start: "22:00",
    end: "06:30",
    timezone: "Europe/Berlin",
  },
  rotate_presets: [],
  chime: false,
};

const details: CalendarDisplayPairingDetails = {
  pairing_id: "pair-1",
  code: "ABCDEFGH",
  device_name: "Kitchen display",
  expires_at: "2026-12-19T20:05:00Z",
  expected_challenge: "challenge-1",
  preview: {
    generated_at: "2026-12-19T20:00:00Z",
    valid_until: "2026-12-19T20:05:00Z",
    credential_expires_at: "2027-01-19T20:00:00Z",
    household_date: "2026-12-19",
    timezone: "Europe/Berlin",
    preset: "week",
    policy,
    policy_version: 1,
    items: [],
  },
};

describe("Calendar dialog keyboard behavior", () => {
  it("ignores keyboard events safely when the dialog root is missing or detached", () => {
    const close = vi.fn();

    function MissingRoot() {
      const dialogRef = useRef<HTMLDivElement>(null);
      useCalendarDialogFocus(dialogRef, close);
      return null;
    }

    const missing = render(<MissingRoot />);
    expect(() => fireEvent.keyDown(document, { key: "Escape" })).not.toThrow();
    expect(close).not.toHaveBeenCalled();
    missing.unmount();

    const detached = render(
      <CalendarDialog title="Detached dialog" onClose={close}>
        <button type="button">Detached action</button>
      </CalendarDialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Detached dialog" });
    dialog.remove();
    expect(() => fireEvent.keyDown(document, { key: "Tab" })).not.toThrow();
    expect(() => fireEvent.focusIn(document.body)).not.toThrow();
    detached.unmount();
    expect(close).not.toHaveBeenCalled();
  });

  it("keeps controlled-field focus across fresh close callbacks and Escape uses the latest one once", () => {
    const close = vi.fn();

    function Harness() {
      const [code, setCode] = useState("");
      return (
        <CalendarDialog title="Display controls" onClose={() => close(code)}>
          <label>
            Pairing code
            <input
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </label>
        </CalendarDialog>
      );
    }

    render(<Harness />);
    const input = screen.getByRole("textbox", { name: "Pairing code" });
    input.focus();
    for (const value of [
      "A",
      "AB",
      "ABC",
      "ABCD",
      "ABCDE",
      "ABCDEF",
      "ABCDEFG",
      "ABCDEFGH",
    ]) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveFocus();
    }

    fireEvent.keyDown(document, { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledWith("ABCDEFGH");
  });

  it("wraps Tab at eligible visible controls and excludes inactive controls", () => {
    render(
      <CalendarDialog title="Filters" onClose={vi.fn()}>
        <button type="button">Last eligible action</button>
        <button type="button" disabled>
          Disabled action
        </button>
        <button type="button" hidden>
          Hidden action
        </button>
        <input type="hidden" aria-label="Hidden input" />
        <span style={{ display: "none" }}>
          <button type="button">CSS hidden action</button>
        </span>
        <details>
          <summary tabIndex={-1}>Inactive details</summary>
          <button type="button">Closed details action</button>
        </details>
        <button type="button" tabIndex={-1}>
          Negative tab action
        </button>
      </CalendarDialog>,
    );

    const dialog = screen.getByRole("dialog", { name: "Filters" });
    const close = within(dialog).getByRole("button", {
      name: "Close Filters",
    });
    const last = within(dialog).getByRole("button", {
      name: "Last eligible action",
    });

    close.focus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();

    fireEvent.keyDown(last, { key: "Tab" });
    expect(close).toHaveFocus();
  });

  it("keeps an all-disabled dialog safely focused during Tab", () => {
    render(
      <CalendarDialog title="Empty state" onClose={vi.fn()}>
        {null}
      </CalendarDialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Empty state" });
    const close = within(dialog).getByRole("button", {
      name: "Close Empty state",
    });
    close.setAttribute("disabled", "");
    dialog.focus();

    expect(fireEvent.keyDown(dialog, { key: "Tab" })).toBe(false);
    expect(dialog).toHaveFocus();
  });

  it("restores a busy-blurred async pairing opener and dismisses one layer per Escape", async () => {
    const parentClose = vi.fn();
    const previewClose = vi.fn();
    const approve = vi.fn();
    let finishLookup: (() => void) | undefined;

    function Harness() {
      const [parentOpen, setParentOpen] = useState(false);
      const [previewOpen, setPreviewOpen] = useState(false);
      const [busy, setBusy] = useState(false);
      const [deviceName, setDeviceName] = useState("Kitchen display");
      return (
        <>
          <button type="button" onClick={() => setParentOpen(true)}>
            Open display controls
          </button>
          {parentOpen ? (
            <CalendarDisplayDialog
              displays={[]}
              pairingCode="ABCDEFGH"
              busy={busy}
              members={[]}
              onClose={() => {
                parentClose();
                setParentOpen(false);
              }}
              onPairingCodeChange={vi.fn()}
              onLookup={() => {
                setBusy(true);
                finishLookup = () => {
                  setBusy(false);
                  setPreviewOpen(true);
                };
              }}
              onRevoke={vi.fn()}
              onUpdate={vi.fn()}
              onOpenFocus={vi.fn()}
            />
          ) : null}
          {previewOpen ? (
            <CalendarPairingPreview
              details={details}
              policy={policy}
              deviceName={deviceName}
              previewCurrent
              approvalConfirmed={false}
              members={[]}
              busy={false}
              onCancel={() => {
                previewClose();
                setPreviewOpen(false);
              }}
              onPolicyChange={vi.fn()}
              onDeviceNameChange={setDeviceName}
              onRefreshPreview={vi.fn()}
              onApprovalConfirmedChange={vi.fn()}
              onApprove={approve}
            />
          ) : null}
        </>
      );
    }

    render(<Harness />);
    const launcher = screen.getByRole("button", {
      name: "Open display controls",
    });
    launcher.focus();
    fireEvent.click(launcher);

    const parent = screen.getByRole("dialog", { name: "Display controls" });
    const previewTrigger = within(parent).getByRole("button", {
      name: "Preview display",
    });
    previewTrigger.focus();
    fireEvent.click(previewTrigger);
    expect(previewTrigger).toBeDisabled();
    previewTrigger.blur();

    await act(async () => {
      finishLookup?.();
    });

    const preview = screen.getByRole("dialog", { name: "Approve display" });
    expect(preview).toContainElement(document.activeElement as HTMLElement);
    const approveButton = within(preview).getByRole("button", {
      name: "Approve this exact display",
    });
    expect(approveButton).toBeDisabled();
    fireEvent.click(approveButton);
    expect(approve).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(previewClose).toHaveBeenCalledOnce();
    expect(parentClose).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Approve display" }),
    ).toBeNull();
    expect(previewTrigger).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(parentClose).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("dialog", { name: "Display controls" }),
    ).toBeNull();
    expect(launcher).toHaveFocus();
  });

  it("does not steal focus from a surviving top layer when its parent closes", () => {
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const preview = (
      <CalendarPairingPreview
        key="preview"
        details={details}
        policy={policy}
        deviceName="Kitchen display"
        previewCurrent
        approvalConfirmed={false}
        members={[]}
        busy
        onCancel={vi.fn()}
        onPolicyChange={vi.fn()}
        onDeviceNameChange={vi.fn()}
        onRefreshPreview={vi.fn()}
        onApprovalConfirmedChange={vi.fn()}
        onApprove={vi.fn()}
      />
    );
    const { rerender, unmount } = render(
      <>
        <CalendarDialog key="parent" title="Parent" onClose={vi.fn()}>
          Parent content
        </CalendarDialog>
        {preview}
      </>,
    );
    const topLayer = screen.getByRole("dialog", { name: "Approve display" });
    expect(topLayer).toContainElement(document.activeElement as HTMLElement);

    rerender(<>{preview}</>);
    expect(topLayer).toContainElement(document.activeElement as HTMLElement);
    expect(trigger).not.toHaveFocus();

    rerender(
      <>
        {preview}
        <CalendarDialog key="later" title="Later dialog" onClose={vi.fn()}>
          <button type="button">Later action</button>
        </CalendarDialog>
      </>,
    );
    const laterLayer = screen.getByRole("dialog", { name: "Later dialog" });
    expect(laterLayer).toContainElement(document.activeElement as HTMLElement);

    rerender(
      <CalendarDialog key="later" title="Later dialog" onClose={vi.fn()}>
        <button type="button">Later action</button>
      </CalendarDialog>,
    );
    expect(laterLayer).toContainElement(document.activeElement as HTMLElement);
    expect(trigger).not.toHaveFocus();

    unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("falls back inside the parent while a remembered opener stays disabled", () => {
    const outerTrigger = document.createElement("button");
    document.body.append(outerTrigger);
    outerTrigger.focus();

    function Layers({ busy, child }: { busy: boolean; child: boolean }) {
      return (
        <>
          <CalendarDialog title="Parent controls" onClose={vi.fn()}>
            <button type="button" disabled={busy}>
              Preview display
            </button>
          </CalendarDialog>
          {child ? (
            <CalendarDialog title="Async preview" onClose={vi.fn()}>
              <button type="button">Verify preview</button>
            </CalendarDialog>
          ) : null}
        </>
      );
    }

    const { rerender, unmount } = render(<Layers busy={false} child={false} />);
    const parent = screen.getByRole("dialog", { name: "Parent controls" });
    const opener = within(parent).getByRole("button", {
      name: "Preview display",
    });
    opener.focus();

    rerender(<Layers busy child />);
    expect(
      screen.getByRole("dialog", { name: "Async preview" }),
    ).toContainElement(document.activeElement as HTMLElement);

    rerender(<Layers busy child={false} />);
    const parentClose = within(parent).getByRole("button", {
      name: "Close Parent controls",
    });
    expect(parentClose).toHaveFocus();
    expect(opener).toBeDisabled();

    rerender(<Layers busy={false} child={false} />);
    expect(parentClose).toHaveFocus();
    expect(opener).not.toHaveFocus();

    unmount();
    expect(outerTrigger).toHaveFocus();
    outerTrigger.remove();
  });
});
