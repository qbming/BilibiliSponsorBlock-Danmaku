import { connectSettings } from "./settings";

const videoButton = document.querySelector<HTMLButtonElement>("#video");
const report = connectSettings(state => { videoButton.disabled = !state.enabled; });
document.querySelector<HTMLButtonElement>("#manage").onclick = () => { void chrome.runtime.openOptionsPage(); };
videoButton.onclick = () => {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
        if (!tab?.id) {
            report("请先在当前标签页打开 B 站视频。", true);
            return;
        }
        chrome.tabs.sendMessage(tab.id, { message: "danmaku/open" }, { frameId: 0 }, opened => {
            if (chrome.runtime.lastError || !opened) report("请先在当前标签页打开 B 站视频。", true);
            else window.close();
        });
    });
};
