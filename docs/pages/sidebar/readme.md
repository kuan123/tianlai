# Sidebar (侧边栏) 页面

## 页面功能描述

Sidebar 是 Tianlai 的全局导航侧边栏，固定显示在应用左侧（宽度 240px），可折叠隐藏。它提供应用的主要导航入口和会话列表管理功能。侧边栏在所有视图中保持一致，是用户切换功能模块和访问历史会话的核心入口。

### 核心能力
1. 全局导航：切换 Cowork、定时任务、技能、MCP 视图
2. 新建对话：快速创建新的 AI 会话
3. 搜索会话：全文搜索历史会话
4. 会话列表：显示、选择、重命名、置顶、删除会话
5. 批量管理：批量选择、批量删除会话
6. 折叠/展开：节省屏幕空间
7. 设置入口：打开系统设置弹窗
8. 版本更新：显示更新徽章

---

## 页面布局

```
┌──────────────────────────┐
│           [更新] [折叠<<] │ ← 顶栏 (draggable)
├──────────────────────────┤
│                          │
│  [📝 新对话]             │ ← 导航按钮组
│  [🔍 搜索]              │
│  [⏰ 定时任务]           │
│  [🧩 技能]              │
│  [🔌 MCP]               │
│                          │
│  ── 会话列表 ──────────  │
│                          │
│  ┌────────────────────┐  │
│  │ 📌 置顶会话1        │  │ ← 置顶会话 (pinned)
│  │   2小时前           │  │
│  └────────────────────┘  │
│                          │
│  ┌────────────────────┐  │
│  │   普通会话2         │  │ ← 普通会话
│  │   昨天              │  │
│  └────────────────────┘  │
│                          │
│  ┌────────────────────┐  │
│  │   普通会话3         │  │
│  │   3天前             │  │
│  └────────────────────┘  │
│                          │
├──────────────────────────┤
│  [⚙ 设置]               │ ← 底部固定区域
└──────────────────────────┘
```

### 折叠状态
```
┌─┐
│ │ ← 侧边栏完全隐藏，内容区扩展
│ │
│ │
│ │
│ │
│ │
└─┘
```

### 批量管理模式
```
┌──────────────────────────┐
│ 已选 3 项  [全选] [取消] │ ← 批量操作栏
├──────────────────────────┤
│                          │
│  [☑] 会话1               │ ← 多选模式
│  [☑] 会话2               │
│  [ ] 会话3               │
│  [☑] 会话4               │
│                          │
│  ┌────────────────────┐  │
│  │   🗑 删除 (3)       │  │ ← 批量删除按钮
│  └────────────────────┘  │
│                          │
└──────────────────────────┘
```

### 搜索弹窗
```
┌──────────────────────────────────┐
│  🔍 搜索会话...                   │
├──────────────────────────────────┤
│                                  │
│  搜索结果                         │
│  ┌────────────────────────────┐  │
│  │ 会话名称1                   │  │
│  │ 匹配内容: "xxx"...         │  │
│  └────────────────────────────┘  │
│  ┌────────────────────────────┐  │
│  │ 会话名称2                   │  │
│  │ 匹配内容: "yyy"...         │  │
│  └────────────────────────────┘  │
│                                  │
└──────────────────────────────────┘
```

---

## 按钮及功能说明

### 1. 顶栏区域

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 折叠按钮 | 折叠/展开侧边栏 | `onToggleCollapse()` → App 层切换 `isSidebarCollapsed` 状态，折叠时自动退出批量模式并关闭搜索 | 无 |
| 更新徽章 | 显示新版本提示 | 通过 `updateBadge` prop 传入，点击打开更新弹窗 | `handleOpenUpdateModal()` |

### 2. 导航按钮组

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 新对话 | 创建新的 AI 会话 | `onNewChat()` → `coworkService.clearSession()` → 切换到 Cowork 并聚焦输入框 | `coworkService.clearSession()` |
| 搜索 | 打开会话搜索弹窗 | `onShowCowork()` + `setIsSearchOpen(true)`，也响应快捷键 `Ctrl+K` | 无 |
| 定时任务 | 切换到定时任务视图 | `onShowScheduledTasks()` → App 层 `setMainView('scheduledTasks')` | 无 |
| 技能 | 切换到技能管理视图 | `onShowSkills()` → App 层 `setMainView('skills')` | 无 |
| MCP | 切换到 MCP 视图 | `onShowMcp()` → App 层 `setMainView('mcp')` | 无 |

