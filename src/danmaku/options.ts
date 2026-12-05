import type { HintRule } from "./detect";
import { connectSettings } from "./settings";
import { deleteHintRule, deleteInterval, LibraryState, saveHintRule, saveInterval } from "./storage";
import { button, element, intervalInputs, timeLabel } from "./ui";

const doc = document;
const rules = doc.querySelector<HTMLUListElement>("#rules");
const intervals = doc.querySelector<HTMLUListElement>("#intervals");
const form = doc.querySelector<HTMLFormElement>("#rule-form");
const keyword = doc.querySelector<HTMLInputElement>("#keyword");
const format = doc.querySelector<HTMLSelectElement>("#format");
const submit = doc.querySelector<HTMLButtonElement>("#submit");
const cancel = doc.querySelector<HTMLButtonElement>("#cancel");
let editing: HintRule | undefined;

function resetForm() {
    editing = undefined;
    form.reset();
    submit.textContent = "添加规则";
    cancel.hidden = true;
}

const report = connectSettings(render);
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
    if (editing && !state.rules.some(rule => rule.id === editing.id)) resetForm();
    rules.replaceChildren(...state.rules.map(rule => item(
        rule.keyword,
        rule.format === "start" ? "提示广告开始" : rule.format === "end" ? "提示广告结束" :
            rule.position === "after" ? "识别暗号前面的时间" : rule.position === "before" ? "识别暗号后面的时间" :
                rule.format === "compact" ? "紧凑数字与时间格式" : "时间格式",
        () => {
            editing = rule;
            keyword.value = rule.keyword;
            format.value = rule.format;
            submit.textContent = "保存修改";
            cancel.hidden = false;
            keyword.focus();
        },
        () => deleteHintRule(rule.id),
    )));
    if (!state.rules.length) rules.append(element(doc, "li", "muted", "暂无自定义识别规则。"));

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
