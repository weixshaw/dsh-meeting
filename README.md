# dsh-meeting

面向 DeepSeek Harness 的本地会议记录插件（仅 macOS）。它采集麦克风与电脑音频，在浮窗中显示实时字幕和多语翻译，保存分轨转写与说话人标签，并生成可跳回原文的会议纪要。语音识别与说话人分离默认在本机运行（识别可改接到 OpenAI 兼容的转写服务），翻译和纪要使用 DSH 已配置的模型。

[English](README.en.md) | 中文 | [日本語](README.ja.md)

![浮窗字幕：日语原文 + 中文、英文译文](docs/overlay-multilang.png)

## 功能

| 能力 | 说明 |
|---|---|
| 录音 | 麦克风与电脑输出分别保存为 16 kHz 单声道 WAV，共用采集时间轴；系统声音不可用时本场只录麦克风 |
| 实时字幕 | 本地语音活动检测与语音识别，支持中、日、英、粤、韩语；独立浮窗显示最近几句 |
| 外部识别引擎 | 可把实时字幕、精切与精修的识别改接到本机任意 OpenAI 兼容转写服务（如 omlx、LM Studio、vLLM 上的 Qwen3-ASR），只需在 `settings.json` 设置 `asrEngine`、`asrBaseUrl`、`asrModel`；分段仍用本地 Silero VAD，其余功能不变 |
| AI校正（实验） | 默认关闭。原始转写先显示，再由所选模型按会议提示词异步校正，删除与新增内容以红绿 diff 显示；原文保留，翻译开启时校正与翻译合并为一次调用；纪要同时参考原文与校正文本并按语境核实 |
| 翻译 | 每条字幕可翻译为多种语言，按语言标注；支持设置模型、思考档位和上文参考 |
| 重新翻译 | 对整场会议重新翻译，可更换模型和思考档位，适用于补语言或提高质量 |
| 说话人分离 | pyannote community-1 对每轨整场音频做帧级分离，再对齐字幕；标签、改名和合并均按轨独立 |
| 本地声纹 | 仅通过「记住此声音」手动为本机已命名发言人建档；可开启会中自动匹配已知声纹，匹配到的浮窗字幕前显示 `[姓名]` 标签；区分说话人后可用独立的“匹配声纹”按钮匹配已保存的声纹；声纹不上传 |
| 逐句回放与搜索 | 点击句首播放对应录音；关键词搜索并在命中之间跳转 |
| 精修 | 可选的会后二遍识别：把每条字幕的音频连同精修提示词和上一句再次交给识别引擎，结果作为精修文本与原文并存；需要 `asrEngine: 'openai-http'`，分轨会议逐轨处理 |
| 精切 | 按整场录音重新分段并识别，写入原会议的 `recut/`；原版保留，翻译、纪要、发言人与精修各自独立，原版 AI 校正的文字修正按对齐迁移到精切版对应字幕 |
| 纪要 | 生成会议简述、摘要、决策、行动项和待确认问题；原文引用与时间锚点可跳回转写 |
| 核实 | 程序检查片段、原文引用和时间，独立模型判断引用是否支持结论；未核实条目留在原位并附批注，仍可点击回听，记录写入 `minutes.audit.json` |
| 会议库 | 按时间查看历史会议，按关键词、项目、标签和日期检索（搜索覆盖字幕原文、精修、AI 校正、译文、纪要全文与元数据）；每场会议可编辑标题、项目、标签、备注，支持原版/精切版切换、批量删除与导出 Markdown / JSON / SRT / 纯文本；名字簿记住已用过的发言人姓名 |
| 界面 | 跟随 DSH 语言，提供中文、English、日本語 |

## 安装

需要 macOS 上的 DSH 桌面端与可用的识别模型（本地模型或 OpenAI 兼容转写服务）。

### 安装插件

```sh
dsh plugin --profile web add dsh-meeting-plugin
```

从源码目录安装时，在 DSH 的 **插件 → 添加插件** 中选择项目目录，并确保依赖已安装；开发环境的设置见[开发说明](docs/DEVELOPMENT.md)。

### 下载模型

打开左侧栏 **会议 → ⚙ 设置 → 本地模型**，选择所需组件下载：

| 组件 | 体积 | 说明 |
|---|---|---|
| 语音识别（SenseVoice + Silero VAD） | 约 232 MB | 必需；识别引擎选 OpenAI 兼容服务时只下载约 2 MB 的 Silero VAD |
| 说话人分离（pyannote community-1 + ONNX Runtime） | 约 34 MB（与精切共用运行库） | 可选，仅 Apple Silicon |
| 精切（pyannote segmentation + ONNX Runtime） | 约 116 MB | 可选，仅 Apple Silicon |

### macOS

