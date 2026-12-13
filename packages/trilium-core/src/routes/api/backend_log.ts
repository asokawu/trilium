"use strict";

import { getLog } from "../../services/log.js";
import { t } from "i18next";

function getBackendLog() {
    const contents = getLog().getLogContents();
    if (contents === null) {
        return t("backend_log.log-does-not-exist", { fileName: "current log" });
    }
    return contents;
}

function getLlmCallLog(req: { query?: Record<string, unknown> } = {}) {
    const query = req.query ?? {};
    const limit = Number.parseInt(stringParam(query.limit) ?? "100", 10) || 100;
    const contents = getLog().getLlmCallLog(limit, stringParam(query.chatNoteId));
    if (contents === null) {
        return t("backend_log.log-does-not-exist", { fileName: "LLM call log" });
    }
    return contents;
}

function stringParam(value: unknown): string | undefined {
    if (typeof value === "string") {
        return value;
    }
    if (Array.isArray(value) && typeof value[0] === "string") {
        return value[0];
    }
    return undefined;
}

export default {
    getBackendLog,
    getLlmCallLog
};
