/**
 * 构建期环境信息。
 *
 * channel / buildTime 在打包时注入：
 *   - 写入 buildInfo.json（经 electron-builder extraResources 随包分发），或
 *   - 经环境变量 TIANLAI_CHANNEL / TIANLAI_BUILD_TIME（开发模式）。
 *
 * 运行期读取优先级：buildInfo.json > 环境变量 > 默认值。
 */

import fs from 'fs';
import path from 'path';

export type UpdateChannel = 'stable' | 'beta';

interface BuildInfo {
  channel?: string;
  buildTime?: string;
}

let cachedBuildInfo: BuildInfo | null = null;

function loadBuildInfo(): BuildInfo {
  if (cachedBuildInfo) return cachedBuildInfo;

  // 开发模式：直接读环境变量
  try {
    if (process.env.NODE_ENV === 'development' || process.env.ELECTRON_START_URL) {
      cachedBuildInfo = {
        channel: process.env.TIANLAI_CHANNEL,
        buildTime: process.env.TIANLAI_BUILD_TIME,
      };
      return cachedBuildInfo;
    }
  } catch {
    // ignore
  }

  // 打包模式：resources/buildInfo.json
  try {
    const buildInfoPath = path.join(process.resourcesPath, 'buildInfo.json');
    if (fs.existsSync(buildInfoPath)) {
      cachedBuildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf-8'));
      return cachedBuildInfo;
    }
  } catch (error) {
    console.warn('[BuildEnv] Failed to read buildInfo.json:', error);
  }

  cachedBuildInfo = {};
  return cachedBuildInfo;
}

/** 发布渠道：stable（默认）/ beta */
export function getChannel(): UpdateChannel {
  const channel = loadBuildInfo().channel;
  return channel === 'beta' ? 'beta' : 'stable';
}

/** 构建时间（ISO 字符串），开发模式可能为空 */
export function getBuildTime(): string {
  return loadBuildInfo().buildTime || '';
}

// ==== 单元测试钩子 ====
export const __buildEnvTestUtils = {
  resetCache: () => {
    cachedBuildInfo = null;
  },
  setBuildInfo: (info: BuildInfo) => {
    cachedBuildInfo = info;
  },
};
