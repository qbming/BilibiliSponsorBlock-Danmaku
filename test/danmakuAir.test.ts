import { describe, expect, jest, test } from "@jest/globals";
import * as packagedRules from "./fixtures/danmaku-default-rules.json";
import { detectSuggestions, learnFromDanmaku, mergeIntervals, teachKeyword } from "../src/danmaku/detect";
import { decodeDanmaku } from "../src/danmaku/protobuf";
import { exportDefaultRules, mergeRuleStorage, parseDefaultRules } from "../src/danmaku/storage";
import { parseRuleImport, planRuleImport } from "../src/danmaku/ruleImport";

describe("Packaged default rules", () => {
    test("reads repository defaults while retaining a browser's edits, deletions and playback preferences", () => {
        const exported = {
            version: 1,
            rules: [
                { id: "a", keyword: "地铁", format: "compact", position: "before" },
                { id: "b", keyword: "片场见", format: "end" },
            ],
            intervals: [{ id: "c", cid: "111", title: "第一集", start: 5, end: 15 }],
        };
        const base = parseDefaultRules(exported);
        expect(mergeRuleStorage(base, {})).toEqual({
            enabled: true, autoApprove: false, singleAd: false, builtIn: packagedRules.builtIn, rules: exported.rules, intervals: exported.intervals,
        });
        const customized = mergeRuleStorage(base, {
            "danmakuHint:a": { ...exported.rules[0], keyword: "列车" },
            "danmakuHint:b": false,
            danmakuAutoApprove: true,
        });
        expect(customized.rules).toEqual([{ ...exported.rules[0], keyword: "列车" }]);
        expect(JSON.parse(exportDefaultRules(customized, true, true))).toEqual({
            version: 1, builtIn: packagedRules.builtIn, intervals: exported.intervals, rules: customized.rules,
        });
    });

    test("validates a full import before planning updates, and preserves groups omitted by older exports", () => {
        const current = mergeRuleStorage(parseDefaultRules(packagedRules), {
            "danmakuBuiltIn:navigation": ["定位"],
            "danmakuBuiltIn:negations": [],
        });
        const rule = { id: "metro", keyword: "地铁", format: "compact", position: "before" };
        const older = parseRuleImport(JSON.stringify({ version: 1, rules: [rule] }));
        const plan = planRuleImport(older, current);
        expect(plan.changes).toEqual({ builtIn: {}, rules: [rule], intervals: [] });
        expect(current.builtIn.negations).toEqual([]);
        const exported = parseRuleImport(exportDefaultRules(current, true, false));
        expect(exported.builtIn.navigation).toEqual(["定位"]);
        expect(exported.builtIn.negations).toEqual([]);
        expect(planRuleImport(exported, current).details).toEqual([]);
        expect(() => parseRuleImport(JSON.stringify({
            version: 1, builtIn: { navigation: [] }, rules: [rule, { ...rule, format: "unknown" }],
        }))).toThrow("暗号第 2 条");
    });

    test("takes the built-in trigger words from the same configuration file", () => {
        jest.isolateModules(() => {
            jest.doMock("../public/danmaku/default-rules.json", () => ({
                ...packagedRules, builtIn: { ...packagedRules.builtIn, navigation: ["定位"] },
            }));
            try {
                const isolated = jest.requireActual<typeof import("../src/danmaku/detect")>("../src/danmaku/detect");
                const supporting = { time: 136, text: "321号航班" };
                expect(isolated.detectSuggestions([{ time: 135, text: "空降3:21" }, supporting], 360)).toEqual([]);
                expect(isolated.detectSuggestions([{ time: 135, text: "定位3:21" }, supporting], 360))
                    .toEqual([expect.objectContaining({ start: 135, end: 201, count: 2 })]);
            } finally {
                jest.dontMock("../public/danmaku/default-rules.json");
            }
        });
    });
});

