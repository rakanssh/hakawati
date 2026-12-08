import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const MOJIBAKE_REPLACEMENTS: Record<string, string> = {
  "â": "—",
  "â€”": "—",
  "â": "–",
  "â€“": "–",
  "â": "‘",
  "â€˜": "‘",
  "â": "’",
  "â€™": "’",
  "â": "“",
  "â€œ": "“",
  "â": "”",
  "â€�": "”",
  "â¦": "…",
  "â€¦": "…",
  "Â ": " ",
};

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function repairCommonMojibake(input: string): string {
  if (!input) return input;
  let output = input;
  for (const [bad, fixed] of Object.entries(MOJIBAKE_REPLACEMENTS)) {
    output = output.split(bad).join(fixed);
  }
  return output;
}

export function bytesToObjectUrl(
  bytes?: Uint8Array | null,
  mimeType = "image/webp",
): string {
  if (!bytes || bytes.byteLength === 0) return "";
  const ab = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
  const blob = new Blob([ab as unknown as ArrayBuffer], { type: mimeType });
  return URL.createObjectURL(blob);
}

/**
 * Format a date as a human-readable relative time (e.g., "3 months ago").
 */
export function formatRelativeTime(
  dateInput: Date | string | number,
  baseDate: Date = new Date(),
): string {
  const targetDate = new Date(dateInput);
  if (Number.isNaN(targetDate.getTime())) return "";

  const diffMs = targetDate.getTime() - baseDate.getTime();
  const absMs = Math.abs(diffMs);

  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

  const seconds = Math.round(diffMs / 1000);
  const minutes = Math.round(diffMs / (1000 * 60));
  const hours = Math.round(diffMs / (1000 * 60 * 60));
  const days = Math.round(diffMs / (1000 * 60 * 60 * 24));
  const weeks = Math.round(diffMs / (1000 * 60 * 60 * 24 * 7));
  const months = Math.round(diffMs / (1000 * 60 * 60 * 24 * 30));
  const years = Math.round(diffMs / (1000 * 60 * 60 * 24 * 365));

  if (absMs < 60 * 1000) return rtf.format(seconds, "second");
  if (absMs < 60 * 60 * 1000) return rtf.format(minutes, "minute");
  if (absMs < 24 * 60 * 60 * 1000) return rtf.format(hours, "hour");
  if (absMs < 7 * 24 * 60 * 60 * 1000) return rtf.format(days, "day");
  if (absMs < 30 * 24 * 60 * 60 * 1000) return rtf.format(weeks, "week");
  if (absMs < 365 * 24 * 60 * 60 * 1000) return rtf.format(months, "month");
  return rtf.format(years, "year");
}

/**
 * Format a date as an exact, locale-aware date-time string.
 */
export function formatExactDateTime(
  dateInput: Date | string | number,
  locale?: string | string[],
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) return "";
  const defaultOptions: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  };
  return date.toLocaleString(locale, { ...defaultOptions, ...options });
}

export function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const size = bytes / Math.pow(1024, index);
  return `${size.toFixed(size >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}
