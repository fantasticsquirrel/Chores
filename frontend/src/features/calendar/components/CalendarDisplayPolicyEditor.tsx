import type {
  CalendarDisplayPolicy,
  CalendarDisplayPreset,
  CalendarMember,
} from "@family-manager/family-api";
import type { ReactElement } from "react";

type Props = {
  policy: CalendarDisplayPolicy;
  members: CalendarMember[];
  disabled?: boolean;
  onChange: (policy: CalendarDisplayPolicy) => void;
};

export function CalendarDisplayPolicyEditor({
  policy,
  members,
  disabled = false,
  onChange,
}: Props): ReactElement {
  const patch = (change: Partial<CalendarDisplayPolicy>) =>
    onChange({ ...policy, ...change });
  const toggleMember = (id: string) =>
    patch({
      member_ids: policy.member_ids.includes(id)
        ? policy.member_ids.filter((value) => value !== id)
        : [...policy.member_ids, id],
    });
  const toggleRotation = (preset: CalendarDisplayPreset) =>
    patch({
      rotate_presets: policy.rotate_presets.includes(preset)
        ? policy.rotate_presets.filter((value) => value !== preset)
        : [...policy.rotate_presets, preset],
    });
  return (
    <div className="calendar-form-stack">
      <label className="calendar-field">
        View{" "}
        <select
          value={policy.preset}
          disabled={disabled}
          onChange={(event) =>
            patch({ preset: event.target.value as CalendarDisplayPreset })
          }
        >
          <option value="today">Today</option>
          <option value="week">Week</option>
          <option value="month">Month</option>
        </select>
      </label>
      <label className="calendar-field">
        Orientation{" "}
        <select
          value={policy.orientation}
          disabled={disabled}
          onChange={(event) =>
            patch({
              orientation: event.target
                .value as CalendarDisplayPolicy["orientation"],
            })
          }
        >
          <option value="auto">Automatic</option>
          <option value="landscape">Landscape</option>
          <option value="portrait">Portrait</option>
        </select>
      </label>
      <label className="calendar-field">
        Text size{" "}
        <select
          value={policy.font_scale}
          disabled={disabled}
          onChange={(event) =>
            patch({
              font_scale: event.target
                .value as CalendarDisplayPolicy["font_scale"],
            })
          }
        >
          <option value="normal">Normal</option>
          <option value="large">Large</option>
          <option value="extra_large">Extra large</option>
        </select>
      </label>
      <label className="calendar-field">
        Theme{" "}
        <select
          value={policy.theme}
          disabled={disabled}
          onChange={(event) =>
            patch({
              theme: event.target.value as CalendarDisplayPolicy["theme"],
            })
          }
        >
          <option value="auto">Automatic</option>
          <option value="day">Day</option>
          <option value="night">Night</option>
        </select>
      </label>
      <fieldset>
        <legend>Approved people</legend>
        <label>
          <input
            type="checkbox"
            disabled={disabled}
            checked={policy.member_ids.length === 0}
            onChange={() => patch({ member_ids: [] })}
          />{" "}
          All approved members
        </label>
        {members.map((member) => (
          <label key={member.id}>
            <input
              type="checkbox"
              disabled={disabled}
              checked={policy.member_ids.includes(member.id)}
              onChange={() => toggleMember(member.id)}
            />{" "}
            {member.display_name}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Safe layers</legend>
        <label>
          <input type="checkbox" checked disabled /> Events
        </label>
        <label>
          <input
            type="checkbox"
            disabled={disabled}
            checked={policy.layers.includes("chore_counts")}
            onChange={(event) =>
              patch({
                layers: event.target.checked
                  ? ["events", "chore_counts"]
                  : ["events"],
              })
            }
          />{" "}
          Aggregate chore counts
        </label>
      </fieldset>
      <fieldset>
        <legend>Rotate views</legend>
        {(["today", "week", "month"] as const).map((preset) => (
          <label key={preset}>
            <input
              type="checkbox"
              disabled={disabled}
              checked={policy.rotate_presets.includes(preset)}
              onChange={() => toggleRotation(preset)}
            />{" "}
            {preset}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Sleep schedule</legend>
        <label>
          <input
            type="checkbox"
            disabled={disabled}
            checked={policy.sleep_schedule.enabled}
            onChange={(event) =>
              patch({
                sleep_schedule: {
                  ...policy.sleep_schedule,
                  enabled: event.target.checked,
                },
              })
            }
          />{" "}
          Sleep on a schedule
        </label>
        <label className="calendar-field">
          Sleep at{" "}
          <input
            type="time"
            disabled={disabled || !policy.sleep_schedule.enabled}
            value={policy.sleep_schedule.start}
            onChange={(event) =>
              patch({
                sleep_schedule: {
                  ...policy.sleep_schedule,
                  start: event.target.value,
                },
              })
            }
          />
        </label>
        <label className="calendar-field">
          Wake at{" "}
          <input
            type="time"
            disabled={disabled || !policy.sleep_schedule.enabled}
            value={policy.sleep_schedule.end}
            onChange={(event) =>
              patch({
                sleep_schedule: {
                  ...policy.sleep_schedule,
                  end: event.target.value,
                },
              })
            }
          />
        </label>
        <p>Time zone: {policy.sleep_schedule.timezone}</p>
      </fieldset>
      <label>
        <input
          type="checkbox"
          disabled={disabled}
          checked={policy.chime}
          onChange={(event) => patch({ chime: event.target.checked })}
        />{" "}
        Chime for upcoming plans
      </label>
    </div>
  );
}
