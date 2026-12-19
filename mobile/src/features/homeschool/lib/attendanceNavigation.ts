const CHILD_ID = /^[1-9]\d*$/;

export type AttendanceNavigationInput = {
  childId: string;
  date: string;
  href?: string;
};

type AttendanceHrefInput = { date: string; href?: string };

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000"))
    return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function numericChildId(value: string | null): number | null {
  if (!value || !CHILD_ID.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function resolveAttendanceNavigation(
  intent: AttendanceNavigationInput,
): { childId: number; date: string } | null {
  if (!validDate(intent.date)) return null;
  const expectedChild = numericChildId(intent.childId);
  if (expectedChild === null) return null;
  if (!intent.href) return { childId: expectedChild, date: intent.date };
  const routed = attendanceNavigationFromHref(intent);
  return routed?.childId === expectedChild ? routed : null;
}

export function attendanceNavigationFromHref(
  input: AttendanceHrefInput,
): { childId: number; date: string } | null {
  if (!validDate(input.date) || !input.href) return null;
  if (!input.href.startsWith("/") || input.href.startsWith("//")) return null;
  try {
    const url = new URL(input.href, "https://family-manager.invalid");
    const routedChild = numericChildId(url.searchParams.get("child"));
    if (
      url.origin !== "https://family-manager.invalid" ||
      !["/homeschool", "/chore/homeschool"].includes(url.pathname) ||
      url.searchParams.get("attendance") !== input.date ||
      routedChild === null
    ) {
      return null;
    }
    return { childId: routedChild, date: input.date };
  } catch {
    return null;
  }
}
