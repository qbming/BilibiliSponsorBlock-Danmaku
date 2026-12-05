import * as packagedDefaults from "../../public/danmaku/default-rules.json";
import { validCid } from "./api";
import { BuiltInGroup, BuiltInRules, defaultBuiltInRules, isBuiltInGroup, normalize, parseWordList } from "./builtInRules";
import { HintRule, HintTemplate, Interval, validInterval } from "./detect";

const hintPrefix = "danmakuHint:";
const intervalPrefix = "danmakuInterval:";
const builtInPrefix = "danmakuBuiltIn:";
const enabledKey = "danmakuEnabled";
export const autoApproveKey = "danmakuAutoApprove";
export const singleAdKey = "danmakuSingleAd";

export interface LocalInterval extends Interval {
    id: string;
    cid: string;
    title: string;
}

export interface RulePack {
    builtIn: BuiltInRules;
    rules: HintRule[];
    intervals: LocalInterval[];
}

export interface LibraryState extends RulePack {
    enabled: boolean;
    autoApprove: boolean;
    singleAd: boolean;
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

export function isLocalInterval(value: unknown): value is LocalInterval {
    const rule = value as LocalInterval;
    return Boolean(rule && typeof rule.id === "string" && typeof rule.title === "string" && validCid(rule.cid) &&
        validInterval(rule.start, rule.end, Infinity));
}

interface DefaultRules {
    version: 1;
    rules: HintRule[];
    intervals: LocalInterval[];
}

export function parseDefaultRules(value: unknown): DefaultRules {
    const config = value as Partial<DefaultRules>;
    return {
        version: 1,
        rules: config?.version === 1 && Array.isArray(config.rules) ? config.rules.filter(isHintRule) : [],
        intervals: config?.version === 1 && Array.isArray(config.intervals) ? config.intervals.filter(isLocalInterval) : [],
    };
}

const defaults = parseDefaultRules(packagedDefaults);
const sharedRules = new Map(defaults.rules.map(rule => [rule.id, rule]));
const sharedIntervals = new Map(defaults.intervals.map(interval => [interval.id, interval]));

export function isPackagedHintRule(id: string): boolean {
    return sharedRules.has(id);
}

export function mergeRuleStorage(base: DefaultRules, stored: Record<string, unknown>): LibraryState {
    const rules = new Map(base.rules.map(rule => [rule.id, rule]));
    const intervals = new Map(base.intervals.map(interval => [interval.id, interval]));
    const builtIn = { ...defaultBuiltInRules };
    for (const [key, value] of Object.entries(stored)) {
        if (key.startsWith(builtInPrefix)) {
            const group = key.slice(builtInPrefix.length);
            const words = parseWordList(value);
            if (isBuiltInGroup(group) && words) builtIn[group] = words;
        }
        if (key.startsWith(hintPrefix)) {
            const id = key.slice(hintPrefix.length);
            if (value === false) rules.delete(id);
            else if (isHintRule(value) && value.id === id) rules.set(id, value);
        }
        if (key.startsWith(intervalPrefix)) {
            const id = key.slice(intervalPrefix.length);
            if (value === false) intervals.delete(id);
            else if (isLocalInterval(value) && value.id === id) intervals.set(id, value);
        }
    }
    return {
        enabled: stored[enabledKey] !== false,
        autoApprove: stored[autoApproveKey] === true,
        singleAd: stored[singleAdKey] === true,
        builtIn,
        rules: [...rules.values()],
        intervals: [...intervals.values()],
    };
}

export async function readRules(): Promise<LibraryState> {
    return mergeRuleStorage(defaults, await getStorage());
}

export function exportDefaultRules(state: LibraryState, includeRules: boolean, includeIntervals: boolean): string {
    const rules = includeRules ? state.rules.map(({ id, keyword, format, position }) => ({
        id, keyword, format, ...(position ? { position } : {}),
    })) : [];
    const intervals = includeIntervals ? state.intervals.map(({ id, cid, title, start, end }) =>
        ({ id, cid, title, start, end })) : [];
    return JSON.stringify({ version: 1, builtIn: state.builtIn, rules, intervals }, null, 4) + "\n";
}

export function saveBuiltInGroup(group: BuiltInGroup, words: string[]): Promise<void> {
    return setStorage({ [builtInPrefix + group]: words });
}

export function restoreBuiltInGroup(group: BuiltInGroup): Promise<void> {
    return remove(builtInPrefix + group);
}

export function saveImportedRules(pack: RulePack): Promise<void> {
    const entries: Record<string, unknown> = {};
    for (const [group, words] of Object.entries(pack.builtIn)) entries[builtInPrefix + group] = words;
    for (const rule of pack.rules) entries[hintPrefix + rule.id] = rule;
    for (const interval of pack.intervals) entries[intervalPrefix + interval.id] = interval;
    return setStorage(entries);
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
    return isRecognitionChange(changes) || Object.keys(changes).some(key =>
        key === enabledKey || key === autoApproveKey || key === singleAdKey || key.startsWith(intervalPrefix));
}

export function isRecognitionChange(changes: Record<string, chrome.storage.StorageChange>): boolean {
    return Object.keys(changes).some(key => key.startsWith(hintPrefix) || key.startsWith(builtInPrefix));
}

export function setEnabled(enabled: boolean): Promise<void> {
    return setStorage({ [enabledKey]: enabled });
}

export function setAutoApprove(enabled: boolean): Promise<void> {
    return setStorage({ [autoApproveKey]: enabled });
}

export function setSingleAd(enabled: boolean): Promise<void> {
    return setStorage({ [singleAdKey]: enabled });
}
export function saveHintRule(keyword: string, format: HintRule["format"], id: string = crypto.randomUUID(),
    position?: HintRule["position"]): Promise<void> {
    const rule = { id, keyword: keyword.trim(), format, ...(position ? { position } : {}) };
    if (!isHintRule(rule)) return Promise.reject(new Error("请输入 2–40 个字符的关键词。"));
    return setStorage({ [hintPrefix + id]: rule });
}

export function deleteHintRule(id: string): Promise<void> {
    const key = hintPrefix + id;
    return isPackagedHintRule(id) ? setStorage({ [key]: false }) : remove(key);
}

export function saveInterval(cid: string, title: string, range: Interval, id: string = crypto.randomUUID()): Promise<string> {
    const rule = { ...range, id, cid, title: title.trim().slice(0, 160) };
    if (!isLocalInterval(rule)) return Promise.reject(new Error("请输入有效的跳过区间。"));
    return setStorage({ [intervalPrefix + id]: rule }).then(() => id);
}

export function deleteInterval(id: string): Promise<void> {
    const key = intervalPrefix + id;
    return sharedIntervals.has(id) ? setStorage({ [key]: false }) : remove(key);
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
