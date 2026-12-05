import { validCid } from "./api";
import { HintRule, HintTemplate, Interval, normalize, validInterval } from "./detect";

const hintPrefix = "danmakuHint:";
const intervalPrefix = "danmakuInterval:";
const enabledKey = "danmakuEnabled";
export const autoApproveKey = "danmakuAutoApprove";

export interface LocalInterval extends Interval {
    id: string;
    cid: string;
    title: string;
}

export interface LibraryState {
    enabled: boolean;
    autoApprove: boolean;
    rules: HintRule[];
    intervals: LocalInterval[];
}

function getStorage(): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
        chrome.storage.local.get(null, values => {
            const error = chrome.runtime.lastError;
            if (error) reject(new Error(error.message));
            else resolve(values);
        });
    });
}

function setStorage(values: Record<string, unknown>): Promise<void> {
    return new Promise((resolve, reject) => {
        chrome.storage.local.set(values, () => {
            const error = chrome.runtime.lastError;
            if (error) reject(new Error(error.message));
            else resolve();
        });
    });
}

function remove(key: string): Promise<void> {
    return new Promise((resolve, reject) => {
        chrome.storage.local.remove(key, () => {
            const error = chrome.runtime.lastError;
            if (error) reject(new Error(error.message));
            else resolve();
        });
    });
}

export function isHintRule(value: unknown): value is HintRule {
    const rule = value as HintRule;
    return Boolean(rule && typeof rule.id === "string" && typeof rule.keyword === "string" &&
        normalize(rule.keyword).length >= 2 && rule.keyword.length <= 40 &&
        ["compact", "explicit", "start", "end"].includes(rule.format) &&
        (rule.position === undefined || (["compact", "explicit"].includes(rule.format) &&
            ["before", "after"].includes(rule.position))));
}

function isLocalInterval(value: unknown): value is LocalInterval {
    const rule = value as LocalInterval;
    return Boolean(rule && typeof rule.id === "string" && typeof rule.title === "string" && validCid(rule.cid) &&
        validInterval(rule.start, rule.end, Infinity));
}

export async function readRules(): Promise<LibraryState> {
    const stored = await getStorage();
    const rules: HintRule[] = [];
    const intervals: LocalInterval[] = [];
    for (const [key, value] of Object.entries(stored)) {
        if (isHintRule(value) && key === hintPrefix + value.id) rules.push(value);
        if (isLocalInterval(value) && key === intervalPrefix + value.id) intervals.push(value);
    }
    return { enabled: stored[enabledKey] !== false, autoApprove: stored[autoApproveKey] === true, rules, intervals };
}

export async function readLegacyIntervals(videoId: string, cid: string): Promise<Interval[]> {
    if (!videoId) return [];
    const stored = await getStorage();
    const legacy = stored.unsubmittedSegments as Record<string, unknown>;
    const entries = legacy?.[`${videoId}+${cid}`];
    if (!Array.isArray(entries)) return [];
    return entries.flatMap(entry => {
        const [start, end] = Array.isArray(entry?.segment) ? entry.segment : [];
        return entry?.actionType === "skip" && validInterval(start, end, Infinity) ? [{ start, end }] : [];
    });
}

export function isRulesChange(changes: Record<string, chrome.storage.StorageChange>): boolean {
    return Object.keys(changes).some(key => key === enabledKey || key === autoApproveKey || key.startsWith(hintPrefix) || key.startsWith(intervalPrefix));
}

export function setEnabled(enabled: boolean): Promise<void> {
    return setStorage({ [enabledKey]: enabled });
}

export function setAutoApprove(enabled: boolean): Promise<void> {
    return setStorage({ [autoApproveKey]: enabled });
}

export function saveHintRule(keyword: string, format: HintRule["format"], id: string = crypto.randomUUID(),
    position?: HintRule["position"]): Promise<void> {
    const rule = { id, keyword: keyword.trim(), format, ...(position ? { position } : {}) };
    if (!isHintRule(rule)) return Promise.reject(new Error("请输入 2–40 个字符的关键词。"));
    return setStorage({ [hintPrefix + id]: rule });
}

export function deleteHintRule(id: string): Promise<void> {
    return remove(hintPrefix + id);
}

export function saveInterval(cid: string, title: string, range: Interval, id: string = crypto.randomUUID()): Promise<string> {
    const rule = { ...range, id, cid, title: title.trim().slice(0, 160) };
    if (!isLocalInterval(rule)) return Promise.reject(new Error("请输入有效的跳过区间。"));
    return setStorage({ [intervalPrefix + id]: rule }).then(() => id);
}

export function deleteInterval(id: string): Promise<void> {
    return remove(intervalPrefix + id);
}

/** Save the episode interval and reusable hint in one local-storage write. */
export async function saveDanmakuExample(template?: HintTemplate, range?: Omit<LocalInterval, "id">): Promise<void> {
    if (!template && !range) throw new Error("请填写跳过区间或选择暗号的用途。");
    const values: Record<string, unknown> = {};
    if (template) {
        // The same learned example can be saved again from another tab.
        const id = "learned:" + JSON.stringify([template.format, template.position ?? "", normalize(template.keyword)]);
        const rule = { ...template, id, keyword: template.keyword.trim() };
        if (!isHintRule(rule)) throw new Error("请保留 2–40 个字符的暗号。");
        values[hintPrefix + id] = rule;
    }
    if (range) {
        const id = "learned:" + JSON.stringify([range.cid, range.start, range.end]);
        const interval = { ...range, id, title: range.title.trim().slice(0, 160) };
        if (!isLocalInterval(interval)) throw new Error("请输入有效的跳过区间。");
        values[intervalPrefix + id] = interval;
    }
    await setStorage(values);
}
