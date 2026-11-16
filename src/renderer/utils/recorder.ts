export class AudioRecorder {
  private mediaRecorder: MediaRecorder | null = null;
  private audioChunks: Blob[] = [];
  private stream: MediaStream | null = null;
  
  async start(): Promise<void> {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          sampleRate: 16000,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        } 
      });
      this.mediaRecorder = new MediaRecorder(this.stream);
      this.audioChunks = [];
      
      this.mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          this.audioChunks.push(event.data);
        }
      };
      
      this.mediaRecorder.start();
      console.log('[AudioRecorder] Recording started');
    } catch (error) {
      console.error('[AudioRecorder] Failed to start recording:', error);
      throw error;
    }
  }
  
  async stop(): Promise<Blob> {
    return new Promise((resolve) => {
      if (!this.mediaRecorder) {
        resolve(new Blob());
        return;
      }
      
      this.mediaRecorder.onstop = async () => {
        const audioBlob = new Blob(this.audioChunks, { type: 'audio/wav' });
        this.audioChunks = [];
        
        if (this.stream) {
          this.stream.getTracks().forEach(track => track.stop());
          this.stream = null;
        }
        
        console.log('[AudioRecorder] Recording stopped, raw blob size:', audioBlob.size);
        
        // 将音频转换为 16kHz, 16bit, 单声道的 WAV 格式
        const convertedBlob = await this.convertToWav(audioBlob);
        console.log('[AudioRecorder] Converted blob size:', convertedBlob.size);
        
        resolve(convertedBlob);
      };
      
      this.mediaRecorder.stop();
    });
  }
  
  private async convertToWav(audioBlob: Blob): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const audioContext = new AudioContext();
      
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const arrayBuffer = reader.result as ArrayBuffer;
          const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
          
          // 创建目标采样率为 16kHz 的 AudioBuffer
          const targetSampleRate = 16000;
          const sampleRateRatio = targetSampleRate / audioBuffer.sampleRate;
          const newLength = Math.floor(audioBuffer.length * sampleRateRatio);
          const offlineContext = new OfflineAudioContext(1, newLength, targetSampleRate);
          
          // 创建缓冲区并复制数据
          const sourceBuffer = offlineContext.createBuffer(1, newLength, targetSampleRate);
          const sourceData = sourceBuffer.getChannelData(0);
          const originalData = audioBuffer.getChannelData(0);
          
          // 简单的线性插值重采样
          for (let i = 0; i < newLength; i++) {
            const originalIndex = i / sampleRateRatio;
            const leftIndex = Math.floor(originalIndex);
            const rightIndex = Math.min(leftIndex + 1, originalData.length - 1);
            const fraction = originalIndex - leftIndex;
            sourceData[i] = originalData[leftIndex] * (1 - fraction) + originalData[rightIndex] * fraction;
          }
          
          // 将 Float32Array 转换为 Int16Array (16bit)
          const int16Array = new Int16Array(newLength);
          for (let i = 0; i < newLength; i++) {
            const sample = sourceData[i];
            const clampedSample = Math.max(-1, Math.min(1, sample));
            int16Array[i] = clampedSample < 0 ? clampedSample * 0x8000 : clampedSample * 0x7FFF;
          }
          
          // 创建 WAV 文件头
          const wavBuffer = this.createWavHeader(int16Array, targetSampleRate);
          
          resolve(new Blob([wavBuffer], { type: 'audio/wav' }));
          audioContext.close();
        } catch (error) {
          console.error('[AudioRecorder] Failed to convert audio:', error);
          reject(error);
          audioContext.close();
        }
      };
      
      reader.onerror = () => {
        reject(new Error('Failed to read audio blob'));
        audioContext.close();
      };
      
      reader.readAsArrayBuffer(audioBlob);
    });
  }
  
  private createWavHeader(data: Int16Array, sampleRate: number): ArrayBuffer {
    const buffer = new ArrayBuffer(44 + data.length * 2);
    const view = new DataView(buffer);
    
    // WAV 文件头
    this.writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + data.length * 2, true);
    this.writeString(view, 8, 'WAVE');
    this.writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // 单声道
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); // 字节率
    view.setUint16(32, 2, true); // 块对齐
    view.setUint16(34, 16, true); // 位深度
    this.writeString(view, 36, 'data');
    view.setUint32(40, data.length * 2, true);
    
    // 写入音频数据
    for (let i = 0; i < data.length; i++) {
      view.setInt16(44 + i * 2, data[i], true);
    }
    
    return buffer;
  }
  
  private writeString(view: DataView, offset: number, string: string): void {
    for (let i = 0; i < string.length; i++) {
      view.setUint8(offset + i, string.charCodeAt(i));
    }
  }
  
  isRecording(): boolean {
    return this.mediaRecorder?.state === 'recording';
  }
}
