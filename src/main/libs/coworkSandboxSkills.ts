// 沙箱技能域：宿主技能根收集（env/系统提示词 location/打包资源）、技能条目收集、
// 挂载配置解析，及宿主↔客户机技能路径改写。自 coworkRunner.ts 原样外提
// （private 方法改模块函数，this.xxx 同域调用改直调）。
import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import { coworkLog } from './coworkLogger';
import { escapeRegExp, findSkillsMarkerIndex, isPathWithin, resolveSkillPathFromRoots, SKILLS_MARKER } from './coworkSkillPathResolver';
import { getSkillsRoot } from './coworkUtil';
import type { SandboxCwdMapping, SandboxExtraMount } from './coworkVmRunner';

const SANDBOX_SKILLS_MOUNT_TAG = 'skills';
// On macOS/Linux, keep sandbox skills outside the project workspace mount to
// avoid creating SKILLs directories in the user's selected host folder.
// On Windows, keep historical path for compatibility with serial-mode flows.
const SANDBOX_SKILLS_GUEST_PATH = '/workspace/skills';
const SANDBOX_SKILLS_GUEST_PATH_WINDOWS = '/workspace/project/SKILLs';

export type SandboxSkillEntry = {
  skillId: string;
  hostPath: string;
  guestPath: string;
  mountTag: string;
};

export type SandboxSkillRootMount = {
  hostRoot: string;
  guestRoot: string;
  mountTag: string;
};

export type SandboxSkillRewriteOptions = {
  guestSkillsRoot?: string | null;
  hostSkillsRoots?: string[];
  hostSkillsRootMounts?: SandboxSkillRootMount[];
};

export function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

export function extractHostSkillRootsFromPrompt(systemPrompt: string): string[] {
  if (!systemPrompt || !systemPrompt.includes('<location>')) {
    return [];
  }

  const roots = new Set<string>();
  const locationRe = /<location>(.*?)<\/location>/g;
  let match: RegExpExecArray | null;
  while ((match = locationRe.exec(systemPrompt)) !== null) {
    const rawLocation = match[1]?.trim();
    if (!rawLocation || !path.isAbsolute(rawLocation)) {
      continue;
    }

    const normalized = path.resolve(rawLocation);
    const normalizedPosix = normalized.replace(/\\/g, '/');
    const markerIndex = findSkillsMarkerIndex(normalizedPosix);
    const rootFromMarker = markerIndex < 0
      ? null
      : normalizedPosix.slice(0, markerIndex + SKILLS_MARKER.length - 1);

    if (rootFromMarker) {
      roots.add(path.resolve(rootFromMarker));
      continue;
    }

    roots.add(path.resolve(path.dirname(path.dirname(normalized))));
  }

  return Array.from(roots);
}

export function collectHostSkillsRoots(
  env: Record<string, string | undefined>,
  cwdMapping: SandboxCwdMapping,
  systemPrompt: string
): string[] {
  const candidates: string[] = [];
  const pushCandidate = (candidate?: string | null) => {
    if (!candidate) return;
    const resolved = path.resolve(candidate);
    if (!candidates.includes(resolved)) {
      candidates.push(resolved);
    }
  };

  pushCandidate(env.SKILLS_ROOT);
  pushCandidate(env.LOBSTERAI_SKILLS_ROOT);
  for (const root of extractHostSkillRootsFromPrompt(systemPrompt)) {
    pushCandidate(root);
  }
  pushCandidate(getSkillsRoot());

  if (app.isPackaged) {
    pushCandidate(path.join(process.resourcesPath, 'SKILLs'));
    pushCandidate(path.join(process.resourcesPath, 'skills'));
    pushCandidate(path.join(app.getAppPath(), 'SKILLs'));
    pushCandidate(path.join(app.getAppPath(), 'skills'));
  }

  pushCandidate(path.join(cwdMapping.hostPath, 'SKILLs'));
  pushCandidate(path.join(cwdMapping.hostPath, 'skills'));

  return candidates.filter((candidate) => isDirectory(candidate));
}

