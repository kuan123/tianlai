# Settings (设置) 页面

## 页面功能描述

Settings 是 Tianlai 的全局系统设置页面，以模态弹窗形式覆盖在主界面上方。设置页面采用左侧标签导航 + 右侧内容区域的布局，包含 8 个主要标签页，覆盖从通用设置到模型配置、IM 机器人、邮箱、记忆管理、沙箱、快捷键和关于信息的所有配置项。

### 核心能力
1. 通用设置：语言切换、开机自启、系统代理
2. 模型配置：多 Provider 管理（15个）、API Key 配置、模型列表管理、连接测试
3. IM 机器人：即时通讯机器人配置
4. 邮箱配置：邮件技能相关配置
5. Cowork 记忆：AI 记忆条目管理、统计、导入导出
6. Cowork 沙箱：沙箱环境配置和状态监控
7. 快捷键：自定义键盘快捷键
8. 关于：版本信息、检查更新

---

## 页面布局

```
┌──────────────────────────────────────────────────────────┐
│                    [窗口控制按钮]                          │
├──────────┬───────────────────────────────────────────────┤
│          │                                               │
│  设置     │  当前标签页内容                                │
│          │                                               │
│  ┌──────┐│  ┌─────────────────────────────────────────┐  │
│  │ 通用  ││  │ 语言:           [中文 ▼]                │  │
│  ├──────┤│  │                                          │  │
│  │ 模型  ││  │ 开机自启:        [开关]                  │  │
│  ├──────┤│  │                                          │  │
│  │IM机器人││  │ 系统代理:        [开关]                  │  │
│  ├──────┤│  │                                          │  │
│  │ 邮箱  ││  │ 数据导出:        [导出配置] [导入配置]    │  │
│  ├──────┤│  └─────────────────────────────────────────┘  │
│  │Cowork ││                                               │
│  │ 记忆  ││                                               │
│  ├──────┤│                                               │
│  │Cowork ││                                               │
│  │ 沙箱  ││                                               │
│  ├──────┤│                                               │
│  │快捷键 ││                                               │
│  ├──────┤│                                               │
│  │ 关于  ││                                               │
│  └──────┘│                                               │
│          │                                               │
└──────────┴───────────────────────────────────────────────┘
```

### 模型标签页详细布局
```
┌──────────────────────────────────────────────────────────┐
│  模型标签页                                               │
│                                                          │
│  Provider 列表 (左侧)                                     │
│  ┌─────────────┐                                         │
│  │ [图标] OpenAI│  配置区域 (右侧)                         │
│  │ [图标] DeepSeek│ ┌───────────────────────────────────┐ │
│  │ [图标] Gemini │ │ API Key: [●●●●●●●●] [显示/隐藏]    │ │
│  │ [图标] Anthropic│ │ Base URL: [https://api...]       │ │
│  │ [图标] Moonshot│ │ API 格式: [Anthropic ▼ / OpenAI ▼]│ │
│  │ [图标] Zhipu  │ │ 编码计划: [开关] (Zhipu/Qwen等)   │ │
│  │ [图标] MiniMax│ │ [测试连接]                          │ │
│  │ [图标] Volcengine│ ├───────────────────────────────────┤ │
│  │ [图标] Qwen   │ │ 模型列表                           │ │
│  │ [图标] Youdao │ │ ┌──────┬──────────┬──────────────┐ │ │
│  │ [图标] StepFun│ │ │模型ID │ 显示名称  │ 图片支持 [操作]│ │ │
│  │ [图标] Xiaomi │ │ ├──────┼──────────┼──────────────┤ │ │
│  │ [图标] OpenRouter│ │gpt-4o │ GPT-4o   │ ✅  [编辑][删除]│ │
│  │ [图标] Ollama │ │ │gpt-4  │ GPT-4    │ ❌  [编辑][删除]│ │
│  │ [图标] Custom │ │ └──────┴──────────┴──────────────┘ │ │
│  └─────────────┘ │ [+ 添加模型]                         │ │
│                  └───────────────────────────────────┘ │
│                                                          │
└──────────────────────────────────────────────────────────┘
```

---

