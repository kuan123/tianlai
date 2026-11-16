// 自定义音色管理域 IPC：customVoice:list/save/delete（store CRUD）。
// store 经 appContext 取用。
import { ipcMain } from 'electron';
import { getStore } from '../appContext';

export const registerCustomVoiceIpc = (): void => {
  // Custom voice management
  ipcMain.handle('customVoice:list', async () => {
    try {
      const voices = getStore().listCustomVoices();
      return { success: true, voices };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list custom voices',
      };
    }
  });

  ipcMain.handle('customVoice:save', async (_event, options: {
    voiceId: string;
    name: string;
    description: string;
    gender?: 'male' | 'female' | 'child';
    engine?: string;
  }) => {
    try {
      getStore().saveCustomVoice(options.voiceId, options.name, options.description, options.gender, options.engine);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save custom voice',
      };
    }
  });

  // 引擎分域删除：音色 id 按引擎唯一（同 id 跨引擎并存），按 (voiceId, engine) 删
  ipcMain.handle('customVoice:delete', async (_event, voiceId: string, engine: string) => {
    try {
      getStore().deleteCustomVoice(voiceId, engine ?? 'piper');
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete custom voice',
      };
    }
  });
};
