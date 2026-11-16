// 跨域共享的可变引用（store / 主窗口 / 退出标志 / 客户端身份）。
// 域私有状态随各自模块走，不进这里。
import type { BrowserWindow } from 'electron';
import type { SqliteStore } from './sqliteStore';
import type { ClientIdentity } from './libs/clientIdentity';

let store: SqliteStore | null = null;
let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
// 客户端身份（R3：启动登录身份记录），initApp 中初始化
let clientIdentity: ClientIdentity | null = null;

export const setStore = (value: SqliteStore | null): void => {
  store = value;
};

export const getStore = (): SqliteStore => {
  if (!store) {
    throw new Error('Store not initialized. Call initStore() first.');
  }
  return store;
};

// 可空读取：登录门等 handler 需保留"store 未初始化"的原生判空语义
export const getStoreOrNull = (): SqliteStore | null => store;

export const setMainWindow = (value: BrowserWindow | null): void => {
  mainWindow = value;
};

export const getMainWindow = (): BrowserWindow | null => mainWindow;

export const setIsQuitting = (value: boolean): void => {
  isQuitting = value;
};

export const getIsQuitting = (): boolean => isQuitting;

export const setClientIdentity = (value: ClientIdentity | null): void => {
  clientIdentity = value;
};

export const getClientIdentity = (): ClientIdentity | null => clientIdentity;
