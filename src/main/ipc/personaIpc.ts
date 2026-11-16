// 角色管理域 IPC：persona:getAll/getActive/create/update/delete/setActive（委托 personaService）。
import { ipcMain } from 'electron';
import * as personaService from '../personaService';
import type { Persona } from '../types/persona';
import type { TtsEngineKind } from '../libs/voiceRegistry';

const messageOf = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message : fallback;

export const registerPersonaIpc = (): void => {
  ipcMain.handle('persona:getAll', () => {
    try {
      const cfg = personaService.getPersonaConfig();
      return { success: true, personas: cfg?.personas ?? [], activePersonaId: cfg?.activePersonaId ?? null };
    } catch (error) {
      return { success: false, error: messageOf(error, 'Failed to get personas') };
    }
  });

  ipcMain.handle('persona:getActive', () => {
    try {
      return { success: true, persona: personaService.getActivePersona() };
    } catch (error) {
      return { success: false, error: messageOf(error, 'Failed to get active persona') };
    }
  });

  ipcMain.handle(
    'persona:create',
    (
      _event,
      options: {
        name: string;
        vrmModelPath?: string | null;
        rendererId?: 'vrm' | 'pet';
        petId?: string | null;
        voiceId?: string;
        ttsEngine?: TtsEngineKind;
        systemPrompt?: string;
      },
    ) => {
      try {
        const persona = personaService.createPersona(options);
        return { success: true, persona };
      } catch (error) {
        return { success: false, error: messageOf(error, 'Failed to create persona') };
      }
    },
  );

  ipcMain.handle(
    'persona:update',
    (
      _event,
      id: string,
      patch: {
        name?: string;
        vrmModelPath?: string | null;
        rendererId?: 'vrm' | 'pet';
        petId?: string | null;
        voiceId?: string;
        ttsEngine?: TtsEngineKind;
        systemPrompt?: string;
      },
    ) => {
      try {
        const persona = personaService.updatePersona(id, patch);
        if (!persona) return { success: false, error: '角色不存在' };
        return { success: true, persona };
      } catch (error) {
        return { success: false, error: messageOf(error, 'Failed to update persona') };
      }
    },
  );

  ipcMain.handle('persona:delete', (_event, id: string) => {
    try {
      personaService.deletePersona(id);
      return { success: true };
    } catch (error) {
      return { success: false, error: messageOf(error, 'Failed to delete persona') };
    }
  });

  ipcMain.handle('persona:setActive', (_event, id: string) => {
    try {
      const persona: Persona = personaService.setActivePersona(id);
      return { success: true, persona };
    } catch (error) {
      return { success: false, error: messageOf(error, 'Failed to set active persona') };
    }
  });
};
