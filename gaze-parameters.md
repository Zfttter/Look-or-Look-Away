# 虚拟人注视操纵：三状态参数存档

- 存档日期：2026-12-06
- 实现文件：实验流程使用 `js/listener.js`（参数为冻结常量）；`index.html` 是三姿态调参台（参数相同，但可用滑块临时改动）
- 状态：Stage 2 定稿（直视 / 低垂 / 闭眼）

参数分两类：

- **【设】**：本项目设定，写在 `index.html` 中。
- **【库】**：TalkingHead 1.8.2 的内置默认值，本项目未改动，直接从源码读出。

---

## 0. 运行环境（复现所需）

| 项 | 值 |
|---|---|
| TalkingHead | 1.8.2（CDN 已钉死版本：`cdn.jsdelivr.net/gh/met4citizen/TalkingHead@1.8.2/modules/talkinghead.mjs`） |
| TalkingHead 模块 SHA-256 | `2580bfb965f432e3c6eed0115417d5a2814f4ad0689e031a0977122b42817f6b` |
| three.js | 0.186.1（CDN 已钉死版本） |
| Avatar 模型 | `avatars/brunette.glb`（TalkingHead 仓库自带示例，女性，`body: 'F'`） |
| Avatar SHA-256 | `8864c504b5c11daa2f0037afffdc0815bb0fa2e6062e37a584746116a3c2f538` |
| 镜头 | `cameraView: 'upper'`（上半身） |
| TTS | 未使用（虚拟人不说话） |

---

## 1. 三状态共用基线（RAPPORT baseline）

### 1.1 构造函数参数【设】

| 参数 | 值 | 含义 |
|---|---|---|
| `avatarIdleEyeContact` | **0.90** | 每轮注视以看镜头结束的概率；0.10 的轮次视线移开（只动眼睛） |
| `avatarIdleHeadMove` | **0** | 库的主动转头动作（转向镜头、跟随视线转头）完全关闭，三状态都不出现 |
| `modelMovementFactor` | 0.13 | 限制全身姿势变化幅度；姿势已锁定，实际基本不起作用 |
| `avatarSpeakingEyeContact` | 0.80 | 她说出问题时（三组都在直视状态下说），每轮注视以看镜头结束的概率 |
| `avatarSpeakingHeadMove` | **0**（原 0.20，2026-12-07 改） | 说话时也不出现库的主动转头。原因：转头动画一次持续 4–8 s、头部俯仰 ±0.2 rad；若在问题 C 说完前触发，会延续到操纵开始后，三组之间随机不一致 |
| `lipsyncLang` / `lipsyncModules` | `'en'` / `['en']` | 英文口型规则（库默认是芬兰语） |

**注意：** 这些参数必须传给构造函数。传给 `showAvatar()` 时，头部转动相关的值不会生效（库在构造时就把它们写死进动画模板了）。

### 1.2 情绪与姿势【设】

- **情绪**：自定义 `quiet`，复制自内置 `neutral`，只改两处：
  1. 全身姿势只用 `straight`（对称、手臂自然下垂）。原来随机出现的 `side`（重心偏一侧）、`hip`（叉腰）已禁用。`straight` 每 5–30 s 重新应用一次，所以实际上姿势不变。
  2. 头部左右微动 `bodyRotateY` 从 ±0.30 rad 收窄为 **±0.09 rad（约 ±5°）**。

### 1.3 共用的空闲动作【库】

随机范围的写法：`[a, b]` 表示取 5 个均匀随机数的平均，映射到 a–b，近似钟形、偏向中间。带第三、四个数时：第三个数（大于 1）使取值偏向 a 端；第四个数是取平均的个数，为 2 时分布是三角形。

| 动作 | 参数 |
|---|---|
| 呼吸 | `chestInhale` 0.5；吸气 1.2 s → 停 0.5 s → 呼气 1.0 s，循环 |
| 嘴部小动作 | 每 1–5 s：`mouthRollLower/Upper`、`mouthStretchLeft/Right`、`mouthPucker` 各 0–0.3 |
| 眉眼小动作 | 每 0.1–5 s：`browInnerUp`、`browOuterUpLeft/Right` 各 0–0.3；`eyeSquintLeft/Right` 0–0.3（闭眼状态下改为锁定，见 §3） |
| 表情基线漂移 | 每帧随机挑 1 个 morph（嘴 / 鼻 / 眉 / 脸颊，共 20 个），基线在 0–0.2 间漂移 |