## 标签页及功能说明

### 1. 通用 (general)

| 配置项 | 功能 | 逻辑 | 接口 |
|--------|------|------|------|
| 语言选择 | 切换中文/英文 | `i18nService.setLanguage(nextLanguage)` → 更新所有组件文本 | `configService.updateConfig()` |
| 开机自启 | 系统启动时自动运行 | 切换开关 → `window.electron.autoLaunch.set(next)` → 设置系统自启 | `electron.autoLaunch.set` IPC |
| 系统代理 | 使用系统代理设置 | 切换开关 → 更新 config | `configService.updateConfig()` |
| 导出配置 | 导出 Provider 配置（加密） | 将 providers 配置加密导出为 JSON 文件 | 本地加密 + `electron.dialog.saveFile` |
| 导入配置 | 导入 Provider 配置（解密） | 选择文件 → 解密 → 合并到当前配置 | `electron.dialog.selectFile` + 本地解密 |

### 2. 模型 (model)

| 配置项 | 功能 | 逻辑 | 接口 |
|--------|------|------|------|
| Provider 列表 | 选择要配置的 AI Provider | 左侧列表切换 `activeProvider`，支持 15 个 Provider | 无 |
| API Key | 设置/查看 API 密钥 | 输入框支持显示/隐藏切换，存储时加密 (`encryptWithPassword`) | `configService.updateConfig()` |
| Base URL | 自定义 API 端点地址 | 可修改默认 Base URL，切换 API 格式时自动适配 | `configService.updateConfig()` |
| API 格式 | 选择 Anthropic/OpenAI 格式 | 影响请求体格式和端点路径，部分 Provider 固定格式 | `configService.updateConfig()` |
| 编码计划 | 启用特殊编码端点 (智谱/通义/火山) | 切换后自动更新 Base URL 到编码专用端点 | `configService.updateConfig()` |
| 测试连接 | 验证 API 配置是否正确 | 发送轻量请求到 `/v1/chat/completions` 或 `/v1/messages`，显示成功/失败 | `window.electron.api.fetch` |
| 添加模型 | 添加新模型到 Provider | 弹出模型表单，填写 ID + 名称 + 图片支持标志 | `configService.updateConfig()` |
| 编辑模型 | 修改已有模型 | 弹出预填表单，编辑后保存 | `configService.updateConfig()` |
| 删除模型 | 移除模型 | 从模型列表中移除 | `configService.updateConfig()` |
| Provider 启用开关 | 启用/禁用整个 Provider | 切换 enabled 状态，影响模型列表生成 | `configService.updateConfig()` |

#### 支持的 Provider 列表
| Provider | 图标组件 | API 格式 | 说明 |
|----------|---------|---------|------|
| OpenAI | `OpenAIIcon` | OpenAI (固定) | 支持 responses API 和 max_completion_tokens |
| DeepSeek | `DeepSeekIcon` | 可切换 | 支持 Anthropic/OpenAI 双格式 |
| Gemini | `GeminiIcon` | OpenAI (固定) | Google Gemini API |
| Anthropic | `AnthropicIcon` | Anthropic (固定) | Claude 系列模型 |
| Moonshot | `MoonshotIcon` | 可切换 | 月之暗面 |
| Zhipu | `ZhipuIcon` | 可切换 | 智谱 GLM，支持 Coding Plan |
| MiniMax | `MiniMaxIcon` | 可切换 | MiniMax |
| Volcengine | `VolcengineIcon` | 可切换 | 火山引擎，支持 Coding Plan |
| Qwen | `QwenIcon` | 可切换 | 通义千问，支持 Coding Plan |
| Youdao | `YouDaoZhiYunIcon` | OpenAI (固定) | 有道智云 |
| StepFun | `StepfunIcon` | OpenAI (固定) | 阶跃星辰 |
| Xiaomi | `XiaomiIcon` | 可切换 | 小米 |
| OpenRouter | `OpenRouterIcon` | 可切换 | OpenRouter 聚合平台 |
| Ollama | `OllamaIcon` | 可切换 | 本地模型，无需 API Key |
| Custom | `CustomProviderIcon` | 可切换 | 自定义兼容端点 |

