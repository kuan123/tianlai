# Skills (技能管理) 页面

## 页面功能描述

Skills 页面用于管理 Tianlai 的技能插件系统。技能是可以增强 AI 能力的可插拔模块，提供专业化的 Prompt 和工具配置。页面包含两个主要标签页：

- **已安装 (installed)**：管理本地已安装的技能，支持启用/禁用、删除
- **市场 (marketplace)**：浏览和安装来自技能市场的技能

### 核心能力
1. 浏览、搜索已安装的技能列表
2. 启用/禁用技能
3. 添加技能（上传 ZIP、上传文件夹、从 GitHub 导入）
4. 浏览技能市场并一键安装
5. 查看技能详情和描述
6. 删除非内置技能

---

## 页面布局

```
┌────────────────────────────────────────────────────────┐
│ [折叠按钮] [新建对话] [更新徽章]  技能管理  [窗口控制]   │ ← 顶栏
├────────────────────────────────────────────────────────┤
│                                                        │
│  技能描述文本                                           │
│                                                        │
│  ┌──────────────────────────────┐  ┌────────────────┐  │
│  │ 🔍 搜索技能...               │  │ [+ 添加技能]    │  │
│  └──────────────────────────────┘  └────────────────┘  │
│                                                        │
│  ┌──────────────────────────────────────────────────┐  │
│  │ [已安装 (3)]  │  市场                              │  │ ← 标签页
│  ├──────────────────────────────────────────────────┤  │
│  │                                                  │  │
│  │  ┌──────────────┐  ┌──────────────┐             │  │
│  │  │ 技能卡片1     │  │ 技能卡片2     │             │  │
│  │  │ [图标] 名称   │  │ [图标] 名称   │             │  │
│  │  │ 描述...       │  │ 描述...       │             │  │
│  │  │ [启用开关]    │  │ [启用开关]    │             │  │
│  │  └──────────────┘  └──────────────┘             │  │
│  │                                                  │  │
│  │  ┌──────────────┐  ┌──────────────┐             │  │
│  │  │ 技能卡片3     │  │ ...          │             │  │
│  │  └──────────────┘  └──────────────┘             │  │
│  │                                                  │  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
└────────────────────────────────────────────────────────┘
```

### 技能详情弹窗
```
┌──────────────────────────────────┐
│                           [关闭] │
│                                  │
│  [图标]  技能名称                 │
│  描述文本...                     │
│                                  │
│  版本: x.x.x                     │
│  作者: xxx                       │
│                                  │
│  [启用/禁用开关]                  │
│  [删除技能] (非内置技能)          │
│                                  │
└──────────────────────────────────┘
```

### 添加技能下拉菜单
```
┌──────────────────────┐
│ 📤 上传技能 ZIP       │
│ 📂 上传技能文件夹      │
│ 🔗 从 GitHub 导入     │
└──────────────────────┘
```

---

## 按钮及功能说明

### 1. 顶栏按钮

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 侧边栏切换 | 折叠/展开侧边栏 | 调用 `onToggleSidebar` 回调 | 无 |
| 新建对话 | 回到 Cowork 新建会话 | 调用 `onNewChat` 回调 | 无 |

### 2. 搜索与筛选

| 元素 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 搜索输入框 | 按名称/描述搜索技能 | `filteredSkills = skills.filter(s => name.includes(query) \|\| description.includes(query))` | 无（前端过滤） |
| 已安装标签 | 切换到已安装技能列表 | `setActiveTab('installed')`，显示技能计数徽章 | 无 |
| 市场标签 | 切换到技能市场 | `setActiveTab('marketplace')`，显示市场技能列表 | 无 |
| 市场分类标签 | 按分类过滤市场技能 | `setActiveMarketTag(tag)`，筛选 `skill.tags.includes(tag)` | 无 |

### 3. 添加技能按钮

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 添加技能 (+按钮) | 打开添加技能下拉菜单 | `setIsAddSkillMenuOpen(true)`，点击外部或 ESC 关闭 | 无 |
| 上传技能 ZIP | 从本地 ZIP 文件安装技能 | 调用 `window.electron.dialog.selectFile({ filters: ['zip'] })` → 选择后 `handleAddSkillFromSource(path)` | `skillService.downloadSkill(source)` |
| 上传技能文件夹 | 从本地文件夹安装技能 | 调用 `window.electron.dialog.selectDirectory()` → 选择后 `handleAddSkillFromSource(path)` | `skillService.downloadSkill(source)` |
| 从 GitHub 导入 | 通过 URL 导入技能 | 打开 GitHub 导入输入框，输入 URL 后 `handleAddSkillFromSource(url)` | `skillService.downloadSkill(source)` |

