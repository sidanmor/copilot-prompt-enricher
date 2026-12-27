import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { extractUserText } from "./user-text.mjs";
import { CAPABILITIES, ConfigurationError, defaultConfiguration, INSTRUCTION_VERSION, validateConfiguration } from "./configuration.mjs";
import { OUTCOME_REASONS } from "./outcomes.mjs";

function readSavedConfiguration(json) {
    let saved;
    try { saved = JSON.parse(json); }
    catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new ConfigurationError("Saved enrichment settings are not valid JSON.");
    }
    let upgraded = saved;
    if (saved?.schemaVersion === 1 && !Object.hasOwn(saved, "model")) upgraded = { ...saved, schemaVersion: 2, model: "auto" };
    const flags = upgraded?.capabilities;
    if (!flags || typeof flags !== "object" || Array.isArray(flags) ||
        Object.values(flags).some((value) => typeof value !== "boolean")) {
        throw new ConfigurationError("Every known capability must have a checked or unchecked value.");
    }
    const capabilities = Object.fromEntries(CAPABILITIES.map(({ id, default: value }) =>
        [id, Object.hasOwn(flags, id) ? flags[id] : value]));
    if (Object.keys(capabilities).some((id) => !Object.hasOwn(flags, id))) {
        upgraded = { ...upgraded, capabilities: { ...flags, ...capabilities } };
    }
    // Keep flags from newer processes on disk, but expose only the ones this process understands.
    return { config: validateConfiguration({ ...upgraded, capabilities }), stored: upgraded, migrated: upgraded !== saved };
}

