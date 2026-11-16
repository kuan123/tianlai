# 内置 BVH 动作库 — CMU 舞蹈武术精选

本资源包包含从 **CMU Motion Capture Database**（卡内基梅隆大学动作捕捉数据库）精选的 BVH 格式动作文件，可直接用于 VRM 模型、Blender、Unity、Unreal Engine 等平台的骨骼动画重定向。

> **安装包瘦身说明**：默认安装随包分发 9 个 CMU 代表动作（`walk`/`run`/`jump`/`idle_look_around`/
> `idle_weight_shift`/`whirl_dance`/`mj_style_1`/`punches_1`/`karate_empi`，覆盖 LLM 动作指令与
> 右键随机动作）；其余动作移至 models 子模块 `精选模型/bvh/`，随全量包
> （`Tianlai-Setup-*-x64-full.exe`）内置，或手动拷入用户目录（见下）启用。
> 下方文件清单保留完整 48 动作目录的 CMU take 对照，作为整库出处记录。

## LaFAN1 站立小动作（已下线）

曾内置 21 段 LaFAN1 staystill 站立小动作（`ss_*` 前缀，约 8MB）供播报中/静默期插播，实测效果不明显，2026-10 从内置包移除（历史版本见 git 记录）。渲染层保留 LaFAN 骨架的自动适配能力——`retargetBvhClip` 按 `Spine2` 关节识别 LaFAN 骨架（结构探测，不依赖 `motion.json` 元数据）：脊柱链别名映射（LaFAN 的 Spine/Spine1/Spine2 比 CMU 错一节）、T-pose 参考姿态合成（LaFAN 帧 0 是垂臂自然站姿而非 T-pose，直接套用会把 T-pose「冻结」成侧平举）、髋部位置轨道去 ROOT 偏移污染。把 LaFAN 格式 BVH 拷入用户目录即可直接播放，无需手动处理。

- 数据来源: LaFAN1 (La Forge Animation Network) 数据集 staystill 子集，整理版（Y-up、朝 +Z、单位 cm、帧 0 为自然站姿手臂下垂）
- 授权许可: MIT（数据集随附许可）
- 归档: Zenodo DOI 10.5281/zenodo.18741736
- `motion.json` 的 `source: "lafan1"` / `"cmu"` 字段仅作出处标注（注册表宽松解析自动忽略未识别字段），不参与重定向判定。
- 另：BVH 一律无手指轨道，播放期间渲染层统一给十指施加放松半握（`setBvhFingerCurl`，停止还原），避免五指停在绑定姿态僵直张开——对全部 BVH 动作生效。

## 目录结构（一动作一目录）

```
public/models/bvh/<id>/
├── motion.bvh    # 必需：动作数据
└── motion.json   # 可选：元数据（缺失时按默认值收编）
```

motion.json 字段（宽松解析，不认识的字段忽略）：

| 字段 | 类型 | 缺省值 | 说明 |
|------|------|--------|------|
| `id` | string | 目录名 | 动作唯一标识（进入 LLM 提示词，**用户目录与内置同名时用户覆盖内置**） |
| `zh` / `en` | string | 文件名去后缀 | 中/英文显示名 |
| `group` | `dance` \| `martial` \| `locomotion` \| `idle` | `locomotion` | 分组 |
| `source` | `lafan1` \| `cmu` | — | 出处标注（仅记录用，重定向按骨架结构自动判别） |
| `file` | string | 目录内唯一 .bvh | 指定动作文件名 |

- 目录里有 `.bvh` 文件即收编；`motion.json` 缺失或解析失败按默认值处理
- 应用注册表由目录扫描动态生成（`src/main/libs/bvhMotionService.ts`），目录增删约 1s 内热刷新，LLM 动作提示词列表随之更新（结果有缓存，不逐次查盘）

## 用户自定义动作

放入用户目录即可（无需动安装目录），应用监听变更自动刷新：

```
Windows: %APPDATA%/tianlai/bvh/<id>/{motion.bvh, motion.json?}
macOS:   ~/Library/Application Support/tianlai/bvh/<id>/...
Linux:   ~/.config/tianlai/bvh/<id>/...
```