export function collectSandboxSkillEntries(
  hostSkillsRoots: string[],
  guestSkillsRoot: string
): SandboxSkillEntry[] {
  const bySkillId = new Map<string, string>();
  const orderedSkillIds: string[] = [];

  const upsertSkill = (skillId: string, hostPath: string) => {
    if (bySkillId.has(skillId)) {
      const index = orderedSkillIds.indexOf(skillId);
      if (index >= 0) {
        orderedSkillIds.splice(index, 1);
      }
    }
    bySkillId.set(skillId, hostPath);
    orderedSkillIds.push(skillId);
  };

  const collectFromSkillDir = (skillDir: string) => {
    const skillPath = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillPath)) {
      return;
    }
    const skillId = path.basename(skillDir);
    if (!skillId) {
      return;
    }
    upsertSkill(skillId, path.resolve(skillDir));
  };

  for (const root of hostSkillsRoots) {
    const resolvedRoot = path.resolve(root);
    if (!isDirectory(resolvedRoot)) {
      continue;
    }

    // Root itself can be a skill directory.
    collectFromSkillDir(resolvedRoot);

    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(resolvedRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) {
        continue;
      }
      collectFromSkillDir(path.join(resolvedRoot, entry.name));
    }
  }

  return orderedSkillIds.map((skillId, index) => {
    const hostPath = bySkillId.get(skillId)!;
    const guestPath = `${guestSkillsRoot}/${skillId}`.replace(/\/+/g, '/');
    return {
      skillId,
      hostPath,
      guestPath,
      mountTag: `${SANDBOX_SKILLS_MOUNT_TAG}${index}`,
    };
  });
}

export function resolveSandboxSkillsConfig(
  hostSkillsRoots: string[],
  runtimePlatform: string
): {
  guestSkillsRoot: string | null;
  skillEntries: SandboxSkillEntry[];
  extraMounts: SandboxExtraMount[];
  skillMounts: Record<string, { tag: string; guestPath: string }>;
  rootMounts: SandboxSkillRootMount[];
} {
  const guestSkillsRoot = runtimePlatform === 'win32'
    ? SANDBOX_SKILLS_GUEST_PATH_WINDOWS
    : SANDBOX_SKILLS_GUEST_PATH;
  const skillEntries = collectSandboxSkillEntries(hostSkillsRoots, guestSkillsRoot);
  if (skillEntries.length === 0) {
    return {
      guestSkillsRoot: null,
      skillEntries: [],
      extraMounts: [],
      skillMounts: {},
      rootMounts: [],
    };
  }

  if (runtimePlatform === 'win32') {
    // Windows sandbox uses virtio-serial sync instead of 9p mounts.
    return {
      guestSkillsRoot,
      skillEntries,
      extraMounts: [],
      skillMounts: {},
      rootMounts: [],
    };
  }

  const keyOf = (target: string): string => (
    process.platform === 'win32' ? target.toLowerCase() : target
  );
  const entryRoots = new Set<string>();
  for (const entry of skillEntries) {
    entryRoots.add(path.resolve(path.dirname(entry.hostPath)));
  }

  const mountHostRoots: string[] = [];
  const seenMountRoots = new Set<string>();
  const pushMountRoot = (candidate: string) => {
    const resolved = path.resolve(candidate);
    if (!entryRoots.has(resolved) || !isDirectory(resolved)) {
      return;
    }
    const key = keyOf(resolved);
    if (seenMountRoots.has(key)) {
      return;
    }
    seenMountRoots.add(key);
    mountHostRoots.push(resolved);
  };

  for (const root of hostSkillsRoots) {
    pushMountRoot(root);
  }
  for (const root of entryRoots) {
    pushMountRoot(root);
  }

  const rootMounts = mountHostRoots.map<SandboxSkillRootMount>((hostRoot, index) => ({
    hostRoot,
    guestRoot: index === 0 ? guestSkillsRoot : `${guestSkillsRoot}-roots/${index}`,
    mountTag: `${SANDBOX_SKILLS_MOUNT_TAG}${index}`,
  }));

  const extraMounts = rootMounts.map(({ hostRoot, mountTag }) => ({ hostPath: hostRoot, mountTag }));
  const skillMounts = rootMounts.reduce<Record<string, { tag: string; guestPath: string }>>((acc, entry, index) => {
    acc[`skillsRoot${index}`] = {
      tag: entry.mountTag,
      guestPath: entry.guestRoot,
    };
    return acc;
  }, {});

  return {
    guestSkillsRoot,
    skillEntries,
    extraMounts,
    skillMounts,
    rootMounts,
  };
}

