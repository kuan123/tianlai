// 意图管理域 IPC：intent:list/get/save/delete + 语料 listCorpus/addCorpus/removeCorpus（store CRUD）。
// store 经 appContext 取用。
import { ipcMain } from 'electron';
import { getStore } from '../appContext';

export const registerIntentIpc = (): void => {
  // Intent management
  ipcMain.handle('intent:list', async () => {
    try {
      const intents = getStore().listIntents();
      return { success: true, intents };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list intents',
      };
    }
  });

  ipcMain.handle('intent:get', async (_event, id: string) => {
    try {
      const intent = getStore().getIntent(id);
      return { success: true, intent };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get intent',
      };
    }
  });

  ipcMain.handle('intent:save', async (_event, options: {
    id: string;
    name: string;
    description: string;
    actionId: string;
    isPreset: boolean;
    response?: string;
  }) => {
    try {
      getStore().saveIntent(options.id, options.name, options.description, options.actionId, options.isPreset, options.response);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save intent',
      };
    }
  });

  ipcMain.handle('intent:delete', async (_event, id: string) => {
    try {
      getStore().deleteIntent(id);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete intent',
      };
    }
  });

  ipcMain.handle('intent:listCorpus', async (_event, intentId: string) => {
    try {
      const corpusList = getStore().listIntentCorpus(intentId);
      return { success: true, corpusList };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list corpus',
      };
    }
  });

  ipcMain.handle('intent:addCorpus', async (_event, options: {
    intentId: string;
    corpusId: string;
    text: string;
  }) => {
    try {
      getStore().addIntentCorpus(options.intentId, options.corpusId, options.text);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add corpus',
      };
    }
  });

  ipcMain.handle('intent:removeCorpus', async (_event, options: {
    intentId: string;
    corpusId: string;
  }) => {
    try {
      getStore().removeIntentCorpus(options.intentId, options.corpusId);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to remove corpus',
      };
    }
  });
};
