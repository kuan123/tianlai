import { useState, useEffect, useCallback } from 'react';
import { i18nService } from '../../services/i18n';
import { Toggle } from '../../components/ui/Toggle';

interface ProviderStatus { available: boolean; running: boolean; detail?: string; }
interface ToolMonitorConfig {
  tools: { claude: boolean; codex: boolean };
  port: number;
  throttleMs: number;
  templates: Record<string, string>;
  smartScript: { enabled: boolean; style: 'lively' | 'professional' | 'concise' };
  /** 提醒声音（默认开）：关=提醒只上播报框/任务卡不出声 */
  soundEnabled: boolean;
  providers: { claude: ProviderStatus; codex: ProviderStatus };
  smartScriptCooldown: number;
}

const TOOL_IDS = ['claude', 'codex'] as const;
const TOOL_LABEL_KEY: Record<string, string> = { claude: 'toolMonitorToolClaude', codex: 'toolMonitorToolCodex' };
const STYLE_KEYS = ['lively', 'professional', 'concise'] as const;

export function ToolMonitorConfigSection() {
  const [config, setConfig] = useState<ToolMonitorConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkResult, setCheckResult] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    const cfg = await (window as any).electron?.toolMonitor?.getConfig?.();
    if (cfg) setConfig(cfg);
  }, []);
  useEffect(() => { loadConfig(); }, [loadConfig]);

  const updateConfig = async (patch: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await (window as any).electron?.toolMonitor?.updateConfig?.(patch);
      if (r && r.success === false) {
        setCheckResult(r.error === 'curl-not-available'
          ? i18nService.t('toolMonitorCurlMissing')
          : `${i18nService.t('toolMonitorUpdateFail')}: ${r.error || i18nService.t('toolMonitorUnknownError')}`);
      } else {
        // 即时生效反馈：让"改动已保存"显式可见（本区块为即时保存语义，
        // 无需点保存按钮——与设置页其他开关一致）
        setCheckResult('✓ ' + i18nService.t('toolMonitorSavedNow'));
      }
      await loadConfig();
    } catch (e) {
      console.error(e);
    } finally {
      setBusy(false);
    }
  };

  const toggleTool = (id: 'claude' | 'codex') => {
    if (!config || busy) return;
    updateConfig({ tools: { ...config.tools, [id]: !config.tools[id] } });
  };

  if (!config) return null;

  const anyRunning = TOOL_IDS.some((id) => config.tools[id] && config.providers[id]?.running);
  const statusBadge = !anyRunning
    ? { text: i18nService.t('ccMonitorStatusOff'), cls: 'text-gray-400' }
    : { text: '● ' + i18nService.t('toolMonitorToolStatusRunning'), cls: 'text-green-600' };

  const providerBadge = (id: 'claude' | 'codex') => {
    if (!config.tools[id]) return { text: i18nService.t('ccMonitorStatusOff'), cls: 'text-gray-400' };
    const st = config.providers[id];
    if (!st?.available) return { text: i18nService.t('toolMonitorToolNotDetected'), cls: 'text-gray-400' };
    return st.running
      ? { text: '● ' + i18nService.t('toolMonitorToolStatusRunning'), cls: 'text-green-600' }
      : { text: '● ' + i18nService.t('toolMonitorToolStatusWarn'), cls: 'text-amber-500' };
  };

  return (
    <div className='space-y-4'>
      <div className='flex items-start justify-between'>
        <div>
          <h4 className='text-sm font-medium dark:text-claude-darkText text-claude-text'>{i18nService.t('toolMonitorTitle')}</h4>
          <p className='text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mt-1'>{i18nService.t('toolMonitorDesc')}</p>
        </div>
        <span className={'text-xs flex-shrink-0 ml-3 ' + statusBadge.cls}>{statusBadge.text}</span>
      </div>

      {/* 工具卡片（总开关） */}
      <div>
        <label className='text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2 block'>{i18nService.t('toolMonitorToolsTitle')}</label>
        <div className='grid grid-cols-2 gap-2'>
          {TOOL_IDS.map((id) => {
            const badge = providerBadge(id);
            return (
              <div key={id} className='rounded-lg border border-claude-border dark:border-claude-darkBorder p-3 flex flex-col gap-2'>
                <div className='flex items-center justify-between'>
                  <span className='text-sm font-medium dark:text-claude-darkText text-claude-text'>{i18nService.t(TOOL_LABEL_KEY[id])}</span>
                  <Toggle on={config.tools[id]} disabled={busy} onClick={() => toggleTool(id)} />
                </div>
                <span className={'text-xs ' + badge.cls}>{badge.text}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 事件开关已按产品决策移除：所有 hook 事件默认上报播报（静态提示，不可配置） */}
      <p className='text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary'>
        {i18nService.t('toolMonitorEventsAllOnNote')}
      </p>

      {/* 提醒声音：关=提醒静默显示（不出声），语音模式对话播报不受影响 */}
      <div className='flex items-start justify-between cursor-pointer' onClick={() => !busy && updateConfig({ soundEnabled: !config.soundEnabled })}>
        <div className='pr-3'>
          <div className='text-sm dark:text-claude-darkText text-claude-text'>{i18nService.t('toolMonitorSoundTitle')}</div>
          <p className='text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mt-0.5'>{i18nService.t('toolMonitorSoundDesc')}</p>
        </div>
        <Toggle on={config.soundEnabled} disabled={busy} onClick={() => updateConfig({ soundEnabled: !config.soundEnabled })} />
      </div>

      {/* 智能话术 */}
      <div className='flex items-start justify-between cursor-pointer' onClick={() => !busy && updateConfig({ smartScript: { ...config.smartScript, enabled: !config.smartScript.enabled } })}>
        <div className='pr-3'>
          <div className='text-sm dark:text-claude-darkText text-claude-text'>{i18nService.t('toolMonitorSmartTitle')}</div>
          <p className='text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mt-0.5'>{i18nService.t('toolMonitorSmartDesc')}</p>
          {config.smartScriptCooldown > 0 && (
            <p className='text-xs text-amber-500 mt-0.5'>{i18nService.t('toolMonitorSmartCooldown')}</p>
          )}
          <div className='flex gap-1.5 mt-1.5' onClick={(e) => e.stopPropagation()}>
            {STYLE_KEYS.map((s) => (
              <button key={s} type='button' disabled={busy}
                onClick={() => updateConfig({ smartScript: { ...config.smartScript, style: s } })}
                className={'px-2.5 py-1 text-xs rounded-full border transition-colors '
                  + (config.smartScript.style === s
                    ? 'border-claude-accent text-claude-accent'
                    : 'border-gray-300 dark:border-gray-600 text-gray-400 hover:border-gray-400')}>
                {i18nService.t('toolMonitorStyle' + s.charAt(0).toUpperCase() + s.slice(1))}
              </button>
            ))}
          </div>
        </div>
        <Toggle on={config.smartScript.enabled} disabled={busy} onClick={() => updateConfig({ smartScript: { ...config.smartScript, enabled: !config.smartScript.enabled } })} />
      </div>

      {/* 隐私模式已常开（toolMonitorIpc 强制 privacyMode=true），不再提供开关 */}

      {checkResult && <p className='text-xs text-claude-accent break-all'>{checkResult}</p>}
    </div>
  );
}
