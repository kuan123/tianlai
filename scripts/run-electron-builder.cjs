// Centralizes Electron / electron-builder download mirrors, and drives the 双包
// (default slim + full) packaging passes.
//
// Mirrors used to live in .npmrc as `electron_mirror` /
// `electron_builder_binaries_mirror`, but npm 11+ warns about unknown config
// keys and will stop forwarding them to lifecycle scripts. Setting the real
// environment variables (ELECTRON_MIRROR / ELECTRON_BUILDER_BINARIES_MIRROR)
// is the supported replacement, so every packaging script goes through here.
//
// Any value already in the environment (e.g. set by CI) wins, and a project
// .env (macOS notarization secrets, etc.) is loaded when dotenv is installed.
//
// 双包规则（每次 Windows 安装包构建产出默认包 + 全量包两个 exe）：
//   node scripts/run-electron-builder.cjs --win --x64        → 默认包 + 自动追加全量包
//   node scripts/run-electron-builder.cjs --win --x64 --full → 仅全量包
//   TIANLAI_SKIP_FULL=1 同上第一条但跳过全量包（逃生阀）
// 全量包 = 默认配置 + models/精选模型 资产叠加（见 electron-builder.config.cjs）。
// 产物名与默认包一致（Tianlai-Setup-<version>-x64.exe，本机安全软件白名单按包名放行），
// 落 <output>/full/ 二级目录隔离（默认 release/full/；调用方自定义 output 时取其/full），
// latest.json 与上传链路只扫 release/ 顶层，不受子目录同名 exe 影响。
// 不自动追加全量包的场景：--dir（本地解包验证，另有 pack:full）、--mac/--linux、
// install-app-deps（postinstall 调用）、显式 --config <file>（自定义配置自行负责）。

const { spawnSync } = require('child_process')

process.env.ELECTRON_MIRROR = process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/'
process.env.ELECTRON_BUILDER_BINARIES_MIRROR =
  process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/'

try {
  require('dotenv').config()
} catch {
  // .env is optional
}

const cli = require.resolve('electron-builder/cli.js')

const argv = process.argv.slice(2)
const explicitFull = argv.includes('--full')
const args = argv.filter((a) => a !== '--full')
const fullConfigFlag = '--config=scripts/electron-builder.config.cjs'

const run = (passArgs) => {
  const result = spawnSync(process.execPath, [cli, ...passArgs], { stdio: 'inherit' })
  return result.status == null ? 1 : result.status
}

// 全量包参数：透传调用方参数，但输出目录改写为 <基础输出>/full（同名 exe 不得与默认包同目录）。
// 基础输出 = 调用方显式 --config.directories.output=X（仅认 = 形式）→ X/full；
// 否则取 electron-builder.json directories.output（release）→ release/full。
const fullPassArgs = () => {
  const kept = args.filter((a) => !a.startsWith('--config.directories.output='))
  const explicit = args.find((a) => a.startsWith('--config.directories.output='))
  const baseOut = explicit
    ? explicit.split('=').slice(1).join('=')
    : require('../electron-builder.json').directories.output
  return [...kept, fullConfigFlag, `--config.directories.output=${baseOut}/full`]
}

// 全量包是否适用于本次调用（explicitFull 时无需判定——用户显式要求）
const autoFullEligible = () => {
  if (process.env.TIANLAI_SKIP_FULL === '1') return false
  if (args.includes('--dir')) return false // 解包验证不产安装包
  if (args.includes('--mac') || args.includes('--linux')) return false // 打包范围仅 Windows
  if (args.includes('install-app-deps')) return false // postinstall 依赖安装不是打包
  if (args.includes('--config')) return false // 自定义配置（如 dist:mac 传 JSON）自行负责
  return args.includes('--win') || process.platform === 'win32'
}

let code = 0
if (explicitFull) {
  // 仅全量包：TIANLAI_FULL 经环境传给 config 模块，其余 CLI 覆盖项透传，输出目录改写
  process.env.TIANLAI_FULL = '1'
  code = run(fullPassArgs())
} else {
  code = run(args)
  if (code === 0 && autoFullEligible()) {
    process.env.TIANLAI_FULL = '1'
    console.log('\n[run-electron-builder] 默认包完成，开始全量包（含 models/精选模型）...\n')
    code = run(fullPassArgs())
  }
}
process.exit(code)
