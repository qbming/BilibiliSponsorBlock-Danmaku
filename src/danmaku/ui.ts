import { getFormattedTime, getFormattedTimeToSeconds } from "../utils/formating";
import { Interval, validInterval } from "./detect";

export function element<K extends keyof HTMLElementTagNameMap>(
    doc: Document,
    tag: K,
    className = "",
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export function button(doc: Document, label: string, className = ""): HTMLButtonElement {
    const node = element(doc, "button", "button " + className, label);
    node.type = "button";
    return node;
}

export function timeLabel(seconds: number): string {
    return getFormattedTime(seconds);
}

export function editableTime(seconds: number): string {
    return getFormattedTime(Math.round(seconds * 1000) / 1000, true).replace(/0+$/, "").replace(/\.$/, "");
}

function parseTime(value: string): number {
    const text = value.trim();
    if (!/^\d+(?::[0-5]\d){0,2}(?:\.\d{1,3})?$/.test(text)) return NaN;
    return getFormattedTimeToSeconds(text);
}

export function intervalInputs(doc: Document, range: Interval): {
    node: HTMLElement;
    read: (duration: number) => Interval | null;
    onChange: (callback: () => void) => void;
    write: (range: Interval) => void;
    focus: () => void;
} {
    const node = element(doc, "div", "time-fields");
    const makeField = (label: string, value: number) => {
        const field = element(doc, "label", "field", label);
        const input = element(doc, "input");
        input.type = "text";
        input.placeholder = "0:00";
        input.value = Number.isFinite(value) ? editableTime(value) : "";
        field.append(input);
        node.append(field);
        return input;
    };
    const start = makeField("起点", range.start);
    const end = makeField("终点", range.end);
    return {
        node,
        read(duration) {
            const from = parseTime(start.value);
            const to = parseTime(end.value);
            return validInterval(from, to, duration) ? { start: from, end: to } : null;
        },
        onChange(callback) {
            start.addEventListener("input", callback);
            end.addEventListener("input", callback);
        },
        write(next) {
            start.value = Number.isFinite(next.start) ? editableTime(next.start) : "";
            end.value = Number.isFinite(next.end) ? editableTime(next.end) : "";
        },
        focus() { start.focus(); },
    };
}
