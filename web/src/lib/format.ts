// Presentation helpers shared by the workspace surfaces.

/**
 * Pretty-print JSON, leaving non-JSON text untouched.
 *
 * @param value - Payload, JSON string, or raw text.
 * @returns Indented JSON when possible, otherwise the original text.
 */
export function prettyPayload(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return '';
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Report whether a payload can be rendered as JSON.
 *
 * @param value - Payload to test.
 * @returns True for objects, arrays, and JSON-looking strings.
 */
export function isJsonPayload(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'object') return true;
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!text) return false;
  const first = text[0];
  if (first !== '{' && first !== '[') return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Format a payload size in bytes or kilobytes.
 *
 * @param value - Payload whose UTF-8 size should be measured.
 * @returns Compact size label.
 */
export function formatBytes(value: unknown): string {
  const text = typeof value === 'string' ? value : prettyPayload(value);
  return formatByteCount(new TextEncoder().encode(text).length);
}

/**
 * Format a number of bytes.
 *
 * @param size - Size in bytes.
 * @returns Compact size label, in bytes below 1 KB and kilobytes above it.
 */
export function formatByteCount(size: number): string {
  const bytes = Math.max(0, Math.round(Number(size) || 0));
  if (bytes < 1024) return bytes + ' B';
  return (bytes / 1024).toFixed(1) + ' KB';
}

/**
 * Format a duration measured in milliseconds.
 *
 * @param milliseconds - Duration, or null when not measured.
 * @returns Milliseconds below one second, seconds above it.
 */
export function formatLatency(milliseconds: number | null | undefined): string {
  const value = Number(milliseconds || 0);
  if (value >= 1000) return (value / 1000).toFixed(2) + ' s';
  return value + ' ms';
}

/** Format a count with a natural singular or plural noun. */
export function formatCount(count: number, singular: string, plural = singular + 's'): string {
  const value = Number.isFinite(count) ? count : 0;
  return String(value) + ' ' + (value === 1 ? singular : plural);
}

/**
 * Format an ISO timestamp in local time.
 *
 * @param iso - Timestamp from the backend.
 * @returns Readable local time, or an em dash when missing or invalid.
 */
export function formatTimestamp(iso?: string | null): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

/**
 * Format an ISO timestamp as relative time.
 *
 * @param iso - Timestamp from the backend.
 * @returns "just now", minutes, hours, days, or the absolute date.
 */
export function relativeTime(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes + 'm ago';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + 'h ago';
  const days = Math.round(hours / 24);
  if (days < 7) return days + 'd ago';
  return date.toLocaleDateString();
}

/**
 * Shorten an identifier for display while keeping it recognisable.
 *
 * @param id - Identifier, possibly missing.
 * @param size - Characters to keep.
 * @returns Short identifier.
 */
export function shortId(id?: string | null, size = 8): string {
  const value = String(id || '');
  return value.length <= size ? value : value.slice(0, size);
}

/**
 * Clamp text to a maximum length.
 *
 * @param text - Source text.
 * @param max - Maximum characters, ellipsis included.
 * @returns Original or truncated text.
 */
export function truncate(text?: string | null, max = 64): string {
  const value = String(text || '');
  return value.length <= max ? value : value.slice(0, max - 1) + '...';
}
