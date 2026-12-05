import * as theme from "../../public/danmaku/theme.css";
import * as settingsStyles from "../../public/danmaku/pages.css";
import * as styles from "../../public/danmaku/player.css";
import type { Danmaku, Interval } from "./detect";
import { mergeIntervals } from "./detect";
import { findPlayerDock, PlayerDock } from "./playerDock";
import { mountRuleSettings } from "./ruleSettings";
import { mountTitleToast } from "./titleToast";
import { button, element, intervalInputs, timeLabel } from "./ui";

export interface ReviewRow extends Interval {
    kind: "explicit" | "inferred" | "saved" | "draft";
    evidence?: Danmaku[];
    count?: number;
    weight?: number;
    pairedBoundary?: boolean;
    id?: string;
}

export type PlayerTab = "review" | "settings";

export interface PlayerView {
    enabled: boolean;
    status: string;
    title: string;
    loading: boolean;
    duration: number;
    currentTime: number;
    active: boolean;
    rows: ReviewRow[];
    singleAd: boolean;
    preferred?: ReviewRow;
    searchStatus: string;
}

interface Actions {
    apply: (intervals: Interval[]) => void;
    dismiss: () => void;
    resume: () => void;
    store: (interval: Interval, id?: string) => Promise<string>;
    preview: (intervals: Interval[]) => void;
    teach: (item: Danmaku) => void;
    search: (query: string) => { items: Danmaku[]; count: number; matches: number };
}

const rowLabels: Record<ReviewRow["kind"], string> = {
    explicit: "明确区间", inferred: "推测区间", saved: "本集规则", draft: "原版草稿",
};

export class PlayerUi {
    readonly host: HTMLElement;
    private readonly trigger: HTMLButtonElement;
    private readonly panel: HTMLElement;
    private readonly underPlayer: HTMLElement;
    private readonly nav: HTMLElement;
    private readonly reviewTab: HTMLButtonElement;
    private readonly settingsTab: HTMLButtonElement;
    private readonly close: HTMLButtonElement;
    private readonly review: HTMLElement;
    private readonly settings: HTMLElement;
    private readonly editor: HTMLElement;
    private readonly toast: HTMLElement;
    private cleanupSettings?: () => void;
    private cleanupTitleToast?: () => void;
    private toastTimer?: ReturnType<typeof setTimeout>;
    private searchBox?: ReturnType<PlayerUi["buildSearch"]>;
    private searchActions?: Pick<Actions, "search" | "teach">;
    private dock?: PlayerDock;
    private selected: PlayerTab = "review";
    private enabled = true;
    private dismiss: () => void;

    constructor(private readonly doc: Document, onOpen: (tab: PlayerTab) => void) {
        this.host = element(doc, "div");
        this.host.dataset.danmakuAir = "";
        this.host.id = "danmaku-player-sidebar";
        this.underPlayer = element(doc, "div", "danmaku-air-under-player");
        const shadow = this.host.attachShadow({ mode: "open" });
        const style = element(doc, "style", "", theme + "\n" + settingsStyles + "\n" + styles);
        const shell = element(doc, "div", "shell");
        this.trigger = button(doc, "弹幕空降");
        this.trigger.className = "danmaku-air-trigger";
        this.trigger.title = "弹幕空降";
        this.trigger.setAttribute("aria-expanded", "false");
        this.trigger.setAttribute("aria-controls", this.host.id);
        this.trigger.onclick = async event => {
            event.stopPropagation();
            if (!this.isAvailable && !this.doc.fullscreenElement) return;
            if (!this.isAvailable) {
                await this.doc.exitFullscreen().catch(() => undefined);
                if (!this.isAvailable) return;
            }
            if (this.isOpen) {
                this.closeFromUser();
            } else {
                onOpen(this.enabled ? "review" : "settings");
                this.setOpen(true, true);
            }
        };

        this.panel = element(doc, "section", "panel");
        this.panel.setAttribute("aria-label", "弹幕空降");
        this.panel.id = "danmaku-review-panel";
        this.panel.hidden = true;
        this.nav = element(doc, "nav", "panel-nav");
        this.nav.setAttribute("aria-label", "弹幕空降面板");
        this.reviewTab = button(doc, "跳过建议", "ghost");
        this.settingsTab = button(doc, "设置", "ghost");
        this.reviewTab.onclick = () => onOpen("review");
        this.settingsTab.onclick = () => this.openTab("settings");
        this.close = button(doc, "×", "ghost close");
        this.close.setAttribute("aria-label", "关闭面板");
        this.close.onclick = () => this.closeFromUser();
        this.nav.append(this.reviewTab, this.settingsTab, this.close);
        this.review = element(doc, "div");
        this.settings = element(doc, "div", "player-settings");
        this.settings.hidden = true;
        this.editor = element(doc, "section");
        this.editor.setAttribute("aria-label", "创建弹幕规则");
        this.editor.hidden = true;
        this.panel.append(this.nav, this.review, this.settings, this.editor);

        this.toast = element(doc, "div", "toast");
        this.toast.setAttribute("role", "status");
        this.toast.hidden = true;
        shell.append(this.panel, this.toast);
        shadow.append(style, shell);
        shell.addEventListener("keydown", event => {
            if (event.key === "Escape" && this.isOpen) {
                this.closeFromUser();
                event.stopPropagation();
            }
            if (event.target instanceof this.doc.defaultView.HTMLElement && event.target.matches("input, select, button, summary")) {
                event.stopPropagation();
            }
        });
        shell.addEventListener("click", event => event.stopPropagation());
    }