用户动作经 IPC 文本下发到渲染进程加载，`source: 'user'`；删除目录即从列表与 LLM 动作列表移除。

## 数据来源

- **原始数据集**: Carnegie-Mellon Graphics Lab Motion Capture Database
- **BVH 转换**: Bruce Hahne (cgspeed.com)
- **授权许可**: CMU 对原始数据集使用无任何限制，Bruce 对 BVH 转换版本也未附加额外限制。可自由用于商业和非商业项目。
- **GitHub 仓库**: https://github.com/konyshevgmbh/cmu-mocap

## 文件清单

> 所有条目已按 CMU 官方索引（mocap.cs.cmu.edu）逐 take 核对修正（2026-09）。
> 下表「文件名」为 CMU 原始编号，现存放于对应 `<id>/motion.bvh`（id 与元数据见各目录 `motion.json`，迁移对照见 `scripts/migrate-bvh-layout.mjs`）。

### 舞蹈类 (Dance)

| 文件名 | 类型 | 说明 |
|--------|------|------|
| `05_02.bvh` | 芭蕾 | 旋转、阿拉贝斯克、大跳等芭蕾动作 |
| `05_03.bvh` | 芭蕾 | 侧展转身组合 |
| `05_04.bvh` | 芭蕾 | 侧展后弯组合 |
| `05_18.bvh` | 芭蕾 | 芭蕾长组合（15s） |
| `49_09.bvh` | 现代舞 | 高举侧展等舞蹈姿势 |
| `49_10.bvh` | 现代舞 | 侧展折叠等舞蹈姿势 |
| `55_01.bvh` | 旋转舞 | 连续旋转（dance-whirl） |
| `15_05.bvh` | 复古派对舞 | 超长组合（约 191s）：埃及舞、潜水、扭摆、卷心菜舞等 |
| `60_01.bvh` | Salsa 萨尔萨舞 | salsa 舞蹈片段 |
| `90_08.bvh` | 翻腾 | 侧空翻（side flip，非霹雳舞） |
| `90_09.bvh` | 翻腾 | 前手翻（forward hand flip，非 moonwalk） |
| `131_01.bvh` | Michael Jackson 风格 | MJ 风格走停步（一） |
| `131_02.bvh` | Michael Jackson 风格 | MJ 风格走停步（二） |

### 武术类 (Martial Arts)

| 文件名 | 类型 | 说明 |
|--------|------|------|
| `13_17.bvh` | 拳击/健身 | 拳击 + 开合跳 + 慢跑 |
| `14_01.bvh` | 拳击 | 拳击组合拳（约 47s） |
| `76_01.bvh` | 拳击/步法 | 后退中出拳（back-step punch） |
| `76_02.bvh` | 拳击/步法 | 假动作攻击（feint attack） |
| `86_01.bvh` | 综合格斗 | 跳跃、踢腿与出拳组合 |
| `135_01.bvh` | 空手道 | Bassai、Empi、前踢、格挡等空手道型（约 51s） |
| `135_02.bvh` | 空手道 | 燕飞型（Empi） |
| `135_06.bvh` | 空手道 | 平安初段（Heian Shodan，约 27s） |
| `144_01.bvh` | 女子格斗 | 连续侧手翻（cartwheel） |

### 站立小动作类 (Idle)

用于虚拟人 idle 状态的轮播（对标 VRoid Hub 的静默表现），按 CMU 官方索引（mocap.cs.cmu.edu）选取的**真实原地站立**片段。注意：受试者 141 的主题并非站立小动作（多为跑/跳/抛接），不适用。文件已包含在本资源包内；若缺失或损坏可用下载脚本补齐（已存在的有效文件自动跳过）：

```bash
node scripts/downloadIdleBvh.mjs
```