export function rewriteSkillPathsForSandbox(
  content: string,
  skillPath: string,
  options: SandboxSkillRewriteOptions
): string {
  const mappings = buildSandboxSkillRootMappings(options);
  const guestSkillsRoot = options.guestSkillsRoot?.trim();
  if (!guestSkillsRoot) {
    return content;
  }

  let rewritten = content;
  for (const mapping of mappings) {
    const sourceVariants = new Set<string>([
      mapping.hostRoot,
      mapping.hostRoot.replace(/\\/g, '/'),
    ]);
    for (const variant of sourceVariants) {
      if (!variant || variant === mapping.guestRoot) continue;
      rewritten = rewritten.replace(new RegExp(escapeRegExp(variant), 'gi'), mapping.guestRoot);
    }
  }

  const skillRoot = path.resolve(path.dirname(path.dirname(skillPath)));
  const mappedSkillRoot = mapHostSkillPathToSandboxPath(skillRoot, options) ?? guestSkillsRoot;
  const skillRootVariants = new Set<string>([skillRoot, skillRoot.replace(/\\/g, '/')]);
  for (const variant of skillRootVariants) {
    if (!variant || variant === mappedSkillRoot) continue;
    rewritten = rewritten.replace(new RegExp(escapeRegExp(variant), 'gi'), mappedSkillRoot);
  }

  return rewritten;
}

export function rewriteSkillLocationForSandbox(
  skillLocation: string,
  options: SandboxSkillRewriteOptions
): string | null {
  const guestSkillsRoot = options.guestSkillsRoot?.trim();
  if (!guestSkillsRoot) {
    return null;
  }

  const rawLocation = skillLocation.trim();
  if (!rawLocation) {
    return null;
  }

  const normalizedRawLocation = rawLocation.replace(/\\/g, '/');
  const guestRoots = new Set<string>([guestSkillsRoot]);
  for (const mapping of options.hostSkillsRootMounts ?? []) {
    if (!mapping.guestRoot) continue;
    guestRoots.add(mapping.guestRoot.replace(/\\/g, '/').replace(/\/+$/, ''));
  }
  for (const guestRoot of guestRoots) {
    if (!guestRoot) continue;
    if (normalizedRawLocation === guestRoot || normalizedRawLocation.startsWith(`${guestRoot}/`)) {
      return normalizedRawLocation;
    }
  }

  const mappedHostLocation = mapHostSkillPathToSandboxPath(rawLocation, options);
  if (mappedHostLocation) {
    return mappedHostLocation;
  }

  const normalizedPosix = rawLocation.replace(/\\/g, '/');
  const markerIndex = findSkillsMarkerIndex(normalizedPosix);
  if (markerIndex >= 0) {
    const relative = normalizedPosix.slice(markerIndex + SKILLS_MARKER.length);
    if (relative) {
      return `${guestSkillsRoot}/${relative}`.replace(/\/+/g, '/');
    }
  }

  return null;
}

export function rewriteSkillReferencesForSandbox(
  systemPrompt: string,
  options: SandboxSkillRewriteOptions
): { prompt: string; hasRewrite: boolean } {
  if (!systemPrompt) {
    return { prompt: systemPrompt, hasRewrite: false };
  }

  const guestSkillsRoot = options.guestSkillsRoot?.trim();
  if (!guestSkillsRoot) {
    return { prompt: systemPrompt, hasRewrite: false };
  }

  let hasRewrite = false;
  let rewritten = systemPrompt.replace(
    /<(location|directory)>(.*?)<\/(location|directory)>/g,
    (fullMatch: string, openTag: string, rawLocation: string, closeTag: string) => {
      if (openTag !== closeTag) {
        return fullMatch;
      }
      const mapped = rewriteSkillLocationForSandbox(rawLocation, options);
      if (!mapped) {
        return fullMatch;
      }
      hasRewrite = true;
      return `<${openTag}>${mapped}</${closeTag}>`;
    }
  );

  for (const mapping of buildSandboxSkillRootMappings(options)) {
    const variants = new Set<string>([
      mapping.hostRoot,
      mapping.hostRoot.replace(/\\/g, '/'),
    ]);
    let next = rewritten;
    for (const variant of variants) {
      if (!variant || variant === mapping.guestRoot) continue;
      next = next.replace(new RegExp(escapeRegExp(variant), 'gi'), mapping.guestRoot);
    }
    if (next !== rewritten) {
      hasRewrite = true;
      rewritten = next;
    }
  }

  return { prompt: rewritten, hasRewrite };
}

