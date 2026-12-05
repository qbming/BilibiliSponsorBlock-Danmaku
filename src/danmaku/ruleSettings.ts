import { builtInRules, type HintRule } from "./detect";
import { connectSettings } from "./settings";
import { deleteHintRule, deleteInterval, exportDefaultRules, isPackagedHintRule, LibraryState, saveHintRule, saveInterval } from "./storage";
import { button, element, intervalInputs, timeLabel } from "./ui";

const formats: Record<HintRule["format"], string> = {
    compact: "紧凑数字与时间格式",
    explicit: "时间格式（4:48、4分48秒）",
    start: "提示广告开始",
    end: "提示广告结束",
};

const builtInLabels = {
    navigation: "跳转口令",
    rangeNavigation: "连接两个时间点的口令",
    adLabels: "广告类型",
    adStartSuffixes: "广告开始提示",
    adEndSuffixes: "广告结束提示",
    adLandingSuffixes: "广告落点提示",
    adSkipVerbs: "跳过广告的动词",
    standaloneStarts: "可独立使用的开始提示",
    standaloneEnds: "可独立使用的结束提示",
    mainContentCues: "正片落点提示",
    compactPrefixes: "数字前的暗号",
    numberedCodes: "「号」字后的暗号",
    compactSuffixes: "数字后的暗号",
    negations: "否定词",
    negatedActions: "否定词所针对的动作",
    questionEndings: "疑问语气词",
};