| 文件名 | 类型 | 说明 |
|--------|------|------|
| `139_01.bvh` | 环顾四周 | Looking Around（受试者 139） |
| `139_02.bvh` | 重心换脚 | Shifting Weight |
| `140_06.bvh` | 站立小动作 | Idle（受试者 140，约 2.6MB 长段） |
| `140_07.bvh` | 站立小动作 | Idle（受试者 140） |

### 基础动作类 (Locomotion)

| 文件名 | 类型 | 说明 |
|--------|------|------|
| `07_01.bvh` | 走路 | 标准步行 |
| `09_01.bvh` | 跑步 | 标准跑步 |
| `16_01.bvh` | 跳跃 | 垂直跳、前跳等高难度跳跃 |
| `35_01.bvh` | 走路 | 匀速步行（walk，非走跑组合） |
| `103_02.bvh` | 热身 | 关节活动度练习（range of motion，非 Lindy 舞） |
| `78_01.bvh` | 篮球运动 | 左侧急转身（tight turn） |
| `06_14.bvh` | 篮球运动 | 运球后投篮 |
| `64_01.bvh` | 高尔夫 | 挥杆动作 |
| `124_02.bvh` | 棒球 | 投球动作（pitch，非挥棒） |
| `91_04.bvh` | 风格走 | 日常散步走（casual） |
| `91_08.bvh` | 风格走 | 木乃伊走·8字 |
| `91_19.bvh` | 风格走 | 行军走（march） |
| `91_22.bvh` | 风格走 | 轻快走（quick casual walk） |
| `142_03.bvh` | 风格走 | 笨拙走（clumsy） |
| `142_05.bvh` | 风格走 | 沮丧走（depressed，约 56s） |
| `142_06.bvh` | 风格走 | 欢快走（elated） |
| `142_07.bvh` | 风格走 | 老人走（elderly，约 70s） |
| `142_10.bvh` | 风格走 | 张扬走（lavish） |
| `142_17.bvh` | 风格走 | 害怕走（scared） |
| `142_18.bvh` | 风格走 | 性感走（sexy） |
| `142_19.bvh` | 风格走 | 害羞走（shy） |
| `104_03.bvh` | 风格走 | 弗兰肯斯坦走（僵尸直臂走） |

### 备用文件（未接入注册表）

以下两个文件曾随包分发但未登记元数据，目录化迁移（2026-09）时已删除；需要时可从 git 历史或 CMU 仓库找回，按目录格式自行添加：

| 文件名 | 类型 | 说明 |
|--------|------|------|
| `94_01.bvh` | 印度舞 | 印度传统舞蹈 |
| `94_05.bvh` | 印度舞 | 印度舞长段（约 44s） |

### 已剔除的文件

| 文件名 | 原因 |
|--------|------|
| `13_05.bvh` | 实为「凳上坐立」动作（经根节点 Y 统计验证），原标注拳击错误 |
| `14_02.bvh` | 与 `14_01.bvh` 内容重复（同一受试者连续 take） |
| `61_01.bvh` / `61_02.bvh` | 与 `60_01/60_02` 萨尔萨重复（两个受试者的同类 take，保留各一） |
| `12_04.bvh` / `02_07.bvh` / `02_08.bvh` | 太极/剑术（动作精简，2026-09） |
| `60_02.bvh` / `17_10.bvh` / `144_02.bvh` / `93_02.bvh` | 各类"变体"片段（动作精简，保留主版本） |
| `91_03.bvh` | 走8字（动作精简，2026-09） |
| `139_03/04/26/27.bvh` | 环顾四周变体（动作精简，保留 `139_01`） |
| `141_13.bvh` / `141_20.bvh` | 伸展打哈欠/等待张望（动作精简，2026-09） |

## VRM 模型使用说明

### 1. 骨骼重定向 (Retargeting)

CMU BVH 使用标准的人体骨骼层级（Hips 为根节点），与 VRM 模型的骨骼结构基本一致。使用时需要注意：

- **坐标系**: CMU BVH 使用 Y-up 坐标系，与 VRM 一致
- **单位**: 线性单位为厘米 (centimeters)
- **旋转顺序**: Zrotation Xrotation Yrotation（欧拉角）
- **骨骼映射**: 需要将 BVH 的关节名称映射到 VRM 的骨骼名称