export function buildSandboxSkillRootMappings(
  options: SandboxSkillRewriteOptions
): Array<{ hostRoot: string; guestRoot: string }> {
  const mappings: Array<{ hostRoot: string; guestRoot: string }> = [];
  const seen = new Set<string>();
  const keyOf = (target: string): string => (
    process.platform === 'win32' ? target.toLowerCase() : target
  );

  const pushMapping = (hostRoot: string, guestRoot: string) => {
    if (!hostRoot || !guestRoot) return;
    const resolvedHostRoot = path.resolve(hostRoot);
    const normalizedGuestRoot = guestRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!normalizedGuestRoot) return;
    const key = keyOf(resolvedHostRoot);
    if (seen.has(key)) return;
    seen.add(key);
    mappings.push({
      hostRoot: resolvedHostRoot,
      guestRoot: normalizedGuestRoot,
    });
  };

  for (const mount of options.hostSkillsRootMounts ?? []) {
    if (!mount?.hostRoot || !mount?.guestRoot) continue;
    pushMapping(mount.hostRoot, mount.guestRoot);
  }

  if (mappings.length === 0) {
    const guestSkillsRoot = options.guestSkillsRoot?.trim();
    if (!guestSkillsRoot) {
      return mappings;
    }
    for (const root of options.hostSkillsRoots ?? []) {
      if (!root) continue;
      pushMapping(root, guestSkillsRoot);
    }
  }

  return mappings.sort((a, b) => b.hostRoot.length - a.hostRoot.length);
}

export function mapHostSkillPathToSandboxPath(
  hostPath: string,
  options: SandboxSkillRewriteOptions
): string | null {
  if (!hostPath || !path.isAbsolute(hostPath)) {
    return null;
  }

  const resolvedHostPath = path.resolve(hostPath);
  const mappings = buildSandboxSkillRootMappings(options);
  for (const mapping of mappings) {
    if (!isPathWithin(mapping.hostRoot, resolvedHostPath)) {
      continue;
    }

    const relative = path.relative(mapping.hostRoot, resolvedHostPath).split(path.sep).join('/');
    if (relative.startsWith('..')) {
      continue;
    }

    if (!relative) {
      return mapping.guestRoot;
    }

    return `${mapping.guestRoot}/${relative}`.replace(/\/+/g, '/');
  }
  return null;
}

// ---------------------------------------------------------------------------
// 沙箱系统提示词技能路由改写与工作区路径强制：自 coworkRunner.ts 原样外提
// （private 方法改模块函数）。

