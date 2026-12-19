import type {
  CalendarExportConsentItem,
  CalendarExportConsentResponse,
} from "@family-manager/family-api";
import type { ReactElement } from "react";

export function CalendarExportConsentControls({
  state,
  changingMemberId,
  onChange,
}: {
  state: CalendarExportConsentResponse;
  changingMemberId: string | null;
  onChange: (item: CalendarExportConsentItem, allowed: boolean) => void;
}): ReactElement | null {
  if (!state.can_manage) return null;
  return (
    <fieldset>
      <legend>Child file exports</legend>
      <p>
        Off by default. Allow each child deliberately; this never permits family
        or sibling plans to leave the app.
      </p>
      {state.items.map((item) => (
        <label key={item.member_id}>
          <input
            type="checkbox"
            checked={item.allowed}
            disabled={changingMemberId === item.member_id}
            onChange={(event) => onChange(item, event.target.checked)}
          />{" "}
          Allow {item.display_name} to export their personal plans
        </label>
      ))}
    </fieldset>
  );
}
