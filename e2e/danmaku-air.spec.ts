import { test, expect, chromium, BrowserContext, Locator, Page } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const videoUrl = "https://www.bilibili.com/video/BV1xx411c7mD/";
const mediaPath = "/__danmaku-test__/playback.webm";
const fixture = `
<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>弹幕测试视频</title>
<style>
    .bpx-player-control-bottom { --bpx-control-line-height: 22px; height: 35px; display: flex; background: #18191c; }
    .bpx-player-control-bottom-right { display: flex; }
    .bpx-player-ctrl-btn { height: 22px; line-height: 22px; }
</style>
<body><h1>弹幕测试视频</h1><main style="display:flex;gap:12px">
<div id="bilibili-player" style="flex:0 0 860px"><div class="bpx-player-container">
<div class="bpx-player-video-area" style="width:100%;height:470px;background:#101116;position:relative">
<video width="860" height="470" muted preload="auto"></video></div>
<div class="bpx-player-control-bottom"><div class="bpx-player-control-bottom-right">
<button class="bpx-player-ctrl-btn" type="button">720P</button></div></div>
</div></div><aside id="danmukuBox" style="flex:0 0 300px"></aside></main>
<script>
    const video = document.querySelector("video");
    window.player = {
        getManifest() {
            const secondPart = new URLSearchParams(location.search).get("p") === "2";
            return { bvid: "BV1xx411c7mD", p: secondPart ? 2 : 1, cid: secondPart ? 4321 : 1234 };
        },
    };
    // The extension runs in an isolated world. Use native media state shared
    // by both worlds, including real play, pause and seeking events.
    const clip = fetch("${mediaPath}").then(response => {
        if (!response.ok) throw new Error("Could not load playback fixture");
        return response.blob();
    });
    let clipUrl = "";
    async function loadClip() {
        const blob = await clip;
        if (clipUrl) URL.revokeObjectURL(clipUrl);
        clipUrl = URL.createObjectURL(blob);
        const listeners = new AbortController();
        try {
            const ready = new Promise((resolve, reject) => {
                video.addEventListener("loadedmetadata", resolve, { signal: listeners.signal });
                video.addEventListener("error", () => reject(new Error("Playback fixture is not playable")), { signal: listeners.signal });
            });
            video.src = clipUrl;
            await ready;
        } finally {
            listeners.abort();
        }
        video.playbackRate = 0.25;
    }

    for (const eventType of ["play", "pause"]) {
        video.addEventListener(eventType, () => {
            const key = eventType + "Events";
            video.dataset[key] = String(Number(video.dataset[key] ?? 0) + 1);
        });
    }

    window.changePart = async () => {
        video.pause();
        history.pushState({}, "", "?p=2");
        await loadClip();
    };
    loadClip().catch(error => { video.dataset.mediaError = error.message; });
</script></body></html>
`;

function varint(n: number): number[] {
    if (n < 128) return [n];
    return [(n & 127) | 128, ...varint(Math.floor(n / 128))];
}

function packet(entries: [number, string][]): Buffer {
    return Buffer.from(entries.flatMap(([progress, value]) => {
        const content = [...Buffer.from(value)];
        const field = [16, ...varint(progress), 24, 1, 58, ...varint(content.length), ...content];
        return [10, ...varint(field.length), ...field];
    }));
}

let context: BrowserContext;
let profile: string;
let page: Page;
let requests: string[];

test.beforeEach(async () => {
    profile = await mkdtemp(join(tmpdir(), "danmaku-air-"));
    const extension = resolve("dist-test");
    context = await chromium.launchPersistentContext(profile, {
        channel: "chromium",
        executablePath: process.env.DANMAKU_CHROMIUM,
        headless: true,
        chromiumSandbox: false,
        args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    if (!context.serviceWorkers().length) await context.waitForEvent("serviceworker");
    page = context.pages()[0];
    requests = [];
    await context.route("https://www.bilibili.com/video/**", route => route.fulfill({ contentType: "text/html", body: fixture }));
    // The local 13-minute VP8 clip keeps segment boundaries and seeks deterministic.
    await context.route(`https://www.bilibili.com${mediaPath}`, route => route.fulfill({
        contentType: "video/webm",
        path: resolve(__dirname, "fixtures/danmaku-playback.webm"),
    }));
    await context.route("https://api.bilibili.com/**", async route => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith("/view")) {
            await route.fulfill({ json: { code: 0, data: { title: "弹幕测试视频", pages: [
                { page: 1, cid: 1234, duration: 780 }, { page: 2, cid: 4321, duration: 780, part: "第二集" },
            ] } } });
            return;
        }
        const oid = url.searchParams.get("oid");
        if (url.pathname === "/x/v1/dm/list.so") {
            requests.push(`${oid}:xml`);
            await route.fulfill({ contentType: "application/xml", body: "<i/>" });
            return;
        }
        const index = url.searchParams.get("segment_index");
        requests.push(`${oid}:${index}`);
        const data: [number, string][] = oid !== "1234" ? []
            : index === "1" ? [[154000, "449国道施工完毕通车"], [154000, "4点47"], [158000, "448号航班即将起飞！"]]
            : index === "3" ? [[735000, "广告 12:10–12:40"]]
            : [];
        await route.fulfill({ contentType: "application/octet-stream", body: packet(data) });
    });
});

test.afterEach(async () => {
    await context?.close();
    if (profile) await rm(profile, { recursive: true, force: true });
});

async function startPlayback(video: Locator): Promise<void> {
    await video.evaluate((element: HTMLVideoElement) => {
        element.muted = true;
        // An expected pause by the extension can interrupt the pending play promise.
        void element.play().catch(error => {
            if (error.name !== "AbortError") element.dataset.mediaError = error.message;
        });
    });
}

