// 渲染层角色（Persona）缓存单例：主进程 persona 域的只读镜像。
// persona:changed 广播到达时刷新缓存，并联动：
//   1) configService.reload()——主进程镜像写入的全局配置拉新（修「主进程写、渲染层旧缓存」）
//   2) ttsService.setVoice(appliedVoiceId, appliedVoiceEngine)——音色/引擎热更（下一轮播报即用新音色）
// 变更操作（create/update/delete/setActive）由 UI 直接走 window.electron.persona（透传 error 展示），
// 缓存更新统一经广播回流的 applyPayload 单一路径。
import { configService } from './config';
import { ttsService } from './ttsService';
import type { Persona, PersonaChangedPayload } from '../../main/types/persona';

type PersonaListener = (data: PersonaChangedPayload) => void;

class PersonaService {
  private personas: Persona[] = [];
  private activePersonaId: string | null = null;
  private listeners = new Set<PersonaListener>();
  private initialized = false;

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    window.electron.persona.onChanged((data) => this.applyPayload(data));
    await this.refresh();
  }

  /** 从主进程拉全量快照（activePersonaId 随 getAll 返回） */
  async refresh(): Promise<void> {
    try {
      const r = await window.electron.persona.getAll();
      if (r.success) {
        this.personas = r.personas ?? [];
        this.activePersonaId = r.activePersonaId ?? null;
      }
    } catch (error) {
      console.error('[PersonaService] refresh failed:', error);
    }
  }

  /** 广播到达：更新缓存 + 拉新全局配置 + TTS 热更 + 通知订阅者 */
  private applyPayload(data: PersonaChangedPayload): void {
    this.personas = data.personas ?? [];
    this.activePersonaId = data.activePersonaId ?? null;
    void configService.reload();
    if (data.appliedVoiceId) {
      ttsService.setVoice(data.appliedVoiceId, data.appliedVoiceEngine);
    }
    this.listeners.forEach((cb) => cb(data));
  }

  getPersonas(): Persona[] {
    return this.personas;
  }

  getActive(): Persona | null {
    return this.personas.find((p) => p.id === this.activePersonaId) ?? null;
  }

  getActivePersonaId(): string | null {
    return this.activePersonaId;
  }

  subscribe(listener: PersonaListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export const personaService = new PersonaService();
