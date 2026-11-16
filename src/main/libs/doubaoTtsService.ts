// 豆包（火山引擎）在线 TTS：主进程 HTTP 合成客户端。
// 渲染层直连 openspeech.bytedance.com 会被 CORS 拦截，合成统一收口在主进程，
// 音频字节经 IPC 回传（结构化克隆），渲染层 decodeAudioData 后按 PCM 分块播放
// （口型分析器同链路）。协议：HTTP 大模型接口 V1 非流式（整段返回 base64 音频）。
//   POST https://openspeech.bytedance.com/api/v1/tts
//   Authorization: Bearer;{token}（分号分隔，官方约定）
//   body { app{appid,token,cluster}, user{uid}, audio{voice_type,encoding,...},
//          request{reqid,text,text_type,operation:"query"} }
//   成功 code=3000，data 为 base64 音频。
// 凭据存 app_config.voice.doubao（appid/accessToken/cluster，用户自配仅存本地）。
import { ipcMain } from 'electron';
import { randomUUID } from 'crypto';
import { getStore } from '../appContext';

const TTS_ENDPOINT = 'https://openspeech.bytedance.com/api/v1/tts';
/** 整段合成超时（长文本网络往返 + 服务端合成，放宽到 30s） */
const REQUEST_TIMEOUT_MS = 30_000;

interface DoubaoCredentials {
  appid: string;
  accessToken: string;
  cluster: string;
}

function readCredentials(): DoubaoCredentials {
  const voice = getStore().get<any>('app_config')?.voice;
  const c = voice?.doubao ?? {};
  return {
    appid: String(c.appid ?? '').trim(),
    accessToken: String(c.accessToken ?? '').trim(),
    cluster: String(c.cluster ?? '').trim() || 'volcano_tts',
  };
}

/** 供 UI 引导：凭据是否已配置（appid + accessToken 均非空） */
export function isDoubaoConfigured(): boolean {
  const c = readCredentials();
  return Boolean(c.appid && c.accessToken);
}

/**
 * 合成整段音频（wav）：voiceId 即接口 voice_type。
 * @returns wav 音频字节（Uint8Array）
 */
export async function doubaoSynthesize(
  text: string,
  voiceId: string,
  speedRatio?: number,
): Promise<Uint8Array> {
  const creds = readCredentials();
  if (!creds.appid || !creds.accessToken) {
    throw new Error('豆包 TTS 未配置：请在「设置 → 音色」填写 App ID 与 Access Token');
  }
  // speed_ratio 合法区间约 [0.2, 3]，缺省 1.0；speechRate 越界收敛
  const speed = Math.min(3, Math.max(0.2, Number.isFinite(speedRatio) ? Number(speedRatio) : 1));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(TTS_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // 官方约定分号分隔（"Bearer;" 后接 token，无空格）
        Authorization: `Bearer;${creds.accessToken}`,
      },
      body: JSON.stringify({
        app: { appid: creds.appid, token: creds.accessToken, cluster: creds.cluster },
        user: { uid: 'tianlai-desktop' },
        audio: {
          voice_type: voiceId,
          encoding: 'wav',
          speed_ratio: speed,
        },
        request: {
          reqid: randomUUID(),
          text,
          text_type: 'plain',
          operation: 'query',
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`豆包 TTS 请求失败：HTTP ${res.status}`);
    }
    const json: any = await res.json();
    if (json?.code !== 3000 || typeof json?.data !== 'string' || !json.data) {
      throw new Error(`豆包 TTS 合成失败（${json?.code}）：${json?.message || '服务端未返回音频'}`);
    }
    return Buffer.from(json.data, 'base64');
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('豆包 TTS 请求超时（30s），请检查网络或凭据配置');
    }
    throw err instanceof Error ? err : new Error(String(err));
  } finally {
    clearTimeout(timer);
  }
}

/** 注册 IPC（main.ts register 清单处调用一次） */
export function registerDoubaoTtsIpc(): void {
  ipcMain.handle(
    'doubaoTts:synthesize',
    (_event, opts: { text: string; voiceId: string; speed?: number }) =>
      doubaoSynthesize(String(opts?.text ?? ''), String(opts?.voiceId ?? ''), opts?.speed),
  );
}
