import type { BuiltInRules } from "./builtInRules";
import { Danmaku, HintRule, HintTemplate, Interval, learnFromDanmaku, normalize, teachKeyword } from "./detect";
import { button, element, intervalInputs, timeLabel } from "./ui";

export interface RuleDraft {
    interval?: Interval;
    template?: HintTemplate;
    jump?: boolean;
}

export function ruleEditor(
    doc: Document,
    item: Danmaku,
    duration: number,
    canSaveEpisode: boolean,
    cancel: () => void,
    commit: (draft: RuleDraft) => Promise<void>,
    builtIn?: BuiltInRules,
    rules?: HintRule[],
): DocumentFragment {
    const view = doc.createDocumentFragment();
    const heading = element(doc, "header", "panel-heading");
    const title = element(doc, "h2", "", "从这条弹幕创建规则");
    const close = button(doc, "×", "ghost close");
    close.setAttribute("aria-label", "取消创建规则");
    close.dataset.cancelEditor = "";
    close.onclick = cancel;
    heading.append(title, close);
    const form = element(doc, "form");
    const body = element(doc, "div", "body");
    const sample = element(doc, "div", "card rule-sample");
    sample.append(element(doc, "time", "muted", timeLabel(item.time)), element(doc, "p", "", item.text));
    body.append(sample);
    const example = learnFromDanmaku(item, duration, builtIn, rules);
    const fields = intervalInputs(doc, example.range);
    const jump = button(doc, "保存并跳转", "primary");
    jump.hidden = !canSaveEpisode;
    let submitting = false;
    const updateJump = () => { jump.disabled = submitting || !fields.read(duration); };
    fields.onChange(updateJump);
    const choice = element(doc, "select");
    const keyword = element(doc, "input");
    keyword.type = "text";
    keyword.maxLength = 40;
    function option(value: string, label: string): HTMLOptionElement {
        const entry = element(doc, "option", "", label);
        entry.value = value;
        return entry;
    }
    const timing = element(doc, "label", "field", "识别到的落点");
    timing.append(choice);
    for (const [index, inferred] of example.choices.entries()) {
        choice.append(option(String(index), `${inferred.text} → ${timeLabel(inferred.time)}`));
    }
    if (example.choices.length > 1) body.append(timing);

    if (canSaveEpisode) {
        body.append(fields.node);
    } else {
        body.append(element(doc, "p", "status", "视频信息还在加载，可先保存可复用的暗号。"));
    }

    const reuse = element(doc, "input");
    reuse.type = "checkbox";
    const reuseLabel = element(doc, "label", "rule-switch");
    reuseLabel.append(reuse, doc.createTextNode("其他视频也识别这个暗号"));
    const field = element(doc, "label", "field", "暗号");
    field.append(keyword);
    const typeField = element(doc, "label", "field", "这条弹幕表示");
    const marker = element(doc, "select");
    marker.append(
        option("", "只保存本集区间"),
        option("start", "从此处开始跳过"),
        option("end", "到此处可以继续看"),
    );
    typeField.append(marker);
    const status = element(doc, "p", "status");
    status.setAttribute("role", "status");
    const detail = element(doc, "p", "status");
    const numeric = example.choices.length > 0;
    keyword.value = normalize(item.text).slice(0, 40);
    let reusable = example.choices[0]?.template;
    const refresh = (replaceKeyword: boolean) => {
        if (numeric) {
            reuseLabel.hidden = !reusable;
            field.hidden = !reusable || !reuse.checked;
            if (replaceKeyword) keyword.value = reusable?.keyword ?? "";
            const learned = reusable && reuse.checked && keyword.value
                ? teachKeyword(item, example.choices[Number(choice.value)].time, { ...reusable, keyword: keyword.value })
                : null;
            detail.textContent = learned
                ? `以后会从暗号的${learned.position === "before" ? "后面" : "前面"}读出落点。`
                : reusable && reuse.checked ? "暗号应紧挨着弹幕中的落点。"
                    : "确认起点和终点，即可保存本集区间。";
        } else {
            field.hidden = !marker.value;
            detail.textContent = marker.value
                ? "相同暗号会与另一条开始或结束提示配对。也可以填好区间，一起保存到本集。"
                : "填写起点和终点。若这句话在别的视频也有用，可以选择它代表开始或结束。";
        }
        updateJump();
    };
    if (numeric) {
        reuse.checked = Boolean(reusable);
        reuse.onchange = () => refresh(false);
        keyword.oninput = () => refresh(false);
        choice.onchange = () => {
            const inferred = example.choices[Number(choice.value)];
            reusable = inferred.template;
            reuse.checked = Boolean(reusable);
            fields.write({ start: example.range.start, end: inferred.time });
            refresh(true);
        };
        body.append(reuseLabel);
    } else {
        marker.onchange = () => {
            if (marker.value === "start") fields.write({ start: item.time, end: NaN });
            if (marker.value === "end") fields.write({ start: NaN, end: item.time });
            refresh(false);
        };
        body.append(typeField);
    }
    refresh(true);
    body.append(field, detail, status);
    const footer = element(doc, "footer", "actions");
    const back = button(doc, "取消");
    back.onclick = cancel;
    const save = button(doc, "保存规则");
    save.type = "submit";
    footer.append(back, save, jump);

    const submitRule = async (jumpNow: boolean) => {
        if (submitting) return;
        const interval = canSaveEpisode ? fields.read(duration) : null;
        const template = reusable && reuse.checked
            ? teachKeyword(item, example.choices[Number(choice.value)].time, { ...reusable, keyword: keyword.value })
            : !numeric && marker.value ? { keyword: keyword.value, format: marker.value as "start" | "end" }
                : undefined;
        const error = (reuse.checked || marker.value) && (normalize(keyword.value).length < 2 || keyword.value.length > 40)
            ? "请保留 2–40 个字符的暗号。"
            : reuse.checked && !template ? "请从落点旁边选一段原文作为暗号。"
                : !interval && (jumpNow || !template || numeric && canSaveEpisode) ? "请检查起止时间和视频时长。" : "";
        if (error) {
            status.classList.add("error");
            status.textContent = error;
            return;
        }
        submitting = true;
        save.disabled = back.disabled = close.disabled = true;
        updateJump();
        try {
            await commit({ interval, template, jump: jumpNow });
        } catch (err) {
            status.classList.add("error");
            status.textContent = err instanceof Error ? err.message : "保存失败，请重试。";
            submitting = false;
            save.disabled = back.disabled = close.disabled = false;
            updateJump();
        }
    };
    form.onsubmit = event => {
        event.preventDefault();
        void submitRule(false);
    };
    jump.onclick = () => { void submitRule(true); };
    form.append(body, footer);
    view.append(heading, form);
    return view;
}
