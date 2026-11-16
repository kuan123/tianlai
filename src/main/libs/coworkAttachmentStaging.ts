// 附件暂存域：提示词内"输入文件:"行解析、路径回解、工作区外文件 staged 进
// .cowork-temp/attachments、Windows 串行通道推送，及引用文件推断增补。
// 自 coworkRunner.ts 原样外提（private 方法改模块函数，this.xxx 同域调用改直调）。
import fs from 'fs';
import path from 'path';
import { cpRecursiveSync } from '../fsCompat';
import { coworkLog } from './coworkLogger';
import { SANDBOX_WORKSPACE_GUEST_ROOT, type VirtioSerialBridge } from './coworkVmRunner';

const ATTACHMENT_LINE_RE = /^\s*(?:[-*]\s*)?(输入文件|input\s*file)\s*[:：]\s*(.+?)\s*$/i;
const INFERRED_FILE_REFERENCE_RE = /([^\s"'`，。！？：:；;（）()\[\]{}<>《》【】]+?\.[A-Za-z][A-Za-z0-9]{0,7})/g;
const SANDBOX_ATTACHMENT_DIR = path.join('.cowork-temp', 'attachments');
const INFERRED_FILE_SEARCH_IGNORE = new Set(['.git', 'node_modules', '.cowork-temp', '.idea', '.vscode']);

export type AttachmentEntry = {
  lineIndex: number;
  label: string;
  rawPath: string;
};

export function parseAttachmentEntries(prompt: string): AttachmentEntry[] {
  const lines = prompt.split(/\r?\n/);
  const entries: AttachmentEntry[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = line.match(ATTACHMENT_LINE_RE);
    if (!match?.[1] || !match[2]) continue;
    entries.push({
      lineIndex: i,
      label: match[1],
      rawPath: match[2].trim(),
    });
  }
  return entries;
}

export function resolveAttachmentPath(inputPath: string, cwd: string): string {
  if (inputPath.startsWith('~/')) {
    const home = process.env.HOME || process.env.USERPROFILE || '';
    return home ? path.resolve(home, inputPath.slice(2)) : path.resolve(cwd, inputPath);
  }
  return path.isAbsolute(inputPath) ? path.resolve(inputPath) : path.resolve(cwd, inputPath);
}

export function toWorkspaceRelativePromptPath(cwd: string, absolutePath: string): string {
  const relative = path.relative(cwd, absolutePath);
  const normalized = relative.split(path.sep).join('/');
  if (!normalized || normalized === '.') {
    return './';
  }
  return normalized.startsWith('.') ? normalized : `./${normalized}`;
}

export function stageExternalAttachment(
  cwd: string,
  sourcePath: string,
  sessionId: string,
  index: number
): string | null {
  if (!fs.existsSync(sourcePath)) {
    return null;
  }

  try {
    const sourceStat = fs.statSync(sourcePath);
    const stageRoot = path.join(cwd, SANDBOX_ATTACHMENT_DIR, sessionId);
    fs.mkdirSync(stageRoot, { recursive: true });

    const baseName = path.basename(sourcePath) || `attachment-${index + 1}`;
    const parsed = path.parse(baseName);
    let targetPath = path.join(stageRoot, baseName);
    let suffix = 1;
    while (fs.existsSync(targetPath)) {
      targetPath = path.join(stageRoot, `${parsed.name}-${suffix}${parsed.ext}`);
      suffix += 1;
    }

    if (sourceStat.isDirectory()) {
      cpRecursiveSync(sourcePath, targetPath, { force: true });
    } else {
      fs.copyFileSync(sourcePath, targetPath);
    }

    return toWorkspaceRelativePromptPath(cwd, targetPath);
  } catch (error) {
    console.warn('[cowork] Failed to stage sandbox attachment:', sourcePath, error);
    return null;
  }
}

/**
 * Push staged attachment files from .cowork-temp/attachments/{sessionId}/ to
 * the sandbox VM via virtio-serial bridge.  On macOS/Linux, attachments are
 * accessible via 9p mount, so this is only needed on Windows (serial mode).
 */
export function pushStagedAttachmentsToSandbox(
  bridge: VirtioSerialBridge,
  cwd: string,
  sessionId: string
): void {
  const stageRoot = path.join(cwd, SANDBOX_ATTACHMENT_DIR, sessionId);
  if (!fs.existsSync(stageRoot)) {
    return;
  }

  const files: { relativePath: string; data: Buffer }[] = [];
  const scan = (dir: string, base: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = base ? `${base}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        scan(fullPath, relPath);
      } else if (entry.isFile()) {
        try {
          files.push({ relativePath: relPath, data: fs.readFileSync(fullPath) });
        } catch { /* skip unreadable files */ }
      }
    }
  };
  scan(stageRoot, '');

  if (files.length === 0) {
    return;
  }

  const guestAttachmentDir = `${SANDBOX_ATTACHMENT_DIR.split(path.sep).join('/')}/${sessionId}`;
  for (const file of files) {
    bridge.pushFile(
      SANDBOX_WORKSPACE_GUEST_ROOT,
      `${guestAttachmentDir}/${file.relativePath}`,
      file.data
    );
  }
  coworkLog('INFO', 'runSandbox', 'Pushed staged attachments to sandbox', {
    sessionId,
    fileCount: files.length,
    files: files.map((f) => f.relativePath).join(', '),
  });
}

export function preparePromptForSandbox(prompt: string, cwd: string, sessionId: string): {
  prompt: string;
  unresolved: string[];
} {
  const lines = prompt.split(/\r?\n/);
  const entries = parseAttachmentEntries(prompt);
  if (entries.length === 0) {
    return { prompt, unresolved: [] };
  }

  const unresolved: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const resolvedPath = resolveAttachmentPath(entry.rawPath, cwd);
    const relative = path.relative(cwd, resolvedPath);
    const isOutside = relative.startsWith('..') || path.isAbsolute(relative);

    let sandboxPath: string | null;
    if (isOutside) {
      sandboxPath = stageExternalAttachment(cwd, resolvedPath, sessionId, i);
    } else {
      sandboxPath = toWorkspaceRelativePromptPath(cwd, resolvedPath);
    }

    if (!sandboxPath) {
      unresolved.push(entry.rawPath);
      continue;
    }

    lines[entry.lineIndex] = `${entry.label}: ${sandboxPath}`;
  }

  return {
    prompt: lines.join('\n'),
    unresolved,
  };
}

export function findWorkspaceFileByName(cwd: string, fileName: string, maxMatches = 2): string[] {
  if (!fileName) {
    return [];
  }

  const matches: string[] = [];
  const queue: string[] = [cwd];
  while (queue.length > 0 && matches.length < maxMatches) {
    const current = queue.shift();
    if (!current) continue;

    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (matches.length >= maxMatches) break;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (INFERRED_FILE_SEARCH_IGNORE.has(entry.name)) {
          continue;
        }
        queue.push(fullPath);
        continue;
      }
      if (entry.isFile() && entry.name === fileName) {
        matches.push(fullPath);
      }
    }
  }

  return matches;
}

export function resolveInferredFilePath(candidate: string, cwd: string): string | null {
  const resolved = resolveAttachmentPath(candidate, cwd);
  if (fs.existsSync(resolved)) {
    return resolved;
  }

  if (candidate.includes('/') || candidate.includes('\\')) {
    return null;
  }

  const matches = findWorkspaceFileByName(cwd, candidate, 2);
  if (matches.length === 1 && fs.existsSync(matches[0])) {
    return path.resolve(matches[0]);
  }

  return null;
}

export function inferReferencedWorkspaceFiles(prompt: string, cwd: string): string[] {
  const matches = Array.from(prompt.matchAll(INFERRED_FILE_REFERENCE_RE));
  if (matches.length === 0) {
    return [];
  }

  const existing = new Set<string>();
  const inferred: string[] = [];

  for (const match of matches) {
    const candidate = match[1]?.trim();
    if (!candidate || candidate.includes('://')) {
      continue;
    }

    const resolved = resolveInferredFilePath(candidate, cwd);
    if (!resolved) {
      continue;
    }

    const relative = path.relative(cwd, resolved);
    const isOutside = relative.startsWith('..') || path.isAbsolute(relative);
    if (isOutside || existing.has(resolved)) {
      continue;
    }

    existing.add(resolved);
    inferred.push(resolved);
  }

  return inferred;
}

export function augmentPromptWithReferencedWorkspaceFiles(prompt: string, cwd: string): string {
  const existingAttachmentPaths = new Set<string>();
  for (const entry of parseAttachmentEntries(prompt)) {
    existingAttachmentPaths.add(resolveAttachmentPath(entry.rawPath, cwd));
  }

  const inferred = inferReferencedWorkspaceFiles(prompt, cwd);
  const linesToAppend: string[] = [];
  for (const filePath of inferred) {
    if (existingAttachmentPaths.has(filePath)) {
      continue;
    }
    linesToAppend.push(`输入文件: ${toWorkspaceRelativePromptPath(cwd, filePath)}`);
  }

  if (linesToAppend.length === 0) {
    return prompt;
  }

  const separator = prompt.trimEnd().length > 0 ? '\n\n' : '';
  return `${prompt.trimEnd()}${separator}${linesToAppend.join('\n')}`;
}

// 提示词中位于工作目录之外的附件检测。自 coworkRunner.ts 原样外提
// （private 方法改模块函数）。

export function findAttachmentsOutsideCwd(prompt: string, cwd: string): string[] {
  const attachments = parseAttachmentEntries(prompt);
  if (attachments.length === 0) {
    return [];
  }

  const resolvedCwd = path.resolve(cwd);
  const outside: string[] = [];
  for (const attachment of attachments) {
    const resolvedPath = resolveAttachmentPath(attachment.rawPath, resolvedCwd);
    const relative = path.relative(resolvedCwd, resolvedPath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      outside.push(attachment.rawPath);
    }
  }
  return outside;
}
