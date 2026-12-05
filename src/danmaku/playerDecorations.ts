import * as styles from "../../public/danmaku/decorations.css";
import { getPlayerSurface } from "../player/PlayerSurface";
import { Interval } from "./detect";

export interface TrackMark extends Interval {
    state: "candidate" | "approved" | "skipped";
}

export class PlayerDecorations {
    private readonly tracks = new Map<HTMLElement, HTMLElement>();
    private readonly positioned = new Map<HTMLElement, string>();
    private stylesheet?: HTMLStyleElement;
    private owner?: Document;
    private marksKey = "";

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
        }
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
        this.stylesheet?.remove();
        this.stylesheet = undefined;
        this.owner = undefined;
        this.marksKey = "";
    }
}
