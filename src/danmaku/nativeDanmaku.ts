import { getPlayerSurface } from "../player/PlayerSurface";
import { getFormattedTimeToSeconds } from "../utils/formating";
import { Danmaku, normalize } from "./detect";

const floatingComment = ".bili-danmaku-x-dm.bili-danmaku-x-show, .bpx-player-dm-item";
const listRow = ".dm-info-row, .danmaku-info-row, .bpx-player-dm-list-row, .danmaku-list [role='row'], .bpx-player-dm-wrap [data-dmid]";
const listText = ".dm-info-dm, .dm-info-content, .danmaku-info-danmaku, .bpx-player-dm-list-content, [data-danmaku-text]";
const listTime = ".dm-info-time, .danmaku-info-time, .bpx-player-dm-list-time, time, [data-danmaku-time]";

function readRow(row: Element): { text: string; time: number | null; id?: string } | null {
    const node = row.querySelector(listText);
    const text = (node?.getAttribute("data-danmaku-text") || node?.getAttribute("title") || node?.textContent)?.trim();
    if (!text || text.length > 220) return null;
    const clock = row.querySelector(listTime);
    const value = clock?.getAttribute("data-danmaku-time") ?? clock?.textContent?.trim();
    const time = typeof value === "string" && /^\d+(?::\d{2}){0,2}(?:\.\d+)?$/.test(value)
        ? getFormattedTimeToSeconds(value) : null;
    return { text, time, id: row.getAttribute("data-dmid") || undefined };
}

export function readDanmakuRows(doc: Document): { row: Element; item: Danmaku }[] {
    const entries: { row: Element; item: Danmaku }[] = [];
    for (const row of doc.querySelectorAll(listRow)) {
        if (!row.closest("#danmukuBox, .danmaku-list, .bpx-player-dm-wrap")) continue;
        const item = readRow(row);
        if (item?.time != null && Number.isFinite(item.time)) entries.push({ row, item: { ...item, time: item.time } });
    }
    return entries;
}

function hit(event: MouseEvent, node: Element): boolean {
    const { x, y, width, height } = node.getBoundingClientRect();
    return width > 0 && height > 0 &&
        event.clientX >= x && event.clientX <= x + width && event.clientY >= y && event.clientY <= y + height;
}

function getMatch(items: Danmaku[], text: string, near: number, timeWindow: number): Danmaku | undefined {
    let nearest: Danmaku | undefined;
    let distance = timeWindow;
    const key = normalize(text);
    for (const item of items) {
        const delta = Math.abs(item.time - near);
        if (delta > distance || normalize(item.text) !== key) continue;
        nearest = item;
        distance = delta;
    }
    return nearest;
}

export function pickNativeDanmaku(event: MouseEvent, video: HTMLVideoElement, items: Danmaku[]): Danmaku | null {
    const surface = getPlayerSurface(video);
    const target = (event.target as Node)?.nodeType === 1 ? event.target as Element : null;
    if (!target || target.closest("[data-danmaku-air], .danmaku-air-trigger")) return null;

    const row = target.closest(listRow);
    if (row) {
        const comment = readRow(row);
        if (!comment) return null;
        const { text, time, id } = comment;
        const byId = id && items.find(item => item.id === id);
        return byId || (time !== null ? { time, text, id } :
            getMatch(items, text, video.currentTime, Infinity) ?? { time: video.currentTime, text });
    }

    const area = surface.overlayHost(video);
    if (!area?.contains(target) || target.closest(".bpx-player-control-wrap")) return null;
    let node = target.closest(floatingComment);
    if (!node) {
        // Floating danmaku can have pointer-events:none. In that case the event
        // hits the video, while the text still has a measurable bounding box.
        node = [...area.querySelectorAll(floatingComment)].reverse().find(comment => {
            if (!hit(event, comment)) return false;
            const style = surface.window.getComputedStyle(comment);
            return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
        });
    }
    const text = node?.textContent?.trim();
    if (!text || text.length > 220) return null;
    return getMatch(items, text, video.currentTime, 12) ?? { time: video.currentTime, text };
}
