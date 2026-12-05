import { getPlayerSurface, getPlayerSurfaces, observePlayerSurfaces } from "../player/PlayerSurface";
import { getPropertyFromWindow } from "../utils/injectedScriptMessageUtils";
import { callBilibili, scanDanmaku, SEGMENT_SECONDS, validCid, validVideoId, VideoInfo } from "./api";
import { Danmaku, detectSuggestions, Interval, mergeIntervals, validInterval } from "./detect";
import { PlayerUi, ReviewRow } from "./playerUi";
import { isRulesChange, LibraryState, readLegacyIntervals, readRules, saveInterval } from "./storage";

interface Route {
    key: string;
    videoId: string;
    part: number;
    cid: string;
    manifestOnly: boolean;
}

interface Manifest {
    cid?: string;
    bvid?: string;
    aid?: string;
    part?: number;
}

function getRoute(): Route | null {
    const url = new URL(location.href);
    const path = url.pathname.replace(/\/$/, "");
    const match = path.match(/^\/video\/([^/]+)$/);
    const embed = url.hostname === "player.bilibili.com" && (path.length === 0 || path === "/player.html");
    const manifestOnly = !match && /^\/(?:list|bangumi\/play|festival)\//.test(path);
    if (!match && !embed && !manifestOnly) return null;
    const avid = url.searchParams.get("aid");
    const id = match?.[1] ?? url.searchParams.get("bvid") ?? (avid ? "av" + avid : "");
    const videoId = validVideoId(id) ? id : "";
    const partValue = Number(url.searchParams.get("p") ?? url.searchParams.get("page") ?? 1);
    const part = Number.isInteger(partValue) && partValue > 0 && partValue <= 10000 ? partValue : 1;
    const cidValue = url.searchParams.get("cid");
    const cid = embed && validCid(cidValue) ? cidValue : "";
    return { key: `${path}|${videoId}|${part}|${cid}|${url.searchParams.get("ep_id") ?? ""}`, videoId, part, cid, manifestOnly };
}

async function readManifest(): Promise<Manifest | null> {
    return getPropertyFromWindow<Manifest>({ sendType: "getDanmakuVideo", responseType: "returnDanmakuVideo" }, undefined, 300);
}

function manifestMatches(route: Route, manifest: Manifest): boolean {
    if (!route.videoId) return true;
    const id = route.videoId.startsWith("av") ? "av" + manifest.aid : manifest.bvid;
    return route.videoId === id && (Number.isFinite(manifest.part) ? manifest.part === route.part : route.part === 1);
}

const GRACE_MS = 6500;
const UNKNOWN_TITLE = "当前视频";

class PlaybackSession {
    private readonly abort = new AbortController();
    private video: HTMLVideoElement | null = null;
    private ui: PlayerUi | null = null;
    private rules?: LibraryState;
    private info?: VideoInfo;
    private pending = true;
    private items: Danmaku[] = [];
    private rows: ReviewRow[] = [];
    private legacy: Interval[] = [];
    private coverage: Awaited<ReturnType<typeof scanDanmaku>>["coverage"] = "unavailable";
    private approved: Interval[] = [];
    private decided = false;
    private playbackStarted = false;
    private resumeRequested = false;
    private holding?: ReturnType<typeof setTimeout>;
    private skipTimer?: ReturnType<typeof setTimeout>;
    private ended = false;
    private mediaReady: boolean;
    private verifying = false;

    constructor(
        readonly route: Route,
        private readonly previousVideo: HTMLVideoElement | null,
        private readonly previousSrc: string | undefined,
        private readonly retry: () => void,
        private readonly preferred?: Manifest,
        started = false,
    ) {
        this.mediaReady = !previousVideo;
        this.playbackStarted = started;
    }

    get cid(): string | undefined { return this.info?.cid; }

    async start(): Promise<void> {
        try {
            this.rules = await readRules();
            if (this.abort.signal.aborted) return;
            if (!this.rules.enabled) {
                this.finish(false);
                this.detach();
                return;
            }
            this.info = await this.resolveVideo();
            if (this.abort.signal.aborted) return;
            if (this.info.duration > SEGMENT_SECONDS * 2048) throw new Error("Video exceeds supported length");
            this.render();
            const [result, legacy] = await Promise.all([
                scanDanmaku(this.info.cid, Math.max(this.info.duration, this.duration()), this.abort.signal),
                readLegacyIntervals(this.route.videoId, this.info.cid).catch(() => []),
            ]);
            if (this.abort.signal.aborted) return;
            this.items = result.items;
            this.coverage = result.coverage;
            this.legacy = legacy;
        } catch {
            if (this.abort.signal.aborted) return;
        }

        this.pending = false;
        this.rebuildRows();
        if (this.rows.length && !this.decided && !this.playbackStarted && this.mediaReady) {
            this.ui?.setOpen(true);
            clearTimeout(this.holding);
            this.holding = undefined;
        } else if (!this.rows.length && this.resumeRequested) {
            this.finish(false, false);
            return;
        }
        this.render();
    }