    attach(video: HTMLVideoElement): void {
        this.dock = findPlayerDock(video) ?? undefined;
        this.placeUi();
    }

    private placeUi(): void {
        const dock = this.dock;
        if (!dock?.stage.isConnected) return;
        const panelVisible = this.isOpen || !this.toast.hidden;
        const needsUnderPlayer = !dock.controls || panelVisible && !dock.sidebar;
        if (needsUnderPlayer && dock.stage.nextElementSibling !== this.underPlayer) dock.stage.after(this.underPlayer);

        const controls = dock.controls ?? this.underPlayer;
        this.trigger.classList.toggle("bpx-player-ctrl-btn", Boolean(dock.controls));
        if (this.trigger.parentElement !== controls) controls.prepend(this.trigger);
        const target = dock.sidebar ?? this.underPlayer;
        // A closed panel stays detached so the site's own sidebar and top bars
        // can hydrate or reflow with their original children.
        if (panelVisible) {
            if (this.host.parentElement !== target) target.prepend(this.host);
        } else {
            this.host.remove();
        }
        if (!needsUnderPlayer) this.underPlayer.remove();
    }

    destroy(): void {
        this.dock = undefined;
        this.clearToast();
        this.searchBox?.observe(false);
        this.cleanupSettings?.();
        this.trigger.remove();
        this.host.remove();
        this.underPlayer.remove();
    }

    get isAvailable(): boolean {
        if (!this.dock?.stage.isConnected) return false;
        const fullscreen = this.doc.fullscreenElement;
        const parent = this.dock.sidebar ?? this.dock.stage.parentElement;
        return !fullscreen || fullscreen.contains(parent);
    }

    get isOpen(): boolean { return !this.panel.hidden; }
    get isEditing(): boolean { return !this.editor.hidden; }
    get activeTab(): PlayerTab | undefined { return this.isOpen ? this.selected : undefined; }
    get showsReview(): boolean { return this.isOpen && this.selected === "review" && !this.isEditing; }

    openTab(tab: PlayerTab): void {
        this.selected = tab;
        if (tab === "settings" && !this.cleanupSettings) this.cleanupSettings = mountRuleSettings(this.settings);
        this.setOpen(true);
    }

    setOpen(open: boolean, moveFocus = false): void {
        if (!open) {
            this.editor.hidden = true;
            this.editor.replaceChildren();
        }
        this.panel.hidden = !open;
        this.nav.hidden = this.isEditing;
        this.review.hidden = this.isEditing || this.selected !== "review";
        this.settings.hidden = this.isEditing || this.selected !== "settings";
        this.reviewTab.setAttribute("aria-pressed", String(this.selected === "review"));
        this.settingsTab.setAttribute("aria-pressed", String(this.selected === "settings"));
        this.trigger.setAttribute("aria-expanded", String(open));
        this.placeUi();
        this.searchBox?.observe(this.showsReview);
        if (moveFocus) {
            if (!open) this.trigger.focus();
            else if (!this.isEditing) this.close.focus();
        }
    }

