import "./llm.css";

import type { LlmProviderKind, NetworkAddressesResponse } from "@triliumnext/commons";
import { isProviderOfKind } from "@triliumnext/commons/src/lib/llm_api.js";
import { useCallback, useEffect, useMemo, useState } from "preact/hooks";

import dialog from "../../../services/dialog";
import { t } from "../../../services/i18n";
import server from "../../../services/server";
import { isStandalone } from "../../../services/utils";
import ActionButton from "../../react/ActionButton";
import { Card, CardSection, ItemCreationRow, OptionCardSection } from "../../react/Card";
import CodeBlock from "../../react/CodeBlock";
import Collapsible from "../../react/Collapsible";
import FormTextBox from "../../react/FormTextBox";
import FormToggle from "../../react/FormToggle";
import { useTriliumOption, useTriliumOptionBool } from "../../react/hooks/options";
import Icon from "../../react/Icon";
import NoItems from "../../react/NoItems";
import { shortModelName } from "../llm_chat/model_name";
import OptionsPageHeader from "./components/OptionsPageHeader";
import AddProviderModal, { findProviderType, type LlmProviderConfig } from "./llm/AddProviderModal";

export default function LlmSettings() {
    const [aiEnabled, setAiEnabled] = useTriliumOptionBool("aiEnabled");
    // Read once for both cards: each saves the whole list, so a card holding its own copy would
    // write back the other card's providers as they were before its last edit.
    const [providersJson, setProvidersJson] = useTriliumOption("llmProviders");
    const allProviders = useMemo<LlmProviderConfig[]>(() => {
        try {
            return providersJson ? JSON.parse(providersJson) : [];
        } catch {
            return [];
        }
    }, [providersJson]);
    const setAllProviders = useCallback((newProviders: LlmProviderConfig[]) => {
        setProvidersJson(JSON.stringify(newProviders));
    }, [setProvidersJson]);

    return (
        <>
            {/* The switch governs the whole page rather than anything on it, so it belongs to the
                header — on the row below the title, clear of the dialog's own close button. */}
            <OptionsPageHeader
                helpUrl="GBBMSlVSOIGP"
                below={
                    <OptionCardSection
                        className="options-header-switch"
                        name="ai-enabled"
                        label={t("llm.enabled")}
                        description={t("llm.enabled_description")}
                    >
                        <FormToggle currentValue={aiEnabled} onChange={setAiEnabled} />
                    </OptionCardSection>
                }
            />

            {aiEnabled && (
                <>
                    <ProviderSettings kind="llm" allProviders={allProviders} setAllProviders={setAllProviders} />
                    <ProviderSettings kind="search" allProviders={allProviders} setAllProviders={setAllProviders} />
                    <ChatLimitsSettings />
                    <ModelOutputLimitsSettings allProviders={allProviders} />
                    <WebAccessSettings />
                    <McpSettings />
                </>
            )}
        </>
    );
}

/** The configured providers of one kind. Both kinds are stored in the `llmProviders` option. */
function ProviderSettings({ kind, allProviders, setAllProviders }: {
    kind: LlmProviderKind;
    /** Every configured provider, of both kinds. */
    allProviders: LlmProviderConfig[];
    setAllProviders: (providers: LlmProviderConfig[]) => void;
}) {
    const providers = useMemo(() => allProviders.filter(p => isProviderOfKind(p, kind)), [allProviders, kind]);
    // `undefined` while closed; the edited provider (or a fresh marker) while open.
    // The bumping token keys the modal so it re-initializes its wizard on every open.
    const [modalProvider, setModalProvider] = useState<LlmProviderConfig | undefined>();
    const [modalOpen, setModalOpen] = useState(false);
    const [openToken, setOpenToken] = useState(0);

    const openModal = useCallback((provider?: LlmProviderConfig) => {
        setModalProvider(provider);
        setOpenToken(token => token + 1);
        setModalOpen(true);
    }, []);

    // Upsert: editing replaces the config with the matching id, adding appends.
    const handleSaveProvider = useCallback((saved: LlmProviderConfig) => {
        setAllProviders(allProviders.some(p => p.id === saved.id)
            ? allProviders.map(p => (p.id === saved.id ? saved : p))
            : [...allProviders, saved]);
    }, [allProviders, setAllProviders]);

    const handleDeleteProvider = useCallback(async (providerId: string, providerName: string) => {
        if (!(await dialog.confirm(t("llm.delete_provider_confirmation", { name: providerName })))) {
            return;
        }
        setAllProviders(allProviders.filter(p => p.id !== providerId));
    }, [allProviders, setAllProviders]);

    const isSearch = kind === "search";

    return (<>
        <Card heading={isSearch ? t("llm.search_providers") : t("llm.model_providers")}>
            <ProviderList
                providers={providers}
                emptyIcon={isSearch ? "bx bx-search" : "bx bx-bot"}
                emptyText={isSearch ? t("llm.no_search_providers_configured") : t("llm.no_model_providers_configured")}
                onEdit={openModal}
                onDelete={handleDeleteProvider}
            />

            <ItemCreationRow buttons={[ {
                name: isSearch ? "add-search-provider-button" : "add-llm-provider-button",
                label: isSearch ? t("llm.add_search_provider") : t("llm.add_model_provider"),
                icon: "bx bx-plus",
                onClick: () => openModal()
            } ]} />
        </Card>

        <AddProviderModal
            key={openToken}
            show={modalOpen}
            existingProvider={modalProvider}
            kind={kind}
            onHidden={() => setModalOpen(false)}
            onSave={handleSaveProvider}
        />
    </>);
}

