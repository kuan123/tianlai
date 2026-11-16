declare module '*/BVHLoader.js' {
  import { AnimationClip, Skeleton } from 'three';
  export class BVHLoader {
    constructor(manager?: any);
    animateBonePositions: boolean;
    animateBoneRotations: boolean;
    load(url: string, onLoad: (result: { skeleton: Skeleton; clip: AnimationClip }) => void, onProgress?: any, onError?: any): void;
    loadAsync(url: string): Promise<{ skeleton: Skeleton; clip: AnimationClip }>;
    parse(text: string): { skeleton: Skeleton; clip: AnimationClip };
  }
}