常见映射关系：
```
BVH Hips       -> VRM hips
BVH Spine      -> VRM spine
BVH Spine1     -> VRM chest
BVH Neck       -> VRM neck
BVH Head       -> VRM head
BVH LeftArm    -> VRM leftUpperArm
BVH LeftForeArm-> VRM leftLowerArm
BVH LeftHand   -> VRM leftHand
BVH LeftUpLeg  -> VRM leftUpperLeg
BVH LeftLeg    -> VRM leftLowerLeg
BVH LeftFoot   -> VRM leftFoot
```

### 2. 推荐工具

- **Blender**: 使用 `Retarget BVH` 插件或内置的 `BVH Importer`，再导出为 VRM 可用格式
- **Unity**: 使用 `UniVRM` + `Animation Rigging` 进行 BVH 重定向
- **Three.js / Babylon.js**: 使用 `bvh-loader` 库直接加载 BVH 并映射到 VRM 骨骼
- **MMD / VRoid**: 使用 `MikuMikuDance` 或 `VRM Posing Desktop` 导入 BVH

### 3. Python 快速预览

```python
import numpy as np

def parse_bvh(filepath):
    with open(filepath, 'r') as f:
        lines = f.readlines()
    
    # 解析层级结构
    hierarchy_end = lines.index('MOTION\n')
    motion_start = hierarchy_end + 3
    
    frames = int(lines[hierarchy_end + 1].split()[1])
    frame_time = float(lines[hierarchy_end + 2].split()[2])
    
    motion_data = []
    for i in range(motion_start, motion_start + frames):
        motion_data.append([float(x) for x in lines[i].strip().split()])
    
    return np.array(motion_data), frame_time, frames

# 使用示例
data, frame_time, frames = parse_bvh('05_02.bvh')
print(f'总帧数: {frames}, 帧时间: {frame_time}s, 总时长: {frames * frame_time:.2f}s')
```

## 扩展资源

如需更多动作数据，可访问以下免费数据集：

| 数据集 | 规模 | 特点 | 链接 |
|--------|------|------|------|
| CMU Mocap (完整) | 2500+ BVH | 144 个受试者，涵盖走路、舞蹈、运动、杂技 | https://github.com/konyshevgmbh/cmu-mocap |
| BONES-SEED | 142,220 动作 | 包含 11,006 个舞蹈 BVH，带自然语言描述 | https://huggingface.co/datasets/bones-studio/seed |
| G1 Moves | 60 片段 | 28 个舞蹈片段（街舞、Salsa、TikTok 等） | https://huggingface.co/datasets/experientialtech/g1-moves |
| HiPHI | 200M 帧 | 高精度光学动捕，55 关节 BVH | https://huggingface.co/datasets/noitomrobotics/HiPHI |
| MocapFlow | 大量 5 秒片段 | FBX/GLB/BVH 多格式，街舞、芭蕾等 | https://mocapflow.com |

## 文件信息

- **总文件数**: CMU 48 个动作目录（含 4 个站立小动作；另有 2 个未登记文件已删除，见上）；LaFAN1 `ss_*` 21 个动作目录已移除（见上）
- **总大小**: CMU 约 125 MB
- **格式**: BioVision Hierarchy (.bvh)，目录化布局（`<id>/motion.bvh`）
- **帧率**: 120 fps（原始采集），部分文件可能有不同帧率
- **骨骼数**: 约 25-31 个关节（含末端效应器）

## 注意事项

1. 所有文件均经过有效性验证（以 `HIERARCHY` 开头，大小 > 100 字节）
2. 建议在导入 VRM 前先用 Blender 等工具预览动画效果
3. 部分舞蹈/武术动作幅度较大，可能需要调整 VRM 模型的关节限制以避免穿模
4. 如需更多同类动作，可按文件名规律在 CMU 仓库中批量获取（格式：`data/{三位数编号}/{编号}_{片段号}.bvh`）