export function mountRuleSettings(root: HTMLElement): () => void {
    const doc = root.ownerDocument;
    const view = element(doc, "div", "rule-settings");
    const switches = element(doc, "section", "settings-card");
    function checkbox(label: string, id: string, help?: string) {
        const field = element(doc, "label", help ? "switch-row" : "rule-export-choice");
        const text = element(doc, "span", "", label);
        if (help) text.append(element(doc, "small", "", help));
        const input = element(doc, "input");
        input.type = "checkbox";
        if (id) {
            input.id = id;
            input.setAttribute("role", "switch");
            input.disabled = true;
        }
        field.append(text, input);
        return { field, input };
    }
    switches.append(
        checkbox("启用弹幕空降", "enabled", "扫描本集弹幕并标记建议区间。").field,
        checkbox("自动同意跳过", "auto-approve", "自动采用弹幕建议和本集规则。").field,
    );

    const card = (title: string, description?: string) => {
        const node = element(doc, "section", "settings-card");
        const header = element(doc, "header", "section-heading");
        header.append(element(doc, "h2", "", title));
        if (description) header.append(element(doc, "p", "muted", description));
        node.append(header);
        return node;
    };
    const defaults = card("默认规则");
    const builtIn = element(doc, "details", "builtin-rules");
    builtIn.id = "builtin-rules";
    const wordGroups = element(doc, "dl", "builtin-rule-groups");
    for (const [key, label] of Object.entries(builtInLabels)) {
        const configured = builtInRules[key];
        const words = Array.isArray(configured) ? configured.filter(word => typeof word === "string" && word.trim()) : [];
        if (!words.length) continue;
        const group = element(doc, "div");
        group.append(element(doc, "dt", "", label), element(doc, "dd", "muted", words.join("、")));
        wordGroups.append(group);
    }
    builtIn.append(element(doc, "summary", "", "内置识别词"), wordGroups.childElementCount ? wordGroups :
        element(doc, "p", "muted", "暂无内置识别词。"));
    const defaultRules = element(doc, "ul", "settings-list");
    defaultRules.id = "default-rules";
    defaults.append(builtIn, element(doc, "h3", "", "随扩展分发的暗号"), defaultRules);

    const keywords = card("自定义弹幕规则");
    const form = element(doc, "form", "rule-form");
    form.id = "rule-form";
    const keywordLabel = element(doc, "label", "field", "关键词");
    const keyword = element(doc, "input");
    keyword.id = "keyword";
    keyword.maxLength = 40;
    keyword.required = true;
    keyword.placeholder = "例如：地铁";
    keywordLabel.append(keyword);
    const formatLabel = element(doc, "label", "field", "识别格式");
    const format = element(doc, "select");
    format.id = "format";
    for (const [kind, label] of Object.entries(formats)) {
        const option = element(doc, "option", "", label);
        option.value = kind;
        format.append(option);
    }
    formatLabel.append(format);
    const submit = button(doc, "添加规则", "primary");
    submit.type = "submit";
    const cancel = button(doc, "取消编辑");
    cancel.hidden = true;
    form.append(keywordLabel, formatLabel, submit, cancel);
    const rules = element(doc, "ul", "settings-list");
    rules.id = "rules";
    keywords.append(form, rules);

    const episodes = card("已保存的本集区间", "可以在「跳过建议」里添加区间。");
    const intervals = element(doc, "ul", "settings-list");
    intervals.id = "intervals";
    episodes.append(intervals);

    const sharing = card("导出默认规则", "下载文件会保留内置识别词，并包含你选中的规则。");
    const exportRules = checkbox("暗号规则", "");
    exportRules.input.checked = true;
    const exportIntervals = checkbox("本集区间（含视频标题和 CID）", "");
    const download = button(doc, "下载 default-rules.json");
    download.disabled = true;
    sharing.append(exportRules.field, exportIntervals.field, download);

    const status = element(doc, "p", "status settings-status");
    status.id = "status";
    status.setAttribute("role", "status");
    view.append(switches, defaults, keywords, episodes, sharing, status);
    root.append(view);

    let editing: HintRule | undefined;
    let loaded: LibraryState | undefined;
    const resetForm = () => {
        editing = undefined;
        form.reset();
        submit.textContent = "添加规则";
        cancel.hidden = true;
    };
    const updateExport = () => {
        download.disabled = !loaded || !(
            exportRules.input.checked && loaded.rules.length ||
            exportIntervals.input.checked && loaded.intervals.length
        );
    };

    const { report, destroy } = connectSettings(view, render);

    form.onsubmit = async event => {
        event.preventDefault();
        submit.disabled = true;
        try {
            const kind = format.value as HintRule["format"];
            await saveHintRule(keyword.value, kind, editing?.id, kind === editing?.format ? editing.position : undefined);
            resetForm();
            report("识别规则已保存。");
        } catch (error) {
            report(error instanceof Error ? error.message : "保存失败，请重试。", true);
        } finally {
            submit.disabled = false;
        }
    };
    cancel.onclick = resetForm;

    exportRules.input.onchange = updateExport;
    exportIntervals.input.onchange = updateExport;
    download.onclick = () => {
        if (!loaded) return;
        const text = exportDefaultRules(loaded, exportRules.input.checked, exportIntervals.input.checked);
        const win = doc.defaultView;
        const url = win.URL.createObjectURL(new win.Blob([text], { type: "application/json" }));
        const link = element(doc, "a");
        link.href = url;
        link.download = "default-rules.json";
        view.append(link);
        link.click();
        link.remove();
        setTimeout(() => win.URL.revokeObjectURL(url), 1000);
    };

    function item(title: string, detail: string, edit: () => void, remove: () => Promise<void>) {
        const li = element(doc, "li");
        const row = element(doc, "div", "list-row");
        const text = element(doc, "div", "list-main");
        text.append(element(doc, "strong", "", title), element(doc, "small", "muted", detail));
        const actions = element(doc, "div", "list-actions");
        const editButton = button(doc, "编辑");
        const removeButton = button(doc, "删除", "danger");
        editButton.onclick = edit;
        removeButton.onclick = async () => {
            removeButton.disabled = true;
            try {
                await remove();
                report("规则已删除。");
            } catch {
                report("删除失败，请重试。", true);
                removeButton.disabled = false;
            }
        };
        actions.append(editButton, removeButton);
        row.append(text, actions);
        li.append(row);
        return li;
    }

    function render(state: LibraryState): void {
        loaded = state;
        updateExport();
        if (editing && !state.rules.some(rule => rule.id === editing.id)) resetForm();
        const shipped: HTMLElement[] = [];
        const custom: HTMLElement[] = [];
        for (const rule of state.rules) {
            const entry = item(
                rule.keyword,
                rule.position === "after" ? "识别暗号前面的时间" :
                    rule.position === "before" ? "识别暗号后面的时间" : formats[rule.format],
                () => {
                    editing = rule;
                    keyword.value = rule.keyword;
                    format.value = rule.format;
                    submit.textContent = "保存修改";
                    cancel.hidden = false;
                    keyword.focus();
                },
                () => deleteHintRule(rule.id),
            );
            (isPackagedHintRule(rule.id) ? shipped : custom).push(entry);
        }
        defaultRules.replaceChildren(...shipped);
        rules.replaceChildren(...custom);
        if (!shipped.length) defaultRules.append(element(doc, "li", "muted", "当前没有生效的默认暗号。"));
        if (!custom.length) rules.append(element(doc, "li", "muted", "暂无自定义识别规则。"));

        intervals.replaceChildren(...state.intervals.map(range => {
            const li = item(range.title || "未命名视频", `${timeLabel(range.start)} → ${timeLabel(range.end)} · CID ${range.cid}`, () => {
                if (li.querySelector(".interval-editor")) return;
                const editor = element(doc, "div", "interval-editor");
                const fields = intervalInputs(doc, range);
                const actions = element(doc, "div", "list-actions");
                const save = button(doc, "保存", "primary");
                const close = button(doc, "取消");
                close.onclick = () => editor.remove();
                save.onclick = async () => {
                    const interval = fields.read(Infinity);
                    if (!interval) {
                        report("请检查起止时间。", true);
                        return;
                    }
                    save.disabled = true;
                    try {
                        await saveInterval(range.cid, range.title, interval, range.id);
                        report("本集区间已更新。");
                    } catch {
                        report("保存失败，请重试。", true);
                        save.disabled = false;
                    }
                };
                actions.append(close, save);
                editor.append(fields.node, actions);
                li.append(editor);
                fields.focus();
            }, () => deleteInterval(range.id));
            return li;
        }));
        if (!state.intervals.length) intervals.append(element(doc, "li", "muted", "暂无已保存的本集区间。"));
    }

    return () => {
        destroy();
        view.remove();
    };
}
