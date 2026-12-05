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
- **开启自动跳过。** 在播放器右侧面板的「设置」开启「自动同意跳过」。实际跳过时，视频标题旁会显示时间和「撤销」。在「跳过建议」中可取消当前视频的跳过。
- **回看广告区间。** 点击或拖动进度条进入已标记区间，可以从选中位置继续播放。之后从区间前正常播入时，仍按已同意的规则跳过。
- **教扩展识别新暗号。** 右键弹幕创建规则，例如从「612号电梯直达」识别 `6:12`。也可以用「查找弹幕创建规则」搜索原文。核对区间后，可以保存为只对当前分 P 生效的规则，或保存可复用的暗号。

扩展从 B 站获取当前分 P 的公开弹幕。设置、暗号和本集区间保存在浏览器本地，无需云端规则库。「设置」支持编辑、删除和导出选中的规则。

[default-rules.json](public/danmaku/default-rules.json) 集中配置内置识别词（`builtIn`）、默认暗号（`rules`）和本集区间（`intervals`）。「空降」「跳过」等词在 `builtIn.navigation` 中。可直接编辑词组后重新构建。「导出默认规则」会在同一份文件中保留内置识别词。

## 源码构建

需要 Node.js 20+。

```sh
npm ci
npm run build:chrome
```

构建后加载 `dist/`。运行 `npm test` 时，测试会使用独立的规则样例，仓库里的默认规则可以照常修改。

## 许可与致谢

遵循 [GPL-3.0](LICENSE)。感谢 [BilibiliSponsorBlock](https://github.com/hanydd/BilibiliSponsorBlock)、[SponsorBlock](https://github.com/ajayyy/SponsorBlock) 和原项目贡献者。标识由 [@munadikieh](https://github.com/munadikieh) 制作，由 Yaodong 修改。
