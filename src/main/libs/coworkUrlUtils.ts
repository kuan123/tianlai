// URL/代理辅助域：endpoint 日志脱敏摘要、URL host 提取、NO_PROXY 列表合并。
// 自 coworkRunner.ts 原样外提（buildSandboxEnv / 沙箱请求构建使用）。

export function summarizeEndpointForLog(rawValue: string | undefined): string | null {
  if (!rawValue) return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const defaultPort = parsed.protocol === 'https:' ? '443' : parsed.protocol === 'http:' ? '80' : '';
    const resolvedPort = parsed.port || defaultPort;
    const port = resolvedPort ? `:${resolvedPort}` : '';
    return `${parsed.protocol}//${parsed.hostname}${port}`;
  } catch {
    return trimmed.length > 160 ? `${trimmed.slice(0, 157)}...` : trimmed;
  }
}

export function extractHostFromUrl(rawValue: string | undefined): string | null {
  if (!rawValue) return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).hostname || null;
  } catch {
    return null;
  }
}

export function mergeNoProxyList(currentValue: string | undefined, requiredHosts: string[]): string {
  const seen = new Set<string>();
  const items: string[] = [];

  const addEntry = (entry: string) => {
    const normalized = entry.trim();
    if (!normalized) return;
    const dedupeKey = normalized.toLowerCase();
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    items.push(normalized);
  };

  if (currentValue) {
    for (const part of currentValue.split(',')) {
      addEntry(part);
    }
  }
  for (const host of requiredHosts) {
    addEntry(host);
  }

  return items.join(',');
}
