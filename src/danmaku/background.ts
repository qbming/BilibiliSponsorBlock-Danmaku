import { ApiMessage, ApiResponse, validCid, validVideoId, VideoInfo } from "./api";
import { decodeDanmaku } from "./protobuf";

const apiOrigin = "https://api.bilibili.com";
const maxResponseBytes = 8 * 1024 * 1024;

async function request(path: string, parameters: Record<string, string>): Promise<Response> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 4500);
    try {
        const reply = await fetch(apiOrigin + path + "?" + new URLSearchParams(parameters), {
            signal: abort.signal,
            credentials: "omit",
            redirect: "error",
        });
        if (!reply.ok || Number(reply.headers.get("Content-Length")) > maxResponseBytes) throw new Error("Bilibili response unavailable");
        // Read the body while the same timeout is active.
        const body = await reply.arrayBuffer();
        if (body.byteLength > maxResponseBytes) throw new Error("Bilibili response too large");
        return new Response(body);
    } finally {
        clearTimeout(timer);
    }
}

async function videoInfo(id: string, part: number): Promise<VideoInfo> {
    const params = id.startsWith("av") ? { aid: id.slice(2) } : { bvid: id };
    const body = await (await request("/x/web-interface/view", params)).json();
    const page = body.data?.pages?.find(entry => entry.page === part);
    const cid = String(page?.cid ?? "");
    const duration = Number(page?.duration);
    if (body.code !== 0 || !validCid(cid) || !Number.isFinite(duration) || duration <= 0) {
        throw new Error("Bilibili video metadata unavailable");
    }
    const title = typeof body.data.title === "string" ? body.data.title : "";
    return { cid, duration, title: part > 1 && page.part ? `${title} · ${page.part}` : title };
}

async function handle(requestData: ApiMessage): Promise<unknown> {
    if (requestData.message === "danmaku/settings") {
        await chrome.runtime.openOptionsPage();
        return true;
    }
    if (requestData.message === "danmaku/video" && validVideoId(requestData.id) &&
        Number.isInteger(requestData.part) && requestData.part >= 1 && requestData.part <= 10000) {
        return videoInfo(requestData.id, requestData.part);
    }
    if (requestData.message === "danmaku/segment" && validCid(requestData.cid) &&
        Number.isInteger(requestData.index) && requestData.index >= 1 && requestData.index <= 2048) {
        const buffer = await (await request("/x/v2/dm/web/seg.so", {
            type: "1", oid: requestData.cid, segment_index: String(requestData.index),
        })).arrayBuffer();
        return decodeDanmaku(new Uint8Array(buffer));
    }
    if (requestData.message === "danmaku/xml" && validCid(requestData.cid)) {
        return (await request("/x/v1/dm/list.so", { oid: requestData.cid })).text();
    }
    throw new Error("Invalid Bilibili request");
}

chrome.runtime.onMessage.addListener((message: ApiMessage, sender, reply: (response: ApiResponse<unknown>) => void) => {
    if (sender.id !== chrome.runtime.id || !/^https:\/\/(?:www|player)\.bilibili\.com\//.test(sender.url ?? "") ||
        !["danmaku/video", "danmaku/segment", "danmaku/xml", "danmaku/settings"].includes(message?.message)) return false;
    void handle(message).then(data => reply({ ok: true, data }), () => reply({ ok: false }));
    return true;
});
