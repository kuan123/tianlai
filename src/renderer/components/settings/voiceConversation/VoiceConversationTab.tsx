import React from 'react';
import IntentPage from './IntentPage';

/** 「语音对话」设置页：意图识别（意图自带可选话术，动作与话术子页已并入） */
const VoiceConversationTab: React.FC = () => {
  return (
    <div className="space-y-4">
      <IntentPage />
    </div>
  );
};

export default VoiceConversationTab;
