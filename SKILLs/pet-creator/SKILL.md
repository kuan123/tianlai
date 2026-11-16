---
name: pet-creator
description: 为天籁创作原创像素卡通形象（桌面宠物）：根据用户诉求编写专属绘制模块生成 Codex v2 图集，或将用户上传的角色 PNG 抠图后配全身程序动画生成图集，经结构验证与视觉自查迭代后交付到用户形象目录，无需重启即可预览绑定。纯本地生成，不使用网络、图片 API 或外部依赖。
argument-hint: "卡通形象描述，可包含名字、造型与颜色"
---

# Pet Creator 卡通形象创作（自绘 + 视觉自查）

核心工作方式：把用户诉求翻译成一个**为该形象专门编写的绘制模块** `draw-pet.mjs`（不是套模板），用 `build.mjs` 组装成 v2 图集，用 `validate.mjs` 做结构验证，并 **Read 预览图做视觉自查、迭代到满意才交付**。目标是交付真正符合诉求的原创形象，而不是近似物。

按素材选路径：
- **文字描述形象 → 自绘路径**（本文主体）：专属绘制模块，表现力最强。
- **用户上传角色图 → 图片路径**（见「图片路径」一节）：`build-image.mjs` 抠图 + 全身程序动画，保留原角色设计。

## 铁律

1. **每个形象都专门绘制**。禁止把内置六模板（robot/cat/owl/slime/sprout/flame）或它们的换色/换种子变体当作交付物——哪怕"很像"。用户描述了任何具体形象（云朵、柴犬、咖啡杯、仙人掌……）都必须走自绘路径。`scripts/render.mjs` 里的六种画法仅是**风格家族参考**（见「风格参考谱系」）：可借用笔触技法（描边、光影、五官、道具画法），不可照搬形状轮廓。用户**提供了角色图片**时不适用本条——走下文「图片路径」。
2. **三关缺一不可才算完成**：① `build.mjs` 成功；② `validate.mjs` 全绿；③ Read `preview.png` 视觉自查通过。未过三关不得声称完成，不得把失败/勉强产物当交差。
3. **视觉自查清单**（逐项核对）：
   - 一眼认得出用户要的形象（主体形状 + 识别特征都在）；
   - 9 个动作各有可辨识差异，尤其 failed（沮丧）、running（伏案工作）、review（审阅）、waving（招手）；
   - 4 个注视方位（look-up/right/down/left）眼神方向正确；
   - 无贴边裁切、无悬浮碎片、无穿模；
   - 配色协调，主体与点缀色对比清晰。
4. 48×52 像素表达不了的细节，**主动简化**成特征符号（如柴犬的豆眉、云朵的层叠圆弧）并在交付时说明取舍，不要硬凑。
5. 仅当用户**点名**要内置六造型之一时才用 `generate.mjs` 模板路径。

## 流程

1. **定位**：技能目录 = 本 SKILL.md 所在目录；输出目录固定 `$PETS_ROOT/<id>/`（天籁注入的用户形象目录）。工作文件（config、draw 模块）写在当前工作区，`preview.png` 默认生成在 config 旁边。
2. **设计清单**：从诉求提取——① 主体形状的几何分解（几个圆/矩形/多边形怎么叠）；② 2–3 个必画识别特征；③ 主色 `color` / 点缀色 `accent`；④ 名字与 `id`（简短英文，如 `cloud-pet`）；⑤ 风格家族与 `GRID`（见「风格参考谱系」：块状像素选 1，平滑贴纸/果冻/霓虹/细线选 4）。未指定的项自行定合理默认值，不必反复询问。
3. **写工作文件**（UTF-8；JSON 中用户文字按数据写入，不把 `$ARGUMENTS` 原样拼进 shell）：
   - `<id>-config.json`：`{ "id", "name", "description", "color": "#RRGGBB", "accent": "#RRGGBB", "seed" }`（无 species/palette 字段——造型由绘制模块决定）。
   - `draw-<id>.mjs`：ESM 模块，按下方契约导出 `drawCharacter`（必需）、`drawProps`（可选）。首次可先写最小版本跑通，再迭代。
4. **构建**：

   ```text
   node "<技能目录>/scripts/build.mjs" --config "<工作区>/<id>-config.json" --draw "<工作区>/draw-<id>.mjs" [--force]
   ```

   自动输出三份文件到 `$PETS_ROOT/<id>/` 并写联络图预览（默认 `<config 同目录>/preview.png`）。已有同名形象默认拒绝覆盖；用户明确要求更新时加 `--force`。
