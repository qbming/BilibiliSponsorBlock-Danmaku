import { BuiltInGroup, BuiltInRules, defaultBuiltInRules, normalize } from "./builtInRules";

export { normalize } from "./builtInRules";

export interface Danmaku {
    time: number;
    text: string;
    id?: string;
}

export interface HintRule {
    id: string;
    keyword: string;
    format: "compact" | "explicit" | "start" | "end";
    position?: "before" | "after";
}

export type HintTemplate = Omit<HintRule, "id">;

export interface Interval {
    start: number;
    end: number;
}

export interface Suggestion extends Interval {
    kind: "explicit" | "inferred";
    evidence: Danmaku[];
    count: number;
    weight: number;
    pairedBoundary: boolean;
}

interface Hint extends Interval {
    item: Danmaku;
    weight: number;
    explicitRange: boolean;
    pairedBoundary?: boolean;
    navigationOnly?: boolean;
}

const landingTolerance = 3;
const nearbyLanding = 12;
const nearbyBuckets = Math.ceil(nearbyLanding / landingTolerance);

export function sameLanding(left: Interval, right: Interval): boolean {
    return Math.abs(left.end - right.end) <= landingTolerance;
}

export function closelyOverlaps(left: Interval, right: Interval): boolean {
    const overlap = Math.min(left.end, right.end) - Math.max(left.start, right.start);
    return Math.abs(left.end - right.end) <= nearbyLanding &&
        overlap >= 0.7 * Math.max(left.end - left.start, right.end - right.start);
}

const kindRank = { saved: 3, explicit: 2, inferred: 1, draft: 0 };
type RankedRange = Interval & Partial<Pick<Suggestion, "count" | "weight" | "pairedBoundary">> & { kind: keyof typeof kindRank };

export function compareConfidence(left: RankedRange, right: RankedRange): number {
    return kindRank[right.kind] - kindRank[left.kind] ||
        Number(right.pairedBoundary === true) - Number(left.pairedBoundary === true) ||
        (right.count ?? 0) - (left.count ?? 0) ||
        (right.weight ?? 0) - (left.weight ?? 0) ||
        right.start - left.start ||
        left.end - right.end;
}

function pickStart(proposals: Suggestion[]): Suggestion[] {
    proposals.sort(compareConfidence);
    const chosen = new Map<number, Suggestion>();
    for (const suggestion of proposals) {
        const bucket = Math.floor(suggestion.end / landingTolerance);
        const alternatives = Array.from({ length: 2 * nearbyBuckets + 1 }, (_, index) => bucket - nearbyBuckets + index);
        if (alternatives.some(index => {
            const existing = chosen.get(index);
            return existing && (sameLanding(existing, suggestion) ||
                (existing.kind === "inferred" || suggestion.kind === "inferred") && closelyOverlaps(existing, suggestion));
        })) continue;
        chosen.set(bucket, suggestion);
    }
    return [...chosen.values()].sort((a, b) => a.start - b.start);
}

function phrasePattern(rules: BuiltInRules, group: BuiltInGroup): string {
    const escaped = (rules[group] ?? []).map(normalize).sort((a, b) => b.length - a.length)
        .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return escaped.length ? `(?:${escaped.join("|")})` : "(?!)";
}

const number = "[0-9零〇一二两三四五六七八九十]{1,3}";
const namedTime = new RegExp(`(${number})\\s*[分点时]\\s*(${number})\\s*秒?`, "g");
const colonTime = /(?<![\d:])(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)(?![\d:])/g;
const compact = "(?<![\\d.])([1-9]\\d{2,5})(?![\\d.])";
const timePunctuation = /^[\s,.!。！~～←→↑↓]*$/;

function rangeConnectorFor(rules: BuiltInRules): RegExp {
    return new RegExp(`^\\s*(?:[-—–~～→－]+|到|至|${phrasePattern(rules, "rangeNavigation")})\\s*$`);
}