/** How much work one chat turn may do before it must summarize and stop. */
function ChatLimitsSettings() {
    const [ storedMaxSteps, setMaxSteps ] = useTriliumOption("llmMaxSteps");
    const maxSteps = Number.parseInt(storedMaxSteps, 10) || 50;

    return (
        <Card heading={t("llm.chat_limits_title")}>
            <OptionCardSection
                name="chat-max-steps"
                label={t("llm.max_steps")}
                description={t("llm.max_steps_description")}
            >
                <FormTextBox
                    type="number"
                    min={1}
                    max={200}
                    step={1}
                    currentValue={String(maxSteps)}
                    onBlur={(value) => void setMaxSteps(String(Number.parseInt(value, 10) || 50))}
                />
            </OptionCardSection>
        </Card>
    );
}

/**
 * Per-model output ceilings. The option holds a JSON object of model id to token
 * count; a row with an empty box removes the override so the built-in/default
 * limit applies again. Models come from the configured providers plus any id
 * already present in the option, so a custom model survives a provider rename.
 */
function ModelOutputLimitsSettings({ allProviders }: { allProviders: LlmProviderConfig[] }) {
    const [ rawJson, setRawJson ] = useTriliumOption("llmModelOutputTokens");
    const [ newModelId, setNewModelId ] = useState("");
    const [ newLimit, setNewLimit ] = useState("");

    const limits = useMemo<Record<string, number>>(() => {
        try {
            const parsed = rawJson ? JSON.parse(rawJson) : {};
            const result: Record<string, number> = {};
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                for (const [ id, value ] of Object.entries(parsed)) {
                    const n = Number(value);
                    if (Number.isFinite(n) && n >= 1) {
                        result[id] = Math.trunc(n);
                    }
                }
            }
            return result;
        } catch {
            return {};
        }
    }, [ rawJson ]);

    const names = useMemo(() => {
        const map: Record<string, { name: string; provider?: string }> = {};
        for (const provider of allProviders) {
            if (!isProviderOfKind(provider, "llm")) {
                continue;
            }
            for (const model of provider.selectedModels ?? []) {
                if (!map[model.id]) {
                    map[model.id] = { name: model.name ?? model.id, provider: provider.provider };
                }
            }
        }
        return map;
    }, [ allProviders ]);

    const modelIds = useMemo(() => Array.from(new Set([ ...Object.keys(limits), ...Object.keys(names) ])).sort(), [ limits, names ]);

    const saveLimits = useCallback((next: Record<string, number>) => {
        void setRawJson(JSON.stringify(next));
    }, [ setRawJson ]);

    const changeLimit = useCallback((modelId: string, value: string) => {
        const next = { ...limits };
        const parsed = Number.parseInt(value, 10);
        if (value.trim() && Number.isFinite(parsed) && parsed >= 1) {
            next[modelId] = parsed;
        } else {
            delete next[modelId];
        }
        saveLimits(next);
    }, [ limits, saveLimits ]);

    const addLimit = useCallback(() => {
        const modelId = newModelId.trim();
        const parsed = Number.parseInt(newLimit, 10);
        if (!modelId || !Number.isFinite(parsed) || parsed < 1) {
            return;
        }
        saveLimits({ ...limits, [modelId]: parsed });
        setNewModelId("");
        setNewLimit("");
    }, [ limits, newLimit, newModelId, saveLimits ]);

    return (
        <Card heading={t("llm.model_output_limits_title")} description={t("llm.model_output_limits_description")}>
            {modelIds.map(modelId => {
                const info = names[modelId];
                const label = info ? shortModelName(info.name, info.provider) : modelId;
                return (
                    <OptionCardSection
                        key={modelId}
                        name={`model-output-limit-${modelId}`}
                        label={label}
                        description={modelId !== label ? modelId : undefined}
                    >
                        <FormTextBox
                            type="number"
                            min={1}
                            step={1}
                            allowEmpty
                            currentValue={limits[modelId] !== undefined ? String(limits[modelId]) : ""}
                            onBlur={(value) => changeLimit(modelId, value)}
                        />
                    </OptionCardSection>
                );
            })}

            <OptionCardSection
                name="model-output-limit-add"
                label={t("llm.model_output_limits_add")}
                description={t("llm.model_output_limits_add_description")}
                stacked
            >
                <div className="llm-output-limit-add">
                    <FormTextBox
                        type="text"
                        currentValue={newModelId}
                        onInput={setNewModelId}
                        placeholder={t("llm.model_output_limits_add_model_placeholder")}
                    />
                    <FormTextBox
                        type="number"
                        min={1}
                        step={1}
                        currentValue={newLimit}
                        onInput={setNewLimit}
                        placeholder={t("llm.model_output_limits_add_limit_placeholder")}
                    />
                    <ActionButton
                        icon="bx bx-plus"
                        text={t("llm.model_output_limits_add")}
                        onClick={addLimit}
                    />
                </div>
            </OptionCardSection>
        </Card>
    );
}

