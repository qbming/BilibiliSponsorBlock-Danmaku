import { builtInGroups, isBuiltInGroup, normalize, parseWordList, sameWords } from "./builtInRules";
import { HintRule } from "./detect";
import { isHintRule, isLocalInterval, RulePack } from "./storage";

export const maxRuleFileSize = 1024 * 1024;

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readEntries<T extends { id: string }>(
    source: unknown, label: string, isValid: (value: unknown) => value is T,
): T[] {
    if (source === undefined) return [];
    if (!Array.isArray(source) || source.length > 2000) throw new Error(`${label}应为数组，最多 2000 条。`);
    const ids = new Set<string>();
    return source.map((entry, index) => {
        if (!isValid(entry) || !entry.id.trim() || entry.id.length > 512) {
            throw new Error(`${label}第 ${index + 1} 条格式无效。`);
        }
        if (ids.has(entry.id)) throw new Error(`${label}第 ${index + 1} 条的 ID 重复。`);
        ids.add(entry.id);
        return entry;
    });
}

export function parseRuleImport(source: string): RulePack {
    if (source.length > maxRuleFileSize) throw new Error("规则文件超过 1 MB。");
    let value: unknown;
    try {
        value = JSON.parse(source.replace(/^\uFEFF/, ""));
    } catch {
        throw new Error("无法读取 JSON，请选择扩展导出的规则文件。");
    }
    if (!isObject(value) || value.version !== 1) throw new Error("仅支持 version 为 1 的规则文件。");

    const builtIn: RulePack["builtIn"] = {};
    if (value.builtIn !== undefined) {
        if (!isObject(value.builtIn)) throw new Error("内置词表格式无效。");
        for (const [group, entry] of Object.entries(value.builtIn)) {
            if (!isBuiltInGroup(group)) throw new Error(`未知内置词组「${group}」。`);
            const words = parseWordList(entry);
            if (!words) throw new Error(`「${builtInGroups[group]}」的词表格式无效。`);
            builtIn[group] = words;
        }
    }

    const rules = readEntries(value.rules, "暗号", isHintRule).map(({ id, keyword, format, position }) =>
        ({ id, keyword: keyword.trim(), format, ...(position ? { position } : {}) }));
    const intervals = readEntries(value.intervals, "本集区间", isLocalInterval).map(({ id, cid, title, start, end }) =>
        ({ id, cid, title: title.trim().slice(0, 160), start, end }));
    if (!Object.keys(builtIn).length && !rules.length && !intervals.length) throw new Error("文件中没有可导入的规则。");
    return { builtIn, rules, intervals };
}

export interface RuleImportPlan {
    changes: RulePack;
    details: string[];
    unchanged: number;
}

export function planRuleImport(incoming: RulePack, current: RulePack): RuleImportPlan {
    const changes: RulePack = { builtIn: {}, rules: [], intervals: [] };
    const details: string[] = [];
    let unchanged = 0;
    for (const [group, words] of Object.entries(incoming.builtIn)) {
        if (!isBuiltInGroup(group)) continue;
        if (sameWords(words, current.builtIn[group])) {
            unchanged++;
        } else {
            changes.builtIn[group] = words;
            details.push(`更新词组「${builtInGroups[group]}」（${current.builtIn[group]?.length ?? 0} → ${words.length} 个词） ${words.length ? words.join("、") : "停用此组"}`);
        }
    }

    const fingerprint = ({ keyword, format, position }: HintRule) => JSON.stringify([normalize(keyword), format, position]);
    const rulesById = new Map(current.rules.map(rule => [rule.id, rule]));
    const known = new Set(current.rules.map(fingerprint));
    for (const rule of incoming.rules) {
        const previous = rulesById.get(rule.id);
        const key = fingerprint(rule);
        if (previous ? fingerprint(previous) === key : known.has(key)) {
            unchanged++;
        } else {
            changes.rules.push(rule);
            known.add(key);
            details.push(previous ? `更新暗号「${previous.keyword}」为「${rule.keyword}」` : `新增暗号「${rule.keyword}」`);
        }
    }

    const intervalsById = new Map(current.intervals.map(interval => [interval.id, interval]));
    for (const interval of incoming.intervals) {
        const previous = intervalsById.get(interval.id);
        if (previous && previous.cid === interval.cid && previous.start === interval.start && previous.end === interval.end &&
            previous.title === interval.title) {
            unchanged++;
        } else {
            changes.intervals.push(interval);
            details.push(`${previous ? "更新" : "新增"}本集区间「${interval.title || "未命名视频"}」（CID ${interval.cid}）`);
        }
    }
    return { changes, details, unchanged };
}