    private async resolveVideo(): Promise<VideoInfo> {
        if (this.route.videoId && !this.route.manifestOnly && !this.route.cid) {
            try {
                return await callBilibili<VideoInfo>({ message: "danmaku/video", id: this.route.videoId, part: this.route.part });
            } catch {
                // The page's current manifest can supply a CID when anonymous metadata is unavailable.
            }
        }
        const until = Date.now() + GRACE_MS;
        let manifest = this.preferred;
        while (Date.now() < until && !this.abort.signal.aborted) {
            const duration = this.video?.duration;
            if (this.mediaReady && Number.isFinite(duration) && duration > 0) {
                if (this.route.cid) return { cid: this.route.cid, duration, title: document.title };
                manifest = manifest ?? await readManifest();
                if (validCid(manifest?.cid) && manifestMatches(this.route, manifest)) {
                    return { cid: manifest.cid, duration, title: document.title };
                }
                manifest = undefined;
            }
            await new Promise<void>(resolve => setTimeout(resolve, 200));
        }
        throw new Error("Video identity unavailable");
    }

    attach(video: HTMLVideoElement): void {
        if (video !== this.video) {
            clearTimeout(this.skipTimer);
            this.video = video;
            if (video !== this.previousVideo) this.mediaReady = true;
            if (!video.paused && video.currentTime > 1 && this.mediaReady) this.playbackStarted = true;
        }
        if (this.previousSrc && video.currentSrc && video.currentSrc !== this.previousSrc) this.mediaReady = true;
        if (this.rules?.enabled === false) return;
        const surface = getPlayerSurface(video);
        const container = surface.overlayHost(video) ?? video.closest<HTMLElement>(".bpx-player-container, #bilibili-player");
        if (!container) return;
        if (this.ui?.host.ownerDocument === video.ownerDocument && this.ui.host.parentElement === container) return;
        this.ui?.destroy();
        this.ui = new PlayerUi(video.ownerDocument, () => { void this.open(); });
        this.ui.attach(container);
        this.render();
        this.offerReview();
    }

    loaded(video: HTMLVideoElement, event: string): void {
        if (video !== this.video) return;
        if (event === "loadstart" && this.route.manifestOnly && this.info) {
            this.verifying = true;
            clearTimeout(this.skipTimer);
            return;
        }
        this.mediaReady = true;
        this.offerReview();
    }

    confirmMedia(video: HTMLVideoElement): void {
        if (video !== this.video || !this.verifying || video.readyState < HTMLMediaElement.HAVE_METADATA) return;
        this.verifying = false;
        this.schedule(true);
    }

    private offerReview(): void {
        if (this.mediaReady && this.rows.length && !this.decided && !this.playbackStarted) this.ui?.setOpen(true);
    }

    detach(): void {
        this.ui?.destroy();
        this.ui = null;
        this.video = null;
        clearTimeout(this.skipTimer);
    }

    private rebuildRows(): void {
        if (!this.info) {
            this.rows = [];
            return;
        }
        const { cid, duration } = this.info;
        const saved: ReviewRow[] = this.rules.intervals.filter(range => range.cid === cid &&
            validInterval(range.start, range.end, duration)).map(range => ({ ...range, kind: "saved" }));
        const drafts: ReviewRow[] = this.legacy.filter(range => validInterval(range.start, range.end, duration))
            .map(range => ({ ...range, kind: "draft" }));
        const matches = detectSuggestions(this.items, duration, this.rules.rules);
        const rows: ReviewRow[] = [...saved, ...drafts, ...matches];
        this.rows = rows.sort((a, b) => a.start - b.start).reduce<ReviewRow[]>((result, row) => {
            const same = result.find(other => Math.abs(row.start - other.start) <= 1 && Math.abs(row.end - other.end) <= 1);
            if (!same) result.push(row);
            else if (row.kind === "saved" && same.kind !== "saved") {
                result[result.indexOf(same)] = { ...row, evidence: row.evidence ?? same.evidence, count: row.count ?? same.count };
            } else if (row.evidence?.length && !same.evidence?.length) {
                same.evidence = row.evidence;
                same.count = row.count;
            }
            return result;
        }, []);
    }