### 3. IM 机器人 (im)

| 配置项 | 功能 | 逻辑 | 接口 |
|--------|------|------|------|
| IM 机器人配置 | 配置即时通讯机器人 | 使用 `IMSettings` 子组件，管理 IM 平台连接 | `imService` IPC |

### 4. 邮箱 (email)

| 配置项 | 功能 | 逻辑 | 接口 |
|--------|------|------|------|
| 邮箱技能配置 | 配置邮件发送相关参数 | 使用 `EmailSkillConfig` 子组件 | `configService.updateConfig()` |

### 5. Cowork 记忆 (coworkMemory)

| 配置项 | 功能 | 逻辑 | 接口 |
|--------|------|------|------|
| 记忆条目列表 | 查看/管理 AI 记忆 | 显示从对话中提取的用户记忆（偏好、个人信息等） | `coworkService` IPC |
| 删除记忆 | 移除记忆条目 | 单个删除或批量清除 | `cowork:deleteMemory` IPC |
| 记忆统计 | 查看记忆统计信息 | 显示 `CoworkMemoryStats`（条目数、类别分布等） | `cowork:getMemoryStats` IPC |
| 导入/导出 | 记忆数据迁移 | 支持 JSON 格式导入导出 | `electron.dialog` + 本地处理 |

### 6. Cowork 沙箱 (coworkSandbox)

| 配置项 | 功能 | 逻辑 | 接口 |
|--------|------|------|------|
| 沙箱状态 | 查看沙箱环境状态 | 显示 `CoworkSandboxStatus`（running/stopped/error） | `cowork:getSandboxStatus` IPC |
| 沙箱进度 | 查看沙箱构建进度 | 显示 `CoworkSandboxProgress`（下载/安装进度） | `cowork:getSandboxProgress` IPC |
| 沙箱配置 | 配置沙箱参数 | 管理 VM 沙箱的执行环境参数 | `coworkService.updateConfig()` |

### 7. 快捷键 (shortcuts)

| 配置项 | 功能 | 逻辑 | 接口 |
|--------|------|------|------|
| 新建对话 | 设置快捷键 | 默认 `Ctrl+N` / `Cmd+N` | `configService.updateConfig()` |
| 搜索 | 设置快捷键 | 默认 `Ctrl+K` / `Cmd+K` | `configService.updateConfig()` |
| 设置 | 设置快捷键 | 默认 `Ctrl+,` / `Cmd+,` | `configService.updateConfig()` |

### 8. 关于 (about)

| 配置项 | 功能 | 逻辑 | 接口 |
|--------|------|------|------|
| 应用版本 | 显示当前版本号 | 通过 `window.electron.appInfo.getVersion()` 获取 | `electron.appInfo.getVersion` IPC |
| 检查更新 | 手动触发更新检查 | 调用 `checkForAppUpdate(currentVersion)` → 弹出更新弹窗 | `checkForAppUpdate()` |
| 联系邮箱 | 显示联系邮箱 | `tianlai@tianlai` | 无 |
| 用户手册 | 打开用户手册链接 | 打开外部链接 | 无 |
| 服务条款 | 打开服务条款链接 | 打开外部链接 | 无 |

---

## 核心业务流程

### 连接测试流程
```
用户点击 [测试连接]
  → 获取当前 Provider 配置 (API Key, Base URL, API Format)
  → 检查 API Key 是否存在 (Ollama 除外)
  → 检查是否有可用模型
  → 根据 API 格式构建请求 URL
    - Anthropic: POST {baseUrl}/v1/messages (轻量请求, max_tokens=64)
    - OpenAI: POST {baseUrl}/v1/chat/completions (轻量请求, max_tokens=64)
  → 调用 window.electron.api.fetch(url, options)
  → 根据响应状态显示测试结果弹窗 (成功/失败 + 消息)
  → Coding Plan 模式下自动切换端点 URL
```

### 配置持久化流程
```
用户修改任何配置项
  → 更新本地 state
  → 关闭设置窗口时 (handleCloseSettings)
    → configService.updateConfig() 保存到 SQLite
    → apiService.setConfig({ apiKey, baseUrl }) 更新 API 服务
    → 从 providers 配置重建可用模型列表 → dispatch(setAvailableModels)
```