- 仅支持 macOS。macOS 12 及以上可录制麦克风会议并显示浮窗；采集电脑声音需要 macOS 14.2 及以上（Core Audio 进程 tap）。精切与说话人分离仅支持 Apple Silicon；实时字幕、翻译和纪要在 Intel Mac 上同样可用。
- 新装默认开启「远程会议」：电脑输出保存为独立的远程轨，与麦克风分别识别、分别区分说话人；可在设置 → 音频中关闭。电脑上的通知、音乐等非会议声音也会进入该轨，建议戴耳机。
- 使用 `sidecar/macos/` 下的 AppKit 浮窗 `MeetingOverlay.app` 与 Core Audio 助手 `SystemAudio.app`；助手通过 LaunchServices 以自己的身份启动并申请权限。
- 首次录制远程轨时，macOS 会请求 `DSH Meeting System Audio` 的录制权限，授权位置为系统设置 → 隐私与安全性 → 屏幕与系统录音（macOS 14 为「音频录制」）。权限被拒绝或助手尚未就绪时，本场只录麦克风，设置中会显示原因和重试入口。
- 侧车为 ad-hoc 签名（未配置 Developer ID）。升级后可能需要重新授予麦克风或系统音频权限。若系统阻止打开，可在系统设置 → 隐私与安全性中允许，或对相应 `.app` 执行 `xattr -dr com.apple.quarantine <路径>`。签名与公证配置见[发布说明](docs/RELEASING.md)。

## 快速开始

1. 点击左侧栏 **会议 → 开始新会议**，首次使用时授予麦克风权限；开启远程会议时还会请求系统音频录制权限。
2. 在 **设置 → 翻译目标** 中勾选需要的语言；录制中新增的目标语言只作用于之后的内容。
3. 说话时浮窗显示字幕；点击 **停止** 后，按设置运行自动精修和自动纪要。精修是识别引擎的二遍识别，需要 `asrEngine: 'openai-http'`；修正纪要或翻译可在转写、纪要页签中手动触发。
4. 需要区分说话人时点击 **区分说话人**；点击发言人标签可以改名、拆分或合并同轨发言人。
5. 在转写页搜索、逐句回放或使用 **精修 / 生成精切**；历史会议从 **会议库** 页签打开，可按关键词、项目、标签和日期检索，编辑标题、项目、标签、备注，并导出 Markdown / JSON / SRT / 纯文本。

详细操作见[使用说明](docs/USAGE.md)，中文功能与限制说明见 [DETAIL.md](docs/DETAIL.md)。

## 设置与数据

设置保存在用户数据目录的 `settings.json`，键、默认值与作用见[设置参考](docs/SETTINGS.md)。完整默认值也由 [contracts.js](lib/contracts.js) 定义。

想用自己部署的语音模型时，把 `asrEngine` 设为 `openai-http`，`asrBaseUrl` 指向服务的根地址（例如 `http://127.0.0.1:8000`），`asrModel` 填模型名或留空由 `/v1/models` 自动发现。服务需提供 OpenAI 风格的 `POST /v1/audio/transcriptions`。此模式下「语音识别（必需）」只下载 2 MB 的 VAD 分段模型，精修与实时字幕走同一台服务器；设置页的「测试连接」会列出服务提供的模型以及将会选用哪一个。

会议库的标题、项目、标签和备注保存在各会议目录的 `meeting.json`。历史会议、设置、名字簿、模型缓存和日志存放在 DSH home 下的独立数据目录，不随插件升级被替换。会议目录结构、设置迁移和旧版数据迁移见[数据格式](docs/DATA_FORMATS.md)。可通过 `DSH_MEETING_DATA`、`DSH_MEETING_CACHE`、`DSH_MEETING_STATE` 调整根目录。

## 注意事项

- 会议纪要是对转写内容的辅助整理。核实记录只说明引用与当次转写快照一致，不代表事实已经得到独立确认；重要决定、负责人和期限应回看原文。
- 「麦克风发言人」与「远程端发言人」是采集轨上的声纹聚类，不是会议平台中的参会者身份。外放、回声、通知和音乐可能进入相应轨道，建议使用耳机。声纹档案为可选项，仅保存在本地插件数据目录，不会上传。
- 精切版是重新识别后的转写，文字可能与实时原文不同。再次精切会覆盖当前精切版，删除原会议也会删除其精切版。
- 精修是二遍识别得到的另一种读法，需要把识别引擎设为 OpenAI 兼容服务；精修文本与原文并存，是原文的变体而非事实来源，纪要引用与回听仍以原文为准。
- 录音前请确认在场人员知情。

更多限制与常见问题见[使用说明](docs/USAGE.md)和[故障排查](docs/TROUBLESHOOTING.md)。

## 开发

需要 Node 24 与 pnpm 11（macOS）：

```sh
pnpm install --frozen-lockfile
pnpm build:client   # 从 src/client.js 与 src/client/* 生成根目录 client.js
pnpm check          # ESLint、格式检查和无模型测试
pnpm test:offline   # 仅无模型测试
```

模块边界、测试方式与发布流程见 [CONTRIBUTING.md](CONTRIBUTING.md)、[架构说明](docs/ARCHITECTURE.md)、[开发与测试](docs/DEVELOPMENT.md) 和[发布说明](docs/RELEASING.md)。根目录 `client.js` 为生成产物，不应直接编辑。

## 许可

MIT。随项目下载的模型与运行库遵循各自许可：SenseVoice、Silero VAD、pyannote community-1、WeSpeaker、ONNX Runtime；详见[第三方说明](docs/THIRD_PARTY.md)。
