# 帧序 FrameStep Studio

把一段录屏，变成一条可以被程序执行的流程。

帧序是给自动化脚本作者用的标注工具：从视频里抽帧，在画面上框出要点的东西、要等的画面、要判断的状态，标好动作和判定条件，最后导出成 zip。执行端读 zip 里的 `feature.json` 就能跑，不用再手写坐标。

## 它解决什么

手写坐标的流程有三难：坐标靠试、状态靠猜、改一次全崩。帧序把这三件事变成可看可改的图：

- **抽帧** — 拖进度条、按秒跳，看中的一帧存成步骤；也可以直接导图片，按导入顺序排。
- **框选** — 在帧上拖出矩形，一个框一个角色：动作框（点/长按/滑动/输入）、状态框（要它出现或消失）、识别框（只做模板）、判定框（给别的框当条件）。
- **关联** — 同一步的多张图可以关联成变体（不同分辨率、不同皮肤）；框之间可以设条件触发（几条判定满足就补一个动作，或者只判定不动）。
- **容错** — 每个步骤都能设「上一步没触发怎么办」：等一会再看、重做上一步、跳过、停下，配等待时长和重试次数。
- **导出** — 一条命令产出一个 zip：模板图统一命名、坐标换算到基准分辨率、附一份人话版 README。

## 用起来

1. 新建功能，起名（导出时自动转拼音做文件名）。
2. 从视频抽帧，或导入图片。
3. 在每一帧上框选，标角色和动作。
4. 导出 zip，交给执行端。

导出的目录长这样：

```
qidong_01/
  feature.json          每一步、每个框的完整描述
  qidong_01_01.png      第 1 步的画面
  qidong_01_01_1.png    第 1 步第 1 个框的模板
  README.txt            字段说明
```

## 关键约定

- **基准分辨率**：每个功能设一个基准（如 1080×2400），所有框坐标导出时换算到这个尺寸；帧本身分辨率不同也没关系，换到别的机器上仍然有效。
- **坐标统一归一化**：`feature.json` 里同时给 `norm`（0~1）和 `px`（基准分辨率下的像素），执行端用哪个都行。
- **变体**：同一流程位置的多张图放一个 `variants` 数组，执行端命中任意一张就算这一步成立。

## 开发

```bash
npm install
npm start                         # 本地跑
npx electron-builder --win portable --x64   # 打包单文件 exe
```

技术栈：Electron 33 + 原生 DOM 画布，没有框架依赖。渲染逻辑在 `renderer/`，文件与网络在 `main.js`。

## 导出结构（给写脚本的人看）

每个功能导出一份 `function.json`，关键字段：

| 字段 | 含义 |
| --- | --- |
| `baseWidth` / `baseHeight` | 基准分辨率，所有 `px` 都按这个算，脚本侧不用再换算 |
| `steps[]` | 流程位置，`order` 是执行顺序；带变体的位置在 `variants[]` 里列全部图 |
| `steps[].group` | 该步骤归属的功能内分组 id，没分组是 `null` |
| `steps[].boxes[].trigger` | 单个框的条件联动（`when` / `then.actions` / `then.outcome`） |
| `groups[]` | 功能内分组：`{id, name, steps:[order...]}`，纯组织用 |
| `judge` | 功能级判定 |

`judge` 结构：

```json
{
  "enabled": true,
  "timing": "BEFORE | AFTER | BOTH",
  "logic": "ALL | ANY | NOR | MIN",
  "minCount": 1,
  "timeoutMs": 3000,
  "onFail": "ABORT | RETRY_FEATURE | SKIP_FEATURE",
  "retries": 1,
  "conditions": [
    { "kind": "STEP_OK", "step": 2 },
    { "kind": "BOX_STATE", "step": 3, "box": 1, "state": "VISIBLE" },
    { "kind": "GROUP_OK", "group": "g1" },
    { "kind": "FEATURE_DONE", "featureId": "f_xxx", "featureName": "登录" }
  ]
}
```

- `timing`：`BEFORE` 跑之前判（前置检查，比如"现在是不是在主界面"），`AFTER` 跑完判结果，`BOTH` 前后都判。
- `logic`：`ALL` 全部满足、`ANY` 任一满足、`NOR` 全都不满足、`MIN` 至少 `minCount` 条满足。
- `onFail`：`ABORT` 停下算失败、`RETRY_FEATURE` 整条重跑（最多 `retries` 次）、`SKIP_FEATURE` 跳过换下一条。
- 条件里的 `step` / `box` 都是**序号**（从 1 开始，对应导出目录里的帧文件顺序），`group` 是 `groups[].id`。

判定和每个框自己的 `wait.timeoutMs`、变体组的 `policy` 是三层不同的东西：框的超时管"这个框等多久"，`policy` 管"这组图都没认出来怎么办"，`judge` 管"整条功能算不算过"。

## 签名（去 SmartScreen 提示）

Windows 看到没签名的 exe 会提示「未知发布者」。真要让这个提示消失，只有一条路：**买一张 CA 签发的代码签名证书（OV 或 EV）**，用它签 exe。自签名证书不行——系统只认受信任的 CA。

拿到证书（`.pfx`）之后两种签法：

```powershell
# Windows 本机签（推荐，需要 Windows SDK 里的 signtool）
powershell -ExecutionPolicy Bypass -File scripts\sign-windows.ps1 `
  -Exe "release\帧序-1.5.4-win64.exe" -Pfx "D:\cert\mycert.pfx" -Password "证书密码"
```

```bash
# Linux 上交叉签
sudo apt install osslsigncode
./scripts/sign-linux.sh release/帧序-1.5.4-win64.exe cert.pfx 证书密码
```

也可以让 electron-builder 在构建时就签：设好 `CSC_LINK`（pfx 的路径或 base64）和 `CSC_KEY_PASSWORD`，然后 `npm run build:win:signed`。

补充两点：

- 从程序内更新下载的 exe 不会被系统打上「来自网络」标记，启动时通常不会弹；手动从浏览器下的才会弹，右键 → 属性 → 勾「解除锁定」即可。
- 签完名第一次发布仍然可能被 SmartScreen 拦一次，等下载量起来、信誉积累之后就没了。

## 更新

程序内置更新检查：启动时和点「检查更新」时读 GitHub Release，只认 PC 的 exe 资产。发现新版会下载到当前目录并直接启动。

## 许可

MIT
