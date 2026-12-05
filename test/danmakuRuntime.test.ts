import { describe, expect, test } from "@jest/globals";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import * as packagedRules from "./fixtures/danmaku-default-rules.json";

const { JSDOM } = require("jsdom");
const extensionDir = "dist-test";
const videoUrl = "https://www.bilibili.com/video/BV1xx411c7mD/";
const fixture = `<header id="bili-header"><nav class="bili-header__bar">B 站导航</nav></header>
    <div id="viewbox_report"><h1 class="video-title">测试视频</h1></div>
    <div id="bilibili-player"><div class="bpx-player-container">
    <div class="bpx-player-video-area"><video></video><div class="bili-danmaku-x-dm bili-danmaku-x-show">612号电梯直达</div></div>
    <div class="bpx-player-control-wrap"><div class="bpx-player-progress"></div>
    <div class="bpx-player-control-bottom"><div class="bpx-player-control-bottom-right"></div></div></div></div></div>
    <aside id="danmukuBox"><div class="danmaku-info-row"><time class="danmaku-info-time">9:10</time>
    <span class="danmaku-info-danmaku" title="片场见">片场…</span></div></aside>`;

function varint(value: number): number[] {
    return value < 128 ? [value] : [(value & 127) | 128, ...varint(Math.floor(value / 128))];
}

function protobuf(entries: [number, string][]): Uint8Array {
    return Uint8Array.from(entries.flatMap(([time, text]) => {
        const bytes = [...Buffer.from(text)];
        const entry = [16, ...varint(time), 24, 1, 58, ...varint(bytes.length), ...bytes];
        return [10, ...varint(entry.length), ...entry];
    }));
}

function waitFor(predicate: () => boolean, label = "condition"): Promise<void> {
    return new Promise((resolve, reject) => {
        const until = Date.now() + 2500;
        const check = () => {
            if (predicate()) resolve();
            else if (Date.now() >= until) reject(new Error("Timed out waiting for " + label));
            else setTimeout(check, 10);
        };
        check();
    });
}

