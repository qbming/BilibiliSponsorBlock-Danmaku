import * as theme from "../../public/danmaku/theme.css";
import * as styles from "../../public/danmaku/player.css";
import type { Danmaku, Interval } from "./detect";
import { mergeIntervals } from "./detect";
import { button, element, intervalInputs, timeLabel } from "./ui";

export interface ReviewRow extends Interval {
    kind: "explicit" | "inferred" | "saved" | "draft";
    evidence?: Danmaku[];
    count?: number;
    id?: string;
}

export interface PlayerView {
    status: string;
    title: string;
    loading: boolean;
    duration: number;
    currentTime: number;
    active: boolean;
    rows: ReviewRow[];
}

interface Actions {
    apply: (intervals: Interval[]) => void;
    dismiss: () => void;
    resume: () => void;
    store: (interval: Interval, id?: string) => Promise<string>;
    openRules: () => void;
    preview: (intervals: Interval[]) => void;
    teach: (item: Danmaku) => void;
    search: (query: string) => Danmaku[];
    retry?: () => void;
}

const rowLabels: Record<ReviewRow["kind"], string> = {
    explicit: "明确区间", inferred: "推测区间", saved: "本集规则", draft: "原版草稿",
};

export class PlayerUi {
    readonly host: HTMLElement;
    private readonly trigger: HTMLButtonElement;
    private readonly panel: HTMLElement;
    private readonly editor: HTMLElement;
    private readonly toast: HTMLElement;
    private viewport: ResizeObserver | null = null;
    private toastTimer?: ReturnType<typeof setTimeout>;

    constructor(private readonly doc: Document, onOpen: () => void) {
        this.host = element(doc, "div");
        this.host.dataset.danmakuAir = "";
        const shadow = this.host.attachShadow({ mode: "open" });
        const style = element(doc, "style", "", theme + "\n" + styles);
        const shell = element(doc, "div", "shell");
        this.trigger = button(doc, "弹幕空降", "trigger");
        this.trigger.setAttribute("aria-expanded", "false");
        this.trigger.setAttribute("aria-controls", "danmaku-review-panel");
        this.trigger.onclick = () => {
            if (this.isOpen) {
                if (this.isEditing) this.editor.querySelector<HTMLButtonElement>("[data-cancel-editor]")?.click();
                else this.panel.querySelector<HTMLButtonElement>(".close")?.click();
                return;
            }
            onOpen();
            this.setOpen(true, true);
        };
        this.panel = element(doc, "section", "panel");
        this.panel.setAttribute("aria-label", "弹幕空降");
        this.panel.id = "danmaku-review-panel";
        this.panel.hidden = true;
        this.editor = element(doc, "section", "panel");
        this.editor.setAttribute("aria-label", "创建弹幕规则");
        this.editor.hidden = true;
        this.toast = element(doc, "div", "toast");
        this.toast.setAttribute("role", "status");
        this.toast.hidden = true;
        shell.append(this.trigger, this.panel, this.editor, this.toast);
        shadow.append(style, shell);
        shell.addEventListener("keydown", event => {
            if (event.key === "Escape" && this.isOpen) {
                if (!this.editor.hidden) this.editor.querySelector<HTMLButtonElement>("[data-cancel-editor]")?.click();
                else this.panel.querySelector<HTMLButtonElement>(".close")?.click();
                event.stopPropagation();
            }
            if (event.target instanceof this.doc.defaultView.HTMLElement && event.target.matches("input, select, button, summary")) {
                event.stopPropagation();
            }
        });
        shell.addEventListener("click", event => event.stopPropagation());
    }

    attach(container: HTMLElement): void {
        if (this.host.parentElement === container) return;
        container.append(this.host);
        this.viewport?.disconnect();
        const update = () => this.host.style.setProperty("--dan-available-height", Math.max(55, container.clientHeight - 66) + "px");
        this.viewport = new ResizeObserver(update);
        this.viewport.observe(container);
        update();
    }

    destroy(): void {
        clearTimeout(this.toastTimer);
        this.viewport?.disconnect();
        this.host.remove();
    }

    get isOpen(): boolean { return !this.panel.hidden || this.isEditing; }
    get isEditing(): boolean { return !this.editor.hidden; }

    setOpen(open: boolean, moveFocus = false): void {
        if (!open) {
            this.editor.hidden = true;
            this.editor.replaceChildren();
        }
        this.panel.hidden = !open || !this.editor.hidden;
        this.trigger.setAttribute("aria-expanded", String(open));
        if (moveFocus) {
            if (open && this.editor.hidden) this.panel.querySelector<HTMLElement>(".close")?.focus();
            else if (!open) this.trigger.focus();
        }
    }

