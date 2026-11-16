// ASR 模型清单共享模块：类型 + 兜底清单 + useAsrModels hook。
// 数据源为主进程 asrModelService 注册表（内置 public/models/asr + 用户 userData/asr
// 目录扫描，IPC 下发 + 目录增删热刷新）；「语音管理」「ASR 模型」页与角色编辑弹窗共用。
import { useEffect, useState } from 'react';

/** ASR 模型注册表条目（主进程 asrModelService 扫描内置+用户目录生成，IPC 下发） */
export interface AsrModelOption {
  id: string;
  name: string;
  nameEn: string;
  description?: string;
  descriptionEn?: string;
  layout: 'transducer' | 'ctc';
  source: 'builtin' | 'user';
  /** 是否支持热词（transducer 布局；asr.json hotwords 可覆盖） */
  hotwords: boolean;
}

/** IPC 拉取完成前的兜底清单（与内置模型一致，避免列表加载瞬间下拉空白） */
export const FALLBACK_ASR_MODELS: AsrModelOption[] = [
  { id: 'zipformer-wenetspeech', name: '全中文', nameEn: 'Chinese Full', layout: 'transducer', source: 'builtin', hotwords: true },
  { id: 'zipformer-small-bilingual-zh-en', name: '中英混说', nameEn: 'Chinese+English', layout: 'transducer', source: 'builtin', hotwords: true },
  { id: 'zipformer-small-ctc-zh', name: '轻量中文', nameEn: 'Chinese Lite', layout: 'ctc', source: 'builtin', hotwords: false },
  { id: 'zipformer-multi-zh-hans', name: '精度中文', nameEn: 'Chinese Pro', layout: 'transducer', source: 'builtin', hotwords: true },
];

/** 注册表清单（含热刷新）：拉取失败保持兜底清单可用 */
export function useAsrModels(): AsrModelOption[] {
  const [asrModels, setAsrModels] = useState<AsrModelOption[]>(FALLBACK_ASR_MODELS);
  useEffect(() => {
    const loadModels = () => {
      void window.electron.asr.listModels().then((list) => { if (Array.isArray(list) && list.length) setAsrModels(list); }).catch(() => { /* 兜底清单继续用 */ });
    };
    loadModels();
    const offListChanged = window.electron.asr.onListChanged(loadModels);
    return () => { offListChanged(); };
  }, []);
  return asrModels;
}
