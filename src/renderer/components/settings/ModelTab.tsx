import React, { useEffect, useMemo, useRef, useState } from 'react';
import { i18nService, LanguageType } from '../../services/i18n';
import { encryptWithPassword, decryptWithPassword, PasswordEncryptedPayload } from '../../services/encryption';
import { APP_ID, EXPORT_FORMAT_TYPE } from '../../constants/app';
import { SignalIcon, CheckCircleIcon, XCircleIcon, XMarkIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import { EyeIcon, EyeSlashIcon, XCircleIcon as XCircleIconSolid } from '@heroicons/react/20/solid';
import { PencilIcon, PlusCircleIcon, TrashIcon } from '@heroicons/react/24/outline';
import { Toggle } from '../ui/Toggle';
import { defaultConfig, getVisibleProviders } from '../../config';
import { agentService } from '../../services/agent';
import {
  providerKeys,
  providerMeta,
  providerRequiresApiKey,
  shouldShowApiFormatSelector,
  getEffectiveApiFormat,
  getProviderDefaultBaseUrl,
  resolveBaseUrl,
  shouldAutoSwitchProviderBaseUrl,
  buildOpenAICompatibleChatCompletionsUrl,
  buildOpenAIResponsesUrl,
  shouldUseOpenAIResponsesForProvider,
  shouldUseMaxCompletionTokensForOpenAI,
  codingPlanMeta,
  getCodingPlanBaseUrl,
  isCodingPlanEnabled,
  CONNECTIVITY_TEST_TOKEN_BUDGET,
  type ProviderType,
  type ProvidersConfig,
  type ProviderConfig,
  type Model,
  type ProviderConnectionTestResult,
  type ProvidersExportPayload,
  type ProvidersImportPayload,
} from './providerConfig';

interface ModelTabProps {
  providers: ProvidersConfig;
  setProviders: React.Dispatch<React.SetStateAction<ProvidersConfig>>;
  activeProvider: ProviderType;
  setActiveProvider: React.Dispatch<React.SetStateAction<ProviderType>>;
  language: LanguageType;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  setNoticeMessage: React.Dispatch<React.SetStateAction<string | null>>;
}

// 本机 CLI 探测状态（与 ModelSelector 同构，主进程 agent:getCliStatus 返回）
interface CliStatusState {
  claude: { path: string | null; version: string | null };
  codex: { path: string | null; version: string | null };
}

const EMPTY_CLI_STATUS: CliStatusState = {
  claude: { path: null, version: null },
  codex: { path: null, version: null },
};

// 本机 CLI 详情（主进程 agent:getCliDetail 返回）：默认模型与配置文件来自 CLI 自身配置
interface CliDetailState {
  claude: { path: string | null; version: string | null; model: string | null; configPath: string | null };
  codex: { path: string | null; version: string | null; model: string | null; configPath: string | null };
}

const EMPTY_CLI_DETAIL: CliDetailState = {
  claude: { path: null, version: null, model: null, configPath: null },
  codex: { path: null, version: null, model: null, configPath: null },
};

// 「本地 CLI」子页展示项：bin 对应 CliStatusState 字段，envVar 为路径覆盖环境变量
const CLI_PANEL_ITEMS = [
  { bin: 'claude' as const, label: 'Claude Code', envVar: 'TIANLAI_CLAUDE_PATH' },
  { bin: 'codex' as const, label: 'Codex CLI', envVar: 'TIANLAI_CODEX_PATH' },
];

const ModelTab: React.FC<ModelTabProps> = ({
  providers,
  setProviders,
  activeProvider,
  setActiveProvider,
  language,
  setError,
  setNoticeMessage,
}) => {
  const [showApiKey, setShowApiKey] = useState(false);
  const [testResult, setTestResult] = useState<ProviderConnectionTestResult | null>(null);
  const [isTestResultModalOpen, setIsTestResultModalOpen] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isImportingProviders, setIsImportingProviders] = useState(false);
  const [isExportingProviders, setIsExportingProviders] = useState(false);
  const [passwordDialog, setPasswordDialog] = useState<{ mode: 'export' | 'import'; payload?: ProvidersImportPayload } | null>(null);
  const [transferPassword, setTransferPassword] = useState('');
  const [transferPasswordError, setTransferPasswordError] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  // State for model editing
  const [isAddingModel, setIsAddingModel] = useState(false);
  const [isEditingModel, setIsEditingModel] = useState(false);
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [newModelName, setNewModelName] = useState('');
  const [newModelId, setNewModelId] = useState('');
  const [newModelSupportsImage, setNewModelSupportsImage] = useState(false);
  const [newModelIsSmallModel, setNewModelIsSmallModel] = useState(false);
  const [modelFormError, setModelFormError] = useState<string | null>(null);

  // 子页切换：通用模型（provider/模型管理）/ 本地 CLI（Claude Code / Codex 探测信息）
  const [subTab, setSubTab] = useState<'models' | 'cli'>('models');
  const [cliStatus, setCliStatus] = useState<CliStatusState>(EMPTY_CLI_STATUS);
  const [cliDetail, setCliDetail] = useState<CliDetailState>(EMPTY_CLI_DETAIL);
  // 已检测 CLI 卡片的展开态（null=全部收起）
  const [openCli, setOpenCli] = useState<'claude' | 'codex' | null>(null);

  // Coding Plan 数据驱动：当前供应商元数据与生效端点（未启用/不支持时为 undefined）
  const codingPlan = codingPlanMeta[activeProvider];
  const codingPlanBaseUrl = getCodingPlanBaseUrl(activeProvider, providers[activeProvider]);
  const isBaseUrlLocked = codingPlanBaseUrl !== undefined;
  const codingPlanEnabled = isCodingPlanEnabled(activeProvider, providers[activeProvider]);

  useEffect(() => {
    setShowApiKey(false);
  }, [activeProvider]);

  // 切到「本地 CLI」子页时重新探测（主进程 getCliStatus/getCliDetail 有缓存，开销极小）
  useEffect(() => {
    if (subTab !== 'cli') return;
    let cancelled = false;
    agentService.getCliStatus().then((status) => {
      if (!cancelled) setCliStatus(status);
    }).catch(() => {});
    agentService.getCliDetail().then((detail) => {
      if (!cancelled) setCliDetail(detail);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [subTab]);

  // Compute visible providers based on language
  const visibleProviders = useMemo(() => {
    const visibleKeys = getVisibleProviders(language);
    const filtered: Partial<ProvidersConfig> = {};
    for (const key of visibleKeys) {
      if (providers[key as keyof ProvidersConfig]) {
        filtered[key as keyof ProvidersConfig] = providers[key as keyof ProvidersConfig];
      }
    }
    return filtered as ProvidersConfig;
  }, [language, providers]);

  // Ensure activeProvider is always in visibleProviders when language changes
  useEffect(() => {
    const visibleKeys = Object.keys(visibleProviders) as ProviderType[];
    if (visibleKeys.length > 0 && !visibleKeys.includes(activeProvider)) {
      // If current activeProvider is not visible, switch to first visible provider
      const firstEnabledVisible = visibleKeys.find(key => visibleProviders[key]?.enabled);
      setActiveProvider(firstEnabledVisible ?? visibleKeys[0]);
    }
  }, [visibleProviders, activeProvider, setActiveProvider]);

  // Handle provider change
  const handleProviderChange = (provider: ProviderType) => {
    setIsAddingModel(false);
    setIsEditingModel(false);
    setEditingModelId(null);
    setNewModelName('');
    setNewModelId('');
    setNewModelSupportsImage(false);
    setModelFormError(null);
    setActiveProvider(provider);
    // 切换 provider 时清除测试结果
    setIsTestResultModalOpen(false);
    setTestResult(null);
  };

  // Handle provider configuration change
  const handleProviderConfigChange = (provider: ProviderType, field: string, value: string) => {
    setProviders(prev => {
      if (field === 'apiFormat') {
        const nextApiFormat = getEffectiveApiFormat(provider, value);
        const nextProviderConfig: ProviderConfig = {
          ...prev[provider],
          apiFormat: nextApiFormat,
        };

        // Only auto-switch URL when current value is still a known default URL.
        if (shouldAutoSwitchProviderBaseUrl(provider, prev[provider].baseUrl)) {
          const defaultBaseUrl = getProviderDefaultBaseUrl(provider, nextApiFormat);
          if (defaultBaseUrl) {
            nextProviderConfig.baseUrl = defaultBaseUrl;
          }
        }

        return {
          ...prev,
          [provider]: nextProviderConfig,
        };
      }

      // Handle codingPlanEnabled toggle（Coding Plan 供应商统一走数据驱动分支）
      if (field === 'codingPlanEnabled' && codingPlanMeta[provider]) {
        const codingPlanEnabled = value === 'true';
        return {
          ...prev,
          [provider]: {
            ...prev[provider],
            codingPlanEnabled,
          },
        };
      }

      return {
        ...prev,
        [provider]: {
          ...prev[provider],
          [field]: value,
        },
      };
    });
  };

  // Toggle provider enabled status
  const toggleProviderEnabled = (provider: ProviderType) => {
    const providerConfig = providers[provider];
    const isEnabling = !providerConfig.enabled;
    const missingApiKey = providerRequiresApiKey(provider) && !providerConfig.apiKey.trim();

    if (isEnabling && missingApiKey) {
      setError(i18nService.t('apiKeyRequired'));
      return;
    }

    setProviders(prev => ({
      ...prev,
      [provider]: {
        ...prev[provider],
        enabled: !prev[provider].enabled
      }
    }));
  };

  const enableProvider = (provider: ProviderType) => {
    setProviders(prev => {
      if (prev[provider].enabled) {
        return prev;
      }

      return {
        ...prev,
        [provider]: {
          ...prev[provider],
          enabled: true,
        },
      };
    });
  };

  // Handlers for model operations
  const handleAddModel = () => {
    setIsAddingModel(true);
    setIsEditingModel(false);
    setEditingModelId(null);
    setNewModelName('');
    setNewModelId('');
    setNewModelSupportsImage(false);
    setNewModelIsSmallModel(false);
    setModelFormError(null);
  };

  const handleEditModel = (modelId: string, modelName: string, supportsImage?: boolean, isSmallModel?: boolean) => {
    setIsAddingModel(false);
    setIsEditingModel(true);
    setEditingModelId(modelId);
    setNewModelName(modelName);
    setNewModelId(modelId);
    setNewModelSupportsImage(!!supportsImage);
    setNewModelIsSmallModel(!!isSmallModel);
    setModelFormError(null);
  };

  const handleDeleteModel = (modelId: string) => {
    if (!providers[activeProvider].models) return;

    const updatedModels = providers[activeProvider].models.filter(
      model => model.id !== modelId
    );

    setProviders(prev => ({
      ...prev,
      [activeProvider]: {
        ...prev[activeProvider],
        models: updatedModels
      }
    }));
  };

  const handleSaveNewModel = () => {
    const modelId = newModelId.trim();

    if (activeProvider === 'ollama') {
      // For Ollama, only the model name (stored as modelId) is required
      if (!modelId) {
        setModelFormError(i18nService.t('ollamaModelNameRequired'));
        return;
      }
    } else {
      const modelName = newModelName.trim();
      if (!modelName || !modelId) {
        setModelFormError(i18nService.t('modelNameAndIdRequired'));
        return;
      }
    }

    // For Ollama, auto-fill display name from modelId if not provided
    const modelName = activeProvider === 'ollama'
      ? (newModelName.trim() && newModelName.trim() !== modelId ? newModelName.trim() : modelId)
      : newModelName.trim();

    const currentModels = providers[activeProvider].models ?? [];
    const duplicateModel = currentModels.find(
      model => model.id === modelId && (!isEditingModel || model.id !== editingModelId)
    );
    if (duplicateModel) {
      setModelFormError(i18nService.t('modelIdExists'));
      return;
    }

    const nextModel = {
      id: modelId,
      name: modelName,
      supportsImage: newModelSupportsImage,
      isSmallModel: newModelIsSmallModel,
    };
    const updatedModels = isEditingModel && editingModelId
      ? currentModels.map(model => (model.id === editingModelId ? nextModel : model))
      : [...currentModels, nextModel];

    setProviders(prev => ({
      ...prev,
      [activeProvider]: {
        ...prev[activeProvider],
        models: updatedModels
      }
    }));

    setIsAddingModel(false);
    setIsEditingModel(false);
    setEditingModelId(null);
    setNewModelName('');
    setNewModelId('');
    setNewModelSupportsImage(false);
    setModelFormError(null);
  };

  const handleCancelModelEdit = () => {
    setIsAddingModel(false);
    setIsEditingModel(false);
    setEditingModelId(null);
    setNewModelName('');
    setNewModelId('');
    setNewModelSupportsImage(false);
    setModelFormError(null);
  };

  const handleModelDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSaveNewModel();
    }
  };

  // Esc 关闭添加/编辑模型弹窗（嵌套于 Settings 弹窗内：capture 捕获阶段监听并 stopPropagation，
  // 先于 Settings 的冒泡阶段 Esc 消费；焦点在弹窗外时同样生效）
  useEffect(() => {
    if (!isAddingModel && !isEditingModel) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        handleCancelModelEdit();
      }
    };
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [isAddingModel, isEditingModel]);

  // Esc 关闭连接测试结果弹窗（同上：capture 捕获先行消费）
  useEffect(() => {
    if (!isTestResultModalOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setIsTestResultModalOpen(false);
      }
    };
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [isTestResultModalOpen]);

  const showTestResultModal = (
    result: Omit<ProviderConnectionTestResult, 'provider'>,
    provider: ProviderType
  ) => {
    setTestResult({
      ...result,
      provider,
    });
    setIsTestResultModalOpen(true);
  };

  // 测试 API 连接
  const handleTestConnection = async () => {
    const testingProvider = activeProvider;
    const providerConfig = providers[testingProvider];
    setIsTesting(true);
    setIsTestResultModalOpen(false);
    setTestResult(null);

    if (providerRequiresApiKey(testingProvider) && !providerConfig.apiKey) {
      showTestResultModal({ success: false, message: i18nService.t('apiKeyRequired') }, testingProvider);
      setIsTesting(false);
      return;
    }

    // 获取第一个可用模型
    const firstModel = providerConfig.models?.[0];
    if (!firstModel) {
      showTestResultModal({ success: false, message: i18nService.t('noModelsConfigured') }, testingProvider);
      setIsTesting(false);
      return;
    }

    try {
      let response: Awaited<ReturnType<typeof window.electron.api.fetch>>;
      // Apply Coding Plan endpoint switch
      let effectiveBaseUrl = resolveBaseUrl(testingProvider, providerConfig.baseUrl, getEffectiveApiFormat(testingProvider, providerConfig.apiFormat));
      const effectiveApiFormat = getEffectiveApiFormat(testingProvider, providerConfig.apiFormat);

      // Coding Plan endpoint switch（数据驱动：端点随 apiFormat 在 anthropic/openai 两套间切换）
      const codingPlanUrl = getCodingPlanBaseUrl(testingProvider, providerConfig);
      if (codingPlanUrl) {
        effectiveBaseUrl = codingPlanUrl;
      }

      const normalizedBaseUrl = effectiveBaseUrl.replace(/\/+$/, '');
      // 统一为两种协议格式：
      // - anthropic: /v1/messages
      // - openai provider: /v1/responses
      // - other openai-compatible providers: /v1/chat/completions
      const useAnthropicFormat = effectiveApiFormat === 'anthropic';

      if (useAnthropicFormat) {
        const anthropicUrl = normalizedBaseUrl.endsWith('/v1')
          ? `${normalizedBaseUrl}/messages`
          : `${normalizedBaseUrl}/v1/messages`;
        response = await window.electron.api.fetch({
          url: anthropicUrl,
          method: 'POST',
          headers: {
            'x-api-key': providerConfig.apiKey,
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: firstModel.id,
            max_tokens: CONNECTIVITY_TEST_TOKEN_BUDGET,
            messages: [{ role: 'user', content: 'Hi' }],
          }),
        });
      } else {
        const useResponsesApi = shouldUseOpenAIResponsesForProvider(testingProvider);
        const openaiUrl = useResponsesApi
          ? buildOpenAIResponsesUrl(normalizedBaseUrl)
          : buildOpenAICompatibleChatCompletionsUrl(normalizedBaseUrl, testingProvider);
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (providerConfig.apiKey) {
          headers.Authorization = `Bearer ${providerConfig.apiKey}`;
        }
        const openAIRequestBody: Record<string, unknown> = useResponsesApi
          ? {
              model: firstModel.id,
              input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
              max_output_tokens: CONNECTIVITY_TEST_TOKEN_BUDGET,
            }
          : {
              model: firstModel.id,
              messages: [{ role: 'user', content: 'Hi' }],
            };
        if (!useResponsesApi && shouldUseMaxCompletionTokensForOpenAI(testingProvider, firstModel.id)) {
          openAIRequestBody.max_completion_tokens = CONNECTIVITY_TEST_TOKEN_BUDGET;
        } else {
          if (!useResponsesApi) {
            openAIRequestBody.max_tokens = CONNECTIVITY_TEST_TOKEN_BUDGET;
          }
        }
        response = await window.electron.api.fetch({
          url: openaiUrl,
          method: 'POST',
          headers,
          body: JSON.stringify(openAIRequestBody),
        });
      }

      if (response.ok) {
        enableProvider(testingProvider);
        showTestResultModal({ success: true, message: i18nService.t('connectionSuccess') }, testingProvider);
      } else {
        const data = response.data || {};
        // 提取错误信息
        const errorMessage = data.error?.message || data.message || `${i18nService.t('connectionFailed')}: ${response.status}`;
        if (typeof errorMessage === 'string' && errorMessage.toLowerCase().includes('model output limit was reached')) {
          enableProvider(testingProvider);
          showTestResultModal({ success: true, message: i18nService.t('connectionSuccess') }, testingProvider);
          return;
        }
        showTestResultModal({ success: false, message: errorMessage }, testingProvider);
      }
    } catch (err) {
      showTestResultModal({
        success: false,
        message: err instanceof Error ? err.message : i18nService.t('connectionFailed'),
      }, testingProvider);
    } finally {
      setIsTesting(false);
    }
  };

  const buildProvidersExport = async (password: string): Promise<ProvidersExportPayload> => {
    const entries = await Promise.all(
      Object.entries(providers).map(async ([providerKey, providerConfig]) => {
        const apiKey = await encryptWithPassword(providerConfig.apiKey, password);
        const apiFormat = getEffectiveApiFormat(providerKey, providerConfig.apiFormat);
        return [
          providerKey,
          {
            enabled: providerConfig.enabled,
            apiKey,
            baseUrl: resolveBaseUrl(providerKey as ProviderType, providerConfig.baseUrl, apiFormat),
            apiFormat,
            codingPlanEnabled: (providerConfig as ProviderConfig).codingPlanEnabled,
            models: providerConfig.models,
          },
        ] as const;
      })
    );

    return {
      type: EXPORT_FORMAT_TYPE,
      version: 2,
      exportedAt: new Date().toISOString(),
      encryption: {
        algorithm: 'AES-GCM',
        keySource: 'password',
        keyDerivation: 'PBKDF2',
      },
      providers: Object.fromEntries(entries),
    };
  };

  const normalizeModels = (models?: Model[]) =>
    models?.map(model => ({
      ...model,
      supportsImage: model.supportsImage ?? false,
    }));

  const handleExportProviders = async (password: string) => {
    setError(null);
    setIsExportingProviders(true);

    try {
      const payload = await buildProvidersExport(password);
      const json = JSON.stringify(payload, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const date = new Date().toISOString().slice(0, 10);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${APP_ID}-providers-${date}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (err) {
      console.error('Failed to export providers:', err);
      setError(i18nService.t('exportProvidersFailed'));
    } finally {
      setIsExportingProviders(false);
    }
  };

  const handleImportProvidersClick = () => {
    importInputRef.current?.click();
  };

  const handleImportProviders = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    setError(null);

    try {
      const raw = await file.text();
      let payload: ProvidersImportPayload;
      try {
        payload = JSON.parse(raw) as ProvidersImportPayload;
      } catch (parseError) {
        setError(i18nService.t('invalidProvidersFile'));
        return;
      }

      if (!payload || payload.type !== EXPORT_FORMAT_TYPE || !payload.providers) {
        setError(i18nService.t('invalidProvidersFile'));
        return;
      }

      // Check if it's version 2 (password-based encryption)
      if (payload.version === 2 && payload.encryption?.keySource === 'password') {
        setTransferPassword('');
        setTransferPasswordError(false);
        setPasswordDialog({ mode: 'import', payload });
        return;
      }


      setError(i18nService.t('invalidProvidersFile'));
    } catch (err) {
      console.error('Failed to import providers:', err);
      setError(i18nService.t('importProvidersFailed'));
    }
  };


  const processImportPayloadWithPassword = async (payload: ProvidersImportPayload, password: string) => {
    if (!payload.providers) {
      return;
    }

    setIsImportingProviders(true);

    try {
      const providerUpdates: Partial<ProvidersConfig> = {};
      let hadDecryptFailure = false;

      for (const providerKey of providerKeys) {
        const providerData = payload.providers[providerKey];
        if (!providerData) {
          continue;
        }

        let apiKey: string | undefined;
        if (typeof providerData.apiKey === 'string') {
          apiKey = providerData.apiKey;
        } else if (providerData.apiKey && typeof providerData.apiKey === 'object') {
          const apiKeyObj = providerData.apiKey as PasswordEncryptedPayload;
          if (apiKeyObj.salt) {
            // Version 2 password-based encryption
            try {
              apiKey = await decryptWithPassword(apiKeyObj, password);
            } catch (error) {
              hadDecryptFailure = true;
              console.warn(`Failed to decrypt provider key for ${providerKey}`, error);
            }
          }
        }

        const models = normalizeModels(providerData.models);

        providerUpdates[providerKey] = {
          enabled: typeof providerData.enabled === 'boolean' ? providerData.enabled : providers[providerKey].enabled,
          apiKey: apiKey ?? providers[providerKey].apiKey,
          baseUrl: typeof providerData.baseUrl === 'string' ? providerData.baseUrl : providers[providerKey].baseUrl,
          apiFormat: getEffectiveApiFormat(providerKey, providerData.apiFormat ?? providers[providerKey].apiFormat),
          codingPlanEnabled: typeof providerData.codingPlanEnabled === 'boolean' ? providerData.codingPlanEnabled : (providers[providerKey] as ProviderConfig).codingPlanEnabled,
          models: models ?? providers[providerKey].models,
        };
      }

      if (Object.keys(providerUpdates).length === 0) {
        setError(i18nService.t('invalidProvidersFile'));
        return;
      }

      // Check if any key was successfully decrypted
      const anyKeyDecrypted = Object.entries(providerUpdates).some(
        ([key, update]) => update?.apiKey && update.apiKey !== providers[key]?.apiKey
      );

      if (!anyKeyDecrypted && hadDecryptFailure) {
        // All decryptions failed - likely wrong password
        setError(i18nService.t('decryptProvidersFailed'));
        return;
      }

      setProviders(prev => {
        const next = { ...prev };
        Object.entries(providerUpdates).forEach(([providerKey, update]) => {
          next[providerKey] = {
            ...prev[providerKey],
            ...update,
          };
        });
        return next;
      });
      setIsTestResultModalOpen(false);
      setTestResult(null);
      if (hadDecryptFailure) {
        setNoticeMessage(i18nService.t('decryptProvidersPartial'));
      }
    } catch (err) {
      console.error('Failed to import providers:', err);
      const isDecryptError = err instanceof Error
        && (err.message === 'Invalid encrypted payload' || err.name === 'OperationError');
      const message = isDecryptError
        ? i18nService.t('decryptProvidersFailed')
        : i18nService.t('importProvidersFailed');
      setError(message);
    } finally {
      setIsImportingProviders(false);
    }
  };

  const submitPasswordDialog = () => {
    if (!passwordDialog) return;
    if (!transferPassword.trim()) {
      setTransferPasswordError(true);
      return;
    }
    const { mode, payload } = passwordDialog;
    const password = transferPassword;
    setPasswordDialog(null);
    setTransferPassword('');
    if (mode === 'export') {
      void handleExportProviders(password);
    } else if (payload) {
      void processImportPayloadWithPassword(payload, password);
    }
  };

  return (
    <>
      <div className="flex h-full flex-col">
        {/* 分段控制器：通用模型 / 本地 CLI */}
        <div className="inline-flex self-start p-1 rounded-xl bg-claude-surfaceMuted dark:bg-claude-darkSurfaceMuted dark:border-claude-darkBorder border-claude-border border mb-3">
          {([
            { key: 'models' as const, labelKey: 'modelSubTabGeneral' },
            { key: 'cli' as const, labelKey: 'modelSubTabLocalCli' },
          ]).map((tab) => {
            const active = subTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setSubTab(tab.key)}
                className={`px-4 py-1.5 text-sm font-medium rounded-lg transition-colors ${
                  active
                    ? 'bg-claude-surface dark:bg-claude-darkSurface text-claude-accent shadow-sm'
                    : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:dark:text-claude-darkText hover:text-claude-text'
                }`}
              >
                {i18nService.t(tab.labelKey)}
              </button>
            );
          })}
        </div>

        {subTab === 'models' && (
        <div className="flex flex-1 min-h-0">
        {/* Provider List - Left Side */}
        <div className="w-2/5 border-r dark:border-claude-darkBorder border-claude-border pr-3 space-y-1.5 overflow-y-auto">
          <div className="flex items-center justify-between mb-2 px-1">
            <h3 className="text-sm font-medium dark:text-claude-darkText text-claude-text">
              {i18nService.t('modelProviders')}
            </h3>
            <div className="flex items-center space-x-1">
              <button
                type="button"
                onClick={handleImportProvidersClick}
                disabled={isImportingProviders || isExportingProviders}
                className="inline-flex items-center px-2 py-1 text-xs font-medium rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover disabled:opacity-50 disabled:cursor-not-allowed transition-colors active:scale-[0.98]"
              >
                {i18nService.t('import')}
              </button>
              <button
                type="button"
                onClick={() => { setError(null); setTransferPassword(''); setTransferPasswordError(false); setPasswordDialog({ mode: 'export' }); }}
                disabled={isImportingProviders || isExportingProviders}
                className="inline-flex items-center px-2 py-1 text-xs font-medium rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover disabled:opacity-50 disabled:cursor-not-allowed transition-colors active:scale-[0.98]"
              >
                {i18nService.t('export')}
              </button>
            </div>
          </div>
          <input
            ref={importInputRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={handleImportProviders}
          />
          {Object.entries(visibleProviders).map(([provider, config]) => {
            const providerKey = provider as ProviderType;
            const providerInfo = providerMeta[providerKey];
            const missingApiKey = providerRequiresApiKey(providerKey) && !config.apiKey.trim();
            const canToggleProvider = config.enabled || !missingApiKey;
            return (
              <div
                key={provider}
                onClick={() => handleProviderChange(providerKey)}
                className={`flex items-center p-2 rounded-xl cursor-pointer transition-colors ${
                  activeProvider === provider
                    ? 'bg-claude-accent/10 dark:bg-claude-accent/20 border border-claude-accent/30 shadow-subtle'
                    : 'dark:bg-claude-darkSurface/50 bg-claude-surface hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover border border-transparent'
                }`}
              >
                <div className="flex flex-1 items-center">
                  <div className="mr-2 flex h-7 w-7 items-center justify-center">
                    <span className="dark:text-claude-darkText text-claude-text">
                      {providerInfo?.icon}
                    </span>
                  </div>
                  <span className={`text-sm font-medium truncate ${
                    activeProvider === provider
                      ? 'text-claude-accent'
                      : 'dark:text-claude-darkText text-claude-text'
                  }`}>
                    {providerInfo?.label ?? provider.charAt(0).toUpperCase() + provider.slice(1)}
                  </span>
                </div>
                <div className="flex items-center ml-2">
                  <div
                    title={!canToggleProvider ? i18nService.t('configureApiKey') : undefined}
                    className={`w-7 h-4 rounded-full flex items-center transition-colors ${
                      config.enabled ? 'bg-claude-accent' : 'dark:bg-claude-darkBorder bg-claude-border'
                    } ${
                      canToggleProvider ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'
                    }`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!canToggleProvider) {
                        return;
                      }
                      toggleProviderEnabled(providerKey);
                    }}
                  >
                    <div
                      className={`w-3 h-3 rounded-full bg-white shadow-md transform transition-transform ${
                        config.enabled ? 'translate-x-3.5' : 'translate-x-0.5'
                      }`}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Provider Settings - Right Side */}
        <div className="w-3/5 pl-4 pr-2 space-y-4 overflow-y-auto [scrollbar-gutter:stable]">
          <div className="flex items-center justify-between pb-2 border-b dark:border-claude-darkBorder border-claude-border">
            <h3 className="text-base font-medium dark:text-claude-darkText text-claude-text">
              {(providerMeta[activeProvider]?.label ?? activeProvider.charAt(0).toUpperCase() + activeProvider.slice(1))} {i18nService.t('providerSettings')}
            </h3>
            <div
              className={`px-2 py-0.5 rounded-lg text-xs font-medium ${
                providers[activeProvider].enabled
                  ? 'bg-claude-success/10 text-claude-success'
                  : 'bg-claude-error/10 text-claude-error'
              }`}
            >
              {providers[activeProvider].enabled ? i18nService.t('providerStatusOn') : i18nService.t('providerStatusOff')}
            </div>
          </div>

          {providerRequiresApiKey(activeProvider) && (
            <div>
              <label htmlFor={`${activeProvider}-apiKey`} className="block text-xs font-medium dark:text-claude-darkText text-claude-text mb-1">
                {i18nService.t('apiKey')}
              </label>
              <div className="relative">
                <input
                  type={showApiKey ? 'text' : 'password'}
                  id={`${activeProvider}-apiKey`}
                  value={providers[activeProvider].apiKey}
                  onChange={(e) => handleProviderConfigChange(activeProvider, 'apiKey', e.target.value)}
                  className="block w-full rounded-xl bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 pr-16 text-xs"
                  placeholder={i18nService.t('apiKeyPlaceholder')}
                />
                <div className="absolute right-2 inset-y-0 flex items-center gap-1">
                  {providers[activeProvider].apiKey && (
                    <button
                      type="button"
                      onClick={() => handleProviderConfigChange(activeProvider, 'apiKey', '')}
                      className="p-0.5 rounded text-claude-textSecondary dark:text-claude-darkTextSecondary hover:text-claude-accent transition-colors"
                      title={i18nService.t('clear') || 'Clear'}
                    >
                      <XCircleIconSolid className="h-4 w-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowApiKey(!showApiKey)}
                    className="p-0.5 rounded text-claude-textSecondary dark:text-claude-darkTextSecondary hover:text-claude-accent transition-colors"
                    title={showApiKey ? (i18nService.t('hide') || 'Hide') : (i18nService.t('show') || 'Show')}
                  >
                    {showApiKey ? <EyeIcon className="h-4 w-4" /> : <EyeSlashIcon className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div>
            <label htmlFor={`${activeProvider}-baseUrl`} className="block text-xs font-medium dark:text-claude-darkText text-claude-text mb-1">
              {i18nService.t('baseUrl')}
            </label>
            <div className="relative">
              <input
                type="text"
                id={`${activeProvider}-baseUrl`}
                value={codingPlanBaseUrl ?? providers[activeProvider].baseUrl}
                onChange={(e) => handleProviderConfigChange(activeProvider, 'baseUrl', e.target.value)}
                disabled={isBaseUrlLocked}
                className={`block w-full rounded-xl bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 pr-8 text-xs ${isBaseUrlLocked ? 'opacity-50 cursor-not-allowed' : ''}`}
                placeholder={getProviderDefaultBaseUrl(activeProvider, getEffectiveApiFormat(activeProvider, providers[activeProvider].apiFormat)) || defaultConfig.providers?.[activeProvider]?.baseUrl || i18nService.t('baseUrlPlaceholder')}
              />
              {providers[activeProvider].baseUrl && !isBaseUrlLocked && (
                <div className="absolute right-2 inset-y-0 flex items-center">
                  <button
                    type="button"
                    onClick={() => handleProviderConfigChange(activeProvider, 'baseUrl', '')}
                    className="p-0.5 rounded text-claude-textSecondary dark:text-claude-darkTextSecondary hover:text-claude-accent transition-colors"
                    title={i18nService.t('clear') || 'Clear'}
                  >
                    <XCircleIconSolid className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
            {activeProvider === 'custom' && (
            <div className="mt-1.5 space-y-0.5 text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
              <p>
                <span className="text-sm text-claude-accent/50 mr-1">•</span>
                {i18nService.t('baseUrlHint1')}
                <code className="ml-1 text-claude-accent/80 dark:text-claude-accent/70 break-all">{i18nService.t('baseUrlHintExample1')}</code>
              </p>
              <p>
                <span className="text-sm text-claude-accent/50 mr-1">•</span>
                {i18nService.t('baseUrlHint2')}
                <code className="ml-1 text-claude-accent/80 dark:text-claude-accent/70 break-all">{i18nService.t('baseUrlHintExample2')}</code>
              </p>
            </div>
            )}
            {/* Coding Plan 端点提示（数据驱动） */}
            {codingPlan && codingPlanBaseUrl && (
              <div className="mt-1.5 p-2 rounded-lg bg-claude-accent/10 border border-claude-accent/20">
                <p className="text-xs text-claude-accent dark:text-claude-accent">
                  <span className="font-medium">{codingPlan.label}:</span> {i18nService.t(codingPlan.endpointHintKey)}
                </p>
              </div>
            )}
          </div>

          {/* API 格式选择器 */}
          {shouldShowApiFormatSelector(activeProvider) && (
            <div>
              <label htmlFor={`${activeProvider}-apiFormat`} className="block text-xs font-medium dark:text-claude-darkText text-claude-text mb-1">
                {i18nService.t('apiFormat')}
              </label>
              <div className="flex items-center space-x-4">
                <label className="flex items-center">
                  <input
                    type="radio"
                    name={`${activeProvider}-apiFormat`}
                    value="anthropic"
                    checked={getEffectiveApiFormat(activeProvider, providers[activeProvider].apiFormat) !== 'openai'}
                    onChange={() => handleProviderConfigChange(activeProvider, 'apiFormat', 'anthropic')}
                    className="h-3.5 w-3.5 text-claude-accent focus:ring-claude-accent dark:bg-claude-darkSurface bg-claude-surface"
                  />
                  <span className="ml-2 text-xs dark:text-claude-darkText text-claude-text">
                    {i18nService.t('apiFormatNative')}
                  </span>
                </label>
                <label className="flex items-center">
                  <input
                    type="radio"
                    name={`${activeProvider}-apiFormat`}
                    value="openai"
                    checked={getEffectiveApiFormat(activeProvider, providers[activeProvider].apiFormat) === 'openai'}
                    onChange={() => handleProviderConfigChange(activeProvider, 'apiFormat', 'openai')}
                    className="h-3.5 w-3.5 text-claude-accent focus:ring-claude-accent dark:bg-claude-darkSurface bg-claude-surface"
                  />
                  <span className="ml-2 text-xs dark:text-claude-darkText text-claude-text">
                    {i18nService.t('apiFormatOpenAI')}
                  </span>
                </label>
              </div>
              <p className="mt-1 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                {i18nService.t('apiFormatHint')}
              </p>
            </div>
          )}

          {/* Coding Plan 开关（数据驱动：zhipu/qwen/volcengine/moonshot） */}
          {codingPlan && (
            <div className="flex items-center justify-between p-3 rounded-xl dark:bg-claude-darkSurface/50 bg-claude-surface/50 border dark:border-claude-darkBorder border-claude-border">
              <div className="flex-1">
                <div className="flex items-center space-x-2">
                  <span className="text-xs font-medium dark:text-claude-darkText text-claude-text">
                    {codingPlan.label}
                  </span>
                  <span className="text-xs px-1.5 py-0.5 rounded-md bg-claude-accent/10 text-claude-accent">
                    {codingPlan.badgeKey ? i18nService.t(codingPlan.badgeKey) : 'Beta'}
                  </span>
                </div>
                <p className="mt-0.5 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                  {i18nService.t(codingPlan.hintKey)}
                </p>
              </div>
              <div className="ml-3 shrink-0">
                <Toggle
                  size="sm"
                  on={codingPlanEnabled}
                  onClick={() => handleProviderConfigChange(activeProvider, 'codingPlanEnabled', codingPlanEnabled ? 'false' : 'true')}
                />
              </div>
            </div>
          )}

          {/* 测试连接按钮 */}
          <div className="flex items-center space-x-3">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={isTesting || (providerRequiresApiKey(activeProvider) && !providers[activeProvider].apiKey)}
              className="inline-flex items-center px-3 py-1.5 text-xs font-medium rounded-xl border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover disabled:opacity-50 disabled:cursor-not-allowed transition-colors active:scale-[0.98]"
            >
              <SignalIcon className="h-3.5 w-3.5 mr-1.5" />
              {isTesting ? i18nService.t('testing') : i18nService.t('testConnection')}
            </button>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <h3 className="text-xs font-medium dark:text-claude-darkText text-claude-text">
                {i18nService.t('availableModels')}
              </h3>
              <button
                type="button"
                onClick={handleAddModel}
                className="inline-flex items-center text-xs text-claude-accent hover:text-claude-accentHover"
              >
                <PlusCircleIcon className="h-3.5 w-3.5 mr-1" />
                {i18nService.t('addModel')}
              </button>
            </div>

            {/* Models List */}
            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {providers[activeProvider].models?.map(model => (
                <div
                  key={model.id}
                  className="dark:bg-claude-darkSurface/50 bg-claude-surface/50 p-2 rounded-xl dark:border-claude-darkBorder border-claude-border border transition-colors hover:border-claude-accent group"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-1.5">
                      <span className="dark:text-claude-darkText text-claude-text font-medium text-xs">{model.name}</span>
                    </div>
                    <div className="flex items-center space-x-1">
                      <span className="text-xs px-1.5 py-0.5 bg-claude-surfaceHover dark:bg-claude-darkSurfaceHover rounded-md dark:text-claude-darkTextSecondary text-claude-textSecondary">{model.id}</span>
                      {model.supportsImage && (
                        <span className="text-xs px-1.5 py-0.5 rounded-md bg-claude-accent/10 text-claude-accent">
                          {i18nService.t('imageInput')}
                        </span>
                      )}
                      {model.isSmallModel && (
                        <span className="text-xs px-1.5 py-0.5 rounded-md bg-claude-success/10 text-claude-success">
                          {i18nService.t('smallModel')}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleEditModel(model.id, model.name, model.supportsImage, model.isSmallModel)}
                        className="p-0.5 dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-accent opacity-0 group-hover:opacity-100 transition-opacity"
                      >
                        <PencilIcon className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteModel(model.id)}
                        className="p-0.5 dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity"
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}

              {(!providers[activeProvider].models || providers[activeProvider].models.length === 0) && (
                <div className="dark:bg-claude-darkSurface/20 bg-claude-surface/20 p-2.5 rounded-xl border dark:border-claude-darkBorder/50 border-claude-border/50 text-center">
                  <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{i18nService.t('noModelsAvailable')}</p>
                  <button
                    type="button"
                    onClick={handleAddModel}
                    className="mt-1.5 inline-flex items-center text-xs font-medium text-claude-accent hover:text-claude-accentHover"
                  >
                    <PlusCircleIcon className="h-3 w-3 mr-1" />
                    {i18nService.t('addFirstModel')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
        </div>
        )}

        {subTab === 'cli' && (
          <div className="max-w-2xl space-y-4">
            <p className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('modelCliDesc')}
            </p>
            {CLI_PANEL_ITEMS.map((item) => {
              const status = cliStatus[item.bin];
              const detail = cliDetail[item.bin];
              const detected = !!status.path;
              const open = openCli === item.bin;
              return (
                <div key={item.bin} className="border rounded-xl dark:border-claude-darkBorder border-claude-border overflow-hidden">
                  {/* 已检测的卡片点击头部展开详情（版本/路径/默认模型/配置文件） */}
                  <button
                    type="button"
                    disabled={!detected}
                    onClick={() => setOpenCli(open ? null : item.bin)}
                    className={`w-full flex items-center justify-between gap-3 p-4 text-left ${
                      detected
                        ? 'cursor-pointer hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors'
                        : 'cursor-default'
                    }`}
                  >
                    <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text">{item.label}</h4>
                    <span className="inline-flex items-center gap-2">
                      <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium ${
                        detected
                          ? 'bg-green-500/10 text-green-600 dark:text-green-400'
                          : 'bg-red-500/10 text-red-600 dark:text-red-400'
                      }`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${detected ? 'bg-green-500' : 'bg-red-500'}`} />
                        {detected ? i18nService.t('modelCliDetected') : i18nService.t('modelCliNotDetected')}
                      </span>
                      {detected && (
                        <ChevronDownIcon
                          className={`h-4 w-4 dark:text-claude-darkTextSecondary text-claude-textSecondary transition-transform ${open ? 'rotate-180' : ''}`}
                        />
                      )}
                    </span>
                  </button>
                  {detected ? (
                    open ? (
                      <div className="px-4 pb-4 pt-3 space-y-1.5 border-t dark:border-claude-darkBorder border-claude-border">
                        <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                          {i18nService.t('modelCliVersion')}：{status.version || '—'}
                        </p>
                        <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                          {i18nService.t('modelCliPath')}：<span className="font-mono break-all">{status.path}</span>
                        </p>
                        <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                          {i18nService.t('modelCliModel')}：{detail.model || i18nService.t('modelCliModelUnset')}
                        </p>
                        {detail.configPath && (
                          <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                            {i18nService.t('modelCliConfigFile')}：<span className="font-mono break-all">{detail.configPath}</span>
                          </p>
                        )}
                        <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary pt-1.5">
                          {i18nService.t('modelCliEnvOverride')}：<span className="font-mono">{item.envVar}</span>
                        </p>
                      </div>
                    ) : (
                      <div className="px-4 pb-4 space-y-1">
                        {status.version && (
                          <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                            {i18nService.t('modelCliVersion')}：{status.version}
                          </p>
                        )}
                      </div>
                    )
                  ) : (
                    <p className="px-4 pb-4 text-xs text-red-600 dark:text-red-400">
                      {i18nService.t('modelCliMissingHint').replace('{name}', item.label).replace('{env}', item.envVar)}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 连接测试结果弹窗（Settings 内嵌套层：fixed 全屏 + modal-backdrop + z-[60]） */}
      {isTestResultModalOpen && testResult && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center modal-backdrop px-4"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={i18nService.t('connectionTestResult')}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl dark:bg-claude-darkSurface bg-claude-bg dark:border-claude-darkBorder border-claude-border border shadow-modal p-4"
          >
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-semibold dark:text-claude-darkText text-claude-text">
                {i18nService.t('connectionTestResult')}
              </h4>
              <button
                type="button"
                onClick={() => setIsTestResultModalOpen(false)}
                className="p-1.5 dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text rounded-lg dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              <span>{providerMeta[testResult.provider]?.label ?? testResult.provider}</span>
              <span className="text-xs">•</span>
              <span className={`inline-flex items-center gap-1 ${testResult.success ? 'text-claude-success' : 'text-claude-error'}`}>
                {testResult.success ? (
                  <CheckCircleIcon className="h-4 w-4" />
                ) : (
                  <XCircleIcon className="h-4 w-4" />
                )}
                {testResult.success ? i18nService.t('connectionSuccess') : i18nService.t('connectionFailed')}
              </span>
            </div>

            <p className="mt-3 text-xs leading-5 dark:text-claude-darkText text-claude-text whitespace-pre-wrap break-words max-h-56 overflow-y-auto">
              {testResult.message}
            </p>

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setIsTestResultModalOpen(false)}
                className="px-3 py-1.5 text-xs font-medium rounded-xl border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors active:scale-[0.98]"
              >
                {i18nService.t('close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 添加/编辑模型弹窗（Settings 内嵌套层：fixed 全屏 + modal-backdrop + z-[60]） */}
      {(isAddingModel || isEditingModel) && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center modal-backdrop px-4"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isEditingModel ? i18nService.t('editModel') : i18nService.t('addNewModel')}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleModelDialogKeyDown}
            className="w-full max-w-md rounded-2xl dark:bg-claude-darkSurface bg-claude-bg dark:border-claude-darkBorder border-claude-border border shadow-modal p-4"
          >
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-semibold dark:text-claude-darkText text-claude-text">
                {isEditingModel ? i18nService.t('editModel') : i18nService.t('addNewModel')}
              </h4>
              <button
                type="button"
                onClick={handleCancelModelEdit}
                className="p-1.5 dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text rounded-lg dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>

            {modelFormError && (
              <p className="mb-3 text-xs text-claude-error">
                {modelFormError}
              </p>
            )}

            <div className="space-y-3">
              {activeProvider === 'ollama' ? (
                <>
                  <div>
                    <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                      {i18nService.t('ollamaModelName')}
                    </label>
                    <input
                      autoFocus
                      type="text"
                      value={newModelId}
                      onChange={(e) => {
                        setNewModelId(e.target.value);
                        if (!newModelName || newModelName === newModelId) {
                          setNewModelName(e.target.value);
                        }
                        if (modelFormError) {
                          setModelFormError(null);
                        }
                      }}
                      className="block w-full rounded-xl bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-xs"
                      placeholder={i18nService.t('ollamaModelNamePlaceholder')}
                    />
                    <p className="mt-1 text-xs dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
                      {i18nService.t('ollamaModelNameHint')}
                    </p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                      {i18nService.t('ollamaDisplayName')}
                    </label>
                    <input
                      type="text"
                      value={newModelName === newModelId ? '' : newModelName}
                      onChange={(e) => {
                        setNewModelName(e.target.value || newModelId);
                        if (modelFormError) {
                          setModelFormError(null);
                        }
                      }}
                      className="block w-full rounded-xl bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-xs"
                      placeholder={i18nService.t('ollamaDisplayNamePlaceholder')}
                    />
                    <p className="mt-1 text-xs dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
                      {i18nService.t('ollamaDisplayNameHint')}
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                      {i18nService.t('modelName')}
                    </label>
                    <input
                      autoFocus
                      type="text"
                      value={newModelName}
                      onChange={(e) => {
                        setNewModelName(e.target.value);
                        if (modelFormError) {
                          setModelFormError(null);
                        }
                      }}
                      className="block w-full rounded-xl bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-xs"
                      placeholder="GPT-4"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                      {i18nService.t('modelId')}
                    </label>
                    <input
                      type="text"
                      value={newModelId}
                      onChange={(e) => {
                        setNewModelId(e.target.value);
                        if (modelFormError) {
                          setModelFormError(null);
                        }
                      }}
                      className="block w-full rounded-xl bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-xs"
                      placeholder="gpt-4"
                    />
                  </div>
                </>
              )}
              <div className="flex items-center space-x-4">
                <div className="flex items-center space-x-2">
                  <input
                    id={`${activeProvider}-supportsImage`}
                    type="checkbox"
                    checked={newModelSupportsImage}
                    onChange={(e) => setNewModelSupportsImage(e.target.checked)}
                    className="h-3.5 w-3.5 text-claude-accent focus:ring-claude-accent dark:bg-claude-darkSurface bg-claude-surface border-claude-border dark:border-claude-darkBorder rounded"
                  />
                  <label
                    htmlFor={`${activeProvider}-supportsImage`}
                    className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary"
                  >
                    {i18nService.t('supportsImageInput')}
                  </label>
                </div>
                <div className="flex items-center space-x-2">
                  <input
                    id={`${activeProvider}-isSmallModel`}
                    type="checkbox"
                    checked={newModelIsSmallModel}
                    onChange={(e) => setNewModelIsSmallModel(e.target.checked)}
                    className="h-3.5 w-3.5 text-claude-accent focus:ring-claude-accent dark:bg-claude-darkSurface bg-claude-surface border-claude-border dark:border-claude-darkBorder rounded"
                  />
                  <label
                    htmlFor={`${activeProvider}-isSmallModel`}
                    className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary"
                  >
                    {i18nService.t('smallModel')}
                  </label>
                </div>
              </div>
            </div>

            <div className="flex justify-end space-x-2 mt-4">
              <button
                type="button"
                onClick={handleCancelModelEdit}
                className="px-3 py-1.5 text-xs dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover rounded-lg border dark:border-claude-darkBorder border-claude-border"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={handleSaveNewModel}
                className="px-3 py-1.5 text-xs text-white bg-claude-accent hover:bg-claude-accentHover rounded-lg active:scale-[0.98]"
              >
                {i18nService.t('save')}
              </button>
            </div>
          </div>
        </div>
      )}
      {passwordDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" role="dialog" aria-modal="true" aria-label={i18nService.t(passwordDialog.mode === 'export' ? 'export' : 'import')}>
          <form
            className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl dark:bg-claude-darkSurface"
            onSubmit={(event) => { event.preventDefault(); submitPasswordDialog(); }}
          >
            <label htmlFor="providers-transfer-password" className="block text-sm text-claude-text dark:text-claude-darkText">
              {i18nService.t(passwordDialog.mode === 'export' ? 'providersExportPasswordPrompt' : 'providersImportPasswordPrompt')}
            </label>
            <input
              id="providers-transfer-password"
              type="password"
              autoFocus
              autoComplete="off"
              value={transferPassword}
              onChange={(event) => { setTransferPassword(event.target.value); setTransferPasswordError(false); }}
              className="mt-3 w-full rounded-lg border border-claude-border p-2 text-claude-text dark:border-claude-darkBorder dark:bg-claude-darkSurfaceMuted dark:text-claude-darkText"
            />
            {transferPasswordError && <p className="mt-2 text-sm text-red-600" role="alert">{i18nService.t('providersPasswordRequired')}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => { setPasswordDialog(null); setTransferPassword(''); }} className="rounded-lg px-3 py-1.5 text-sm text-claude-text dark:text-claude-darkText">{i18nService.t('cancel')}</button>
              <button type="submit" className="rounded-lg bg-claude-accent px-3 py-1.5 text-sm text-white">{i18nService.t(passwordDialog.mode === 'export' ? 'export' : 'import')}</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
};

export default ModelTab;