    showEditor(view: DocumentFragment): void {
        this.editor.replaceChildren(view);
        this.editor.hidden = false;
        this.setOpen(true);
        this.editor.querySelector<HTMLElement>("[data-cancel-editor]")?.focus();
    }

    closeEditor(): void {
        this.editor.hidden = true;
        this.editor.replaceChildren();
        this.setOpen(true, true);
    }

    flash(message: string): void {
        clearTimeout(this.toastTimer);
        this.toast.textContent = message;
        this.toast.hidden = false;
        this.toastTimer = setTimeout(() => { this.toast.hidden = true; }, 4000);
    }

    render(view: PlayerView, actions: Actions): void {
        const doc = this.doc;
        const title = view.title || "当前视频";
        this.trigger.textContent = view.loading ? "弹幕空降 · 扫描中" : "弹幕空降";
        const header = element(doc, "header", "panel-heading");
        const heading = element(doc, "div");
        heading.append(element(doc, "h2", "", view.rows.length ? "播放前确认跳过区间" : "弹幕空降"), element(doc, "p", "muted", title));
        const close = button(doc, "×", "ghost close");
        close.setAttribute("aria-label", view.active ? "关闭面板" : "关闭面板并继续播放");
        close.onclick = () => {
            actions.dismiss();
            this.setOpen(false, true);
        };
        header.append(heading, close);
        const body = element(doc, "div", "body");
        if (view.status) {
            const status = element(doc, "p", "status", view.status);
            status.setAttribute("role", "status");
            body.append(status);
        }

        if (view.rows.length || view.active) {
            const legend = element(doc, "div", "track-legend");
            legend.setAttribute("aria-label", "进度条标记");
            legend.append(element(doc, "span", "candidate", "待确认"), element(doc, "span", "approved", "即将跳过"),
                element(doc, "span", "skipped", "已跳过"));
            body.append(legend);
        }
        const notice = element(doc, "p", "status");
        notice.setAttribute("role", "status");
        const report = (text: string, error = false) => {
            notice.textContent = text;
            notice.classList.toggle("error", error);
        };
        const buildRow = (range: ReviewRow, before: HTMLElement | null = null) => {
            const row = element(doc, "article", "card");
            const line = element(doc, "div", "card-head");
            const checkboxLabel = element(doc, "label");
            const checkbox = element(doc, "input");
            checkbox.type = "checkbox";
            checkbox.checked = true;
            const timestamp = element(doc, "span", "time");
            checkboxLabel.append(checkbox, timestamp);
            const tag = element(doc, "span", range.kind === "inferred" ? "tag pink" : "tag", rowLabels[range.kind]);
            line.append(checkboxLabel, tag);
            const inputs = intervalInputs(doc, range);
            const refresh = () => {
                const parsed = inputs.read(view.duration);
                timestamp.textContent = parsed ? `${timeLabel(parsed.start)} → ${timeLabel(parsed.end)}` : "检查起止时间";
            };
            inputs.onChange(refresh);
            refresh();
            row.append(line, inputs.node);
            if (range.evidence?.length) {
                const details = element(doc, "details");
                details.append(element(doc, "summary", "", `弹幕依据（${range.count} 条）`));
                details.open = view.rows.length === 1;
                const list = element(doc, "ul", "evidence");
                for (const comment of range.evidence) {
                    const item = element(doc, "li");
                    item.append(element(doc, "time", "", timeLabel(comment.time)), element(doc, "span", "", comment.text));
                    item.addEventListener("contextmenu", event => {
                        event.preventDefault();
                        actions.teach(comment);
                    });
                    list.append(item);
                }
                details.append(list);
                if (range.count > range.evidence.length) details.append(element(doc, "small", "muted", `显示前 ${range.evidence.length} 条依据`));
                row.append(details);
            }
            const save = button(doc, range.id ? "更新本集规则" : "保存为本集规则", "ghost");
            save.onclick = async () => {
                const parsed = inputs.read(view.duration);
                if (!parsed) {
                    report("请检查起止时间和视频时长。", true);
                    return;
                }
                save.disabled = true;
                try {
                    range.id = await actions.store(parsed, range.id);
                    save.textContent = "更新本集规则";
                    report("本集规则已保存。");
                } catch {
                    report("保存失败，请重试。", true);
                } finally {
                    save.disabled = false;
                }
            };
            const tools = element(doc, "div", "rule-tools");
            tools.append(save);
            row.append(tools);
            body.insertBefore(row, before);
            return { checkbox, inputs };
        };
        const rows = view.rows.map(range => buildRow({ ...range }));

        const tools = element(doc, "div", "rule-tools");
        if (view.duration > 0) {
            const create = button(doc, "新增本集区间", "ghost");
            create.onclick = () => {
                create.disabled = true;
                const manual = element(doc, "div", "card");
                const from = Math.max(0, Math.min(Math.floor(view.currentTime), Math.floor(view.duration - 1)));
                const fields = intervalInputs(doc, { start: from, end: Math.min(from + 15, view.duration) });
                const buttons = element(doc, "div", "rule-tools");
                const save = button(doc, "保存本集区间", "primary");
                const cancel = button(doc, "取消");
                cancel.onclick = () => { manual.remove(); create.disabled = false; create.focus(); };
                save.onclick = async () => {
                    const range = fields.read(view.duration);
                    if (!range) {
                        report("请检查起止时间和视频时长。", true);
                        return;
                    }
                    save.disabled = true;
                    try {
                        const id = await actions.store(range);
                        const row = buildRow({ ...range, id, kind: "saved" }, tools);
                        rows.push(row);
                        bindRow(row);
                        updateTotal();
                        cancel.click();
                        report("本集区间已保存，可以直接加入本次跳过。");
                    } catch {
                        report("保存失败，请重试。", true);
                        save.disabled = false;
                    }
                };
                buttons.append(cancel, save);
                manual.append(fields.node, buttons);
                tools.after(manual);
                fields.focus();
            };
            tools.append(create);
        }
        if (actions.retry) {
            const retry = button(doc, "重新扫描", "ghost");
            retry.onclick = actions.retry;
            tools.append(retry);
        }
        const manage = button(doc, "管理规则", "ghost");
        manage.onclick = actions.openRules;
        tools.append(manage);
        body.append(tools);
        if (!view.loading) body.append(this.buildSearch(actions));
        body.append(notice);

        const footer = element(doc, "footer", "actions");
        const full = button(doc, view.active ? "取消本次跳过" : "完整播放");
        full.onclick = actions.resume;
        footer.append(full);
        const apply = button(doc, "按所选跳过", "primary");
        const updateTotal = () => {
            const checked = rows.filter(row => row.checkbox.checked);
            apply.hidden = !rows.length;
            apply.disabled = !checked.length;
            const ranges = checked.map(row => row.inputs.read(view.duration)).filter(Boolean);
            actions.preview(ranges);
            const elapsed = mergeIntervals(ranges).reduce((sum, range) => sum + range.end - range.start, 0);
            apply.textContent = elapsed >= 1 ? `按所选跳过（${timeLabel(elapsed)}）` : "按所选跳过";
        };
        const bindRow = (row: ReturnType<typeof buildRow>) => {
            row.checkbox.addEventListener("change", updateTotal);
            row.inputs.onChange(updateTotal);
        };
        rows.forEach(bindRow);
        updateTotal();
        apply.onclick = () => {
            const intervals: Interval[] = [];
            for (const row of rows) {
                if (!row.checkbox.checked) continue;
                const range = row.inputs.read(view.duration);
                if (!range) {
                    row.inputs.focus();
                    report("请检查起止时间和视频时长。", true);
                    return;
                }
                intervals.push(range);
            }
            if (intervals.length) actions.apply(intervals);
        };
        footer.append(apply);
        this.panel.replaceChildren(header, body, footer);
    }

