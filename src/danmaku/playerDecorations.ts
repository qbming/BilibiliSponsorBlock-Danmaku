import * as styles from "../../public/danmaku/decorations.css";
import { getPlayerSurface } from "../player/PlayerSurface";
import { getControls, getPlayerContainer } from "../utils/pageUtils";
import { Interval } from "./detect";

export interface TrackMark extends Interval {
    state: "candidate" | "approved" | "skipped";
}

function settingsButton(doc: Document, openOptions: () => void): HTMLButtonElement {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "danmaku-air-settings";
    button.title = "弹幕空降设置";
    button.setAttribute("aria-label", button.title);
    const ns = "http://www.w3.org/2000/svg";
    const icon = doc.createElementNS(ns, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "1.7");
    icon.setAttribute("stroke-linecap", "round");
    const sliders = doc.createElementNS(ns, "path");
    sliders.setAttribute("d", "M4 7h5m4 0h7M4 17h9m4 0h3");
    icon.append(sliders);
    for (const [x, y] of [["11", "7"], ["15", "17"]]) {
        const knob = doc.createElementNS(ns, "circle");
        knob.setAttribute("cx", x);
        knob.setAttribute("cy", y);
        knob.setAttribute("r", "2");
        icon.append(knob);
    }
    button.append(icon);
    button.addEventListener("click", event => { event.stopPropagation(); openOptions(); });
    return button;
}

export class PlayerDecorations {
    private readonly tracks = new Map<HTMLElement, HTMLElement>();
    private readonly positioned = new Map<HTMLElement, string>();
    private settings?: HTMLButtonElement;
    private stylesheet?: HTMLStyleElement;
    private owner?: Document;
    private marksKey = "";

    constructor(private readonly openOptions: () => void) {}

    sync(video: HTMLVideoElement, marks: TrackMark[], fallbackDuration: number): void {
        const surface = getPlayerSurface(video);
        const doc = surface.document;
        if (this.owner !== doc) {
            this.destroy();
            this.owner = doc;
            if (surface.kind === "document-pip") {
                this.stylesheet = doc.createElement("style");
                this.stylesheet.textContent = styles;
                (doc.head || doc.documentElement).append(this.stylesheet);
            }
            this.settings = settingsButton(doc, this.openOptions);
        }
        const controls = getControls(getPlayerContainer(video));
        const settingsHost = controls ?? surface.overlayHost(video);
        this.settings.classList.toggle("danmaku-air-settings-fallback", !controls);
        if (settingsHost && this.settings.parentElement !== settingsHost) settingsHost.prepend(this.settings);
        else if (!settingsHost) this.settings.remove();

        const snapshot = surface.timeline.read(video);
        const duration = snapshot.duration || fallbackDuration;
        const targets = new Map(marks.length && duration > 0 ? snapshot.targets.map(target => [target.host, target]) : []);
        for (const [host, layer] of this.tracks) {
            if (targets.has(host) && layer.parentElement === host) continue;
            layer.remove();
            this.tracks.delete(host);
            if (this.positioned.has(host)) {
                if (host.style.position === "relative") host.style.position = this.positioned.get(host);
                this.positioned.delete(host);
            }
        }
        const key = JSON.stringify([duration, marks]);
        for (const [host, target] of targets) {
            const existing = this.tracks.get(host);
            if (existing && key === this.marksKey) continue;
            const layer = existing ?? doc.createElement("div");
            if (!existing) {
                const position = surface.window.getComputedStyle(host).position;
                if (!position || position === "static") {
                    this.positioned.set(host, host.style.position);
                    host.style.position = "relative";
                }
                layer.className = "danmaku-air-track";
                layer.setAttribute("aria-hidden", "true");
                host[target.placement](layer);
                this.tracks.set(host, layer);
            }
            layer.replaceChildren(...marks.flatMap(mark => {
                const start = Math.max(0, mark.start);
                const end = Math.min(duration, mark.end);
                if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return [];
                const bar = doc.createElement("span");
                bar.dataset.state = mark.state;
                bar.style.left = `${start / duration * 100}%`;
                bar.style.right = `${(1 - end / duration) * 100}%`;
                return [bar];
            }));
        }
        this.marksKey = key;
    }

    destroy(): void {
        for (const layer of this.tracks.values()) layer.remove();
        for (const [host, original] of this.positioned) {
            if (host.style.position === "relative") host.style.position = original;
        }
        this.tracks.clear();
        this.positioned.clear();
        this.settings?.remove();
        this.stylesheet?.remove();
        this.settings = undefined;
        this.stylesheet = undefined;
        this.owner = undefined;
        this.marksKey = "";
    }
}
