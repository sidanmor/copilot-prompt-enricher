import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export async function localSessions(home) {
    const root = join(home, "session-state");
    let entries;
    try {
        entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
    }
    const directories = entries.filter((entry) => entry.isDirectory() && /^[a-zA-Z0-9-]{1,128}$/.test(entry.name));
    const sessions = new Array(directories.length);
    let next = 0;
    // Read metadata only, never conversation transcripts or enrichment-worker history.
    await Promise.all(Array.from({ length: Math.min(16, directories.length) }, async () => {
        while (next < directories.length) {
            const index = next++;
            const entry = directories[index];
            let text;
            try {
                text = await readFile(join(root, entry.name, "workspace.yaml"), "utf8");
            } catch (error) {
                if (error.code === "ENOENT") continue;
                throw error;
            }
            const scalar = (key) => {
                const value = text.match(new RegExp(`^${key}: (.*)$`, "m"))?.[1]?.trim();
                if (!value) return null;
                if (value.startsWith('"')) return JSON.parse(value);
                if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
                return value;
            };
            sessions[index] = { id: entry.name, name: scalar("name") || entry.name, lastActivity: Date.parse(scalar("updated_at") || "") || 0 };
        }
    }));
    return sessions.filter(Boolean);
}
