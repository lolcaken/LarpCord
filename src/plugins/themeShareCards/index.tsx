/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { Button } from "@components/Button";
import { saveDesign } from "@plugins/themeStudio";
import { fromShareCode, ThemeDesign } from "@plugins/themeStudio/design";
import { Devs } from "@utils/constants";
import { t } from "@utils/i18n";
import definePlugin from "@utils/types";
import { showToast, Toasts } from "@webpack/common";

const SHARE_CODE = /ECS1:[A-Za-z0-9+/=]+/;

function Swatch({ color, label }: { color: string; label: string; }) {
    return (
        <span className="ec-theme-share-swatch-wrap">
            <span
                className="ec-theme-share-swatch"
                style={{ background: color || "var(--background-modifier-accent)" }}
            />
            <span>{label}: {color || t("Discord default")}</span>
        </span>
    );
}

function ThemeShareCard({ design }: { design: ThemeDesign; }) {
    const apply = () => {
        saveDesign(design);
        showToast(t("Theme applied"), Toasts.Type.SUCCESS);
    };

    return (
        <div className="ec-theme-share-card">
            <div className="ec-theme-share-head">
                <span className="ec-theme-share-title">{t("LarpCord Theme")}</span>
                <Button size="small" onClick={apply}>{t("Apply Theme")}</Button>
            </div>
            <div className="ec-theme-share-meta">
                <Swatch color={design.accent} label={t("Accent")} />
                <Swatch color={design.background} label={t("Background")} />
                <span>{t("Font")}: {design.font || t("Discord default")}</span>
                <span>{t("Radius")}: {design.radius}x</span>
                {!!design.glass && <span>{t("Glass")}: {design.glass}px</span>}
            </div>
        </div>
    );
}

export default definePlugin({
    name: "ThemeShareCards",
    description: "Shows a preview card with an Apply button under messages that contain a Theme Studio share code (ECS1:…).",
    tags: ["Appearance", "Chat", "Utility"],
    authors: [Devs.rootpoi],

    renderMessageAccessory: props => {
        const content: string = props.message?.content ?? "";
        // Almost every message has no code in it; this check keeps the timeline free of parsing work
        if (!content.includes("ECS1:")) return null;

        const match = SHARE_CODE.exec(content);
        if (!match) return null;

        // fromShareCode only ever builds a design through normalizeDesign: validated hex colors, known
        // fonts and bounded numbers, nothing that can carry CSS of its own
        const design = fromShareCode(match[0]);
        return design ? <ThemeShareCard design={design} /> : null;
    }
});
