export interface VoiceInfo {
  voiceId: string;
  name: string;
  description: string;
  type: 'preset' | 'custom';
  gender?: 'male' | 'female' | 'child';
}

export interface CustomVoiceCreateRequest {
  voiceId: string;
  promptText: string;
  promptWav: File;
}
