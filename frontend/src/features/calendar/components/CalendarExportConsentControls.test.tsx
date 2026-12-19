import { fireEvent, render, screen } from "@testing-library/react";

import { CalendarExportConsentControls } from "./CalendarExportConsentControls";

describe("CalendarExportConsentControls", () => {
  it("shows deliberate named switches and sends the selected child only", () => {
    const onChange = vi.fn();
    const mira = {
      member_id: "11111111-1111-1111-1111-111111111111",
      display_name: "Mira",
      allowed: false,
      version: 0,
    };
    render(
      <CalendarExportConsentControls
        state={{
          can_manage: true,
          items: [
            mira,
            {
              member_id: "22222222-2222-2222-2222-222222222222",
              display_name: "Noah",
              allowed: true,
              version: 3,
            },
          ],
        }}
        changingMemberId={null}
        onChange={onChange}
      />,
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Allow Mira to export their personal plans",
      }),
    );
    expect(onChange).toHaveBeenCalledWith(mira, true);
    expect(
      screen.getByRole("checkbox", {
        name: "Allow Noah to export their personal plans",
      }),
    ).toBeChecked();
  });

  it("does not expose grant controls to a non-managing account", () => {
    const { container } = render(
      <CalendarExportConsentControls
        state={{ can_manage: false, items: [] }}
        changingMemberId={null}
        onChange={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
