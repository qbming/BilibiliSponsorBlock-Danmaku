import { isRulesChange, LibraryState, readRules, setEnabled } from "./storage";

export function connectSettings(onChange: (state: LibraryState) => void) {
    const enabled = document.querySelector<HTMLInputElement>("#enabled");
    const status = document.querySelector<HTMLElement>("#status");
    let sequence = 0;

    const report = (message: string, error = false) => {
        status.textContent = message;
        status.classList.toggle("error", error);
    };

    const refresh = async () => {
        const requested = ++sequence;
        try {
            const state = await readRules();
            if (requested !== sequence) return;
            enabled.checked = state.enabled;
            enabled.disabled = false;
            onChange(state);
        } catch {
            if (requested === sequence) report("无法读取本地规则，请重新打开页面。", true);
        }
    };

    enabled.addEventListener("change", async () => {
        const wanted = enabled.checked;
        enabled.disabled = true;
        try {
            await setEnabled(wanted);
            report(wanted ? "已开启播放前提醒。" : "已暂停播放前提醒。");
        } catch {
            enabled.checked = !wanted;
            report("设置保存失败，请重试。", true);
        } finally {
            enabled.disabled = false;
        }
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && isRulesChange(changes)) void refresh();
    });
    void refresh();
    return report;
}