async function openPlayer(): Promise<Locator> {
    await page.goto(videoUrl);
    const video = page.locator("video");
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.duration)).toBe(780);
    await startPlayback(video);
    return video;
}

async function expectPlaybackTime(video: Locator, time: number): Promise<void> {
    await expect.poll(() => video.evaluate((element: HTMLVideoElement, target) =>
        element.seeking ? Infinity : Math.abs(element.currentTime - target), time)).toBeLessThan(1);
}

test("holds autoplay, reviews a skip, honors manual seeking and can undo", async () => {
    const video = await openPlayer();
    await expect(page.locator("#danmukuBox").getByRole("heading", { name: "播放前确认跳过区间" })).toBeVisible();
    const controls = page.locator(".bpx-player-control-bottom-right");
    const trigger = controls.getByRole("button", { name: "弹幕空降", exact: true });
    await expect(trigger).toBeVisible();
    const triggerBox = await trigger.boundingBox();
    const nativeBox = await controls.getByRole("button", { name: "720P", exact: true }).boundingBox();
    expect(Math.abs(triggerBox.y + triggerBox.height / 2 - nativeBox.y - nativeBox.height / 2)).toBeLessThan(1);
    await expect(video).toHaveAttribute("data-play-events", "1");
    await expect(video).toHaveAttribute("data-pause-events", "1");
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
    expect(requests.slice().sort()).toEqual(["1234:1", "1234:2", "1234:3"]);
    const panel = page.getByRole("region", { name: "弹幕空降" });
    await panel.getByText("弹幕依据（3 条）").click();
    await expect(panel.getByText("449国道施工完毕通车")).toBeVisible();
    await expect(panel.getByText("2:34 → 4:48")).toBeVisible();
    await panel.getByRole("checkbox", { name: "12:10 → 12:40" }).uncheck();
    await panel.getByRole("button", { name: /按所选跳过/ }).click();
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
    await video.evaluate((element: HTMLVideoElement) => { element.currentTime = 155; });
    await expectPlaybackTime(video, 155);
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) =>
        !element.seeking && element.currentTime > 155.1 && element.currentTime < 157)).toBe(true);
    await video.evaluate((element: HTMLVideoElement) => { element.currentTime = 153.5; });
    await expectPlaybackTime(video, 288);
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expectPlaybackTime(video, 154);
    await video.evaluate((element: HTMLVideoElement) => { element.currentTime = 738; });
    await expectPlaybackTime(video, 738);
});

test("saves and manages rules locally, with no carryover to a different part", async () => {
    const video = await openPlayer();
    const panel = page.getByRole("region", { name: "弹幕空降" });
    await expect(panel.getByText("2:34 → 4:48")).toBeVisible();
    await panel.getByRole("button", { name: "保存为本集规则" }).first().click();
    await expect(panel.getByText("本集规则已保存。")).toBeVisible();
    const review = page.locator(".bpx-player-control-bottom-right").getByRole("button", { name: "弹幕空降", exact: true });
    await panel.getByRole("button", { name: "设置", exact: true }).click();
    await expect(panel.locator("#default-rules")).toContainText("样例暗号");
    await expect(panel.getByText("2:34 → 4:48 · CID 1234")).toBeVisible();
    await panel.getByLabel("关键词").fill("地铁");
    await panel.getByRole("button", { name: "添加规则" }).click();
    await expect(panel.getByText("地铁", { exact: true })).toBeVisible();
    await panel.locator("#rules").getByRole("button", { name: "编辑", exact: true }).click();
    await panel.getByLabel("关键词").fill("航站楼");
    await panel.getByRole("button", { name: "保存修改" }).click();
    await expect(panel.getByText("航站楼", { exact: true })).toBeVisible();
    expect(context.pages()).toHaveLength(1);
    await panel.getByRole("button", { name: "关闭面板" }).click();
    await page.evaluate(() => (window as typeof window & { changePart: () => Promise<void> }).changePart());
    await startPlayback(video);
    await expect.poll(() => requests.includes("4321:3")).toBe(true);
    await expect(review).toHaveAttribute("data-loading", "false");
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
    // Playback can open the review panel while the next part is loading.
    if (await review.getAttribute("aria-expanded") === "false") await review.click();
    await expect(panel.getByText("弹幕测试视频 · 第二集", { exact: true })).toBeVisible();
    await expect(panel.getByText("2:34 → 4:48")).not.toBeVisible();
    await panel.getByRole("button", { name: "设置", exact: true }).click();
    const enabled = panel.getByRole("switch", { name: "启用弹幕空降" });
    await enabled.uncheck();
    await expect(review).toBeVisible();
    await expect(enabled).not.toBeChecked();
    await enabled.check();
    await expect(enabled).toBeChecked();
    await expect(page.locator(".danmaku-air-trigger")).toHaveCount(1);
});

test("uses partial XML evidence when segmented requests fail", async () => {
    await context.route("https://api.bilibili.com/x/v2/dm/web/seg.so?**", route => route.fulfill({ status: 502 }));
    await context.route("https://api.bilibili.com/x/v1/dm/list.so?**", route => route.fulfill({
        contentType: "application/xml",
        body: '<i><d p="154,1,25,0,0,0,x,1">448号航班</d><d p="155,1,25,0,0,0,y,2">449国道</d></i>',
    }));
    const video = await openPlayer();
    const panel = page.getByRole("region", { name: "弹幕空降" });
    await expect(panel.getByText("仅获取到部分弹幕，建议可能有遗漏。")).toBeVisible();
    await expect(panel.getByText("448号航班")).toBeVisible();
    await panel.getByRole("button", { name: "完整播放" }).click();
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
    await video.evaluate((element: HTMLVideoElement) => { element.currentTime = 155; });
    await expectPlaybackTime(video, 155);
});
