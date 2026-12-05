import { getControls, getPlayerContainer } from "../utils/pageUtils";

export interface PlayerDock {
    stage: HTMLElement;
    controls: HTMLElement | null;
    sidebar: HTMLElement | null;
}

export function findPlayerDock(video: HTMLVideoElement): PlayerDock | null {
    const doc = video.ownerDocument;
    const player = getPlayerContainer(video);
    const stage = video.closest<HTMLElement>("#bilibili-player, .bpx-player-rich-pip-root") ?? player ??
        video.closest<HTMLElement>(".bpx-player-video-area");
    if (!stage?.parentElement) return null;

    const controls = getControls(player) ?? player?.querySelector<HTMLElement>(".bpx-player-control-bottom") ?? null;
    const playerBounds = stage.getBoundingClientRect();
    const danmakuBox = doc.querySelector<HTMLElement>("#danmukuBox");
    const sideboxes = [...doc.querySelectorAll<HTMLElement>("#right-container, .right-container")];
    const sidebar = [danmakuBox, ...sideboxes].find(node => {
        if (!node || stage.contains(node) || node.contains(stage)) return false;
        const bounds = node.getBoundingClientRect();
        const visibleWidth = Math.min(bounds.right, doc.defaultView.innerWidth) - Math.max(bounds.left, 0);
        return visibleWidth >= 208 && bounds.left >= playerBounds.right - 2 && bounds.top < playerBounds.bottom &&
            doc.defaultView.getComputedStyle(node).visibility !== "hidden";
    }) ?? null;
    return { stage, controls, sidebar };
}
