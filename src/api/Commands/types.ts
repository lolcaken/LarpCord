/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Command } from "@larpcord/discord-types";
export { ApplicationCommandInputType, ApplicationCommandOptionType, ApplicationCommandType } from "@larpcord/discord-types/enums";

export interface LarpCordCommand extends Command {
    isLarpCordCommand?: boolean;
}