5. **结构验证**：`node "<技能目录>/scripts/validate.mjs" "$PETS_ROOT/<id>"`。失败按报错修绘制模块或配置后重跑（build 需 `--force`）。
6. **视觉自查**：Read `preview.png`（13 格联络图 = 9 动作代表帧 + 4 注视方位，棋盘底）。对照铁律 3 的清单逐项核对；不达标 → 修改 `draw-<id>.mjs` → 重跑 build+validate → 重查。通常 2–4 轮收敛。改完预览图必须重新 Read，不能凭记忆判断。
7. **交付说明**：
   - 形象已出现在「设置 → 形象」展示列表（可点击预览）与「设置 → 角色」编辑弹窗的卡通形象列表（带「自定义」标记，无需重启）；角色编辑中把形象类型选为「卡通形象」并选中它，保存后即生效为桌面形象。
   - 可用 `$PETS_ROOT/<id>/pet.html` 在本地浏览器预览交互效果（单文件离线页）。
   - 删除形象：直接删除 `$PETS_ROOT/<id>/` 目录，列表即时刷新（若当前角色正绑定该形象会自动回退）。

## 图片路径（上传角色图 → 形象）

用户上传/指明一张角色图（截图、AI 生成图、手绘扫描）时用 `build-image.mjs`：主体自动抠出、缩放进格子，再用全身运动（起伏 / 前倾 / 压缩拉伸 / 镜像）程序化生成 9 动作 + 16 注视方位。价值是**保留原角色设计**；代价是动画只有全身姿态变化，没有肢体关节与瞳孔动画（可用 `images` 为个别动作换专用图弥补）。

### 源图要求

- PNG 格式（JPEG/WebP 先转 PNG）；图中**一个全身角色**，主体完整、不贴图片边缘。
- 背景纯色或平坦（自动从边缘取色洪水填充抠图），或已透明。渐变/网格/杂物背景抠不干净——让用户换图或预先抠成透明底。

### 配置（`<id>-config.json`）

```json
{
  "id": "my-cat", "name": "煤球", "description": "……",
  "image": "cat.png",
  "images": { "waving": "wave.png" },
  "bg": "auto", "tolerance": 40, "resample": "bilinear", "shadow": true
}
```

| 字段 | 说明 |
| --- | --- |
| `image` | 角色 PNG 路径（相对 config 所在目录） |
| `images` | 可选按动作换图：`{ "waving": "wave.png" }`；未覆盖的动作用 `image` 的角色做程序动画 |
| `bg` | `auto`（默认）｜`#RRGGBB`（精确键控该背景色）｜`none`（源图已透明） |
| `tolerance` | 背景色距 1–120，默认 40；抠不干净调大，误伤主体调小 |
| `resample` | `bilinear`（默认）｜`nearest`（像素风源图防糊） |
| `shadow` | 地面软阴影，默认 true |

### 构建与三关

```text
node "<技能目录>/scripts/build-image.mjs" --config "<工作区>/<id>-config.json" [--force]
node "<技能目录>/scripts/validate.mjs" "$PETS_ROOT/<id>"
```

三关与自绘路径一致（build 成功 + validate 全绿 + Read `preview.png` 视觉自查）。图片路径自查额外核对：

- **抠图干净**：无背景色残边、无缺角虫蚀；耳朵/尾巴/指尖等细节完整保留；
- **主体清晰**：源图主体越大越清晰，过小（如低于 100px 高）放大后会糊；
- 自动抠图报错（清除过多/过少）时：改 `bg` 为精确 `#RRGGBB`、调 `tolerance`，或请用户提供透明底 PNG（`bg: "none"`）。

### 路径选择

- 用户给了角色图 → 图片路径（保设计）。
- 用户只有文字描述 → 自绘路径（铁律 1）。
- 图片路径抠图反复失败且无法换图 → 与用户确认后退回自绘，说明取舍。

## 绘制模块契约

```js
import { newMask, stampMask, face, INK } from '<技能目录>/scripts/toolkit.mjs';

export const GRID = 4;   // 可选：1 | 2 | 4，默认 1（见下）
export function drawCharacter(c, p, s, seed) { /* 角色本体，中性姿态 */ }
export function drawProps(c, p, s) { /* 可选：动作道具，画在角色之后 */ }
```

