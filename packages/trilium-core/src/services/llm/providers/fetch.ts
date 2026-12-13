/**
 * The transport every provider talks to its endpoint through — its model listing, and the calls
 * the vendor SDK makes on its behalf.
 *
 * It exists because `baseURL` is a free-text field. A provider configuration names where the
 * requests go, and the requests are made by the server rather than by the browser that asked for
 * them, so a base URL is an instruction to the server to connect somewhere. Left on the global
 * `fetch`, that is an instruction it follows anywhere at all — including to the address a cloud
 * instance answers its own credentials on.
 *
 * What it is *not* is a rule that endpoints must be public. Local model servers are the reason
 * half these providers exist: Ollama and LM Studio both default to loopback, and either may as
 * easily be a machine on the LAN. Those addresses stay reachable. Refused are the ranges no model
 * server is served on and only a metadata endpoint answers — see the policy in the server's
 * `safe_fetch`, which is where the address is actually vetted.
 */

import { getIfContext } from "../../context.js";
import { getLog, isValidLlmChatNoteId, type LlmCallLogEntry, type LlmCallLogTarget } from "../../log.js";
import { getRequestProvider } from "../../request.js";

const SENSITIVE_KEY = /^(?:authorization|proxy-authorization|api[-_]?key|x-api-key|x-goog-api-key|token|access[-_]?token|refresh[-_]?token|secret|password|cookie|set-cookie|session)$/i;
const INPUT_BODY_KEYS = new Set([ "messages", "input", "contents", "prompt", "system", "systemInstruction" ]);
const BINARY_PART_TYPES = new Set([ "image", "image_url", "input_image", "file", "input_file", "document", "binary" ]);

/**
 * A `fetch` for a provider endpoint, in the shape the AI SDKs take as their `fetch` option.
 *
 * On the server this resolves the host and refuses the metadata ranges; in the browser builds it
 * is the page's own `fetch`, which is all that runtime has and all it needs. Each implementation
 * says why on itself.
 */
export const llmFetch: typeof globalThis.fetch = async (input, init) => {
    const url = urlOf(input);
    const method = init?.method ?? "GET";
    const requestBody = parseBody(init?.body);
    const target: LlmCallLogTarget = { chatNoteId: activeChatNoteId() };
    const response = await getRequestProvider().fetchApi(url, init ?? {}, { allowPrivateNetwork: true });

    if (isModelCall(method, requestBody) && response.ok) {
        void (async () => {
            const responseText = await response.clone().text();
            const entry = buildLogEntry(requestBody, responseText, (response.headers.get("content-type") ?? "").includes("event-stream"));
            if (entry) {
                logCall(entry, target);
            }
        })().catch(() => {
            // 控制流：日志正文抽取失败不能让已经成功的模型调用变成失败。
        });
    }

    return response;
};

/** Best-effort logging must never turn a model call into a failure. */
function logCall(entry: LlmCallLogEntry, target: LlmCallLogTarget): void {
    try {
        getLog().llmCall(entry, target);
    } catch {
        // 控制流：日志服务未初始化或写入失败时，调用本身继续。
    }
}

function activeChatNoteId(): string | undefined {
    const noteId: unknown = getIfContext("llmChatNoteId");
    return isValidLlmChatNoteId(noteId) ? noteId : undefined;
}

/** Turns a provider's wire body into the four fields a conversation log keeps. */
function buildLogEntry(requestBody: unknown, responseText: string, eventStream: boolean): LlmCallLogEntry | null {
    if (!requestBody || typeof requestBody !== "object" || Array.isArray(requestBody)) {
        return null;
    }

    const body = requestBody as Record<string, unknown>;
    const parameters: Record<string, unknown> = {};
    for (const [ key, value ] of Object.entries(body)) {
        if (key !== "model" && !INPUT_BODY_KEYS.has(key) && !SENSITIVE_KEY.test(key)) {
            parameters[key] = redactValue(value);
        }
    }

    return {
        model: typeof body.model === "string" ? body.model : "unknown",
        parameters,
        input: extractInputText(body),
        output: eventStream ? extractStreamOutputText(responseText) : extractOutputText(responseText)
    };
}

