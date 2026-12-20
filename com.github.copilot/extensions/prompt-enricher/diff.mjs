export function lineDiff(original, enriched) {
    const a = original.split("\n"), b = enriched.split("\n");
    if (a.length > 300 || b.length > 300) return null;
    const rows = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
        }
    }
    const result = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) result.push({ type: "same", text: a[i++] }), j++;
        else if (j < b.length && (i === a.length || rows[i][j + 1] >= rows[i + 1][j])) result.push({ type: "added", text: b[j++] });
        else result.push({ type: "removed", text: a[i++] });
    }
    return result;
}
