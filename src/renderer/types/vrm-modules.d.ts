declare module 'three' {
  export class Scene { add(...o: any[]): void; remove(o: any): void; }
  export class PerspectiveCamera {
    position: { set(x: number, y: number, z: number): void };
    lookAt(x: number, y: number, z: number): void;
    aspect: number;
    updateProjectionMatrix(): void;
    constructor(fov: number, aspect: number, near: number, far: number);
  }
  export class WebGLRenderer {
    domElement: HTMLElement;
    setPixelRatio(r: number): void;
    setClearColor(c: number, a: number): void;
    setSize(w: number, h: number, ufs: boolean): void;
    render(s: any, c: any): void;
    dispose(): void;
    constructor(params?: any);
  }
  export class HemisphereLight {
    position: { set(x: number, y: number, z: number): void };
    constructor(skyColor?: any, groundColor?: any, intensity?: number);
  }
  export class DirectionalLight {
    position: { set(x: number, y: number, z: number): void };
    constructor(color?: any, intensity?: number);
  }
  export class Clock {
    getDelta(): number;
    constructor();
  }
  export class GLTFLoader {
    register(cb: (parser: any) => any): void;
    loadAsync(url: string): Promise<any>;
    parse(data: ArrayBuffer | string, path: string, onLoad: (gltf: any) => void, onError: (err: any) => void): void;
  }
  const _default: any;
  export default _default;
}

declare module 'three/examples/jsm/loaders/GLTFLoader.js' {
  export class GLTFLoader {
    register(cb: (parser: any) => any): void;
    loadAsync(url: string): Promise<any>;
    parse(data: ArrayBuffer | string, path: string, onLoad: (gltf: any) => void, onError: (err: any) => void): void;
  }
}

declare module '@pixiv/three-vrm' {
  export class VRMLoaderPlugin {
    constructor(parser: any);
  }
  export const VRMUtils: {
    rotateVRM0(vrm: any): void;
    deepDispose(scene: any): void;
    removeUnnecessaryVertices(root: any): void;
  };
}
