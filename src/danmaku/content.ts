import { getPlayerSurfaces, observePlayerSurfaces } from "../player/PlayerSurface";
import { getPropertyFromWindow, sourceId } from "../utils/injectedScriptMessageUtils";
import { mergeDanmaku, sendExtensionRequest, scanDanmaku, SEGMENT_SECONDS, validCid, validVideoId, VideoInfo } from "./api";
import { closelyOverlaps, compareConfidence, Danmaku, detectSuggestions, Interval, mergeIntervals, normalize, sameLanding, validInterval } from "./detect";
import { pickNativeDanmaku, readDanmakuRows } from "./nativeDanmaku";
import { maxNativeItems, nativeFullSegment, NativeLoad, nativeSegmentMessage, NativeSegment } from "./nativeSegments";
import { PlayerDecorations, TrackMark } from "./playerDecorations";
import { PlayerTab, PlayerUi, ReviewRow } from "./playerUi";
import { RuleDraft, ruleEditor } from "./ruleEditor";
import { autoApproveKey, isRecognitionChange, isRulesChange, LibraryState, readLegacyIntervals, readRules, saveDanmakuExample, saveInterval, singleAdKey } from "./storage";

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
const NATIVE_LOAD_MS = 4800;
const UNKNOWN_TITLE = "当前视频";

function playerDomIsReady(video: HTMLVideoElement): boolean {
    // Bilibili can hydrate the server-rendered app after DOMContentLoaded.
    // The site removes this marker as it takes over the existing DOM.
    return video.ownerDocument.readyState !== "loading" && !video.closest("[data-server-rendered]");
}

const rowKey = (item: Danmaku) => `${item.id ?? ""}:${item.time}:${item.text}`;