### 1.4 说话（问题语音）【设/库】

- 方法：`speakAudio(音频, 词时间)`，选项 `isRaw: true`。这样会跳过库在说话时附带的动作：手势（`speakWithHands`）、看镜头（`lookAtCamera`）、句末 300 ms 停顿。
- 说话期间库自动做的【库】：
  - 口型（由词时间推出 viseme）
  - 头部换用 `head` 动画的 speaking 版本：俯仰 −0.05 ~ 0.15、左右 ±0.10、侧倾 ±0.10 rad，每 0–1 s 换目标。说话时库把幅度缩为 1/4
  - 随音量的轻微点头
- 三组的问题都在直视状态下说出，所以说话期间的行为三组相同。
- C 的姿态时间线（2026-12-07 起）：
  1. C 说完的瞬间开始 1500 ms 转变，同时开始录音。
  2. 被试点 "Send" 的瞬间转回直视（1500 ms，三组相同；直视组不变化但同样等待）。
  3. 转回完成后才进入 D。
- 因此处于 C 姿态的时长只由被试回答 C 的时长决定。每次会话记录：
  - `postureHeldMs`：转变完成到转回开始
  - `postureExposureMs`：转变开始到转回开始
- 被试在 C 中点 "Re-record" 不会重新触发转变，姿态保持不变。

---

## 2. 状态间转变【设】

| 项 | 值 |
|---|---|
| 时长 `TRANSITION_MS` | **1500 ms**，三种转变共用 |
| 缓动曲线 | easeInOutQuad |
| 方法 | 每帧写 `mtAvatar[通道].realtime`，精确插值到终点；到达后用 `setFixedValue` 锁定。离开某状态时，把该状态占用的通道插值回释放值，再交还给库的空闲系统 |
| 释放值 | `headRotateX` 0；`eyesLookDown` 0.1（情绪基线）；`eyesLookUp`、`eyeLookIn/Out` 左右眼、`eyeBlinkLeft/Right`、`eyeSquintLeft/Right` 均为 0 |

锁定后，库的任何空闲动画都覆盖不了锁定值，状态不会自动弹回。

---

## 3. 各状态终点参数

### 3.1 直视（Direct Gaze）

- **锁定通道**：无。完全由库的空闲系统驱动，使用 §1 的基线。

| 项 | 来源 | 参数 |
|---|---|---|
| 看镜头的轮次 | 【库】概率 0.90 | 开始前等 0.2–5 s，然后三段：0.2 s → 2–5 s → 3–10 s（三角分布） |
| 视线移开的轮次 | 【库】概率 0.10 | 开始前等 0.2–5 s，然后两段：0.2 s → 2–5 s；眼球水平 `eyesRotateY` ±0.6、垂直 `eyesRotateX` −0.2 ~ +0.6（偏下）。头不跟随 |
| 头部微动 | 【设/库】 | 每 0.2–5 s 换一个随机目标：俯仰 `bodyRotateX` −0.04 ~ +0.10，左右 `bodyRotateY` **±0.09**（设），侧倾 `bodyRotateZ` ±0.08 rad |
| 眨眼 | 【库】 | 85%：每 1–8 s 眨一次（闭合 50 ms → 保持 100–300 ms → 睁开 100 ms）；15%：每 1–4 s 连续眨两次，中间间隔 10–400 ms |
| 不看镜头时的视线基线 | 【库】 | `eyesLookDown` 0.1 |

### 3.2 低垂（Downcast）【设】

| 锁定通道 | 值 |
|---|---|
| `headRotateX`（头部俯仰，正值为低头） | **0.25 rad（约 14°）** |
| `eyesLookDown` | **0.35** |
| `eyesLookUp` | 0 |
| `eyeLookInLeft`、`eyeLookOutLeft`、`eyeLookInRight`、`eyeLookOutRight` | 0（水平视线锁在中央，不左右扫视） |

