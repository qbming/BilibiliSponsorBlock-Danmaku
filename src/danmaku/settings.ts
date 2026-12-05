import { isRulesChange, LibraryState, readRules, setAutoApprove, setEnabled, setSingleAd } from "./storage";

export function connectSettings(root: ParentNode, onChange: (state: LibraryState) => void) {
    const enabled = root.querySelector<HTMLInputElement>("#enabled");
    const automatic = root.querySelector<HTMLInputElement>("#auto-approve");
    const singleAd = root.querySelector<HTMLInputElement>("#single-ad");
    const status = root.querySelector<HTMLElement>("#status");
    let sequence = 0;
    const lifecycle = new AbortController();

    const report = (message: string, error = false) => {
        if (lifecycle.signal.aborted) return;
        status.textContent = message;
        status.classList.toggle("error", error);
    };

    const refresh = async () => {
        if (lifecycle.signal.aborted) return;
        const requested = ++sequence;
        try {
            const state = await readRules();
            if (requested !== sequence || lifecycle.signal.aborted) return;
            enabled.checked = state.enabled;
            enabled.disabled = false;
            automatic.checked = state.autoApprove;
            automatic.disabled = !state.enabled;
            singleAd.checked = state.singleAd;
            singleAd.disabled = !state.enabled;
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
        }, { signal: lifecycle.signal });
    };
    bindSwitch(enabled, setEnabled, ["已开启弹幕空降。", "已暂停弹幕空降。"]);
    bindSwitch(automatic, setAutoApprove, ["已开启自动同意。", "已恢复播放前确认。"]);
    bindSwitch(singleAd, setSingleAd, ["已开启只选一段广告。", "已恢复多段选择。"]);
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
        if (area === "local" && isRulesChange(changes)) void refresh();
    };
    chrome.storage.onChanged.addListener(onStorage);
    void refresh();
    return {
        report,
        destroy() {
            lifecycle.abort();
            chrome.storage.onChanged.removeListener(onStorage);
        },
    };
}
