// AvatarSettingsTab —「提醒」页（原「形象管理」更名）：形象基础开关 + 全屏舞台 + 外部工具监听；
// 隐私模式常开，见 toolMonitorIpc。
import React, { useEffect, useState } from 'react';
import { i18nService } from '../../services/i18n';
import { Toggle } from '../ui/Toggle';
import { ToolMonitorConfigSection } from '../../avatar/components/ToolMonitorConfigSection';
import { STAGE_BG_PRESETS, presetBgUrl, STAGE_LAYOUT_DEFAULT, type StageBackgroundConfig, type StageLayout } from '../../stage/stageBackgrounds';

// 自动隐藏等待时长选项（分钟）
const AUTO_HIDE_OPTIONS = [1, 3, 5, 10, 30, 60];

const AvatarSettingsTab: React.FC = () => {
  const [avatarEnabled, setAvatarEnabled] = useState(false);
  const [idleRandomBvh, setIdleRandomBvh] = useState(false);
  // 播报肢体动作档位（说话期随语音节奏自动比划）：off / subtle（默认）/ expressive
  const [speechGesture, setSpeechGesture] = useState<'off' | 'subtle' | 'expressive'>('subtle');
  const [autoHideEnabled, setAutoHideEnabled] = useState(true);
  const [autoHideTimeoutMin, setAutoHideTimeoutMin] = useState(3);
  // 虚拟形象大小（0.5~2.0 倍，底部中心锚点缩放；基准 150×200=100%，默认 0.7）
  const [avatarScale, setAvatarScaleState] = useState(0.7);
  // 全屏舞台（虚拟主持人）：开/关 + 背景配置 + 模型布局（即时保存，布局随背景记忆）
  const [stageOpen, setStageOpen] = useState(false);
  const [stageBackground, setStageBackground] = useState<StageBackgroundConfig>({ type: 'none' });
  const [stageLayout, setStageLayout] = useState<StageLayout>(STAGE_LAYOUT_DEFAULT);

  useEffect(() => {
    window.electron?.avatar?.getEnabled().then((enabled) => {
      setAvatarEnabled(enabled);
    });
    window.electron?.avatar?.getConfig?.().then((cfg) => {
      setIdleRandomBvh(Boolean(cfg?.idleRandomBvh));
      if (cfg?.speechGesture === 'off' || cfg?.speechGesture === 'expressive') setSpeechGesture(cfg.speechGesture);
      setAutoHideEnabled(cfg?.autoHideEnabled !== false);
      const ms = Number(cfg?.autoHideTimeoutMs);
      if (ms > 0) setAutoHideTimeoutMin(Math.max(1, Math.round(ms / 60000)));
      const scale = Number(cfg?.scale);
      // 旧版本可能保存过 >2.0 的值，主进程已按上限 2.0 截断，此处同步显示口径
      if (Number.isFinite(scale) && scale > 0) setAvatarScaleState(Math.min(scale, 2));
    });
    window.electron?.stage?.getState().then((s) => {
      setStageOpen(Boolean(s?.open));
      if (s?.background) setStageBackground(s.background);
      if (s?.layout) setStageLayout(s.layout);
    }).catch(() => { /* 拉取失败保持默认 */ });
  }, []);

  const applyStageBackground = async (bg: StageBackgroundConfig) => {
    setStageBackground(bg);
    try {
      const res = await window.electron?.stage?.setBackground(bg);
      // 主进程 normalize 后的形状回填（非法值回落 none 的自愈口径）；
      // 切换背景连带回填该背景记忆的布局（换背景=换构图）
      if (res?.background) setStageBackground(res.background);
      if (res?.layout) setStageLayout(res.layout);
    } catch (err) {
      console.error('Failed to set stage background:', err);
    }
  };

  const applyStageLayout = async (layout: StageLayout) => {
    setStageLayout(layout);
    try {
      const res = await window.electron?.stage?.setLayout(layout);
      if (res?.layout) setStageLayout(res.layout);
    } catch (err) {
      console.error('Failed to set stage layout:', err);
    }
  };

  const pickStageCustomImage = async () => {
    try {
      const res = await window.electron?.dialog?.selectFile({
        title: i18nService.t('stageBgCustom') || '自选图片…',
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
      });
      if (res?.success && res.path) {
        await applyStageBackground({ type: 'custom', customPath: res.path });
      }
    } catch (err) {
      console.error('Failed to pick stage background image:', err);
    }
  };

  return (
    <div className="space-y-8">
      {/* 虚拟形象设置模块 Panel（启用/空闲动作/自动隐藏/大小） */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        {/* Avatar Enable Section */}
        <div>
          <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-3">
            {i18nService.t('avatar') || '虚拟形象'}
          </h4>
          <label className="flex items-center justify-between cursor-pointer">
            <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('avatarEnableDesc') || '在桌面右下角显示虚拟形象，TTS播报时自动口型同步'}
            </span>
            <Toggle
              on={avatarEnabled}
              onClick={async () => {
                const next = !avatarEnabled;
                setAvatarEnabled(next);
                try {
                  await window.electron?.avatar?.setEnabled(next);
                } catch (err) {
                  console.error('Failed to toggle avatar:', err);
                  setAvatarEnabled(!next);
                }
              }}
            />
          </label>
        </div>

        {/* 虚拟形象未启用时隐藏这三项（空闲动作/自动隐藏/隐藏等待时长） */}
        {avatarEnabled && (
          <>
            {/* Idle Motion Mode Section */}
            <div className="mt-6">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
                  {i18nService.t('avatarIdleRandomBvh') || '空闲随机动作轮播（默认站立不动）'}
                </span>
                <Toggle
                  on={idleRandomBvh}
                  onClick={async () => {
                    const next = !idleRandomBvh;
                    setIdleRandomBvh(next);
                    try {
                      await window.electron?.avatar?.updateConfig?.({ idleRandomBvh: next });
                    } catch (err) {
                      console.error('Failed to toggle idle random bvh:', err);
                      setIdleRandomBvh(!next);
                    }
                  }}
                />
              </label>
            </div>

            {/* Speech Gesture Level Section（说话期肢体动作：随语音节奏在句首触发） */}
            <div className="mt-6">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
                  {i18nService.t('avatarSpeechGesture') || '播报肢体动作'}
                </span>
                <select
                  value={speechGesture}
                  onChange={async (e) => {
                    const next = e.target.value as 'off' | 'subtle' | 'expressive';
                    setSpeechGesture(next);
                    try {
                      await window.electron?.avatar?.updateConfig?.({ speechGesture: next });
                    } catch (err) {
                      console.error('Failed to set speech gesture level:', err);
                    }
                  }}
                  className="px-3 py-1.5 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset text-claude-text dark:text-claude-darkText"
                >
                  <option value="off">{i18nService.t('avatarSpeechGestureOff') || '关闭'}</option>
                  <option value="subtle">{i18nService.t('avatarSpeechGestureSubtle') || '轻微（默认）'}</option>
                  <option value="expressive">{i18nService.t('avatarSpeechGestureExpressive') || '明显'}</option>
                </select>
              </label>
            </div>

            {/* Auto-hide Section */}
            <div className="mt-6 space-y-3">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
                  {i18nService.t('avatarAutoHide') || '无交互自动隐藏（超时挥手后隐藏）'}
                </span>
                <Toggle
                  on={autoHideEnabled}
                  onClick={async () => {
                    const next = !autoHideEnabled;
                    setAutoHideEnabled(next);
                    try {
                      await window.electron?.avatar?.updateConfig?.({ autoHideEnabled: next });
                    } catch (err) {
                      console.error('Failed to toggle avatar auto-hide:', err);
                      setAutoHideEnabled(!next);
                    }
                  }}
                />
              </label>
              <label className={`flex items-center justify-between ${autoHideEnabled ? 'cursor-pointer' : 'opacity-40 pointer-events-none'}`}>
                <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
                  {i18nService.t('avatarAutoHideTimeout') || '自动隐藏前等待'}
                </span>
                <select
                  value={autoHideTimeoutMin}
                  onChange={async (e) => {
                    const min = parseInt(e.target.value, 10) || 3;
                    setAutoHideTimeoutMin(min);
                    try {
                      await window.electron?.avatar?.updateConfig?.({ autoHideTimeoutMs: min * 60000 });
                    } catch (err) {
                      console.error('Failed to set auto-hide timeout:', err);
                    }
                  }}
                  className="px-3 py-1.5 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset text-claude-text dark:text-claude-darkText"
                >
                  {AUTO_HIDE_OPTIONS.map((min) => (
                    <option key={min} value={min}>
                      {min >= 60 ? i18nService.t('avatarAutoHideHour') : `${min}${i18nService.t('avatarMinuteShort')}`}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Avatar Size Section（底部中心锚点缩放，角色脚底位置不动） */}
            <div className="mt-6">
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
                  {i18nService.t('avatarSize') || '虚拟形象大小'}
                </span>
                <span className="text-sm tabular-nums dark:text-claude-darkText text-claude-text w-12 text-right">
                  {Math.round(avatarScale * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={avatarScale}
                onChange={async (e) => {
                  const v = parseFloat(e.target.value);
                  if (!Number.isFinite(v)) return;
                  setAvatarScaleState(v);
                  try {
                    await window.electron?.avatar?.setScale?.(v);
                  } catch (err) {
                    console.error('Failed to set avatar scale:', err);
                  }
                }}
                className="w-full accent-claude-accent cursor-pointer"
              />
              <div className="flex justify-between text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary mt-1">
                <span>50%</span>
                <span>100%</span>
                <span>150%</span>
                <span>200%</span>
              </div>
            </div>
          </>
        )}
      </div>

      {/* 全屏舞台（虚拟主持人）Panel：开/关 + 背景设置（即时保存，无页脚） */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-3">
          {i18nService.t('stagePanelTitle') || '全屏舞台（虚拟主持人）'}
        </h4>
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {i18nService.t('stageOpenHint') || '主屏全屏展示当前 VRM 形象，支持背景图与字幕条；打开期间桌宠自动隐藏，仅播报语音交互内容'}
          </span>
          <button
            type="button"
            onClick={async () => {
              try {
                await window.electron?.stage?.toggle();
                setStageOpen((v) => !v);
              } catch (err) {
                console.error('Failed to toggle stage:', err);
              }
            }}
            className="shrink-0 px-4 py-1.5 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset text-claude-text dark:text-claude-darkText hover:opacity-80 cursor-pointer"
          >
            {stageOpen ? (i18nService.t('stageExit') || '退出舞台') : (i18nService.t('stageOpen') || '打开舞台')}
          </button>
        </div>

        {/* 背景设置：无背景 / 预设缩略图 / 自选图片 */}
        {avatarEnabled && (
          <div className="mt-6">
            <div className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
              {i18nService.t('stageBackground') || '舞台背景'}
            </div>
            <div className="flex items-start gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => applyStageBackground({ type: 'none' })}
                className={`w-28 rounded-lg border overflow-hidden cursor-pointer ${stageBackground.type === 'none' ? 'border-claude-accent dark:border-claude-accent ring-1 ring-claude-accent' : 'border-claude-border dark:border-claude-darkBorder'}`}
                title={i18nService.t('stageBgNone') || '无背景'}
              >
                <div className="h-16 w-full bg-[#101014] flex items-center justify-center text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
                  {i18nService.t('stageBgNone') || '无背景'}
                </div>
              </button>
              {STAGE_BG_PRESETS.map((p) => {
                const selected = stageBackground.type === 'preset' && stageBackground.presetId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyStageBackground({ type: 'preset', presetId: p.id })}
                    className={`w-28 rounded-lg border overflow-hidden cursor-pointer ${selected ? 'border-claude-accent dark:border-claude-accent ring-1 ring-claude-accent' : 'border-claude-border dark:border-claude-darkBorder'}`}
                    title={i18nService.getLanguage() === 'en' ? p.en : p.zh}
                  >
                    <img src={presetBgUrl(p.file)} alt={p.zh} className="h-16 w-full object-cover" />
                    <div className="px-1 py-1 text-xs text-center truncate dark:text-claude-darkTextSecondary text-claude-textSecondary">
                      {i18nService.getLanguage() === 'en' ? p.en : p.zh}
                    </div>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={pickStageCustomImage}
                className={`w-28 rounded-lg border overflow-hidden cursor-pointer ${stageBackground.type === 'custom' ? 'border-claude-accent dark:border-claude-accent ring-1 ring-claude-accent' : 'border-claude-border dark:border-claude-darkBorder'}`}
                title={i18nService.t('stageBgCustom') || '自选图片…'}
              >
                <div className="h-16 w-full bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset flex items-center justify-center text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary px-2 text-center break-all">
                  {stageBackground.type === 'custom' && stageBackground.customPath
                    ? (stageBackground.customPath.split(/[\\/]/).pop() || i18nService.t('stageBgCustom') || '自选图片…')
                    : (i18nService.t('stageBgCustom') || '自选图片…')}
                </div>
              </button>
            </div>
          </div>
        )}

        {/* 模型布局：舞台内直接拖动/滚轮缩放，此处滑杆微调；布局随背景分别记忆 */}
        {avatarEnabled && (
          <div className="mt-6 space-y-4">
            <div className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('stageLayout') || '模型布局'}
            </div>
            <div className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
              {i18nService.t('stageLayoutHint') || '舞台内可直接拖动模型、滚轮缩放；布局随背景分别记忆，换背景自动切换构图'}
            </div>
            {([
              { key: 'x', min: 0, label: i18nService.t('stageLayoutX') || '水平位置', value: Math.round(stageLayout.x * 100) },
              { key: 'y', min: 0, label: i18nService.t('stageLayoutY') || '垂直位置（脚底）', value: Math.round(stageLayout.y * 100) },
              { key: 'h', min: 10, label: i18nService.t('stageLayoutSize') || '模型大小', value: Math.round(stageLayout.h * 100) },
            ] as const).map((item) => (
              <div key={item.key}>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {item.label}
                  </span>
                  <span className="text-sm tabular-nums dark:text-claude-darkText text-claude-text w-12 text-right">
                    {item.value}%
                  </span>
                </div>
                <input
                  type="range"
                  min={item.min}
                  max={100}
                  step={1}
                  value={item.value}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    if (!Number.isFinite(v)) return;
                    applyStageLayout({ ...stageLayout, [item.key]: v / 100 });
                  }}
                  className="w-full accent-claude-accent cursor-pointer"
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 外部工具监听模块 Panel */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        <ToolMonitorConfigSection />
      </div>
    </div>
  );
};

export default AvatarSettingsTab;
