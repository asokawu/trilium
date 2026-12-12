export interface LayerFilterGroup {
    name: string;
    values: string[];
    checked: boolean;
}

interface LayerFilterPanelProps {
    groups: LayerFilterGroup[];
    onToggle(index: number): void;
}

/**
 * A small panel over the map holding one checkbox per effective group, configured or discovered
 * from the map's subtree. Every word it shows is the group's own name; the panel only renders what
 * it is given.
 */
export default function LayerFilterPanel({ groups, onToggle }: LayerFilterPanelProps) {
    return (
        <div
            className="tn-overlay-panel"
            style={{
                position: "absolute",
                top: "calc(var(--geo-map-search-top) + var(--geo-map-toolbar-height) + var(--geo-map-toolbar-height) + var(--geo-map-inset) + var(--geo-map-inset))",
                insetInlineStart: "var(--geo-map-inset-start)",
                zIndex: 3,
                minWidth: 140,
                maxWidth: "calc(100% - var(--geo-map-inset-start) - var(--geo-map-inset-end))",
                maxHeight: "40%",
                background: "var(--geo-map-panel-background)",
                color: "var(--geo-map-panel-text-color)",
                borderColor: "var(--geo-map-panel-border-color)"
            }}
        >
            <div className="tn-overlay-panel-body" style={{ padding: "8px 10px" }}>
                {groups.map((group, index) => (
                    <label
                        key={index}
                        style={{ display: "flex", alignItems: "center", gap: 6, padding: "3px 0", cursor: "pointer" }}
                    >
                        <input
                            type="checkbox"
                            checked={group.checked}
                            onChange={() => onToggle(index)}
                        />
                        <span style={{ fontWeight: 550 }}>{group.name}</span>
                    </label>
                ))}
            </div>
        </div>
    );
}
