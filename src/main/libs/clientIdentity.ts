/**
 * 客户端身份：稳定唯一 clientId 的生成与持久化。
 *
 * - 启动时同步完成（无网络、<50ms），不阻塞渲染层进入主界面。
 * - 首次生成后持久化到 SQLite kv 表（key = client_identity），跨重启稳定。
 * - 命中公共/默认/系统账户黑名单的用户名不作为身份来源，改用随机 32 位 hex 兜底。
 */

import os from 'os';
import crypto from 'crypto';
import fs from 'fs';
import { execSync, execFile } from 'child_process';
import { app } from 'electron';
import type { SqliteStore } from '../sqliteStore';

const IDENTITY_KEY = 'client_identity';
const LOGIN_CONSENT_KEY = 'login_consent';

/** 登录态（首次使用确认登录）。版本变化后失效，需重新确认。 */
export interface LoginConsent {
  agreedAt: number;
  /** 同意时的版本——升级后不一致即重新登录 */
  agreedAppVersion: string;
  /** 英文名（接口归集用；缺省系统用户名） */
  username: string;
  /** 全名（展示用，如 "zhangsan(张三)"；OS 账户 FullName，可能缺省） */
  userFullName?: string;
  /** 中文名（从全名解析，如 "张三"；可能缺省） */
  chineseName?: string;
}

export interface ClientIdentity {
  clientId: string;            // SHA256(source + machineId + SALT)[:32]
  usernameSource: 'real' | 'anonymous';
  username: string;            // real: 真实用户名; anonymous: 随机 UUID（去横线，32 hex）
  machineId: string;
  firstLoginAt: number;
}

/** 公共/默认/系统账户黑名单 */
const USERNAME_BLACKLIST = new Set([
  // Windows
  'public', 'default', 'defaultuser', 'defaultuser0',
  'system', 'administrator', 'admin',
  'guest', 'wdagutilityaccount',
  // Linux / macOS
  'root', 'nobody', 'daemon', 'bin', 'sys', '_unknown',
  // 空值占位
  '', 'undefined', 'unknown',
]);

export function isAnonymousUsername(username: string): boolean {
  const trimmed = (username || '').trim();
  if (USERNAME_BLACKLIST.has(trimmed.toLowerCase())) return true;
  // 纯 32 位 hex（疑似已生成的旧 ID）
  if (/^[0-9a-f]{32}$/.test(trimmed)) return true;
  // 全数字或过短
  if (/^\d+$/.test(trimmed)) return true;
  if (trimmed.length < 2) return true;
  return false;
}

/** 跨平台机器标识采集（失败返回空串，clientId 仍可生成） */
function getMachineId(): string {
  try {
    if (process.platform === 'win32') {
      // HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid
      const out = execSync(
        'reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid',
        { encoding: 'utf8', timeout: 5000 },
      );
      const m = out.match(/MachineGuid\s+REG_SZ\s+([0-9a-f-]+)/i);
      if (m) return m[1].trim();
    } else if (process.platform === 'darwin') {
      const out = execSync(
        'ioreg -rd1 -c IOPlatformExpertDevice',
        { encoding: 'utf8', timeout: 5000 },
      );
      const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (m) return m[1].trim();
    } else if (process.platform === 'linux') {
      for (const p of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try {
          const id = fs.readFileSync(p, 'utf8').trim();
          if (id) return id;
        } catch {
          // try next
        }
      }
    }
  } catch (error) {
    console.warn('[ClientIdentity] Failed to get machineId:', error);
  }
  return '';
}

export function computeClientId(machineId: string): string {
  // SHA256(machineId + "|tianlai-client")[:32]
  return crypto
    .createHash('sha256')
    .update(`${machineId}|tianlai-client`)
    .digest('hex')
    .slice(0, 32);
}

/** 解析全名 "english(中文名)" → 英文/中文（半角全角括号都认；不合格式返回空串） */
export function parseFullName(full: string): { english: string; chinese: string } {
  const m = full.match(/([A-Za-z][A-Za-z0-9._-]*)\s*[（(]\s*([^（）()]{1,32})\s*[)）]/);
  return m ? { english: m[1], chinese: m[2].trim() } : { english: '', chinese: '' };
}

/**
 * 取当前 OS 登录账户的全名（Windows 域账户 FullName，如 "zhangsan(张三)"）。
 * 路子：PowerShell CIM Win32_UserAccount（实测有效；ADSI Principal Current 在
 * 部分机器返回空）。输出经 base64 包装绕开控制台 GBK 编码，避免中文乱码。
 * 失败/查不到返回空串（临时登录回退纯英文名，不阻断）。
 */
export async function getOsUserFullName(username: string): Promise<string> {
  const account = username.replace(/['\\]/g, '').trim();
  if (!account || process.platform !== 'win32') return '';
  const script =
    `$f=(Get-CimInstance Win32_UserAccount -Filter "Name='${account}'" | Select-Object -First 1).FullName; ` +
    '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$f))';
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-Command', script],
      { timeout: 8000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          console.info('[ClientIdentity] OS full name lookup failed:', error.message);
          resolve('');
          return;
        }
        const b64 = stdout.trim();
        if (!b64) {
          resolve('');
          return;
        }
        try {
          const full = Buffer.from(b64, 'base64').toString('utf8').trim();
          console.info(`[ClientIdentity] OS full name resolved (${full.length} chars)`);
          resolve(full);
        } catch {
          resolve('');
        }
      },
    );
  });
}