/** Where the assistant's page reader goes when the network needs a local proxy. */
function WebAccessSettings() {
    const [ proxy, setProxy ] = useTriliumOption("llmWebPageProxy");

    return (
        <Card heading={t("llm.web_access_title")}>
            <OptionCardSection
                name="web-page-proxy"
                label={t("llm.web_page_proxy")}
                description={t("llm.web_page_proxy_description")}
                stacked
            >
                <FormTextBox
                    type="text"
                    currentValue={proxy ?? ""}
                    onBlur={(value) => void setProxy(value.trim())}
                    placeholder="socks5h://127.0.0.1:10808"
                />
            </OptionCardSection>
        </Card>
    );
}

function McpSettings() {
    const [mcpEnabled, setMcpEnabled] = useTriliumOptionBool("mcpEnabled");
    const [networkInfo, setNetworkInfo] = useState<NetworkAddressesResponse | null>(null);
    const localUrl = useMemo(() => getMcpEndpointUrl(), []);
    const tokenPlaceholder = t("llm.mcp_config_token_placeholder");

    // MCP is the one inbound part of the feature: everything else here dials out to
    // a provider, while MCP publishes Trilium's tools to programs that dial in. The
    // standalone build binds no socket — its server is a worker inside this page, and
    // /mcp is mounted on an Express app it never runs — so there is no address to
    // hand out and no ETAPI token to reach it with. Shown disabled rather than
    // hidden, so the section reads as "not in this build" instead of "not a feature".
    //
    // Forced off rather than merely left untoggleable: mcpEnabled is unsynced, but a
    // database restored from a desktop instance carries the option inside it, so the
    // stored value can be true even here.
    const mcpUnavailable = isStandalone;
    const mcpServing = mcpEnabled && !mcpUnavailable;

    // The renderer can't enumerate network interfaces itself (Node integration is
    // disabled on desktop), so reuse the endpoint the sync-from-desktop setup screen
    // already uses — it resolves the real protocol and port server-side too.
    useEffect(() => {
        if (!mcpServing) return;
        let cancelled = false;
        void server.get<NetworkAddressesResponse>("network-addresses")
            .then((info) => { if (!cancelled) setNetworkInfo(info); });
        return () => { cancelled = true; };
    }, [mcpServing]);

    // Only advertise LAN addresses when Trilium is actually bound to a reachable
    // interface; on a loopback-only binding they would all refuse the connection.
    const networkUrls = useMemo(() => {
        if (!networkInfo?.reachableOnNetwork) return [];
        return networkInfo.addresses
            .map((address) => `${address}/mcp`)
            .filter((url) => url !== localUrl);
    }, [networkInfo, localUrl]);

    return (
        <Card heading={t("llm.mcp_title")}>
            <OptionCardSection
                name="mcp-enabled"
                label={t("llm.mcp_enabled")}
                description={mcpUnavailable ? t("llm.mcp_unavailable_standalone") : t("llm.mcp_enabled_description")}
            >
                <FormToggle
                    currentValue={mcpServing}
                    onChange={setMcpEnabled}
                    disabled={mcpUnavailable}
                />
            </OptionCardSection>

            {mcpServing && (
                <>
                    <OptionCardSection
                        name="mcp-endpoint"
                        label={t("llm.mcp_endpoint_title")}
                        description={t("llm.mcp_endpoint_description")}
                        stacked
                    >
                        <div class="mcp-endpoint-list">
                            <McpEndpointGroup label={t("llm.mcp_endpoint_this_device")} urls={[localUrl]} />
                            {networkUrls.length > 0 && (
                                <McpEndpointGroup label={t("llm.mcp_endpoint_network")} urls={networkUrls} />
                            )}
                            {networkInfo && !networkInfo.reachableOnNetwork && (
                                <p class="mcp-endpoint-note">{t("llm.mcp_endpoint_loopback_only")}</p>
                            )}
                        </div>
                    </OptionCardSection>

                    <CardSection>
                        <Collapsible title={t("llm.mcp_config_title")} initiallyExpanded>
                            <p>{t("llm.mcp_config_description")}</p>
                            <CodeBlock
                                mimeType="application/json"
                                code={buildMcpClientConfig(localUrl, tokenPlaceholder)}
                                placeholder={tokenPlaceholder}
                            />
                            <p>{t("llm.mcp_config_cli_description")}</p>
                            <CodeBlock
                                mimeType="text/x-sh"
                                code={buildMcpClientCommand(localUrl, tokenPlaceholder)}
                                placeholder={tokenPlaceholder}
                                wrap
                            />
                            <p class="mcp-config-warning">{t("llm.mcp_config_warning")}</p>
                        </Collapsible>
                    </CardSection>
                </>
            )}
        </Card>
    );
}

