# 下一句 · agy-tab

给 Windows 上的 Antigravity 桌面端加一条可编辑的下一句建议。用已登录的 `agy` 生成，不需要单独配置 API Key。**Tab 只补全，不会发送。** 这是独立的社区插件，依赖桌面端界面结构和本机 CDP，未获 Google 或 OpenAI 官方支持。

假设灰字是「那你先试一下吧~」。手打「那你」后只剩「先试一下吧~」，按 Tab 或点键帽即可补上。打出不同的话会隐藏建议，删空后恢复，不会为了恢复再请求一次。中文组词时让输入法优先处理 Tab。

![输入前缀后只补剩余部分](docs/demo.png)

[下载 Windows 插件 ZIP](https://github.com/yumejbk-cyber/agy-tab/releases/download/v0.6.0/agy-tab-0.6.0.zip) · [版本记录](https://github.com/yumejbk-cyber/agy-tab/releases)

下载后可直接用浏览器打开 [离线演示](demo.html)。页面使用同一份输入框交互代码和预设文案，不联网、不调用模型、不访问真实会话。截图为演示场景，统计页使用虚构数据。

<details>
<summary>查看深色设置和浅色统计</summary>

<img src="docs/dark.png" width="345" alt="深色预测设置"> <img src="docs/light.png" width="345" alt="浅色使用统计，数据为演示值">

</details>

## 提示词切换

按 **Alt + .** 或右键空输入框，在「预测提示词」中选一档。切换会清除待显示的旧建议。下一轮生效，也可以在空框按 **Alt + /** 立即重新预测（会使用账号额度）。

| 模式 | 发给模型的预测指令 |
|---|---|
| 原句版 | 直接使用基础提示词 |
| 调整版（默认） | 在同一底稿后加上两条规则，参考用户原话模仿语气，保留任务限制和授权范围 |

两档共用对话裁剪、JSON 格式、无工具运行环境和语气库设置。公开包的底稿为自编中文 `prompt.txt`。如果插件根目录已有自备的 `codex-5.3.txt`，两档都优先使用这份本机底稿，面板会显示来源。原句版指所选底稿的原文，不代表 OpenAI 当前在线提示词。公开包不附带第三方原文。

## 开始使用

已验证的环境为 Windows、Antigravity Desktop 2.43.1、agy 1.6.4、Node.js 24 和 Python 3.14。要求 Node.js 22.15+、Python 3.10+，以及可在终端直接使用的 `node`、`python` 和 `agy`。只用标准库。其他系统、其他版本和远程工作台未验证。

1. 确认桌面端已经启用本地调试连接。插件从 Antigravity 配置目录读取 `DevToolsActivePort`，只使用本机回环连接，不会自行重启程序或打开调试端口。未开启时，请先退出桌面端，再用启动参数 `--remote-debugging-port=0` 打开。只在可信设备使用，不要向网络开放调试端口。
2. 在普通终端运行 `agy` 完成登录。确认 `agy models` 能列出你在桌面端选择的模型。
3. 解压插件包或进入仓库根目录，检查源码和下方数据说明，再运行下面的命令。已经安装的同名插件请先看更新说明，避免覆盖自己的修改。

```powershell
agy plugin validate . --strict
agy plugin install .
agy plugin enable agy-tab
```

也可以将包含 `plugin.json` 的文件夹作为 `~/.gemini/config/plugins/agy-tab` 安装，必须保留隐藏目录 `worker/.agents/agents/`。启动入口使用不提供任何工具的 MCP 进程。当工作台已有本地调试连接时，在插件目录执行 `node host.js` 可前台启动，或使用 `start.ps1` 隐藏启动。

## 交互

| 操作 | 行为 |
| --- | --- |
| 回复结束 | 在当前空输入框显示预测，旧会话不会批量追补 |
| Tab 或点击键帽 | 仅填入建议剩余部分，可继续编辑 |
| Esc | 丢弃本轮建议 |
| Alt + / | 空输入框重新请求预测，消耗模型额度 |
| Alt + . 或右键空输入框 | 打开设置和使用统计 |
| Shift + 右键 | 让宿主处理原菜单 |

默认开启自动预测和前缀续写，模型与思考强度跟随会话。可选仅手动、暂停、同模型低强度或固定 Sonnet 5.5 低。请求不可用时不会擅自换模型。一次只执行一条，繁忙时排队保留最新一条，已提交的请求即使不再展示也可能计费。识别到额度或速率限制时暂停该模型的自动请求一小时，手动可重试。空闲十分钟释放预测进程。

默认只处理页面中第一个可见的主会话输入框。不同窗口共享本地设置和串行队列。多分屏、富文本附件、中间插入和非纯文本前缀不保证支持。请勿同时启用多个接管 Tab 的预测插件。

## 模型、数据和隐私

- 独立 ACP 会话会消耗当前账号对应的模型额度。每次抽取当前会话最多 20 条已渲染的消息节点，过滤代码块、表格等内容。最近最多 6 条合计 1800 字符，另取最多 4 条较早的用户短句作为表达参考。截断有可能遗漏重要信息，请在发送前检查建议。
- **跨会话语气库默认关闭。** 开启后，仅在检测到手动输入并确认消息出现在对话中时，尝试收录 2 至 48 字的中文短句。跳过粘贴、Tab 采纳及其改写等，最多保存 60 条。按对话场景和新近程度选取最多 3 条随预测发给所选模型。过滤器无法识别所有敏感信息。关闭后停止收集和使用已存样本，清空需要单独确认。
- 本地目录 `~/.gemini/antigravity/plugin_data/agy-tab/` 中的 `preferences.json` 保存设置、统计和开启后收录的明文样本。`status.json` 记录运行状态和最近用量。不要把这些文件上传。插件不保存全量聊天记录，agy CLI 自身可能保存独立会话。处理敏感内容前请暂停预测并关闭语气库。
- 统计按模型和强度分组。采纳率为确认发送的采纳次数除以展示次数，未发送的草稿不计入分子。同一建议恢复展示不重复计次。修改后仍保留至少一半补全字符且顺序一致时估算为修改采纳，极短补全需要至少保留原有的 1 至 2 字。省字数不计自己输入的前缀。等待时间从发起后端请求到返回，包含冷启动，不含排队。受界面识别影响，统计只作参考。

## 更新、停用与排查

更新前在原插件目录运行 `node host.js --stop`，等待状态变为已停止，备份原目录，再安装新包并执行 `start.ps1`。停止标记会保留，手动启动可解除。彻底停用时再执行 `agy plugin disable agy-tab`。卸载前可在面板里分别清空样本和统计。卸载插件不会清除 CLI 会话。

状态长期停在「等待 Antigravity」时检查本地调试连接。「已挂载」只代表找到输入框。用一段无敏感内容的完整对话在空输入框按 Alt + / 测试，查看是否出现提示。遇到问题先检查当前模型、权限、额度与桌面端版本。详见 [测试清单](TESTING.md)。

## 从源码打包

仓库根目录运行 `python -B package_plugin.py`，输出在 `dist/`。脚本只打包清单中的文件，包含隐藏 Agent 定义、示例与测试。发布前对 ZIP 执行 `agy plugin validate <文件路径> --strict` 并核对 SHA-256。若本机存在自备的 `codex-5.3.txt`，它会优先于 `prompt.txt` 加载，打包工具会忽略此本地覆盖文件。

## 实现与来源

`runtime.js` 负责工作台内的输入事件、灰字和设置面板。`host.js` 负责发现工作台、排队与后端生命周期。`local.js` 管理本地样本和统计。`predictor.py` 通过 ACP 运行独立精简 Agent。发布版的中文预测指令在 `prompt.txt`，增补规则在 `adjustments.txt`，无工具限制在 `worker/.agents/agents/tab-predict.md`。

交互灵感来自 [Codex Composer predictions](https://help.openai.com/en/articles/20001601-composer-predictions) 和 [B 站视频演示](https://www.bilibili.com/video/BV1YrSHztE3w/)。相关机制见 [Antigravity 自定义 Agent 文档](https://antigravity.google/docs/subagents/) 和 [ACP 文档](https://antigravity.google/docs/ide/extensions/acp/)。
