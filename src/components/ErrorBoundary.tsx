/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getAttributedPluginDisabler, recordLarpError } from "@utils/LarpErrorHandling";
import { LazyComponent, LazyComponentWrapper } from "@utils/lazyReact";
import { Logger } from "@utils/Logger";
import { Margins } from "@utils/margins";
import { relaunch } from "@utils/native";
import { translateHook } from "@utils/translateHook";
import type { React } from "@webpack/common";
import { ComponentType } from "react";

import { ErrorCard } from "./ErrorCard";

interface Props<T = any> {
    /** Render nothing if an error occurs */
    noop?: boolean;
    /** Fallback component to render if an error occurs */
    fallback?: React.ComponentType<React.PropsWithChildren<{ error: any; message: string; stack: string; wrappedProps: T; }>>;
    /** called when an error occurs. The props property is only available if using .wrap */
    onError?(data: { error: Error, errorInfo: React.ErrorInfo, props: T; }): void;
    /** Custom error message */
    message?: string;

    /** The props passed to the wrapped component. Only used by wrap */
    wrappedProps?: T;
}

const color = "#e78284";

const logger = new Logger("React ErrorBoundary", color);

const NO_ERROR = {};

// We might want to import this in a place where React isn't ready yet.
// Thus, wrap in a LazyComponent
const ErrorBoundary = LazyComponent(() => {
    // This component is used in a lot of files which end up importing other Webpack commons and causing circular imports.
    // For this reason, use a non import access here.
    return class ErrorBoundary extends LarpCord.Webpack.Common.React.PureComponent<React.PropsWithChildren<Props>> {
        override state = {
            error: NO_ERROR as any,
            stack: "",
            message: "",
            pluginName: "",
            code: "",
            restartNeeded: false
        };

        retryRender = () => this.setState({ error: NO_ERROR, stack: "", message: "", pluginName: "", code: "" });

        copyReport = () => {
            // message/stack in state were replaced with the record's scrubbed fields in componentDidCatch
            navigator.clipboard?.writeText(`${this.state.pluginName}\n${this.state.message}\n${this.state.stack}`)?.catch(() => { });
        };

        static getDerivedStateFromError(error: unknown) {
            return { error };
        }

        override componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
            this.props.onError?.({ error, errorInfo, props: this.props.wrappedProps });
            logger.error(`${this.props.message || "A component threw an Error"}\n`, error, errorInfo.componentStack);
            const record = recordLarpError({ source: "ui-boundary", code: "ERR_UI_RENDER", error });
            this.setState({ pluginName: record.pluginName ?? "", code: record.code, message: record.sanitizedMessage, stack: record.sanitizedStack });
        }

        get isNoop() {
            if (IS_DEV) return false;
            return this.props.noop;
        }

        override render() {
            if (this.state.error === NO_ERROR) return this.props.children;

            if (this.isNoop) return null;

            if (this.props.fallback)
                return (
                    <this.props.fallback
                        wrappedProps={this.props.wrappedProps}
                        {...this.state}
                    >
                        {this.props.children}
                    </this.props.fallback>
                );

            const { translate } = translateHook;
            const msg = this.props.message || translate("This little part of LarpCord tripped over itself. Everything else still works, and the details below help us fix it.");
            const { code, pluginName, restartNeeded } = this.state;
            const label = [code, pluginName].filter(Boolean).join(" · ");
            const disable = pluginName && getAttributedPluginDisabler(pluginName);

            return (
                <ErrorCard style={{ overflow: "hidden" }}>
                    <h1>{translate("Oopsie! (｡•́︿•̀｡)")}</h1>
                    <p>{msg}{label && ` (${label})`}</p>
                    <div className="ec-error-boundary-actions">
                        <button onClick={this.retryRender}>{translate("Retry Render")}</button>
                        {restartNeeded ? <button onClick={relaunch}>{translate("Restart now")}</button> : !!disable && (
                            <button onClick={() => {
                                const restart = disable();
                                if (restart) this.setState({ restartNeeded: true });
                                else if (restart === false) this.retryRender();
                            }}>{translate("Disable Offending Plugin")}</button>
                        )}
                        <button onClick={this.copyReport}>{translate("Copy Sanitized Report")}</button>
                    </div>
                    <code>
                        {this.state.message}
                        {!!this.state.stack && (
                            <pre className={Margins.top8}>
                                {this.state.stack}
                            </pre>
                        )}
                    </code>
                </ErrorCard>
            );
        }
    };
}) as
    LazyComponentWrapper<React.ComponentType<React.PropsWithChildren<Props>> & {
        wrap<T extends object = any>(Component: React.ComponentType<T>, errorBoundaryProps?: Omit<Props<T>, "wrappedProps"> & { displayName?: string; }): React.FunctionComponent<T>;
    }>;

ErrorBoundary.wrap = (Component, errorBoundaryProps) => {
    const wrapper: ComponentType<any> = props => (
        <ErrorBoundary {...errorBoundaryProps} wrappedProps={props}>
            <Component {...props} />
        </ErrorBoundary>
    );

    if (errorBoundaryProps?.displayName) {
        wrapper.displayName = errorBoundaryProps.displayName;
    }

    return wrapper;
};

export default ErrorBoundary;
