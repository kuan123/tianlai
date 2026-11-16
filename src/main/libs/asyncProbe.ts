// 异步子进程探测工具。
//
// 环境探测（注册表 PATH、git-bash 健康、where/which、CLI --version 等）此前用
// execSync/spawnSync 在 Electron 主进程上同步执行，首次触发（首条会话消息或启动预热）
// 会冻结主进程事件循环（实测 11-14s，见 requirements/20260825-首条消息阻塞优化）。
// 本模块提供永不 reject 的 execFile 封装，结果形状对齐 spawnSync 的返回
//（error / status / stdout / stderr），便于把既有同步探测逻辑平移为异步版本。

import { execFile } from 'child_process';

export interface AsyncProbeResult {
  error: Error | null;
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run a command without blocking the main-process event loop.
 *
 * Never rejects — spawn failures and timeouts are reported via
 * { error } / non-zero status, matching spawnSync semantics.
 */
export function probeCommandAsync(
  command: string,
  args: string[],
  options: {
    timeout: number;
    env?: Record<string, string | undefined>;
    cwd?: string;
    shell?: boolean;
  }
): Promise<AsyncProbeResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        command,
        args,
        {
          encoding: 'utf-8',
          timeout: options.timeout,
          windowsHide: process.platform === 'win32',
          cwd: options.cwd,
          shell: options.shell,
          env: options.env as NodeJS.ProcessEnv | undefined,
          maxBuffer: 10 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          // execFile 的 error.code 在子进程非零退出时是退出码（number），
          // spawn 失败/超时时是 errno 字符串（'ENOENT' 等）。
          const exitCode = error && typeof (error as NodeJS.ErrnoException).code === 'number'
            ? (error as unknown as { code: number }).code
            : error
              ? null
              : 0;
          resolve({
            error: error ?? null,
            status: exitCode,
            stdout: stdout == null ? '' : String(stdout),
            stderr: stderr == null ? '' : String(stderr),
          });
        }
      );
    } catch (error) {
      resolve({
        error: error instanceof Error ? error : new Error(String(error)),
        status: null,
        stdout: '',
        stderr: '',
      });
    }
  });
}
