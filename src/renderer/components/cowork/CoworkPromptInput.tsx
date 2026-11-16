import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { PaperAirplaneIcon, StopIcon, FolderIcon, MicrophoneIcon } from '@heroicons/react/24/solid';
import { PaperClipIcon, PhotoIcon, XMarkIcon } from '@heroicons/react/24/outline';
import ModelSelector from '../ModelSelector';
import FolderSelectorPopover from './FolderSelectorPopover';
import { SkillsButton, ActiveSkillBadge } from '../skills';
import { i18nService } from '../../services/i18n';
import { voiceInputService } from '../../services/voiceInputService';
import { skillService } from '../../services/skill';
import { RootState } from '../../store';
import { setDraftPrompt } from '../../store/slices/coworkSlice';
import { setSkills, toggleActiveSkill } from '../../store/slices/skillSlice';

import CallStatusBar from './CallStatusBar';
import { Skill } from '../../types/skill';
import { CoworkImageAttachment } from '../../types/cowork';
import { getCompactFolderName } from '../../utils/path';

type CoworkAttachment = {
  path: string;
  name: string;
  isImage?: boolean;
  dataUrl?: string;
};

const INPUT_FILE_LABEL = '输入文件';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg']);

const isImagePath = (filePath: string): boolean => {
  const dotIndex = filePath.lastIndexOf('.');
  if (dotIndex === -1) return false;
  const ext = filePath.slice(dotIndex).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
};

const isImageMimeType = (mimeType: string): boolean => {
  return mimeType.startsWith('image/');
};

const extractBase64FromDataUrl = (dataUrl: string): { mimeType: string; base64Data: string } | null => {
  const match = /^data:(.+);base64,(.*)$/.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], base64Data: match[2] };
};

const getFileNameFromPath = (path: string): string => {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
};

const getSkillDirectoryFromPath = (skillPath: string): string => {
  const normalized = skillPath.trim().replace(/\\/g, '/');
  return normalized.replace(/\/SKILL\.md$/i, '') || normalized;
};

const buildInlinedSkillPrompt = (skill: Skill): string => {
  const skillDirectory = getSkillDirectoryFromPath(skill.skillPath);
  return [
    `## Skill: ${skill.name}`,
    '<skill_context>',
    `  <location>${skill.skillPath}</location>`,
    `  <directory>${skillDirectory}</directory>`,
    '  <path_rules>',
    '    Resolve relative file references from this skill against <directory>.',
    '    Do not assume skills are under the current workspace directory.',
    '  </path_rules>',
    '</skill_context>',
    '',
    skill.prompt,
  ].join('\n');
};

export interface CoworkPromptInputRef {
  /** 设置输入框值 */
  setValue: (value: string) => void;
  /** 聚焦输入框 */
  focus: () => void;
}

interface CoworkPromptInputProps {
  onSubmit: (prompt: string, skillPrompt?: string, imageAttachments?: CoworkImageAttachment[]) => void;
  onStop?: () => void;
  isStreaming?: boolean;
  placeholder?: string;
  disabled?: boolean;
  size?: 'normal' | 'large';
  workingDirectory?: string;
  onWorkingDirectoryChange?: (dir: string) => void;
  showFolderSelector?: boolean;
  showModelSelector?: boolean;
  onManageSkills?: () => void;
  onToggleCall?: () => void;
  voiceModeEnabled?: boolean;
}

