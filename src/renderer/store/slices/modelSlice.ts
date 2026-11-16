import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import { defaultConfig, type AppConfig } from '../../config';

export interface Model {
  id: string;
  name: string;
  provider?: string; // 模型所属的提供商
  providerKey?: string; // 模型所属的提供商 key（用于唯一标识）
  supportsImage?: boolean;
  isSmallModel?: boolean; // 是否为小模型（轻量快速，用于快速回答等轻量场景）
}

export function getModelIdentityKey(model: Pick<Model, 'id' | 'providerKey'>): string {
  return `${model.providerKey ?? ''}::${model.id}`;
}

export function isSameModelIdentity(
  modelA: Pick<Model, 'id' | 'providerKey'>,
  modelB: Pick<Model, 'id' | 'providerKey'>
): boolean {
  if (modelA.id !== modelB.id) {
    return false;
  }
  return modelA.providerKey === modelB.providerKey;
}

// 从 providers 配置中展开可用模型列表（enabled 提供商的 models → Model[]）
export function collectModelsFromProviders(providers: AppConfig['providers']): Model[] {
  const models: Model[] = [];
  if (providers) {
    Object.entries(providers).forEach(([providerName, config]) => {
      if (config.enabled && config.models) {
        config.models.forEach(model => {
          models.push({
            id: model.id,
            name: model.name,
            provider: providerName.charAt(0).toUpperCase() + providerName.slice(1),
            providerKey: providerName,
            supportsImage: model.supportsImage ?? false,
            isSmallModel: model.isSmallModel ?? false,
          });
        });
      }
    });
  }
  return models;
}

// 初始可用模型列表（会在运行时更新）
export let availableModels: Model[] = collectModelsFromProviders(defaultConfig.providers);
const defaultModelProvider = defaultConfig.model.defaultModelProvider;

// 未配置任何模型时的占位模型（保证 selectedModel 始终有值，避免使用处空指针）
const UNCONFIGURED_MODEL: Model = { id: '', name: '' };

interface ModelState {
  selectedModel: Model;
  availableModels: Model[];
}

const initialState: ModelState = {
  // 使用 config 中的默认模型
  selectedModel: availableModels.find(
    model => model.id === defaultConfig.model.defaultModel
      && (!defaultModelProvider || model.providerKey === defaultModelProvider)
  ) || availableModels[0] || UNCONFIGURED_MODEL,
  availableModels: availableModels,
};

const modelSlice = createSlice({
  name: 'model',
  initialState,
  reducers: {
    setSelectedModel: (state, action: PayloadAction<Model>) => {
      state.selectedModel = action.payload;
    },
    setAvailableModels: (state, action: PayloadAction<Model[]>) => {
      state.availableModels = action.payload;
      // 更新导出的 availableModels
      availableModels = action.payload;
      // 同步选中模型信息，确保名称与最新配置一致
      if (action.payload.length > 0) {
        const matchedModel = action.payload.find(m => isSameModelIdentity(m, state.selectedModel));
        if (matchedModel) {
          state.selectedModel = matchedModel;
        } else {
          // 如果当前选中的模型不在新的可用模型列表中，选择第一个可用模型
          state.selectedModel = action.payload[0];
        }
      }
    },
  },
});

export const { setSelectedModel, setAvailableModels } = modelSlice.actions;
export default modelSlice.reducer; 
