import { app, ipcMain } from 'electron';
import path from 'path';
import fs from 'fs';
import {
  normalizeAsrModel,
  resolveAsrDir,
  findAsrModelFiles,
} from './libs/asrModelService';

// 本地 sherpa-onnx 流式 ASR 离线引擎。
// 模型清单由 asrModelService 动态注册表提供（内置 public/models/asr + 用户
// userData/asr，asr.json 元数据），本服务只负责按所选 id 懒加载识别器。
// 热词增强：仅 transducer 模型支持，开启后 decodingMethod 自动切换为 modified_beam_search；
// 词表外的字词由 sherpa 自动跳过（仅告警不报错），中文热词效果最佳（modelingUnit=cjkchar）。
// 按所选模型懒加载：未选择不加载；切换模型时丢弃旧识别器释放内存，选中新模型后预热。
// 原生模块加载模型耗时数秒，识别器在主进程常驻复用，会话期间仅创建轻量 stream。

export class SherpaAsrService {
  private recognizer: any = null;
  private initPromise: Promise<any> | null = null;
  private stream: any = null;
  // 当前识别器（含加载中）对应的模型 id；空串 = 未选择任何本地模型
  private modelKey: string = '';
  // 串行队列：start/feed/end 严格按序执行（渲染进程已按序 invoke，此处兜底防交错）
  private queue: Promise<unknown> = Promise.resolve();
  private _getStore: (() => any) | null = null;

  init(getStore?: () => any): void {
    this._getStore = getStore || null;
    this.registerIpcHandlers();
    // 已配置本地引擎时启动即预热。
    // 原生模型加载为同步阻塞（实测 5s+），ready-to-show 后立即执行会卡住主进程
    // 事件循环，渲染进程 configService.init（store:get IPC，5s 超时）得不到响应，
    // 导致"初始化应用程序失败"。延迟到渲染进程初始化窗口之后再预热（与主进程
    // t+2s 的 cowork 环境预热错峰）；期间用户触发识别时 sherpaAsr:start 会按需
    // 加载（ensureRecognizer 与预热共享 initPromise 去重，不会重复加载）。
    if (this.selectModel(this._getStore()?.get('app_config')?.voiceInput?.asrModel)) {
      // 延迟预热错峰（avatar+5s / TTS+20s / ASR+30s / 声纹+45s），避免启动内存峰值
      setTimeout(() => this.warmup(), 30_000);
    }
  }

  /** 后台预热：加载模型创建识别器；失败仅记日志（首次使用时按需重试） */
  warmup(): void {
    this.ensureRecognizer().catch(e => console.error('[SherpaASR] warmup failed:', e?.message || e));
  }

  /**
   * 设置目标本地模型。模型变化（含清空）时丢弃已加载识别器释放内存，
   * 之后由 warmup/首次使用按需加载。返回是否选定了模型（id 非空；
   * 目录缺失/文件不全在加载时由注册表口径报错）。
   */
  selectModel(asrModel: unknown): boolean {
    const key = normalizeAsrModel(asrModel);
    const selected = key !== '';
    if (selected && key === this.modelKey) return true; // 已是该模型：保持复用
    this.recognizer = null;
    this.initPromise = null;
    this.stream = null;
    this.modelKey = selected ? key : '';
    return selected;
  }

  /**
   * 热词等影响识别器构造的配置变更后重建识别器（模型不变，仅按新配置重新加载）。
   * 未选择本地模型时无需重建（下次选择时自然按新热词构造）。
   */
  reload(): void {
    if (!this.modelKey) return;
    this.recognizer = null;
    this.initPromise = null;
    this.stream = null;
    this.warmup();
  }

  /** 读取并规范化热词配置：按行拆分、去空白、去重 */
  private readHotwords(): string[] {
    const raw = this._getStore()?.get('app_config')?.voiceInput?.hotwords;
    if (typeof raw !== 'string' || !raw.trim()) return [];
    const seen = new Set<string>();
    for (const line of raw.split(/\r?\n/)) {
      const w = line.trim();
      if (w) seen.add(w);
    }
    return [...seen];
  }

  /** 热词写入 userData 下的文件（sherpa 只接受热词文件路径，每行一个词） */
  private writeHotwordsFile(words: string[]): string {
    const file = path.join(app.getPath('userData'), 'hotwords.txt');
    fs.writeFileSync(file, words.join('\n'), 'utf8');
    return file;
  }

