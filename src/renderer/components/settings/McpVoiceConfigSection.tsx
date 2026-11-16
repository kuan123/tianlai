import React, { useState, useEffect, useRef } from 'react';
import { i18nService } from '../../services/i18n';
import { Toggle } from '../ui/Toggle';
import { ClipboardDocumentIcon, ClipboardDocumentCheckIcon, ArrowPathIcon } from '@heroicons/react/24/outline';

/** 复制文本到剪贴板（navigator.clipboard 优先，execCommand 兜底） */
const copyText = async (text: string): Promise<boolean> => {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* ignore */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
};

type VoiceMcpToolState = {
  key: string;
  name: string;
  targetPath: string;
  needNode: boolean;
  snippet: string;
  enabled: boolean;
};

type VoiceMcpState = {
  enabled: boolean;
  port: number;
  token: string;
  running: boolean;
  error: string | null;
  bridgePath: string;
  tools: VoiceMcpToolState[];
};

const maskedToken = (token: string): string =>
  token.length > 12 ? `${token.slice(0, 6)}…${token.slice(-4)}` : token;

const TOOL_DOCS: { name: string; docKey: string }[] = [
  { name: 'search_voice_history', docKey: 'vmToolSearchHistory' },
  { name: 'get_day_records', docKey: 'vmToolGetDay' },
  { name: 'get_record', docKey: 'vmToolGetRecord' },
  { name: 'list_matters', docKey: 'vmToolListMatters' },
  { name: 'get_matter', docKey: 'vmToolGetMatter' },
];

/**
 * 本地语音 MCP 服务设置：启用开关 / 端口 / 令牌 / 工具说明 / 各 AI 工具接入配置（独立开关，
 * 开启自动写入对应工具配置文件、关闭自动移除我们写入的那一段）。
 * 与 Agent 的 MCP 配置（window.electron.mcp）无关，此处走 voiceMcp 命名空间。
 */
