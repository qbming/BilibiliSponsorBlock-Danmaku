import { describe, expect, test } from "@jest/globals";
import { detectSuggestions, mergeIntervals } from "../src/danmaku/detect";
import { decodeDanmaku } from "../src/danmaku/protobuf";

describe("B站弹幕空降", () => {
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

    test("uses local keyword rules, with distinct numeric format choices", () => {
        const item = { time: 25, text: "坐地铁 １２０４" };
        expect(detectSuggestions([item], 960, [{ id: "one", keyword: "地铁", format: "compact" }]))
            .toEqual([expect.objectContaining({ start: 25, end: 724, count: 1 })]);
        expect(detectSuggestions([item], 960, [{ id: "one", keyword: "地铁", format: "explicit" }]))
            .toEqual([]);
        expect(detectSuggestions([{ time: 25, text: "坐地铁 12:04" }], 960, [{ id: "one", keyword: "地铁", format: "explicit" }]))
            .toEqual([expect.objectContaining({ end: 724 })]);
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
