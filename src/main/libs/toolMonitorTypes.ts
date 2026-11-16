import type { CcAnnounceEffectKey, CcAnnouncementEventsConfig, CcAnnouncementTemplates } from './ccExternalAnnouncer';

export type ToolMonitorSource = 'claude' | 'codex' | (string & {});

export interface ToolMonitorProviderStatus {
  /** 工具是否检测到（如 ~/.codex/sessions 存在） */
  available: boolean;
  /** 是否正在监听 */
  running: boolean;
  /** 展示用补充（端口、监听路径、错误） */
  detail?: string;
}

export interface ToolMonitorProvider {
  id: ToolMonitorSource;
  /** 该 provider 能产出的事件（UI 据此置灰不支持项） */
  supportedEvents: readonly CcAnnounceEffectKey[];
  start(getEnabled: () => boolean): void;
  stop(): void;
  getStatus(): ToolMonitorProviderStatus;
  /** 手动健康检查（设置页"立即检查"） */
  check(): Promise<ToolMonitorProviderStatus>;
}

export interface SmartScriptConfig {
  enabled?: boolean;                                // 默认 true
  style?: 'lively' | 'professional' | 'concise';    // 默认 'lively'
}

export interface ToolMonitorStoreConfig {
  tools?: Partial<Record<ToolMonitorSource, boolean>>;
  port?: number;
  token?: string;
  privacyMode?: boolean;
  throttleMs?: number;
  events?: Partial<CcAnnouncementEventsConfig>;
  templates?: CcAnnouncementTemplates;
  smartScript?: SmartScriptConfig;
  /** 提醒声音（默认 true）：false=提醒只上播报框/任务卡不出声（语音模式交互播报不受影响） */
  soundEnabled?: boolean;
  /** 预留：按工具覆盖事件开关（本期不做 UI） */
  eventOverrides?: Partial<Record<ToolMonitorSource, Partial<CcAnnouncementEventsConfig>>>;
}

export const TOOL_MONITOR_DEFAULT_PORT = 17895;
