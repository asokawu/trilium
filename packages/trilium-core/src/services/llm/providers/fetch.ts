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

import { getLog, type LlmCallLogEntry } from "../../log.js";
import { getRequestProvider } from "../../request.js";

const REDACTED = "[REDACTED]";
const SENSITIVE_KEY = /^(?:authorization|proxy-authorization|api[-_]?key|x-api-key|x-goog-api-key|token|access[-_]?token|refresh[-_]?token|secret|password|cookie|set-cookie|session)$/i;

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
    const started = Date.now();
    const entry: LlmCallLogEntry = {
        id: newLogId(),
        timestamp: new Date().toISOString(),
        method: method.toUpperCase(),
        url: redactUrl(url),
        request: {
            headers: headerRecord(init?.headers),
            body: redactValue(requestBody)
        }
    };

    try {
        const response = await getRequestProvider().fetchApi(url, init ?? {}, { allowPrivateNetwork: true });
        if (isModelCall(method, requestBody)) {
            void (async () => {
                const body = await responseBody(response);
                logCall({
                    ...entry,
                    response: {
                        status: response.status,
                        statusText: response.statusText,
                        headers: headerRecord(response.headers),
                        body
                    },
                    durationMs: Date.now() - started
                });
            })().catch(error => logCall({
                ...entry,
                durationMs: Date.now() - started,
                error: `response log capture failed: ${error instanceof Error ? error.message : String(error)}`
            }));
        }
        return response;
    } catch (error) {
        if (isModelCall(method, requestBody)) {
            logCall({ ...entry, durationMs: Date.now() - started, error: fetchFailureReason(error) });
        }
        throw error;
    }
};

/** Best-effort logging must never turn a model call into a failure. */
function logCall(entry: LlmCallLogEntry): void {
    try {
        getLog().llmCall(entry);
    } catch {
        // 控制流：日志服务未初始化或写入失败时，调用本身继续。
    }
}

function newLogId(): string {
    const webCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    return webCrypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function redactValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(redactValue);
    }
    if (value && typeof value === "object") {
        const result: Record<string, unknown> = {};
        for (const [key, child] of Object.entries(value)) {
            result[key] = SENSITIVE_KEY.test(key) ? REDACTED : redactValue(child);
        }
        return result;
    }
    return value;
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
    if (!headers) {
        return {};
    }
    const result: Record<string, string> = {};
    if (typeof Headers !== "undefined" && headers instanceof Headers) {
        for (const [key, value] of headers.entries()) {
            result[key] = SENSITIVE_KEY.test(key) ? REDACTED : value;
        }
    } else if (Array.isArray(headers)) {
        for (const [key, value] of headers) {
            result[key] = SENSITIVE_KEY.test(key) ? REDACTED : String(value);
        }
    } else {
        for (const [key, value] of Object.entries(headers)) {
            result[key] = SENSITIVE_KEY.test(key) ? REDACTED : String(value);
        }
    }
    return result;
}

function redactUrl(raw: string): string {
    try {
        const url = new URL(raw);
        for (const key of Array.from(new Set(url.searchParams.keys()))) {
            if (SENSITIVE_KEY.test(key)) {
                url.searchParams.delete(key);
                url.searchParams.set(key, REDACTED);
            }
        }
        return url.toString();
    } catch {
        return raw;
    }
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

async function responseBody(response: Response): Promise<unknown> {
    try {
        const text = await response.clone().text();
        if (!text) {
            return null;
        }
        if ((response.headers.get("content-type") ?? "").includes("event-stream")) {
            return redactEventStream(text);
        }
        try {
            return redactValue(JSON.parse(text));
        } catch {
            return text;
        }
    } catch (error) {
        return `[response body capture failed: ${error instanceof Error ? error.message : String(error)}]`;
    }
}

function redactEventStream(text: string): string {
    return text.split("\n").map(line => {
        if (!line.startsWith("data:")) {
            return line;
        }
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") {
            return line;
        }
        try {
            return `data: ${JSON.stringify(redactValue(JSON.parse(payload)))}`;
        } catch {
            return line;
        }
    }).join("\n");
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
 * Nothing calls it that way — the SDKs pass a URL and an init, and so do we — and a silent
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
