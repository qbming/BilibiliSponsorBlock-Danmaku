import { isRulesChange, LibraryState, readRules, setAutoApprove, setEnabled } from "./storage";

export function connectSettings(onChange: (state: LibraryState) => void) {
    const enabled = document.querySelector<HTMLInputElement>("#enabled");
    const automatic = document.querySelector<HTMLInputElement>("#auto-approve");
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
            automatic.checked = state.autoApprove;
            automatic.disabled = !state.enabled;
            onChange(state);
        } catch {
            if (requested === sequence) report("无法读取本地规则，请重新打开页面。", true);
        }
    };

    const bindSwitch = (input: HTMLInputElement, write: (checked: boolean) => Promise<void>, messages: [string, string]) => {
        input.addEventListener("change", async () => {
            const wanted = input.checked;
            input.disabled = true;
            try {
                await write(wanted);
                report(messages[wanted ? 0 : 1]);
            } catch {
                input.checked = !wanted;
                report("设置保存失败，请重试。", true);
            } finally {
                void refresh();
            }
        });
    };
    bindSwitch(enabled, setEnabled, ["已开启弹幕空降。", "已暂停弹幕空降。"]);
    bindSwitch(automatic, setAutoApprove, ["已开启自动同意。", "已恢复播放前确认。"]);
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && isRulesChange(changes)) void refresh();
    });
    void refresh();
    return report;
}
