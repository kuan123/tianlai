# Cowork (AI协程) 页面

## 页面功能描述

Cowork 是 Tianlai 的核心功能页面，提供 AI 辅助编程会话的完整交互体验。页面分为两种状态视图：
- **欢迎页**（无当前会话时）：展示 Logo、欢迎语、Prompt 输入框和快捷操作面板
- **会话详情页**（有当前会话时）：展示完整对话历史，支持继续对话、停止生成、导出等功能

### 核心能力
1. 发送文本/图片 Prompt 启动 AI 编程会话
2. 选择并激活技能（Skill）增强 AI 能力
3. 实时流式展示 AI 响应内容（Markdown 渲染）
4. 管理工具权限请求（AskUserQuestion、文件操作等）
5. 会话继续、停止、导出等操作
6. 快捷操作（Quick Actions）一键触发预设 Prompt 模板

---

## 页面布局

### 欢迎页布局
```
┌────────────────────────────────────────────────────────┐
│ [折叠按钮] [新建对话] [更新徽章]  [模型选择器]  [窗口控制] │ ← 顶栏
├────────────────────────────────────────────────────────┤
│                                                        │
│                      [Logo]                            │
│                   欢迎使用 天籁                     │
│               AI 编程助手，随时为您提供帮助                │
│                                                        │
│   ┌──────────────────────────────────────────────────┐ │
│   │  [技能徽章] [文件夹选择器]                         │ │
│   │                                                  │ │
│   │  输入您的问题...                          [发送]   │ │
│   │                                                  │ │
│   │  [图片] [技能管理] [停止]                         │ │
│   └──────────────────────────────────────────────────┘ │
│                                                        │
│   ┌──────────────────────────────────────────────────┐ │
│   │  快捷操作                                         │ │
│   │  [操作1] [操作2] [操作3] [操作4] ...             │ │
│   │  (选中后显示 PromptPanel 提示词选择面板)           │ │
│   └──────────────────────────────────────────────────┘ │
│                                                        │
└────────────────────────────────────────────────────────┘
```

### 会话详情页布局
```
┌────────────────────────────────────────────────────────┐
│ [折叠] [新建] [返回] [会话标题] [置顶] [导出] [删除] [窗口控制]│← 顶栏
├────────────────────────────────────────────────────────┤
│                                                        │
│  ┌── 用户消息 ──────────────────────────────────────┐  │
│  │  用户发送的 Prompt 内容...                        │  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
│  ┌── AI 响应 ───────────────────────────────────────┐  │
│  │  Markdown 渲染的 AI 回复...                       │  │
│  │  (支持代码高亮、数学公式、Mermaid图表等)           │  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
│  ┌── 工具调用 ──────────────────────────────────────┐  │
│  │  🔧 Read: /path/to/file.ts                       │  │
│  │  ✅ 工具执行结果...                               │  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
│  ...更多对话...                                        │
│                                                        │
├────────────────────────────────────────────────────────┤
│  ┌──────────────────────────────────────────────────┐  │
│  │  输入框 (固定底部)                                │  │
│  │  [图片] [技能]              [停止生成] [发送]     │  │
│  └──────────────────────────────────────────────────┘  │
│  [自动滚动按钮]                                        │
└────────────────────────────────────────────────────────┘
```

---

## 按钮及功能说明

### 1. 顶栏按钮

| 按钮 | 图标 | 功能 | 逻辑 | 接口 |
|------|------|------|------|------|
| 侧边栏切换 | `SidebarToggleIcon` | 折叠/展开侧边栏 | 调用 `onToggleSidebar` 回调，App 层切换 `isSidebarCollapsed` 状态 | 无 |
| 新建对话 | `ComposeIcon` | 新建AI会话 | 调用 `onNewChat` → `coworkService.clearSession()` → 清空 currentSession + 聚焦输入框 | `cowork:clearSession` IPC |
| 返回首页 | `ArrowLeftIcon` | 从会话详情返回欢迎页 | `dispatch(clearCurrentSession())` 清空 Redux 中的 currentSession | 无 |
| 模型选择器 | `ModelSelector` | 选择/切换AI模型 | 从 Redux modelSlice 读取可用模型列表，切换时更新 config 持久化 | `configService.updateConfig()` |
| 窗口控制 | `WindowTitleBar` | 最小化/最大化/关闭窗口 | Electron 原生窗口控制 | `window.electron.window.*` IPC |