function compilePatterns(rules: BuiltInRules) {
    const phrases = (group: BuiltInGroup) => phrasePattern(rules, group);
    const adLabel = phrases("adLabels");
    const adEnds = phrases("adEndSuffixes");
    const standaloneEnds = phrases("standaloneEnds");
    const compactSuffix = `(?:号\\s*${phrases("numberedCodes")}|${phrases("compactSuffixes")})`;
    return {
        disguisedTime: new RegExp(`(?:${compact}\\s*${compactSuffix}|${phrases("compactPrefixes")}\\s*:?\\s*${compact})`, "g"),
        navigation: new RegExp(`${phrases("navigation")}$`),
        adRange: new RegExp(`${adLabel}(?:时间|区间)?从?$`),
        adRangeAfter: new RegExp(`^(?:这段是|是|的)?${adLabel}(?:时间|区间)?[\\s!。！~]*$`),
        adLandingBefore: new RegExp(`(?:${adLabel}${phrases("adLandingSuffixes")}[在于]?|${phrases("mainContentCues")}(?:开始)?[在从于]?)$`),
        adLandingAfter: new RegExp(`^(?:${adLabel}${adEnds}|${standaloneEnds}|${phrases("adSkipVerbs")}${adLabel})`),
        startMarker: new RegExp(`${adLabel}${phrases("adStartSuffixes")}|^${phrases("standaloneStarts")}`),
        endMarker: new RegExp(`${adLabel}${adEnds}|${standaloneEnds}`),
        reject: new RegExp(`${phrases("negations")}(?:直接)?${phrases("negatedActions")}|${phrases("questionEndings")}[?？!！。~～]*$|[?？]`),
        rangeNavigation: new RegExp(`^${phrases("rangeNavigation")}$`),
        rangeConnector: rangeConnectorFor(rules),
    };
}

const defaultPatterns = compilePatterns(defaultBuiltInRules);

