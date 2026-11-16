# VRM 模型目录

一模型一目录，目录内 `vrm.json` 定义元数据（字段可自由扩展），软件启动与目录变更时自动扫描。

## 目录结构

```
public/models/vrm/<id>/
├── <模型文件>.vrm    # 必需：目录内唯一的 .vrm（文件名任意）
├── vrm.json          # 可选：元数据（缺失时按默认值收编）
└── thumb.png         # 可选：列表缩略图（缺失时回退模型自带预览/首字母）
```

## vrm.json 字段

| 字段 | 类型 | 缺省值 | 说明 |
|------|------|--------|------|
| `id` | string | 目录名 | 模型唯一标识（进入 LLM 提示词与持久化配置，**用户目录与内置同名时用户覆盖内置**） |
| `displayName` | string | 文件名去后缀 | 列表显示名 |
| `gender` | `female` \| `male` \| `child` \| `unset` | `unset` | 性别角标 |
| `description` | string | 空 | 模型介绍（列表 title 提示） |
| `file` | string | 目录内唯一 .vrm | 指定模型文件名（目录内有多个 .vrm 时必填） |

其余字段自由扩展（应用宽松解析，不认识的字段忽略不报错）。

## 宽松收编规则

- 目录里有 `.vrm` 文件即收编，`vrm.json` 缺失或解析失败按默认值处理
- 仅当目录内没有任何 `.vrm` 文件时跳过该目录
- 旧版扁平布局（`public/models/vrm/xxx.vrm` 直接放根目录）仍兼容收编（id=文件名去后缀），推荐迁移为目录格式

## 用户自定义模型

放入用户目录（无需动安装目录），应用监听变更自动刷新列表（约 1s 内）：

```
Windows: %APPDATA%/tianlai/vrm/<id>/{<模型>.vrm, vrm.json?, thumb.png?}
macOS:   ~/Library/Application Support/tianlai/vrm/<id>/...
Linux:   ~/.config/tianlai/vrm/<id>/...
```

用户模型经 IPC 二进制下发到渲染进程加载（不要求静态资源打包），`source: 'user'` 在列表中带「自定义」角标；删除目录即从列表移除。

## 内置模型

| 目录 | displayName | 性别 | 说明 |
|------|-------------|------|------|
| `xiaolai/` | 小赖 | female | 默认女性形象，活泼亲切的日常助理 |
| `xiaotian/` | 小天 | male | 男性形象 |

缩略图缺失时可用截图脚本重新生成：`node scripts/capture-vrm-thumbs.mjs`（写入 `<id>/thumb.png`）。
