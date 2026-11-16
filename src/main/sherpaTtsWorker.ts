// sherpa-onnx 离线 TTS worker 线程
//
// OfflineTts.generate 是同步 CPU 密集调用（中文短句 ~1s），直接跑在主进程会
// 阻塞事件循环（所有窗口 IPC 卡顿），因此放到 worker_threads 中执行。
// 模型实例按音色目录缓存在 worker 内（LRU 上限 2 个，每个 ~63MB），切换音色时
// 复用或按需加载。音色目录由主进程注册表解析（内置 + userData/tts），本线程
// 只收 dir 绝对路径，不持目录映射。

import { parentPort } from 'worker_threads';
import fs from 'fs';
import path from 'path';

interface EnsureMsg {
  type: 'ensure';
  reqId: number;
  voiceId: string;
  /** 音色目录绝对路径（主进程注册表解析后下发，worker 不持目录映射） */
  dir: string;
  /** 内置音色根目录（用户音色缺 FST 时跨目录借用） */
  fstRoot: string;
}

interface GenerateMsg {
  type: 'generate';
  reqId: number;
  voiceId: string;
  dir: string;
  fstRoot: string;
  text: string;
  speed: number;
}

interface GenerateStreamMsg {
  type: 'generateStream';
  reqId: number;
  voiceId: string;
  dir: string;
  fstRoot: string;
  text: string;
  speed: number;
}

interface CancelStreamMsg {
  type: 'cancelStream';
  reqId: number;
}

type InMsg = EnsureMsg | GenerateMsg | GenerateStreamMsg | CancelStreamMsg;

// generateStream 中途取消的请求（onProgress 返回 0 让 generateAsync 提前返回）
const cancelRequested = new Set<number>();

const MAX_LOADED = 2;
const loaded = new Map<string, any>(); // dir -> OfflineTts（插入序即 LRU 序）

function post(msg: unknown): void {
  parentPort?.postMessage(msg);
}

/**
 * 构建 OfflineTts 配置。关键点（与 resources 采样脚本验证结论一致）：
 * - ruleFsts 是顶层配置项，放进 model.vits 会被静默忽略；
 * - 顺序必须 phone -> date -> number（number 会把裸手机号按数值读）；
 * - lexicon 前端（拼音音色）：model+lexicon+tokens；espeak 前端（huayan）：model+tokens+dataDir；
 * - FST 规整与前端无关，espeak 音色共享 lexicon 音色目录下的 fst 文件。
 */
function buildConfig(dir: string, fstRoot: string): { config: Record<string, unknown> } | { error: string } {
  const entries = fs.readdirSync(dir);
  const onnx = entries.find((f) => f.endsWith('.onnx'));
  if (!onnx) return { error: `模型文件缺失（*.onnx）: ${dir}` };
  const tokens = path.join(dir, 'tokens.txt');
  if (!fs.existsSync(tokens)) return { error: `tokens.txt 缺失: ${dir}` };

  const vits: Record<string, unknown> = {
    model: path.join(dir, onnx),
    tokens,
  };
  if (entries.includes('lexicon.txt')) {
    vits.lexicon = path.join(dir, 'lexicon.txt');
  } else {
    const dataDir = path.join(dir, 'espeak-ng-data');
    if (!fs.existsSync(dataDir)) return { error: `lexicon.txt / espeak-ng-data 均缺失: ${dir}` };
    vits.dataDir = dataDir;
  }

  const config: Record<string, unknown> = {
    model: { vits, numThreads: 2, provider: 'cpu', debug: false },
    maxNumSentences: 1,
  };
  // FST 共享：本目录没有就先借同根目录的其他音色，再借内置根（用户音色场景）
  const fstOwner = findFstDir(dir, fstRoot);
  if (fstOwner) {
    config.ruleFsts = ['phone.fst', 'date.fst', 'number.fst']
      .filter((f) => fs.existsSync(path.join(fstOwner, f)))
      .map((f) => path.join(fstOwner, f))
      .join(',');
  }
  return { config };
}