function McpEndpointGroup({ label, urls }: { label: string; urls: string[] }) {
    return (
        <div class="mcp-endpoint-group">
            <span class="mcp-endpoint-group-label">{label}</span>
            {urls.map((url) => (
                <FormTextBox key={url} className="selectable-text" currentValue={url} readOnly />
            ))}
        </div>
    );
}

/**
 * The `.mcp.json`-style entry most clients accept (Claude Code, Codex, Cursor, VS Code).
 * `http` is used rather than the spec's `streamable-http` spelling because it is the value
 * every one of those clients understands — Claude Code treats the two as aliases, but the
 * others only recognise `http`. Either way this must not be configured as an SSE server:
 * the MCP SDK validates the `Accept` header strictly and SSE-mode clients fail to connect.
 */
export function buildMcpClientConfig(endpointUrl: string, tokenPlaceholder: string) {
    return JSON.stringify({
        mcpServers: {
            trilium: {
                type: "http",
                url: endpointUrl,
                headers: { Authorization: `Bearer ${tokenPlaceholder}` }
            }
        }
    }, null, 2);
}

export function buildMcpClientCommand(endpointUrl: string, tokenPlaceholder: string) {
    return `claude mcp add --transport http trilium ${endpointUrl} \\\n  --header "Authorization: Bearer ${tokenPlaceholder}"`;
}

function getMcpEndpointUrl() {
    // On desktop the renderer lives on `trilium-app://app/`, so window.location
    // does not point at a reachable HTTP origin. The server injects an absolute
    // httpBaseUrl in that case; in the browser we derive it from the page — using
    // the host the user actually reached Trilium on, which is not always localhost.
    if (window.glob.httpBaseUrl) {
        return `${window.glob.httpBaseUrl}/mcp`;
    }
    return `${window.location.protocol}//${window.location.host}/mcp`;
}

interface ProviderListProps {
    providers: LlmProviderConfig[];
    emptyIcon: string;
    emptyText: string;
    onEdit: (provider: LlmProviderConfig) => void;
    onDelete: (providerId: string, providerName: string) => Promise<void>;
}

function ProviderList({ providers, emptyIcon, emptyText, onEdit, onDelete }: ProviderListProps) {
    if (!providers.length) {
        return (
            <CardSection>
                <NoItems icon={emptyIcon} text={emptyText} />
            </CardSection>
        );
    }

    return <>
        {providers.map((provider) => {
            const providerType = findProviderType(provider.provider);
            return (
                <OptionCardSection
                    key={provider.id}
                    label={
                        <span className="llm-provider-name">
                            {providerType && <Icon icon={providerType.icon} />}
                            {provider.name}
                        </span>
                    }
                    description={isProviderOfKind(provider, "llm") ? <ModelList provider={provider} /> : provider.baseURL}
                >
                    <span className="tn-card-option-actions">
                        <ActionButton
                            icon="bx bx-edit"
                            text={t("llm.edit_provider")}
                            onClick={() => onEdit(provider)}
                        />
                        <ActionButton
                            className="destructive-action-icon"
                            icon="bx bx-trash"
                            text={t("llm.delete_provider")}
                            onClick={() => onDelete(provider.id, provider.name)}
                        />
                    </span>
                </OptionCardSection>
            );
        })}
    </>;
}

/** The short names of a model provider's selected models, as the chat's picker shows them. */
function ModelList({ provider }: { provider: LlmProviderConfig }) {
    const models = provider.selectedModels ?? [];
    if (!models.length) {
        return <>{t("llm.provider_no_models")}</>;
    }
    const names = models.map((model) => shortModelName(model.name, provider.provider)).join(", ");
    return <span className="llm-provider-models" title={names}>{names}</span>;
}