export function resolveAutoRoutingForSandbox(
  systemPrompt: string,
  options: SandboxSkillRewriteOptions = {}
): string {
  const guestSkillsRoot = options.guestSkillsRoot?.trim();
  const { prompt: rewrittenPrompt, hasRewrite } = rewriteSkillReferencesForSandbox(systemPrompt, options);
  if (!rewrittenPrompt.includes('<available_skills>')) {
    if (hasRewrite && guestSkillsRoot && !rewrittenPrompt.includes('Sandbox path note: Skills are mounted at')) {
      return [
        `Sandbox path note: Skills are mounted at \`${guestSkillsRoot}\`.`,
        rewrittenPrompt,
      ].join('\n\n');
    }
    return rewrittenPrompt;
  }

  const skillBlockRe = /<available_skills>([\s\S]*?)<\/available_skills>/;
  const match = rewrittenPrompt.match(skillBlockRe);
  if (!match) return rewrittenPrompt;

  // Prefer keeping the original auto-routing flow (select one skill by description,
  // then read it) and only rewrite skill locations to sandbox paths.
  if (guestSkillsRoot) {
    let hasLocationRewrite = false;
    const rewritten = rewrittenPrompt.replace(
      /<location>(.*?)<\/location>/g,
      (_fullMatch: string, rawLocation: string) => {
        const mapped = rewriteSkillLocationForSandbox(rawLocation, options);
        if (!mapped) {
          return `<location>${rawLocation}</location>`;
        }
        hasLocationRewrite = true;
        return `<location>${mapped}</location>`;
      }
    );

    if (hasLocationRewrite) {
      const sandboxPathNote = `Sandbox path note: Skills are mounted at \`${guestSkillsRoot}\`.`;
      if (rewritten.includes(sandboxPathNote)) {
        return rewritten;
      }
      return rewritten.replace(
        '## Skills (mandatory)',
        `## Skills (mandatory)\n${sandboxPathNote}`
      );
    }
  }

  // Fallback: inline skill contents when location-based routing cannot be used.
  // Extract all <location> paths from the available_skills block
  const locationRe = /<location>(.*?)<\/location>/g;
  const skillContents: string[] = [];
  let locMatch: RegExpExecArray | null;

  while ((locMatch = locationRe.exec(match[1])) !== null) {
    const skillPath = locMatch[1].trim();
    try {
      const resolvedSkillPath = resolveSkillPathFromRoots(skillPath, options.hostSkillsRoots ?? []);
      if (resolvedSkillPath && fs.existsSync(resolvedSkillPath)) {
        const content = fs.readFileSync(resolvedSkillPath, 'utf8').trim();
        let rewrittenContent = rewriteSkillPathsForSandbox(content, resolvedSkillPath, options);
        // Extract skill name from the <name> tag near this location
        const nameRe = new RegExp(`<name>(.*?)</name>[\\s\\S]*?<location>${skillPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</location>`);
        const nameMatch = match[1].match(nameRe);
        const skillId = path.basename(path.dirname(resolvedSkillPath));
        const name = nameMatch?.[1] || skillId;
        const sandboxSkillLocation = rewriteSkillLocationForSandbox(resolvedSkillPath, options);
        const sandboxSkillDir = sandboxSkillLocation
          ? path.posix.dirname(sandboxSkillLocation.replace(/\\/g, '/'))
          : guestSkillsRoot
            ? `${guestSkillsRoot}/${skillId}`.replace(/\/+/g, '/')
            : null;
        if (sandboxSkillDir) {
          rewrittenContent = rewrittenContent.replace(
            /\]\((?!https?:\/\/|#|\/)(\.\/)?([^)]+)\)/g,
            `](${sandboxSkillDir}/$2)`
          );
          skillContents.push(
            `## ${name}\n\n> **Skill files directory**: \`${sandboxSkillDir}/\`\n> When this skill references relative file paths or scripts, resolve them under \`${sandboxSkillDir}/\`.\n\n${rewrittenContent}`
          );
        } else {
          skillContents.push(`## ${name}\n\n${rewrittenContent}`);
        }
      } else {
        coworkLog('WARN', 'resolveAutoRouting', `Skill file not found on host: ${skillPath}`, {
          hostSkillsRoots: (options.hostSkillsRoots ?? []).join(', '),
        });
      }
    } catch (error) {
      coworkLog('ERROR', 'resolveAutoRouting', `Failed to read skill file for sandbox: ${skillPath}`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (skillContents.length === 0) {
    coworkLog('WARN', 'resolveAutoRouting', 'No skill contents resolved, removing auto-routing section');
    // Remove the entire auto-routing section if no skills could be read
    const sectionRe = /## Skills \(mandatory\)[\s\S]*?<\/available_skills>/;
    return rewrittenPrompt.replace(sectionRe, '').trim();
  }

  coworkLog('INFO', 'resolveAutoRouting', `Resolved ${skillContents.length} skills for sandbox`);

  // Replace the auto-routing section with full skill content
  const sandboxPathNote = guestSkillsRoot
    ? `Sandbox path note: Skills are mounted at \`${guestSkillsRoot}\`. If a skill mentions \`/home/ubuntu/skills\`, \`/mnt/skills\`, \`/tmp/workspace/skills\`, or \`skills/...\`, rewrite it to \`${guestSkillsRoot}/...\`.`
    : 'Sandbox path note: Prefer workspace-relative paths when skill instructions mention local files.';
  let fullContent = `# Available Skills\n\n${sandboxPathNote}\n\nFollow the instructions in each applicable skill section below:\n\n${skillContents.join('\n\n---\n\n')}`;

  // Remap localhost/127.0.0.1 references to QEMU host gateway (10.0.2.2)
  // so that skills referencing host services work from inside the sandbox
  fullContent = fullContent
    .replace(/127\.0\.0\.1/g, '10.0.2.2')
    .replace(/localhost(?=[:\/])/gi, '10.0.2.2');
  const sectionRe = /## Skills \(mandatory\)[\s\S]*?<\/available_skills>/;
  return rewrittenPrompt.replace(sectionRe, fullContent).trim();
}

export function enforceSandboxWorkspacePrompt(
  systemPrompt: string,
  guestWorkspaceRoot: string
): string {
  const normalizedGuestRoot = guestWorkspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '') || '/workspace/project';
  let rewritten = systemPrompt
    .replace(
      /(^\s*-\s*Selected workspace root:\s*).+$/m,
      `$1${normalizedGuestRoot}`
    )
    .replace(
      /(^\s*-\s*Current working directory:\s*).+$/m,
      `$1${normalizedGuestRoot}`
    );

  const sandboxPathRule = [
    '## Sandbox Path Rule (Highest Priority)',
    `- You are running inside a Linux sandbox VM. Use only sandbox paths under \`${normalizedGuestRoot}\` in tool inputs.`,
    `- If a host path appears (for example \`/Users/...\` or \`C:\\\\...\`), map it to \`${normalizedGuestRoot}\` before calling tools.`,
  ].join('\n');

  if (!rewritten.includes('## Sandbox Path Rule (Highest Priority)')) {
    rewritten = [sandboxPathRule, rewritten].filter(Boolean).join('\n\n');
  }
  return rewritten;
}