function readNumber(text: string): number {
    if (/^\d+$/.test(text)) return Number(text);
    const digits = "零一二三四五六七八九";
    const clean = text.replace(/两/g, "二").replace(/〇/g, "零");
    if (clean.includes("十")) {
        const [tens, units] = clean.split("十");
        return (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
    }
    return Number([...clean].map(digit => digits.indexOf(digit)).join(""));
}

function compactSeconds(text: string): number {
    const seconds = Number(text.slice(-2));
    const minutes = Number(text.slice(-4, -2));
    const hours = Number(text.slice(0, -4));
    if (seconds >= 60 || (hours && minutes >= 60)) return NaN;
    return hours * 3600 + minutes * 60 + seconds;
}

interface TimeToken {
    time: number;
    start: number;
    end: number;
}

function explicitTimes(text: string): TimeToken[] {
    const times: TimeToken[] = [];
    for (const match of text.matchAll(colonTime)) {
        const hours = Number(match[1] || 0);
        const minutes = Number(match[2]);
        if (match[1] && minutes >= 60) continue;
        times.push({ time: hours * 3600 + minutes * 60 + Number(match[3]), start: match.index, end: match.index + match[0].length });
    }
    for (const match of text.matchAll(namedTime)) {
        const minutes = readNumber(match[1]);
        const seconds = readNumber(match[2]);
        if (minutes < 0 || seconds < 0 || seconds >= 60) continue;
        times.push({ time: minutes * 60 + seconds, start: match.index, end: match.index + match[0].length });
    }
    return times.filter(entry => Number.isFinite(entry.time)).sort((a, b) => a.start - b.start);
}

function compactTimes(text: string): TimeToken[] {
    return [...text.matchAll(new RegExp(compact, "g"))].map(match => ({
        start: match.index,
        end: match.index + match[0].length,
        time: compactSeconds(match[1]),
    })).filter(token => Number.isFinite(token.time));
}

const isMarker = (rule: HintTemplate): boolean => rule.format === "start" || rule.format === "end";
const adjacentSeparators = /^[\s·:：、,，.!！"“”'「」【】()[\]<>→~～_-]*/;
const adjacentEnd = /[\s·:：、,，.!！"“”'「」【】()[\]<>→~～_-]*$/;

function beforeToken(text: string, token: TimeToken): string {
    return text.slice(0, token.start).replace(adjacentEnd, "");
}

function afterToken(text: string, token: TimeToken): string {
    return text.slice(token.end).replace(adjacentSeparators, "");
}

function matchesToken(text: string, token: TimeToken, rule: HintTemplate): boolean {
    const keyword = normalize(rule.keyword);
    if (rule.position === "before") return beforeToken(text, token).endsWith(keyword);
    if (rule.position === "after") return afterToken(text, token).startsWith(keyword);
    return text.includes(keyword);
}

function matchingTimes(text: string, clocks: TimeToken[], rules: HintRule[]): TimeToken[] {
    const known = rules.filter(rule => !isMarker(rule) && text.includes(normalize(rule.keyword)));
    if (!known.length) return [];
    const allTimes = known.some(rule => rule.format === "compact") ? [
        ...clocks, ...compactTimes(text).filter(token => !clocks.some(clock => token.start < clock.end && token.end > clock.start)),
    ] : clocks;
    const targets = new Map<number, TimeToken>();
    let best = 0;
    for (const rule of known) {
        const keyword = normalize(rule.keyword);
        for (const token of rule.format === "compact" ? allTimes : clocks) {
            const before = rule.position !== "after" && beforeToken(text, token).endsWith(keyword);
            const after = rule.position !== "before" && afterToken(text, token).startsWith(keyword);
            const adjacent = before || after;
            if (rule.position && !adjacent) continue;
            // A configured position outranks a guessed position, which in turn outranks a generic match.
            const rank = rule.position ? 3 : adjacent ? 2 : 1;
            if (rank < best) continue;
            if (rank > best) targets.clear();
            best = rank;
            targets.set(token.time, token);
        }
    }
    return [...targets.values()];
}

export function teachKeyword(example: Danmaku, time: number, template: HintTemplate): HintTemplate | null {
    const text = normalize(example.text);
    const tokens = template.format === "compact" ? compactTimes(text) : explicitTimes(text);
    const positions = [template.position, template.position === "before" ? "after" : "before"] as const;
    for (const position of positions) {
        const rule = { ...template, position };
        if (tokens.some(token => token.time === time && matchesToken(text, token, rule))) return rule;
    }
    return null;
}

interface RuleChoice {
    time: number;
    text: string;
    template?: HintTemplate;
}

export function learnFromDanmaku(item: Danmaku, duration: number, builtIn = defaultBuiltInRules,
    rules: HintRule[] = []): { choices: RuleChoice[]; range: Interval } {
    const text = normalize(item.text);
    const clocks = explicitTimes(text);
    const choices: RuleChoice[] = [];
    const asChoice = (token: TimeToken, format: "compact" | "explicit") => {
        if (!validInterval(item.time, token.time, duration) || choices.some(choice => choice.time === token.time)) return;
        const before = beforeToken(text, token).match(/[a-z\u3400-\u9fff]{2,}$/)?.[0] ?? "";
        const after = afterToken(text, token).match(/^[a-z\u3400-\u9fff]{2,}/)?.[0] ?? "";
        const compactPhrase = (value: string, atEnd: boolean) => {
            const length = /[\u3400-\u9fff]/.test(value) ? 3 : 16;
            return atEnd ? value.slice(-length) : value.slice(0, length);
        };
        let template: HintTemplate | undefined;
        if (after) template = { keyword: compactPhrase(after, false), format, position: "after" };
        else if (before) template = { keyword: compactPhrase(before, true), format, position: "before" };
        choices.push({ time: token.time, text: text.slice(token.start, token.end), template });
    };
    for (const token of clocks) asChoice(token, "explicit");
    for (const token of compactTimes(text)) {
        if (!clocks.some(clock => token.start < clock.end && token.end > clock.start)) asChoice(token, "compact");
    }
    const preferred = matchingTimes(text, clocks, rules).filter(token => validInterval(item.time, token.time, duration, 5));
    if (preferred.length === 1) {
        const index = choices.findIndex(choice => choice.time === preferred[0].time);
        if (index > 0) choices.unshift(...choices.splice(index, 1));
    }
    const explicitRange = clocks.length === 2 && rangeConnectorFor(builtIn).test(text.slice(clocks[0].end, clocks[1].start)) &&
        validInterval(clocks[0].time, clocks[1].time, duration);
    return {
        choices,
        range: explicitRange ? { start: clocks[0].time, end: clocks[1].time } : { start: item.time, end: choices[0]?.time },
    };
}

function readHint(item: Danmaku, text: string, times: TimeToken[], duration: number, rules: HintRule[],
    patterns: ReturnType<typeof compilePatterns>): Hint | null {
    const { rangeConnector, adRange, adRangeAfter, navigation, rangeNavigation, startMarker, adLandingBefore, adLandingAfter, disguisedTime } = patterns;
    const connector = times.length === 2 ? text.slice(times[0].end, times[1].start) : "";
    const isRange = rangeConnector.test(connector) && validInterval(times[0].time, times[1].time, duration, 5);
    if (isRange && (adRange.test(beforeToken(text, times[0])) || adRangeAfter.test(afterToken(text, times[1])))) {
        return { item, start: times[0].time, end: times[1].time, weight: 4, explicitRange: true };
    }

    const fromToken = (token: TimeToken, weight: number): Hint =>
        ({ item, start: item.time, end: token.time, weight, explicitRange: false });

    const learnedTargets = matchingTimes(text, times, rules);
    if (learnedTargets.length) {
        const [token, other] = learnedTargets.filter(candidate => validInterval(item.time, candidate.time, duration, 5));
        return token && !other ? fromToken(token, 3) : null;
    }
    if (times.length > 1) {
        if (isRange && (navigation.test(beforeToken(text, times[0])) || rangeNavigation.test(connector.trim())) &&
            timePunctuation.test(text.slice(times[1].end))) {
            return { item, start: times[0].time, end: times[1].time, weight: 1, explicitRange: false, navigationOnly: true };
        }
        return null;
    }
    if (times.length === 1) {
        const token = times[0];
        if (startMarker.test(text) || !validInterval(item.time, token.time, duration, 5)) return null;
        const before = beforeToken(text, token);
        if (adLandingBefore.test(before) || adLandingAfter.test(afterToken(text, token))) return fromToken(token, 3);
        const trailing = text.slice(token.end);
        if (timePunctuation.test(text.slice(0, token.start) + trailing)) return fromToken(token, 1);
        return navigation.test(before) && timePunctuation.test(trailing)
            ? { ...fromToken(token, 1), navigationOnly: true } : null;
    }

    const targets = new Set<number>();
    for (const match of text.matchAll(disguisedTime)) targets.add(compactSeconds(match[1] || match[2]));
    const [target] = targets;
    if (targets.size) {
        return targets.size === 1 && validInterval(item.time, target, duration, 5)
            ? { item, start: item.time, end: target, weight: 1, explicitRange: false } : null;
    }
    const [token, other] = compactTimes(text).filter(token =>
        navigation.test(beforeToken(text, token)) && timePunctuation.test(text.slice(token.end)));
    return token && !other && validInterval(item.time, token.time, duration, 5)
        ? { ...fromToken(token, 1), navigationOnly: true } : null;
}

export function validInterval(start: number, end: number, duration: number, minimum = 0.25): boolean {
    return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= duration && end - start >= minimum;
}

function median(values: number[]): number {
    const sorted = values.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function estimateLanding(hints: Hint[]): number {
    const votes = new Map<number, number>();
    for (const hint of hints) votes.set(hint.end, (votes.get(hint.end) ?? 0) + hint.weight);
    const center = median(hints.map(hint => hint.end));
    return [...votes].sort(([a, wa], [b, wb]) => wb - wa || Math.abs(a - center) - Math.abs(b - center) || b - a)[0][0];
}

export function detectSuggestions(items: Danmaku[], duration: number, rules: HintRule[] = [], builtIn = defaultBuiltInRules): Suggestion[] {
    const patterns = builtIn === defaultBuiltInRules ? defaultPatterns : compilePatterns(builtIn);
    const { reject, startMarker, endMarker } = patterns;
    const hints: Hint[] = [];
    const starts: Danmaku[] = [];
    const ends: Danmaku[] = [];
    for (const item of items) {
        const text = normalize(item.text);
        if (text.length > 220 || !Number.isFinite(item.time) || item.time < 0 || item.time > duration || reject.test(text)) continue;
        const times = explicitTimes(text);
        const hint = readHint(item, text, times, duration, rules, patterns);
        if (hint) hints.push(hint);
        if (!hint && (rules.some(rule => rule.format === "start" && text.includes(normalize(rule.keyword))) ||
            (!times.length && !/\d/.test(text) && startMarker.test(text)))) starts.push(item);
        if (!hint && (rules.some(rule => rule.format === "end" && text.includes(normalize(rule.keyword))) ||
            (!times.length && !/\d/.test(text) && endMarker.test(text)))) ends.push(item);
    }

    starts.sort((a, b) => a.time - b.time);
    ends.sort((a, b) => a.time - b.time);
    // A matching on-screen start/end is evidence even when neither comment contains a number.
    let lastEnd = -1;
    let startIndex = 0;
    let marker: Danmaku | undefined;
    for (const finish of ends) {
        while (startIndex < starts.length && starts[startIndex].time <= finish.time - 5) marker = starts[startIndex++];
        if (!marker || marker.time <= lastEnd || finish.time - marker.time > 360) continue;
        hints.push({ item: marker, start: marker.time, end: finish.time, weight: 2, explicitRange: false, pairedBoundary: true });
        hints.push({ item: finish, start: marker.time, end: finish.time, weight: 2, explicitRange: false, pairedBoundary: true });
        lastEnd = finish.time;
    }

    // Sort by target first; a bounded cluster prevents a chain of unrelated times
    // from becoming one suggestion. Bucket by posting time to keep searches local.
    const groups = new Map<string, Hint[][]>();
    const proposals: Suggestion[] = [];
    hints.sort((a, b) => b.weight - a.weight || a.end - b.end || a.start - b.start);
    const groupList: Hint[][] = [];
    for (const hint of hints) {
        const targetBucket = Math.floor(hint.end / 4);
        const startBucket = Math.floor(hint.start / 16);
        let match: Hint[] | undefined;
        for (let end = targetBucket - 1; end <= targetBucket + 1 && !match; end++) {
            for (let start = startBucket - 1; start <= startBucket + 1 && !match; start++) {
                match = groups.get(`${end}:${start}`)?.find(([anchor]) =>
                    sameLanding(anchor, hint) && Math.abs(anchor.start - hint.start) <= 15);
            }
        }
        if (match) {
            match.push(hint);
        } else {
            const group = [hint];
            const key = `${targetBucket}:${startBucket}`;
            const bucket = groups.get(key);
            if (bucket) bucket.push(group);
            else groups.set(key, [group]);
            groupList.push(group);
        }
    }

    for (const group of groupList) {
        const seen = new Set<string>();
        const unique = group.filter(entry => {
            const text = normalize(entry.item.text);
            if (seen.has(text)) return false;
            seen.add(text);
            return true;
        });
        // Different ways of saying "skip to this time" do not corroborate an ad.
        if (!unique.some(entry => entry.weight >= 3) && (unique.length < 2 || unique.every(entry => entry.navigationOnly))) {
            continue;
        }
        const exact = unique.find(entry => entry.explicitRange);
        const end = exact?.end ?? estimateLanding(unique);
        const inferred = median(unique.map(entry => entry.start));
        const nearbyStart = unique.some(entry => Math.abs(entry.item.time - entry.end) < 0.01 && entry.item.time !== entry.start)
            ? inferred
            : closestStart(starts, inferred);
        const start = exact?.start ?? Math.floor(nearbyStart);
        if (!validInterval(start, end, duration, 5)) continue;
        proposals.push({
            start, end, kind: exact ? "explicit" : "inferred",
            evidence: unique.slice(0, 8).map(entry => entry.item).sort((a, b) => a.time - b.time),
            count: unique.length,
            weight: unique.reduce((total, hint) => total + hint.weight, 0),
            pairedBoundary: unique.filter(hint => hint.pairedBoundary).length >= 2,
        });
    }
    return pickStart(proposals);
}

function closestStart(markers: Danmaku[], time: number): number {
    let low = 0;
    let high = markers.length;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (markers[middle].time <= time) low = middle + 1;
        else high = middle;
    }
    const before = markers[low - 1];
    return before && time - before.time <= 35 ? before.time : time;
}

export function mergeIntervals(intervals: Interval[]): Interval[] {
    const merged: Interval[] = [];
    for (const interval of intervals.slice().sort((a, b) => a.start - b.start)) {
        const last = merged[merged.length - 1];
        if (last && last.end >= interval.start) last.end = Math.max(last.end, interval.end);
        else merged.push({ ...interval });
    }
    return merged;
}