/**
 * 用户手动修改用户名（关于页）。
 * - 只更新 username / usernameSource，**clientId 保持不变**（统计稳定性）。
 * - 用户显式设置的名称不走过黑名单/格式过滤（尊重用户输入），仅要求非空且 ≤ 64 字符。
 * - 返回更新后的身份。
 */
export function updateClientUsername(store: SqliteStore, identity: ClientIdentity, username: string): ClientIdentity {
  const trimmed = username.trim().slice(0, 64);
  if (!trimmed) {
    throw new Error('Username cannot be empty');
  }

  const updated: ClientIdentity = {
    ...identity,
    username: trimmed,
    // 用户显式设置的名称视为 real 来源
    usernameSource: 'real',
  };
  try {
    store.set(IDENTITY_KEY, updated);
    console.info(`[ClientIdentity] Username updated: ${trimmed} (clientId unchanged: ${identity.clientId})`);
  } catch (error) {
    console.warn('[ClientIdentity] Failed to persist username update:', error);
  }
  return updated;
}

/**
 * 初始化客户端身份。同步、无网络、< 50ms。
 * 优先读取已持久化的身份；否则生成新身份并落库。
 */
export function initClientIdentity(store: SqliteStore): ClientIdentity {
  // 1. 优先读已持久化的身份
  try {
    const existing = store.get<ClientIdentity>(IDENTITY_KEY);
    if (existing && existing.clientId && existing.clientId.length === 32) {
      console.info('[ClientIdentity] Loaded existing identity:', existing.clientId);
      return existing;
    }
  } catch (error) {
    console.warn('[ClientIdentity] Failed to load existing identity:', error);
  }


  // 2. 取系统用户名
  let rawUsername = '';
  try {
    rawUsername = (os.userInfo().username || '').toString().trim();
  } catch (error) {
    console.warn('[ClientIdentity] Failed to get username:', error);
  }

  // 3. 黑名单过滤
  const isAnonymous = isAnonymousUsername(rawUsername);
  const usernameSource: 'real' | 'anonymous' = isAnonymous ? 'anonymous' : 'real';
  const username = isAnonymous
    ? crypto.randomUUID().replace(/-/g, '')  // 32 位 hex 随机
    : rawUsername;

  // 4. 机器标识
  const machineId = getMachineId();

  // 5. 计算 clientId
  const clientId = computeClientId(machineId);

  // 6. 组装并持久化
  const identity: ClientIdentity = {
    clientId,
    usernameSource,
    username,
    machineId,
    firstLoginAt: Date.now(),
  };
  try {
    store.set(IDENTITY_KEY, identity);
    console.info(`[ClientIdentity] Generated new identity: ${clientId} (${usernameSource})`);
  } catch (error) {
    // 持久化失败不阻塞启动，本次会话身份仍可用（下次启动会重新生成）
    console.warn('[ClientIdentity] Failed to persist identity:', error);
  }
  return identity;
}

/** 读登录态；无记录或版本已变返回 null（需重新登录） */
export function getLoginConsent(store: SqliteStore): LoginConsent | null {
  try {
    const consent = store.get<LoginConsent>(LOGIN_CONSENT_KEY);
    if (!consent?.agreedAt || !consent.agreedAppVersion) return null;
    // 版本变化（升级后）→ 登录态失效
    const currentVersion = app.getVersion();
    if (consent.agreedAppVersion !== currentVersion) {
      console.info(`[ClientIdentity] Login consent version mismatch (${consent.agreedAppVersion} != ${currentVersion}), requiring re-login`);
      store.delete(LOGIN_CONSENT_KEY);
      return null;
    }
    return consent;
  } catch (error) {
    console.warn('[ClientIdentity] Failed to read login consent:', error);
    return null;
  }
}

/** 同意登录：持久化登录态（含确认的用户名与全名三字段）。 */
export function saveLoginConsent(
  store: SqliteStore,
  username: string,
  extra?: { userFullName?: string; chineseName?: string },
): LoginConsent {
  const consent: LoginConsent = {
    agreedAt: Date.now(),
    agreedAppVersion: app.getVersion(),
    username: username.trim().slice(0, 64),
    ...(extra?.userFullName ? { userFullName: extra.userFullName.trim().slice(0, 64) } : {}),
    ...(extra?.chineseName ? { chineseName: extra.chineseName.trim().slice(0, 32) } : {}),
  };
  store.set(LOGIN_CONSENT_KEY, consent);
  console.info(`[ClientIdentity] Login consent saved (v${consent.agreedAppVersion}, user=${consent.username})`);
  return consent;
}

/** 退出登录：清除登录态（下次启动或立即回到登录门） */
export function clearLoginConsent(store: SqliteStore): void {
  store.delete(LOGIN_CONSENT_KEY);
  console.info('[ClientIdentity] Login consent cleared (logout)');
}

// ==== 单元测试钩子 ====
export const __clientIdentityTestUtils = {
  IDENTITY_KEY,
  USERNAME_BLACKLIST,
  getMachineId,
};