- **未锁定、与直视相同**：头部微动（同 §3.1）、眨眼、呼吸、嘴部和眉眼小动作。
- **自然附带**【库】：视线向下时上眼睑会跟着略微下垂。眨眼的最小值 = (`eyesLookDown` + `browDown`) / 2，约 0.18。

### 3.3 闭眼（Eyes-Closed）【设】

| 锁定通道 | 值 |
|---|---|
| `eyeBlinkLeft/Right` | **1.00** |
| `eyeSquintLeft/Right`（下眼睑上推，用来封住缝） | **0.45** |
| `eyesLookDown`、`eyesLookUp`、`eyeLookIn/Out` 左右眼 | 0（眼球锁在正中） |
| `headRotateX` | 不锁定，保持 0（头部水平） |

- **头部微动**：替换为极小幅度的漂移。进入闭眼的 1500 ms 转变内，头部先平稳回正：
  - 开始前等 0–0.5 s，每 3–6 s 换一个随机目标
  - 俯仰 `bodyRotateX` 0 ~ 0.015、左右 `bodyRotateY` ±0.01、侧倾 `bodyRotateZ` ±0.005 rad（`CLOSED_HEAD_MOTION` = 1.0）
- **不眨眼**：眼睑已锁定。
- **保留**：呼吸、嘴部小动作、眉部小动作（眯眼除外，已锁定）。
- **为什么要 `eyeSquint` 0.45**：在这个模型上，`eyeBlink` 1.0 时眼睑已经合上，但合缝处的眼睑面略低于眼球表面，眼球会透出来，看起来像一条缝。按正面投影测量，露出的眼球面积：`eyeSquint` 0 时约 10%，0.30 时约 3%，0.45 时约 1%，0.50 时约 0.4%。模型自带的 `eyesClosed` morph 与 `eyeBlinkLeft + eyeBlinkRight` 形状完全相同，用它也不能改善。

---

## 4. 有意保留的不对称（论文中需说明）

1. **闭眼的头部微动远小于直视和低垂**：左右 ±0.01 rad，另外两个状态是 ±0.09 rad。理由：闭眼时如果保持同样幅度，看起来会像"假装闭眼 / 摇头晃脑"。
2. **眼部行为本身就是操纵的一部分**：
   - 直视：眨眼；90% 的轮次看镜头、10% 移开视线；眯眼随机变化。
   - 低垂：眨眼；视线锁定在下方中央；眯眼随机变化。
   - 闭眼：不眨眼；眼球居中；眯眼锁定在 0.45。

---

## 5. 实验前核验方法

页面右上角有 **Export live params** 按钮，导出的 JSON 是直接从库的运行时对象里读出的值，不是代码里的常量。这样做是为了防止再出现"代码写了、库却没用"的情况。请在每个状态**转变完成后**各导出一次，逐项核对：

| JSON 字段 | 应为 |
|---|---|
| `library.talkinghead` | 含 `@1.8.2` |
| `effective.idleEyeContactProbability` | 0.9 |
| `effective.idleHeadMoveInEyeTemplates` | `[0, 0]` |
| `showAvatarOverrides` | `{}` |
| `effective.mood` / `effective.pose` | `"quiet"` / `"straight"` |
| `effective.moodAnims.head.idle.vs.bodyRotateY` | `[[-0.09, 0.09]]` |
| `transition.durationMs` | 1500 |
| `current.headTurnAnimsQueued` | 0 |
| `current.heldChannels`：直视 | `{}` |
| `current.heldChannels`：低垂 | `headRotateX` 0.25、`eyesLookDown` 0.35，其余眼球通道为 0 |
| `current.heldChannels`：闭眼 | `eyeBlink*` 1、`eyeSquint*` 0.45，眼球通道为 0 |
| `current.queuedHeadAnim`：闭眼 | 即上面 §3.3 的极小幅度模板 |

**正式实验前需处理：** 页面上的滑块仍可改动转变时长和各状态终点值（改后在下一次转变时生效）。Stage 3 封装实验版本时，会把这些值固定成常量并移除滑块。
