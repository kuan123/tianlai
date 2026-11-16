// logs — 导出日志共用 helper（头像菜单与关于页一致行为）：打包 zip → 文件管理器定位，
// 组装成功/部分缺失/失败文案；canceled 表示用户在保存对话框取消（无需提示）。
import { i18nService } from './i18n';

export interface LogExportOutcome {
  ok: boolean;
  canceled: boolean;
  message: string;
}

export const exportLogsAndReveal = async (): Promise<LogExportOutcome> => {
  try {
    const result = await window.electron.log.exportZip();
    if (!result.success) {
      return { ok: false, canceled: false, message: result.error || i18nService.t('aboutExportLogsFailed') };
    }
    if (result.canceled) {
      return { ok: true, canceled: true, message: '' };
    }
    if (result.path) {
      await window.electron.shell.showItemInFolder(result.path);
    }
    const missing = result.missingEntries ?? [];
    return {
      ok: true,
      canceled: false,
      message: missing.length > 0
        ? `${i18nService.t('aboutExportLogsPartial')}: ${missing.join(', ')}`
        : i18nService.t('aboutExportLogsSuccess'),
    };
  } catch (err) {
    return { ok: false, canceled: false, message: err instanceof Error ? err.message : i18nService.t('aboutExportLogsFailed') };
  }
};
