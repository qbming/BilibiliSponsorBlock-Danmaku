import { BuiltInGroup, BuiltInRules, builtInGroups, defaultBuiltInRules, parseWordList, sameWords } from "./builtInRules";
import { readRules, restoreBuiltInGroup, saveBuiltInGroup } from "./storage";
import { button, element } from "./ui";

export function mountBuiltInEditor(doc: Document) {
    const node = element(doc, "details", "builtin-rules");
    node.id = "builtin-rules";
    const form = element(doc, "form", "builtin-editor");
    const groupField = element(doc, "label", "field", "选择词组");
    const select = element(doc, "select");
    select.id = "builtin-rule-group";
    for (const [key, name] of Object.entries(builtInGroups)) {
        const option = element(doc, "option", "", name);
        option.value = key;
        select.append(option);
    }
    groupField.append(select);
    const explanation = element(doc, "p", "muted", "每行一个词。清空并保存可以停用这一组。");
    explanation.id = "builtin-rule-help";
    const wordsField = element(doc, "label", "field", "识别词");
    const input = element(doc, "textarea");
    input.id = "builtin-words";
    input.rows = 7;
    input.spellcheck = false;
    input.setAttribute("aria-describedby", explanation.id);
    wordsField.append(input);
    const save = button(doc, "保存词组", "primary");
    save.type = "submit";
    const discard = button(doc, "放弃修改", "ghost");
    const restore = button(doc, "恢复默认", "ghost");
    const actions = element(doc, "div", "list-actions");
    actions.append(save, discard, restore);
    const status = element(doc, "p", "status rule-editor-status");
    status.setAttribute("role", "status");
    form.append(groupField, explanation, wordsField, actions, status);
    node.append(element(doc, "summary", "", "编辑内置识别词"), form);

    let active: BuiltInRules | undefined;
    let busy = false;
    const drafts = new Map<BuiltInGroup, { text: string; before: readonly string[] }>();
    const group = () => select.value as BuiltInGroup;
    const report = (message: string, error = false) => {
        status.textContent = message;
        status.classList.toggle("error", error);
    };
    const refresh = () => {
        const key = group();
        const saved = active?.[key] ?? [];
        const draft = drafts.get(key);
        const text = draft?.text ?? saved.join("\n");
        if (input.value !== text) input.value = text;
        input.placeholder = defaultBuiltInRules[key]?.slice(0, 2).join("\n") ?? "";
        save.disabled = !active || !draft || busy;
        discard.hidden = !draft;
        discard.disabled = busy;
        restore.disabled = !active || busy;
        select.disabled = busy;
        input.readOnly = busy;
    };

    select.onchange = () => {
        report("");
        refresh();
    };
    input.oninput = () => {
        const key = group();
        const saved = active?.[key] ?? [];
        if (input.value === saved.join("\n")) drafts.delete(key);
        else drafts.set(key, { text: input.value, before: drafts.get(key)?.before ?? saved });
        report("");
        refresh();
    };
    discard.onclick = () => {
        drafts.delete(group());
        report("");
        refresh();
    };
    form.onsubmit = async event => {
        event.preventDefault();
        if (busy || !active) return;
        const key = group();
        const draft = drafts.get(key);
        if (!draft) return;
        const words = parseWordList(draft.text.split(/\r?\n/).filter(line => line.trim()));
        if (!words) {
            report("每组最多 200 个词，每个词最多 40 个字符。", true);
            return;
        }
        busy = true;
        refresh();
        try {
            const rules = await readRules();
            if (!sameWords(rules.builtIn[key], draft.before)) {
                active = rules.builtIn;
                report("这组词已在其他页面修改。请放弃当前修改，查看最新词表。", true);
                return;
            }
            await saveBuiltInGroup(key, words);
            drafts.delete(key);
            active = { ...active, [key]: words };
            report(words.length ? `已保存 ${words.length} 个识别词。` : "已停用这组识别词。");
        } catch {
            report("保存失败，请重试。", true);
        } finally {
            busy = false;
            refresh();
        }
    };
    restore.onclick = async () => {
        if (busy || !active) return;
        const key = group();
        busy = true;
        refresh();
        try {
            await restoreBuiltInGroup(key);
            drafts.delete(key);
            active = { ...active, [key]: defaultBuiltInRules[key] };
            report("已恢复这组词的默认设置。");
        } catch {
            report("恢复失败，请重试。", true);
        } finally {
            busy = false;
            refresh();
        }
    };
    refresh();
    return {
        node,
        update(rules: BuiltInRules) {
            active = rules;
            refresh();
        },
    };
}
