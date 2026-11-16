import React from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { RootState } from '../store';
import { ChevronDownIcon, CheckIcon } from '@heroicons/react/24/outline';
import { setSelectedModel, isSameModelIdentity, getModelIdentityKey } from '../store/slices/modelSlice';
import { setAgents, setCurrentAgentId, updateAgentInList } from '../store/slices/agentSlice';
import { agentService } from '../services/agent';
import { i18nService } from '../services/i18n';
import type { AgentConfig, AgentRuntime } from '../types/agent';

/**
 * 统一的"模型 + 运行时"选择器（对话框内一级控件）。
 *
 * 列表 = 设置中配置的多个模型（Agent SDK 运行时）+ 本机 CLI（Claude Code / Codex）：
 * - 选模型：写入当前选中模型；若当前 runtime 不是 agent-sdk，则切回 agent-sdk
 * - 选本机 CLI：写回当前 agent 的 runtime 字段（CLI 复用自带登录与模型）
 */

interface CliStatusState {
  claude: { path: string | null; version: string | null };
  codex: { path: string | null; version: string | null };
}

const EMPTY_CLI_STATUS: CliStatusState = {
  claude: { path: null, version: null },
  codex: { path: null, version: null },
};

const CLI_OPTIONS: { value: AgentRuntime; label: string; bin: 'claude' | 'codex' }[] = [
  { value: 'claude', label: 'Claude CLI', bin: 'claude' },
  { value: 'codex', label: 'Codex CLI', bin: 'codex' },
];

interface ModelSelectorProps {
  dropdownDirection?: 'up' | 'down';
}