function findFstDir(dir: string, fstRoot: string): string | null {
  if (fs.existsSync(path.join(dir, 'phone.fst'))) return dir;
  // 同根目录的兄弟音色（builtin 根或 userData/tts 根）
  const root = path.dirname(dir);
  try {
    for (const name of fs.readdirSync(root)) {
      const cand = path.join(root, name);
      if (fs.existsSync(path.join(cand, 'phone.fst'))) return cand;
    }
  } catch { /* ignore */ }
  // 内置根兜底（用户音色目录通常不带 FST）
  if (root !== fstRoot) {
    try {
      for (const name of fs.readdirSync(fstRoot)) {
        const cand = path.join(fstRoot, name);
        if (fs.existsSync(path.join(cand, 'phone.fst'))) return cand;
      }
    } catch { /* ignore */ }
  }
  return null;
}

function ensureTts(dir: string, fstRoot: string): any {
  const cached = loaded.get(dir);
  if (cached) {
    loaded.delete(dir);
    loaded.set(dir, cached); // LRU 提升
    return cached;
  }
  const sherpa = require('sherpa-onnx-node');
  const built = buildConfig(dir, fstRoot);
  if ('error' in built) throw new Error(built.error);
  const tts = new sherpa.OfflineTts(built.config);
  // LRU 淘汰最早加载的实例（sherpa 无显式 dispose，移出引用交 GC）
  while (loaded.size >= MAX_LOADED) {
    const oldest = loaded.keys().next().value as string;
    loaded.delete(oldest);
  }
  loaded.set(dir, tts);
  return tts;
}

parentPort?.on('message', (msg: InMsg) => {
  try {
    if (msg.type === 'ensure') {
      ensureTts(msg.dir, msg.fstRoot);
      post({ type: 'ready', reqId: msg.reqId, voiceId: msg.voiceId });
      return;
    }
    if (msg.type === 'generate') {
      const tts = ensureTts(msg.dir, msg.fstRoot);
      // Electron 21+ 禁止原生插件返回外部 ArrayBuffer（会抛 "External buffers are
      // not allowed"），必须让 sherpa 内部拷贝到普通 buffer
      const audio = tts.generate({ text: msg.text, sid: 0, speed: msg.speed ?? 1.0, enableExternalBuffer: false });
      const samples = Float32Array.from(audio.samples);
      post({ type: 'result', reqId: msg.reqId, samples, sampleRate: audio.sampleRate });
    }
    if (msg.type === 'generateStream') {
      const tts = ensureTts(msg.dir, msg.fstRoot);
      cancelRequested.delete(msg.reqId);
      // generateAsync 逐句回调已合成样本：worker 本就 maxNumSentences:1 逐句合成
      // 拼接，分块与整段 generate 同源同音频（无韵律差），分块先发即播。resolve
      // 的全量与分块累计的尾差关系随版本而异，消费方按累计帧数补齐，不重复播
      void tts.generateAsync({
        text: msg.text,
        sid: 0,
        speed: msg.speed ?? 1.0,
        enableExternalBuffer: false,
        onProgress: (info: { samples: Float32Array; progress: number }) => {
          const chunk = Float32Array.from(info?.samples ?? []);
          if (chunk.length > 0) {
            post({ type: 'chunk', reqId: msg.reqId, samples: chunk, sampleRate: tts.sampleRate });
          }
          return cancelRequested.has(msg.reqId) ? 0 : 1;
        },
      })
        .then((audio: { samples: Float32Array; sampleRate: number }) => {
          cancelRequested.delete(msg.reqId);
          post({ type: 'result', reqId: msg.reqId, samples: Float32Array.from(audio.samples), sampleRate: audio.sampleRate });
        })
        .catch((e: any) => {
          cancelRequested.delete(msg.reqId);
          post({ type: 'error', reqId: msg.reqId, error: e?.message || String(e) });
        });
      return;
    }
    if (msg.type === 'cancelStream') {
      cancelRequested.add(msg.reqId);
      return;
    }
  } catch (e: any) {
    post({ type: 'error', reqId: msg.reqId, error: e?.message || String(e) });
  }
});
