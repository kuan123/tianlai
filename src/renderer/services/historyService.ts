// 语音输入历史（时间线）：把每次语音输入的文本与录音（WAV）写入主进程历史库
// 录音数据在渲染层合并 PCM 并加 WAV 头，主进程只负责落盘

export interface VoiceSessionRecordInput {
  id: string;
  startedAt: number;
  endedAt: number;
  rawText: string;
  text: string;
  asrModel: string;
  sampleRate: number;
  durationMs: number;
  audioChunks: Blob[];
}

/** 合并 int16 PCM 分片并写入 44 字节 WAV 头（mono / 16bit）；无数据返回 null */
export const buildWav = async (chunks: Blob[], sampleRate: number): Promise<ArrayBuffer | null> => {
  const buffers: ArrayBuffer[] = [];
  let totalSamples = 0;
  for (const chunk of chunks) {
    const ab = await chunk.arrayBuffer();
    if (ab.byteLength === 0) continue;
    buffers.push(ab);
    totalSamples += ab.byteLength >> 1;
  }
  if (totalSamples === 0) return null;

  const bytesPerSample = 2;
  const dataSize = totalSamples * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);          // fmt chunk size
  view.setUint16(20, 1, true);           // PCM
  view.setUint16(22, 1, true);           // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true); // byte rate
  view.setUint16(32, bytesPerSample, true);              // block align
  view.setUint16(34, 16, true);          // bits per sample
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (const ab of buffers) {
    new Uint8Array(buffer, offset).set(new Uint8Array(ab));
    offset += ab.byteLength;
  }
  return buffer;
};

/** 会话结束后落一条历史记录（含录音），成功返回记录 id（供事项加工），失败仅打日志、不影响输入链路 */
export const recordVoiceSession = async (input: VoiceSessionRecordInput): Promise<string | null> => {
  try {
    const wav = await buildWav(input.audioChunks, input.sampleRate);
    const r = await window.electron.history.addRecord(
      {
        id: input.id,
        startedAt: input.startedAt,
        endedAt: input.endedAt,
        rawText: input.rawText,
        text: input.text,
        asrModel: input.asrModel,
        sampleRate: input.sampleRate,
        durationMs: input.durationMs,
      },
      wav ?? undefined
    );
    if (!r.success) {
      console.error('[History] recordVoiceSession failed:', r.error);
      return null;
    }
    return input.id;
  } catch (e) {
    console.error('[History] recordVoiceSession error:', e);
    return null;
  }
};

export interface MeetingSessionRecordInput {
  id: string;
  startedAt: number;
  endedAt: number;
  text: string;
  asrModel: string;
  durationMs: number;
  /** 左声道（麦克风）与右声道（扬声器）16k int16 PCM，交织为立体声 WAV */
  left: Int16Array;
  right: Int16Array;
}

/** 双通道立体声 WAV（左=麦克风，右=扬声器；短的一侧末尾补零对齐），无数据返回 null */
export const buildStereoWav = (left: Int16Array, right: Int16Array, sampleRate: number): ArrayBuffer | null => {
  const n = Math.max(left.length, right.length);
  if (n === 0) return null;
  const bytesPerSample = 2;
  const channels = 2;
  const dataSize = n * channels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeString = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);            // PCM
  view.setUint16(22, channels, true);     // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);
  const interleaved = new Int16Array(n * channels);
  for (let i = 0; i < n; i++) {
    interleaved[i * 2] = i < left.length ? left[i] : 0;
    interleaved[i * 2 + 1] = i < right.length ? right[i] : 0;
  }
  new Uint8Array(buffer, 44).set(new Uint8Array(interleaved.buffer));
  return buffer;
};

/** 会议结束后落一条历史记录（立体声录音），成功返回记录 id（供事项加工） */
export const recordMeetingSession = async (input: MeetingSessionRecordInput): Promise<string | null> => {
  try {
    const wav = buildStereoWav(input.left, input.right, 16000);
    const r = await window.electron.history.addRecord(
      {
        id: input.id,
        startedAt: input.startedAt,
        endedAt: input.endedAt,
        rawText: input.text,
        text: input.text,
        asrModel: input.asrModel,
        sampleRate: 16000,
        durationMs: input.durationMs,
      },
      wav ?? undefined
    );
    if (!r.success) {
      console.error('[History] recordMeetingSession failed:', r.error);
      return null;
    }
    return input.id;
  } catch (e) {
    console.error('[History] recordMeetingSession error:', e);
    return null;
  }
};