describe("B站弹幕空降", () => {
    test("matches edited built-in words literally and ignores groups explicitly cleared", () => {
        const rules = { ...packagedRules.builtIn, compactPrefixes: ["地铁+"] };
        const other = { time: 136, text: "321号航班" };
        expect(detectSuggestions([{ time: 135, text: "地铁+321" }, other], 360, [], rules))
            .toEqual([expect.objectContaining({ start: 135, end: 201 })]);
        expect(detectSuggestions([{ time: 135, text: "地铁地铁321" }, other], 360, [], rules)).toEqual([]);
        expect(detectSuggestions([{ time: 135, text: "地铁+321" }, other], 360, [], { ...rules, compactPrefixes: [] }))
            .toEqual([]);
    });

    test("groups the screenshot's four forms of disguised landing hints", () => {
        const hints = [
            { time: 154, text: "449国道施工完毕通车" },
            { time: 154, text: "4点47" },
            { time: 155, text: "可惜了" },
            { time: 156, text: "就该撞上去" },
            { time: 158, text: "448号航班即将起飞, 请各位马上登机!" },
            { time: 158, text: "我是第448号工程师" },
            { time: 158, text: "将军走448国道" },
        ];
        expect(detectSuggestions(hints, 360)).toEqual([expect.objectContaining({
            start: 158,
            end: 288,
            kind: "inferred",
            count: 5,
        })]);
    });

    test("checks ranges, rejects questions and out-of-bounds destinations", () => {
        const hints = [
            { time: 53, text: "广告 0:50～1:22" },
            { time: 71, text: "不要跳到2:00！" },
            { time: 82, text: "是不是空降到2:00？" },
            { time: 90, text: "空降到3:00" },
            { time: 94, text: "空降到0:30" },
        ];
        expect(detectSuggestions(hints, 179)).toEqual([expect.objectContaining({ start: 50, end: 82, kind: "explicit" })]);
    });

    test("requires distinct evidence for ambiguous numbers and isolated clock times", () => {
        expect(detectSuggestions([
            { time: 10, text: "448号航班" }, { time: 11, text: "448号航班" },
            { time: 100, text: "快递到了 448" }, { time: 110, text: "4:48" },
        ], 600)).toEqual([]);
    });

    test("does not turn generic navigation and conversational times into ad skips", () => {
        const comments = [
            { time: 131, text: "空降3:21" },
            { time: 132, text: "跳过 3:21" },
            { time: 133, text: "空降321！" },
            { time: 134, text: "从2:15跳到3:21" },
            { time: 135, text: "空降成功，3:21这段最好笑" },
            { time: 136, text: "跳过3:21这段还怎么看剧情" },
        ];
        expect(detectSuggestions(comments, 360)).toEqual([]);
        expect(detectSuggestions([comments[0], comments[4], comments[5]], 360)).toEqual([]);
    });

    test("can use a navigation cue alongside other evidence or an explicitly taught rule", () => {
        const cue = { time: 135, text: "空降 3:21" };
        const compactCue = { time: 135, text: "空降321" };
        const other = { time: 136, text: "321号航班即将起飞" };
        for (const item of [cue, compactCue]) {
            expect(detectSuggestions([item, other], 360))
                .toEqual([expect.objectContaining({ start: 135, end: 201, count: 2 })]);
        }
        expect(detectSuggestions([cue], 360, [{ id: "taught", keyword: "空降", format: "explicit", position: "before" }]))
            .toEqual([expect.objectContaining({ start: 135, end: 201, count: 1 })]);
        expect(detectSuggestions([{ time: 135, text: "跳过广告到3:21" }], 360))
            .toEqual([expect.objectContaining({ start: 135, end: 201, count: 1 })]);
        expect(detectSuggestions([{ time: 135, text: "2:15–3:21是广告" }], 360))
            .toEqual([expect.objectContaining({ start: 135, end: 201, kind: "explicit" })]);
    });

    test("prefers corroborated evidence to an earlier single cue for the same landing", () => {
        const early = { time: 100, text: "空客A321客机正在等你们等机中…" };
        const corroborated = [
            { time: 133.9, text: "我是第321号工程师" },
            { time: 136.2, text: "G321次列车即将发车" },
        ];
        const rules = [{ id: "plane", keyword: "客机", format: "compact", position: "after" }] as const;
        expect(detectSuggestions([early], 360, [...rules]))
            .toEqual([expect.objectContaining({ start: 100, end: 201 })]);
        expect(detectSuggestions([early, ...corroborated], 360, [...rules]))
            .toEqual([expect.objectContaining({ start: 135, end: 201, kind: "inferred", evidence: corroborated, count: 2 })]);
        expect(detectSuggestions([early, ...corroborated, { time: 153, text: "广告 2:32–3:21" }], 360, [...rules]))
            .toEqual([expect.objectContaining({ start: 152, end: 201, kind: "explicit" })]);
    });

    test("resolves overlapping ad estimates even when their destinations differ by eight seconds", () => {
        const comments = [
            { time: 254, text: "跳过广告到6:58" },
            ...["6:50", "6分50秒", "650号航班起飞", "650国道施工完毕", "我是第650号工程师", "G650次列车到站", "航班650起飞"]
                .map(text => ({ time: 271, text })),
            { time: 480, text: "广告 8:00–8:35" },
        ];
        expect(detectSuggestions(comments, 780)).toEqual([
            expect.objectContaining({ start: 271, end: 410, count: 7 }),
            expect.objectContaining({ start: 480, end: 515 }),
        ]);
    });

    test("uses local keyword rules, with distinct numeric format choices", () => {
        const item = { time: 25, text: "坐地铁 １２０４" };
        expect(detectSuggestions([item], 960, [{ id: "one", keyword: "地铁", format: "compact" }]))
            .toEqual([expect.objectContaining({ start: 25, end: 724, count: 1 })]);
        expect(detectSuggestions([item], 960, [{ id: "one", keyword: "地铁", format: "explicit" }]))
            .toEqual([]);
        expect(detectSuggestions([{ time: 25, text: "坐地铁 12:04" }], 960, [{ id: "one", keyword: "地铁", format: "explicit" }]))
            .toEqual([expect.objectContaining({ end: 724 })]);
    });

    test("prefers the time adjacent to a saved keyword over other numbers in the same comment", () => {
        const item = { time: 220, text: "528是个好数字，旁边的钟到了6:12" };
        const rule = { id: "local-good", keyword: "是个好", format: "compact" } as const;
        expect(detectSuggestions([item], 780, [rule]))
            .toEqual([expect.objectContaining({ start: 220, end: 328, count: 1 })]);
        const example = learnFromDanmaku(item, 780, undefined, [rule]);
        expect(example.range.end).toBe(328);
        expect(example.choices.map(choice => choice.time)).toEqual([328, 372]);
        expect(detectSuggestions([{ time: 220, text: "528是个好数字，612是个好数字" }], 780, [rule]))
            .toEqual([]);
        expect(detectSuggestions([{ time: 330, text: "528是个好数字，旁边的钟到了6:12" }], 780, [rule]))
            .toEqual([]);
    });

    test("a rule with a configured position takes precedence over an unrestricted keyword rule", () => {
        const item = { time: 220, text: "528是个好数字，612号电梯直达" };
        const rules = [
            { id: "local-good", keyword: "是个好", format: "compact" },
            { id: "elevator", keyword: "号电梯", format: "compact", position: "after" },
        ] as const;
        expect(detectSuggestions([item], 780, [...rules]))
            .toEqual([expect.objectContaining({ start: 220, end: 372 })]);
    });

    test("learns the text beside the chosen timestamp and prefers it over unrelated numbers", () => {
        const item = { time: 160, text: "612号电梯直达" };
        const example = learnFromDanmaku(item, 780);
        expect(example.range).toEqual({ start: 160, end: 372 });
        expect(example.choices[0].template).toEqual({ keyword: "号电梯", format: "compact", position: "after" });
        const rule = { ...example.choices[0].template, id: "learned" };
        expect(detectSuggestions([{ time: 131, text: "还有450步，快上528号电梯" }], 650, [rule]))
            .toEqual([expect.objectContaining({ end: 328 })]);
        expect(detectSuggestions([{ time: 130, text: "528步后去找号电梯" }], 650, [rule])).toEqual([]);
    });

    test("lets the user choose a literal phrase on the other side of a taught time", () => {
        const item = { time: 105, text: "地铁 612 欢迎您" };
        const rule = teachKeyword(item, 372, { keyword: "地铁", format: "compact", position: "after" });
        expect(rule).toEqual({ keyword: "地铁", format: "compact", position: "before" });
        expect(teachKeyword(item, 372, { keyword: "片场", format: "compact", position: "after" })).toBeNull();
    });

    test("pairs a learned time-free phrase with a known start marker", () => {
        expect(detectSuggestions([
            { time: 150, text: "恰饭开始" }, { time: 222, text: "片场见" },
        ], 500, [{ id: "learned", keyword: "片场见", format: "end" }]))
            .toEqual([expect.objectContaining({ start: 150, end: 222 })]);
    });

    test("can use actual posting times of ad start and restored content", () => {
        expect(detectSuggestions([
            { time: 19, text: "广告来了" },
            { time: 40, text: "广告结束" },
        ], 100)).toEqual([expect.objectContaining({ start: 19, end: 40, count: 2 })]);
    });

    test("merges adjacent or overlapping confirmed intervals", () => {
        expect(mergeIntervals([{ start: 10, end: 20 }, { start: 7, end: 10 }, { start: 23, end: 30 }]))
            .toEqual([{ start: 7, end: 20 }, { start: 23, end: 30 }]);
    });

    test("reads protobuf fields, skips advanced comments, and rejects truncation", () => {
        const first = [16, 0xc0, 0x84, 0x3d, 24, 1, 58, 4, 52, 58, 52, 56, 98, 2, 49, 50];
        const advanced = [24, 7, 58, 1, 65];
        expect(decodeDanmaku(Uint8Array.from([10, first.length, ...first, 10, advanced.length, ...advanced])))
            .toEqual([{ time: 1000, text: "4:48", id: "12" }]);
        expect(() => decodeDanmaku(Uint8Array.from([10, 4, 16]))).toThrow("Truncated");
    });
});
