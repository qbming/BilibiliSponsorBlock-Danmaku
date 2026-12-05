import { mergeDanmaku, validCid } from "./api";
import type { Danmaku } from "./detect";
import { decodeDanmaku } from "./protobuf";

export const nativeSegmentMessage = "danmakuSegmentAvailable";
export const maxNativeItems = 10000;
export const nativeFullSegment = 3;
const maxBytes = 8 * 1024 * 1024;
const paths = new Set(["/x/v2/dm/wbi/web/seg.so", "/x/v2/dm/web/seg.so"]);

export interface NativeSegment {
    cid: string;
    index: number;
    parts: number;
    items: Danmaku[];
}

export interface NativeLoad {
    state: "waiting" | "unavailable" | "requested";
    segments: NativeSegment[];
}

type SegmentAddress = Omit<NativeSegment, "items">;

function segmentAddress(input: string): SegmentAddress | undefined {
    // Most requests on the page are unrelated to danmaku.
    if (!input.includes("/dm/") || !input.includes("/seg.so")) return undefined;
    try {
        const url = new URL(input, location.href);
        const cid = url.searchParams.get("oid");
        const index = Number(url.searchParams.get("segment_index"));
        if (url.origin === "https://api.bilibili.com" && paths.has(url.pathname) &&
            url.searchParams.get("type") === "1" && validCid(cid) &&
            Number.isInteger(index) && index >= 1 && index <= 2048) {
            // The native player can split the first six minutes into two pulls.
            let parts = nativeFullSegment;
            if (url.searchParams.get("pull_mode") === "1") {
                const span = Number(url.searchParams.get("pe")) - Number(url.searchParams.get("ps"));
                parts = index === 1 && span === 120000 ? 1 : index === 1 && span === 240000 ? 2 : 0;
            }
            return { cid, index, parts };
        }
    } catch {
        // Leave malformed URLs to the caller's original network API.
    }
    return undefined;
}

export function observeNativeSegments(publish: (segment: NativeSegment) => void): (cid: string) => NativeSegment[] {
    const cache = new Map<string, Map<number, NativeSegment>>();
    const collect = (requested: SegmentAddress, url: string, body: ArrayBuffer) => {
        const received = segmentAddress(url);
        if (received?.cid !== requested.cid || received.index !== requested.index || body.byteLength > maxBytes) return;
        const items = decodeDanmaku(new Uint8Array(body)).slice(0, maxNativeItems);
        const segment = { ...received, items };
        const part = cache.get(segment.cid) ?? new Map<number, NativeSegment>();
        const previous = part.get(segment.index);
        part.set(segment.index, previous ? {
            ...segment, parts: previous.parts | segment.parts,
            items: mergeDanmaku([...previous.items, ...items]).slice(0, maxNativeItems),
        } : segment);
        cache.delete(segment.cid);
        cache.set(segment.cid, part);
        if (cache.size > 2) cache.delete(cache.keys().next().value);
        publish(segment);
    };

    if (typeof window.fetch === "function") {
        const fetch = window.fetch;
        window.fetch = function (...args: Parameters<typeof fetch>) {
            const result = Reflect.apply(fetch, this, args) as Promise<Response>;
            const [input] = args;
            const url = typeof input === "string" ? input : input instanceof URL ? input.href :
                typeof Request !== "undefined" && input instanceof Request ? input.url : "";
            const address = segmentAddress(url);
            if (address) void result.then(async response => {
                if (!response.ok || Number(response.headers.get("Content-Length")) > maxBytes) return;
                collect(address, response.url || url, await response.clone().arrayBuffer());
            }).catch(() => undefined);
            return result;
        };
    }

    const prototype = XMLHttpRequest.prototype;
    const open = prototype.open;
    const listeners = new WeakMap<XMLHttpRequest, EventListener>();
    prototype.open = function (this: XMLHttpRequest, ...args: [
        method: string, url: string | URL, async?: boolean, username?: string | null, password?: string | null,
    ]) {
        const result = Reflect.apply(open, this, args);
        const [, url] = args;
        const previous = listeners.get(this);
        if (previous) {
            this.removeEventListener("load", previous);
            listeners.delete(this);
        }
        const address = segmentAddress(typeof url === "string" ? url : url instanceof URL ? url.href : "");
        if (address) {
            const onLoad = () => {
                if (this.status < 200 || this.status >= 300 || this.responseType !== "arraybuffer") return;
                try {
                    collect(address, this.responseURL, this.response as ArrayBuffer);
                } catch {
                    // The page continues to handle its own response.
                }
            };
            listeners.set(this, onLoad);
            this.addEventListener("load", onLoad, { once: true });
        }
        return result;
    };
    return cid => [...(cache.get(cid)?.values() ?? [])];
}