    private buildSearch(actions: Actions): HTMLElement {
        const doc = this.doc;
        const area = element(doc, "details", "danmaku-search");
        const field = element(doc, "label", "field", "搜索弹幕原文");
        const query = element(doc, "input");
        query.type = "search";
        query.placeholder = "输入暗号，例如 电梯";
        const list = element(doc, "ul");
        const empty = element(doc, "p", "status");
        field.append(query);
        area.append(element(doc, "summary", "", "查找弹幕创建规则"), field, empty, list);
        const refresh = () => {
            if (!area.open) return;
            const results = actions.search(query.value);
            empty.textContent = results.length ? "" : "没有找到弹幕。试试其他关键词。";
            list.replaceChildren(...results.map(comment => {
                const row = element(doc, "li");
                const teach = button(doc, "创建规则", "ghost");
                teach.onclick = () => actions.teach(comment);
                row.addEventListener("contextmenu", event => {
                    event.preventDefault();
                    actions.teach(comment);
                });
                row.append(element(doc, "time", "muted", timeLabel(comment.time)), element(doc, "span", "", comment.text), teach);
                return row;
            }));
        };
        query.addEventListener("input", refresh);
        area.addEventListener("toggle", refresh);
        return area;
    }

    showSkip(from: number, to: number, undo: () => void): void {
        clearTimeout(this.toastTimer);
        const revert = button(this.doc, "撤销", "ghost");
        revert.onclick = () => {
            this.toast.hidden = true;
            undo();
        };
        this.toast.replaceChildren(this.doc.createTextNode(`已跳过 ${timeLabel(from)} → ${timeLabel(to)}`), revert);
        this.toast.hidden = false;
        this.toastTimer = setTimeout(() => { this.toast.hidden = true; }, 6500);
    }
}
