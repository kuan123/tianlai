// app_config（kv 单键 JSON）统一访问层：收敛主进程内分散的读取/合并写入，
// 字段面只在 AppConfig 一处定义，防止各模块手写局部形状漂移。
// 改字段时注意同步：main.ts 的 AppConfigSettings、渲染层 config.ts、types/electron.d.ts。
import { nativeTheme } from 'electron';
import type { SqliteStore } from './sqliteStore';

export interface AppConfig {
  theme?: string;
  language?: string;
  useSystemProxy?: boolean;
  /** 应用级杂项（当前仅 testMode 测试模式开关） */
  app?: { testMode?: boolean };
  /** 语音输入设置（asrModel/hotwords/overlayPosition 等，完整形状见 voiceInputManager） */
  voiceInput?: Record<string, unknown>;
  /** 本地语音 MCP 服务设置 */
  mcpEnabled?: boolean;
  mcpPort?: number;
  mcpToken?: string;
  /** 便签窗口位置记忆（拖动后防抖持久化，语音浮层 overlayPosition 同模式） */
  quickNotePosition?: { x: number; y: number };
  /** 剪贴板历史面板位置记忆（同 quickNotePosition 模式） */
  clipboardHistoryPosition?: { x: number; y: number };
  /** 全局搜索/命令面板位置记忆（同 clipboardHistoryPosition 模式） */
  palettePosition?: { x: number; y: number };
  /** 功能列表面板位置记忆（同 palettePosition 模式） */
  hubPosition?: { x: number; y: number };
}

/** 读取 app_config（store 未就绪/解析失败返回空对象，调用方无需判空） */
export const readAppConfig = (store: SqliteStore | null | undefined): AppConfig => {
  try {
    return store?.get<AppConfig>('app_config') ?? {};
  } catch {
    return {};
  }
};

/** 浅合并写入 app_config（mutate 原子读改写，防多写入方交错丢字段） */
export const patchAppConfig = (store: SqliteStore | null | undefined, patch: Partial<AppConfig>): void => {
  store?.mutate<AppConfig>('app_config', (cfg) => ({ ...(cfg ?? {}), ...patch }));
};

/** 解析生效主题（light/dark）：显式配置优先，system 缺省跟随 OS（主窗标题栏/小窗创建共用） */
export const resolveThemeFromConfig = (config?: Pick<AppConfig, 'theme'>): 'light' | 'dark' => {
  if (config?.theme === 'dark') {
    return 'dark';
  }
  if (config?.theme === 'light') {
    return 'light';
  }
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
};
