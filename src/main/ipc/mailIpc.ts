// 邮箱域 IPC（一期）：MailView 三栏客户端的数据面。
// 状态/目录/列表/详情/标记已读/附件/关注目录/手动同步，全部走 mailService → mail-bridge。
// 二期追加归档三通道（mailArchive，事项挂载）；新邮件播报回传（mailAnnouncer，虚拟人）。
import { ipcMain } from 'electron';
import { mailService } from '../libs/mailService';
import { announceMail } from '../libs/mailAnnouncer';
import { archiveMessages, detachMessage, getArchiveIndex, type MailArchiveInput } from '../libs/mailArchive';

const fail = (error: unknown) => ({
  success: false,
  error: error instanceof Error ? error.message : String(error),
});

export const registerMailIpc = (): void => {
  ipcMain.handle('mail:getState', () => {
    try {
      // 顺带布防 IDLE 新邮件监听（幂等）：MailView 挂载/关设置抽屉都会刷 state，
      // 恰是「运行中才配置好邮箱」后的两个必经时刻，补上启动时未配置的缺口
      mailService.maybeStartIdleWatch();
      return { success: true, state: mailService.getState() };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('mail:getCachedFolders', () => {
    try {
      return { success: true, folders: mailService.getCachedFolders() };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('mail:listFolders', async () => {
    try {
      return { success: true, folders: await mailService.listFolders() };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('mail:getCachedMessages', (_event, folder: string) => {
    try {
      return { success: true, messages: mailService.getCachedMessages(folder ?? 'INBOX') };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('mail:listMessages', async (_event, folder: string, limit?: number) => {
    try {
      return { success: true, result: await mailService.listMessages(folder ?? 'INBOX', limit) };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('mail:getMessage', async (_event, folder: string, uid: number) => {
    try {
      return { success: true, message: await mailService.getMessage(folder ?? 'INBOX', Number(uid)) };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('mail:markSeen', async (_event, folder: string, uids: number[]) => {
    try {
      await mailService.markSeen(folder ?? 'INBOX', Array.isArray(uids) ? uids.map(Number) : []);
      return { success: true };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('mail:getAttachment', async (_event, folder: string, uid: number, filename: string) => {
    try {
      return { success: true, attachment: await mailService.getAttachment(folder ?? 'INBOX', Number(uid), String(filename ?? '')) };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('mail:setWatchedFolders', (_event, folders: string[]) => {
    try {
      return { success: true, watchedFolders: mailService.setWatchedFolders(Array.isArray(folders) ? folders : []) };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('mail:sync', async () => {
    try {
      return { success: true, ...(await mailService.sync()) };
    } catch (error) {
      return fail(error);
    }
  });

  // ==================== 归档（二期）：邮件 × 事项 ====================

  // 归档/改挂（单封或「一并归档这串」批量；快照由渲染层携带）
  ipcMain.handle('mail:archive', (_event, messages: MailArchiveInput[], matterId: string) => {
    try {
      const count = archiveMessages(Array.isArray(messages) ? messages : [], String(matterId ?? ''));
      return { success: true, count };
    } catch (error) {
      return fail(error);
    }
  });

  // 摘除（保留行防线程继承回挂）
  ipcMain.handle('mail:detach', (_event, folder: string, uid: number) => {
    try {
      return { success: detachMessage(String(folder ?? ''), Number(uid)) };
    } catch (error) {
      return fail(error);
    }
  });

  // 归档索引全量（徽标 / 同线程未归档清单 / 改挂回显）
  ipcMain.handle('mail:getArchiveIndex', () => {
    try {
      return { success: true, entries: getArchiveIndex() };
    } catch (error) {
      return fail(error);
    }
  });

  // ==================== 定时批量提炼（§4.3，默认关） ====================

  // 设置：开关 + 时刻（默认 21:00）
  ipcMain.handle('mail:setAutoExtract', (_event, enabled: boolean, hour: number) => {
    try {
      return { success: true, ...mailService.setAutoExtract(Boolean(enabled), Number(hour)) };
    } catch (error) {
      return fail(error);
    }
  });

  // 渲染层提炼结果回报（成功目标日标记 + 失败冷却）
  ipcMain.handle('mail:reportExtract', (_event, days: string[], ok: boolean) => {
    try {
      mailService.reportExtract(Array.isArray(days) ? days : [], Boolean(ok));
      return { success: true };
    } catch (error) {
      return fail(error);
    }
  });

  // ==================== 新邮件播报（三期前移）：虚拟人 ====================

  // 渲染层摘要完成后回传播报文本 → 虚拟人（样式同待办提醒；无卡归属 → 全局气泡播完自动清屏）
  ipcMain.handle('mail:announce', (_event, text: string) => {
    try {
      announceMail(String(text ?? ''));
      return { success: true };
    } catch (error) {
      return fail(error);
    }
  });
};