### 2. 欢迎页按钮

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 发送按钮 | 提交 Prompt 启动会话 | 调用 `handleStartSession(prompt, skillPrompt, imageAttachments)` | `coworkService.startSession()` |
| 图片附件 | 添加图片到 Prompt | 支持拖拽/粘贴/点击上传图片，转 base64 编码 | 无（前端处理） |
| 技能管理 | 打开技能管理弹窗 | 调用 `onShowSkills()` 切换到 SkillsView | 无 |
| 文件夹选择器 | 设置工作目录 | 调用 `onWorkingDirectoryChange(dir)` → `coworkService.updateConfig({ workingDirectory: dir })` | `cowork:setConfig` IPC |
| 技能徽章 | 显示/移除激活的技能 | 点击移除已激活技能，通过 `SkillsPopover` 选择技能 | `skillSlice.setActiveSkillIds()` |

### 3. 快捷操作区 (QuickActionBar / PromptPanel)

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 快捷操作卡片 | 选择一个操作类型 | `handleActionSelect(actionId)` → 选中 action + 自动激活对应 skill | `dispatch(selectAction())` + `dispatch(setActiveSkillIds())` |
| Prompt 选择 | 选择预设提示词模板 | `handleQuickActionPromptSelect(prompt)` → 填充到输入框 | 无（前端状态） |

### 4. 会话详情页按钮

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 继续发送 | 在同一会话中发送新 Prompt | `handleContinueSession(prompt, skillPrompt, imageAttachments)` | `coworkService.continueSession()` |
| 停止生成 | 中断 AI 响应流 | `handleStopSession()` → 若为临时会话则取消启动，否则调用 stop | `coworkService.stopSession()` |
| 置顶/取消置顶 | 切换会话置顶状态 | `coworkService.setSessionPinned(sessionId, pinned)` | `cowork:setSessionPinned` IPC |
| 导出会话 | 导出为 PNG 图片 | 使用 Canvas 分段截取对话内容，合并为 PNG 下载 | 无（前端 Canvas API） |
| 删除会话 | 删除当前会话 | 弹出确认后调用删除 | `coworkService.deleteSession()` |
| 自动滚动 | 控制是否自动滚动到最新消息 | 检测用户是否在底部120px以内，自动跟随滚动 | 无（前端逻辑） |

### 5. 权限请求弹窗 (CoworkPermissionModal / CoworkQuestionWizard)

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 批准 | 允许 AI 执行工具操作 | `handlePermissionResponse({ action: 'approve' })` | `coworkService.respondToPermission()` |
| 拒绝 | 拒绝 AI 执行工具操作 | `handlePermissionResponse({ action: 'deny' })` | `coworkService.respondToPermission()` |
| 向导式问答 | 多问题逐一回答 | `CoworkQuestionWizard` 组件逐步展示问题，逐项收集用户答案后统一响应 | `coworkService.respondToPermission()` |

---

## 核心业务流程

### 启动新会话流程
```
用户输入 Prompt → 点击发送
  → 检查 API 配置 (coworkService.checkApiConfig)
  → 配置缺失则弹设置页 (initialTab: 'model')
  → 创建临时会话 (temp-{timestamp})
  → dispatch(setCurrentSession(tempSession)) 立即显示
  → dispatch(setStreaming(true))
  → 清除活跃技能和快捷选择
  → 组装 systemPrompt (skillPrompt + 用户自定义 systemPrompt)
  → coworkService.startSession({ prompt, title, cwd, systemPrompt, activeSkillIds, imageAttachments })
  → 后台异步生成会话标题 (coworkService.generateSessionTitle)
  → 标题生成后更新 (coworkService.renameSession)
```

### 流式响应流程
```
Main Process: Claude Agent SDK 执行
  ↓ IPC: cowork:stream:message
CoworkService.onStreamMessage → addMessage to Redux
  ↓ IPC: cowork:stream:messageUpdate
CoworkService.onStreamMessageUpdate → updateMessageContent (增量更新)
  ↓ IPC: cowork:stream:permission
CoworkService.onStreamPermission → enqueuePendingPermission
  ↓ 用户批准/拒绝
CoworkService.respondToPermission → IPC 回传 Main Process
  ↓ IPC: cowork:stream:complete / cowork:stream:error
CoworkService → updateSessionStatus ('completed' / 'error')
```

---

## 相关服务接口