### Provider 导出/导入流程
```
导出:
  → 收集所有 Provider 配置
  → 使用 EXPORT_PASSWORD 进行 AES-GCM + PBKDF2 加密
  → 构建 ProvidersExportPayload JSON
  → electron.dialog.saveFile 保存文件

导入:
  → electron.dialog.selectFile 选择 .json 文件
  → 读取并解析 JSON
  → 使用密码解密 (支持旧版加密格式兼容)
  → 合并到当前 providers 配置
  → configService.updateConfig() 持久化
```

---

## 相关服务接口

### ConfigService (`src/renderer/services/config.ts`)
| 方法 | 说明 | IPC 通道 |
|------|------|----------|
| `init()` | 初始化配置 | `config:init` |
| `getConfig()` | 获取完整配置 | `config:get` |
| `updateConfig(partial)` | 更新部分配置 | `config:update` |

### ApiService (`src/renderer/services/api.ts`)
| 方法 | 说明 |
|------|------|
| `setConfig({ apiKey, baseUrl })` | 设置 API 连接参数 |
| `chat(options, onProgress)` | 发送聊天请求（SSE 流式） |

### Encryption (`src/renderer/services/encryption.ts`)
| 方法 | 说明 |
|------|------|
| `decryptSecret(encrypted)` | 解密存储的 API Key |
| `encryptWithPassword(data, password)` | 密码加密（用于导出） |
| `decryptWithPassword(encrypted, password)` | 密码解密（用于导入） |

### ThemeService (`src/renderer/services/theme.ts`)
| 方法 | 说明 |
|------|------|
| `initialize()` | 初始化主题（暗色/亮色） |

### I18nService (`src/renderer/services/i18n.ts`)
| 方法 | 说明 |
|------|------|
| `initialize()` | 初始化语言设置 |
| `setLanguage(lang, options)` | 切换语言 |
| `getLanguage()` | 获取当前语言 |
| `t(key)` | 翻译文本 |

---

## 关键组件文件

| 文件 | 说明 |
|------|------|
| [Settings.tsx](file:///e:/projects/tianlai/src/renderer/components/Settings.tsx) | 设置页面主组件（~1900+ 行） |
| [IMSettings.tsx](file:///e:/projects/tianlai/src/renderer/components/im/IMSettings.tsx) | IM 机器人设置子组件 |
| [EmailSkillConfig.tsx](file:///e:/projects/tianlai/src/renderer/components/skills/EmailSkillConfig.tsx) | 邮件技能配置子组件 |
| [ThemedSelect.tsx](file:///e:/projects/tianlai/src/renderer/components/ui/ThemedSelect.tsx) | 主题化下拉选择组件 |
| [ErrorMessage.tsx](file:///e:/projects/tianlai/src/renderer/components/ErrorMessage.tsx) | 错误消息提示组件 |
| [AppUpdateModal.tsx](file:///e:/projects/tianlai/src/renderer/components/update/AppUpdateModal.tsx) | 应用更新弹窗组件 |

## UX交互行为

### 模态弹窗交互

设置页面及其子页面的所有模态弹窗均已优化为**点击遮罩层（空白区域）不关闭**，防止用户在填写表单或编辑信息时误触导致数据丢失。

| 弹窗 | 组件位置 | 备选关闭方式 |
|------|---------|-------------|
| 主设置弹窗 | `Settings.tsx` | X 按钮、取消按钮、保存按钮 |
| 测试连接结果弹窗 | `Settings.tsx` | X 按钮、关闭按钮 |
| 添加/编辑模型弹窗 | `Settings.tsx` | X 按钮、取消按钮、保存按钮、ESC 键 |
| 记忆新增/编辑弹窗 | `Settings.tsx` | 取消按钮，保存后自动关闭 |
| IM 连接测试弹窗 | `IMSettings.tsx` | X 按钮 |

> 此行为在 2025-06-01 版本中优化。此前点击遮罩层会关闭弹窗，容易导致未保存的内容丢失。
