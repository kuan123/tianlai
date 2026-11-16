// 工作区路径解析域：workspaceRoot 规范化、会话 cwd 推断工作区根、
// 沙箱客户机路径回映射。自 coworkRunner.ts 原样外提（private 方法改模块函数）。
import fs from 'fs';
import path from 'path';
import { SANDBOX_WORKSPACE_GUEST_ROOT } from './coworkVmRunner';

const TASK_WORKSPACE_CONTAINER_DIR = '.lobsterai-tasks';

export function normalizeWorkspaceRoot(workspaceRoot: string, cwd: string): string {
  const fallbackRoot = path.resolve(cwd);
  const normalizedRoot = workspaceRoot?.trim()
    ? path.resolve(workspaceRoot)
    : fallbackRoot;
  try {
    return fs.realpathSync(normalizedRoot);
  } catch {
    return normalizedRoot;
  }
}

export function inferWorkspaceRootFromSessionCwd(cwd: string): string {
  const resolved = path.resolve(cwd);
  const marker = `${path.sep}${TASK_WORKSPACE_CONTAINER_DIR}${path.sep}`;
  const markerIndex = resolved.lastIndexOf(marker);
  if (markerIndex > 0) {
    return resolved.slice(0, markerIndex);
  }
  return resolved;
}

export function mapSandboxGuestCwdToHost(cwd: string, hostWorkspaceRoot: string): string | null {
  const normalizedInput = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalizedInput) return null;

  const hostRoot = path.resolve(hostWorkspaceRoot);
  const normalizedHostRoot = hostRoot.replace(/\\/g, '/').replace(/\/+$/, '');

  const applyGuestToHost = (guestPath: string): string | null => {
    if (guestPath === SANDBOX_WORKSPACE_GUEST_ROOT) {
      return hostRoot;
    }

    if (guestPath.startsWith(`${SANDBOX_WORKSPACE_GUEST_ROOT}/`)) {
      const relativePath = guestPath.slice(SANDBOX_WORKSPACE_GUEST_ROOT.length).replace(/^\/+/, '');
      return relativePath ? path.resolve(hostRoot, ...relativePath.split('/')) : hostRoot;
    }

    return null;
  };

  // Native guest paths from sandbox runtime.
  const directMapped = applyGuestToHost(normalizedInput);
  if (directMapped) return directMapped;

  // Windows may resolve "/workspace/project" to "C:/workspace/project". Map this back.
  const windowsGuestMatch = normalizedInput.match(/^[A-Za-z]:(\/workspace\/project(?:\/.*)?)$/);
  if (windowsGuestMatch) {
    const windowsMapped = applyGuestToHost(windowsGuestMatch[1]);
    if (windowsMapped) return windowsMapped;
  }

  // Guard against accidentally remapping the already-correct host root.
  if (normalizedInput === normalizedHostRoot) {
    return hostRoot;
  }

  return null;
}
