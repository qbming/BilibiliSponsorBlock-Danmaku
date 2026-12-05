import { element } from "./ui";

const videoTitles = [
    "#viewbox_report h1", ".video-info-title h1", "h1.video-title", "#media_module h1",
];
const topBars = ".bili-header__bar, .bili-header .mini-header, #bili-header-container .mini-header";

export function mountTitleToast(doc: Document, text: string, action: HTMLButtonElement): (() => void) | null {
    if (!doc.body || doc.fullscreenElement) return null;
    const title = doc.querySelector<HTMLElement>(videoTitles.join(","));
    if (!title) return null;

    const win = doc.defaultView;
    const toast = element(doc, "div", "danmaku-air-title-toast");
    const message = element(doc, "span", "", text);
    message.setAttribute("role", "status");
    toast.append(message, action);

    const position = () => {
        if (!title.isConnected || doc.fullscreenElement) return false;
        const rect = title.getBoundingClientRect();
        const topBar = doc.querySelector(topBars)?.getBoundingClientRect();
        const minTop = topBar?.top <= 0 ? Math.max(0, topBar.bottom) : 0;
        if (!rect.width || !rect.height || rect.top < minTop || rect.top >= win.innerHeight) return false;

        const titleRow = title.closest(".video-info-title, #viewbox_report, .video-info-container") ?? title.parentElement;
        const right = Math.min(win.innerWidth - 10, Math.max(titleRow.getBoundingClientRect().right, rect.right));
        const range = doc.createRange();
        range.selectNodeContents(title);
        const textBounds = range.getBoundingClientRect?.() ?? rect;
        const afterTitle = Math.min(textBounds.right, rect.right) + 8;
        const width = toast.offsetWidth;
        const fitsInline = afterTitle + width <= right;
        const left = fitsInline ? afterTitle : Math.max(10, right - width);
        const top = fitsInline ? Math.max(rect.top, rect.top + (rect.height - toast.offsetHeight) / 2) : rect.bottom + 4;
        if (top + toast.offsetHeight > win.innerHeight) return false;
        toast.style.left = left + "px";
        toast.style.top = top + "px";
        return true;
    };

    // Visibility allows measurement without flashing before positioning.
    toast.style.visibility = "hidden";
    doc.body.append(toast);
    if (!position()) {
        toast.remove();
        return null;
    }
    toast.style.visibility = "";

    const sync = () => {
        toast.style.visibility = position() ? "" : "hidden";
    };
    win.addEventListener("scroll", sync, true);
    win.addEventListener("resize", sync);
    doc.addEventListener("fullscreenchange", sync);
    return () => {
        win.removeEventListener("scroll", sync, true);
        win.removeEventListener("resize", sync);
        doc.removeEventListener("fullscreenchange", sync);
        toast.remove();
    };
}
