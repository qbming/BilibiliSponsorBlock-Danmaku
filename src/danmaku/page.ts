import { sourceId, InjectedScriptMessageSend } from "../utils/injectedScriptMessageUtils";
import { validCid } from "./api";
import { NativeLoad, nativeSegmentMessage, observeNativeSegments } from "./nativeSegments";

type Media = { bvid?: unknown; aid?: unknown; cid?: unknown; p?: unknown };
type NativePlayer = {
    getManifest?: () => Media;
    auxiliary?: {
        isTabListOpen?: () => boolean;
        isUserSwitchingDisabled?: () => boolean;
        openTabList?: () => void;
        closeTabList?: () => void;
    };
};
const page = window as Window & {
    player?: NativePlayer;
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

let openedList: { owner: string; player: NativePlayer; panel: NativePlayer["auxiliary"]; listeners: AbortController } | undefined;

function releaseNativeList(owner: string, restore: boolean): void {
    const opened = openedList;
    if (!opened || opened.owner !== owner) return;
    openedList = undefined;
    opened.listeners.abort();
    try {
        if (restore && opened.player === page.player && opened.panel === page.player.auxiliary &&
            opened.panel.isTabListOpen()) opened.panel.closeTabList();
    } catch {
        // The original player may already have been disposed.
    }
}

function loadNativeList(cid: string, owner: string): NativeLoad["state"] {
    if (!nativeSegments) return "unavailable";
    const player = page.player;
    if (!player) return "waiting";
    const panel = player.auxiliary;
    if (typeof panel?.openTabList !== "function" || typeof panel.isTabListOpen !== "function") return "unavailable";
    if (String(player.getManifest?.()?.cid) !== cid) return "waiting";
    const container = document.getElementById("danmukuBox");
    if (!container) return document.readyState === "complete" ? "unavailable" : "waiting";
    if (panel.isUserSwitchingDisabled?.()) return "unavailable";
    if (openedList?.player === player && openedList.panel === panel && panel.isTabListOpen()) {
        openedList.owner = owner;
        return "requested";
    }
    if (openedList) releaseNativeList(openedList.owner, false);
    if (panel.isTabListOpen()) return "requested";
    if (typeof panel.closeTabList !== "function") return "unavailable";

    panel.openTabList();
    const listeners = new AbortController();
    const opened = { owner, player, panel, listeners };
    openedList = opened;
    const leaveOpen = (event: Event) => {
        if (event.target instanceof Element && !event.target.closest("[data-danmaku-air]")) {
            releaseNativeList(opened.owner, false);
        }
    };
    const options = { capture: true, signal: listeners.signal };
    container.addEventListener("pointerdown", leaveOpen, options);
    container.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") leaveOpen(event);
    }, options);
    return "requested";
}

window.addEventListener("message", (event: MessageEvent<InjectedScriptMessageSend>) => {
    const request = event.data;
    if (event.source !== window || request?.source !== sourceId) return;
    if (request.type === "releaseNativeDanmaku" && typeof request.payload === "string") {
        releaseNativeList(request.payload, true);
        return;
    }
    const payload = request.payload as { cid?: unknown; owner?: unknown };
    if (request.type === "loadNativeDanmaku" && request.responseType === "returnNativeDanmaku" &&
        validCid(payload?.cid) && typeof payload.owner === "string") {
        let state: NativeLoad["state"] = "unavailable";
        try {
            enableNativeSegments();
            state = loadNativeList(payload.cid, payload.owner);
        } catch {
            // The player's list can still be initializing.
            state = "waiting";
        }
        const segments = nativeSegments && state !== "waiting" ? nativeSegments(payload.cid) : [];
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
