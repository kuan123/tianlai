// 沙箱环境变量构建域：白名单键过滤、QEMU 网关代理改写、NO_PROXY 合并。
// 自 coworkRunner.ts 原样外提（private 方法改模块函数）。
import { extractHostFromUrl, mergeNoProxyList } from './coworkUrlUtils';

export const SANDBOX_ALLOWED_ENV_KEYS = [
'ANTHROPIC_AUTH_TOKEN',
'ANTHROPIC_API_KEY',
'ANTHROPIC_BASE_URL',
'LOBSTERAI_API_BASE_URL',
'ANTHROPIC_MODEL',
'HTTP_PROXY',
'HTTPS_PROXY',
'NO_PROXY',
'http_proxy',
'https_proxy',
'no_proxy',
'TZ',
'tz',
] as const;

export function buildSandboxEnv(
  env: Record<string, string | undefined>,
  guestSkillsRoot: string | null
): Record<string, string> {
  const sandboxEnv: Record<string, string> = {};

  // In QEMU user-mode networking, the host is accessible at 10.0.2.2
  // Remap localhost/127.0.0.1 proxy URLs to the QEMU gateway
  const remapLocalhostToQemuGateway = (url: string): string => {
    return url
      .replace(/\/\/localhost([:/])/gi, '//10.0.2.2$1')
      .replace(/\/\/127\.0\.0\.1([:/])/g, '//10.0.2.2$1');
  };

  for (const key of SANDBOX_ALLOWED_ENV_KEYS) {
    const value = env[key];
    if (!value) continue;
    if (
      (key.toLowerCase().includes('proxy') && !key.toLowerCase().includes('no_proxy'))
      || key === 'ANTHROPIC_BASE_URL'
      || key === 'LOBSTERAI_API_BASE_URL'
    ) {
      sandboxEnv[key] = remapLocalhostToQemuGateway(value);
    } else {
      sandboxEnv[key] = value;
    }
  }

  const envTimezone = (sandboxEnv.TZ ?? sandboxEnv.tz ?? '').trim();
  if (envTimezone) {
    sandboxEnv.TZ = envTimezone;
    delete sandboxEnv.tz;
  } else {
    // Keep sandbox wall-clock time aligned with host locale when TZ is not explicitly set.
    const hostTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone?.trim();
    if (hostTimezone) {
      sandboxEnv.TZ = hostTimezone;
    }
  }

  if (guestSkillsRoot) {
    sandboxEnv.SKILLS_ROOT = guestSkillsRoot;
    sandboxEnv.LOBSTERAI_SKILLS_ROOT = guestSkillsRoot;
  }
  sandboxEnv.WEB_SEARCH_SERVER = 'http://10.0.2.2:8923';

  // Ensure requests to host-side services bypass system HTTP proxies.
  const noProxyHosts = [
    'localhost',
    '127.0.0.1',
    '10.0.2.2',
  ];
  const anthropicHost = extractHostFromUrl(sandboxEnv.ANTHROPIC_BASE_URL);
  const internalApiHost = extractHostFromUrl(sandboxEnv.LOBSTERAI_API_BASE_URL);
  const webSearchHost = extractHostFromUrl(sandboxEnv.WEB_SEARCH_SERVER);
  if (anthropicHost) noProxyHosts.push(anthropicHost);
  if (internalApiHost) noProxyHosts.push(internalApiHost);
  if (webSearchHost) noProxyHosts.push(webSearchHost);

  const mergedNoProxy = mergeNoProxyList(sandboxEnv.NO_PROXY ?? sandboxEnv.no_proxy, noProxyHosts);
  sandboxEnv.NO_PROXY = mergedNoProxy;
  sandboxEnv.no_proxy = mergedNoProxy;

  // Some SDK/network stacks may ignore NO_PROXY for local gateway addresses.
  // When model traffic is explicitly routed to host gateway, force direct mode.
  const anthropicBaseHost = extractHostFromUrl(sandboxEnv.ANTHROPIC_BASE_URL)?.toLowerCase();
  const shouldForceDirectHostRouting = anthropicBaseHost === '10.0.2.2'
    || anthropicBaseHost === '127.0.0.1'
    || anthropicBaseHost === 'localhost';
  if (shouldForceDirectHostRouting) {
    delete sandboxEnv.HTTP_PROXY;
    delete sandboxEnv.HTTPS_PROXY;
    delete sandboxEnv.http_proxy;
    delete sandboxEnv.https_proxy;
  }

  return sandboxEnv;
}