const McpVoiceConfigSection: React.FC = () => {
  const [state, setState] = useState<VoiceMcpState | null>(null);
  const [portDraft, setPortDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toolBusy, setToolBusy] = useState<string | null>(null);
  const [toolErrors, setToolErrors] = useState<Record<string, string>>({});
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        let s = await window.electron.voiceMcp.getState();
        // 尚无令牌时立即生成一个，保证下方配置片段始终完整可用
        if (!s.token) {
          await window.electron.voiceMcp.regenerateToken();
          s = await window.electron.voiceMcp.getState();
        }
        setState(s);
        setPortDraft(String(s.port));
      } catch { /* ignore */ }
    })();
  }, []);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const refresh = async () => {
    try {
      const s = await window.electron.voiceMcp.getState();
      setState(s);
      setPortDraft(String(s.port));
    } catch { /* ignore */ }
  };

  const handleToggle = async () => {
    if (!state || busy) return;
    setBusy(true);
    try {
      await window.electron.voiceMcp.setConfig({ enabled: !state.enabled });
      await refresh();
    } catch { /* ignore */ }
    finally { setBusy(false); }
  };

  const handleApplyPort = async () => {
    if (!state || busy) return;
    const port = Number(portDraft);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      setPortDraft(String(state.port));
      return;
    }
    if (port === state.port) return;
    setBusy(true);
    try {
      await window.electron.voiceMcp.setConfig({ port });
      await refresh();
    } catch { /* ignore */ }
    finally { setBusy(false); }
  };

  const handleRegenerateToken = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await window.electron.voiceMcp.regenerateToken();
      await refresh();
    } catch { /* ignore */ }
    finally { setBusy(false); }
  };

  // 工具接入开关：开启写入配置段 / 关闭移除；失败（如目标文件不可解析）就地显示错误并回滚
  const handleToolToggle = async (tool: VoiceMcpToolState) => {
    if (toolBusy) return;
    setToolBusy(tool.key);
    let errorMessage: string | null = null;
    try {
      const result = await window.electron.voiceMcp.setToolEnabled(tool.key, !tool.enabled);
      if (!result.success) {
        errorMessage = result.error ?? `setToolEnabled failed for ${tool.key}`;
      }
    } catch (e) {
      errorMessage = e instanceof Error ? e.message : String(e);
    }
    setToolErrors((prev) => {
      const next = { ...prev };
      if (errorMessage) next[tool.key] = errorMessage;
      else delete next[tool.key];
      return next;
    });
    await refresh();
    setToolBusy(null);
  };

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1500);
    }
  };

  if (!state) {
    return (
      <div className="py-12 text-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
        {i18nService.t('loading')}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* 说明 + 启用开关 + 运行状态 */}
      <div className="flex items-start justify-between gap-4">
        <p className="text-sm leading-relaxed dark:text-claude-darkTextSecondary text-claude-textSecondary">
          {i18nService.t('voiceMcpDesc')}
        </p>
        <Toggle on={state.enabled} disabled={busy} onClick={() => { void handleToggle(); }} />
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        <span className="text-sm font-medium dark:text-claude-darkText text-claude-text">{i18nService.t('voiceMcpEnable')}</span>
        {state.enabled && state.running && (
          <span className="text-xs px-2 py-0.5 rounded-full bg-green-500/10 text-green-600 dark:text-green-400">
            {i18nService.t('voiceMcpRunning')} · http://127.0.0.1:{state.port}/mcp
          </span>
        )}
        {state.enabled && !state.running && (
          <span className="text-xs px-2 py-0.5 rounded-full bg-red-500/10 text-red-600 dark:text-red-400">
            {i18nService.t('voiceMcpStartFailed')}
          </span>
        )}
        {!state.enabled && (
          <span className="text-xs px-2 py-0.5 rounded-full dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {i18nService.t('voiceMcpStopped')}
          </span>
        )}
      </div>

      {state.enabled && !state.running && state.error && (
        <div className="rounded-lg bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 px-3 py-2 text-xs text-red-600 dark:text-red-300 break-all">
          {state.error}
        </div>
      )}

      {/* 监听端口 */}
      <div>
        <label htmlFor="voice-mcp-port" className="block text-sm font-medium dark:text-claude-darkText text-claude-text mb-1">
          {i18nService.t('voiceMcpPort')}
        </label>
        <div className="flex items-center gap-3">
          <input
            id="voice-mcp-port"
            type="number"
            min={1024}
            max={65535}
            value={portDraft}
            disabled={busy}
            onChange={(e) => setPortDraft(e.target.value)}
            onBlur={() => { void handleApplyPort(); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void handleApplyPort(); } }}
            className="w-32 rounded-xl bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-xs disabled:opacity-60"
          />
          <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {i18nService.t('voiceMcpPortHint')}
          </span>
        </div>
      </div>

      {/* 访问令牌 */}
      <div>
        <label className="block text-sm font-medium dark:text-claude-darkText text-claude-text mb-1">
          {i18nService.t('voiceMcpToken')}
        </label>
        <div className="flex items-center gap-2 flex-wrap">
          <code className="rounded-lg dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted px-3 py-1.5 text-xs font-mono dark:text-claude-darkText text-claude-text break-all">
            {maskedToken(state.token)}
          </code>
          <button
            type="button"
            onClick={() => { void handleCopy('token', state.token); }}
            title={i18nService.t('copyToClipboard')}
            className="p-1.5 rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
          >
            {copiedKey === 'token' ? (
              <ClipboardDocumentCheckIcon className="h-4 w-4 text-claude-accent" />
            ) : (
              <ClipboardDocumentIcon className="h-4 w-4" />
            )}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => { void handleRegenerateToken(); }}
            className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <ArrowPathIcon className="h-3.5 w-3.5" />
            {i18nService.t('voiceMcpRegenerateToken')}
          </button>
        </div>
        <p className="mt-1 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
          {i18nService.t('voiceMcpTokenHint')}
        </p>
      </div>

      {/* 提供的 MCP 工具 */}
      <div>
        <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-2">
          {i18nService.t('voiceMcpToolsTitle')}
        </h4>
        <div className="space-y-1">
          {TOOL_DOCS.map((tool) => (
            <div
              key={tool.name}
              className="flex items-baseline gap-3 rounded-lg dark:bg-claude-darkSurfaceMuted/60 bg-claude-surfaceMuted/60 px-3 py-1.5"
            >
              <code className="text-xs font-mono text-claude-accent shrink-0">{tool.name}</code>
              <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                {i18nService.t(tool.docKey)}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* 各 AI 工具接入配置（「提醒」页同款行式：开关开启自动写入配置、关闭自动移除，不展示具体配置片段） */}
      <div>
        <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-1">
          {i18nService.t('voiceMcpConfigsTitle')}
        </h4>
        <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mb-3">
          {i18nService.t('voiceMcpConfigsHint')}
        </p>
        <div className="rounded-xl border dark:border-claude-darkBorder border-claude-border overflow-hidden divide-y dark:divide-claude-darkBorder divide-claude-border">
          {state.tools.map((tool) => (
            <div key={tool.key} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium dark:text-claude-darkText text-claude-text">{tool.name}</span>
                  {tool.needNode && (
                    <span className="text-xs px-1.5 py-0.5 rounded-md bg-claude-accent/10 text-claude-accent shrink-0">
                      {i18nService.t('voiceMcpNeedNode')}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary break-all">
                  {tool.targetPath}
                </p>
                {toolErrors[tool.key] && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-300 break-all">
                    {i18nService.t('voiceMcpToolFailed')}{toolErrors[tool.key]}
                  </p>
                )}
              </div>
              <Toggle
                on={tool.enabled}
                disabled={toolBusy === tool.key}
                onClick={() => { void handleToolToggle(tool); }}
              />
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
          {i18nService.t('voiceMcpBridgeHint')}
        </p>
      </div>
    </div>
  );
};

export default McpVoiceConfigSection;
