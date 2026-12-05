import { describe, expect, test } from "@jest/globals";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const { JSDOM } = require("jsdom");
const videoUrl = "https://www.bilibili.com/video/BV1xx411c7mD/";
const fixture = '<h1>测试视频</h1><div id="bilibili-player"><div class="bpx-player-video-area"><video></video></div></div>';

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

function startFixture(useXml = false) {
    const dom = new JSDOM(fixture, { url: videoUrl, runScripts: "outside-only" });
    const win = dom.window;
    const saved: Record<string, unknown> = {};
    const requested: string[] = [];
    const storageChanges = new Set<(changes: Record<string, { newValue: unknown }>, area: string) => void>();
    const messageListeners = new Set<(request, sender, reply) => boolean>();
    const chrome = {
        runtime: {
            id: "extension-fixture",
            getManifest: () => ({ manifest_version: 3 }),
            onMessage: { addListener: listener => messageListeners.add(listener) },
            sendMessage: (message, callback) => {
                const sender = { id: "extension-fixture", url: win.location.href };
                queueMicrotask(() => messageListeners.forEach(listener => listener(message, sender, callback)));
            },
        },
        storage: {
            onChanged: { addListener: listener => storageChanges.add(listener) },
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
            const xml = '<i><d p="154,1,25,0,0,0,x,1">448号航班</d><d p="155,1,25,0,0,0,y,2">449国道</d></i>';
            return new Response(xml);
        }
        if (useXml) return new Response(null, { status: 502 });
        if (cid !== "111" || index === "2") return new Response(new Uint8Array(0));
        const entries: [number, string][] = index === "1" ?
            [[154000, "449国道施工完毕通车"], [154000, "4点47"], [158000, "448号航班即将起飞！"], [195000, "坐地铁 612"]] :
            [[735000, "广告 12:10–12:40"]];
        return new Response(Uint8Array.from(protobuf(entries)).buffer);
    };

    runInNewContext(readFileSync("dist/js/background.js", "utf8"), {
        chrome, fetch: fetchFixture, AbortController, Response, URLSearchParams, TextDecoder, Uint8Array, setTimeout, clearTimeout,
    });
    win.chrome = chrome;
    Object.defineProperty(win.crypto, "randomUUID", { value: randomUUID });
    win.ResizeObserver = class { observe() {} disconnect() {} };
    const video = win.document.querySelector("video");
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
        currentSrc: { get: () => "fixture:" + win.location.search },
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
    win.eval(readFileSync("dist/js/content.js", "utf8"));
    const shadow = () => win.document.querySelector("[data-danmaku-air]")?.shadowRoot as ShadowRoot | undefined;
    const choose = (label: string | RegExp) => {
        const target = [...(shadow()?.querySelectorAll("button") ?? [])].find(button =>
            typeof label === "string" ? button.textContent === label : label.test(button.textContent));
        if (!target) throw new Error("Missing button: " + label);
        target.click();
    };
    return { win, video, requested, saved, shadow, choose, chrome };
}

describe("Packaged extension and playback flow", () => {
    test("scans all blocks, waits for active consent, applies a selected interval, and can undo it", async () => {
        const env = startFixture();
        try {
            await env.video.play();
            expect(env.video.paused).toBe(true);
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("12:10 → 12:40")));
            expect(env.requested.slice().sort()).toEqual(["111:1", "111:2", "111:3"]);
            expect(env.shadow()?.querySelector("style")?.textContent).toContain("--dan-accent");
            expect(env.shadow()?.textContent).toContain("2:34 → 4:48");
            const checkboxes = env.shadow()?.querySelectorAll<HTMLInputElement>(".card input[type=checkbox]");
            checkboxes[1].click();
            env.choose(/^按所选跳过/);
            expect(env.video.paused).toBe(false);
            env.video.currentTime = 155;
            expect(env.video.currentTime).toBe(288);
            env.choose("撤销");
            expect(env.video.currentTime).toBe(155);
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
            env.chrome.storage.local.set({ danmakuEnabled: false });
            await waitFor(() => !env.shadow(), "disabled player");
            env.chrome.storage.local.set({ danmakuEnabled: true });
            await waitFor(() => Boolean(env.shadow()), "re-enabled player");
        } finally {
            env.win.close();
        }
    });

    test("manages keyword rules in the packaged options page and uses them in the player", async () => {
        const env = startFixture();
        const options = new JSDOM(readFileSync("dist/danmaku/options.html", "utf8"), {
            url: "chrome-extension://fixture/danmaku/options.html",
            runScripts: "outside-only",
        }).window;
        try {
            options.chrome = env.chrome;
            Object.defineProperty(options.crypto, "randomUUID", { value: randomUUID });
            options.eval(readFileSync("dist/js/options.js", "utf8"));
            options.document.querySelector("#keyword").value = "地铁";
            options.document.querySelector("#rule-form").dispatchEvent(new options.Event("submit", { cancelable: true }));
            await waitFor(() => options.document.querySelector("#rules").textContent.includes("地铁"), "saved keyword");
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("2:34 → 4:48")), "first review");
            env.choose("×");
            env.choose("弹幕空降");
            await waitFor(() => Boolean(env.shadow()?.textContent.includes("3:15 → 6:12")), "custom rule suggestion");
            options.document.querySelector("#rules button.button.danger").click();
            await waitFor(() => !options.document.querySelector("#rules").textContent.includes("地铁"), "removed keyword");
        } finally {
            options.close();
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
