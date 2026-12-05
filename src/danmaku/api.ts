import type { Danmaku } from "./detect";

export const SEGMENT_SECONDS = 360;

export interface VideoInfo {
    cid: string;
    duration: number;
    title?: string;
}

export type ApiMessage =
    | { message: "danmaku/video"; id: string; part: number }
    | { message: "danmaku/segment"; cid: string; index: number }
    | { message: "danmaku/xml"; cid: string };

export const validCid = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d{0,19}$/.test(value);
export const validVideoId = (value: unknown): value is string => typeof value === "string" &&
    /^(?:BV1[a-zA-Z0-9]{9}|av[1-9]\d{0,15})$/.test(value);

export type ApiResponse<T> = { ok: true; data: T } | { ok: false };

export function sendExtensionRequest<T>(message: ApiMessage): Promise<T> {
    return new Promise((resolve, reject) => {
        chrome.runtime.sendMessage(message, (response: ApiResponse<T> | undefined) => {
            const error = chrome.runtime.lastError;
            if (error || !response?.ok) reject(new Error("Extension request failed"));
            else resolve(response.data);
        });
    });
}

function fromXml(source: string): Danmaku[] {
    const doc = new DOMParser().parseFromString(source, "application/xml");
    if (doc.documentElement.tagName !== "i") throw new Error("Invalid Bilibili XML");
    return [...doc.querySelectorAll("d")].flatMap(entry => {
        const [seconds, mode, , , , , , id] = (entry.getAttribute("p") ?? "").split(",");
        const text = entry.textContent;
        return text && seconds && Number.isFinite(Number(seconds)) && Number(mode) < 7
            ? [{ time: Number(seconds), text, id }]
            : [];
    });
}

export interface DanmakuScan {
    items: Danmaku[];
    segments: number[];
    usedXml: boolean;
}

export function mergeDanmaku(items: Iterable<Danmaku>): Danmaku[] {
    const ids = new Set<string>();
    const byContent = new Map<string, Danmaku>();
    for (const item of items) {
        if (item.id && ids.has(item.id)) continue;
        if (item.id) ids.add(item.id);
        const key = `${Math.round(item.time * 1000)}:${item.text}`;
        const existing = byContent.get(key);
        if (!existing || item.id && !existing.id) byContent.set(key, item);
    }
    return [...byContent.values()];
}

export async function scanDanmaku(cid: string, duration: number, signal: AbortSignal, supplement = false): Promise<DanmakuScan> {
    const indices = Array.from({ length: Math.ceil(duration / SEGMENT_SECONDS) }, (_, index) => index + 1);
    const segments = new Map<number, Danmaku[]>();

    const fetchSegments = async (queue: number[]) => {
        let next = 0;
        let consecutiveFailures = 0;
        const work = async () => {
            while (!signal.aborted && next < queue.length && consecutiveFailures < 4) {
                const index = queue[next++];
                try {
                    const batch = await sendExtensionRequest<Danmaku[]>({ message: "danmaku/segment", cid, index });
                    if (signal.aborted) return;
                    segments.set(index, batch);
                    consecutiveFailures = 0;
                } catch {
                    consecutiveFailures++;
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(4, queue.length) }, work));
    };
    await fetchSegments(indices);
    // Try missed ranges once more after a partial response.
    if (segments.size > 0 && segments.size < indices.length) {
        await fetchSegments(indices.filter(index => !segments.has(index)));
    }

    const items = [...segments.values()].flat();
    let usedXml = false;
    if (!signal.aborted && (supplement || segments.size < indices.length || !items.length)) {
        try {
            const xml = await sendExtensionRequest<string>({ message: "danmaku/xml", cid });
            if (!signal.aborted) {
                for (const item of fromXml(xml)) items.push(item);
                usedXml = true;
            }
        } catch {
            // Successful ranges remain usable if the fallback also fails.
        }
    }
    return { items: mergeDanmaku(items), segments: [...segments.keys()], usedXml };
}