class PlaybackSession {
    private readonly abort = new AbortController();
    private readonly decoration = new PlayerDecorations();
    private readonly skipped = new Set<Interval>();
    private readonly undoneAutomatic: Interval[] = [];
    private readonly taught = new Map<string, Danmaku>();
    private readonly native = new Map<number, { items: Danmaku[]; parts: number }>();
    private readonly segments = new Set<number>();
    private video: HTMLVideoElement | null = null;
    private ui: PlayerUi | null = null;
    private rules?: LibraryState;
    private info?: VideoInfo;
    private pending = true;
    private items: Danmaku[] = [];
    private loadedNativeRows: Danmaku[] = [];
    private indexedItems?: Danmaku[];
    private rows: ReviewRow[] = [];
    private legacy: Interval[] = [];
    private usedXml = false;
    private nativeUpdate?: ReturnType<typeof setTimeout>;
    private renderedCoverage?: PlaybackSession["scanCoverage"];
    private approved: Interval[] = [];
    private preview: Interval[];
    private seekPreviewTime?: number;
    private skipDestination?: number;
    // A scan timeout releases playback, but only a user decision overrides
    // automatic approval when suggestions arrive later in the same video.
    private decided = false;
    private manualDecision = false;
    private automaticDecision = false;
    private automaticNoticeShown = false;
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
        private readonly previousRows: WeakMap<Element, string>,
        private readonly preferred?: Manifest,
        started = false,
    ) {
        this.mediaReady = !previousVideo;
        this.playbackStarted = started;
    }

    get cid(): string | undefined { return this.info?.cid; }
    get activeTab(): PlayerTab | undefined { return this.ui?.activeTab; }
    get shouldVerifyMedia(): boolean {
        return this.rules?.enabled !== false && Boolean(this.cid) && (this.route.manifestOnly || !this.mediaReady);
    }

    async start(): Promise<void> {
        try {
            this.rules = await readRules();
            if (this.abort.signal.aborted) return;
            if (!this.rules.enabled) {
                this.pending = false;
                this.finish(false, false);
                return;
            }
            if (this.resumeRequested && !this.rules.autoApprove && this.ui?.isAvailable) this.ui.setOpen(true);
            this.info = await this.resolveVideo();
            if (this.abort.signal.aborted) return;
            this.render();
            await this.loadDanmaku();
            if (this.abort.signal.aborted) return;
        } catch {
            if (this.abort.signal.aborted) return;
        }

        this.pending = false;
        this.rebuildRows();
        if (this.tryAutomatic()) return;
        if (!this.offerReview() && this.resumeRequested && (!this.rows.length || this.ui?.isAvailable === false ||
            this.rules?.autoApprove && !this.ui?.isEditing)) {
            this.finish(false, false);
            return;
        }
        this.render();
    }

    private get totalSegments(): number {
        return this.info ? Math.min(2048, Math.ceil(Math.max(this.info.duration, this.duration()) / SEGMENT_SECONDS)) : 0;
    }

    private async loadDanmaku(): Promise<void> {
        const { cid } = this.info;
        if (this.info.duration > SEGMENT_SECONDS * 2048) throw new Error("Video exceeds supported length");
        const [result, legacy] = await Promise.all([
            scanDanmaku(cid, this.totalSegments * SEGMENT_SECONDS, this.abort.signal),
            readLegacyIntervals(this.route.videoId, cid).catch(() => []),
            this.loadNativeDanmaku(cid),
        ]);
        if (this.abort.signal.aborted) return;
        this.items = mergeDanmaku([...this.items, ...result.items]);
        result.segments.forEach(index => this.segments.add(index));
        this.usedXml ||= result.usedXml;
        this.legacy = legacy;
        this.indexedItems = undefined;
    }

    private async loadNativeDanmaku(cid: string): Promise<void> {
        const deadline = Date.now() + NATIVE_LOAD_MS;
        const owner = crypto.randomUUID();
        let requested = false;
        const current = () => !this.abort.signal.aborted && this.route.key === getRoute()?.key;
        const release = () => window.postMessage({ source: sourceId, type: "releaseNativeDanmaku", payload: owner }, location.origin);
        this.abort.signal.addEventListener("abort", release, { once: true });
        try {
            while (current() && Date.now() < deadline) {
                if (!requested) {
                    const reply = await getPropertyFromWindow<NativeLoad>({
                        sendType: "loadNativeDanmaku", responseType: "returnNativeDanmaku",
                    }, { cid, owner }, 300);
                    if (!current()) return;
                    if (Array.isArray(reply?.segments)) {
                        reply.segments.slice(0, this.totalSegments).forEach(batch => this.receiveNative(batch));
                    }
                    if (reply?.state === "unavailable") return;
                    requested = reply?.state === "requested";
                }
                if ([...this.native.values()].filter(batch => batch.parts === nativeFullSegment).length >= this.totalSegments) return;
                await new Promise<void>(resolve => setTimeout(resolve, 160));
            }
        } finally {
            this.abort.signal.removeEventListener("abort", release);
            if (requested && current()) this.loadedNativeRows = this.currentNativeRows();
            release();
        }
    }

    receiveNative(batch: NativeSegment): void {
        if (this.abort.signal.aborted || !batch || batch.cid !== this.cid || !Number.isInteger(batch.index) ||
            batch.index < 1 || batch.index > this.totalSegments || !Array.isArray(batch.items) ||
            batch.items.length > maxNativeItems) return;
        const parts = Number.isInteger(batch.parts) && batch.parts >= 0 && batch.parts <= nativeFullSegment ? batch.parts : 0;
        const items = batch.items.filter(item => item && typeof item.text === "string" && item.text.length > 0 &&
            item.text.length <= 4096 && Number.isFinite(item.time) && item.time >= 0 &&
            item.time <= this.totalSegments * SEGMENT_SECONDS && (item.id == null || typeof item.id === "string"));
        if (!items.length && !parts) return;
        const previous = this.native.get(batch.index);
        this.native.set(batch.index, {
            parts: parts | (previous?.parts ?? 0),
            items: mergeDanmaku([...(previous?.items ?? []), ...items]).slice(0, maxNativeItems),
        });
        this.indexedItems = undefined;
        if (this.pending || this.nativeUpdate) return;
        this.nativeUpdate = setTimeout(() => {
            this.nativeUpdate = undefined;
            if (!this.abort.signal.aborted) this.updateSuggestions();
        }, 120);
    }

    private updateSuggestions(): void {
        const before = JSON.stringify(this.rows);
        const preview = this.preview;
        this.rebuildRows();
        const changed = before !== JSON.stringify(this.rows);
        if (!changed) this.preview = preview;
        if (changed && this.automaticDecision) this.updateAutomaticApproval();
        if (this.tryAutomatic()) return;
        if (changed || this.renderedCoverage !== this.scanCoverage) this.render();
        else this.ui?.updateSearch(this.searchStatus);
        this.offerReview();
    }

    private async resolveVideo(): Promise<VideoInfo> {
        if (this.route.videoId && !this.route.manifestOnly && !this.route.cid) {
            try {
                return await sendExtensionRequest<VideoInfo>({ message: "danmaku/video", id: this.route.videoId, part: this.route.part });
            } catch {
                // The page's current manifest can supply a CID when anonymous metadata is unavailable.
            }
        }
        const until = Date.now() + GRACE_MS;
        let manifest = this.preferred;
        while (Date.now() < until && !this.abort.signal.aborted) {
            const video = this.video;
            const duration = video?.duration;
            if (video?.readyState >= HTMLMediaElement.HAVE_METADATA && Number.isFinite(duration) && duration > 0) {
                if (this.route.cid) return { cid: this.route.cid, duration, title: document.title };
                manifest = manifest ?? await readManifest();
                if (this.abort.signal.aborted) break;
                if (video === this.video && validCid(manifest?.cid) && manifestMatches(this.route, manifest)) {
                    this.confirmMedia(video);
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
            this.seekPreviewTime = undefined;
            this.skipDestination = undefined;
            this.video = video;
            if (video !== this.previousVideo) this.mediaReady = true;
            if (!video.paused && video.currentTime > 1 && this.mediaReady) this.playbackStarted = true;
        }
        if (!this.mediaReady && this.previousSrc && video.currentSrc && video.currentSrc !== this.previousSrc) {
            this.confirmMedia(video);
        }
        if (!playerDomIsReady(video)) return;
        this.syncDecorations();
        if (this.ui?.host.ownerDocument === video.ownerDocument) {
            this.ui.attach(video);
            if (!this.tryAutomatic()) this.offerReview();
            return;
        }
        const reopened = this.ui?.activeTab;
        this.ui?.destroy();
        this.ui = new PlayerUi(video.ownerDocument, tab => { void this.open(tab); });
        this.ui.attach(video);
        this.render();
        if (reopened && this.ui.isAvailable) this.ui.openTab(reopened);
        if (!this.tryAutomatic()) this.offerReview();
        this.showAutomaticNotice();
    }

    loaded(video: HTMLVideoElement, event: string): void {
        if (video !== this.video) return;
        if (event === "loadstart" && this.route.manifestOnly && this.info) {
            this.verifying = true;
            clearTimeout(this.skipTimer);
            this.syncDecorations();
            return;
        }
        if (event === "loadedmetadata" && !this.verifying) this.confirmMedia(video);
    }

    confirmMedia(video: HTMLVideoElement): void {
        if (video !== this.video || video.readyState < HTMLMediaElement.HAVE_METADATA || this.mediaReady && !this.verifying) return;
        const newlyReady = !this.mediaReady;
        this.mediaReady = true;
        this.verifying = false;
        if (this.tryAutomatic()) return;
        // Some part changes reuse a playing media element and emit no new play event.
        if (newlyReady && !video.paused) this.onPlay(video);
        if (!this.offerReview()) this.schedule(true);
        this.syncDecorations();
    }

    private tryAutomatic(): boolean {
        if (!this.rules?.autoApprove || !this.video || !playerDomIsReady(this.video) || this.pending || !this.mediaReady || this.verifying ||
            this.manualDecision || this.automaticDecision || this.ui?.isEditing) return false;
        const ranges = this.automaticRows();
        if (!ranges.length) return false;
        this.automaticDecision = true;
        this.approve(ranges, false);
        return true;
    }

    private automaticRows(): ReviewRow[] {
        if (this.rules?.singleAd && this.undoneAutomatic.length) return [];
        const duration = this.duration();
        const candidates = this.rows.filter(row => row.kind !== "draft" && validInterval(row.start, row.end, duration));
        const selected = this.rules?.singleAd ? candidates.sort(compareConfidence).slice(0, 1) : candidates;
        return selected.filter(row =>
            !this.undoneAutomatic.some(undone => row.start < undone.end && undone.start < row.end));
    }

    private updateAutomaticApproval(): void {
        const now = this.video?.currentTime ?? 0;
        const revised: Interval[] = [];
        const candidates = this.rules?.singleAd && this.skipped.size
            ? this.approved.filter(range => this.skipped.has(range)) : this.automaticRows();
        for (const range of mergeIntervals(candidates)) {
            const existing = this.approved.find(item => item.start === range.start && item.end === range.end);
            if (existing || range.start >= now) revised.push(existing ?? range);
        }
        this.approved = revised;
        for (const skipped of this.skipped) {
            if (!revised.includes(skipped)) this.skipped.delete(skipped);
        }
        this.schedule(false);
    }

    private offerReview(): boolean {
        if (this.rules?.enabled === false || this.rules?.autoApprove || !this.mediaReady || !this.rows.length ||
            this.decided || this.playbackStarted || !this.ui?.isAvailable) return false;
        if (!this.ui.isOpen) this.ui.openTab("review");
        clearTimeout(this.holding);
        this.holding = undefined;
        return true;
    }

    private approve(intervals: Interval[], manual: boolean): void {
        this.manualDecision = manual;
        if (manual && this.automaticDecision) {
            this.automaticDecision = false;
            this.ui?.clearToast();
        }
        const alreadyPlaying = this.video?.paused === false;
        this.approved = mergeIntervals(intervals);
        this.skipped.clear();
        this.finish(manual && !this.playbackStarted, manual || this.ui?.activeTab !== "settings");
        if (alreadyPlaying) this.showAutomaticNotice();
        this.schedule(true);
    }

    private showAutomaticNotice(): void {
        if (!this.automaticDecision || this.automaticNoticeShown || !this.approved.length ||
            !this.ui || !this.video || this.video.paused || this.verifying || !this.mediaReady) return;
        this.automaticNoticeShown = true;
        this.ui.showAutomaticApproval(this.approved.length, this.automaticEvidence(this.approved), () => this.cancelSkips());
    }

    private automaticEvidence(ranges: Interval[]): ReviewRow[] {
        return this.automaticRows().filter(row =>
            row.evidence?.length && ranges.some(range => range.start <= row.start && range.end >= row.end));
    }

    private cancelSkips(): void {
        this.manualDecision = true;
        this.automaticDecision = false;
        this.approved = [];
        this.skipped.clear();
        this.ui?.clearToast();
        this.finish(!this.playbackStarted);
    }

    private syncDecorations(): void {
        if (!this.video || !playerDomIsReady(this.video)) return;
        let marks: TrackMark[] = [];
        if (this.rules?.enabled !== false && this.mediaReady && !this.verifying) {
            if (this.approved.length) {
                marks = this.approved.map(range => ({ ...range, state: this.skipped.has(range) ? "skipped" : "approved" }));
            } else if (!this.decided || this.ui?.showsReview) {
                marks = (this.preview ?? this.rows).map(({ start, end }) => ({ start, end, state: "candidate" }));
            }
        }
        this.decoration.sync(this.video, marks, this.duration());
    }

    detach(): void {
        this.ui?.destroy();
        this.ui = null;
        this.video = null;
        this.decoration.destroy();
        clearTimeout(this.skipTimer);
    }

    private searchableItems(): Danmaku[] {
        return this.indexedItems ??= mergeDanmaku([
            ...this.items, ...[...this.native.values()].flatMap(batch => batch.items), ...this.taught.values(),
        ]);
    }

    private get readSegments(): number {
        const read = new Set(this.segments);
        for (const [index, segment] of this.native) {
            if (segment.parts === nativeFullSegment) read.add(index);
        }
        return read.size;
    }

    private get scanCoverage(): "complete" | "partial" | "unavailable" {
        const read = this.readSegments;
        if (read && read >= this.totalSegments) return "complete";
        return read || this.usedXml || this.native.size ? "partial" : "unavailable";
    }

    private get searchStatus(): string {
        if (!this.totalSegments) return "暂时无法定位当前分 P。";
        return `已读取 ${this.readSegments}/${this.totalSegments} 个分段${this.usedXml ? "，已检查备用列表" : ""}。`;
    }

    private rebuildRows(): void {
        this.preview = undefined;
        if (!this.info || !this.rules) {
            this.rows = [];
            return;
        }
        const { cid } = this.info;
        const duration = this.duration();
        const saved: ReviewRow[] = this.rules.intervals.filter(range => range.cid === cid &&
            validInterval(range.start, range.end, duration)).map(range => ({ ...range, kind: "saved" }));
        const drafts: ReviewRow[] = this.legacy.filter(range => validInterval(range.start, range.end, duration))
            .map(range => ({ ...range, kind: "draft" }));
        const matches = detectSuggestions(this.itemsWithNativeRows(), duration, this.rules.rules, this.rules.builtIn).filter(match => {
            const manual = saved.find(rule => rule.start < match.end && match.start < rule.end &&
                (sameLanding(rule, match) || closelyOverlaps(rule, match)));
            if (!manual) return true;
            if (Math.abs(manual.start - match.start) <= 1) {
                manual.evidence = match.evidence;
                manual.count = match.count;
            }
            return false;
        });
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

    async open(tab: PlayerTab): Promise<boolean> {
        if (!this.ui?.isAvailable) return false;
        const ui = this.ui;
        ui.openTab(tab);
        if (tab === "settings") return true;

        try {
            const rules = await readRules();
            if (this.ended || this.ui !== ui) return false;
            this.rules = rules;
            this.rebuildRows();
            this.render();
        } catch {
            // Keep the previously loaded suggestions visible.
        }
        return true;
    }

    async settingsChanged(refreshRules: boolean): Promise<boolean> {
        const rules = await readRules().catch(() => undefined);
        if (!rules || this.ended) return true;
        if (rules.enabled === false) {
            this.abort.abort();
            this.rules = rules;
            this.pending = false;
            this.approved = [];
            this.rows = [];
            this.preview = undefined;
            this.skipped.clear();
            this.ui?.clearToast();
            this.finish(false, false);
            return false;
        }
        if (refreshRules && this.rules?.enabled !== false) {
            this.rules = rules;
            this.rebuildRows();
            if (!rules.autoApprove && this.automaticDecision) {
                this.automaticDecision = false;
                this.automaticNoticeShown = false;
                this.approved = [];
                this.skipped.clear();
                this.ui?.clearToast();
            } else if (this.automaticDecision) {
                this.updateAutomaticApproval();
            }
            if (!this.tryAutomatic()) {
                this.render();
                this.offerReview();
            }
        }
        return true;
    }

    private render(): void {
        const limit = this.duration();
        const rows = this.rows.filter(row => validInterval(row.start, row.end, limit));
        const singleAd = this.rules?.singleAd === true;
        this.renderedCoverage = this.scanCoverage;
        const description = this.pending
            ? "正在扫描当前分 P 的弹幕。"
            : !this.info ? "暂时无法定位当前分 P。"
            : this.renderedCoverage === "partial" ? "仅获取到部分弹幕，建议可能有遗漏。"
            : this.renderedCoverage === "unavailable" ? "分段弹幕暂时无法读取，可以手动标记区间。"
            : this.rows.length ? this.automaticDecision && this.approved.length ? "已自动采用建议区间，可取消本次跳过。"
                : "请核对弹幕依据与区间。确认后，播放器会在所选区间自动跳过。"
            : "没有发现足够的空降线索。";
        this.ui?.render({
            enabled: this.rules?.enabled !== false,
            title: this.info?.title || document.querySelector("h1")?.textContent?.trim() || UNKNOWN_TITLE,
            duration: this.info ? limit : 0,
            currentTime: this.video?.currentTime ?? 0,
            loading: this.pending,
            status: description,
            active: this.approved.length > 0,
            rows,
            singleAd,
            preferred: singleAd ? rows.slice().sort(compareConfidence)[0] : undefined,
            searchStatus: this.searchStatus,
        }, {
            apply: intervals => {
                if (this.mediaReady && !this.verifying) this.approve(intervals, true);
            },
            dismiss: () => {
                if (!this.approved.length) {
                    this.manualDecision = true;
                    this.finish(false);
                }
            },
            resume: () => this.cancelSkips(),
            store: async (interval, id) => {
                if (!this.info || this.ended || !validInterval(interval.start, interval.end, this.duration())) {
                    throw new Error("Video or interval unavailable");
                }
                return saveInterval(this.info.cid, this.info.title || document.title, interval, id);
            },
            preview: intervals => {
                this.preview = intervals;
                this.syncDecorations();
            },
            teach: item => this.showRuleEditor(item),
            search: query => this.search(query),
        });
        this.syncDecorations();
    }

    private currentNativeRows(): Danmaku[] {
        return this.video && this.mediaReady && !this.verifying ? readDanmakuRows(this.video.ownerDocument)
            .filter(({ row, item }) => this.previousRows.get(row) !== rowKey(item) && item.time >= 0 && item.time <= this.duration())
            .map(({ item }) => item) : [];
    }

    private itemsWithNativeRows(): Danmaku[] {
        const rows = this.currentNativeRows();
        if (!rows.length && !this.loadedNativeRows.length) return this.searchableItems();
        return mergeDanmaku([...this.searchableItems(), ...this.loadedNativeRows, ...rows]);
    }

    private search(query: string): { items: Danmaku[]; count: number; matches: number } {
        const text = normalize(query).slice(0, 100);
        const near = this.video?.currentTime ?? 0;
        const source = this.itemsWithNativeRows();
        const found = source.filter(item => text ? normalize(item.text).includes(text) : Math.abs(item.time - near) <= 25);
        found.sort((a, b) => a.time - b.time);
        return { items: found.slice(0, 20), count: source.length, matches: found.length };
    }

    onDanmakuContext(event: MouseEvent): boolean {
        if (this.rules?.enabled === false || !this.video || !this.ui?.isAvailable || !this.mediaReady ||
            this.verifying || this.video.ownerDocument !== (event.target as Node)?.ownerDocument) {
            return false;
        }
        const item = pickNativeDanmaku(event, this.video, this.searchableItems());
        if (!item) return false;
        this.showRuleEditor(item);
        return true;
    }

    private showRuleEditor(item: Danmaku): void {
        const ui = this.ui;
        if (!ui || !this.mediaReady || this.verifying) return;
        const duration = this.duration() || Infinity;
        ui.showEditor(ruleEditor(ui.host.ownerDocument, item, duration, Boolean(this.info),
            () => {
                ui.closeEditor();
                this.tryAutomatic();
            }, draft => this.commitExample(item, draft, ui), this.rules?.builtIn, this.rules?.rules));
    }

    private async commitExample(item: Danmaku, draft: RuleDraft, ui: PlayerUi): Promise<void> {
        const video = this.video;
        const isCurrentPart = () => !this.ended && this.ui === ui && getRoute()?.key === this.route.key;
        if (!video || !isCurrentPart() || !this.mediaReady || this.verifying) throw new Error("视频已切换，请重新选择弹幕。");
        const canJumpTo = (time: number) => this.video === video && this.mediaReady && !this.verifying &&
            video.readyState >= HTMLMediaElement.HAVE_METADATA && Number.isFinite(video.duration) && time <= video.duration;
        let saved: Parameters<typeof saveDanmakuExample>[1];
        if (draft.interval) {
            if (!this.info || !validInterval(draft.interval.start, draft.interval.end, this.duration())) {
                throw new Error("请检查起止时间和视频时长。");
            }
            saved = { ...draft.interval, cid: this.info.cid, title: this.info.title || document.title };
        }
        if (draft.jump && (!saved || !canJumpTo(saved.end))) {
            throw new Error("当前视频还不能跳转，请确认终点后重试。");
        }
        await saveDanmakuExample(draft.template, saved);
        if (!isCurrentPart()) return;
        const key = normalize(item.text);
        if (!this.searchableItems().some(comment => normalize(comment.text) === key && Math.abs(comment.time - item.time) <= 1)) {
            this.taught.set(`${item.time}:${key}`, item);
            this.indexedItems = undefined;
        }
        const latest = await readRules().catch(() => undefined);
        if (!isCurrentPart()) return;
        if (latest?.enabled === false) {
            ui.closeEditor();
            return;
        }
        this.rules = latest ?? this.rules;
        this.rebuildRows();
        if (draft.jump && saved) {
            const from = video.currentTime;
            const to = saved.end;
            if (!canJumpTo(to)) {
                this.render();
                ui.closeEditor();
                ui.flash("规则已保存，当前视频暂时无法跳转。");
                return;
            }
            this.seekPreviewTime = to;
            video.currentTime = to;
            this.finish(false);
            this.tryAutomatic();
            this.schedule(false);
            ui.showRuleJump(to, () => {
                if (!isCurrentPart() || !canJumpTo(from)) return;
                this.seekPreviewTime = from;
                video.currentTime = from;
                this.schedule(false);
            });
            return;
        }
        this.render();
        ui.closeEditor();
        ui.flash(draft.template ? "已保存暗号规则。" : "已保存本集区间。");
        this.tryAutomatic();
    }

    private duration(): number {
        // Until the new media is ready, metadata may still belong to the previous route.
        if (!this.mediaReady) return this.info?.duration ?? 0;
        const duration = this.video?.duration;
        return Number.isFinite(duration) && duration > 0 ? duration : this.info?.duration ?? 0;
    }

    onPlay(video: HTMLVideoElement): void {
        if (!this.mediaReady || this.video !== video || this.rules?.enabled === false) return;
        if (this.ui?.isAvailable !== false && !this.decided && !this.playbackStarted &&
            (this.pending || this.rows.length && !this.rules?.autoApprove)) {
            this.resumeRequested = true;
            video.pause();
            if (this.rules && !this.rules.autoApprove && this.ui && !this.ui.isOpen) this.ui.openTab("review");
            if (this.pending && !this.holding) {
                this.holding = setTimeout(() => this.finish(false, false), GRACE_MS);
            }
            return;
        }
        this.playbackStarted = true;
        this.showAutomaticNotice();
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

    onSeeking(video: HTMLVideoElement): void {
        if (this.video !== video || this.verifying || !this.mediaReady) return;
        const time = video.currentTime;
        const ownJump = this.skipDestination !== undefined && Math.abs(time - this.skipDestination) < 0.1;
        this.skipDestination = undefined;
        if (!ownJump) this.seekPreviewTime = time;
        this.schedule(false);
    }

    schedule(allowSeek: boolean): void {
        clearTimeout(this.skipTimer);
        const video = this.video;
        if (!video || !this.mediaReady || this.verifying || !this.approved.length || !Number.isFinite(video.duration) || video.ended) return;
        if (video.seeking) return;
        const now = video.currentTime;
        // A seek into an approved range lets the viewer watch until they leave it.
        const seekTime = this.seekPreviewTime;
        let previewed = seekTime === undefined ? undefined : this.approved.find(item => item.start <= seekTime && seekTime < item.end);
        if (previewed && (now < previewed.start || now >= previewed.end)) {
            this.seekPreviewTime = undefined;
            previewed = undefined;
        }
        const range = this.approved.find(item => item !== previewed && now < item.end &&
            validInterval(item.start, item.end, video.duration));
        if (!range) return;
        if (now >= range.start) {
            if (!allowSeek || (video.paused && (this.playbackStarted || this.automaticDecision))) return;
            this.skipped.add(range);
            this.skipDestination = range.end;
            video.currentTime = range.end;
            this.syncDecorations();
            const automatic = this.automaticDecision;
            this.ui?.showSkip(now, range.end, () => {
                if (this.ended || video !== this.video) return;
                if (automatic) this.undoneAutomatic.push(range);
                this.approved = this.approved.filter(item => item !== range);
                this.skipped.delete(range);
                video.currentTime = now;
                if (automatic && this.automaticDecision) this.updateAutomaticApproval();
                this.render();
                this.schedule(false);
            }, automatic, automatic ? this.automaticEvidence([range]) : []);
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
        clearTimeout(this.nativeUpdate);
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

function createSession(route: Route, previous: HTMLVideoElement | null, manifest?: Manifest, ongoing = false, reopen?: PlayerTab) {
    const previousSrc = previous ? lastMediaSrc : undefined;
    const changedPart = session && (session.route.key !== route.key || manifest?.cid && manifest.cid !== session.cid);
    const oldDocument = changedPart ? bound?.ownerDocument : undefined;
    const previousRows = new WeakMap<Element, string>(oldDocument
        ? readDanmakuRows(oldDocument).map(({ row, item }) => [row, rowKey(item)]) : []);
    session?.destroy();
    session = new PlaybackSession(route, previous, previousSrc, previousRows, manifest, ongoing);
    nextManifestCheck = 0;
    if (bound) session.attach(bound);
    if (reopen) void session.open(reopen);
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
    if (!current?.shouldVerifyMedia || readingManifest || Date.now() < nextManifestCheck) return;
    readingManifest = true;
    nextManifestCheck = Date.now() + 1000;
    try {
        const manifest = await readManifest();
        if (session !== current || video !== bound || getRoute()?.key !== current.route.key || !validCid(manifest?.cid)) return;
        if (manifest.cid === current.cid) current.confirmMedia(video);
        else if (current.route.manifestOnly && manifestMatches(current.route, manifest)) createSession(current.route, null, manifest);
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
    } else if (event.type === "seeking") {
        session.onSeeking(video);
    } else {
        session.schedule(event.type !== "pause" && event.type !== "waiting");
    }
}

const mediaEvents = ["play", "playing", "pause", "waiting", "timeupdate", "seeking", "seeked", "ratechange", "loadstart", "loadedmetadata"];
function onContext(event: MouseEvent): void {
    if (!bound || getRoute()?.key !== session?.route.key) refresh();
    if (!session?.onDanmakuContext(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
}
observePlayerSurfaces(surface => {
    for (const event of mediaEvents) surface.document.addEventListener(event, onMedia, true);
    surface.window.addEventListener("contextmenu", onContext, true);
    return () => {
        for (const event of mediaEvents) surface.document.removeEventListener(event, onMedia, true);
        surface.window.removeEventListener("contextmenu", onContext, true);
    };
});
document.addEventListener("DOMContentLoaded", refresh, { once: true });
document.addEventListener("fullscreenchange", refresh);
window.addEventListener("popstate", refresh);
window.addEventListener("message", event => {
    if (event.source !== window || event.data?.source !== sourceId || event.data.type !== nativeSegmentMessage) return;
    if (getRoute()?.key === session?.route.key) session?.receiveNative(event.data.data);
});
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
    void current.settingsChanged(Boolean(changes[autoApproveKey] || changes[singleAdKey]) || isRecognitionChange(changes)).then(enabled => {
        if (enabled && current === session && changes.danmakuEnabled?.newValue === true) {
            createSession(current.route, null, undefined, Boolean(bound && !bound.paused), current.activeTab);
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
    void session.open(request.tab === "settings" ? "settings" : "review").then(respond);
    return true;
});