  private async ensureRecognizer(): Promise<any> {
    if (this.recognizer) return this.recognizer;
    if (!this.modelKey) throw new Error('本地 ASR 模型未选择');
    if (!this.initPromise) {
      const key = this.modelKey;
      this.initPromise = (async () => {
        // 目录由动态注册表解析（内置 extraResources / 用户 userData/asr 同一口径）
        const dir = resolveAsrDir(key);
        if (!dir) throw new Error(`模型未注册或目录缺失: ${key}`);
        const files = findAsrModelFiles(dir);
        if (!files) throw new Error(`模型文件不完整（缺少 onnx/tokens.txt）: ${dir}`);
        const t0 = Date.now();
        const sherpa = require('sherpa-onnx-node');
        const modelConfig: Record<string, unknown> = {
          tokens: files.tokens,
          numThreads: 2,
          provider: 'cpu',
          debug: false,
        };
        if (files.layout === 'ctc') {
          modelConfig.zipformer2Ctc = { model: files.model };
        } else {
          modelConfig.transducer = { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner };
        }
        // 热词：仅 transducer 模型支持；开启后解码切换为 modified_beam_search（热词加权的前提）
        const hotwords = files.layout === 'transducer' ? this.readHotwords() : [];
        const useHotwords = hotwords.length > 0;
        if (useHotwords) modelConfig.modelingUnit = 'cjkchar'; // 中文按字建模，与两个 transducer 模型的词表匹配
        const recognizer = new sherpa.OnlineRecognizer({
          featConfig: { sampleRate: 16000, featureDim: 80 },
          modelConfig,
          decodingMethod: useHotwords ? 'modified_beam_search' : 'greedy_search',
          ...(useHotwords ? { hotwordsFile: this.writeHotwordsFile(hotwords), hotwordsScore: 1.5 } : {}),
        });
        if (this.modelKey !== key) throw new Error('模型已切换，本次加载作废'); // 加载期间切换了模型：丢弃
        console.log(`[SherpaASR] recognizer ready in ${Date.now() - t0}ms (${files.layout}: ${key}${useHotwords ? ` +${hotwords.length}热词(beam)` : ''})`);
        this.recognizer = recognizer;
        return recognizer;
      })().catch(e => { this.initPromise = null; throw e; });
    }
    return this.initPromise;
  }

  private enqueue<T>(fn: () => T | Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch((): undefined => undefined);
    return p;
  }

  /** int16 PCM → float32 送入流式识别并解码，返回当前累积文本 */
  private decodeChunk(recognizer: any, stream: any, int16: Int16Array): string {
    const samples = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) samples[i] = int16[i] / 32768;
    stream.acceptWaveform({ samples, sampleRate: 16000 });
    while (recognizer.isReady(stream)) recognizer.decode(stream);
    return recognizer.getResult(stream)?.text || '';
  }

  private registerIpcHandlers(): void {
    // 开始一次识别会话（按当前配置选定模型、创建 stream；识别器未就绪时按需加载模型）
    // model 显式指定时优先（会议转写固定本地模型），否则跟随用户 ASR 配置
    ipcMain.handle('sherpaAsr:start', (_e, model?: string) => this.enqueue(async () => {
      this.selectModel(model || this._getStore()?.get('app_config')?.voiceInput?.asrModel); // 与设置保持同步（相同模型为 no-op）
      const recognizer = await this.ensureRecognizer();
      this.stream = recognizer.createStream();
      return { success: true };
    }));
    // 送入一片 int16 PCM，返回当前累积识别文本（partial）
    ipcMain.handle('sherpaAsr:feed', (_e, ab: ArrayBuffer) => this.enqueue(() => {
      if (!this.recognizer || !this.stream) return { partial: '' };
      return { partial: this.decodeChunk(this.recognizer, this.stream, new Int16Array(ab)) };
    }));
    // 结束会话：收尾解码，返回最终整段文本
    ipcMain.handle('sherpaAsr:end', () => this.enqueue(() => {
      if (!this.recognizer || !this.stream) return { text: '' };
      const stream = this.stream;
      this.stream = null;
      stream.inputFinished();
      while (this.recognizer.isReady(stream)) this.recognizer.decode(stream);
      return { text: this.recognizer.getResult(stream)?.text || '' };
    }));
    // 强制丢弃当前会话流（abort 兜底），不做收尾解码
    ipcMain.handle('sherpaAsr:stop', () => this.enqueue(() => { this.stream = null; return { success: true }; }));
    // 预加载当前所选本地模型并等待完成（设置界面加载反馈用；与 warmup 共享加载去重）
    ipcMain.handle('sherpaAsr:preload', async () => {
      this.selectModel(this._getStore()?.get('app_config')?.voiceInput?.asrModel);
      if (!this.modelKey) return { local: false, ready: true };
      try {
        await this.ensureRecognizer();
        return { local: true, ready: true, model: this.modelKey };
      } catch (e: any) {
        return { local: true, ready: false, model: this.modelKey, error: e?.message || String(e) };
      }
    });
  }
}

export const sherpaAsrService = new SherpaAsrService();
