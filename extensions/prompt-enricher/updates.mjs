import { readFileSync } from "node:fs";
import { ConfigurationError } from "./configuration.mjs";

const installedVersion = JSON.parse(readFileSync(new URL("../../plugin.json", import.meta.url), "utf8")).version;
const releaseAPI = "https://api.github.com/repos/sidanmor/copilot-prompt-enricher/releases/latest";
const releasePage = "https://github.com/sidanmor/copilot-prompt-enricher/releases";
const checkInterval = 24 * 60 * 60 * 1000;

function parseVersion(value) {
    const match = typeof value === "string" && value.length <= 256
        && /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
    if (!match || match[4]?.split(".").some((part) => /^\d+$/.test(part) && part.length > 1 && part.startsWith("0"))) {
        throw new Error("Release version must use semantic versioning, for example v1.3.0.");
    }
    return { parts: match.slice(1, 4).map(BigInt), version: match.slice(1, 4).join("."), prerelease: match[4] };
}

function isNewer(latest, current) {
    for (let i = 0; i < 3; i++) {
        if (latest.parts[i] !== current.parts[i]) return latest.parts[i] > current.parts[i];
    }
    return Boolean(current.prerelease);
}

export function createUpdateChecker({ db, currentVersion = installedVersion, fetchRelease = globalThis.fetch, now = Date.now }) {
    const current = parseVersion(currentVersion);
    let pending;
    const read = () => db.prepare("SELECT checked_at AS checkedAt, latest_tag AS latestTag, dismissed_version AS dismissedVersion, error FROM plugin_updates WHERE id=1").get();

    function status() {
        const row = read();
        const latest = row.latestTag ? parseVersion(row.latestTag) : null;
        return {
            currentVersion, checkedAt: row.checkedAt, error: row.error,
            latestVersion: latest?.version ?? null,
            releaseUrl: row.latestTag ? `${releasePage}/tag/${encodeURIComponent(row.latestTag)}` : releasePage,
            available: Boolean(latest && isNewer(latest, current) && row.dismissedVersion !== latest.version),
        };
    }

    async function performCheck() {
        const time = now(), row = read();
        if (row.checkedAt !== null && time >= row.checkedAt && time - row.checkedAt < checkInterval) return status();
        // Claim the daily attempt before I/O, including across independent session processes.
        const claimed = db.prepare(`UPDATE plugin_updates SET checked_at=?
            WHERE id=1 AND (checked_at IS NULL OR checked_at<=? OR checked_at>?)`)
            .run(time, time - checkInterval, time);
        if (!claimed.changes) return status();
        let tag = null;
        try {
            const response = await fetchRelease(releaseAPI, {
                headers: { Accept: "application/vnd.github+json", "User-Agent": "copilot-prompt-enricher", "X-GitHub-Api-Version": "2022-11-28" },
                signal: AbortSignal.timeout(5000), redirect: "error", credentials: "omit", referrerPolicy: "no-referrer",
            });
            if (response.status !== 404) {
                if (!response.ok) throw new Error(`GitHub release check failed (HTTP ${response.status}).`);
                const release = await response.json();
                const version = parseVersion(release?.tag_name);
                if (release.draft !== false || release.prerelease !== false || version.prerelease) {
                    throw new Error("GitHub did not return a stable, published release.");
                }
                tag = release.tag_name;
            }
        } catch (error) {
            db.prepare("UPDATE plugin_updates SET error=? WHERE id=1 AND checked_at=?")
                .run(`Could not check for plugin updates: ${error.message}`, time);
            return status();
        }
        db.prepare("UPDATE plugin_updates SET latest_tag=?, error=NULL WHERE id=1 AND checked_at=?").run(tag, time);
        return status();
    }

    return {
        status,
        check() {
            if (!pending) pending = performCheck().finally(() => { pending = null; });
            return pending;
        },
        dismiss(version) {
            const row = read();
            if (!status().available || version !== parseVersion(row.latestTag).version) {
                throw new ConfigurationError("This update is no longer available. Refresh the panel.", 409);
            }
            const result = db.prepare("UPDATE plugin_updates SET dismissed_version=? WHERE id=1 AND latest_tag=?")
                .run(version, row.latestTag);
            if (!result.changes) throw new ConfigurationError("The available update changed. Refresh the panel.", 409);
            return status();
        },
    };
}