- `c` 画布分两档，由 `GRID` 声明：**GRID=1**（默认）48×52 锯齿像素 Canvas，×4 放大——块状像素风；**GRID=2/4** 平滑画布 SmoothCanvas（GRID=4 即原生 192×208 格子），抗锯齿、颜色可带 alpha `[r,g,b,a]` 半透明叠加——贴纸/果冻/霓虹/细线等平滑风格选它，避免"像素特别粗"。
- GRID=2/4 时坐标全部按倍率放大：横轴中心 x≈24×GRID、脚底 y≈43×GRID（GRID=4 即 96 与 172）；`s` 里的锚点与 `faceX/eyeX` 等偏移**框架已预放大**，直接拿来用。
- `p` 八色盘；`s` 姿态状态；`seed` 整数（细节抖动用）。
- **只画中性站姿**：上下浮动（`s.y`）、跳跃挤压（`s.squash`）、向左跑镜像（`s.mirror`）由框架在你画完后统一施加。你通过读 `s` 的字段做表情/肢体微调。
- 主体推荐 **mask→stampMask** 画法：在 `newMask()` 上用 INK 画实心剪影（椭圆/线段叠出形体），`stampMask(c, m, p)` 一次盖出描边+上光下影的立体色块；再手补高光/花纹/五官。
- 动作语义：idle 呼吸待机；running-right/left 向右/左跑（left 由 right 镜像）；waving 招手；jumping 跳跃；failed 沮丧垂头；waiting 等待东张西望；running=伏案工作（非奔跑）；review=审阅思考。道具（笔记本、放大镜等）放 `drawProps` 按 `s.action` 区分。

### state 字段速查（`s`）

| 字段 | 含义 |
| --- | --- |
| `action` | 'idle'/'running-right'/'running-left'/'waving'/'jumping'/'failed'/'waiting'/'running'/'review'/'look' |
| `frame` / `count` | 当前帧号 / 总帧数；`t` 为相位角 |
| `run` / `mirror` | 是否奔跑 / 是否左行镜像（镜像由框架处理，勿自己翻转） |
| `y` / `squash` | 框架施加的位移/挤压（参考用） |
| `faceX` / `faceY` | 五官整体偏移（face() 已消费；随 GRID 预放大） |
| `eyeX` / `eyeY` | 瞳孔偏移方向（face() 已消费；±2×GRID 内） |
| `blink` | 该帧是否眨眼（eye() 已消费） |
| `left` / `right` | 左/右手锚点 `[x,y]`，随动作摆动（画手臂/翅膀朝向它；坐标随 GRID 预放大） |
| `leftFoot` / `rightFoot` | 左/右脚锚点（奔跑时跨步） |
| `look` | 仅 'look' 动作：0–15 方位（0=正上，顺时针每 22.5°） |

### toolkit API 速查（`scripts/toolkit.mjs`）

- **Canvas**：`pixel / rect / ellipse(cx,cy,rx,ry) / line(x1,y1,x2,y2,fill,thickness) / polygon(points,fill)`。
- **SmoothCanvas**（GRID=2/4 时的 `c`）：同名原语 + `roundRect(x,y,w,h,r,fill)` / `arc(cx,cy,r,a0,a1,fill,thickness)`；描边变体 `ellipseO / roundRectO / lineO / polygonO`（先外扩 ow 画描边色再填内容色，贴纸粗描边就靠它们）。颜色可带 alpha `[r,g,b,a]`，直通 alpha 源覆盖合成，可层层叠半透明（果冻/发光的核心技法）。
- **newMask()** → 返回 Canvas 当剪影用；**stampMask(c, mask, p, {flat})** 自动描边（OUTLINE 深灰）+ 下右侧 shade + 上左侧 light，`flat:true` 平涂。
- **色盘 `p`**（buildPalette 由 color/accent 派生 8 色）：`main / accent / light / shine / shade / deep / accentLight / accentShade`；固定色 `INK`（剪影用白）、`WHITE`、`CREAM`、`CHEEK`（腮红）、`OUTLINE`。
- **五官**：`face(c, s, y, gap, {big, white, beak, nose})` 整脸（双眼+嘴+腮红，自动响应 blink/failed/eyeX/eyeY）；`eye(c, x, y, s, {big, white})` 单眼。
- **肢体**：`appendages(m, s, shoulderY, hipY, wings)` 在 mask 上画四肢/翅膀并连到锚点；`borderedRect / borderedEllipse / star` 带描边小件。
- 几何常量 `W=48, H=52`；画面横轴中心约 x=24，脚底约 y=43。

## 风格参考谱系（render.mjs 六画法 = 六种风格家族）