### CoworkService (`src/renderer/services/cowork.ts`)
| 方法 | 说明 | IPC 通道 |
|------|------|----------|
| `init()` | 初始化：加载配置、会话列表、设置流监听 | `cowork:getConfig`, `cowork:listSessions` |
| `startSession(options)` | 启动新 AI 会话 | `cowork:startSession` |
| `continueSession(options)` | 继续已有会话 | `cowork:continueSession` |
| `stopSession(sessionId)` | 停止会话 | `cowork:stopSession` |
| `loadSession(sessionId)` | 加载会话详情 | `cowork:getSession` |
| `deleteSession(sessionId)` | 删除单个会话 | `cowork:deleteSession` |
| `deleteSessions(ids)` | 批量删除会话 | `cowork:deleteSessions` |
| `setSessionPinned(id, pinned)` | 设置置顶状态 | `cowork:setSessionPinned` |
| `renameSession(id, title)` | 重命名会话 | `cowork:renameSession` |
| `generateSessionTitle(prompt)` | AI 生成会话标题 | `cowork:generateTitle` |
| `updateConfig(config)` | 更新协程配置 | `cowork:setConfig` |
| `checkApiConfig()` | 检查 API 配置有效性 | `cowork:checkApiConfig` |
| `respondToPermission(requestId, result)` | 响应工具权限请求 | `cowork:respondToPermission` |

### SkillService (`src/renderer/services/skill.ts`)
| 方法 | 说明 |
|------|------|
| `loadSkills()` | 加载技能列表 |
| `getAutoRoutingPrompt()` | 获取自动路由提示词（未手动选技能时） |

### QuickActionService (`src/renderer/services/quickAction.ts`)
| 方法 | 说明 |
|------|------|
| `initialize()` | 初始化快捷操作 |
| `getLocalizedActions()` | 获取本地化的快捷操作列表 |

---

## 关键组件文件

| 文件 | 说明 |
|------|------|
| [CoworkView.tsx](file:///e:/projects/tianlai/src/renderer/components/cowork/CoworkView.tsx) | 主视图组件，管理欢迎页/详情页切换 |
| [CoworkSessionDetail.tsx](file:///e:/projects/tianlai/src/renderer/components/cowork/CoworkSessionDetail.tsx) | 会话详情视图，消息渲染、导出、滚动控制 |
| [CoworkPromptInput.tsx](file:///e:/projects/tianlai/src/renderer/components/cowork/CoworkPromptInput.tsx) | Prompt 输入框组件，支持图片、技能、文件夹选择 |
| [CoworkSessionList.tsx](file:///e:/projects/tianlai/src/renderer/components/cowork/CoworkSessionList.tsx) | 侧边栏会话列表 |
| [CoworkPermissionModal.tsx](file:///e:/projects/tianlai/src/renderer/components/cowork/CoworkPermissionModal.tsx) | 工具权限审批弹窗 |
| [CoworkQuestionWizard.tsx](file:///e:/projects/tianlai/src/renderer/components/cowork/CoworkQuestionWizard.tsx) | 多问题向导式权限组件 |
| [CoworkSearchModal.tsx](file:///e:/projects/tianlai/src/renderer/components/cowork/CoworkSearchModal.tsx) | 会话搜索弹窗 |
| [QuickActionBar.tsx](file:///e:/projects/tianlai/src/renderer/components/quick-actions/QuickActionBar.tsx) | 快捷操作按钮栏 |
| [PromptPanel.tsx](file:///e:/projects/tianlai/src/renderer/components/quick-actions/PromptPanel.tsx) | 选中快捷操作后的提示词面板 |
| [MarkdownContent.tsx](file:///e:/projects/tianlai/src/renderer/components/MarkdownContent.tsx) | Markdown 渲染组件 |
| [ModelSelector.tsx](file:///e:/projects/tianlai/src/renderer/components/ModelSelector.tsx) | 模型选择下拉框 |

## UX交互行为

### 模态弹窗交互

AI 协程页面的删除确认弹窗已优化为**点击遮罩层（空白区域）不关闭**，防止误触导致意外取消删除操作。搜索弹窗保留原有交互逻辑（点击遮罩层可关闭）。

| 弹窗 | 组件位置 | 备选关闭方式 | 备注 |
|------|---------|-------------|------|
| 会话列表删除确认 | `CoworkSessionItem.tsx` | 取消按钮 | 点击遮罩层不关闭 |
| 会话详情删除确认 | `CoworkSessionDetail.tsx` | 取消按钮 | 点击遮罩层不关闭 |
| 会话搜索弹窗 | `CoworkSearchModal.tsx` | X 按钮、ESC 键 | 保留遮罩层关闭行为 |
| 工具权限弹窗 | `CoworkPermissionModal.tsx` | 批准/拒绝按钮 | 原本即不支持遮罩层关闭 |
| 问题向导弹窗 | `CoworkQuestionWizard.tsx` | 向导内交互 | 原本即不支持遮罩层关闭 |

> 此行为在 2025-06-01 版本中优化。
