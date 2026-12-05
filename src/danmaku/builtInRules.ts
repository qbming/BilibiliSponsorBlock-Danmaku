import * as packagedRules from "../../public/danmaku/default-rules.json";

export const builtInGroups = {
    navigation: "跳转口令",
    rangeNavigation: "连接两个时间点的口令",
    adLabels: "广告类型",
    adStartSuffixes: "广告开始提示",
    adEndSuffixes: "广告结束提示",
    adLandingSuffixes: "广告落点提示",
    adSkipVerbs: "跳过广告的动词",
    standaloneStarts: "独立的开始提示",
    standaloneEnds: "独立的结束提示",
    mainContentCues: "正片落点提示",
    compactPrefixes: "数字前的暗号",
    numberedCodes: "「号」字后的暗号",
    compactSuffixes: "数字后的暗号",
    negations: "否定词",
    negatedActions: "否定词针对的动作",
    questionEndings: "疑问语气词",
};

export type BuiltInGroup = keyof typeof builtInGroups;
export type BuiltInRules = Partial<Record<BuiltInGroup, readonly string[]>>;

export function normalize(text: string): string {
    return text.normalize("NFKC").toLowerCase().trim();
}

export function isBuiltInGroup(value: string): value is BuiltInGroup {
    return Object.prototype.hasOwnProperty.call(builtInGroups, value);
}

export function parseWordList(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.length > 200) return null;
    const words = new Map<string, string>();
    for (const entry of value) {
        if (typeof entry !== "string" || /[\r\n]/.test(entry)) return null;
        const word = entry.trim();
        const key = normalize(word);
        if (!key || key.length > 40 || word.length > 40) return null;
        if (!words.has(key)) words.set(key, word);
    }
    return [...words.values()];
}

export function sameWords(a: readonly string[] = [], b: readonly string[] = []): boolean {
    return a.length === b.length && a.every((word, index) => word === b[index]);
}

const configured = (packagedRules as { builtIn?: Record<string, unknown> }).builtIn ?? {};
export const defaultBuiltInRules: BuiltInRules = {};
for (const [group, value] of Object.entries(configured)) {
    const words = parseWordList(value);
    if (isBuiltInGroup(group) && words) defaultBuiltInRules[group] = words;
}