export class History {
    constructor(path) {
        mkdirSync(dirname(path), { recursive: true });
        this.db = new DatabaseSync(path);
        this.db.exec(`
            PRAGMA busy_timeout=5000;
            PRAGMA journal_mode=WAL;
            PRAGMA secure_delete=ON;
            CREATE TABLE IF NOT EXISTS records (
                id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL,
                original TEXT NOT NULL, enriched TEXT, status TEXT NOT NULL,
                started_at INTEGER NOT NULL, finished_at INTEGER, duration_ms INTEGER,
                error TEXT, instruction_version TEXT NOT NULL, reason TEXT
            );
            CREATE INDEX IF NOT EXISTS records_session_time ON records(session_id, started_at DESC);
            CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
            INSERT OR IGNORE INTO settings VALUES ('retention_days', 30);
            CREATE TABLE IF NOT EXISTS enrichment_configuration (
                id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, config_json TEXT NOT NULL
            );
        `);
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const columns = this.db.prepare("PRAGMA table_info(records)").all();
            if (!columns.some((column) => column.name === "configuration_json")) {
                this.db.exec("ALTER TABLE records ADD COLUMN configuration_json TEXT");
            }
            if (!columns.some((column) => column.name === "reason")) {
                this.db.exec("ALTER TABLE records ADD COLUMN reason TEXT");
            }
            this.db.prepare("INSERT OR IGNORE INTO enrichment_configuration VALUES (1, 0, ?)").run(JSON.stringify(defaultConfiguration()));
            const saved = this.db.prepare("SELECT config_json FROM enrichment_configuration WHERE id=1").get();
            // Leave unreadable preferences intact so a settings problem cannot prevent history from opening.
            let settings;
            try { settings = readSavedConfiguration(saved.config_json); }
            catch (error) {
                if (!(error instanceof ConfigurationError)) throw error;
            }
            if (settings?.migrated) {
                this.db.prepare("UPDATE enrichment_configuration SET config_json=?, revision=revision+1 WHERE id=1")
                    .run(JSON.stringify(settings.stored));
            }
            this.db.exec("COMMIT");
        } catch (error) {
            this.db.exec("ROLLBACK");
            throw error;
        }
        this.cleanOriginals();
    }

    cleanOriginals() {
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const rows = this.db.prepare("SELECT id, original FROM records WHERE kind='submission' AND (original LIKE '%<app_user_message_source_json>%' OR LTRIM(original, ' ' || char(9, 10, 13)) LIKE '<system%')").all();
            const update = this.db.prepare("UPDATE records SET original=? WHERE id=?");
            const remove = this.db.prepare("DELETE FROM records WHERE id=?");
            for (const row of rows) {
                const original = extractUserText(row.original);
                if (original === row.original) continue;
                if (original.trim()) update.run(original, row.id);
                else remove.run(row.id);
            }
            this.db.exec("COMMIT");
        } catch (error) {
            this.db.exec("ROLLBACK");
            throw error;
        }
    }

    maintain(force = false) {
        const now = Date.now();
        if (!force && this.lastMaintenanceAt !== undefined && now - this.lastMaintenanceAt < 60000) return;
        const days = this.retention();
        if (days) this.db.prepare("DELETE FROM records WHERE started_at < ?").run(now - days * 86400000);
        this.db.prepare(`UPDATE records SET status='failed', reason='interrupted', error='Enrichment was interrupted or its provider stopped.',
            finished_at=? WHERE status='enriching' AND started_at < ?`).run(now, now - 120000);
        this.lastMaintenanceAt = now;
    }

    revision() {
        this.maintain();
        const { data_version: external } = this.db.prepare("PRAGMA data_version").get();
        const { changes } = this.db.prepare("SELECT total_changes() AS changes").get();
        return `${external}:${changes}`;
    }

    begin({ sessionId, prompt, kind = "submission", configuration = null }) {
        if (typeof sessionId !== "string" || !sessionId) throw new Error("Source session ID is required for recording.");
        if (kind === "submission") prompt = extractUserText(prompt);
        const id = randomUUID();
        this.db.prepare(`INSERT INTO records
            (id, session_id, kind, original, status, started_at, instruction_version, configuration_json)
            VALUES (?, ?, ?, ?, 'enriching', ?, ?, ?)`).run(id, sessionId, kind, prompt, Date.now(),
                configuration ? INSTRUCTION_VERSION : "detailed-v1", configuration ? JSON.stringify(configuration) : null);
        return id;
    }

    finish(id, { status, enriched = null, error = null, reason = null }) {
        if (!["enriched", "failed", "bypassed", "disabled", "skipped"].includes(status)) throw new Error("Invalid history outcome.");
        if (reason !== null && !Object.hasOwn(OUTCOME_REASONS, reason)) throw new Error("Invalid history outcome reason.");
        const now = Date.now();
        this.db.prepare(`UPDATE records SET status=?, enriched=?, error=?, reason=?, finished_at=?,
            duration_ms=?-started_at WHERE id=? AND status='enriching'`).run(status, enriched, error, reason, now, now, id);
    }

    sessions() {
        this.maintain();
        return this.db.prepare(`SELECT session_id AS id, MAX(started_at) AS lastActivity,
            COUNT(*) AS count, SUM(status='enriched') AS enrichedCount FROM records GROUP BY session_id
            ORDER BY lastActivity DESC`).all();
    }

    list(sessionId, page = 0, kind = "all") {
        if (!Number.isInteger(page) || page < 0 || page > 100000) throw new Error("Invalid history page.");
        if (!["all", "submission", "preview"].includes(kind)) throw new Error("Invalid history filter.");
        this.maintain();
        const filter = kind === "all" ? "" : " AND kind=?";
        const args = kind === "all" ? [sessionId] : [sessionId, kind];
        const total = this.db.prepare(`SELECT COUNT(*) AS count FROM records WHERE session_id=?${filter}`).get(...args).count;
        const records = this.db.prepare(`SELECT id, kind, status, reason, started_at AS startedAt,
            duration_ms AS durationMs, substr(original, 1, 110) AS preview
            FROM records WHERE session_id=?${filter} ORDER BY started_at DESC, id DESC LIMIT 25 OFFSET ?`)
            .all(...args, page * 25);
        return { records, total, page, pageSize: 25 };
    }

    position(record, kind = "all") {
        if (!["all", "submission", "preview"].includes(kind)) throw new Error("Invalid history filter.");
        const filter = kind === "all" ? "" : " AND kind=?";
        return this.db.prepare(`SELECT COUNT(*) AS position FROM records
            WHERE session_id=? AND (started_at>? OR (started_at=? AND id>?))${filter}`)
            .get(record.sessionId, record.startedAt, record.startedAt, record.id, ...(kind === "all" ? [] : [kind])).position;
    }

    get(id) {
        const record = this.db.prepare(`SELECT id, session_id AS sessionId, kind, original, enriched, status, reason,
            started_at AS startedAt, finished_at AS finishedAt, duration_ms AS durationMs,
            error, instruction_version AS instructionVersion, configuration_json AS configurationJson FROM records WHERE id=?`).get(id);
        if (!record) return null;
        const { configurationJson, ...values } = record;
        return { ...values, configuration: configurationJson ? JSON.parse(configurationJson) : null };
    }

    configuration() {
        const row = this.db.prepare("SELECT revision, config_json FROM enrichment_configuration WHERE id=1").get();
        return { revision: row.revision, config: readSavedConfiguration(row.config_json).config };
    }

    saveConfiguration(config, expectedRevision) {
        const validated = validateConfiguration(config);
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new ConfigurationError("A valid settings revision is required.");
        const conflict = () => new ConfigurationError("Settings changed in another panel. Discard your draft to load the latest settings before saving again.", 409);
        const row = this.db.prepare("SELECT config_json FROM enrichment_configuration WHERE id=1 AND revision=?").get(expectedRevision);
        if (!row) throw conflict();
        const { stored } = readSavedConfiguration(row.config_json);
        const updated = { ...validated, capabilities: { ...stored.capabilities, ...validated.capabilities } };
        const result = this.db.prepare(`UPDATE enrichment_configuration SET config_json=?, revision=revision+1
            WHERE id=1 AND revision=? RETURNING revision`).get(JSON.stringify(updated), expectedRevision);
        if (!result) throw conflict();
        return { revision: result.revision, config: validated };
    }

    retention() {
        return this.db.prepare("SELECT value FROM settings WHERE key='retention_days'").get().value;
    }

    setRetention(days) {
        if (![0, 7, 30, 90].includes(days)) throw new Error("Retention must be 0, 7, 30, or 90 days.");
        this.db.prepare("UPDATE settings SET value=? WHERE key='retention_days'").run(days);
        this.maintain(true);
    }

    clear(sessionId) {
        if (typeof sessionId !== "string" || !sessionId) throw new Error("Select a session to clear.");
        this.db.prepare("DELETE FROM records WHERE session_id=?").run(sessionId);
        this.db.exec("PRAGMA wal_checkpoint(PASSIVE)");
    }

    close() { this.db.close(); }
}