用户要的气质先对号入座，读 `scripts/render.mjs` 里对应函数学笔触技法，再画**原创**形状轮廓（铁律 1）：

| 物种 | 风格家族 | GRID | 关键技法（可借用） |
| --- | --- | --- | --- |
| robot | CRT 终端块状像素 | 1 | 单色底盘+选择性明暗边（不描全边）、屏幕脸画颜文字、扫描线、状态灯 |
| cat | 平滑贴纸 Q 版 | 4 | `*O` 系列粗巧克力描边、双层 cel 色、大高光眼、单一饱和点缀色（项圈/铃铛） |
| owl | 浅色剪纸海报 | 1 | 零描边纯平涂、大几何块面、民族纹样点睛、实心大眼随视线走 |
| slime | 半透明果冻 | 4 | 分层 alpha 圆顶（aura→主体→亮核）、上升气泡、高光弧；注视=整体圆顶向视线平移+前导眼多偏一点 |
| sprout | 细线手绘 | 4 | 3px 暖灰线稿、排线纹理、水彩感淡彩、叶脉/睫毛小笔画；注视=整株倾斜 |
| flame | 暗底霓虹 | 4 | 近黑剪影+由内向外层叠发光核、外发光描边保可读、余烬粒子；注视=火焰整体倾斜 |

注视（look 方位）的通用经验：只挪眼睛不够醒目，让**身体重心也朝视线偏/倾**（以上六种各有示范），单帧才"一眼看出"。

## 最小原创示例（云朵）

```js
import { newMask, stampMask, face, INK } from '<技能目录>/scripts/toolkit.mjs';

export function drawCharacter(c, p, s, seed) {
  const bob = s.action === 'idle' && (s.frame === 1 || s.frame === 2) ? -1 : 0;
  const m = newMask();                       // 剪影：层叠圆弧拼出云形
  m.ellipse(24, 30, 12, 9, INK);
  m.ellipse(15, 26, 6, 6, INK);
  m.ellipse(33, 26, 6, 6, INK);
  m.ellipse(24, 21, 8, 7, INK);
  m.line(34, 28, s.right[0], s.right[1], INK, 3);   // 一只小手连到手锚点
  stampMask(c, m, p);                        // 盖出描边+光影
  c.ellipse(24, 36, 8, 3, p.shade);          // 底部阴影
  c.ellipse(17, 20 + bob, 3, 2, p.shine);    // 高光
  if (seed % 2) c.rect(30, 15, 2, 2, p.accent);     // 点缀：小星星位
  else c.rect(16, 15, 2, 2, p.accent);
  face(c, s, 25 + bob, 10);                  // 五官（自动处理眨眼/注视/沮丧）
}
```

配置 `{"id":"test-cloud","name":"云宝","description":"…","color":"#a8c8e8","accent":"#ffd27c","seed":7}`。以此结构为起点，把云朵换成用户要的主体即可。

## 配置与产物

| 配置项 | 规则 |
| --- | --- |
| `name` | 1–80 字符；默认 `Mochi` |
| `id` | 1–64 位小写字母/数字/连字符，字母或数字开头；避开 Windows 保留名 |
| `description` | 1–240 字符 |
| `color` / `accent` | `#RRGGBB`；默认 `#e8a080` / `#ffe0a3` |
| `seed` | 0–4294967295 整数，默认 42；同参数同产物 |

产物：`pet.json`（`id/displayName/description/spriteVersionNumber:2/spritesheetPath`）、`spritesheet.png`、`pet.html`（单文件互动预览）。图集规格：透明 PNG 1536×2288，8 列×11 行，单格 192×208；行 0–8 为九动作（帧数 6/8/8/4/5/8/6/6/6，余格透明），行 9–10 为 16 方位注视（正上方起顺时针每 22.5°）。验证器检查尺寸校验和、必需帧、空格透明、边界裁切、动作变化、16 方位差异、内嵌图一致性与离线 CSP。

## 边界

- 全部生成在本地：仅 Node.js 18+ 内置模块，无 npm 依赖、无子进程、无网络请求、无图片生成 API。不要 `npm install`/`npx`/下载运行时；Node 缺失时如实报告并停止。
- 不是在线文生图（内网网关只有文本模型、外网图片 API 不通）：自绘路径是"按诉求写绘制代码"，表达能力以 48×52 像素几何为限（见铁律 4）；图片路径是"上传图抠图 + 全身程序动画"，不改动、不重绘用户的原图内容。