/** Renders every role/system block as text, leaving tool definitions in `parameters`. */
function extractInputText(body: Record<string, unknown>): string {
    const lines: string[] = [];
    const system = body.system ?? body.systemInstruction;
    if (system !== undefined) {
        const text = textOf(system);
        if (text) {
            lines.push(`system: ${text}`);
        }
    }

    for (const key of [ "messages", "input", "contents", "prompt" ] as const) {
        const value = body[key];
        if (value === undefined) {
            continue;
        }
        const label = key === "messages" ? "message" : key;
        for (const item of Array.isArray(value) ? value : [ value ]) {
            const text = messageTextOf(item);
            if (text) {
                lines.push(`${label}: ${text}`);
            }
        }
    }

    return lines.join("\n");
}

function messageTextOf(value: unknown): string {
    const text = textOf(value);
    if (!text || !value || typeof value !== "object" || Array.isArray(value)) {
        return text;
    }
    const record = value as Record<string, unknown>;
    const role = typeof record.role === "string"
        ? record.role
        : typeof record.type === "string" && record.type !== "text" ? record.type : undefined;
    return role ? `${role}: ${text}` : text;
}

function textOf(value: unknown): string {
    if (value == null) {
        return "";
    }
    if (typeof value === "string") {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map(textOf).filter(Boolean).join("\n");
    }
    if (typeof value !== "object") {
        return String(value);
    }

    const record = value as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
    if (BINARY_PART_TYPES.has(type) || typeof record.data === "string") {
        return `[${type || "attachment"}]`;
    }
    if (typeof record.text === "string") {
        return record.text;
    }
    if (record.content !== undefined) {
        return textOf(record.content);
    }
    if (record.parts !== undefined) {
        return textOf(record.parts);
    }
    if (record.input !== undefined) {
        return textOf(record.input);
    }
    return JSON.stringify(redactValue(record));
}

function redactValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(redactValue);
    }
    if (value && typeof value === "object") {
        const result: Record<string, unknown> = {};
        for (const [ key, child ] of Object.entries(value)) {
            result[key] = SENSITIVE_KEY.test(key) ? "[REDACTED]" : redactValue(child);
        }
        return result;
    }
    return value;
}

function parseBody(body: BodyInit | null | undefined): unknown {
    if (body == null) {
        return null;
    }
    if (typeof body === "string") {
        try {
            return JSON.parse(body);
        } catch {
            return body;
        }
    }
    if (ArrayBuffer.isView(body)) {
        return `[binary body: ${body.byteLength} bytes]`;
    }
    if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
        return Object.fromEntries(body.entries());
    }
    if (typeof body === "object") {
        return body;
    }
    return String(body);
}

function isModelCall(method: string, body: unknown): boolean {
    const verb = method.toUpperCase();
    if (verb !== "POST" && verb !== "PUT") {
        return false;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return false;
    }
    const object = body as Record<string, unknown>;
    return [ "model", "messages", "input", "contents", "prompt" ].some(key => key in object);
}

/** Text of a buffered response, in the shape `choices`, `content`, `output` or `parts` uses. */
function extractOutputText(text: string): string {
    if (!text.trim()) {
        return "";
    }
    try {
        const chunks: string[] = [];
        collectOutput(JSON.parse(text), chunks);
        return chunks.join("\n").trim();
    } catch {
        return text.trim();
    }
}

