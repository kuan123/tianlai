import React, { useEffect, useRef, useState } from 'react';
import { configService } from '../../services/config';
import { voiceprintService } from '../../services/voiceprintService';
import { VoiceInputConfigSection } from '../../avatar/components/VoiceInputConfigSection';
import ThemedSelect from '../ui/ThemedSelect';
import { Toggle } from '../ui/Toggle';
import { i18nService } from '../../services/i18n';

interface VoiceManagerTabProps {
  noiseReductionMode: 'rnnoise' | 'browser' | 'off';
  setNoiseReductionMode: React.Dispatch<React.SetStateAction<'rnnoise' | 'browser' | 'off'>>;
  setNoticeMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setNoticeType: React.Dispatch<React.SetStateAction<'success' | 'error'>>;
}

const VoiceManagerTab: React.FC<VoiceManagerTabProps> = ({
  noiseReductionMode,
  setNoiseReductionMode,
  setNoticeMessage,
  setNoticeType,
}) => {
  // 声纹识别相关状态
  const [voiceprintEnabled, setVoiceprintEnabled] = useState(false);
  // 语音通话进入时的默认交互模式（chat 仅对话 / agent 可执行任务，默认 agent）
  const [defaultInteractionMode, setDefaultInteractionMode] = useState<'chat' | 'agent'>('agent');
  // 超时自动静默（默认开=无输入到点入睡；关=持续保持语音模式，voiceFlowService 消费）
  const [sleepTimeoutEnabled, setSleepTimeoutEnabled] = useState(true);
  const [voiceprintModelType, setVoiceprintModelType] = useState<'ge2e' | 'mfcc'>('ge2e');
  const [voiceprintThresholdMode, setVoiceprintThresholdMode] = useState<'strict' | 'standard' | 'relaxed'>('standard');
  const [voiceprintRecognitionInterval, setVoiceprintRecognitionInterval] = useState(200);
  const [voiceprintAllowAsrOnFailure, setVoiceprintAllowAsrOnFailure] = useState(true);
  const [voiceprintTemplate, setVoiceprintTemplate] = useState<{
    id: string;
    name: string;
    createdAt: number;
  } | null>(null);
  const [voiceprintRegistrationStep, setVoiceprintRegistrationStep] = useState(0);
  const [voiceprintRegistrationStatus, setVoiceprintRegistrationStatus] = useState<'idle' | 'recording' | 'processing' | 'completed' | 'error'>('idle');
  const [voiceprintGuideText, setVoiceprintGuideText] = useState('');
  const [isVoiceprintRecording, setIsVoiceprintRecording] = useState(false);
  const voiceprintRecorderRef = useRef<{ stop: () => Promise<Blob> } | null>(null); // 声纹录音器实例
  const voiceprintAudioChunksRef = useRef<Blob[]>([]); // 声纹录音数据缓冲

  // 语言变化时刷新界面
  const [, forceUpdate] = useState(0);
  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => forceUpdate(n => n + 1));
    return unsubscribe;
  }, []);
  const t = (k: string) => i18nService.t(k);

  // 从配置加载声纹相关状态
  useEffect(() => {
    const loadVoiceprintConfig = () => {
      const config = configService.getConfig();
      setDefaultInteractionMode(config.voice?.defaultInteractionMode === 'chat' ? 'chat' : 'agent');
      setSleepTimeoutEnabled(config.voice?.sleepTimeoutEnabled !== false);
      const voiceprintConfig = config.voiceprint;

      if (voiceprintConfig) {
        setVoiceprintEnabled(voiceprintConfig.enabled || false);
        setVoiceprintModelType((voiceprintConfig.modelType === 'mfcc' ? 'mfcc' : 'ge2e') as 'ge2e' | 'mfcc');
        setVoiceprintThresholdMode((voiceprintConfig.thresholdMode || 'standard') as 'strict' | 'standard' | 'relaxed');
        setVoiceprintRecognitionInterval(voiceprintConfig.recognitionInterval || 200);
        setVoiceprintAllowAsrOnFailure(voiceprintConfig.allowAsrOnFailure || true);

        if (voiceprintConfig.template) {
          setVoiceprintTemplate({
            id: voiceprintConfig.template.id,
            name: voiceprintConfig.template.name,
            createdAt: voiceprintConfig.template.createdAt,
          });
        }
      }
    };

    loadVoiceprintConfig();
  }, []);

  // 检查声纹服务是否已准备好
  const isVoiceprintReady = voiceprintService.isReady();

  return (
    <div className="space-y-6">
      {/* 语音模式默认进入（chat/agent 双卡片单选，即时保存——通话起点 CoworkView 读此配置） */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-4">{t('vmVoiceDefaultMode')}</h4>
        <div className="flex flex-row gap-3">
          {([
            { value: 'agent', label: t('vmVoiceDefaultAgent'), description: t('vmVoiceDefaultAgentDesc') },
            { value: 'chat', label: t('vmVoiceDefaultChat'), description: t('vmVoiceDefaultChatDesc') },
          ] as const).map((mode) => {
            const isSelected = defaultInteractionMode === mode.value;
            return (
              <button
                key={mode.value}
                type="button"
                onClick={() => {
                  const next = mode.value as 'chat' | 'agent';
                  setDefaultInteractionMode(next);
                  // 即时保存（updateConfig 浅合并；defaultConfig 恒有 voice，断言收窄）
                  void configService.updateConfig({
                    voice: { ...configService.getConfig().voice!, defaultInteractionMode: next },
                  });
                }}
                className={`flex-1 flex flex-col items-center justify-center rounded-lg border p-3 transition-all ${
                  isSelected
                    ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                    : 'dark:border-claude-darkBorder border-claude-border hover:border-claude-accent/30'
                }`}
              >
                <div className="font-medium text-sm mb-1 dark:text-claude-darkText text-claude-text">{mode.label}</div>
                <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{mode.description}</div>
              </button>
            );
          })}
        </div>

        {/* 超时自动静默开关（默认开=现状：无交互到点播告别入睡；关=持续保持语音模式） */}
        <div className="mt-4 pt-4 border-t dark:border-claude-darkBorder border-claude-border flex items-center justify-between">
          <div>
            <label className="text-sm dark:text-claude-darkText text-claude-text">{t('vmVoiceSleepTimeout')}</label>
            <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mt-1">{t('vmVoiceSleepTimeoutDesc')}</p>
          </div>
          <Toggle
            on={sleepTimeoutEnabled}
            onClick={() => {
              const next = !sleepTimeoutEnabled;
              setSleepTimeoutEnabled(next);
              // 即时保存（updateConfig 浅合并；defaultConfig 恒有 voice，断言收窄）
              void configService.updateConfig({
                voice: { ...configService.getConfig().voice!, sleepTimeoutEnabled: next },
              });
            }}
          />
        </div>
      </div>

      {/* 降噪模式配置 */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-4">{t('vmNoiseMode')}</h4>
        <div className="flex flex-row gap-3">
          {[
            { value: 'rnnoise', label: t('vmNoiseSmart'), description: t('vmNoiseRnnoiseDesc') },
            { value: 'browser', label: t('vmNoiseBrowser'), description: t('vmNoiseBrowserDesc') },
            { value: 'off', label: t('vmNoiseOff'), description: t('vmNoiseOffDesc') },
          ].map((mode) => {
            const isSelected = noiseReductionMode === mode.value;
            return (
              <button
                key={mode.value}
                type="button"
                onClick={() => {
                  const next = mode.value as 'rnnoise' | 'browser' | 'off';
                  setNoiseReductionMode(next);
                  // 即时保存：本页（声纹/降噪）不走底部「保存」按钮（defaultConfig 恒有 voice，断言收窄）
                  void configService.updateConfig({
                    voice: { ...configService.getConfig().voice!, noiseReductionMode: next },
                  });
                }}
                className={`flex-1 flex flex-col items-center justify-center rounded-lg border p-3 transition-all ${
                  isSelected
                    ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                    : 'dark:border-claude-darkBorder border-claude-border hover:border-claude-accent/30'
                }`}
              >
                <div className="font-medium text-sm mb-1 dark:text-claude-darkText text-claude-text">{mode.label}</div>
                <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{mode.description}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 声纹识别 - 模型未加载时显示加载提示，加载完成后显示配置 */}
      {!isVoiceprintReady ? (
        <div className="border border-yellow-500/50 rounded-xl p-6 bg-yellow-500/5">
          <div className="flex items-center gap-3">
            <div className="animate-spin h-5 w-5 border-2 border-yellow-500 border-t-transparent rounded-full"></div>
            <div>
              <h4 className="text-sm font-medium dark:text-yellow-400 text-yellow-600">{t('vpModelLoading')}</h4>
              <p className="text-xs dark:text-yellow-400/70 text-yellow-600/70 mt-1">{t('vpModelLoadingHint')}</p>
            </div>
          </div>
        </div>
      ) : (
        <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
          <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-4">{t('vpTitle')}</h4>

          {/* 启用声纹识别开关 */}
          <div className="flex items-center justify-between mb-4">
            <div>
              <label className="text-sm dark:text-claude-darkText text-claude-text">{t('vpEnable')}</label>
              <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mt-1">{t('vpEnableDesc')}</p>
            </div>
            <Toggle
              on={voiceprintEnabled}
              onClick={async () => {
                const newEnabled = !voiceprintEnabled;
                setVoiceprintEnabled(newEnabled);

                // 保存配置（updateConfig 浅合并，仅传增量；configService 已静态导入）
                const currentConfig = configService.getConfig();
                await configService.updateConfig({
                  voiceprint: {
                    ...currentConfig.voiceprint!,
                    enabled: newEnabled,
                  },
                });

                console.log('[Settings] Voiceprint enabled updated:', newEnabled);
              }}
            />
          </div>

          {/* 声纹注册区域 */}
          {voiceprintEnabled && (
          <div className="space-y-4">
            {/* 注册状态 */}
            <div className="bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset rounded-lg p-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm dark:text-claude-darkText text-claude-text">
                  {t('vpStatusLabel')}{voiceprintTemplate ? t('vpRegistered') : t('vpNotRegistered')}
                </span>
                {voiceprintTemplate && (
                  <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {t('vpRegisteredAt')}{new Date(voiceprintTemplate.createdAt).toLocaleDateString()}
                  </span>
                )}
              </div>

              {/* 注册按钮 */}
              <div className="flex gap-2 mt-3">
                {!voiceprintTemplate && (
                  <button
                    type="button"
                    disabled={!isVoiceprintReady}
                    onClick={async () => {
                      if (!isVoiceprintReady) {
                        setNoticeMessage(t('vpModelLoadingWait'));
                        setNoticeType('error');
                        return;
                      }

                      console.log('[Settings] Recording voiceprint button clicked');
                      console.log('[Settings] voiceprintTemplate:', voiceprintTemplate);

                      console.log('[Settings] Starting registration...');
                      await voiceprintService.startRegistration('默认用户');
                      setVoiceprintGuideText(voiceprintService.getGuideTextForStep(1));
                      setVoiceprintRegistrationStep(1);
                      setVoiceprintRegistrationStatus('recording');
                      console.log('[Settings] Registration started, step:', 1);
                    }}
                    className={`px-4 py-2 text-white rounded-lg text-sm transition-colors ${
                      isVoiceprintReady
                        ? 'bg-claude-accent hover:bg-claude-accent/90'
                        : 'bg-gray-400 cursor-not-allowed'
                    }`}
                  >
                    {isVoiceprintReady ? t('vpRecord') : t('loading')}
                  </button>
                )}
                {voiceprintTemplate && (
                  <>
                    <button
                      type="button"
                      onClick={async () => {
                        await voiceprintService.startRegistration('默认用户');
                        setVoiceprintGuideText(voiceprintService.getGuideTextForStep(1));
                        setVoiceprintRegistrationStep(1);
                        setVoiceprintRegistrationStatus('recording');
                      }}
                      className="px-4 py-2 border dark:border-claude-darkBorder border-claude-border rounded-lg text-sm dark:text-claude-darkText text-claude-text hover:dark:bg-claude-darkSurfaceInset hover:bg-claude-surfaceInset transition-colors"
                    >
                      {t('ttsRerecord')}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await voiceprintService.deleteTemplate();
                        setVoiceprintTemplate(null);
                        setNoticeMessage(t('vpDeleted'));
                        setNoticeType('success');
                      }}
                      className="px-4 py-2 border border-red-500 text-red-500 rounded-lg text-sm hover:bg-red-500 hover:text-white transition-colors"
                    >
                      {t('vpDelete')}
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* 注册流程 */}
            {voiceprintRegistrationStatus !== 'idle' && (
              <div className="bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset rounded-lg p-4">
                <h5 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-3">
                  {t('vpRecordStepPrefix')}{voiceprintRegistrationStep}{t('vpRecordStepSuffix')}
                </h5>

                {/* 引导语句 */}
                <div className="bg-white dark:bg-claude-darkSurface rounded-lg p-3 mb-4">
                  <p className="text-sm dark:text-claude-darkText text-claude-text">
                    {t('vpReadFollowing')}
                  </p>
                  <p className="text-sm font-medium dark:text-claude-darkText text-claude-text mt-2">
                    "{voiceprintGuideText}"
                  </p>
                </div>

                {/* 录制按钮 */}
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={async () => {
                      if (!isVoiceprintRecording) {
                        // 开始录制
                        setIsVoiceprintRecording(true);
                        setVoiceprintRegistrationStatus('recording');
                        voiceprintAudioChunksRef.current = [];

                        try {
                          // 创建录音器
                          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                          const mediaRecorder = new MediaRecorder(stream);

                          mediaRecorder.ondataavailable = (event) => {
                            if (event.data.size > 0) {
                              voiceprintAudioChunksRef.current.push(event.data);
                            }
                          };

                          mediaRecorder.start();
                          voiceprintRecorderRef.current = {
                            stop: async () => {
                              mediaRecorder.stop();
                              stream.getTracks().forEach(track => track.stop());

                              // 等待数据收集完成
                              await new Promise<void>((resolve) => {
                                mediaRecorder.onstop = () => resolve();
                              });

                              // 合并音频数据
                              const audioBlob = new Blob(voiceprintAudioChunksRef.current, { type: 'audio/webm' });
                              return audioBlob;
                            },
                          };
                        } catch (error) {
                          console.error('[Settings] Failed to start voiceprint recording:', error);
                          setIsVoiceprintRecording(false);
                          setVoiceprintRegistrationStatus('error');
                          setNoticeMessage(`${t('vpErrRecordFailed')}${error instanceof Error ? error.message : t('vpErrMicAccess')}`);
                          setNoticeType('error');
                        }
                      } else {
                        // 停止录制
                        setIsVoiceprintRecording(false);
                        setVoiceprintRegistrationStatus('processing');

                        try {
                          if (!voiceprintRecorderRef.current) {
                            throw new Error('Recorder not initialized');
                          }

                          // 获取录音数据
                          const audioBlob = await voiceprintRecorderRef.current.stop();

                          // 转换为Int16Array格式
                          const arrayBuffer = await audioBlob.arrayBuffer();
                          const audioContext = new AudioContext();
                          const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);

                          // 获取音频数据（假设单声道）
                          const float32Data = audioBuffer.getChannelData(0);

                          // 转换为Int16Array
                          const int16Data = new Int16Array(float32Data.length);
                          for (let i = 0; i < float32Data.length; i++) {
                            int16Data[i] = Math.max(-32768, Math.min(32767, Math.round(float32Data[i] * 32767)));
                          }

                          // 处理音频数据
                          const registrationSampleRate = audioBuffer.sampleRate;

                          await voiceprintService.processRegistrationAudio(
                            int16Data,
                            voiceprintRegistrationStep,
                            registrationSampleRate,
                            (progress) => {
                              setVoiceprintRegistrationStatus(progress.status);
                              setNoticeMessage(progress.message);
                              setNoticeType(progress.status === 'error' ? 'error' : 'success');
                            }
                          );

                          // 继续下一步或完成注册
                          if (voiceprintRegistrationStep < 3) {
                            const nextStep = voiceprintRegistrationStep + 1;
                            setVoiceprintRegistrationStep(nextStep);
                            setVoiceprintRegistrationStatus('recording');
                            setVoiceprintGuideText(voiceprintService.getGuideTextForStep(nextStep));
                            voiceprintAudioChunksRef.current = [];
                          } else {
                            // 完成注册
                            try {
                              const template = await voiceprintService.completeRegistration();

                              // 更新UI状态
                              setVoiceprintTemplate(template);
                              setVoiceprintRegistrationStatus('idle');
                              setVoiceprintRegistrationStep(0);
                              setNoticeMessage(t('vpRegisterSuccess'));
                              setNoticeType('success');

                              console.log('[Settings] Voiceprint registration completed:', template.id);
                            } catch (error) {
                              console.error('[Settings] Voiceprint registration failed:', error);
                              setNoticeMessage(`${t('vpErrRegisterFailed')}${error instanceof Error ? error.message : t('vpUnknownError')}`);
                              setNoticeType('error');
                            }
                          }

                          audioContext.close();
                        } catch (error) {
                          console.error('[Settings] Voiceprint recording processing failed:', error);
                          setVoiceprintRegistrationStatus('error');
                          setNoticeMessage(`${t('vpErrProcessFailed')}${error instanceof Error ? error.message : t('vpUnknownError')}`);
                          setNoticeType('error');
                        }
                      }
                    }}
                    className={`px-6 py-3 rounded-lg text-white text-sm font-medium transition-all ${
                      isVoiceprintRecording
                        ? 'bg-red-500 hover:bg-red-600 animate-pulse'
                        : 'bg-green-500 hover:bg-green-600'
                    }`}
                  >
                    {isVoiceprintRecording ? t('vpStopRecord') : t('vpStartRecord')}
                  </button>

                  {/* 取消按钮 */}
                  <button
                    type="button"
                    onClick={async () => {
                      // 如果正在录音，停止录音器
                      if (voiceprintRecorderRef.current && isVoiceprintRecording) {
                        try {
                          await voiceprintRecorderRef.current.stop();
                        } catch (error) {
                          console.error('[Settings] Failed to stop recorder on cancel:', error);
                        }
                      }

                      setVoiceprintRegistrationStatus('idle');
                      setVoiceprintRegistrationStep(0);
                      setIsVoiceprintRecording(false);
                      voiceprintAudioChunksRef.current = [];
                    }}
                    className="px-4 py-2 border dark:border-claude-darkBorder border-claude-border rounded-lg text-sm dark:text-claude-darkText text-claude-text"
                  >
                    {t('cancel')}
                  </button>
                </div>
              </div>
            )}

            {/* 模型选择 */}
            <div>
              <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                {t('vpModelLabel')}
              </label>
              <ThemedSelect
                id="voiceprint-model"
                value={voiceprintModelType}
                onChange={async (value) => {
                  const newModelType = value as 'ge2e' | 'mfcc';

                  // 使用声纹服务进行模型切换
                  const result = await voiceprintService.switchModel(newModelType);

                  if (result.success) {
                    setVoiceprintModelType(newModelType);

                    // 如果需要重新注册，显示警告提示
                    if (result.requiresReRegistration && result.message) {
                      setNoticeMessage(result.message);
                      setNoticeType('error');
                    } else if (result.message) {
                      setNoticeMessage(result.message);
                      setNoticeType('success');
                    }
                  } else if (result.message) {
                    setNoticeMessage(result.message);
                    setNoticeType('error');
                  }
                }}
                options={[
                  { value: 'ge2e', label: t('vpModelGe2e') },
                  { value: 'mfcc', label: t('vpModelMfcc') },
                ]}
              />
            </div>

            {/* 识别阈值 */}
            <div>
              <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                {t('vpThreshold')}
              </label>
              <div className="flex gap-2">
                {[
                  { value: 'strict', label: t('vpThresholdStrict'), desc: t('vpThresholdStrictDesc') },
                  { value: 'standard', label: t('vpThresholdStandard'), desc: t('vpThresholdStandardDesc') },
                  { value: 'relaxed', label: t('vpThresholdRelaxed'), desc: t('vpThresholdRelaxedDesc') },
                ].map((mode) => (
                  <button
                    key={mode.value}
                    type="button"
                    onClick={async () => {
                      const newThresholdMode = mode.value as 'strict' | 'standard' | 'relaxed';
                      setVoiceprintThresholdMode(newThresholdMode);

                      // 保存配置（updateConfig 浅合并，仅传增量）
                      const currentConfig = configService.getConfig();
                      await configService.updateConfig({
                        voiceprint: {
                          ...currentConfig.voiceprint!,
                          thresholdMode: newThresholdMode,
                        },
                      });

                      console.log('[Settings] Voiceprint threshold mode updated:', newThresholdMode);
                    }}
                    className={`flex-1 flex flex-col items-center justify-center rounded-lg border p-2 transition-all ${
                      voiceprintThresholdMode === mode.value
                        ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                        : 'dark:border-claude-darkBorder border-claude-border hover:border-claude-accent/30'
                    }`}
                  >
                    <div className="text-xs font-medium dark:text-claude-darkText text-claude-text">{mode.label}</div>
                    <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{mode.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* 高级设置 */}
            <div className="border-t dark:border-claude-darkBorder border-claude-border pt-4 mt-4">
              <h5 className="text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-3">
                {t('vpAdvanced')}
              </h5>

              {/* 识别间隔 */}
              <div className="flex items-center justify-between mb-3">
                <label className="text-xs dark:text-claude-darkText text-claude-text">
                  {t('vpInterval')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    value={voiceprintRecognitionInterval}
                    onChange={(e) => setVoiceprintRecognitionInterval(Number(e.target.value))}
                    onBlur={async () => {
                      // 保存配置（updateConfig 浅合并，仅传增量）
                      const currentConfig = configService.getConfig();
                      await configService.updateConfig({
                        voiceprint: {
                          ...currentConfig.voiceprint!,
                          recognitionInterval: voiceprintRecognitionInterval,
                        },
                      });

                      console.log('[Settings] Voiceprint recognition interval updated:', voiceprintRecognitionInterval);
                    }}
                    min={100}
                    max={1000}
                    step={50}
                    className="w-20 rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border px-2 py-1 text-xs dark:text-claude-darkText text-claude-text"
                  />
                  <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">ms</span>
                </div>
              </div>

              {/* 识别失败时允许ASR */}
              <div className="flex items-center justify-between">
                <label className="text-xs dark:text-claude-darkText text-claude-text">
                  {t('vpAllowAsrOnFailure')}
                </label>
                <Toggle
                  size="sm"
                  on={voiceprintAllowAsrOnFailure}
                  onClick={async () => {
                    const newAllowAsrOnFailure = !voiceprintAllowAsrOnFailure;
                    setVoiceprintAllowAsrOnFailure(newAllowAsrOnFailure);

                    // 保存配置（updateConfig 浅合并，仅传增量）
                    const currentConfig = configService.getConfig();
                    await configService.updateConfig({
                      voiceprint: {
                        ...currentConfig.voiceprint!,
                        allowAsrOnFailure: newAllowAsrOnFailure,
                      },
                    });

                    console.log('[Settings] Voiceprint allow ASR on failure updated:', newAllowAsrOnFailure);
                  }}
                />
              </div>
            </div>
          </div>
        )}
        </div>
      )}

      {/* 语音输入管理（原「语音输入」子页拆为独立模块，置于声纹识别之后） */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-4">{t('vmSubInput')}</h4>
        <VoiceInputConfigSection />
      </div>
    </div>
  );
};

export default VoiceManagerTab;
