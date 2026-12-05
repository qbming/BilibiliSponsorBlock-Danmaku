import { sourceId, InjectedScriptMessageSend } from "../utils/injectedScriptMessageUtils";
import { validCid } from "./api";
import { NativeLoad, nativeSegmentMessage, observeNativeSegments } from "./nativeSegments";

type Media = { bvid?: unknown; aid?: unknown; cid?: unknown; p?: unknown };
const page = window as Window & {
    player?: {
        getManifest?: () => Media;
        auxiliary?: {
            isTabListOpen?: () => boolean;
            isUserSwitchingDisabled?: () => boolean;
            openTabList?: () => void;
        };
    };
    __INITIAL_STATE__?: { epInfo?: Media };
};

let nativeSegments: ReturnType<typeof observeNativeSegments> | undefined;
function enableNativeSegments(): void {
    if (nativeSegments || !(/^\/(?:video|list|bangumi\/play|festival)\//.test(location.pathname) ||
        location.hostname === "player.bilibili.com")) return;
    nativeSegments = observeNativeSegments(data => {
        window.postMessage({ source: sourceId, type: nativeSegmentMessage, data }, location.origin);
    });
}
enableNativeSegments();

function loadNativeList(cid: string): NativeLoad["state"] {
    if (!nativeSegments) return "unavailable";
    const player = page.player;
    if (!player) return "waiting";
    const panel = player.auxiliary;
    if (typeof panel?.openTabList !== "function") return "unavailable";
    if (String(player.getManifest?.()?.cid) !== cid) return "waiting";
    if (!document.getElementById("danmukuBox")) return document.readyState === "complete" ? "unavailable" : "waiting";
    if (panel.isUserSwitchingDisabled?.()) return "unavailable";
    if (!panel.isTabListOpen?.()) panel.openTabList();
    return "requested";
}

window.addEventListener("message", (event: MessageEvent<InjectedScriptMessageSend>) => {
    const request = event.data;
    if (event.source !== window || request?.source !== sourceId) return;
    if (request.type === "loadNativeDanmaku" && request.responseType === "returnNativeDanmaku" &&
        validCid(request.payload)) {
        let state: NativeLoad["state"] = "unavailable";
        try {
            enableNativeSegments();
            state = loadNativeList(request.payload);
        } catch {
            // The player's list can still be initializing.
            state = "waiting";
        }
        const segments = nativeSegments && state !== "waiting" ? nativeSegments(request.payload) : [];
        const data: NativeLoad = { state, segments };
        window.postMessage({ source: sourceId, type: request.responseType, id: request.id, data }, location.origin);
        return;
    }
    if (request.type !== "getDanmakuVideo" ||
        request.responseType !== "returnDanmakuVideo") return;

    let data: unknown = null;
    try {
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
