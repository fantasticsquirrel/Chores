export type TodaySectionKey = "approvals" | "due" | "homeschool" | "inbox";

export interface TodaySample {
  id: number;
  label: string;
  child_id: number | null;
  count: number;
}

export type TodaySection =
  | { status: "ok"; count: number; samples: TodaySample[] }
  | { status: "unavailable" };

export interface ParentTodayHousehold {
  active_children: number;
  total_owed_cents: number;
}

export interface ParentToday {
  date: string;
  timezone: string;
  next_day_at: string;
  sections: Partial<Record<TodaySectionKey, TodaySection>>;
  household: ParentTodayHousehold | null;
}