### 4. 技能卡片操作

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 启用/禁用开关 | 切换技能激活状态 | `handleToggleSkill(skillId)` → `skillService.setSkillEnabled(skillId, !enabled)` | `skillService.setSkillEnabled()` |
| 技能卡片点击 | 打开技能详情弹窗 | `setSelectedSkill(skill)` 或 `setSelectedMarketplaceSkill(skill)` | 无 |
| 删除技能 | 删除已安装技能 | `handleRequestDeleteSkill(skill)` → 确认后 `handleConfirmDeleteSkill()` | `skillService.deleteSkill(skillId)` |
| 安装 (市场) | 从市场安装技能 | `handleInstallMarketplaceSkill(skill)` → `skillService.downloadSkill(skill.url)` | `skillService.downloadSkill(url)` |
| 已安装标记 (市场) | 表示技能已安装 | 通过 `isSkillInstalled(skillId)` 检查，显示绿色勾标记 | 无 |

### 5. 技能详情弹窗

| 按钮 | 功能 | 逻辑 | 接口 |
|------|------|------|------|
| 关闭按钮 | 关闭详情弹窗 | `setSelectedSkill(null)` / `setSelectedMarketplaceSkill(null)` | 无 |
| 删除确认弹窗 | 确认删除技能 | 非内置技能才可删除，确认后执行删除 | `skillService.deleteSkill()` |

---

## 核心业务流程

### 页面初始化
```
SkillsView 挂载
  → SkillsManager 组件挂载
  → useEffect: skillService.loadSkills() → dispatch(setSkills(loadedSkills))
  → useEffect: skillService.fetchMarketplaceSkills() → setMarketplaceSkills + setMarketTags
  → 注册 skillService.onSkillsChanged 监听器
```

### 安装技能流程
```
用户点击添加技能 → 选择来源
  → ZIP/文件夹: electron.dialog 选择文件/目录
  → GitHub: 输入 URL
  → handleAddSkillFromSource(source)
  → skillService.downloadSkill(source)
    → IPC: skill:download → Main Process 下载/解压技能文件
    → 返回 { success, skills, error }
  → 成功: dispatch(setSkills(result.skills)) 更新列表
  → 失败: setSkillActionError(error)
```

### 删除技能流程
```
用户点击删除 → handleRequestDeleteSkill(skill)
  → 检查是否为内置技能 (isBuiltIn)
    → 内置: setSkillActionError('内置技能不可删除')
    → 非内置: setSkillPendingDelete(skill)
  → 显示确认弹窗
  → 确认: handleConfirmDeleteSkill()
    → skillService.deleteSkill(skillPendingDelete.id)
    → 成功: dispatch(setSkills(result.skills))
```

---

## 相关服务接口

### SkillService (`src/renderer/services/skill.ts`)
| 方法 | 说明 | IPC 通道 |
|------|------|----------|
| `loadSkills()` | 加载已安装技能列表 | `skill:list` |
| `downloadSkill(source)` | 从 URL/路径下载安装技能 | `skill:download` |
| `deleteSkill(skillId)` | 删除指定技能 | `skill:delete` |
| `setSkillEnabled(skillId, enabled)` | 设置技能启用状态 | `skill:setEnabled` |
| `fetchMarketplaceSkills()` | 获取技能市场数据 | `skill:fetchMarketplace` |
| `getAutoRoutingPrompt()` | 获取自动路由提示词 | 本地计算 |
| `getLocalizedSkillDescription()` | 获取本地化的技能描述 | 本地计算 |
| `onSkillsChanged(callback)` | 注册技能变更监听器 | 事件监听 |

---

## 关键组件文件

| 文件 | 说明 |
|------|------|
| [SkillsView.tsx](file:///e:/projects/tianlai/src/renderer/components/skills/SkillsView.tsx) | 技能页面容器组件 |
| [SkillsManager.tsx](file:///e:/projects/tianlai/src/renderer/components/skills/SkillsManager.tsx) | 技能管理核心组件（搜索、列表、安装、删除） |
| [SkillsButton.tsx](file:///e:/projects/tianlai/src/renderer/components/skills/SkillsButton.tsx) | 技能按钮组件（Cowork 输入框中使用） |
| [SkillsPopover.tsx](file:///e:/projects/tianlai/src/renderer/components/skills/SkillsPopover.tsx) | 技能选择弹出面板 |
| [ActiveSkillBadge.tsx](file:///e:/projects/tianlai/src/renderer/components/skills/ActiveSkillBadge.tsx) | 已激活技能徽章组件 |
| [EmailSkillConfig.tsx](file:///e:/projects/tianlai/src/renderer/components/skills/EmailSkillConfig.tsx) | 邮件技能配置组件 |

## UX交互行为

### 模态弹窗交互

技能管理页面的所有模态弹窗均已优化为**点击遮罩层（空白区域）不关闭**，防止误触导致信息丢失。

| 弹窗 | 组件位置 | 备选关闭方式 |
|------|---------|-------------|
| 市场技能详情弹窗 | `SkillsManager.tsx` | X 按钮、ESC 键 |
| 已安装技能详情弹窗 | `SkillsManager.tsx` | X 按钮、ESC 键 |
| 技能删除确认弹窗 | `SkillsManager.tsx` | 取消按钮 |

> 此行为在 2025-06-01 版本中优化。
