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

function getLlmCallLog(query: { limit?: string } = {}) {
    const limit = Number.parseInt(query.limit ?? "100", 10) || 100;
    const contents = getLog().getLlmCallLog(limit);
    if (contents === null) {
        return t("backend_log.log-does-not-exist", { fileName: "LLM call log" });
    }
    return contents;
}

export default {
    getBackendLog,
    getLlmCallLog
};
