# Scheduled Tasks (定时任务) 页面

## 页面功能描述

Scheduled Tasks 页面用于创建和管理定时自动执行的 AI 任务。用户可以配置任务在指定时间（支持 Cron 表达式）自动触发 AI 会话，执行预定义的 Prompt，实现自动化工作流。

### 核心能力
1. 创建定时任务（Cron 表达式 + Prompt 模板）
2. 编辑/删除已有任务
3. 手动触发执行任务
4. 查看任务执行历史（运行记录）
5. 从运行历史跳转到对应的 AI 会话详情

---

## 页面布局

### 任务列表视图
```
┌────────────────────────────────────────────────────────┐
│ [折叠] [新建] [更新] 定时任务   [窗口控制]               │ ← 顶栏
├────────────────────────────────────────────────────────┤
│ [任务列表]  │  历史记录          [+ 新建任务]            │ ← 标签+操作
├────────────────────────────────────────────────────────┤
│                                                        │
│  ┌──────────────────────────────────────────────────┐  │
│  │ 📋 任务名称1                    [启用开关] [⋯菜单] │  │
│  │ Cron: 0 9 * * * (每天9:00)                       │  │
│  │ 下次执行: 2026-06-02 09:00                       │  │
│  │ 上次执行: 2026-06-01 09:00 (成功)                │  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
│  ┌──────────────────────────────────────────────────┐  │
│  │ 📋 任务名称2                    [启用开关] [⋯菜单] │  │
│  │ Cron: 0 */2 * * * (每2小时)                      │  │
│  │ 下次执行: 2026-06-01 14:00                       │  │
│  │ 上次执行: 未执行                                 │  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
└────────────────────────────────────────────────────────┘
```

### 创建/编辑任务表单
```
┌────────────────────────────────────────────────────────┐
│ [← 返回] [折叠] [新建] 定时任务   [窗口控制]            │ ← 顶栏
├────────────────────────────────────────────────────────┤
│                                                        │
│  任务名称                                              │
│  ┌──────────────────────────────────────────────────┐  │
│  │ 输入任务名称...                                   │  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
│  Cron 表达式                                           │
│  ┌──────────────────────────────────────────────────┐  │
│  │ 0 9 * * *                                        │  │
│  └──────────────────────────────────────────────────┘  │
│  预览: 每天 09:00 执行                                 │
│                                                        │
│  Prompt 模板                                           │
│  ┌──────────────────────────────────────────────────┐  │
│  │ 请输入要执行的 AI Prompt...                        │  │
│  │                                                   │  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
│  [取消]                              [保存任务]        │
│                                                        │
└────────────────────────────────────────────────────────┘
```

### 任务详情视图
```
┌────────────────────────────────────────────────────────┐
│ [← 返回] [折叠] [新建] 定时任务   [窗口控制]            │ ← 顶栏
├────────────────────────────────────────────────────────┤
│                                                        │
│  任务名称: XXX                                         │
│  Cron: 0 9 * * *                                       │
│  状态: 已启用 / 已禁用                                  │
│  Prompt: ...                                           │
│                                                        │
│  [编辑] [手动执行] [删除]                               │
│                                                        │
│  ── 运行历史 ──────────────────────────────────────   │
│  ┌──────────────────────────────────────────────────┐  │
│  │ 2026-06-01 09:00   ✅ 成功   [查看会话]           │  │
│  │ 2026-05-31 09:00   ✅ 成功   [查看会话]           │  │
│  │ 2026-05-30 09:00   ❌ 失败   [查看会话]           │  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
└────────────────────────────────────────────────────────┘
```

### 全部运行历史视图
```
┌────────────────────────────────────────────────────────┐
│ [折叠] [新建] [更新] 定时任务   [窗口控制]               │ ← 顶栏
├────────────────────────────────────────────────────────┤
│ 任务列表  │  [历史记录]          [+ 新建任务]           │ ← 标签
├────────────────────────────────────────────────────────┤
│                                                        │
│  ┌──────────────────────────────────────────────────┐  │
│  │ 2026-06-01 09:00  任务A  ✅ 成功   [查看会话]     │  │
│  │ 2026-06-01 08:00  任务B  ❌ 失败   [查看会话]     │  │
│  │ 2026-05-31 18:00  任务A  ✅ 成功   [查看会话]     │  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
└────────────────────────────────────────────────────────┘
```

---

## 按钮及功能说明

### 1. 顶栏按钮

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 返回按钮 | 从子视图返回任务列表 | `handleBackToList()` → dispatch(selectTask(null)) + dispatch(setViewMode('list')) | 无 |
| 侧边栏切换 | 折叠/展开侧边栏 | 调用 `onToggleSidebar` | 无 |
| 新建对话 | 回到 Cowork | 调用 `onNewChat` | 无 |

### 2. 任务列表视图

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 新建任务 | 进入创建任务表单 | `dispatch(setViewMode('create'))` | 无 |
| 任务列表标签 | 显示任务列表 | `handleTabChange('tasks')` | 无 |
| 历史记录标签 | 显示全部运行历史 | `handleTabChange('history')` → 渲染 `AllRunsHistory` 组件 | 无 |
| 任务卡片点击 | 查看任务详情 | `dispatch(selectTask(taskId))` + `dispatch(setViewMode('detail'))` | 无 |
| 启用/禁用开关 | 切换任务激活状态 | 通过 Redux 状态管理，持久化到后端 | `scheduledTaskService` |
| 更多菜单(⋯) | 展开任务操作菜单 | 包含编辑、手动执行、删除等选项 | 无 |
| 删除确认 | 确认删除任务 | `handleConfirmDelete()` → `scheduledTaskService.deleteTask(taskId)` | `scheduledTask:deleteTask` IPC |

