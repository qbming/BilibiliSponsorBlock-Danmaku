<p align="center">
  <img src="public/icons/IconSponsorBlocker128px.png" width="72" height="72" alt="小电视空降助手图标">
</p>

<h1 align="center">小电视空降助手 · 弹幕版</h1>

<p align="center">从 B 站弹幕找空降线索，在进度条查看区间，也可以开启自动同意。</p>

<p align="center">
  <a href="../../releases/latest"><strong>下载最新版</strong></a> ·
  <a href="#下载安装">安装步骤</a> ·
  <a href="#源码构建">源码构建</a>
</p>

> **Vibe Coding · AI 辅助开发**  
> 这是基于 [BilibiliSponsorBlock](https://github.com/hanydd/BilibiliSponsorBlock) 的改版。通过 Vibe Coding 迭代了暗号识别、播放前确认和本地规则界面。

![弹幕识别界面示意。五条原弹幕指向 4 分 48 秒，面板建议跳过 2 分 38 秒至 4 分 48 秒，并提供时间输入框与完整播放选项。](docs/images/danmaku-review.png)

## 下载安装

![下载安装流程。从 GitHub Release 的 Assets 下载 Chromium ZIP，解压后在浏览器开发者模式下加载包含 manifest.json 的文件夹。](docs/images/github-install.png)

1. 打开本仓库的 [Releases](../../releases)，进入最新版。展开 **Assets（发布附件）**，下载 **`BilibiliSponsorBlock-Danmaku-Chromium.zip`**。GitHub 自动提供的 **Source code (zip)** 适合查看和构建源码。
2. 解压 ZIP。在桌面浏览器地址栏输入右侧地址。

   | 浏览器 | 扩展管理地址 |
   | --- | --- |
   | Chrome 111 或更新版本 | `chrome://extensions/` |
   | 当前版 Microsoft Edge | `edge://extensions/` |

3. 打开「开发者模式」，点击「加载已解压的扩展程序」，选中**直接包含 `manifest.json`** 的文件夹。
4. 打开或刷新 B 站视频，在播放器下方的控制栏找「弹幕空降」。如果也启用了原版，可以暂停原版，避免两个扩展同时改变播放进度。

[Chrome 安装说明](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) · [Microsoft Edge 安装说明](https://learn.microsoft.com/microsoft-edge/extensions/getting-started/extension-sideloading)

## 播放前确认与本地规则

- **看进度条**。黄色斜纹表示待确认，蓝色表示已同意等待跳过，绿色表示本次已经跳过。取消或撤销后，标记会更新。
- **在播放器内设置**。点播放控制栏的「弹幕空降」，从右侧面板进入「设置」。右侧空间不足时，面板移到播放器下方。设置和扩展弹窗都可以打开「自动同意跳过」，默认采用手动确认。自动跳过后，视频标题旁会短暂显示半透明提示，可以点「撤销」。想完整看当前视频时，可在「跳过建议」点「取消本次跳过」。
- **查看依据**。打开候选区间旁的「弹幕依据」，可以查看弹幕原文和出现时间。上图中，`4点47`、`448号航班`、`449国道` 等线索聚集在相近的位置，建议落点为 **4:48**。
- **选择怎么播**。可以逐段勾选并修正起止时间，然后点「按所选跳过」。也可以选择「完整播放」。跳过后点「撤销」，会返回这次跳转前的位置，并取消本次播放的该条跳过。
- **手动回看广告区间**。点击或拖动进度条进入标记区间，可以从那里继续看。之后从区间外正常播入时，仍会按已同意的规则跳过。
- **保存本集区间**。点击「保存为本集规则」，下次打开同一分 P 时仍会在面板中列出。没有识别结果时，也可以用「新增本集区间」手动添加。

### 右键教插件一个新暗号

1. 在播放器上的文字弹幕或 B 站弹幕列表里，右键一条弹幕。也可以打开「弹幕空降」→「查找弹幕创建规则」，搜索原文并选中对应弹幕。
2. 插件会尝试提取时间。例如右键「612号电梯直达」，会识别出 **6:12**，并把「号电梯」建议为可复用的暗号。核对起止时间后点「保存规则」。需要时，可以修改暗号或取消「其他视频也识别这个暗号」。
3. 如果弹幕只有文字，例如「片场见」，可以手填本集区间，也可以告诉插件这句话表示「从此处开始跳过」或「到此处可以继续看」。这类提示会与另一条开始或结束提示配对。

关键词规则和本集区间可在「弹幕空降」面板的「设置」中编辑或删除。

### 弹幕怎样变成候选区间

| 弹幕例子 | 识别方式 |
| --- | --- |
| `广告 2:32–4:48`、`从2:32跳到4:48` | 提取明确的起止时间，交给你确认。 |
| `空降 4:48`、`正片从四分四十八秒开始` | 以弹幕出现的位置估计起点，以文字中的时间作为落点。 |
| `4点47`、`448号航班`、`449国道`、`第448号工程师` | 合并出现位置和落点都接近的不同线索。符合条件时，优先采用得到更多线索支持的落点。 |
| `广告来了`、`广告结束` | 匹配相近的开始和结束提示，使用两条弹幕各自的出现时间。 |

如果不同位置的弹幕指向同一落点，扩展会优先采用明确的起止时间、成对的开始与结束提示，或有更多不同弹幕支持的起点。已保存的本集规则优先于同一落点的推测区间。

## 数据与播放行为

- 每个分 P 单独扫描。扩展从 B 站接口获取覆盖整个时长的公开普通文字弹幕，包括播放器还未显示的后续弹幕。分段接口不可用时，会尝试较小的 XML 弹幕池并提示结果不完整。历史日期、已删除或未公开的弹幕超出可读取范围。
- 暗号推测的起点可能落在广告中间，可以手动修正。弹幕缺失或响应过慢时，播放器会继续播放。之后可以从播放器的控制栏重新打开面板。
- 扩展仅向 `api.bilibili.com` 请求公开数据。自动同意设置、关键词规则和本集区间保存在当前浏览器配置。发布者可以主动导出规则，随安装包发布为默认规则。
- 普通 BV/AV 视频按分 P 保存规则。列表、番剧、活动页和嵌入播放器的支持取决于页面能否提供当前分集信息，以及 B 站接口的访问条件。

## 把自己的规则发布成默认规则

1. 加载新版后，点播放器控制栏的「弹幕空降」→「设置」→「导出默认规则」。选择要分享的暗号规则和本集区间，下载 `default-rules.json`。
2. 用下载的文件替换源码仓库中的 [`public/danmaku/default-rules.json`](public/danmaku/default-rules.json)，然后提交到 GitHub。选择「本集区间」会一并公开对应的视频标题、CID 和起止时间。
3. 用包含该提交的源码重新执行 `npm run build:chrome`，将新 `dist/` 的内容打包并发布到 Release。用户安装这次构建后就会看到这些默认规则。

导出只包含选中的规则，不包含启用状态或自动同意设置。默认规则随安装包生效；用户可以在本机编辑或删除默认规则，改动优先于包内同一条规则。

## 源码构建

需要 Node.js 20+ 和 npm。

```sh
npm ci
npm run build:chrome
```

构建结果在 `dist/`，可以直接加载这个文件夹。Edge 构建命令为 `npm run build:edge`。

运行 `npm test` 可构建并执行单元和模拟播放测试。若要运行 Chromium 浏览器测试，先执行 `npx playwright install chromium`，再执行 `npm run test:e2e`。测试使用可控的 B 站播放器和弹幕响应。若已安装 Chromium，可通过 `DANMAKU_CHROMIUM` 指定浏览器可执行文件。

新版逻辑在 `src/danmaku/`，界面资源在 `public/danmaku/`。改版复用了原项目的播放器容器识别和时间格式化功能，源码也保留了原版模块和历史测试，便于比对。构建弹幕版无需配置 SponsorBlock 服务端。


如果保留了上游的 **Upload Release Build** 工作流，且计划只手动附加 Chromium 包，可以在仓库的 Actions 页面禁用该工作流，避免在这个 Release 中出现其他平台的构建附件。

[GitHub 导入本地源码](https://docs.github.com/en/migrations/importing-source-code/using-the-command-line-to-import-source-code/adding-locally-hosted-code-to-github) · [GitHub 创建 Release](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository) · [GitHub 分享 Release 链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)

## 许可与致谢

遵循 [GPL-3.0](LICENSE)。感谢 [BilibiliSponsorBlock](https://github.com/hanydd/BilibiliSponsorBlock)、[SponsorBlock](https://github.com/ajayyy/SponsorBlock) 和原项目贡献者。标识由 [@munadikieh](https://github.com/munadikieh) 制作，由 Yaodong 修改。
