const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

export function relativeTime(value: string): string {
  const deltaSeconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  const absolute = Math.abs(deltaSeconds);
  if (absolute < 60) return relative.format(deltaSeconds, "second");
  if (absolute < 3600) return relative.format(Math.round(deltaSeconds / 60), "minute");
  if (absolute < 86_400) return relative.format(Math.round(deltaSeconds / 3600), "hour");
  if (absolute < 604_800) return relative.format(Math.round(deltaSeconds / 86_400), "day");
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