### 3. 任务表单 (创建/编辑)

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 取消 | 返回上一级 | 创建模式: `onCancel` → `handleBackToList()`；编辑模式: `onCancel` → `dispatch(setViewMode('detail'))` | 无 |
| 保存任务 | 保存创建/编辑 | 表单验证后调用 `scheduledTaskService` 保存 | `scheduledTask:createTask` / `scheduledTask:updateTask` IPC |

### 4. 任务详情视图

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 编辑 | 进入编辑模式 | `dispatch(setViewMode('edit'))` | 无 |
| 手动执行 | 立即触发任务执行 | 调用 `scheduledTaskService` 手动执行 | `scheduledTask:runTask` IPC |
| 删除 | 删除此任务 | `onRequestDelete(taskId, taskName)` → 弹出确认弹窗 | `scheduledTask:deleteTask` IPC |
| 查看会话 | 跳转到对应 AI 会话 | 触发 `scheduledTask:viewSession` 自定义事件 → App 层切换到 Cowork 并加载会话 | `coworkService.loadSession(sessionId)` |

### 5. 全部运行历史

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 查看会话 | 跳转到该次运行的 AI 会话 | 同上，触发 `scheduledTask:viewSession` 事件 | `coworkService.loadSession()` |

---

## 核心业务流程

### 创建定时任务流程
```
用户点击 [+ 新建任务]
  → dispatch(setViewMode('create'))
  → 渲染 TaskForm (mode='create')
  → 用户填写: 任务名称、Cron 表达式、Prompt 模板
  → 点击保存
  → 表单验证
  → scheduledTaskService.createTask(taskData)
    → IPC: scheduledTask:createTask
    → Main Process: 存储到 SQLite + 注册 Cron 调度
  → onSaved 回调 → handleBackToList()
```

### 任务执行流程
```
Cron 触发时间到达 / 用户点击手动执行
  → Main Process: Cron 调度器触发
  → 读取任务 Prompt 模板
  → 调用 CoworkRunner 启动 AI 会话
  → 记录运行历史 (scheduled_task_runs 表)
  → 用户可在历史中点击 [查看会话] 跳转
```

### 查看会话流程
```
用户点击 [查看会话]
  → dispatch customEvent 'scheduledTask:viewSession' { sessionId }
  → App.tsx 监听事件
  → setMainView('cowork')
  → coworkService.loadSession(sessionId)
  → 渲染 CoworkSessionDetail
```

---

## 相关服务接口

### ScheduledTaskService (`src/renderer/services/scheduledTask.ts`)
| 方法 | 说明 | IPC 通道 |
|------|------|----------|
| `init()` | 初始化服务 | 加载任务列表等 |
| `loadTasks()` | 加载所有定时任务 | `scheduledTask:listTasks` |
| `createTask(data)` | 创建新任务 | `scheduledTask:createTask` |
| `updateTask(data)` | 更新任务 | `scheduledTask:updateTask` |
| `deleteTask(id)` | 删除任务 | `scheduledTask:deleteTask` |
| `runTask(id)` | 手动执行任务 | `scheduledTask:runTask` |
| `getTaskRuns(taskId)` | 获取任务运行历史 | `scheduledTask:getTaskRuns` |
| `getAllRuns()` | 获取全部运行历史 | `scheduledTask:getAllRuns` |

---

## 关键组件文件

| 文件 | 说明 |
|------|------|
| [ScheduledTasksView.tsx](file:///e:/projects/tianlai/src/renderer/components/scheduledTasks/ScheduledTasksView.tsx) | 定时任务页面容器，管理视图模式切换 |
| [TaskList.tsx](file:///e:/projects/tianlai/src/renderer/components/scheduledTasks/TaskList.tsx) | 任务列表组件 |
| [TaskForm.tsx](file:///e:/projects/tianlai/src/renderer/components/scheduledTasks/TaskForm.tsx) | 创建/编辑任务表单 |
| [TaskDetail.tsx](file:///e:/projects/tianlai/src/renderer/components/scheduledTasks/TaskDetail.tsx) | 任务详情视图 |
| [TaskRunHistory.tsx](file:///e:/projects/tianlai/src/renderer/components/scheduledTasks/TaskRunHistory.tsx) | 单个任务的运行历史 |
| [AllRunsHistory.tsx](file:///e:/projects/tianlai/src/renderer/components/scheduledTasks/AllRunsHistory.tsx) | 全部任务的运行历史 |
| [DeleteConfirmModal.tsx](file:///e:/projects/tianlai/src/renderer/components/scheduledTasks/DeleteConfirmModal.tsx) | 删除确认弹窗 |

## UX交互行为

### 模态弹窗交互

定时任务页面的删除确认弹窗已优化为**点击遮罩层（空白区域）不关闭**，防止误触导致意外取消删除操作。

| 弹窗 | 组件位置 | 备选关闭方式 |
|------|---------|-------------|
| 删除确认弹窗 | `DeleteConfirmModal.tsx` | 取消按钮 |

> 此行为在 2025-06-01 版本中优化。
