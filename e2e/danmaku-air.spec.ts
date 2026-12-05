import { test, expect, chromium, BrowserContext, Page } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const videoUrl = "https://www.bilibili.com/video/BV1xx411c7mD/";
const fixture = `
<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>弹幕测试视频</title>
<body><h1>弹幕测试视频</h1><div id="bilibili-player" style="width: 860px">
<div class="bpx-player-video-area" style="width:100%;height:470px;background:#101116;position:relative">
<video width="860" height="470"></video></div></div>
<script>
    const video = document.querySelector("video");
    let paused = true;
    let time = 0;
    Object.defineProperties(video, {
        duration: { get: () => 780 },
        readyState: { get: () => 4 },
        paused: { get: () => paused },
        currentTime: {
            get: () => time,
            set: value => { time = value; video.dispatchEvent(new Event("seeking")); }
        },
        currentSrc: { get: () => "fixture:" + location.search }
    });
    video.play = async () => {
        if (paused) {
            paused = false;
            video.dispatchEvent(new Event("play"));
            if (!paused) video.dispatchEvent(new Event("playing"));
        }
    };
    video.pause = () => {
        if (!paused) {
            paused = true;
            video.dispatchEvent(new Event("pause"));
        }
    };
    window.changePart = () => {
        history.pushState({}, "", "?p=2");
        video.pause();
        video.currentTime = 0;
        video.dispatchEvent(new Event("loadstart"));
        video.dispatchEvent(new Event("loadedmetadata"));
        video.play();
    };
    setTimeout(() => video.play(), 100);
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
let extensionId: string;
let requests: string[];

test.beforeEach(async () => {
    profile = await mkdtemp(join(tmpdir(), "danmaku-air-"));
    const extension = resolve("dist");
    context = await chromium.launchPersistentContext(profile, {
        channel: "chromium",
        executablePath: process.env.DANMAKU_CHROMIUM,
        headless: true,
        chromiumSandbox: false,
        args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const sw = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    extensionId = new URL(sw.url()).hostname;
    page = context.pages()[0];
    requests = [];
    await context.route("https://www.bilibili.com/video/**", route => route.fulfill({ contentType: "text/html", body: fixture }));
    await context.route("https://api.bilibili.com/**", async route => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith("/view")) {
            await route.fulfill({ json: { code: 0, data: { title: "弹幕测试视频", pages: [
                { page: 1, cid: 1234, duration: 780 }, { page: 2, cid: 4321, duration: 780, part: "第二集" },
            ] } } });
            return;
        }
        const oid = url.searchParams.get("oid");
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

test("holds autoplay, scans across an empty block, reviews and undoes a skip", async () => {
    await page.goto(videoUrl);
    await expect(page.getByRole("heading", { name: "播放前确认跳过区间" })).toBeVisible();
    await expect.poll(() => page.locator("video").evaluate(video => video.paused)).toBe(true);
    expect(requests.slice().sort()).toEqual(["1234:1", "1234:2", "1234:3"]);
    const panel = page.getByRole("region", { name: "弹幕空降" });
    await panel.getByText("弹幕依据（3 条）").click();
    await expect(panel.getByText("449国道施工完毕通车")).toBeVisible();
    await expect(panel.getByText("2:34 → 4:48")).toBeVisible();
    await panel.getByRole("checkbox", { name: "12:10 → 12:40" }).uncheck();
    await panel.getByRole("button", { name: /按所选跳过/ }).click();
    await expect.poll(() => page.locator("video").evaluate(video => video.paused)).toBe(false);
    await page.locator("video").evaluate(video => { video.currentTime = 155; });
    await expect.poll(() => page.locator("video").evaluate(video => video.currentTime)).toBe(288);
    await page.getByRole("button", { name: "撤销" }).click();
    await expect.poll(() => page.locator("video").evaluate(video => video.currentTime)).toBe(155);
    await page.locator("video").evaluate(video => { video.currentTime = 738; });
    await expect.poll(() => page.locator("video").evaluate(video => video.currentTime)).toBe(738);
});

test("saves and manages rules locally, with no carryover to a different part", async () => {
    await page.goto(videoUrl);
    const panel = page.getByRole("region", { name: "弹幕空降" });
    await expect(panel.getByText("2:34 → 4:48")).toBeVisible();
    await panel.getByRole("button", { name: "保存为本集规则" }).first().click();
    await expect(panel.getByText("本集规则已保存。")).toBeVisible();
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/danmaku/options.html`);
    await expect(options.getByText("2:34 → 4:48 · CID 1234")).toBeVisible();
    await options.getByLabel("关键词").fill("地铁");
    await options.getByRole("button", { name: "添加规则" }).click();
    await expect(options.getByText("地铁", { exact: true })).toBeVisible();
    await options.getByRole("button", { name: "编辑" }).first().click();
    await options.getByLabel("关键词").fill("航站楼");
    await options.getByRole("button", { name: "保存修改" }).click();
    await expect(options.getByText("航站楼", { exact: true })).toBeVisible();
    await page.evaluate(() => (window as Window & { changePart: () => void }).changePart());
    await expect.poll(() => requests.includes("4321:3")).toBe(true);
    await expect.poll(() => page.locator("video").evaluate(video => video.paused)).toBe(false);
    await expect(panel.getByText("2:34 → 4:48")).not.toBeVisible();
    await options.getByRole("switch", { name: "启用弹幕空降" }).uncheck();
    await expect(page.getByRole("button", { name: "弹幕空降" })).not.toBeVisible();
    await options.getByRole("switch", { name: "启用弹幕空降" }).check();
    await expect(page.getByRole("button", { name: /弹幕空降/ })).toBeVisible();
});

test("uses partial XML evidence when segmented requests fail", async () => {
    await context.route("https://api.bilibili.com/x/v2/dm/web/seg.so?**", route => route.fulfill({ status: 502 }));
    await context.route("https://api.bilibili.com/x/v1/dm/list.so?**", route => route.fulfill({
        contentType: "application/xml",
        body: '<i><d p="154,1,25,0,0,0,x,1">448号航班</d><d p="155,1,25,0,0,0,y,2">449国道</d></i>',
    }));
    await page.goto(videoUrl);
    const panel = page.getByRole("region", { name: "弹幕空降" });
    await expect(panel.getByText("仅获取到部分弹幕，建议可能有遗漏。")).toBeVisible();
    await expect(panel.getByText("448号航班")).toBeVisible();
    await panel.getByRole("button", { name: "完整播放" }).click();
    await expect.poll(() => page.locator("video").evaluate(video => video.paused)).toBe(false);
    await page.locator("video").evaluate(video => { video.currentTime = 155; });
    await expect.poll(() => page.locator("video").evaluate(video => video.currentTime)).toBe(155);
});
