import type { Danmaku } from "./detect";

const decoder = new TextDecoder();

class Reader {
    offset = 0;

    constructor(readonly data: Uint8Array) {}

    number(): number {
        let value = 0;
        for (let byte = 0; byte < 10; byte++) {
            if (this.offset >= this.data.length) throw new Error("Truncated protobuf");
            const next = this.data[this.offset++];
            value += (next & 127) * 2 ** (byte * 7);
            if (next < 128) return value;
        }
        throw new Error("Invalid protobuf varint");
    }

    bytes(): Uint8Array {
        const length = this.number();
        const start = this.offset;
        this.advance(length);
        return this.data.subarray(start, this.offset);
    }

    skip(wire: number): void {
        switch (wire) {
            case 0: this.number(); break;
            case 1: this.advance(8); break;
            case 2: this.bytes(); break;
            case 5: this.advance(4); break;
            default: throw new Error("Unsupported protobuf field");
        }
    }

    private advance(length: number): void {
        if (length > this.data.length - this.offset) throw new Error("Truncated protobuf field");
        this.offset += length;
    }
}

export function decodeDanmaku(data: Uint8Array): Danmaku[] {
    const outer = new Reader(data);
    const comments: Danmaku[] = [];
    while (outer.offset < data.length) {
        const tag = outer.number();
        if (tag !== 10) {
            if (!tag) throw new Error("Invalid protobuf field");
            outer.skip(tag & 7);
            continue;
        }
        const entry = new Reader(outer.bytes());
        const item: Danmaku = { time: 0, text: "" };
        let mode = 1;
        while (entry.offset < entry.data.length) {
            const field = entry.number();
            switch (field) {
                case 16: item.time = entry.number() / 1000; break;
                case 24: mode = entry.number(); break;
                case 58: item.text = decoder.decode(entry.bytes()); break;
                case 98: item.id = decoder.decode(entry.bytes()); break;
                default:
                    if (!field) throw new Error("Invalid protobuf field");
                    entry.skip(field & 7);
            }
        }
        // Scripted and advanced Bilibili comments store code or JSON in content.
        if (item.text && mode < 7) comments.push(item);
    }
    return comments;
}