function collectOutput(value: unknown, chunks: string[]): void {
    if (!value || typeof value !== "object") {
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            collectOutput(item, chunks);
        }
        return;
    }

    const record = value as Record<string, unknown>;
    if (Array.isArray(record.choices)) {
        collectOutput(record.choices, chunks);
    } else if (Array.isArray(record.candidates)) {
        collectOutput(record.candidates, chunks);
    } else if (Array.isArray(record.output)) {
        collectOutput(record.output, chunks);
    } else if (Array.isArray(record.content)) {
        collectOutput(record.content, chunks);
    } else if (Array.isArray(record.parts)) {
        collectOutput(record.parts, chunks);
    } else if (typeof record.output_text === "string") {
        chunks.push(record.output_text);
    } else if (typeof record.completion === "string") {
        chunks.push(record.completion);
    } else if (record.message !== undefined) {
        collectOutput(record.message, chunks);
    } else if (record.delta !== undefined) {
        collectOutput(record.delta, chunks);
    } else if (typeof record.content === "string") {
        chunks.push(record.content);
    } else if (typeof record.text === "string") {
        chunks.push(record.text);
    }
}

/** Server-sent chunks carry deltas; snapshots marked `done` would duplicate them. */
function extractStreamOutputText(text: string): string {
    const chunks: string[] = [];
    for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith("data:")) {
            continue;
        }
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") {
            continue;
        }
        try {
            collectStreamOutput(JSON.parse(payload), chunks);
        } catch {
            chunks.push(payload);
        }
    }
    return chunks.join("").trim();
}

function collectStreamOutput(value: unknown, chunks: string[]): void {
    if (!value || typeof value !== "object") {
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            collectStreamOutput(item, chunks);
        }
        return;
    }

    const record = value as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type : "";
    if (/reasoning|signature|annotation/.test(type) || type.endsWith(".done") || type.endsWith(".completed")) {
        return;
    }
    if (typeof record.delta === "string") {
        chunks.push(record.delta);
        return;
    }
    if (typeof record.text === "string") {
        chunks.push(record.text);
        return;
    }
    if (Array.isArray(record.choices)) {
        collectStreamOutput(record.choices, chunks);
    } else if (Array.isArray(record.candidates)) {
        collectStreamOutput(record.candidates, chunks);
    } else if (record.delta !== undefined) {
        collectStreamOutput(record.delta, chunks);
    } else if (Array.isArray(record.content)) {
        collectStreamOutput(record.content, chunks);
    } else if (Array.isArray(record.parts)) {
        collectStreamOutput(record.parts, chunks);
    } else if (record.message !== undefined) {
        collectStreamOutput(record.message, chunks);
    } else if (typeof record.content === "string") {
        chunks.push(record.content);
    }
}

/**
 * Why a call to {@link llmFetch} failed to get an answer. On the server, undici rejects every
 * transport failure with a `TypeError` of "fetch failed" and keeps the reason, such as
 * `connect ECONNREFUSED 192.168.1.10:8080`, in its `cause`; an error without one is described by
 * its own message.
 */
export function fetchFailureReason(error: unknown): string {
    if (!(error instanceof Error)) {
        return String(error);
    }
    return describeCause(error.cause) ?? error.message;
}

/**
 * The message of a network error. Node rejects a connection attempted on several addresses (IPv6
 * and IPv4 for `localhost`) with an `AggregateError` without a message, so its errors are listed.
 */
function describeCause(cause: unknown): string | undefined {
    if (!(cause instanceof Error)) {
        return undefined;
    }
    if (cause.message) {
        return cause.message;
    }
    if (cause instanceof AggregateError) {
        const reasons = cause.errors.map(describeCause).filter((reason) => reason !== undefined);
        if (reasons.length) {
            return reasons.join("; ");
        }
    }
    const { code } = cause as { code?: unknown };
    return typeof code === "string" ? code : undefined;
}

/**
 * The address out of whatever `fetch` was handed.
 *
 * A `Request` is refused rather than unpacked: its body is a stream that reading here would
 * consume, so honouring one means rebuilding the whole request rather than reading a field off it.
 * Nothing calls it that way — the SDKs pass a URL and an init, and so we do — and a silent
 * half-translation would be worse than the throw if anything ever did.
 */
function urlOf(input: RequestInfo | URL): string {
    if (typeof input === "string") {
        return input;
    }
    if (input instanceof URL) {
        return input.toString();
    }
    throw new Error("llmFetch does not accept a Request; pass a URL and an init instead.");
}
