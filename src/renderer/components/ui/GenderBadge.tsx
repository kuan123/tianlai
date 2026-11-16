import React from 'react';
import { i18nService } from '../../services/i18n';
import type { VoiceGender } from '../../../main/libs/voiceRegistry';

/** 音色性别小徽标：女=pink、男=blue、童=amber；未标注不渲染 */
export const GenderBadge: React.FC<{ gender?: VoiceGender }> = ({ gender }) => {
  const labelKey =
    gender === 'female' ? 'genderFemale' : gender === 'male' ? 'genderMale' : gender === 'child' ? 'genderChild' : null;
  if (!labelKey) return null;
  const cls =
    gender === 'female'
      ? 'bg-pink-100 text-pink-600 dark:bg-pink-900/30 dark:text-pink-400'
      : gender === 'male'
      ? 'bg-blue-100 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400'
      : 'bg-amber-100 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400';
  return <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${cls}`}>{i18nService.t(labelKey)}</span>;
};
