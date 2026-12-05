import type { Danmaku } from "./detect";

export const SEGMENT_SECONDS = 360;

export interface VideoInfo {
    cid: string;
    duration: number;
    title?: string;
}

export type ApiMessage =
    | { message: "danmaku/settings" }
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

export async function scanDanmaku(cid: string, duration: number, signal: AbortSignal): Promise<{
    items: Danmaku[];
    coverage: "complete" | "partial" | "unavailable";
}> {
    const total = Math.ceil(duration / SEGMENT_SECONDS);
    const items = new Map<string, Danmaku>();
    function collect(batch: Danmaku[]) {
        for (const item of batch) items.set(item.id ? "id:" + item.id : `${item.time}:${item.text}`, item);
    }

    let next = 1;
    let succeeded = 0;
    let consecutiveFailures = 0;
    // A failed range does not hide later comments. Fall back on a sustained outage.
    const work = async () => {
        while (!signal.aborted && next <= total && consecutiveFailures < 4) {
            const index = next++;
            try {
                const batch = await sendExtensionRequest<Danmaku[]>({ message: "danmaku/segment", cid, index });
                if (!signal.aborted) collect(batch);
                succeeded++;
                consecutiveFailures = 0;
            } catch {
                consecutiveFailures++;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(4, total) }, work));

    if (!signal.aborted && succeeded === total) return { items: [...items.values()], coverage: "complete" };
    if (!signal.aborted) {
        try {
            const xml = await sendExtensionRequest<string>({ message: "danmaku/xml", cid });
            if (!signal.aborted) collect(fromXml(xml));
            return { items: [...items.values()], coverage: "partial" };
        } catch {
            // Successful ranges remain usable if the fallback also fails.
        }
    }
    return { items: [...items.values()], coverage: succeeded ? "partial" : "unavailable" };
}
