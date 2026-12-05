<p align="center">
  <img src="public/icons/IconSponsorBlocker128px.png" width="72" height="72" alt="小电视空降助手图标">
</p>

<h1 align="center">小电视空降助手 · 弹幕版</h1>

<p align="center">从 B 站弹幕识别广告跳过区间，在进度条上标记，支持手动确认和自动跳过。</p>

<p align="center"><a href="../../releases/latest"><strong>下载最新版</strong></a></p>

基于 [BilibiliSponsorBlock](https://github.com/hanydd/BilibiliSponsorBlock) 的改版，使用 **Vibe Coding（AI 辅助开发）**。

![跳过建议示意。可以核对弹幕原文、调整起止时间，再决定是否跳过。](docs/images/danmaku-review.png)

## 安装

1. 在[最新版 Releases](../../releases/latest)的 **Assets（发布附件）** 下载 Chromium 安装 ZIP（`ChromeExtension.zip` 或 `BilibiliSponsorBlock-Danmaku-Chromium.zip`）并解压。
2. 打开 Chrome 的 `chrome://extensions/` 或 Edge 的 `edge://extensions/`，启用「开发者模式」。
3. 点击「加载已解压的扩展程序」，选中直接包含 `manifest.json` 的文件夹。
4. 刷新 B 站视频页，在播放器底部控制栏点击「弹幕空降」。

![从发布附件下载 ZIP，再在浏览器扩展管理页加载解压后的文件夹。](docs/images/github-install.png)

## 使用

- **确认跳过区间。** 展开「弹幕依据」查看原文和出现时间，按需修改起止时间，再点「按所选跳过」或「完整播放」。进度条的黄色、蓝色、绿色分别表示待确认、已同意和已跳过。
- **开启自动跳过。** 在「设置」开启「自动同意跳过」。视频开始播放时，标题旁会显示已自动采用的区间数量，并可取消本次跳过。实际跳过后可以点「撤销」。
- **回看广告区间。** 点击或拖动进度条进入已标记区间，可以从选中位置继续播放。之后从区间前正常播入时，仍按已同意的规则跳过。

### 右键弹幕创建规则

1. 在视频画面或 B 站的「弹幕列表」中，右键点击一条弹幕。也可以打开扩展面板里的「查找弹幕创建规则」，搜索原文后点击「创建规则」。
2. 核对起点和终点。例如，右键 `612号电梯直达` 后，终点会填为 `6:12`。勾选「其他视频也识别这个暗号」，可以把「号电梯」保存为可复用的暗号。
3. 点「保存规则」可以留在当前位置。点「保存并跳转」会先保存，再跳到表单中填写的终点。

![右键创建规则示意。左侧右键弹幕列表中的「612号电梯直达」，右侧核对 3:15 到 6:12 的区间，选择「保存规则」或「保存并跳转」。](docs/images/right-click-rule.png)

搜不到时，先看已读取的分段数，再点「补扫弹幕」或打开 B 站原生弹幕列表。插件会合并自己请求的弹幕、播放器收到的普通弹幕，以及原生列表里已显示的条目。搜索范围取决于 B 站本次提供的弹幕。

设置、暗号和本集区间保存在浏览器本地，无需云端规则库。「设置」支持编辑、删除和导出选中的规则。

在「设置」→「默认规则」可按组编辑内置识别词，每行填写一个词，也可恢复该组默认词表。在「导入与导出」可以备份当前词表、暗号和本集区间，也可以预览并导入旧版导出的 JSON。导入只更新文件中包含的词组和规则。随扩展分发的配置存放在 [default-rules.json](public/danmaku/default-rules.json)。

## 源码构建

需要 Node.js 20+。

```sh
npm ci
npm run build:chrome
```

构建后加载 `dist/`。运行 `npm test` 时，测试会使用独立的规则样例，仓库里的默认规则可以照常修改。

## 许可与致谢

遵循 [GPL-3.0](LICENSE)。感谢 [BilibiliSponsorBlock](https://github.com/hanydd/BilibiliSponsorBlock)、[SponsorBlock](https://github.com/ajayyy/SponsorBlock) 和原项目贡献者。标识由 [@munadikieh](https://github.com/munadikieh) 制作，由 Yaodong 修改。