    async open(): Promise<boolean> {
        if (!this.ui) return false;
        const ui = this.ui;
        ui.setOpen(true);
        try {
            const rules = await readRules();
            if (this.ended || !rules.enabled || this.ui !== ui) return false;
            this.rules = rules;
            this.rebuildRows();
            this.render();
        } catch {
            // Keep the previously loaded suggestions visible.
        }
        return true;
    }

    async settingsChanged(): Promise<boolean> {
        const rules = await readRules().catch(() => undefined);
        if (!rules || this.ended) return true;
        if (rules.enabled === false) {
            this.abort.abort();
            this.rules = rules;
            this.approved = [];
            this.finish(false);
            this.detach();
            return false;
        }
        return true;
    }

    private render(): void {
        const limit = this.duration();
        const description = this.pending
            ? "正在扫描当前分 P 的弹幕。"
            : !this.info ? "暂时无法定位当前分 P，可以重新扫描。"
            : this.coverage === "partial" ? "仅获取到部分弹幕，建议可能有遗漏。"
            : this.coverage === "unavailable" ? "暂时无法读取弹幕，可以手动标记区间。"
            : this.rows.length ? "请核对弹幕依据与区间。确认后，播放器会在所选区间自动跳过。"
            : "没有发现足够的空降线索。";
        this.ui?.render({
            title: this.info?.title || document.querySelector("h1")?.textContent?.trim() || UNKNOWN_TITLE,
            duration: this.info ? limit : 0,
            currentTime: this.video?.currentTime ?? 0,
            loading: this.pending,
            status: description,
            active: this.approved.length > 0,
            rows: this.rows.filter(row => validInterval(row.start, row.end, limit)),
        }, {
            apply: intervals => {
                if (!this.mediaReady) return;
                this.approved = mergeIntervals(intervals);
                this.finish(!this.playbackStarted);
                this.schedule(true);
            },
            dismiss: () => { if (!this.approved.length) this.finish(false); },
            resume: () => { this.approved = []; this.finish(!this.playbackStarted); },
            store: async (interval, id) => {
                if (!this.info || this.ended || !validInterval(interval.start, interval.end, this.duration())) {
                    throw new Error("Video or interval unavailable");
                }
                return saveInterval(this.info.cid, this.info.title || document.title, interval, id);
            },
            openRules: () => { void chrome.runtime.openOptionsPage(); },
            retry: !this.pending && this.coverage !== "complete" ? this.retry : undefined,
        });
    }

    private duration(): number {
        // Until the new media is ready, metadata may still belong to the previous route.
        if (!this.mediaReady) return this.info?.duration ?? 0;
        const duration = this.video?.duration;
        return Number.isFinite(duration) && duration > 0 ? duration : this.info?.duration ?? 0;
    }

    onPlay(video: HTMLVideoElement): void {
        if (!this.mediaReady || this.video !== video || this.rules?.enabled === false) return;
        if (!this.decided && !this.playbackStarted && (this.pending || this.rows.length)) {
            this.resumeRequested = true;
            video.pause();
            this.ui?.setOpen(true);
            if (this.pending && !this.holding) {
                this.holding = setTimeout(() => this.finish(false, false), GRACE_MS);
            }
            return;
        }
        this.playbackStarted = true;
        this.schedule(true);
    }

    private finish(forcePlay: boolean, close = true): void {
        this.decided = true;
        clearTimeout(this.holding);
        this.holding = undefined;
        clearTimeout(this.skipTimer);
        if (close) this.ui?.setOpen(false);
        const play = this.resumeRequested || forcePlay;
        this.resumeRequested = false;
        if (play && this.mediaReady && this.video?.paused) {
            this.playbackStarted = true;
            void this.video.play().catch(() => undefined);
        }
        this.render();
    }

    schedule(allowSeek: boolean): void {
        clearTimeout(this.skipTimer);
        const video = this.video;
        if (!video || !this.mediaReady || this.verifying || !this.approved.length || !Number.isFinite(video.duration) || video.ended) return;
        const now = video.currentTime;
        const range = this.approved.find(item => now < item.end && validInterval(item.start, item.end, video.duration));
        if (!range) return;
        if (now >= range.start) {
            if (!allowSeek || (video.paused && this.playbackStarted)) return;
            video.currentTime = range.end;
            this.ui?.showSkip(now, range.end, () => {
                if (this.ended || video !== this.video) return;
                this.approved = this.approved.filter(item => item !== range);
                video.currentTime = now;
                this.render();
                this.schedule(false);
            });
            return;
        }
        if (!video.paused && video.playbackRate > 0) {
            const delay = (range.start - now) * 1000 / video.playbackRate;
            this.skipTimer = setTimeout(() => this.schedule(true), Math.min(30000, Math.max(10, delay)));
        }
    }

