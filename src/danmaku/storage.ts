import { validCid } from "./api";
import { HintRule, Interval, normalize, validInterval } from "./detect";

const hintPrefix = "danmakuHint:";
const intervalPrefix = "danmakuInterval:";
const enabledKey = "danmakuEnabled";

export interface LocalInterval extends Interval {
    id: string;
    cid: string;
    title: string;
}

export interface LibraryState {
    enabled: boolean;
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
        ["compact", "explicit"].includes(rule.format));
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
    return { enabled: stored[enabledKey] !== false, rules, intervals };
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
    return Object.keys(changes).some(key => key === enabledKey || key.startsWith(hintPrefix) || key.startsWith(intervalPrefix));
}

export function setEnabled(enabled: boolean): Promise<void> {
    return setStorage({ [enabledKey]: enabled });
}

export function saveHintRule(keyword: string, format: HintRule["format"], id: string = crypto.randomUUID()): Promise<void> {
    const rule = { id, keyword: keyword.trim(), format };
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
