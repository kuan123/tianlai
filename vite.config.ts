import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';
import path from 'path';

// https://vitejs.dev/config/
const devPort = 5175;
const katexVersion = process.env.npm_package_dependencies_katex?.replace(/^[~^]/, '') || '0.16.0';

export default defineConfig({
  define: {
    // KaTeX ESM bundle references this compile-time constant.
    __VERSION__: JSON.stringify(katexVersion),
  },
  plugins: [
    react(),
    electron([
      {
        // 主进程入口文件
        entry: 'src/main/main.ts',
        vite: {
          build: {
            sourcemap: !!process.env.ELECTRON_START_URL,
            outDir: 'dist-electron',
            minify: false,
            rollupOptions: {
              external: ['sql.js', 'discord.js', 'zlib-sync', '@discordjs/opus', 'bufferutil', 'utf-8-validate', 'node-nim', 'nim-web-sdk-ng', 'sherpa-onnx-node'],
              output: {
                // Keep CJS format (default), but load via ESM loader.mjs
                inlineDynamicImports: true,
              },
            },
          },
        },
        onstart() {},
      },
      {
        // 预加载脚本入口文件
        entry: 'src/main/preload.ts',
        vite: {
          build: {
            sourcemap: !!process.env.ELECTRON_START_URL,
            outDir: 'dist-electron',
            minify: false,
          },
        },
        onstart() {},
      },
    ]),
    renderer(),
  ],
  base: process.env.NODE_ENV === 'development' ? '/' : './',
  resolve: {
    alias: [
      // Local vendor copies of three.js / three-vrm (dev network cannot reach npm).
      // Longest match first: exact subpath aliases must come before bare 'three'.
      { find: 'three/examples/jsm/loaders/GLTFLoader.js', replacement: path.resolve(__dirname, './src/renderer/avatar/vendor/GLTFLoader.js') },
      { find: 'three/examples/jsm/controls/OrbitControls.js', replacement: path.resolve(__dirname, './src/renderer/avatar/vendor/OrbitControls.js') },
      { find: 'three', replacement: path.resolve(__dirname, './src/renderer/avatar/vendor/three.module.js') },
      { find: '@pixiv/three-vrm', replacement: path.resolve(__dirname, './src/renderer/avatar/vendor/three-vrm.module.min.js') },
      { find: '@', replacement: path.resolve(__dirname, './src/renderer') },
    ],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: !!process.env.ELECTRON_START_URL,
    minify: false,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        avatar: path.resolve(__dirname, 'avatar.html'),
        stage: path.resolve(__dirname, 'stage.html'),
        voiceInputOverlay: path.resolve(__dirname, 'src/renderer/voiceInputOverlay.html'),
        quickNote: path.resolve(__dirname, 'src/renderer/quickNote.html'),
        clipboardHistory: path.resolve(__dirname, 'src/renderer/clipboardHistory.html'),
        stickyNote: path.resolve(__dirname, 'src/renderer/stickyNote.html'),
        commandPalette: path.resolve(__dirname, 'src/renderer/commandPalette.html'),
        featureHub: path.resolve(__dirname, 'src/renderer/featureHub.html'),
        avatarPullout: path.resolve(__dirname, 'src/renderer/avatarPullout.html'),
      },
    },
  },
  server: {
    port: devPort,
    strictPort: true,
    host: 'localhost',
    hmr: {
      port: devPort,
    },
    // 注意：不要开启 usePolling —— 轮询 watcher 会持续阻塞事件循环，
    // 导致 dev server 静态大文件（模型/WASM 内核）以 ~30KB/s 龟速传输
    // 添加 wasm 文件的 MIME 类型支持
    middleware: [(req, res, next) => {
      if (req.url?.endsWith('.wasm')) {
        res.setHeader('Content-Type', 'application/wasm');
      }
      next();
    }],
  },
  optimizeDeps: {
    exclude: ['electron', 'onnxruntime-web'],
    esbuildOptions: {
      define: {
        __VERSION__: JSON.stringify(katexVersion),
      },
    },
  },
  clearScreen: false,
}); 