const ModelSelector: React.FC<ModelSelectorProps> = ({ dropdownDirection = 'down' }) => {
  const dispatch = useDispatch();
  const [isOpen, setIsOpen] = React.useState(false);
  const [switching, setSwitching] = React.useState(false);
  const [cliStatus, setCliStatus] = React.useState<CliStatusState>(EMPTY_CLI_STATUS);
  // 切换失败提示（6s 自清）：此前所有失败被空 catch 吞掉——「点了没反应」无从排查
  const [switchError, setSwitchError] = React.useState<string | null>(null);
  const switchErrorTimer = React.useRef<number | null>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);

  const selectedModel = useSelector((state: RootState) => state.model.selectedModel);
  const availableModels = useSelector((state: RootState) => state.model.availableModels);
  const agents = useSelector((state: RootState) => state.agent.agents);
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const currentAgent = agents.find(a => a.id === currentAgentId) ?? agents[0];
  const runtime: AgentRuntime = currentAgent?.runtime ?? 'agent-sdk';

  // 挂载时及下拉开关时探测本机 CLI 状态（主进程有缓存，重复探测开销极小）
  React.useEffect(() => {
    let cancelled = false;
    agentService.getCliStatus().then(status => {
      if (!cancelled) setCliStatus(status);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isOpen]);

  // agents 空列表自愈：启动一次性加载失败会让 CLI 项静默点击无反应（无 agent 可写
  // runtime），下拉打开时补拉；已有数据不覆盖（避免踩掉并发的实体更新）
  React.useEffect(() => {
    if (!isOpen || agents.length > 0) return;
    let cancelled = false;
    agentService.listAgents().then((list) => {
      if (cancelled || list.length === 0) return;
      dispatch(setAgents(list));
      const def = list.find(a => a.isDefault) ?? list[0];
      if (def && !currentAgentId) dispatch(setCurrentAgentId(def.id));
    }).catch((error) => console.error('[ModelSelector] agent list reload on open failed:', error));
    return () => { cancelled = true; };
  }, [isOpen, agents.length, currentAgentId, dispatch]);

  React.useEffect(() => () => {
    if (switchErrorTimer.current) window.clearTimeout(switchErrorTimer.current);
  }, []);

  const showSwitchError = (message: string) => {
    setSwitchError(message);
    if (switchErrorTimer.current) window.clearTimeout(switchErrorTimer.current);
    switchErrorTimer.current = window.setTimeout(() => setSwitchError(null), 6000);
  };

  // 点击外部区域关闭下拉框
  React.useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const handleModelSelect = async (model: typeof availableModels[0]) => {
    dispatch(setSelectedModel(model));
    setIsOpen(false);
    // 从 CLI 切回模型时，恢复 agent-sdk 运行时
    if (runtime !== 'agent-sdk' && currentAgent && !switching) {
      setSwitching(true);
      try {
        const updated = await agentService.updateAgent(currentAgent.id, { runtime: 'agent-sdk' });
        dispatch(updateAgentInList(updated));
      } catch (error) {
        console.error('[ModelSelector] restore agent-sdk runtime failed:', error);
        showSwitchError(`${i18nService.t('modelSelectorSwitchFailed')}${error instanceof Error ? error.message : String(error)}`);
      } finally {
        setSwitching(false);
      }
    }
  };

  /** 切换目标 agent：redux 列表为空（启动加载失败/时序竞态）时补拉自愈，仍无则报错而非静默 */
  const resolveAgentWithSelfHeal = async (): Promise<AgentConfig | null> => {
    if (currentAgent) return currentAgent;
    try {
      const list = await agentService.listAgents();
      if (list.length > 0) {
        dispatch(setAgents(list));
        const def = list.find(a => a.isDefault) ?? list[0];
        if (def && !currentAgentId) dispatch(setCurrentAgentId(def.id));
        return list.find(a => a.id === currentAgentId) ?? def;
      }
    } catch (error) {
      console.error('[ModelSelector] agent list reload failed:', error);
    }
    return null;
  };

  const handleCliSelect = async (next: AgentRuntime) => {
    setIsOpen(false);
    if (switching) return;
    if (currentAgent && next === runtime) return;
    setSwitching(true);
    try {
      const target = currentAgent ?? await resolveAgentWithSelfHeal();
      if (!target) {
        showSwitchError(i18nService.t('modelSelectorNoAgent'));
        return;
      }
      // 自愈拉到的 agent 可能已是目标 runtime（列表为空期间点击同值）
      if (next !== (target.runtime ?? 'agent-sdk')) {
        const updated = await agentService.updateAgent(target.id, { runtime: next });
        dispatch(updateAgentInList(updated));
      }
    } catch (error) {
      console.error('[ModelSelector] switch CLI runtime failed:', error);
      showSwitchError(`${i18nService.t('modelSelectorSwitchFailed')}${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSwitching(false);
    }
  };

  // 当前按钮展示：agent-sdk 显示选中模型名；CLI 显示 CLI 名 + 探测状态点
  const activeCli = CLI_OPTIONS.find(o => o.value === runtime);
  const activeCliOk = activeCli ? !!cliStatus[activeCli.bin].path : false;
  const buttonLabel = activeCli ? activeCli.label : (availableModels.length > 0
    ? selectedModel.name
    : i18nService.t('modelSelectorNoModel'));

  const dropdownPositionClass = dropdownDirection === 'up'
    ? 'bottom-full mb-1'
    : 'top-full mt-1';

  return (
    <div ref={containerRef} className="relative cursor-pointer">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className={`flex items-center space-x-2 px-3 py-1.5 rounded-lg dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover dark:text-claude-darkText text-claude-text transition-colors cursor-pointer ${isOpen ? 'dark:bg-claude-darkSurfaceHover bg-claude-surfaceHover' : ''}`}
      >
        {activeCli && (
          <span
            className={`h-1.5 w-1.5 rounded-full ${activeCliOk ? 'bg-green-500' : 'bg-red-500'}`}
            title={activeCliOk ? cliStatus[activeCli.bin].version ?? i18nService.t('modelSelectorDetected') : i18nService.t('modelSelectorNotDetected')}
          />
        )}
        <span className="font-medium text-sm max-w-[180px] truncate">{buttonLabel}</span>
        <ChevronDownIcon className={`h-4 w-4 dark:text-claude-darkTextSecondary text-claude-textSecondary transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div className={`absolute ${dropdownPositionClass} w-60 dark:bg-claude-darkSurface bg-claude-surface rounded-lg popover-enter shadow-popover z-50 dark:border-claude-darkBorder border-claude-border border overflow-hidden`}>
          <div className="max-h-80 overflow-y-auto">
            {/* 模型（Agent SDK） */}
            {availableModels.map((model) => (
              <button
                key={getModelIdentityKey(model)}
                type="button"
                disabled={switching}
                onClick={() => { void handleModelSelect(model); }}
                className={`w-full px-3 py-2 text-left dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover flex items-center justify-between transition-colors ${
                  runtime === 'agent-sdk' && isSameModelIdentity(model, selectedModel) ? 'dark:bg-claude-darkSurfaceHover/50 bg-claude-surfaceHover/50' : ''
                }`}
              >
                <div className="flex flex-col min-w-0">
                  <span className="text-sm truncate">{model.name}</span>
                  {model.provider && (
                    <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary truncate">{model.provider}</span>
                  )}
                </div>
                {runtime === 'agent-sdk' && isSameModelIdentity(model, selectedModel) && (
                  <CheckIcon className="h-4 w-4 text-claude-accent shrink-0" />
                )}
              </button>
            ))}

            {/* 本机 CLI */}
            <div className="px-3 pt-2 pb-1 text-xs font-semibold uppercase tracking-wide dark:text-claude-darkTextSecondary text-claude-textSecondary">
              本机
            </div>
            {CLI_OPTIONS.map(opt => {
              const isActive = opt.value === runtime;
              const optStatus = cliStatus[opt.bin];
              const optOk = !!optStatus.path;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={switching}
                  onClick={() => { void handleCliSelect(opt.value); }}
                  className={`w-full px-4 py-2.5 text-left dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover flex items-center justify-between gap-2 transition-colors ${isActive ? 'dark:bg-claude-darkSurfaceHover/50 bg-claude-surfaceHover/50' : ''}`}
                >
                  <div className="flex flex-col min-w-0">
                    <span className="text-sm">{opt.label}</span>
                    <span className={`text-xs truncate ${optOk ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                      {optOk ? `✓ ${optStatus.version ?? '已安装'}` : '✗ 未检测到，需安装或设 TIANLAI_*_PATH'}
                    </span>
                  </div>
                  {isActive && <CheckIcon className="h-4 w-4 text-claude-accent shrink-0" />}
                </button>
              );
            })}
          </div>

          {/* 当前选中 CLI 的路径信息 */}
          {activeCli && (
            <div className="border-t dark:border-claude-darkBorder border-claude-border px-3 py-2">
              {activeCliOk ? (
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">路径：{cliStatus[activeCli.bin].path}</span>
                  {cliStatus[activeCli.bin].version && (
                    <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">版本：{cliStatus[activeCli.bin].version}</span>
                  )}
                </div>
              ) : (
                <span className="text-xs text-red-600 dark:text-red-400">
                  未检测到 {activeCli.bin} CLI。请安装该 CLI，或设置环境变量 {activeCli.bin === 'claude' ? 'TIANLAI_CLAUDE_PATH' : 'TIANLAI_CODEX_PATH'} 指向其可执行文件。
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* 切换失败提示：与下拉同向弹出（失败时下拉已收起，不重叠） */}
      {switchError && (
        <div className={`absolute ${dropdownDirection === 'up' ? 'bottom-full mb-1' : 'top-full mt-1'} left-0 z-50 max-w-[280px] rounded-lg bg-red-500/90 text-white text-xs px-2.5 py-1.5 shadow-popover whitespace-normal`}>
          {switchError}
        </div>
      )}
    </div>
  );
};

export default ModelSelector;
