import { connectSettings } from "./settings";

const videoButton = document.querySelector<HTMLButtonElement>("#video");
const { report } = connectSettings(document, state => { videoButton.disabled = !state.enabled; });

function openPlayer(tab: "review" | "settings"): void {
    chrome.tabs.query({ active: true, currentWindow: true }, ([active]) => {
        if (!active?.id) {
            report("请先在当前标签页打开 B 站视频。", true);
            return;
        }
        chrome.tabs.sendMessage(active.id, { message: "danmaku/open", tab }, { frameId: 0 }, opened => {
            if (chrome.runtime.lastError || !opened) report("请先在当前标签页打开 B 站视频。", true);
            else window.close();
        });
    });
}

document.querySelector<HTMLButtonElement>("#manage").onclick = () => openPlayer("settings");
videoButton.onclick = () => openPlayer("review");