**导航按钮高亮规则**：当前激活的视图对应按钮显示 `bg-claude-accent/10 text-claude-accent` 样式。

### 3. 会话列表操作

| 按钮/操作 | 功能 | 逻辑 | 接口 |
|-----------|------|------|------|
| 点击会话 | 加载并查看会话 | `handleSelectSession(sessionId)` → `onShowCowork()` + `coworkService.loadSession(sessionId)` | `cowork:getSession` IPC |
| 重命名 | 修改会话标题 | `handleRenameSession(sessionId, title)` | `coworkService.renameSession()` |
| 置顶/取消置顶 | 切换会话置顶状态 | `handleTogglePin(sessionId, pinned)` | `coworkService.setSessionPinned()` |
| 删除 | 删除单个会话 | `handleDeleteSession(sessionId)` | `coworkService.deleteSession()` |
| 进入批量模式 | 开始多选会话 | `handleEnterBatchMode(sessionId)` → `setIsBatchMode(true)` | 无 |
| 全选 | 选择/取消所有会话 | `handleSelectAll()` → 切换全部选中状态 | 无 |
| 退出批量模式 | 取消批量选择 | `handleExitBatchMode()` → 清空选择 + 关闭批量模式 | 无 |
| 批量删除 | 删除选中的多个会话 | `handleBatchDeleteClick()` → 确认后 `handleBatchDelete()` | `coworkService.deleteSessions(ids)` |

### 4. 底部区域

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 设置 | 打开系统设置弹窗 | `onShowSettings()` → App 层 `setShowSettings(true)` | 无 |

---

## 核心业务流程

### 会话列表排序规则
```
sessions 按以下优先级排序:
1. pinned 置顶的会话优先显示
2. 同组内按 updatedAt 降序排列 (最近更新的在前)

UI 渲染:
- CoworkSessionList 组件接收 sessions 数组
- 内部根据 pinned 和 updatedAt 排序
- 置顶会话显示 📌 图标标识
```

### 快捷键支持
| 快捷键 | 功能 | 触发方式 |
|--------|------|----------|
| `Ctrl/Cmd + K` | 打开搜索 | `window.addEventListener('cowork:shortcut:search')` → `setIsSearchOpen(true)` |
| `Ctrl/Cmd + N` | 新建对话 | App 层 `handleNewChat()` |
| `Ctrl/Cmd + ,` | 打开设置 | App 层 `handleShowSettings()` |

---

## 相关服务接口

### CoworkService (会话管理相关)
| 方法 | 说明 | IPC 通道 |
|------|------|----------|
| `loadSession(sessionId)` | 加载指定会话 | `cowork:getSession` |
| `deleteSession(sessionId)` | 删除单个会话 | `cowork:deleteSession` |
| `deleteSessions(ids)` | 批量删除会话 | `cowork:deleteSessions` |
| `setSessionPinned(id, pinned)` | 设置置顶 | `cowork:setSessionPinned` |
| `renameSession(id, title)` | 重命名 | `cowork:renameSession` |
| `clearSession()` | 清除当前会话 | 无 (Redux 操作) |

---

## 关键组件文件

| 文件 | 说明 |
|------|------|
| [Sidebar.tsx](file:///e:/projects/tianlai/src/renderer/components/Sidebar.tsx) | 侧边栏主组件 |
| [CoworkSessionList.tsx](file:///e:/projects/tianlai/src/renderer/components/cowork/CoworkSessionList.tsx) | 会话列表组件 |
| [CoworkSessionItem.tsx](file:///e:/projects/tianlai/src/renderer/components/cowork/CoworkSessionItem.tsx) | 单个会话项组件 |
| [CoworkSearchModal.tsx](file:///e:/projects/tianlai/src/renderer/components/cowork/CoworkSearchModal.tsx) | 会话搜索弹窗 |
