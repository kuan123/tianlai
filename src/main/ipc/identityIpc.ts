// 身份/登录门域 IPC：identity:get/setUsername + login 状态/同意/拒绝/登出。
// store/clientIdentity 经 appContext 取用（保留"未初始化"判空语义）。
import os from 'os';
import { ipcMain, app } from 'electron';
import { getStoreOrNull, getClientIdentity, setClientIdentity } from '../appContext';
import {
  updateClientUsername,
  getLoginConsent,
  saveLoginConsent,
  clearLoginConsent,
  getOsUserFullName,
  parseFullName,
} from '../libs/clientIdentity';
import { getChannel, getBuildTime } from '../libs/buildEnv';

export const registerIdentityIpc = (): void => {
  // R3：客户端身份（仅暴露非敏感字段，不回传 machineId）+ 构建信息（channel/buildTime/apiBase）
  ipcMain.handle('identity:get', () => {
    const clientIdentity = getClientIdentity();
    return {
      clientId: clientIdentity?.clientId ?? '',
      usernameSource: clientIdentity?.usernameSource ?? 'anonymous',
      username: clientIdentity?.username ?? '',
      channel: getChannel(),
      buildTime: getBuildTime(),
      // 联调覆盖：主进程 env 对渲染层不可见，经此通道下发（生产为空串）
      apiBase: process.env.TIANLAI_API_BASE || '',
    };
  });

  // ===== 登录门（首次使用确认 + 版本更新后重新确认） =====
  // 打开程序检测登录态；无记录或版本已变 → 渲染层展示登录门；
  // 同意（确认/填写用户名）→ 持久化 → 放行；不同意 → 退出程序。
  ipcMain.handle('login:getStatus', () => {
    const store = getStoreOrNull();
    const clientIdentity = getClientIdentity();
    if (!store) {
      return {
        needLogin: false, username: null,
        userFullName: null, chineseName: null, displayName: null,
        suggestedUsername: '',
      };
    }
    const consent = getLoginConsent(store);
    return {
      needLogin: consent === null,
      // 英文名（归集用；关于页展示）
      username: consent?.username ?? null,
      // 全名三字段（关于页/侧边栏展示）
      userFullName: consent?.userFullName ?? null,
      chineseName: consent?.chineseName ?? null,
      // 展示名：全名（如 "zhangsan(张三)"）优先，缺省回退英文名（侧边栏用）
      displayName: consent?.userFullName || consent?.username || null,
      // 预填用户名：同意时可一键确认系统用户名，或手动修改
      suggestedUsername: consent?.username ?? clientIdentity?.username ?? '',
    };
  });

  ipcMain.handle('login:agree', async (_event, username: string) => {
    const store = getStoreOrNull();
    let clientIdentity = getClientIdentity();
    if (!store || !clientIdentity) {
      return { success: false, error: 'Identity not initialized' };
    }
    try {
      const finalUsername = (username || '').trim() || clientIdentity.username;
      // 更新身份用户名（clientId 不变）
      clientIdentity = updateClientUsername(store, clientIdentity, finalUsername);
      setClientIdentity(clientIdentity);
      // 登录补全名：OS 域账户 FullName（仅当确认名就是系统用户名——手改过则不对应，跳过）
      let osUser = '';
      try {
        osUser = (os.userInfo().username || '').trim();
      } catch { /* 取不到则跳过全名 */ }
      const wantOsFullName = !!osUser && osUser.toLowerCase() === finalUsername.toLowerCase();
      const osFullName = wantOsFullName ? await getOsUserFullName(osUser) : '';
      const chineseName = osFullName ? parseFullName(osFullName).chinese : '';
      saveLoginConsent(store, finalUsername, {
        ...(osFullName ? { userFullName: osFullName } : {}),
        ...(chineseName ? { chineseName } : {}),
      });
      return { success: true, data: { username: finalUsername } };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to agree' };
    }
  });

  ipcMain.handle('login:decline', () => {
    console.info('[Main] User declined login, quitting app');
    app.quit();
    return { success: true };
  });

  // 退出登录：清除登录态，渲染层随即回到登录门
  ipcMain.handle('login:logout', () => {
    const store = getStoreOrNull();
    if (!store) {
      return { success: false, error: 'Store not initialized' };
    }
    try {
      clearLoginConsent(store);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to logout' };
    }
  });

  // 用户手动修改用户名（关于页）。clientId 不变，更新持久化。
  ipcMain.handle('identity:setUsername', async (_event, username: string) => {
    const store = getStoreOrNull();
    let clientIdentity = getClientIdentity();
    if (!clientIdentity || !store) {
      return { success: false, error: 'Identity not initialized' };
    }
    try {
      clientIdentity = updateClientUsername(store, clientIdentity, String(username ?? ''));
      setClientIdentity(clientIdentity);
      return {
        success: true,
        data: {
          clientId: clientIdentity.clientId,
          usernameSource: clientIdentity.usernameSource,
          username: clientIdentity.username,
        },
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to update username' };
    }
  });
};
