// 新邮件虚拟人播报（三期前移）：渲染层完成摘要后回传播报文本——kind notify、
// sessionId 无任务卡归属 → 文本进全局气泡而非任务卡行2，
// TTS 播完 2s 自动清屏。
// 提醒声音开关与待办/CLI 状态播报同键同口径（avatar_config.toolMonitor.soundEnabled）。
import { isAvatarEnabled, getAvatarVoiceId, getAvatarSpeechRate, getAvatarTtsEngine } from '../avatarService';
import { showAvatar, isAvatarVisible, sendToAvatar } from '../avatarWindow';
import { getStoreOrNull } from '../appContext';

export const announceMail = (text: string): void => {
  if (!text.trim()) return;
  if (!isAvatarEnabled()) {
    console.info('[mailAnnounce] avatar disabled, skip announce:', text.slice(0, 60));
    return;
  }
  console.info('[mailAnnounce] announcing:', text.slice(0, 80));
  if (!isAvatarVisible()) {
    showAvatar();
    sendToAvatar('avatar:show');
  }
  const cfg = getStoreOrNull()?.get<Record<string, unknown>>('avatar_config') || {};
  const soundEnabled = ((cfg.toolMonitor || {}) as Record<string, unknown>).soundEnabled !== false;
  const effectiveVoiceId = getAvatarVoiceId();
  sendToAvatar('avatar:speak', {
    text,
    kind: 'notify',
    actions: null,
    voiceId: effectiveVoiceId,
    speechRate: getAvatarSpeechRate(),
    sessionId: 'mail-notify',
    ttsEngine: getAvatarTtsEngine(),
    muted: !soundEnabled,
  });
};
