# Tianlai 页面知识索引

## 概述

Tianlai 是一个基于 Electron + React 的桌面 AI 编程助手应用，提供两种主要工作模式：
1. **Cowork 模式** - 使用 Claude Agent SDK 进行 AI 辅助编程会话
2. **Artifacts 系统** - 代码输出的富预览（HTML、SVG、React、Mermaid）

## 应用架构

```
┌──────────────────────────────────────────────────────┐
│                    Electron 窗口                       │
│  ┌──────────┐  ┌───────────────────────────────────┐ │
│  │          │  │                                   │ │
│  │ 侧边栏    │  │  主内容区                          │ │
│  │ Sidebar  │  │  (Cowork / Skills / Tasks / MCP)  │ │
│  │          │  │                                   │ │
│  └──────────┘  └───────────────────────────────────┘ │
│  ┌──────────────────────────────────────────────────┐ │
│  │  设置窗口 (Settings Modal) - 覆盖层              │ │
│  └──────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────┘
```

## 页面/视图列表

应用采用单页路由模式，通过 `mainView` 状态切换主视图，无传统路由表。以下按功能维度划分页面：

| 序号 | 页面标识 | 中文名称 | 说明 | 文档链接 |
|------|---------|---------|------|----------|
| 1 | `sidebar` | 侧边栏导航 | 应用全局导航栏，会话列表管理 | [sidebar/readme.md](./sidebar/readme.md) |
| 2 | `cowork` | AI协程主页 | 新建AI编程会话的入口页面，含欢迎页和会话详情两种视图，删除确认弹窗优化（点击遮罩层不关闭） | [cowork/readme.md](./cowork/readme.md) |
| 3 | `skills` | 技能管理 | 技能插件的安装、启用、市场浏览，详情弹窗和删除确认弹窗优化（点击遮罩层不关闭） | [skills/readme.md](./skills/readme.md) |
| 4 | `scheduled-tasks` | 定时任务 | 创建和管理定时自动执行的AI任务，删除确认弹窗优化（点击遮罩层不关闭） | [scheduled-tasks/readme.md](./scheduled-tasks/readme.md) |
| 5 | `mcp` | MCP服务器 | MCP (Model Context Protocol) 服务器配置管理，表单和删除确认弹窗优化（点击遮罩层不关闭） | [mcp/readme.md](./mcp/readme.md) |
| 6 | `settings` | 系统设置 | 应用全局设置：通用、模型、IM、邮箱、记忆、沙箱、快捷键、关于，所有弹窗优化（点击遮罩层不关闭） | [settings/readme.md](./settings/readme.md) |

## 页面间导航关系

```
Sidebar
  ├── 新对话按钮 → CoworkView (新建会话)
  ├── 搜索按钮 → CoworkSearchModal (会话搜索)
  ├── 定时任务按钮 → ScheduledTasksView
  ├── 技能按钮 → SkillsView
  ├── MCP按钮 → McpView
  └── 设置按钮 → Settings (Modal)
  
CoworkView
  ├── 无当前会话 → 欢迎页 (Prompt输入 + 快捷操作)
  └── 有当前会话 → CoworkSessionDetail (会话详情+继续对话)
```

## 技术栈

- **前端框架**: React + TypeScript
- **状态管理**: Redux Toolkit
- **桌面框架**: Electron (主进程/渲染进程分离)
- **通信方式**: IPC (contextBridge + preload)
- **样式方案**: Tailwind CSS
- **数据持久化**: SQLite (sql.js)
- **AI Agent**: Claude Agent SDK

## 数据流

```
Renderer (React/Redux)
  ↓ IPC (window.electron.*)
Main Process
  ↓ Claude Agent SDK
Claude AI API
```

- 用户操作触发 Service 层方法
- Service 层通过 IPC 调用 Main Process
- Main Process 执行实际逻辑（SDK调用、文件操作、数据库操作）
- 结果通过 IPC 事件回传 Renderer，更新 Redux Store
- React 组件响应 Store 变化，更新 UI

## 文件路径说明

| 目录 | 说明 |
|------|------|
| `src/main/` | Electron 主进程代码 |
| `src/renderer/` | React 渲染进程代码 |
| `src/renderer/components/` | UI 组件 |
| `src/renderer/services/` | 业务逻辑服务层 |
| `src/renderer/store/slices/` | Redux 状态切片 |
| `src/renderer/types/` | TypeScript 类型定义 |
| `SKILLs/` | 自定义技能定义文件 |