const CoworkPromptInput = React.forwardRef<CoworkPromptInputRef, CoworkPromptInputProps>(
  (props, ref) => {
    const {
      onSubmit,
      onStop,
      isStreaming = false,
      placeholder = 'Enter your task...',
      disabled = false,
      size = 'normal',
      workingDirectory = '',
      onWorkingDirectoryChange,
      showFolderSelector = false,
      showModelSelector = false,
      onManageSkills,
      onToggleCall,
      voiceModeEnabled = false,
    } = props;
    const dispatch = useDispatch();
    const draftPrompt = useSelector((state: RootState) => state.cowork.draftPrompt);
    const [value, setValue] = useState(draftPrompt);
    const [attachments, setAttachments] = useState<CoworkAttachment[]>([]);
    const [showFolderMenu, setShowFolderMenu] = useState(false);
    const [showFolderRequiredWarning, setShowFolderRequiredWarning] = useState(false);
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const [isAddingFile, setIsAddingFile] = useState(false);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const folderButtonRef = useRef<HTMLButtonElement>(null);
    const dragDepthRef = useRef(0);

  // 暴露方法给父组件
  React.useImperativeHandle(ref, () => ({
    setValue: (newValue: string) => {
      setValue(newValue);
      // 触发自动调整高度
      requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (textarea) {
          textarea.style.height = 'auto';
          textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, minHeight), maxHeight)}px`;
        }
      });
    },
    focus: () => {
      textareaRef.current?.focus();
    },
  }));

  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const skills = useSelector((state: RootState) => state.skill.skills);

  const isLarge = size === 'large';
  const minHeight = isLarge ? 60 : 24;
  const maxHeight = isLarge ? 200 : 200;

  // Load skills on mount
  useEffect(() => {
    const loadSkills = async () => {
      const loadedSkills = await skillService.loadSkills();
      dispatch(setSkills(loadedSkills));
    };
    loadSkills();
  }, [dispatch]);

  useEffect(() => {
    const unsubscribe = skillService.onSkillsChanged(async () => {
      const loadedSkills = await skillService.loadSkills();
      dispatch(setSkills(loadedSkills));
    });
    return () => {
      unsubscribe();
    };
  }, [dispatch]);

  // Auto-resize textarea
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, minHeight), maxHeight)}px`;
    }
  }, [value, minHeight, maxHeight]);

  useEffect(() => {
    const handleFocusInput = (event: Event) => {
      const detail = (event as CustomEvent<{ clear?: boolean }>).detail;
      const shouldClear = detail?.clear ?? true;
      if (shouldClear) {
        setValue('');
        setAttachments([]);
      }
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    };
    window.addEventListener('cowork:focus-input', handleFocusInput);
    return () => {
      window.removeEventListener('cowork:focus-input', handleFocusInput);
    };
  }, []);

  useEffect(() => {
    if (workingDirectory?.trim()) {
      setShowFolderRequiredWarning(false);
    }
  }, [workingDirectory]);

  useEffect(() => {
    if (value !== draftPrompt) {
      const timer = setTimeout(() => {
        dispatch(setDraftPrompt(value));
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [value, draftPrompt, dispatch]);

  const handleSubmit = useCallback(() => {
    if (showFolderSelector && !workingDirectory?.trim()) {
      setShowFolderRequiredWarning(true);
      return;
    }

    const trimmedValue = value.trim();
    // 流式中允许提交：追加指令 = 中断当前执行后接续（interrupt 语义由上层 handleContinueSession 处理）
    if ((!trimmedValue && attachments.length === 0) || disabled) return;
    setShowFolderRequiredWarning(false);

    // Get active skills prompts and combine them
    const activeSkills = activeSkillIds
      .map(id => skills.find(s => s.id === id))
      .filter((s): s is Skill => s !== undefined);
    const skillPrompt = activeSkills.length > 0
      ? activeSkills.map(buildInlinedSkillPrompt).join('\n\n')
      : undefined;

    // Extract image attachments (with base64 data) for vision-capable models
    const imageAtts: CoworkImageAttachment[] = [];
    for (const attachment of attachments) {
      if (attachment.isImage && attachment.dataUrl) {
        const extracted = extractBase64FromDataUrl(attachment.dataUrl);
        if (extracted) {
          imageAtts.push({
            name: attachment.name,
            mimeType: extracted.mimeType,
            base64Data: extracted.base64Data,
          });
        }
      }
    }

    // Build prompt with ALL attachments that have real file paths (both regular files and images).
    // Image attachments also need their file paths in the prompt so the model knows
    // where the original files are located (e.g., for skills like seedream that need --image <path>).
    // Note: inline/clipboard images have pseudo-paths starting with 'inline:' and are excluded.
    const attachmentLines = attachments
      .filter((a) => !a.path.startsWith('inline:'))
      .map((attachment) => `${INPUT_FILE_LABEL}: ${attachment.path}`)
      .join('\n');
    const finalPrompt = trimmedValue
      ? (attachmentLines ? `${trimmedValue}\n\n${attachmentLines}` : trimmedValue)
      : attachmentLines;

    onSubmit(finalPrompt, skillPrompt, imageAtts.length > 0 ? imageAtts : undefined);
    setValue('');
    dispatch(setDraftPrompt(''));
    setAttachments([]);
  }, [value, disabled, onSubmit, activeSkillIds, skills, attachments, showFolderSelector, workingDirectory, dispatch]);

  const handleSelectSkill = useCallback((skill: Skill) => {
    dispatch(toggleActiveSkill(skill.id));
  }, [dispatch]);

  const handleManageSkills = useCallback(() => {
    if (onManageSkills) {
      onManageSkills();
    }
  }, [onManageSkills]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter to submit, Shift+Enter for new line
    const isComposing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
    if (event.key === 'Enter' && !event.shiftKey && !isComposing && !disabled) {
      event.preventDefault();
      handleSubmit();
    }
  };

  const handleStopClick = () => {
    if (onStop) {
      onStop();
    }
  };

  // ---------- 应用内语音输入（四十二轮）：复用全局语音输入引擎（主窗口单例
  //  voiceInputService，与快捷键/便签语音同一链路），不弹浮层不模拟粘贴——
  //  partial/final 直接回填本输入框（已有草稿则追加在其后）；智能改写随设置，
  //  识别历史照落时间线。再点一次结束收尾（ASR 定稿 + 改写） ----------
  const [micPhase, setMicPhase] = useState<'idle' | 'recording' | 'finalizing'>('idle');
  /** 本次语音会话的草稿基底（开始时输入框已有内容则追加在其后，不覆盖） */
  const micBaseRef = useRef('');
  /** finalizing 自愈兜底定时器（主进程 30s 强制中止的 abort() 不走回调，防按钮卡「识别中」） */
  const micGuardRef = useRef<number | null>(null);
  const clearMicGuard = useCallback(() => {
    if (micGuardRef.current !== null) {
      window.clearTimeout(micGuardRef.current);
      micGuardRef.current = null;
    }
  }, []);
  useEffect(() => clearMicGuard, [clearMicGuard]);

  const applyVoiceText = useCallback((text: string) => {
    const next = micBaseRef.current ? micBaseRef.current + text : text;
    setValue(next);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (ta) {
        ta.focus();
        ta.setSelectionRange(next.length, next.length);
      }
    });
  }, []);

  const handleMicClick = useCallback(() => {
    if (voiceInputService.isActive()) {
      // 会话进行中：本按钮拉起的（micPhase≠idle）转「识别中」等终稿回填；
      // 全局快捷键拉起的会话（回调属 App 层）仅代为收尾，文本按全局链路落焦点位
      if (micPhase !== 'idle') {
        setMicPhase('finalizing');
        clearMicGuard();
        micGuardRef.current = window.setTimeout(() => setMicPhase('idle'), 35_000);
      }
      void voiceInputService.stop();
      return;
    }
    clearMicGuard();
    micBaseRef.current = value;
    setMicPhase('recording');
    void (async () => {
      try {
        const cfg = await window.electron.voiceInput.getConfig();
        await voiceInputService.start({
          mode: 'cowork',
          smartRewrite: cfg?.smartRewrite ?? false,
          onPartialText: (t) => applyVoiceText(t),
          onFinalText: (t) => {
            applyVoiceText(t);
            // 竞态兜底：录音中误按全局快捷键会弹出无人驱动的浮层，顺手收掉
            try { void window.electron.voiceInput.hideOverlay(); } catch { /* ignore */ }
            clearMicGuard();
            setMicPhase('idle');
          },
        });
      } catch (e) {
        console.error('[CoworkPromptInput] voice input start failed:', e);
        clearMicGuard();
        setMicPhase('idle');
      }
    })();
  }, [micPhase, value, applyVoiceText, clearMicGuard]);

  // Trae IDE 风格 - 优化输入框设计
  const containerClass = isLarge
    ? 'relative rounded-2xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface shadow-elevated focus-within:shadow-modal focus-within:ring-2 focus-within:ring-claude-accent/30 focus-within:border-claude-accent transition-all duration-300'
    : 'relative flex items-end gap-2 p-3 rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface shadow-card';

  // Trae 风格 - 增大字号和间距
  const textareaClass = isLarge
    ? `w-full resize-none bg-transparent px-4 pt-3 pb-3 dark:text-claude-darkText text-claude-text placeholder:dark:text-claude-darkTextSecondary/50 placeholder:text-claude-textSecondary/50 focus:outline-none text-[15px] leading-7 min-h-[${minHeight}px] max-h-[${maxHeight}px]`
    : 'flex-1 resize-none bg-transparent dark:text-claude-darkText text-claude-text placeholder:dark:text-claude-darkTextSecondary placeholder:text-claude-textSecondary focus:outline-none text-sm leading-6 min-h-[24px] max-h-[200px]';

  const truncatePath = (path: string, maxLength = 30): string => {
    if (!path) return i18nService.t('noFolderSelected');
    return getCompactFolderName(path, maxLength) || i18nService.t('noFolderSelected');
  };

  const handleFolderSelect = (path: string) => {
    if (onWorkingDirectoryChange) {
      onWorkingDirectoryChange(path);
    }
  };

  const selectedModel = useSelector((state: RootState) => state.model.selectedModel);
  const modelSupportsImage = !!selectedModel?.supportsImage;
  
  // 通话相关状态
  const isInCall = useSelector((state: RootState) => state.voice.isInCall);
  const recordingStatus = useSelector((state: RootState) => state.voice.recordingStatus);
  const asrStatus = useSelector((state: RootState) => state.voice.asrStatus);
  const currentTranscript = useSelector((state: RootState) => state.voice.currentTranscript);
  const isAwaitingNextRound = useSelector((state: RootState) => state.voice.isAwaitingNextRound);

  const addAttachment = useCallback((filePath: string, imageInfo?: { isImage: boolean; dataUrl?: string }) => {
    if (!filePath) return;
    setAttachments((prev) => {
      if (prev.some((attachment) => attachment.path === filePath)) {
        return prev;
      }
      return [...prev, {
        path: filePath,
        name: getFileNameFromPath(filePath),
        isImage: imageInfo?.isImage,
        dataUrl: imageInfo?.dataUrl,
      }];
    });
  }, []);

  const addImageAttachmentFromDataUrl = useCallback((name: string, dataUrl: string) => {
    // Use the dataUrl as the unique key (no file path for inline images)
    const pseudoPath = `inline:${name}:${Date.now()}`;
    setAttachments((prev) => {
      return [...prev, {
        path: pseudoPath,
        name,
        isImage: true,
        dataUrl,
      }];
    });
  }, []);

  const fileToDataUrl = useCallback((file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result !== 'string') {
          reject(new Error('Failed to read file'));
          return;
        }
        resolve(result);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }, []);

  const fileToBase64 = useCallback((file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result !== 'string') {
          reject(new Error('Failed to read file'));
          return;
        }
        const commaIndex = result.indexOf(',');
        resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }, []);

  const getNativeFilePath = useCallback((file: File): string | null => {
    const maybePath = (file as File & { path?: string }).path;
    if (typeof maybePath === 'string' && maybePath.trim()) {
      return maybePath;
    }
    return null;
  }, []);

  const saveInlineFile = useCallback(async (file: File): Promise<string | null> => {
    try {
      const dataBase64 = await fileToBase64(file);
      if (!dataBase64) {
        return null;
      }
      const result = await window.electron.dialog.saveInlineFile({
        dataBase64,
        fileName: file.name,
        mimeType: file.type,
        cwd: workingDirectory,
      });
      if (result.success && result.path) {
        return result.path;
      }
      return null;
    } catch (error) {
      console.error('Failed to save inline file:', error);
      return null;
    }
  }, [fileToBase64, workingDirectory]);

  const handleIncomingFiles = useCallback(async (fileList: FileList | File[]) => {
    if (disabled) return;
    const files = Array.from(fileList ?? []);
    if (files.length === 0) return;

    for (const file of files) {
      const nativePath = getNativeFilePath(file);

      // Check if this is an image file and model supports images
      const fileIsImage = nativePath
        ? isImagePath(nativePath)
        : isImageMimeType(file.type);

      if (fileIsImage && modelSupportsImage) {
        // For images on vision-capable models, read as data URL
        if (nativePath) {
          try {
            const result = await window.electron.dialog.readFileAsDataUrl(nativePath);
            if (result.success && result.dataUrl) {
              addAttachment(nativePath, { isImage: true, dataUrl: result.dataUrl });
              continue;
            }
          } catch (error) {
            console.error('Failed to read image as data URL:', error);
          }
          // Fallback: add as regular file attachment
          addAttachment(nativePath);
        } else {
          // No native path (clipboard/drag from browser) - read via FileReader
          try {
            const dataUrl = await fileToDataUrl(file);
            addImageAttachmentFromDataUrl(file.name, dataUrl);
          } catch (error) {
            console.error('Failed to read image from clipboard:', error);
            const stagedPath = await saveInlineFile(file);
            if (stagedPath) {
              addAttachment(stagedPath);
            }
          }
        }
        continue;
      }

      // Non-image file or model doesn't support images: use original flow
      if (nativePath) {
        addAttachment(nativePath);
        continue;
      }

      const stagedPath = await saveInlineFile(file);
      if (stagedPath) {
        addAttachment(stagedPath);
      }
    }
  }, [addAttachment, addImageAttachmentFromDataUrl, disabled, fileToDataUrl, getNativeFilePath, modelSupportsImage, saveInlineFile]);

  const handleAddFile = useCallback(async () => {
    if (isAddingFile || disabled) return;
    setIsAddingFile(true);
    try {
      const result = await window.electron.dialog.selectFiles({
        title: i18nService.t('coworkAddFile'),
      });
      if (!result.success || result.paths.length === 0) return;
      for (const filePath of result.paths) {
        if (isImagePath(filePath) && modelSupportsImage) {
          try {
            const readResult = await window.electron.dialog.readFileAsDataUrl(filePath);
            if (readResult.success && readResult.dataUrl) {
              addAttachment(filePath, { isImage: true, dataUrl: readResult.dataUrl });
              continue;
            }
          } catch (error) {
            console.error('Failed to read image as data URL:', error);
          }
        }
        addAttachment(filePath);
      }
    } catch (error) {
      console.error('Failed to select file:', error);
    } finally {
      setIsAddingFile(false);
    }
  }, [addAttachment, isAddingFile, disabled, modelSupportsImage]);

  const handleRemoveAttachment = useCallback((path: string) => {
    setAttachments((prev) => prev.filter((attachment) => attachment.path !== path));
  }, []);

  const hasFileTransfer = (dataTransfer: DataTransfer | null): boolean => {
    if (!dataTransfer) return false;
    if (dataTransfer.files.length > 0) return true;
    return Array.from(dataTransfer.types).includes('Files');
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    if (!disabled) {
      setIsDraggingFiles(true);
    }
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    if (disabled) return;
    void handleIncomingFiles(event.dataTransfer.files);
  };

  const handlePaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled) return;
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    void handleIncomingFiles(files);
  }, [disabled, handleIncomingFiles]);

  const canSubmit = !disabled && (!!value.trim() || attachments.length > 0);
  const enhancedContainerClass = isDraggingFiles
    ? `${containerClass} ring-2 ring-claude-accent/50 border-claude-accent/60`
    : containerClass;

  return (
    <div className="relative">
      {attachments.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {attachments.map((attachment) => (
              <div
                key={attachment.path}
                className="inline-flex items-center gap-1.5 rounded-full border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface px-2.5 py-1 text-xs dark:text-claude-darkText text-claude-text max-w-full"
                title={attachment.path}
              >
                {attachment.isImage ? (
                  <PhotoIcon className="h-3.5 w-3.5 flex-shrink-0 text-blue-500" />
                ) : (
                  <PaperClipIcon className="h-3.5 w-3.5 flex-shrink-0" />
                )}
                <span className="truncate max-w-[180px]">{attachment.name}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveAttachment(attachment.path)}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover"
                  aria-label={i18nService.t('coworkAttachmentRemove')}
                  title={i18nService.t('coworkAttachmentRemove')}
                >
                  <XMarkIcon className="h-3 w-3" />
                </button>
              </div>
          ))}
        </div>
      )}
      {/* Voice mode: only show voice button and status */}
      {voiceModeEnabled ? (
        <div className="flex items-center justify-center gap-2 py-2">
          <CallStatusBar
            isInCall={isInCall}
            recordingStatus={recordingStatus}
            asrStatus={asrStatus}
            currentTranscript={currentTranscript}
            isAwaitingNextRound={isAwaitingNextRound}
          />
          <button
            type="button"
            onClick={() => onToggleCall?.()}
            className={`p-2 rounded-xl transition-all shadow-subtle hover:shadow-card active:scale-95 ${
              isInCall
                ? 'bg-claude-voiceRecording hover:bg-claude-voiceRecording/90 text-white animate-pulse'
                : 'bg-claude-voiceSpeaking hover:bg-claude-voiceSpeaking/90 text-white'
            }`}
            aria-label={isInCall ? i18nService.t('voiceCallEnd') : i18nService.t('voiceCallStart')}
            title={isInCall ? i18nService.t('voiceCallEnd') : i18nService.t('voiceCallStart')}
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
            </svg>
          </button>
          {isStreaming && (
            <button
              type="button"
              onClick={handleStopClick}
              className="p-2 rounded-lg bg-red-500 hover:bg-red-600 text-white transition-all shadow-subtle hover:shadow-card active:scale-95"
              aria-label="Stop"
            >
              <StopIcon className="h-5 w-5" />
            </button>
          )}
        </div>
      ) : (
        <div
          className={enhancedContainerClass}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {isDraggingFiles && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[inherit] bg-claude-accent/10 text-xs font-medium text-claude-accent">
              {i18nService.t('coworkDropFileHint')}
            </div>
          )}
          {isLarge ? (
            <>
              <textarea
                ref={textareaRef}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder={placeholder}
                disabled={disabled}
                rows={isLarge ? 2 : 1}
                className={textareaClass}
                style={{ minHeight: `${minHeight}px` }}
              />
              <CallStatusBar
                  isInCall={isInCall}
                  recordingStatus={recordingStatus}
                  asrStatus={asrStatus}
                  currentTranscript={currentTranscript}
                  isAwaitingNextRound={isAwaitingNextRound}
                />
                <div className="flex items-center justify-between px-4 pb-2 pt-1.5">
                  <div className="flex items-center gap-2 relative">
                    {showFolderSelector && (
                    <>
                      <div className="relative group">
                        <button
                          ref={folderButtonRef as React.RefObject<HTMLButtonElement>}
                          type="button"
                          onClick={() => setShowFolderMenu(!showFolderMenu)}
                          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover dark:hover:text-claude-darkText hover:text-claude-text transition-colors"
                        >
                          <FolderIcon className="h-4 w-4" />
                          <span className="max-w-[150px] truncate text-xs">
                            {truncatePath(workingDirectory)}
                          </span>
                        </button>
                        {/* Tooltip - hidden when folder menu is open */}
                        {!showFolderMenu && (
                          <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 px-3.5 py-2.5 text-[13px] leading-relaxed rounded-xl shadow-xl dark:bg-claude-darkBg bg-claude-bg dark:text-claude-darkText text-claude-text dark:border-claude-darkBorder border-claude-border border opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 pointer-events-none z-50 max-w-[400px] break-all whitespace-nowrap">
                            {truncatePath(workingDirectory, 120)}
                          </div>
                        )}
                      </div>
                      <FolderSelectorPopover
                        isOpen={showFolderMenu}
                        onClose={() => setShowFolderMenu(false)}
                        onSelectFolder={handleFolderSelect}
                        anchorRef={folderButtonRef as React.RefObject<HTMLElement>}
                      />
                    </>
                  )}
                  {showModelSelector && <ModelSelector dropdownDirection="up" />}
                  <button
                    type="button"
                    onClick={handleAddFile}
                    className="flex items-center justify-center p-1.5 rounded-lg text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover dark:hover:text-claude-darkText hover:text-claude-text transition-colors"
                    title={i18nService.t('coworkAddFile')}
                    aria-label={i18nService.t('coworkAddFile')}
                    disabled={disabled || isAddingFile}
                  >
                    <PaperClipIcon className="h-4 w-4" />
                  </button>
                  <SkillsButton
                    onSelectSkill={handleSelectSkill}
                    onManageSkills={handleManageSkills}
                  />
                  <ActiveSkillBadge />
                </div>
                <div className="flex items-center gap-2">
                  {/* 应用内语音输入（四十二轮）：说话实时回填输入框，再点一次结束收尾 */}
                  <button
                    type="button"
                    onClick={handleMicClick}
                    disabled={disabled}
                    className={`p-2 rounded-lg transition-all shadow-subtle hover:shadow-card active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed ${
                      micPhase === 'recording'
                        ? 'bg-claude-voiceRecording hover:bg-claude-voiceRecording/90 text-white animate-pulse'
                        : 'bg-claude-surfaceHover dark:bg-claude-darkSurfaceHover dark:text-claude-darkTextSecondary text-claude-textSecondary'
                    } ${micPhase === 'finalizing' ? 'animate-pulse' : ''}`}
                    aria-label={i18nService.t(micPhase === 'recording' ? 'coworkMicStop' : 'coworkMicInput')}
                    title={i18nService.t(micPhase === 'recording' ? 'coworkMicStop' : micPhase === 'finalizing' ? 'coworkMicFinalizing' : 'coworkMicInput')}
                  >
                    <MicrophoneIcon className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleCall?.()}
                    className={`p-2 rounded-xl transition-all shadow-subtle hover:shadow-card active:scale-95 ${
                      isInCall
                        ? 'bg-red-500 hover:bg-red-600 text-white animate-pulse'
                        : 'bg-green-500 hover:bg-green-600 text-white'
                    }`}
                    aria-label={isInCall ? 'End call' : 'Start call'}
                    title={isInCall ? 'End call' : 'Start voice call'}
                  >
                    {isInCall ? (
                      <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                      </svg>
                    ) : (
                      <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                      </svg>
                    )}
                  </button>
                  {/* 流式中 Send 收起（Enter 即可发送追加指令），只留 Stop 终止（四十二轮） */}
                  {isStreaming ? (
                    <button
                      type="button"
                      onClick={handleStopClick}
                      className="p-2 rounded-lg bg-red-500 hover:bg-red-600 text-white transition-all shadow-subtle hover:shadow-card active:scale-95"
                      aria-label="Stop"
                    >
                      <StopIcon className="h-5 w-5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSubmit}
                      disabled={!canSubmit}
                      className="p-2 rounded-lg bg-claude-accent hover:bg-claude-accentHover text-white transition-all shadow-subtle hover:shadow-card active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                      aria-label="Send"
                    >
                      <PaperAirplaneIcon className="h-5 w-5" />
                    </button>
                  )}
                </div>
              </div>
            </>
          ) : (
          <>
            <textarea
              ref={textareaRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={placeholder}
              disabled={disabled}
              rows={1}
              className={textareaClass}
            />

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleAddFile}
                className="flex-shrink-0 p-1.5 rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover dark:hover:text-claude-darkText hover:text-claude-text transition-colors"
                title={i18nService.t('coworkAddFile')}
                aria-label={i18nService.t('coworkAddFile')}
                disabled={disabled || isAddingFile}
              >
                <PaperClipIcon className="h-4 w-4" />
              </button>
            </div>

            {/* 应用内语音输入（四十二轮）：说话实时回填输入框，再点一次结束收尾 */}
            <button
              type="button"
              onClick={handleMicClick}
              disabled={disabled}
              className={`flex-shrink-0 p-2 rounded-lg transition-all shadow-subtle hover:shadow-card active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed ${
                micPhase === 'recording'
                  ? 'bg-claude-voiceRecording hover:bg-claude-voiceRecording/90 text-white animate-pulse'
                  : 'bg-claude-surfaceHover dark:bg-claude-darkSurfaceHover dark:text-claude-darkTextSecondary text-claude-textSecondary'
              } ${micPhase === 'finalizing' ? 'animate-pulse' : ''}`}
              aria-label={i18nService.t(micPhase === 'recording' ? 'coworkMicStop' : 'coworkMicInput')}
              title={i18nService.t(micPhase === 'recording' ? 'coworkMicStop' : micPhase === 'finalizing' ? 'coworkMicFinalizing' : 'coworkMicInput')}
            >
              <MicrophoneIcon className="h-4 w-4" />
            </button>
            <button
            type="button"
            onClick={onToggleCall}
            className={`flex-shrink-0 p-2 rounded-lg transition-all shadow-subtle hover:shadow-card active:scale-95 ${
              isInCall
                ? 'bg-red-500 hover:bg-red-600 text-white animate-pulse'
                : 'bg-green-500 hover:bg-green-600 text-white'
            }`}
            aria-label={isInCall ? i18nService.t('voiceCallEnd') : i18nService.t('voiceCallStart')}
            title={isInCall ? i18nService.t('voiceCallEnd') : i18nService.t('voiceCallStart')}
          >
            {isInCall ? (
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
              </svg>
            ) : (
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
              </svg>
            )}
          </button>
            {/* 流式中 Send 收起（Enter 即可发送追加指令），只留 Stop 终止（四十二轮） */}
            {isStreaming ? (
              <button
                type="button"
                onClick={handleStopClick}
                className="flex-shrink-0 p-2 rounded-lg bg-red-500 hover:bg-red-600 text-white transition-all shadow-subtle hover:shadow-card active:scale-95"
                aria-label="Stop"
              >
                <StopIcon className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!canSubmit}
                className="flex-shrink-0 p-2 rounded-lg bg-claude-accent hover:bg-claude-accentHover text-white transition-all shadow-subtle hover:shadow-card active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                aria-label="Send"
              >
                <PaperAirplaneIcon className="h-4 w-4" />
              </button>
            )}
          </>
        )}
        </div>
      )}
      {showFolderRequiredWarning && (
        <div className="mt-2 text-xs text-red-500 dark:text-red-400">
          {i18nService.t('coworkSelectFolderFirst')}
        </div>
      )}
    </div>
  );
  }
);

CoworkPromptInput.displayName = 'CoworkPromptInput';

export default CoworkPromptInput;
