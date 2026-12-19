import type {
  CalendarFilter,
  CalendarLayer,
  CalendarMember,
  CalendarViewMode,
} from "@family-manager/family-api";
import type { FormEvent, ReactElement } from "react";

const MODES: Array<{ value: CalendarViewMode; label: string }> = [
  { value: "today", label: "Today" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "agenda", label: "Agenda" },
];

const LAYERS: Array<{ value: CalendarLayer; label: string }> = [
  { value: "events", label: "Events" },
  { value: "chores", label: "Chores" },
  { value: "attendance", label: "Attendance" },
  { value: "birthdays", label: "Birthdays" },
];

type CalendarToolbarProps = {
  mode: CalendarViewMode;
  filter: CalendarFilter;
  members: CalendarMember[];
  search: string;
  searching: boolean;
  activeFilterCount: number;
  onModeChange: (mode: CalendarViewMode) => void;
  onFilterChange: (filter: CalendarFilter) => void;
  onSearchChange: (value: string) => void;
  onSearch: () => void;
  onOpenFilters: () => void;
};

export function CalendarToolbar({
  mode,
  filter,
  members,
  search,
  searching,
  activeFilterCount,
  onModeChange,
  onFilterChange,
  onSearchChange,
  onSearch,
  onOpenFilters,
}: CalendarToolbarProps): ReactElement {
  const allPeople = filter.member_ids.length === 0;
  function toggleMember(memberId: string): void {
    const current = allPeople ? [] : filter.member_ids;
    const member_ids = allPeople
      ? [memberId]
      : current.includes(memberId)
        ? current.filter((id) => id !== memberId)
        : [...current, memberId];
    onFilterChange({ ...filter, member_ids });
  }
  function toggleLayer(layer: CalendarLayer): void {
    if (layer === "events") return;
    const layers = filter.layers.includes(layer)
      ? filter.layers.filter((value) => value !== layer)
      : [...filter.layers, layer];
    onFilterChange({ ...filter, layers });
  }
  function submitSearch(event: FormEvent): void {
    event.preventDefault();
    onSearch();
  }
  return (
    <>
      <div className="calendar-subnav">
        <nav aria-label="Calendar views">
          {MODES.map(({ value, label }) => (
            <button
              type="button"
              key={value}
              className={mode === value ? "is-active" : ""}
              aria-pressed={mode === value}
              aria-label={`${label} view`}
              onClick={() => onModeChange(value)}
            >
              {label}
            </button>
          ))}
        </nav>
        <form role="search" className="calendar-search" onSubmit={submitSearch}>
          <label className="sr-only" htmlFor="calendar-search-input">
            Search calendar
          </label>
          <input
            id="calendar-search-input"
            type="search"
            value={search}
            placeholder="Search plans"
            aria-label="Search calendar"
            onChange={(event) => onSearchChange(event.target.value)}
          />
          <button type="submit" disabled={searching}>
            {searching ? "Searching…" : "Search"}
          </button>
        </form>
      </div>
      <div className="calendar-filterbar">
        <div className="calendar-filter-group" aria-label="People filters">
          <span className="calendar-filter-label">Show people</span>
          <button
            type="button"
            className="calendar-filter-chip"
            aria-pressed={allPeople}
            aria-label="Show everyone"
            onClick={() => onFilterChange({ ...filter, member_ids: [] })}
          >
            Everyone
          </button>
          {members
            .filter(({ can_view }) => can_view)
            .map((member) => (
              <button
                type="button"
                className="calendar-filter-chip"
                key={member.id}
                aria-label={`Show ${member.display_name}`}
                aria-pressed={
                  allPeople || filter.member_ids.includes(member.id)
                }
                onClick={() => toggleMember(member.id)}
              >
                <span
                  className="calendar-filter-dot"
                  style={{ background: member.accent }}
                />
                {member.is_self ? "Me" : member.display_name}
              </button>
            ))}
        </div>
        <div
          className="calendar-filter-group calendar-filter-group--layers"
          aria-label="Calendar layers"
        >
          <span className="calendar-filter-label">Include</span>
          {LAYERS.map(({ value, label }) => (
            <button
              type="button"
              className="calendar-filter-chip"
              key={value}
              aria-label={`Include ${label}`}
              aria-pressed={filter.layers.includes(value)}
              onClick={() => toggleLayer(value)}
              disabled={value === "events"}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className="calendar-filter-more"
            onClick={onOpenFilters}
          >
            Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
          </button>
        </div>
      </div>
    </>
  );
}