    private closeFromUser(): void {
        if (this.isEditing) {
            this.editor.querySelector<HTMLButtonElement>("[data-cancel-editor]")?.click();
            return;
        }
        this.dismiss?.();
        this.setOpen(false, true);
    }

    showEditor(view: DocumentFragment): void {
        this.selected = "review";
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

    clearToast(): void {
        clearTimeout(this.toastTimer);
        this.cleanupTitleToast?.();
        this.cleanupTitleToast = undefined;
        this.toast.hidden = true;
        this.placeUi();
    }

    flash(message: string): void {
        this.clearToast();
        this.toast.textContent = message;
        this.toast.hidden = false;
        this.placeUi();
        this.toastTimer = setTimeout(() => this.clearToast(), 4000);
    }

    render(view: PlayerView, actions: Actions): void {
        const doc = this.doc;
        const title = view.title || "当前视频";
        this.enabled = view.enabled;
        this.dismiss = actions.dismiss;
        this.trigger.dataset.loading = String(view.loading);
        this.trigger.dataset.suggestions = String(view.rows.length > 0);
        const header = element(doc, "header", "panel-heading");
        const heading = element(doc, "div");
        heading.append(element(doc, "h2", "", view.rows.length ? "播放前确认跳过区间" : "跳过建议"), element(doc, "p", "muted", title));
        header.append(heading);
        const body = element(doc, "div", "body");
        if (!view.enabled) {
            body.append(element(doc, "p", "status", "弹幕空降已关闭。"));
            const settings = button(doc, "打开设置", "ghost");
            settings.onclick = () => this.openTab("settings");
            body.append(settings);
            this.review.replaceChildren(header, body);
            return;
        }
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
        const buildRow = (range: ReviewRow, before: HTMLElement | null = null, checked = true) => {
            const row = element(doc, "article", "card");
            const line = element(doc, "div", "card-head");
            const checkboxLabel = element(doc, "label");
            const checkbox = element(doc, "input");
            checkbox.type = "checkbox";
            checkbox.checked = checked;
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
        const rows = view.rows.map(range => buildRow({ ...range }, null, !view.singleAd || view.preferred === range));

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
                        selectOnly(row);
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
        body.append(tools);
        let focusedSearch = false;
        if (!view.loading) {
            this.searchActions = actions;
            this.searchBox ??= this.buildSearch();
            focusedSearch = this.host.shadowRoot.activeElement === this.searchBox.query;
            body.append(this.searchBox.area);
        }
        body.append(notice);

        const footer = element(doc, "footer", "actions");
        const full = button(doc, view.active ? "取消本次跳过" : "完整播放");
        full.onclick = actions.resume;
        footer.append(full);
        const apply = button(doc, "按所选跳过", "primary");
        const selectOnly = (selected: ReturnType<typeof buildRow>) => {
            if (!view.singleAd || !selected.checkbox.checked) return;
            for (const row of rows) row.checkbox.checked = row === selected;
        };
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
            row.checkbox.addEventListener("change", () => {
                selectOnly(row);
                updateTotal();
            });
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
        this.review.replaceChildren(header, body, footer);
        this.updateSearch(view.searchStatus);
        if (focusedSearch) this.searchBox.query.focus();
    }

    updateSearch(status: string): void {
        if (!this.searchBox) return;
        this.searchBox.status.textContent = status;
        this.searchBox.refresh();
    }

    private buildSearch() {
        const doc = this.doc;
        const area = element(doc, "details", "danmaku-search");
        const field = element(doc, "label", "field", "搜索弹幕原文");
        const query = element(doc, "input");
        query.type = "search";
        query.placeholder = "输入暗号，例如 电梯";
        const list = element(doc, "ul");
        const empty = element(doc, "p", "status");
        const status = element(doc, "p", "muted");
        status.setAttribute("role", "status");
        field.append(query);
        area.append(element(doc, "summary", "", "查找弹幕创建规则"), field, status, empty, list);
        const refresh = () => {
            if (!area.open || !this.showsReview || !this.searchActions) return;
            const { items, count, matches } = this.searchActions.search(query.value);
            empty.textContent = !count ? "还没有可搜索的弹幕。"
                : !matches && query.value.trim() ? `已读取的 ${count} 条弹幕中没有匹配项。`
                : !matches ? `已读取 ${count} 条弹幕。输入关键词可搜索当前分 P。`
                : matches > items.length ? `找到 ${matches} 条，显示前 ${items.length} 条。` : "";
            list.replaceChildren(...items.map(comment => {
                const row = element(doc, "li");
                const teach = button(doc, "创建规则", "ghost");
                teach.onclick = () => this.searchActions.teach(comment);
                row.addEventListener("contextmenu", event => {
                    event.preventDefault();
                    this.searchActions.teach(comment);
                });
                row.append(element(doc, "time", "muted", timeLabel(comment.time)), element(doc, "span", "", comment.text), teach);
                return row;
            }));
        };
        const observer = new doc.defaultView.MutationObserver(refresh);
        const observe = (active: boolean) => {
            observer.disconnect();
            if (!active || !area.open) return;
            for (const root of doc.querySelectorAll("#danmukuBox, .danmaku-list, .bpx-player-dm-wrap")) {
                observer.observe(root, { subtree: true, childList: true, characterData: true,
                    attributeFilter: ["title", "data-dmid", "data-danmaku-text", "data-danmaku-time"] });
            }
            refresh();
        };
        query.addEventListener("input", refresh);
        area.addEventListener("toggle", () => observe(this.showsReview));
        return { area, query, status, refresh, observe };
    }

    showSkip(from: number, to: number, undo: () => void, automatic = false, sources: ReviewRow[] = []): void {
        const message = `${automatic ? "已自动跳过" : "已跳过"} ${timeLabel(from)} → ${timeLabel(to)}`;
        this.showPlaybackToast(message, "撤销", undo, automatic, this.toastEvidence(sources));
    }

    showAutomaticApproval(count: number, sources: ReviewRow[], cancel: () => void): void {
        this.showPlaybackToast(`已自动同意跳过 ${count} 个区间`, "取消本次跳过", cancel, true, this.toastEvidence(sources));
    }

    private toastEvidence(sources: ReviewRow[]): HTMLElement | undefined {
        const comments = sources.map(row => row.evidence).filter(items => items?.length);
        const samples = [...comments.map(items => items[0]), ...comments.flatMap(items => items.slice(1))].slice(0, 3);
        if (!samples.length) return undefined;
        const details = element(this.doc, "ul", "danmaku-air-toast-evidence");
        details.setAttribute("aria-label", "弹幕依据");
        for (const item of samples) {
            details.append(element(this.doc, "li", "", `${timeLabel(item.time)} ${item.text}`));
        }
        const remaining = sources.reduce((sum, row) => sum + (row.count ?? row.evidence?.length ?? 0), 0) - samples.length;
        if (remaining > 0) details.append(element(this.doc, "li", "", `另有 ${remaining} 条弹幕依据`));
        return details;
    }

    showRuleJump(time: number, undo: () => void): void {
        this.showPlaybackToast(`已保存规则并跳到 ${timeLabel(time)}`, "撤销", undo, false);
    }

    private showPlaybackToast(message: string, label: string, onAction: () => void, nearTitle: boolean, details?: HTMLElement): void {
        this.clearToast();
        const summary = element(this.doc, "span", "", message);
        summary.setAttribute("role", "status");
        const copy = element(this.doc, "div", "danmaku-air-toast-copy");
        copy.append(summary);
        if (details) copy.append(details);
        const action = button(this.doc, label, "ghost");
        action.onclick = event => {
            event.stopPropagation();
            this.clearToast();
            onAction();
        };
        if (nearTitle) this.cleanupTitleToast = mountTitleToast(this.doc, copy, action);
        if (!this.cleanupTitleToast) {
            summary.removeAttribute("role");
            this.toast.replaceChildren(copy, action);
            this.toast.hidden = false;
            this.placeUi();
        }
        this.toastTimer = setTimeout(() => this.clearToast(), details ? 9000 : 6500);
    }
}