    destroy(): void {
        this.ended = true;
        this.abort.abort();
        clearTimeout(this.holding);
        this.detach();
    }
}

if (chrome.runtime.getManifest().manifest_version === 2) {
    const inject = () => {
        const script = document.createElement("script");
        script.src = chrome.runtime.getURL("js/document.js");
        script.onload = () => script.remove();
        document.documentElement.append(script);
    };
    if (document.documentElement) inject();
    else document.addEventListener("DOMContentLoaded", inject, { once: true });
}

let session: PlaybackSession | null = null;
let bound: HTMLVideoElement | null = null;
let readingManifest = false;
let nextManifestCheck = 0;
let lastMediaSrc: string | undefined;

function createSession(route: Route, previous: HTMLVideoElement | null, manifest?: Manifest, ongoing = false) {
    const previousSrc = previous ? lastMediaSrc : undefined;
    session?.destroy();
    session = new PlaybackSession(route, previous, previousSrc, () => createSession(route, null, undefined, true), manifest, ongoing);
    if (bound) session.attach(bound);
    void session.start();
}

function refresh(): void {
    const route = getRoute();
    const changed = route?.key !== session?.route.key;
    const video = route ? getPlayerSurfaces().map(surface => surface.findVideo()).find(Boolean) ?? null : null;
    const previous = bound;
    bound = video;
    if (!route) {
        session?.destroy();
        session = null;
    } else if (changed) {
        createSession(route, previous === video ? previous : null);
    } else if (video) {
        session.attach(video);
    } else if (previous) {
        session.detach();
    }
    lastMediaSrc = video?.currentSrc;
}

async function verifyManifest(video: HTMLVideoElement): Promise<void> {
    const current = session;
    if (!current?.route.manifestOnly || !current.cid || readingManifest || Date.now() < nextManifestCheck) return;
    readingManifest = true;
    nextManifestCheck = Date.now() + 1000;
    try {
        const manifest = await readManifest();
        if (session === current && video === bound && validCid(manifest?.cid) && manifestMatches(current.route, manifest)) {
            if (manifest.cid !== current.cid) createSession(current.route, null, manifest);
            else current.confirmMedia(video);
        }
    } finally {
        readingManifest = false;
    }
}

function onMedia(event: Event): void {
    const video = event.target as HTMLVideoElement;
    if (video?.tagName !== "VIDEO") return;
    if (video !== bound || getRoute()?.key !== session?.route.key) refresh();
    if (video !== bound || !session) return;
    if (event.type === "loadstart" || event.type === "loadedmetadata") {
        session.loaded(video, event.type);
        void verifyManifest(video);
    } else if (event.type === "play" || event.type === "playing") {
        session.onPlay(video);
    } else {
        session.schedule(event.type !== "pause" && event.type !== "waiting");
    }
}

const mediaEvents = ["play", "playing", "pause", "waiting", "timeupdate", "seeking", "ratechange", "loadstart", "loadedmetadata"];
observePlayerSurfaces(surface => {
    for (const event of mediaEvents) surface.document.addEventListener(event, onMedia, true);
    return () => { for (const event of mediaEvents) surface.document.removeEventListener(event, onMedia, true); };
});
document.addEventListener("fullscreenchange", refresh);
window.addEventListener("popstate", refresh);
const navigation = (window as Window & { navigation?: EventTarget }).navigation;
navigation?.addEventListener("currententrychange", refresh);
setInterval(() => {
    refresh();
    if (bound) void verifyManifest(bound);
}, 500);
refresh();

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !isRulesChange(changes) || !session) return;
    const current = session;
    void current.settingsChanged().then(enabled => {
        if (enabled && current === session && changes.danmakuEnabled?.newValue === true) {
            createSession(current.route, null, undefined, !bound?.paused);
        }
    });
});

chrome.runtime.onMessage.addListener((request, _sender, respond) => {
    if (request?.message !== "danmaku/open") return false;
    refresh();
    if (!session) {
        respond(false);
        return false;
    }
    void session.open().then(respond);
    return true;
});