function startFixture(useXml = false, initialStorage: Record<string, unknown> = {}, serverRendered = false,
    missingOnce?: string, earlyNative: [number, string][] = [], nativeLists?: Record<number, [number, string][]>) {
    const markup = serverRendered ? `<div id="app" data-server-rendered="true">${fixture}</div>` : fixture;
    const dom = new JSDOM(markup, { url: videoUrl, runScripts: "outside-only" });
    const win = dom.window;
    const style = win.document.createElement("style");
    style.textContent = readFileSync(extensionDir + "/danmaku/decorations.css", "utf8");
    win.document.head.append(style);
    const saved: Record<string, unknown> = { ...initialStorage };
    let openedSettings = 0;
    const otherParts = new Map<string, [number, string][]>();
    const requested: string[] = [];
    const recoveredSegments = new Map<string, [number, string][]>();
    const storageChanges = new Set<(changes: Record<string, { newValue: unknown }>, area: string) => void>();
    const messageListeners = new Set<(request, sender, reply) => boolean>();
    const chrome = {
        runtime: {
            id: "extension-fixture",
            getManifest: () => ({ manifest_version: 3 }),
            openOptionsPage: async () => { openedSettings++; },
            onMessage: { addListener: listener => messageListeners.add(listener) },
            sendMessage: (message, callback) => {
                const sender = { id: "extension-fixture", url: win.location.href };
                queueMicrotask(() => messageListeners.forEach(listener => listener(message, sender, callback)));
            },
        },
        storage: {
            onChanged: {
                addListener: listener => storageChanges.add(listener),
                removeListener: listener => storageChanges.delete(listener),
            },
            local: {
                get: (_key, reply) => queueMicrotask(() => reply({ ...saved })),
                set: (values, reply?) => {
                    Object.assign(saved, values);
                    const changes = Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }]));
                    queueMicrotask(() => {
                        reply?.();
                        storageChanges.forEach(listener => listener(changes, "local"));
                    });
                },
                remove: (key, reply) => {
                    delete saved[key];
                    queueMicrotask(() => {
                        reply();
                        storageChanges.forEach(listener => listener({ [key]: { newValue: undefined } }, "local"));
                    });
                },
            },
        },
    };

    const fetchFixture = async (url: string) => {
        const parsed = new URL(url);
        if (parsed.pathname.endsWith("/view")) {
            return Response.json({ code: 0, data: { title: "测试视频", pages: [
                { page: 1, cid: 111, duration: 780 }, { page: 2, cid: 222, duration: 780 },
            ] } });
        }
        const cid = parsed.searchParams.get("oid");
        const index = parsed.searchParams.get("segment_index");
        requested.push(`${cid}:${index ?? "xml"}`);
        if (parsed.pathname === "/x/v1/dm/list.so") {
            const xml = cid === "111"
                ? '<i><d p="154,1,25,0,0,0,x,1">448号航班</d><d p="155,1,25,0,0,0,y,2">449国道</d></i>'
                : "<i/>";
            return new Response(xml);
        }
        if (useXml || missingOnce === `${cid}:${index}` && requested.filter(key => key === missingOnce).length === 1) {
            return new Response(null, { status: 502 });
        }
        const added = recoveredSegments.get(`${cid}:${index}`) ?? [];
        const entries: [number, string][] = cid !== "111" ? (index === "1" ? otherParts.get(cid) ?? [] : []) :
            index === "1" ?
            [[100000, "空降7:20"], [101000, "跳过7:20"], [154000, "449国道施工完毕通车"],
                [154000, "4点47"], [158000, "448号航班即将起飞！"], [195000, "坐地铁 612"], ...(otherParts.get("111") ?? [])] :
            index === "3" ? [[735000, "广告 12:10–12:40"]] : [];
        return new Response(Uint8Array.from(protobuf([...entries, ...added])).buffer);
    };

    runInNewContext(readFileSync(extensionDir + "/js/background.js", "utf8"), {
        chrome, fetch: fetchFixture, AbortController, Response, URLSearchParams, TextDecoder, Uint8Array, setTimeout, clearTimeout,
    });
    win.chrome = chrome;
    Object.defineProperty(win.crypto, "randomUUID", { value: randomUUID });
    win.ResizeObserver = class { observe() {} disconnect() {} };
    const video = win.document.querySelector("video");
    const stage = win.document.querySelector("#bilibili-player");
    const sidebar = win.document.querySelector("#danmukuBox");
    const title = win.document.querySelector(".video-title");
    title.getBoundingClientRect = () => ({ left: 0, right: 120, top: 78, bottom: 108, width: 120, height: 30 });
    title.parentElement.getBoundingClientRect = () => ({ left: 0, right: 730, top: 78, bottom: 108, width: 730, height: 30 });
    win.document.querySelector(".bili-header__bar").getBoundingClientRect = () => ({ top: 0, bottom: 56 });
    stage.getBoundingClientRect = () => ({ left: 0, right: 730, top: 0, bottom: 480, width: 730 });
    let sideBySide = true;
    sidebar.getBoundingClientRect = () => sideBySide
        ? { left: 746, right: 1050, top: 100, width: 304 }
        : { left: 0, right: 730, top: 505, width: 730 };
    let paused = true;
    let time = 0;
    Object.defineProperties(video, {
        duration: { get: () => 780 },
        readyState: { get: () => 4 },
        paused: { get: () => paused },
        currentTime: {
            get: () => time,
            set: value => { time = value; video.dispatchEvent(new win.Event("seeking")); },
        },
        currentSrc: { get: () => "fixture:reused-source" },
    });
    video.play = async () => {
        if (paused) {
            paused = false;
            video.dispatchEvent(new win.Event("play"));
            if (!paused) video.dispatchEvent(new win.Event("playing"));
        }
    };
    video.pause = () => {
        if (!paused) {
            paused = true;
            video.dispatchEvent(new win.Event("pause"));
        }
    };
    let playerPart = { p: 1, cid: 111 };
    win.player = { getManifest: () => ({ ...playerPart, bvid: "BV1xx411c7mD" }) };
    win.postMessage = data => {
        queueMicrotask(() => win.dispatchEvent(new win.MessageEvent("message", { data, source: win })));
    };
    win.TextDecoder = TextDecoder;
    let nativeEntries = earlyNative;
    const nativeFetch = () => Promise.resolve(new Response(Uint8Array.from(protobuf(nativeEntries)).buffer));
    win.fetch = nativeFetch;
    const nativeUrl = (cid: number, index: number) =>
        `https://api.bilibili.com/x/v2/dm/wbi/web/seg.so?type=1&oid=${cid}&segment_index=${index}`;
    const openedNativeLists: number[] = [];
    const closedNativeLists: number[] = [];
    const nativeTail = new Map<number, () => void>();
    if (nativeLists) {
        let openCid: number | undefined;
        win.player.auxiliary = {
            isTabListOpen: () => openCid === playerPart.cid,
            openTabList() {
                const { cid } = playerPart;
                openCid = cid;
                openedNativeLists.push(cid);
                const entries = nativeLists[cid] ?? [];
                const send = (index: number, start: number, end: number, pull = "") => {
                    nativeEntries = entries.filter(([time]) => time >= start && time < end);
                    return win.fetch(nativeUrl(cid, index) + pull);
                };
                void send(1, 0, 120000, "&pull_mode=1&ps=0&pe=120000");
                void send(2, 360000, 720000);
                void send(3, 720000, 1080000);
                nativeTail.set(cid, () => void send(1, 120000, 360000, "&pull_mode=1&ps=120000&pe=360000"));
            },
            closeTabList() {
                if (openCid !== undefined) closedNativeLists.push(openCid);
                openCid = undefined;
                sidebar.querySelector(".danmaku-info-row")?.remove();
            },
        };
    }
    type NativeXhr = XMLHttpRequest & { finish: (address: string, body: ArrayBuffer) => void };
    win.XMLHttpRequest = class extends win.EventTarget {
        status = 0;
        responseURL = "";
        responseType = "";
        response: ArrayBuffer;
        open() {}
        finish(address: string, body: ArrayBuffer) {
            this.status = 200;
            this.responseURL = address;
            this.response = body;
            this.dispatchEvent(new win.Event("load"));
        }
    };
    win.eval(readFileSync(extensionDir + "/js/document.js", "utf8"));
    for (const entry of earlyNative) {
        nativeEntries = [entry];
        void win.fetch(nativeUrl(111, 2) + "&pull_mode=1");
    }
    win.eval(readFileSync(extensionDir + "/js/content.js", "utf8"));
    const shadow = () => win.document.querySelector("[data-danmaku-air]")?.shadowRoot as ShadowRoot | undefined;
    const choose = (label: string | RegExp) => {
        const buttons = [...win.document.querySelectorAll(".danmaku-air-trigger, .danmaku-air-title-toast button"),
            ...(shadow()?.querySelectorAll("button") ?? [])];
        const target = buttons.find(button => !button.closest("[hidden]") &&
            (typeof label === "string" ? button.textContent === label : label.test(button.textContent)));
        if (!target) throw new Error("Missing button: " + label);
        target.click();
    };
    const marks = (state: string) => win.document.querySelectorAll(`.danmaku-air-track [data-state="${state}"]`);
    function search(text: string) {
        const area = shadow()?.querySelector<HTMLDetailsElement>(".danmaku-search");
        if (!area) throw new Error("Missing danmaku search");
        const input = area.querySelector("input");
        area.open = true;
        input.value = text;
        input.dispatchEvent(new win.Event("input", { bubbles: true }));
        return { area, input, results: () => [...area.querySelectorAll("li")].map(row => row.textContent) };
    }
    return { win, video, requested, saved, shadow, choose, chrome, marks, otherParts, search, recoveredSegments,
        openedNativeLists, closedNativeLists, nativeTail,
        settingsOpened: () => openedSettings,
        nativeFetch(cid: number, index: number, entries: [number, string][]) {
            nativeEntries = entries;
            return win.fetch(nativeUrl(cid, index));
        },
        nativeXhr(cid: number, index: number, entries: [number, string][]) {
            const address = nativeUrl(cid, index);
            const xhr = new win.XMLHttpRequest() as NativeXhr;
            xhr.open("GET", address);
            xhr.responseType = "arraybuffer";
            xhr.finish(address, Uint8Array.from(protobuf(entries)).buffer);
        },
        setPlayerPart(p: number, cid: number) { playerPart = { p, cid }; },
        advancePlayback(to: number) { time = to; video.dispatchEvent(new win.Event("timeupdate")); },
        placeSidebarBelow() { sideBySide = false; win.dispatchEvent(new win.Event("popstate")); },
    };
}

