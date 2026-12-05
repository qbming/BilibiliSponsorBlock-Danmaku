import { sourceId, InjectedScriptMessageSend } from "../utils/injectedScriptMessageUtils";
import { validCid } from "./api";
import { nativeSegmentMessage, observeNativeSegments } from "./nativeSegments";

const nativeSegments = (/^\/(?:video|list|bangumi\/play|festival)\//.test(location.pathname) ||
    location.hostname === "player.bilibili.com") && observeNativeSegments(data => {
    window.postMessage({ source: sourceId, type: nativeSegmentMessage, data }, location.origin);
});

window.addEventListener("message", (event: MessageEvent<InjectedScriptMessageSend>) => {
    const request = event.data;
    if (event.source !== window || request?.source !== sourceId) return;
    if (request.type === "getNativeDanmakuSegments" && request.responseType === "returnNativeDanmakuSegments" &&
        validCid(request.payload)) {
        const data = nativeSegments ? nativeSegments(request.payload) : [];
        window.postMessage({ source: sourceId, type: request.responseType, id: request.id, data }, location.origin);
        return;
    }
    if (request.type !== "getDanmakuVideo" ||
        request.responseType !== "returnDanmakuVideo") return;

    let data: unknown = null;
    try {
        type Media = { bvid?: unknown; aid?: unknown; cid?: unknown; p?: unknown };
        const page = window as Window & { player?: { getManifest?: () => Media }; __INITIAL_STATE__?: { epInfo?: Media } };
        const player = page.player?.getManifest?.();
        const ep = page.__INITIAL_STATE__?.epInfo;
        const source = player?.cid ? player : ep?.cid ? ep : null;
        if (source) {
            data = {
                bvid: String(source.bvid ?? ""), aid: String(source.aid ?? ""),
                cid: String(source.cid), part: Number(source.p),
            };
        }
    } catch {
        // The player's manifest can be temporarily unavailable while it mounts.
    }
    window.postMessage({ source: sourceId, type: request.responseType, id: request.id, data }, window.location.origin);
});
