import { ipcMain } from 'electron';
import path from 'path';
import { Worker } from 'worker_threads';
import { findPiperVoice, getBuiltinPiperRoot } from './libs/piperVoiceService';
import { DEFAULT_PIPER_VOICE } from './libs/voiceRegistry';

// 本地 sherpa-onnx 离线 TTS（Piper 音色，主进程常驻）
//
// 音色目录由 piperVoiceService 动态注册表提供（内置 public/models/tts +
// 用户 userData/tts，voice.json 元数据），本服务解析 voiceId → 目录绝对路径后下发
// worker（worker 不持静态目录映射）。合成引擎跑在 worker 线程（见 sherpaTtsWorker.ts），
// 本服务负责 IPC 暴露与请求-响应关联。
// 文本规整（数字/日期/电话号码）由 sherpa 原生 ruleFsts 完成，顺序 phone->date->number。

interface Pending {
  resolve: (value: any) => void;
  reject: (reason: any) => void;
}

export class SherpaTtsService {
  private worker: Worker | null = null;
  private workerStarting: Promise<Worker> | null = null;
  private reqSeq = 0;
  private pending = new Map<number, Pending>();
  // 流式合成会话：reqId → 发起窗（句级 chunk 即时转发；result/error 为流终点）
  private streamSessions = new Map<number, Electron.WebContents>();

  init(): void {
    ipcMain.handle('sherpaTts:synthesize', (_e, opts: { text: string; voiceId: string; speed?: number }) =>
      this.request('generate', opts)
    );
    // worker 成功时回 {type:'ready'}（无 success 字段），不能原样透传给渲染层
    // （其按 {success,error} 判定），在此映射并兜出真实失败原因
    ipcMain.handle('sherpaTts:preload', async (_e, voiceId: string) => {
      try {
        await this.request('ensure', { voiceId });
        return { success: true };
      } catch (e: any) {
        return { success: false, error: e?.message || String(e) };
      }
    });
    // 流式合成：invoke 立即回 reqId，worker 逐句出的 chunk / 最终全量 result /
    // error 经事件推回发起窗；中途取消经 sherpaTts:streamCancel（worker 在
    // onProgress 返回 0 提前返回，不再空转合成）
    ipcMain.handle('sherpaTts:synthesizeStream', async (e, opts: { text: string; voiceId: string; speed?: number }) => {
      try {
        const voiceId = opts.voiceId || DEFAULT_PIPER_VOICE;
        const entry = findPiperVoice(voiceId);
        if (!entry) return { reqId: null, error: `未知 Piper 音色: ${voiceId}` };
        const worker = await this.ensureWorker();
        const reqId = ++this.reqSeq;
        this.streamSessions.set(reqId, e.sender);
        worker.postMessage({
          type: 'generateStream',
          reqId,
          voiceId,
          dir: entry.dir,
          fstRoot: getBuiltinPiperRoot(),
          text: opts.text ?? '',
          speed: opts.speed ?? 1.0,
        });
        return { reqId };
      } catch (e: any) {
        return { reqId: null, error: e?.message || String(e) };
      }
    });
    ipcMain.on('sherpaTts:streamCancel', (_e, reqId: number) => {
      this.worker?.postMessage({ type: 'cancelStream', reqId });
    });
  }

  dispose(): void {
    // 终止 worker（放弃可能仍在进行的合成），清空挂起请求
    this.pending.forEach((p) => p.reject(new Error('TTS 服务已关闭')));
    this.pending.clear();
    this.failAllStreams('TTS 服务已关闭');
    if (this.worker) {
      void this.worker.terminate();
      this.worker = null;
      this.workerStarting = null;
    }
  }

  /** worker 崩溃/退出时终结所有流式会话（渲染层等不到流终点会挂起） */
  private failAllStreams(reason: string): void {
    for (const [reqId, sender] of this.streamSessions) {
      if (!sender.isDestroyed()) sender.send('sherpaTts:streamError', { reqId, error: reason });
    }
    this.streamSessions.clear();
  }

  private ensureWorker(): Promise<Worker> {
    if (this.worker) return Promise.resolve(this.worker);
    if (this.workerStarting) return this.workerStarting;
    this.workerStarting = new Promise<Worker>((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, 'sherpaTtsWorker.js'));
      worker.unref(); // 不阻止进程退出
      worker.on('message', (msg: any) => {
        if (msg?.type === 'ready' || msg?.type === 'result') {
          this.pending.get(msg.reqId)?.resolve(msg);
        } else if (msg?.type === 'error') {
          this.pending.get(msg.reqId)?.reject(new Error(msg.error));
        }
        if (msg?.reqId !== undefined) this.pending.delete(msg.reqId);
        // 流式会话：chunk 即时转发；result/error 为流终点（转发后拆会话）
        const session = msg?.reqId !== undefined ? this.streamSessions.get(msg.reqId) : undefined;
        if (session && !session.isDestroyed()) {
          if (msg?.type === 'chunk') session.send('sherpaTts:streamChunk', msg);
          else if (msg?.type === 'result') session.send('sherpaTts:streamResult', msg);
          else if (msg?.type === 'error') session.send('sherpaTts:streamError', msg);
        }
        if (session && (msg?.type === 'result' || msg?.type === 'error')) {
          this.streamSessions.delete(msg.reqId);
        }
      });
      worker.on('error', (err) => {
        this.pending.forEach((p) => p.reject(err));
        this.pending.clear();
        this.failAllStreams('TTS worker 崩溃');
        this.worker = null;
        this.workerStarting = null;
        reject(err);
      });
      worker.on('exit', (code) => {
        if (code !== 0 && this.worker) {
          this.pending.forEach((p) => p.reject(new Error(`TTS worker 异常退出 (code=${code})`)));
          this.pending.clear();
          this.failAllStreams(`TTS worker 异常退出 (code=${code})`);
        }
        this.worker = null;
        this.workerStarting = null;
      });
      this.worker = worker;
      resolve(worker);
    });
    return this.workerStarting;
  }

  /** 发送请求到 worker 并等待响应；voiceId 经注册表解析为目录绝对路径后下发 */
  private async request(
    type: 'ensure' | 'generate',
    opts: { text?: string; voiceId: string; speed?: number }
  ): Promise<any> {
    const voiceId = opts.voiceId || DEFAULT_PIPER_VOICE;
    const entry = findPiperVoice(voiceId);
    if (!entry) return Promise.reject(new Error(`未知 Piper 音色: ${voiceId}`));
    const worker = await this.ensureWorker();
    const reqId = ++this.reqSeq;
    return new Promise<any>((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
      worker.postMessage(
        type === 'generate'
          ? { type, reqId, voiceId, dir: entry.dir, fstRoot: getBuiltinPiperRoot(), text: opts.text ?? '', speed: opts.speed ?? 1.0 }
          : { type, reqId, voiceId, dir: entry.dir, fstRoot: getBuiltinPiperRoot() }
      );
    });
  }
}

export const sherpaTtsService = new SherpaTtsService();