describe("Packaged extension and playback flow", () => {
    test("merges early and late native segment responses into search and detection for the active CID", async () => {
        const env = startFixture(false, {}, false, undefined, [[410000, "播放器先收到的暗号"], [411000, "先收到的另一条"]]);
        try {
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")));
            expect(env.search("先收到").results()).toEqual(["6:50播放器先收到的暗号创建规则", "6:51先收到的另一条创建规则"]);
            const { input, results } = env.search("9:10");
            expect(results()).toEqual([]);
            await env.nativeFetch(222, 2, [[415000, "广告 7:00–9:10"]]);
            const response = await env.nativeFetch(111, 2, [[420000, "广告 7:00–9:10"]]);
            expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
            env.nativeXhr(111, 2, [[431000, "XHR 弹幕 9:10"]]);
            await waitFor(() => results().length === 2 && env.shadow()?.textContent.includes("7:00 → 9:10"),
                "updates both active search and suggestions from native requests");
            expect(input.value).toBe("9:10");
            expect(results()).toEqual(["7:00广告 7:00–9:10创建规则", "7:11XHR 弹幕 9:10创建规则"]);
            expect(env.shadow()?.textContent).toContain("7:00 → 9:10");
        } finally {
            env.win.close();
        }
    });

    test("finds the full native list text and refreshes rendered results without carrying rows into a new part", async () => {
        const env = startFixture();
        try {
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")));
            expect(env.search("片场见").results()).toEqual(["9:10片场见创建规则"]);
            const { results } = env.search("后来出现");
            const row = env.win.document.querySelector(".danmaku-info-row");
            const text = row.querySelector(".danmaku-info-danmaku");
            text.title = "后来出现";
            await waitFor(() => results().length === 1, "newly mounted comments in open search");
            expect(results()).toEqual(["9:10后来出现创建规则"]);
            env.win.history.pushState({}, "", "?p=2");
            env.setPlayerPart(2, 222);
            env.win.dispatchEvent(new env.win.Event("popstate"));
            env.video.dispatchEvent(new env.win.Event("loadedmetadata"));
            env.chrome.runtime.sendMessage({ message: "danmaku/open", tab: "review" }, () => undefined);
            await waitFor(() => env.requested.includes("222:3") && Boolean(env.shadow()?.querySelector(".danmaku-search")));
            expect(env.search("后来出现").results()).toEqual([]);
            text.title = "后来出现的新分 P 弹幕";
            expect(env.search("后来出现").results()).toEqual(["9:10后来出现的新分 P 弹幕创建规则"]);
        } finally {
            env.win.close();
        }
    });

    test("retries a missed segment before making its comments searchable", async () => {
        const env = startFixture(false, {}, false, "111:2");
        try {
            env.recoveredSegments.set("111:2", [[450000, "重试后恢复"]]);
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")));
            expect(env.requested.filter(key => key === "111:2")).toHaveLength(2);
            expect(env.requested).not.toContain("111:xml");
            expect(env.shadow()?.textContent).toContain("已读取 3/3 个分段");
            expect(env.search("重试后恢复").results()).toEqual(["7:30重试后恢复创建规则"]);
            expect(env.shadow()?.textContent).not.toContain("补扫弹幕");
        } finally {
            env.win.close();
        }
    });

    test("automatically waits for both native pulls and reads offscreen comments for each part", async () => {
        const env = startFixture(true, {}, false, undefined, [], {
            111: [[125000, "广告 2:05–3:31"], [689000, "第一集列表外的原文"]],
            222: [[162000, "广告 2:42–3:57"], [683000, "第二集列表外的原文"]],
        });
        try {
            await env.video.play();
            await waitFor(() => env.openedNativeLists.includes(111) && env.requested.includes("111:xml"));
            expect(env.video.paused).toBe(true);
            expect(env.shadow()?.querySelector(".danmaku-search")).toBeFalsy();
            env.nativeTail.get(111)();
            await waitFor(() => env.shadow()?.textContent.includes("2:05 → 3:31"));
            expect(env.closedNativeLists).toEqual([111]);
            expect(env.shadow()?.textContent).toContain("已读取 3/3 个分段");
            expect(env.search("列表外").results()).toEqual(["11:29第一集列表外的原文创建规则"]);
            expect(env.search("片场见").results()).toEqual(["9:10片场见创建规则"]);
            env.choose("完整播放");

            env.win.history.pushState({}, "", "?p=2");
            env.win.dispatchEvent(new env.win.Event("popstate"));
            await waitFor(() => env.requested.includes("222:xml"));
            expect(env.openedNativeLists).toEqual([111]);
            env.setPlayerPart(2, 222);
            env.video.dispatchEvent(new env.win.Event("loadedmetadata"));
            await waitFor(() => env.openedNativeLists.includes(222));
            env.nativeTail.get(222)();
            await waitFor(() => env.shadow()?.textContent.includes("2:42 → 3:57"));
            expect(env.openedNativeLists).toEqual([111, 222]);
            expect(env.closedNativeLists).toEqual([111, 222]);
            expect(env.search("列表外").results()).toEqual(["11:23第二集列表外的原文创建规则"]);
        } finally {
            env.win.close();
        }
    });

    test("leaves a danmaku list that the viewer opened visible when the scan ends", async () => {
        const env = startFixture(false, {}, false, undefined, [], { 111: [] });
        try {
            env.win.player.auxiliary.openTabList();
            env.nativeTail.get(111)();
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")));
            expect(env.openedNativeLists).toEqual([111]);
            expect(env.closedNativeLists).toEqual([]);
            expect(env.win.player.auxiliary.isTabListOpen()).toBe(true);
        } finally {
            env.win.close();
        }
    });

    test("leaves the server-rendered app intact until the site takes over its DOM", async () => {
        const env = startFixture(false, {}, true);
        try {
            const doc = env.win.document;
            const app = doc.querySelector("#app");
            const nativeMarkup = app.innerHTML;
            await env.video.play();
            await waitFor(() => doc.readyState === "complete" && env.requested.includes("111:3"));
            env.win.dispatchEvent(new env.win.Event("popstate"));
            expect(app.innerHTML).toBe(nativeMarkup);
            expect(env.video.paused).toBe(true);

            app.removeAttribute("data-server-rendered");
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")));
            expect(app.querySelector(".bpx-player-control-bottom-right .danmaku-air-trigger")).toBeTruthy();
            expect(env.marks("candidate")).toHaveLength(2);
            expect(app.querySelector(".bili-header__bar")?.textContent).toBe("B 站导航");
            env.choose(/^按所选跳过/);
            expect(env.video.paused).toBe(false);
        } finally {
            env.win.close();
        }
    });

    test("scans all blocks, waits for active consent, applies a selected interval, and can undo it", async () => {
        const env = startFixture();
        try {
            await env.video.play();
            expect(env.video.paused).toBe(true);
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("12:10 → 12:40")));
            expect(env.requested.slice().sort()).toEqual(["111:1", "111:2", "111:3"]);
            expect(env.shadow()?.querySelector("style")?.textContent).toContain("--dan-accent");
            expect(env.shadow()?.textContent).toContain("2:34 → 4:48");
            expect(env.marks("candidate")).toHaveLength(2);
            expect(parseFloat(env.marks("candidate")[0].style.left)).toBeCloseTo(100 * 154 / 780);
            const checkboxes = env.shadow()?.querySelectorAll<HTMLInputElement>(".card input[type=checkbox]");
            checkboxes[1].click();
            expect(env.marks("candidate")).toHaveLength(1);
            env.choose(/^按所选跳过/);
            expect(env.marks("approved")).toHaveLength(1);
            expect(env.video.paused).toBe(false);
            env.video.currentTime = 155;
            env.advancePlayback(156);
            expect(env.video.currentTime).toBe(156);
            expect(env.marks("skipped")).toHaveLength(0);
            env.video.currentTime = 153;
            env.advancePlayback(155);
            expect(env.video.currentTime).toBe(288);
            expect(env.marks("skipped")).toHaveLength(1);
            env.choose("撤销");
            expect(env.video.currentTime).toBe(155);
            expect(env.marks("skipped")).toHaveLength(0);
            env.video.currentTime = 738;
            expect(env.video.currentTime).toBe(738);
        } finally {
            env.win.close();
        }
    });

    test("persists a checked interval by CID and does not offer it in another part", async () => {
        const env = startFixture();
        try {
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")), "first part suggestions");
            env.choose("保存为本集规则");
            await waitFor(() => Object.values(env.saved).some((value: { cid?: string }) => value.cid === "111"), "saved interval");
            env.win.history.pushState({}, "", "?p=2");
            env.video.dispatchEvent(new env.win.Event("loadstart"));
            env.video.dispatchEvent(new env.win.Event("loadedmetadata"));
            await env.video.play();
            await waitFor(() => env.requested.includes("222:3") && !env.video.paused, "second part scan and playback");
            expect(env.shadow()?.textContent).not.toContain("2:34 → 4:48");
            expect(env.marks("candidate")).toHaveLength(0);
            env.chrome.runtime.sendMessage({ message: "danmaku/open", tab: "review" }, () => undefined);
            await waitFor(() => Boolean(env.shadow()), "open player panel");
            env.chrome.storage.local.set({ danmakuEnabled: false });
            await waitFor(() => env.shadow()?.textContent.includes("弹幕空降已关闭"), "disabled player");
            expect(env.win.document.querySelectorAll(".danmaku-air-trigger")).toHaveLength(1);
            env.chrome.storage.local.set({ danmakuEnabled: true });
            await waitFor(() => env.requested.filter(url => url === "222:3").length === 2, "re-enabled player");
        } finally {
            env.win.close();
        }
    });

    test("keeps settings accessible when playback has opened an empty new part's review", async () => {
        const env = startFixture(false, {}, false, undefined, [], { 111: [], 222: [] });
        try {
            await waitFor(() => env.nativeTail.has(111));
            env.nativeTail.get(111)();
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")));
            env.choose("完整播放");
            env.video.pause();

            env.setPlayerPart(2, 222);
            env.win.history.pushState({}, "", "?p=2");
            env.win.dispatchEvent(new env.win.Event("popstate"));
            env.video.dispatchEvent(new env.win.Event("loadedmetadata"));
            await env.video.play();
            await waitFor(() => env.nativeTail.has(222));
            const trigger = env.win.document.querySelector(".danmaku-air-trigger");
            expect(trigger.getAttribute("aria-expanded")).toBe("true");
            expect(env.video.paused).toBe(true);

            env.nativeTail.get(222)();
            await waitFor(() => trigger.dataset.loading === "false" && !env.video.paused);
            expect(trigger.getAttribute("aria-expanded")).toBe("true");
            expect(env.shadow()?.textContent).not.toContain("2:34 → 4:48");
            env.choose("设置");
            expect(env.shadow()?.querySelector(".player-settings")?.hasAttribute("hidden")).toBe(false);
        } finally {
            env.win.close();
        }
    });

    test.each(["before", "after"])("offers the new part when its CID changes %s navigation on reused media", async order => {
        const env = startFixture();
        try {
            env.otherParts.set("222", [[306000, "广告 5:08–5:55"]]);
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")));
            env.choose("完整播放");
            expect(env.video.paused).toBe(false);

            if (order === "before") env.setPlayerPart(2, 222);
            env.win.history.pushState({}, "", "?p=2");
            await waitFor(() => env.requested.includes("222:3"), "second part scan");
            if (order === "after") {
                expect(env.shadow()).toBeUndefined();
                expect(env.video.paused).toBe(false);
                env.setPlayerPart(2, 222);
            }

            await waitFor(() => Boolean(env.shadow()?.textContent.includes("5:08 → 5:55")), "second part review");
            expect(env.video.paused).toBe(true);
            expect(env.shadow().textContent).not.toContain("2:34 → 4:48");
            expect(env.marks("candidate")).toHaveLength(1);
            env.choose(/^按所选跳过/);
            expect(env.video.paused).toBe(false);
            env.advancePlayback(309);
            expect(env.video.currentTime).toBe(355);
        } finally {
            env.win.close();
        }
    });

    test("uses a saved start even when nearby hints point to the same landing", async () => {
        const env = startFixture(false, {
            danmakuAutoApprove: true,
            "danmakuInterval:adjusted": { id: "adjusted", cid: "111", title: "测试视频", start: 160, end: 289 },
        });
        try {
            await waitFor(() => env.marks("approved").length === 2);
            await env.video.play();
            env.advancePlayback(155);
            expect(env.video.currentTime).toBe(155);
            env.advancePlayback(160);
            expect(env.video.currentTime).toBe(289);
        } finally {
            env.win.close();
        }
    });

    test("manages keyword rules in the packaged options page and uses them in the player", async () => {
        const env = startFixture();
        const options = new JSDOM(readFileSync(extensionDir + "/danmaku/options.html", "utf8"), {
            url: "chrome-extension://fixture/danmaku/options.html",
            runScripts: "outside-only",
        }).window;
        try {
            options.chrome = env.chrome;
            Object.defineProperty(options.crypto, "randomUUID", { value: randomUUID });
            options.eval(readFileSync(extensionDir + "/js/options.js", "utf8"));
            await waitFor(() => options.document.querySelector("#default-rules")?.textContent.includes("样例暗号"));
            expect(options.document.querySelector("#builtin-words").value).toContain("空降");
            expect(options.document.querySelector("#rules").textContent).not.toContain("样例暗号");
            options.document.querySelector("#keyword").value = "地铁";
            options.document.querySelector("#rule-form").dispatchEvent(new options.Event("submit", { cancelable: true }));
            await waitFor(() => options.document.querySelector("#rules").textContent.includes("地铁"), "saved keyword");
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")), "first review");
            env.choose("×");
            env.choose("弹幕空降");
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("3:15 → 6:12")), "custom rule suggestion");
            options.document.querySelector("#rules button.button.danger").click();
            await waitFor(() => !options.document.querySelector("#rules").textContent.includes("地铁"), "removed keyword");
            const automatic = options.document.querySelector("#auto-approve");
            expect(automatic.checked).toBe(false);
            automatic.click();
            await waitFor(() => env.saved.danmakuAutoApprove === true, "saved auto-approval setting");
        } finally {
            options.close();
            env.win.close();
        }
    });

    test("has a single native control, keeps settings in the side column, and falls below a wide player", async () => {
        const env = startFixture(false, { danmakuEnabled: false });
        try {
            const doc = env.win.document;
            await waitFor(() => Boolean(doc.querySelector(".danmaku-air-trigger")));
            const control = doc.querySelector(".bpx-player-control-bottom-right .danmaku-air-trigger");
            expect(control.textContent).toBe("弹幕空降");
            expect(control.classList.contains("bpx-player-ctrl-btn")).toBe(true);
            expect(env.win.getComputedStyle(control).alignSelf).toBe("flex-start");
            expect(doc.querySelectorAll(".danmaku-air-trigger")).toHaveLength(1);
            expect(doc.querySelector("[data-danmaku-air], .danmaku-air-under-player")).toBeNull();
            expect(doc.querySelector("#bili-header").innerHTML).toBe('<nav class="bili-header__bar">B 站导航</nav>');
            control.click();
            await waitFor(() => Boolean(env.shadow()?.querySelector<HTMLInputElement>("#enabled")?.disabled === false));
            expect(env.shadow().querySelector("#default-rules").textContent).toContain("样例暗号");
            expect(env.shadow().querySelector<HTMLTextAreaElement>("#builtin-words").value).toContain("跳过");
            expect(doc.querySelector("#danmukuBox [data-danmaku-air]")).toBeTruthy();
            expect(env.shadow().querySelector<HTMLInputElement>("#enabled").checked).toBe(false);
            expect(env.settingsOpened()).toBe(0);
            env.placeSidebarBelow();
            expect(doc.querySelector("#bilibili-player + .danmaku-air-under-player [data-danmaku-air]")).toBeTruthy();
            expect(env.shadow().querySelector<HTMLInputElement>("#enabled").checked).toBe(false);
            env.shadow().querySelector<HTMLInputElement>("#enabled").click();
            await waitFor(() => env.saved.danmakuEnabled === true && env.requested.includes("111:3"));
            expect(env.shadow().querySelector(".player-settings").hasAttribute("hidden")).toBe(false);
        } finally {
            env.win.close();
        }
    });

    test("edits and restores built-in word groups and immediately updates the review", async () => {
        const env = startFixture();
        try {
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")));
            env.choose("设置");
            const settings = env.shadow();
            const editor = settings.querySelector<HTMLDetailsElement>("#builtin-rules");
            editor.open = true;
            const select = editor.querySelector<HTMLSelectElement>("select");
            const words = editor.querySelector<HTMLTextAreaElement>("textarea");
            await waitFor(() => words.value.includes("空降"));
            select.value = "compactSuffixes";
            select.dispatchEvent(new env.win.Event("change"));
            expect(words.value).toContain("国道");
            words.value = "次列车\n次列车";
            words.dispatchEvent(new env.win.Event("input"));
            env.choose("保存词组");
            await waitFor(() => settings.textContent.includes("2:36 → 4:48"));
            expect(env.saved["danmakuBuiltIn:compactSuffixes"]).toEqual(["次列车"]);
            expect(words.value).toBe("次列车");
            env.choose("恢复默认");
            await waitFor(() => settings.textContent.includes("2:34 → 4:48") && words.value.includes("国道"));
            expect(env.saved["danmakuBuiltIn:compactSuffixes"]).toBeUndefined();
        } finally {
            env.win.close();
        }
    });

    test("previews imported words, confirms again if local rules change, then applies them", async () => {
        const env = startFixture();
        try {
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")));
            env.choose("设置");
            const settings = env.shadow();
            const file = settings.querySelector<HTMLInputElement>("#rule-import-file");
            const source = JSON.stringify({
                version: 1,
                builtIn: { compactSuffixes: ["次列车"] },
                rules: [{ id: "metro", keyword: "地铁", format: "compact", position: "before" }],
            });
            Object.defineProperty(file, "files", { value: [{ size: source.length, text: async () => source }] });
            file.dispatchEvent(new env.win.Event("change"));
            await waitFor(() => settings.querySelector("#rule-import-preview").textContent.includes("新增暗号"));
            expect(env.saved["danmakuHint:metro"]).toBeUndefined();
            env.chrome.storage.local.set({ "danmakuBuiltIn:compactSuffixes": ["国道"] });
            env.choose("确认导入");
            await waitFor(() => settings.textContent.includes("请核对新的预览"));
            expect(env.saved["danmakuBuiltIn:compactSuffixes"]).toEqual(["国道"]);
            env.choose("确认导入");
            await waitFor(() => settings.textContent.includes("已导入 2 项变更"));
            expect(env.saved["danmakuBuiltIn:compactSuffixes"]).toEqual(["次列车"]);
            expect(settings.querySelector("#rules").textContent).toContain("地铁");
            expect(settings.textContent).toContain("3:15 → 6:12");
        } finally {
            env.win.close();
        }
    });

    test("exports a chosen subset of shared defaults directly from the player settings", async () => {
        const env = startFixture(false, {
            danmakuAutoApprove: true,
            "danmakuHint:a": { id: "a", keyword: "地铁", format: "compact" },
            "danmakuInterval:b": { id: "b", cid: "111", title: "选段", start: 12, end: 24 },
        });
        try {
            let content: Promise<string>;
            let filename: string;
            env.win.Blob = Blob;
            env.win.URL.createObjectURL = (blob: Blob) => {
                content = blob.text();
                return "blob:https://www.bilibili.com/test";
            };
            env.win.URL.revokeObjectURL = () => undefined;
            env.win.HTMLAnchorElement.prototype.click = function () { filename = this.download; };
            await waitFor(() => Boolean(env.win.document.querySelector(".danmaku-air-trigger")));
            env.choose("弹幕空降");
            env.choose("设置");
            await waitFor(() => Boolean(env.shadow().querySelector("#rules")?.textContent.includes("地铁")));
            env.choose("下载 default-rules.json");
            expect(filename).toBe("default-rules.json");
            expect(JSON.parse(await content)).toEqual({
                version: 1,
                builtIn: packagedRules.builtIn,
                rules: [...packagedRules.rules, { id: "a", keyword: "地铁", format: "compact" }],
                intervals: [],
            });
            const picks = env.shadow().querySelectorAll<HTMLInputElement>(".rule-export-choice input");
            picks[0].click();
            picks[1].click();
            env.choose("下载 default-rules.json");
            expect(JSON.parse(await content)).toEqual({
                version: 1,
                builtIn: packagedRules.builtIn,
                rules: [],
                intervals: [{ id: "b", cid: "111", title: "选段", start: 12, end: 24 }],
            });
        } finally {
            env.win.close();
        }
    });

    test("learns a new hint from right clicking a floating comment that cannot receive pointer events", async () => {
        const env = startFixture();
        try {
            await waitFor(() => env.marks("candidate").length === 2);
            env.choose("完整播放");
            env.video.currentTime = 194;
            const area = env.win.document.querySelector(".bili-danmaku-x-dm");
            area.style.pointerEvents = "none";
            area.getBoundingClientRect = () => ({ x: 12, y: 22, width: 178, height: 30 });
            const click = new env.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 30 });
            env.video.dispatchEvent(click);
            expect(click.defaultPrevented).toBe(true);
            const editor = env.shadow().querySelector('section[aria-label="创建弹幕规则"]') as HTMLElement;
            expect(editor.hidden).toBe(false);
            expect(editor.textContent).toContain("612号电梯直达");
            expect(editor.querySelector<HTMLInputElement>(".time-fields input")?.value).toBe("3:14");
            const textBoxes = editor.querySelectorAll<HTMLInputElement>('input[type="text"]');
            expect(textBoxes[1].value).toBe("6:12");
            expect(textBoxes[2].value).toBe("号电梯");
            editor.querySelector("form").dispatchEvent(new env.win.Event("submit", { cancelable: true }));
            await waitFor(() => Object.values(env.saved).some((item: { keyword?: string }) => item.keyword === "号电梯"));
            await waitFor(() => editor.hidden);
            expect(env.shadow().textContent).toContain("3:14 → 6:12");
            env.video.currentTime = 195;
            expect(env.video.currentTime).toBe(195);
            const outside = new env.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 250, clientY: 90 });
            env.video.dispatchEvent(outside);
            expect(outside.defaultPrevented).toBe(false);
        } finally {
            env.win.close();
        }
    });

    test("a saved keyword identifies its adjacent time on entry without teaching the comment", async () => {
        const env = startFixture(false, {
            "danmakuHint:good": { id: "good", keyword: "是个好", format: "compact" },
        });
        try {
            env.otherParts.set("111", [[228000, "528是个好数字，旁边的钟到了6:12"]]);
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("3:48 → 5:28")));
            expect(env.marks("candidate")).toHaveLength(3);
            expect(env.shadow().textContent).not.toContain("3:48 → 6:12");
        } finally {
            env.win.close();
        }
    });

    test("saves and jumps to an edited destination from a right-clicked comment", async () => {
        const env = startFixture();
        try {
            await waitFor(() => env.marks("candidate").length === 2);
            env.choose("完整播放");
            env.video.currentTime = 194;
            const row = env.win.document.querySelector(".danmaku-info-row");
            row.querySelector("time").textContent = "3:15";
            const comment = row.querySelector(".danmaku-info-danmaku");
            comment.setAttribute("title", "612号电梯直达");
            comment.dispatchEvent(new env.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            const editor = env.shadow().querySelector('section[aria-label="创建弹幕规则"]');
            const end = editor.querySelectorAll<HTMLInputElement>(".time-fields input")[1];
            const jump = [...editor.querySelectorAll("button")].find(button => button.textContent === "保存并跳转");
            expect(jump.disabled).toBe(false);
            end.value = "1:00";
            end.dispatchEvent(new env.win.Event("input"));
            expect(jump.disabled).toBe(true);
            end.value = "6:15";
            end.dispatchEvent(new env.win.Event("input"));
            expect(jump.disabled).toBe(false);
            jump.click();
            await waitFor(() => env.video.currentTime === 375 || Boolean(editor.querySelector(".status.error")),
                "seek to the saved destination");
            expect(editor.querySelector(".status.error")?.textContent).toBeUndefined();
            expect(env.video.currentTime).toBe(375);
            expect(Object.values(env.saved)).toEqual(expect.arrayContaining([
                expect.objectContaining({ cid: "111", start: 195, end: 375 }),
                expect.objectContaining({ keyword: "号电梯", position: "after" }),
            ]));
            expect(env.video.paused).toBe(false);
            expect(env.shadow().textContent).toContain("已保存规则并跳到 6:15");
            env.choose("撤销");
            expect(env.video.currentTime).toBe(194);
        } finally {
            env.win.close();
        }
    });

    test("uses the native list posting time for a phrase without digits", async () => {
        const env = startFixture();
        try {
            await waitFor(() => env.marks("candidate").length === 2);
            const row = env.win.document.querySelector(".danmaku-info-danmaku");
            row.dispatchEvent(new env.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            const editor = env.shadow().querySelector('section[aria-label="创建弹幕规则"]') as HTMLElement;
            expect(editor.querySelector("time").textContent).toBe("9:10");
            expect(editor.textContent).toContain("片场见");
            const role = editor.querySelector("select");
            role.value = "end";
            role.dispatchEvent(new env.win.Event("change"));
            editor.querySelector("form").dispatchEvent(new env.win.Event("submit", { cancelable: true }));
            await waitFor(() => Object.values(env.saved).some((item: { format?: string }) => item.format === "end"));
        } finally {
            env.win.close();
        }
    });

    test("automatically approves, respects an early seek, and puts the skip notification by the title", async () => {
        const env = startFixture(false, { danmakuAutoApprove: true });
        try {
            const doc = env.win.document;
            env.video.currentTime = 155;
            await waitFor(() => env.marks("approved").length === 2);
            expect(env.shadow()).toBeUndefined();
            expect(env.video.paused).toBe(true);
            expect(doc.querySelector(".danmaku-air-title-toast")).toBeNull();
            await env.video.play();
            expect(env.video.paused).toBe(false);
            const notice = doc.querySelector("body > .danmaku-air-title-toast");
            expect(notice?.querySelector("[role=status]")?.textContent).toBe("已自动同意跳过 2 个区间");
            const evidence = notice?.querySelector(".danmaku-air-toast-evidence")?.textContent;
            expect(evidence).toContain("449国道施工完毕通车");
            expect(evidence).toContain("广告 12:10–12:40");
            env.video.pause();
            await env.video.play();
            expect(doc.querySelector("body > .danmaku-air-title-toast")).toBe(notice);
            env.advancePlayback(156);
            expect(env.video.currentTime).toBe(156);
            env.advancePlayback(288);
            env.video.currentTime = 153;
            env.advancePlayback(155);
            expect(env.video.currentTime).toBe(288);
            expect(doc.querySelector("body > .danmaku-air-title-toast [role=status]")?.textContent)
                .toBe("已自动跳过 2:35 → 4:48");
            const skipEvidence = doc.querySelector(".danmaku-air-title-toast .danmaku-air-toast-evidence")?.textContent;
            expect(skipEvidence).toContain("449国道施工完毕通车");
            expect(skipEvidence).not.toContain("广告 12:10–12:40");
            expect(doc.querySelector(".video-title").innerHTML).toBe("测试视频");
            expect(doc.querySelector("#bili-header").innerHTML).toBe('<nav class="bili-header__bar">B 站导航</nav>');
            expect(env.shadow()).toBeUndefined();
            env.choose("撤销");
            expect(doc.querySelector(".danmaku-air-title-toast")).toBeNull();
            expect(env.video.currentTime).toBe(155);
            env.choose("弹幕空降");
            env.choose("取消本次跳过");
            env.video.currentTime = 729;
            env.advancePlayback(738);
            expect(env.video.currentTime).toBe(738);
            expect(env.marks("approved")).toHaveLength(0);
            expect(env.marks("skipped")).toHaveLength(0);
        } finally {
            env.win.close();
        }
    });

    test("defaults to multiple ads and uses one selection in both review and automatic mode when switched on", async () => {
        const env = startFixture();
        try {
            await waitFor(() => env.marks("candidate").length === 2);
            env.choose("设置");
            const single = env.shadow().querySelector<HTMLInputElement>("#single-ad");
            await waitFor(() => !single.disabled);
            expect(single.checked).toBe(false);
            single.click();
            await waitFor(() => env.saved.danmakuSingleAd === true);
            env.choose("跳过建议");
            const boxes = () => [...(env.shadow()?.querySelectorAll<HTMLInputElement>(".card-head input") ?? [])];
            await waitFor(() => boxes().length === 2 && !boxes()[0].checked && boxes()[1].checked);
            boxes()[0].click();
            expect(boxes().map(box => box.checked)).toEqual([true, false]);
            env.chrome.storage.local.set({ danmakuAutoApprove: true });
            await waitFor(() => env.marks("approved").length === 1);
            await env.video.play();
            const notice = env.win.document.querySelector(".danmaku-air-title-toast");
            expect(notice?.textContent).toContain("已自动同意跳过 1 个区间");
            expect(notice?.textContent).toContain("广告 12:10–12:40");
            expect(notice?.textContent).not.toContain("449国道");
            env.advancePlayback(155);
            expect(env.video.currentTime).toBe(155);
        } finally {
            env.win.close();
        }
    });

    test("can cancel the automatic skips from the playback notice", async () => {
        const env = startFixture(false, { danmakuAutoApprove: true });
        try {
            await waitFor(() => env.marks("approved").length === 2);
            await env.video.play();
            env.choose("取消本次跳过");
            expect(env.win.document.querySelector(".danmaku-air-title-toast")).toBeNull();
            expect(env.marks("approved")).toHaveLength(0);
            env.advancePlayback(155);
            expect(env.video.currentTime).toBe(155);
            expect(env.saved.danmakuAutoApprove).toBe(true);
        } finally {
            env.win.close();
        }
    });

    test("updates future automatic skips after editing rules without reapplying an undone skip", async () => {
        const env = startFixture(false, { danmakuAutoApprove: true });
        try {
            await waitFor(() => env.marks("approved").length === 2);
            await env.video.play();
            env.chrome.storage.local.set({ "danmakuBuiltIn:compactSuffixes": ["次列车"] });
            await waitFor(() => Math.abs(parseFloat(env.marks("approved")[0]?.style.left) - 100 * 156 / 780) < 0.01);
            env.advancePlayback(155);
            expect(env.video.currentTime).toBe(155);
            env.advancePlayback(156);
            expect(env.video.currentTime).toBe(288);
            env.choose("撤销");
            expect(env.video.currentTime).toBe(156);
            env.chrome.storage.local.remove("danmakuBuiltIn:compactSuffixes", () => undefined);
            env.choose("弹幕空降");
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")));
            env.video.currentTime = 153;
            env.advancePlayback(155);
            expect(env.video.currentTime).toBe(155);
            expect(env.marks("approved")).toHaveLength(1);
        } finally {
            env.win.close();
        }
    });

    test("keeps an automatic intro skip queued until playback starts", async () => {
        const env = startFixture(false, {
            danmakuAutoApprove: true,
            "danmakuInterval:intro": { id: "intro", cid: "111", title: "片头", start: 0, end: 30 },
        });
        try {
            await waitFor(() => env.marks("approved").length === 3);
            expect(env.video.currentTime).toBe(0);
            expect(env.win.document.querySelector(".danmaku-air-title-toast")).toBeNull();
            await env.video.play();
            expect(env.video.currentTime).toBe(30);
            expect(env.win.document.querySelector(".danmaku-air-title-toast [role=status]")?.textContent)
                .toBe("已自动跳过 0:00 → 0:30");
        } finally {
            env.win.close();
        }
    });

    test("switches to automatic approval while waiting for the playback decision", async () => {
        const env = startFixture();
        try {
            await env.video.play();
            await waitFor(() => env.marks("candidate").length === 2);
            expect(env.video.paused).toBe(true);
            env.chrome.storage.local.set({ danmakuAutoApprove: true });
            await waitFor(() => env.marks("approved").length === 2 && !env.video.paused);
            expect(env.win.document.querySelector(".danmaku-air-title-toast [role=status]")?.textContent)
                .toBe("已自动同意跳过 2 个区间");
        } finally {
            env.win.close();
        }
    });

    test("shows degraded coverage from XML and respects a full-play decision", async () => {
        const env = startFixture(true);
        try {
            await env.video.play();
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("仅获取到部分弹幕")));
            expect(env.requested).toContain("111:xml");
            expect(env.shadow()?.textContent).toContain("448号航班");
            env.choose("完整播放");
            expect(env.video.paused).toBe(false);
            env.video.currentTime = 155;
            expect(env.video.currentTime).toBe(155);
        } finally {
            env.win.close();
        }
    });
});
