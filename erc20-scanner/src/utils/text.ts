export function truncate(value: string, max = 180): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

export function maskUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.username) parsed.username = 'redacted';
    if (parsed.password) parsed.password = 'redacted';
    if (parsed.search) parsed.search = parsed.search ? '?…' : '';
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.replace(/([?&](?:api[-_]?key|key|token)=)[^&]+/gi, '$1redacted');
  }
}
