type TimestampLike = { toDate?: () => Date; seconds?: number } | string | Date | null | undefined;

export function toDate(ts: unknown): Date | null {
  const v = ts as TimestampLike;
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v === "string") {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof v.toDate === "function") return v.toDate();
  if (typeof v.seconds === "number") return new Date(v.seconds * 1000);
  return null;
}

export function formatDate(ts: unknown): string {
  const d = toDate(ts);
  return d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
}

/** "Sep 8, 2026 at 7:29 AM", as the iOS lists print timestamps. */
export function formatDateTime(ts: unknown): string {
  const d = toDate(ts);
  if (!d) return "";
  return `${formatDate(d)} at ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

/** Local calendar day as YYYY-MM-DD (FieldRoutes dateKey format). */
export function localDateKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function daysAgo(n: number, from = new Date()): Date {
  const d = new Date(from);
  d.setDate(d.getDate() - n);
  return d;
}
