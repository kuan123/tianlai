const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export const isAllowedExternalUrl = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 8192) return false;
  if (/[\u0000-\u001F\u007F]/.test(value) || value !== value.trim()) return false;

  try {
    const url = new URL(value);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(url.protocol)) return false;
    return url.protocol === 'mailto:' || Boolean(url.hostname);
  } catch {
    return false;
  }
};
