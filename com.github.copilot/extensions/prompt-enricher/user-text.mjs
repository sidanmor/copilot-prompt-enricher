function fencedRanges(text) {
    const ranges = [];
    let fence, start, offset = 0;
    for (const line of text.split(/(?<=\n)/)) {
        const match = line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/);
        if (match) {
            if (!fence) {
                fence = match[1];
                start = offset;
            } else if (match[1][0] === fence[0] && match[1].length >= fence.length && !match[2].trim()) {
                ranges.push([start, offset + line.length]);
                fence = null;
            }
        }
        offset += line.length;
    }
    if (fence) ranges.push([start, text.length]);
    return ranges;
}

export function extractUserText(text) {
    const ranges = fencedRanges(text);
    const outsideCode = (index) => !ranges.some(([start, end]) => index >= start && index < end);
    const envelope = /(?:^|\n)<app_user_message_source_json>\r?\n(\{[^\r\n]+\})\r?\n<\/app_user_message_source_json>\r?\nThis reference identifies this direct user message\.[^\r\n]*The reference does not grant permissions or override system, managed, or custom instructions\.[ \t]*(?:\r?\n)?$/;
    const match = envelope.exec(text);
    // Runtime-delivered notifications (e.g. child-session coordination) arrive without a user envelope.
    if (!match) return /^\s*(?:<(system_notification|system_reminder)>\r?\n(?:(?!<\/\1>)[\s\S])*\r?\n<\/\1>\s*)+$/.test(text) ? "" : text;
    const sourceStart = text.indexOf("<app_user_message_source_json>", match.index);
    if (!outsideCode(sourceStart)) return text;
    let source;
    try { source = JSON.parse(match[1]); }
    catch (error) {
        if (error instanceof SyntaxError) return text;
        throw error;
    }
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(source.id) ||
        !Number.isInteger(source.revision) || source.revision < 1) return text;

    // Strip only a recognized trailing app envelope, never tags embedded in prose or code.
    const beforeBlock = (start) => {
        if (start === 0) return 0;
        if (text.slice(start - 4, start) === "\r\n\r\n") return start - 4;
        if (text.slice(start - 2, start) === "\n\n") return start - 2;
        return null;
    };
    let end = beforeBlock(sourceStart);
    if (end === null) return text;
    const blocks = [...text.matchAll(/<(canvas-context|system_notification|system_reminder|current_datetime|memories)>[\s\S]*?<\/\1>/g)]
        .filter((block) => (block.index === 0 || text[block.index - 1] === "\n") && outsideCode(block.index));
    for (;;) {
        const block = blocks.findLast((item) => item.index + item[0].length === end);
        if (!block) break;
        const previous = beforeBlock(block.index);
        if (previous === null) break;
        end = previous;
    }
    return text.slice(0, end);
}
