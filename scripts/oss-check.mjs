#!/usr/bin/env node
// 开源合规自检（发布前与 CI 均可跑）：
//   1. 禁用模式扫描：行内 IP/域名/凭据/个人信息等不得回流工作区
//   2. i18n zh/en 成对校验：两块键集必须完全一致
// 用法：node scripts/oss-check.mjs   （或 npm run check:oss）
// 退出码：0 通过 / 1 有违规
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

// 禁用模式（行内专属；新增内网依赖时同步追加）
const FORBIDDEN = [
  { re: /weoa/i, why: 'WeOA 内网 SSO' },
  { re: /webank/i, why: '微众银行内部标识' },
  { re: /tenbank/i, why: '行内平台标识' },
  { re: /wnpm\.weoa/i, why: '内网 npm 源' },
  { re: /172\.21\./, why: '内网网段' },
  { re: /172\.16\./, why: '内网网段' },
  { re: /10\.107\./, why: '内网网段' },
  { re: /10\.32\./, why: '内网网段' },
  { re: /youdao\.com/i, why: '有道内部服务域名' },
  { re: /hkchang/i, why: '个人信息' },
  { re: /常怀宽/, why: '个人信息' },
  { re: /tianlai-shuru/i, why: '行内前身项目名' },
  { re: /\bshuru\b/i, why: '行内前身项目名' },
  { re: /TTS_WS_AUTH/, why: '硬编码凭据' },
  { re: /xiaozhi\.test/i, why: '内部测试端点' },
  { re: /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/, why: '私钥内容' },
  { re: /EXPORT_PASSWORD\s*=\s*['"]/, why: '固定导出口令' },
];

// 允许清单：命中行含以下标记时放行（正当引用，非内部依赖）
const ALLOW_LINE = /@wecom\/|wecomGateway|WeCom 机器人|openapi\.youdao\.com/;
const ALLOW_PATH = /^SKILLs[\\/]web-search[\\/]/;

// 扫描范围：仓库文本文件；排除依赖/构建产物/模型资产/lock 与临时脚本
const EXCLUDE_DIRS = new Set(['node_modules', 'dist', 'dist-electron', 'release', '.git', 'out', 'build', 'coverage', '.vite', '.claude', '.codegraph']);
const TEXT_EXTS = new Set(['.ts', '.tsx', '.js', '.cjs', '.mjs', '.html', '.md', '.json', '.css', '.nsh', '.sh', '.py', '.yml', '.yaml', '.txt']);
const TEXT_FILES = new Set(['.npmrc', '.gitignore', '.gitattributes', '.gitmodules', '.env.example']);
const SKIP_FILE = /package-lock\.json$|[\\/]\.|^\.tmp-|-lock\.json$/;
const MAX_BYTES = 5 * 1024 * 1024;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const rel = path.relative(ROOT, p);
    if (rel === 'scripts\\oss-check.mjs' || rel === 'scripts/oss-check.mjs') continue; // 自身含模式定义，跳过
    let isDir = false;
    try { isDir = statSync(p).isDirectory(); } catch { continue; }
    if (isDir) {
      if (!EXCLUDE_DIRS.has(name)) yield* walk(p);
    } else {
      if (SKIP_FILE.test(name) || ALLOW_PATH.test(rel)) continue;
      const ext = path.extname(name);
      if (!TEXT_EXTS.has(ext) && !TEXT_FILES.has(name)) continue;
      yield [rel, p];
    }
  }
}

let violations = 0;
// Only tracked files can leak through a repository publication. Local .env files are ignored.
const trackedFiles = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT })
  .toString('utf8').split('\0').filter(Boolean);
for (const file of trackedFiles) {
  if (/(^|\/)(?:\.env(?:\..+)?|[^/]+\.(?:pem|p12|pfx|key|sqlite3?|db))$/i.test(file)
    && !file.endsWith('/.env.example') && file !== '.env.example') {
    violations++;
    console.error(`[oss-check] 仓库跟踪敏感文件: ${file}`);
  }
}
for (const [rel, p] of walk(ROOT)) {
  let content;
  try {
    content = readFileSync(p, 'utf8');
  } catch {
    continue;
  }
  if (content.length > MAX_BYTES) continue;
  const lines = content.split(/\r?\n/);
  lines.forEach((line, idx) => {
    for (const { re, why } of FORBIDDEN) {
      const m = re.exec(line);
      if (!m) continue;
      if (ALLOW_LINE.test(line)) continue;
      violations++;
      console.error(`[oss-check] ${why}  ${rel}:${idx + 1}`);
      // Do not echo the matching line: it may contain the credential being reported.
    }
  });
}

// i18n zh/en 成对校验（键集必须一致）
const I18N = path.join(ROOT, 'src', 'renderer', 'services', 'i18n.ts');
const i18nText = readFileSync(I18N, 'utf8');
const zhIdx = i18nText.indexOf('  zh: {');
const enIdx = i18nText.indexOf('  en: {');
if (zhIdx < 0 || enIdx < 0) {
  console.error('[oss-check] i18n.ts 未找到 zh/en 字典块');
  violations++;
} else {
  const keyRe = /^ {4}['"]?([A-Za-z0-9_-]+)['"]?\s*:/gm;
  const keys = (block) => [...block.matchAll(keyRe)].map((m) => m[1]);
  const zh = keys(i18nText.slice(zhIdx, enIdx));
  const en = keys(i18nText.slice(enIdx));
  const zhSet = new Set(zh), enSet = new Set(en);
  if (zh.length !== zhSet.size || en.length !== enSet.size) {
    console.error('[oss-check] i18n 存在重复键');
    violations++;
  }
  for (const k of zhSet) if (!enSet.has(k)) { console.error(`[oss-check] i18n 仅 zh 有键: ${k}`); violations++; }
  for (const k of enSet) if (!zhSet.has(k)) { console.error(`[oss-check] i18n 仅 en 有键: ${k}`); violations++; }
  if (!violations) console.log(`[oss-check] i18n zh/en 成对一致（${zh.length} 键）`);
}

if (violations) {
  console.error(`[oss-check] FAIL：${violations} 处违规`);
  process.exit(1);
}
console.log('[oss-check] PASS');
