const CHILD_ID = /^[1-9]\d*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const ATTENDANCE_PATHS = new Set(["/homeschool", "/chore/homeschool"]);

export type AttendanceNavigationInput = {
  childId: string;
  date: string;
  href?: string;
};

type AttendanceHrefInput = { date: string; href?: string };

function validDate(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !DATE.test(value) ||
    value.startsWith("0000")
  )
    return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function numericChildId(value: unknown): number | null {
  if (typeof value !== "string" || !CHILD_ID.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseAttendanceHref(
  href: unknown,
): { childId: number; date: string } | null {
  if (
    typeof href !== "string" ||
    href.includes("\\") ||
    href.includes("#") ||
    CONTROL_CHARACTER.test(href)
  )
    return null;

  const separator = href.indexOf("?");
  if (separator <= 0 || href.indexOf("?", separator + 1) !== -1) return null;
  if (!ATTENDANCE_PATHS.has(href.slice(0, separator))) return null;

  const fields = href.slice(separator + 1).split("&");
  if (fields.length !== 2) return null;
  let attendance: string | null = null;
  let child: string | null = null;
  for (const field of fields) {
    const equals = field.indexOf("=");
    if (equals <= 0 || equals !== field.lastIndexOf("=")) return null;
    const name = field.slice(0, equals);
    const value = field.slice(equals + 1);
    if (name === "attendance" && attendance === null) attendance = value;
    else if (name === "child" && child === null) child = value;
    else return null;
  }

  const childId = numericChildId(child);
  return attendance !== null && validDate(attendance) && childId !== null
    ? { childId, date: attendance }
    : null;
}

export function resolveAttendanceNavigation(
  intent: AttendanceNavigationInput,
): { childId: number; date: string } | null {
  if (!validDate(intent.date)) return null;
  const expectedChild = numericChildId(intent.childId);
  if (expectedChild === null) return null;
  if (intent.href === undefined)
    return { childId: expectedChild, date: intent.date };
  const routed = attendanceNavigationFromHref(intent);
  return routed?.childId === expectedChild ? routed : null;
}

export function attendanceNavigationFromHref(
  input: AttendanceHrefInput,
): { childId: number; date: string } | null {
  if (!validDate(input.date)) return null;
  const routed = parseAttendanceHref(input.href);
  return routed?.date === input.date ? routed : null;
}
