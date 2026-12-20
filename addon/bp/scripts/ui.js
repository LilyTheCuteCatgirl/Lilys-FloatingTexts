import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { world, system } from "@minecraft/server";
import { dimensions, rememberSavedText } from "./index";

const colorNames = [
    "§4Dark Red§r",
    "§mMaterial Redstone§r",
    "§cRed§r",
    "§nMaterial Copper§r",
    "§6Gold§r",
    "§pMaterial Gold§r",
    "§gMinecoin Gold§r",
    "§eYellow§r",
    "§2Dark Green§r",
    "§qMaterial Emerald§r",
    "§aGreen§r",
    "§3Dark Aqua§r",
    "§sMaterial Diamond§r",
    "§bAqua§r",
    "§1Dark Blue§r",
    "§tMaterial Lapis§r",
    "§9Blue§r",
    "§5Dark Purple§r",
    "§uMaterial Amethyst§r",
    "§dLight Purple§r",
    "§0Black§r",
    "§jMaterial Netherite§r",
    "§8Dark Gray§r",
    "§7Gray§r",
    "§iMaterial Iron§r",
    "§hMaterial Quartz§r",
    "§fWhite§r",
];
const colorCodes = [
    "§4",
    "§m",
    "§c",
    "§n",
    "§6",
    "§p",
    "§g",
    "§e",
    "§2",
    "§q",
    "§a",
    "§3",
    "§s",
    "§b",
    "§1",
    "§t",
    "§9",
    "§5",
    "§u",
    "§d",
    "§0",
    "§j",
    "§8",
    "§7",
    "§i",
    "§h",
    "§f",
];

const FLOATING_TEXT_TYPE_TEXT = 0;
const FLOATING_TEXT_TYPE_SCOREBOARD = 1;
const FLOATING_TEXT_TYPE_SCORE_TEXT = 2;
const FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT = 3;

const FLOATING_TEXT_UI_DELETE_TAG = "lilytext_ui_delete";
// Legacy v4.1.0 single-property backup.
const FLOATING_TEXT_BACKUP_PROPERTY = "lilytext:floatingTextBackups";

// New v4.1.1+ per-floating-text backup storage.
const FLOATING_TEXT_BACKUP_PROPERTY_PREFIX = "lilytext:floatingTextBackup:";

const FLOATING_TEXT_BACKUP_ID_PROPERTY = "lilytext:backupId";

const OBJECTIVE_FORMATS_PROPERTY = "lilytext:objectiveFormats";

const objectiveFormatTypeNames = ["Normal Number", "Time Objective", "Compact Number"];

const objectiveTimeUnitNames = [
    "Ticks - objective goes up every tick",
    "Seconds - objective goes up once per second",
    "Minutes - objective goes up once per minute",
    "Hours - objective goes up once per hour",
];

const objectiveTimeUnitValues = ["ticks", "seconds", "minutes", "hours"];

const objectiveTimeFormatNames = [
    "Compact - 1h 2m 3s",
    "Clock - 01:02:03",
    "Short Clock - 2:03 or 1:02:03",
    "Long - 1 hour, 2 minutes, 3 seconds",
];

const objectiveTimeFormatValues = ["compact", "clock", "short_clock", "long"];

const objectiveCompactModeNames = ["Compact Suffix - 1.5k / 2.5M", "Separator Only - 1,500 / 2,500,000"];

const objectiveCompactModeValues = ["compact", "separator"];

const objectiveCompactDecimalNames = [
    "0 Decimal Places - 2k",
    "1 Decimal Place - 1.5k",
    "2 Decimal Places - 1.25k",
    "3 Decimal Places - 1.234k",
];

const objectiveCompactDecimalValues = [0, 1, 2, 3];

const objectiveCompactSeparatorNames = ["Comma - 1,000,000", "Space - 1 000 000", "Dot - 1.000.000", "None - 1000000"];

const objectiveCompactSeparatorValues = [",", " ", ".", ""];

const objectiveCompactSuffixStyleNames = ["Standard - k, M, B, T", "Uppercase - K, M, B, T", "Lowercase - k, m, b, t"];

const objectiveCompactSuffixStyleValues = ["standard", "upper", "lower"];

function safeJsonParse(value, fallback = null) {
    try {
        if (typeof value !== "string") return fallback;

        return JSON.parse(value);
    } catch {
        return fallback;
    }
}

function loadObjectiveFormats() {
    const formats = safeJsonParse(world.getDynamicProperty(OBJECTIVE_FORMATS_PROPERTY), {});

    if (!formats || typeof formats !== "object" || Array.isArray(formats)) {
        return {};
    }

    return formats;
}

function saveObjectiveFormats(formats) {
    if (!formats || Object.keys(formats).length === 0) {
        world.setDynamicProperty(OBJECTIVE_FORMATS_PROPERTY, undefined);

        return;
    }

    world.setDynamicProperty(OBJECTIVE_FORMATS_PROPERTY, JSON.stringify(formats));
}

function getObjectiveTimeUnitLabel(unit) {
    const index = objectiveTimeUnitValues.indexOf(unit);

    return index === -1 ? "Seconds" : objectiveTimeUnitNames[index].split(" - ")[0];
}

function getObjectiveTimeFormatLabel(format) {
    const index = objectiveTimeFormatValues.indexOf(format);

    return index === -1 ? "Compact" : objectiveTimeFormatNames[index].split(" - ")[0];
}

function getObjectiveCompactModeLabel(mode) {
    const index = objectiveCompactModeValues.indexOf(mode);

    return index === -1 ? "Compact Suffix" : objectiveCompactModeNames[index].split(" - ")[0];
}

function getObjectiveCompactDecimalLabel(decimalPlaces) {
    const index = objectiveCompactDecimalValues.indexOf(Number(decimalPlaces));

    return index === -1 ? "1 Decimal Place" : objectiveCompactDecimalNames[index].split(" - ")[0];
}

function describeObjectiveFormat(format) {
    if (!format || typeof format !== "object") {
        return "Unknown Format";
    }

    if (format.type === "time") {
        return `Time Objective | Counts in ${getObjectiveTimeUnitLabel(format.unit)} | ${getObjectiveTimeFormatLabel(format.format)}`;
    }

    if (format.type === "compact") {
        return `Compact Number | ${getObjectiveCompactModeLabel(format.mode)} | ${getObjectiveCompactDecimalLabel(format.decimalPlaces)}`;
    }

    if (format.type === "normal") {
        return `Normal Number | ${format.template ?? "{objective}"}`;
    }

    return "Normal Number";
}

function parseTickDelay(value, fallback = 20) {
    const ticks = Math.floor(Number(value));

    if (!Number.isFinite(ticks) || ticks < 1) {
        return fallback;
    }

    return ticks;
}

function menuReject(viewer, reason, nextMenu) {
    viewer.playSound("note.bass");
    nextMenu(viewer, reason);
}

function getFloatingTextType(entity) {
    const value = Number(entity.getProperty("lilytext:is_scoreboard"));

    return Number.isFinite(value) ? value : FLOATING_TEXT_TYPE_TEXT;
}

function createFloatingTextBackupId() {
    return `${Date.now().toString(36)}_${Math.floor(Math.random() * 999999999).toString(36)}`;
}

function getOrCreateFloatingTextBackupId(entity) {
    let backupId = entity.getDynamicProperty(FLOATING_TEXT_BACKUP_ID_PROPERTY);

    if (typeof backupId !== "string" || backupId.length === 0) {
        backupId = createFloatingTextBackupId();
        entity.setDynamicProperty(FLOATING_TEXT_BACKUP_ID_PROPERTY, backupId);
    }

    return backupId;
}

function getShortDimensionId(dimension) {
    switch (dimension.id) {
        case "minecraft:nether":
        case "nether":
            return "nether";

        case "minecraft:the_end":
        case "the_end":
            return "the_end";

        case "minecraft:overworld":
        case "overworld":
        default:
            return "overworld";
    }
}

function getFloatingTextBackupKey(backupId) {
    return `${FLOATING_TEXT_BACKUP_PROPERTY_PREFIX}${backupId}`;
}

function loadLegacyFloatingTextBackups() {
    const backups = safeJsonParse(world.getDynamicProperty(FLOATING_TEXT_BACKUP_PROPERTY), {});
    if (!backups || typeof backups !== "object" || Array.isArray(backups)) return {};

    return backups;
}

function saveLegacyFloatingTextBackups(backups) {
    if (!backups || Object.keys(backups).length === 0) {
        world.setDynamicProperty(FLOATING_TEXT_BACKUP_PROPERTY, undefined);

        return;
    }

    world.setDynamicProperty(FLOATING_TEXT_BACKUP_PROPERTY, JSON.stringify(backups));
}

function getFloatingTextBackup(backupId) {
    if (typeof backupId !== "string" || backupId.length === 0) return null;

    const backup = safeJsonParse(world.getDynamicProperty(getFloatingTextBackupKey(backupId)), null);

    if (backup && typeof backup === "object" && !Array.isArray(backup)) {
        return backup;
    }

    const legacyBackups = loadLegacyFloatingTextBackups();
    const legacyBackup = legacyBackups[backupId];

    if (legacyBackup && typeof legacyBackup === "object" && !Array.isArray(legacyBackup)) {
        return legacyBackup;
    }

    return null;
}

function saveFloatingTextBackup(entity, typeOverride = null) {
    const backupId = getOrCreateFloatingTextBackupId(entity);
    const location = entity.location;

    const scoreboardData = entity.getDynamicProperty("lilytext:scoreboardData");
    const scoreTextData = entity.getDynamicProperty("lilytext:scoreTextData");
    const blinkingScoreTextData = entity.getDynamicProperty("lilytext:blinkingScoreTextData");

    const oldBackup = getFloatingTextBackup(backupId);

    const backup = {
        backupId,
        type: typeOverride ?? getFloatingTextType(entity),
        dimensionId: getShortDimensionId(entity.dimension),
        location: {
            x: location.x,
            y: location.y,
            z: location.z,
        },
        nameTag: entity.nameTag,
        scoreboardData: typeof scoreboardData === "string" ? scoreboardData : oldBackup?.scoreboardData,
        scoreTextData: typeof scoreTextData === "string" ? scoreTextData : oldBackup?.scoreTextData,
        blinkingScoreTextData: typeof blinkingScoreTextData === "string" ? blinkingScoreTextData : oldBackup?.blinkingScoreTextData,
        uiDeleted: false,
    };

    rememberSavedText(entity, backup);
    world.setDynamicProperty(getFloatingTextBackupKey(backupId), JSON.stringify(backup));

    // If this backup still exists in the old giant v4.1.0 property, remove it from there.
    const legacyBackups = loadLegacyFloatingTextBackups();

    if (legacyBackups[backupId]) {
        delete legacyBackups[backupId];
        saveLegacyFloatingTextBackups(legacyBackups);
    }
}

function removeFloatingTextBackup(entity) {
    const backupId = entity.getDynamicProperty(FLOATING_TEXT_BACKUP_ID_PROPERTY);
    if (typeof backupId !== "string") return;

    world.setDynamicProperty(getFloatingTextBackupKey(backupId), undefined);

    // Also remove from old v4.1.0 storage if present.
    const legacyBackups = loadLegacyFloatingTextBackups();

    if (legacyBackups[backupId]) {
        delete legacyBackups[backupId];
        saveLegacyFloatingTextBackups(legacyBackups);
    }
}

function deleteFloatingText(entity) {
    try {
        removeFloatingTextBackup(entity);

        try {
            entity.setDynamicProperty("lilytext:uiDelete", true);
        } catch {}

        try {
            entity.addTag(FLOATING_TEXT_UI_DELETE_TAG);
        } catch {}

        entity.remove();

        return true;
    } catch (error) {
        console.warn(`[LilyText] Failed to delete floating text: ${error}`);

        return false;
    }
}

function getLoadedFloatingTexts() {
    const foundEntities = [];

    for (const dimension of dimensions) {
        dimension.getEntities({ type: "minecraft:egg", families: ["floating_text"] }).forEach((entity) => foundEntities.push(entity));
    }

    return foundEntities;
}

function getFloatingTextTypeLabel(entity) {
    const type = getFloatingTextType(entity);

    switch (type) {
        case FLOATING_TEXT_TYPE_SCOREBOARD:
            return "Scoreboard";

        case FLOATING_TEXT_TYPE_SCORE_TEXT:
            return "Scoreboard + Text";

        case FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT:
            return "Blinking Text + Scoreboard";

        case FLOATING_TEXT_TYPE_TEXT:
            return "Text";

        default:
            return `Unknown Type ${type}`;
    }
}

function getFirstLine(text) {
    return String(text ?? "").replace(/\n.*/g, "");
}

function getColorIndex(code, fallback) {
    const index = colorCodes.indexOf(code);

    return index === -1 ? fallback : index;
}

function parseCoordinates(text, fallback) {
    const values = String(text ?? "")
        .trim()
        .split(" ", 3)
        .map((v) => Number(v));

    if (values.length < 3 || values.some((v) => !Number.isFinite(v))) {
        return fallback;
    }

    return {
        x: values[0],
        y: values[1],
        z: values[2],
    };
}

export function editFloatingText(viewer, entity) {
    try {
        entity.floatingTextType = getFloatingTextType(entity);

        if (entity.floatingTextType === FLOATING_TEXT_TYPE_SCOREBOARD) {
            editScoreboard(viewer, entity);
        } else if (entity.floatingTextType === FLOATING_TEXT_TYPE_SCORE_TEXT) {
            editScoreText(viewer, entity);
        } else if (entity.floatingTextType === FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT) {
            editBlinkingScoreText(viewer, entity);
        } else {
            editText(viewer, entity);
        }
    } catch (error) {
        console.warn(`[LilyText] Failed to open floating text editor: ${error}`);
        showTextManager(viewer, "§cFailed to open this floating text editor.");
    }
}

export function showMenu(viewer, error) {
    const ui = new ActionFormData()
        .title("Lily's Floating Text Menu")
        .body(error ?? "")
        .button("New Floating Text", "textures/ui/book_addtextpage_default")
        .button("New Floating Scoreboard", "textures/ui/book_addpicture_default")
        .button("New Scoreboard + Text", "textures/ui/book_addtextpage_default")
        .button("New Blinking Text + Scoreboard", "textures/ui/book_addtextpage_default")
        .button("Edit Loaded Texts", "textures/ui/icon_book_writable")
        .button("Edit Objective Formatting", "textures/ui/settings_glyph_color_2x");

    ui.show(viewer).then(({ selection, canceled }) => {
        if (canceled) return;

        switch (selection) {
            case 0:
                newText(viewer);
                break;

            case 1:
                newScoreboard(viewer);
                break;

            case 2:
                newScoreText(viewer);
                break;

            case 3:
                newBlinkingScoreText(viewer);
                break;

            case 4:
                showTextManager(viewer);
                break;

            case 5:
                showObjectiveFormatManager(viewer);
                break;
        }
    });
}

function showObjectiveFormatManager(viewer, error) {
    const form = new ActionFormData()
        .title("Objective Formatting")
        .body(error ?? "Edit how scoreboard objective scores display in floating texts.")
        .button("Format a New Objective", "textures/ui/book_addtextpage_default")
        .button("See Formatted Objectives", "textures/ui/icon_book_writable")
        .button("Remove Objective Formatting", "textures/ui/trash")
        .button("Back", "textures/ui/arrow_left");

    form.show(viewer).then((response) => {
        if (response.canceled) return;

        switch (response.selection) {
            case 0:
                showChooseObjectiveFormatType(viewer);
                break;

            case 1:
                showFormattedObjectives(viewer);
                break;

            case 2:
                showRemoveObjectiveFormatting(viewer);
                break;

            case 3:
                showMenu(viewer);
                break;
        }
    });
}

function showChooseObjectiveFormatType(viewer, objectiveIdToEdit = null) {
    const worldObjectiveIDs = world.scoreboard.getObjectives().map((objective) => objective.id);
    const objectiveIDs = [...worldObjectiveIDs];

    if (typeof objectiveIdToEdit === "string" && objectiveIdToEdit.length > 0 && !objectiveIDs.includes(objectiveIdToEdit)) {
        objectiveIDs.push(objectiveIdToEdit);
    }

    if (objectiveIDs.length === 0) {
        menuReject(viewer, "§cNo scoreboard objectives exist in this world.", showObjectiveFormatManager);

        return;
    }

    const formats = loadObjectiveFormats();
    const currentFormat = typeof objectiveIdToEdit === "string" ? formats[objectiveIdToEdit] : null;

    const objectiveIndex = objectiveIdToEdit ? Math.max(0, objectiveIDs.indexOf(objectiveIdToEdit)) : 0;

    const formatTypeIndex = currentFormat?.type === "time" ? 1 : currentFormat?.type === "compact" ? 2 : 0;

    const ui = new ModalFormData()
        .title("Choose Objective Format")
        .dropdown("Scoreboard Objective", objectiveIDs, objectiveIndex)
        .dropdown("Format Type", objectiveFormatTypeNames, formatTypeIndex);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        const objectiveId = objectiveIDs[formValues[0]];
        const selectedFormatType = Number(formValues[1]);

        if (selectedFormatType === 0) {
            showNormalObjectiveFormatOptions(viewer, objectiveId);

            return;
        }

        if (selectedFormatType === 1) {
            showTimeObjectiveFormatOptions(viewer, objectiveId);

            return;
        }

        showCompactObjectiveFormatOptions(viewer, objectiveId);
    });
}

function showNormalObjectiveFormatOptions(viewer, objectiveId) {
    const formats = loadObjectiveFormats();
    const currentFormat = formats[objectiveId];

    const currentTemplate = typeof currentFormat?.template === "string" ? currentFormat.template : "{objective}";

    const ui = new ModalFormData()
        .title("Normal Number Format")
        .textField(`Display Template for "${objectiveId}"`, "Example: {objective} coins", currentTemplate);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        let template = String(formValues[0] ?? "").trim();

        if (template === "") {
            template = "{objective}";
        }

        formats[objectiveId] = {
            type: "normal",
            template,
        };

        saveObjectiveFormats(formats);
        showObjectiveFormatManager(viewer, `§aSaved normal number formatting for §b${objectiveId}§a.`);
    });
}

function showTimeObjectiveFormatOptions(viewer, objectiveId) {
    const formats = loadObjectiveFormats();
    const currentFormat = formats[objectiveId];

    const unitIndex = Math.max(0, objectiveTimeUnitValues.indexOf(currentFormat?.unit ?? "ticks"));

    const timeFormatIndex = Math.max(0, objectiveTimeFormatValues.indexOf(currentFormat?.format ?? "compact"));

    const ui = new ModalFormData()
        .title("Time Objective Format")
        .dropdown(`"${objectiveId}" Counts In`, objectiveTimeUnitNames, unitIndex)
        .dropdown("Time Display Format", objectiveTimeFormatNames, timeFormatIndex)
        .toggle("Hide Empty Units - example: 1h 3s instead of 1h 0m 3s", currentFormat?.hideEmptyUnits ?? true)
        .toggle("Show Days - example: 2d 5h instead of 53h", currentFormat?.showDays ?? true)
        .toggle("Show milliseconds for tick timers - example: 1s 50ms", currentFormat?.showMilliseconds ?? false);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        formats[objectiveId] = {
            type: "time",
            unit: objectiveTimeUnitValues[formValues[0]] ?? "ticks",
            format: objectiveTimeFormatValues[formValues[1]] ?? "compact",
            hideEmptyUnits: Boolean(formValues[2]),
            showDays: Boolean(formValues[3]),
            showMilliseconds: Boolean(formValues[4]),
        };

        saveObjectiveFormats(formats);
        showObjectiveFormatManager(viewer, `§aSaved time formatting for §b${objectiveId}§a.`);
    });
}

function showCompactObjectiveFormatOptions(viewer, objectiveId) {
    const formats = loadObjectiveFormats();
    const currentFormat = formats[objectiveId];

    const currentTemplate = typeof currentFormat?.template === "string" ? currentFormat.template : "{objective}";

    const modeIndex = Math.max(0, objectiveCompactModeValues.indexOf(currentFormat?.mode ?? "compact"));

    const decimalIndex = Math.max(0, objectiveCompactDecimalValues.indexOf(Number(currentFormat?.decimalPlaces ?? 1)));

    const separatorIndex = Math.max(0, objectiveCompactSeparatorValues.indexOf(currentFormat?.separator ?? ","));

    const suffixStyleIndex = Math.max(0, objectiveCompactSuffixStyleValues.indexOf(currentFormat?.suffixStyle ?? "standard"));

    const ui = new ModalFormData()
        .title("Compact Number Format")
        .dropdown("Display Mode", objectiveCompactModeNames, modeIndex)
        .dropdown("Decimal Places", objectiveCompactDecimalNames, decimalIndex)
        .dropdown("Separator Style", objectiveCompactSeparatorNames, separatorIndex)
        .dropdown("Suffix Style", objectiveCompactSuffixStyleNames, suffixStyleIndex)
        .toggle("Trim Useless Zeros - example: 1.50k becomes 1.5k", currentFormat?.trimTrailingZeros ?? true)
        .textField(`Display Template for "${objectiveId}"`, "Example: {objective} coins", currentTemplate);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        let template = String(formValues[5] ?? "").trim();

        if (template === "") {
            template = "{objective}";
        }

        formats[objectiveId] = {
            type: "compact",
            mode: objectiveCompactModeValues[formValues[0]] ?? "compact",
            decimalPlaces: objectiveCompactDecimalValues[formValues[1]] ?? 1,
            separator: objectiveCompactSeparatorValues[formValues[2]] ?? ",",
            suffixStyle: objectiveCompactSuffixStyleValues[formValues[3]] ?? "standard",
            trimTrailingZeros: Boolean(formValues[4]),
            template,
        };

        saveObjectiveFormats(formats);
        showObjectiveFormatManager(viewer, `§aSaved compact number formatting for §b${objectiveId}§a.`);
    });
}

function showFormattedObjectives(viewer) {
    const formats = loadObjectiveFormats();
    const entries = Object.entries(formats);

    if (entries.length === 0) {
        menuReject(viewer, "§cNo objectives have custom formatting yet.", showObjectiveFormatManager);

        return;
    }

    const form = new ActionFormData().title("Formatted Objectives").body("Select an objective to edit its formatting.");

    for (const [objectiveId, format] of entries) {
        form.button(`${objectiveId}\n${describeObjectiveFormat(format)}`, "textures/ui/icon_book_writable");
    }

    form.button("Back", "textures/ui/arrow_left");

    form.show(viewer).then((response) => {
        if (response.canceled) return;

        if (response.selection === entries.length) {
            showObjectiveFormatManager(viewer);

            return;
        }

        const [objectiveId, format] = entries[response.selection];

        if (format?.type === "time") {
            showTimeObjectiveFormatOptions(viewer, objectiveId);

            return;
        }

        if (format?.type === "compact") {
            showCompactObjectiveFormatOptions(viewer, objectiveId);

            return;
        }

        showNormalObjectiveFormatOptions(viewer, objectiveId);
    });
}

function showRemoveObjectiveFormatting(viewer) {
    const formats = loadObjectiveFormats();
    const entries = Object.entries(formats);

    if (entries.length === 0) {
        menuReject(viewer, "§cNo objectives have custom formatting to remove.", showObjectiveFormatManager);

        return;
    }

    const ui = new ModalFormData().title("Remove Objective Formatting");

    for (const [objectiveId, format] of entries) {
        ui.toggle(`${objectiveId} - ${describeObjectiveFormat(format)}`, false);
    }

    ui.toggle("§4Confirm Remove Selected Formatting", false);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        const confirmIndex = entries.length;
        const confirmed = formValues[confirmIndex] === true;

        if (!confirmed) {
            menuReject(viewer, "§cYou must confirm before removing objective formatting.", showObjectiveFormatManager);

            return;
        }

        let removedCount = 0;

        for (let i = 0; i < entries.length; i++) {
            if (formValues[i] !== true) continue;

            const [objectiveId] = entries[i];
            delete formats[objectiveId];
            removedCount++;
        }

        saveObjectiveFormats(formats);

        if (removedCount === 0) {
            showObjectiveFormatManager(viewer, "§eNo objective formatting was selected.");

            return;
        }

        showObjectiveFormatManager(viewer, `§aRemoved formatting from §b${removedCount}§a objective(s).`);
    });
}

function newBlinkingScoreText(viewer) {
    const pos = viewer.location;

    const ui = new ModalFormData()
        .title("New Blinking Text + Scoreboard")
        .textField("First Text", "The Counter is at : [counter:time]")
        .textField("Second Text", "the Counter is at : [counter:time]")
        .textField("Swap displayed text every how many ticks?", "Example: 20", "20")
        .textField("Text Position", "Coordinates X Y Z", [pos.x, pos.y, pos.z].map((n) => n.toFixed(2)).join(" "));

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        const firstText = formValues[0] == "" ? "First blinking text" : formValues[0].replace(/\\n/g, "\n");

        const secondText = formValues[1] == "" ? "Second blinking text" : formValues[1].replace(/\\n/g, "\n");

        const swapTicks = parseTickDelay(formValues[2], 20);
        const coords = parseCoordinates(formValues[3], pos);

        const entity = viewer.dimension.spawnEntity("minecraft:egg<lilytext:blinking_score_text>", {
            x: coords.x,
            y: coords.y - 0.58,
            z: coords.z,
        });

        entity.setDynamicProperty("lilytext:blinkingScoreTextData", JSON.stringify([firstText, secondText, swapTicks]));

        entity.nameTag = "LOADING...";
        saveFloatingTextBackup(entity, FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT);
    });
}

function newText(viewer) {
    const pos = viewer.location;

    const ui = new ModalFormData()
        .title("New Floating Text")
        .textField("Text to Display", "Text")
        .textField("Text Posistion", "Coordiates X Y Z", [pos.x, pos.y, pos.z].map((n) => n.toFixed(2)).join(" "));

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        const coords = parseCoordinates(formValues[1], pos);

        const entity = viewer.dimension.spawnEntity("minecraft:egg<lilytext:text>", {
            x: coords.x,
            y: coords.y - 0.58,
            z: coords.z,
        });

        entity.nameTag = formValues[0] == "" ? "Floating Text" : formValues[0].replace(/\\n/g, "\n");
        saveFloatingTextBackup(entity, FLOATING_TEXT_TYPE_TEXT);
    });
}

function newScoreboard(viewer) {
    const pos = viewer.location;
    const objectiveIDs = world.scoreboard.getObjectives().map((o) => o.id);

    if (objectiveIDs.length == 0) {
        menuReject(viewer, "§cNo existing Scoreboard Objectives found in the world.", showMenu);

        return;
    }

    const ui = new ModalFormData()
        .title("New Floating Scoreboard")
        .dropdown("Scoreboard Objective to Display", objectiveIDs, 0)
        .textField("Custom Leaderboard Title", "Custom Leaderboard Title", "")
        .textField("Scoreboard Position", "Coordiates X Y Z", [pos.x, pos.y, pos.z].map((n) => n.toFixed(2)).join(" "))
        .dropdown("Scores Organization", ["ascending", "descending"], 1)
        .toggle("Enumerate Players", true)
        .toggle("Show Player Score", true)
        .dropdown("Enumeration Color", colorNames, 4)
        .toggle("Enumeration Bold", false)
        .dropdown("Player Name Color", colorNames, 26)
        .toggle("Player Name Bold", false)
        .dropdown("Score Color", colorNames, 2)
        .toggle("Score Bold", false)
        .slider("Ammount of listed Players", 1, 15, 1, 8)
        .toggle("Only Show Online Players", false);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        const coords = parseCoordinates(formValues[2], pos);

        const entity = viewer.dimension.spawnEntity("minecraft:egg<lilytext:scoreboard>", {
            x: coords.x,
            y: coords.y - 0.58,
            z: coords.z,
        });

        entity.setDynamicProperty(
            "lilytext:scoreboardData",
            JSON.stringify([
                objectiveIDs[formValues[0]] /** 0 Objective ID */,
                formValues[3] /** 1 Ascending | Descending */,
                formValues[4] /** 2 Enumerate Players */,
                colorCodes[formValues[6]] /** 3 Enumeration Color */,
                colorCodes[formValues[8]] /** 4 Player Name Color */,
                colorCodes[formValues[10]] /** 5 Score Color */,
                formValues[12] /** 6 Amount of listed Players */,
                formValues[13] /** 7 Only Show Online Players */,
                formValues[1] /** 8 Custom Leaderboard Title */,
                formValues[5] /** 9 Show Player Score */,
                formValues[7] /** 10 Enumeration Bold */,
                formValues[9] /** 11 Player Name Bold */,
                formValues[11] /** 12 Score Bold */,
            ]),
        );

        entity.nameTag = "LOADING...";
        saveFloatingTextBackup(entity, FLOATING_TEXT_TYPE_SCOREBOARD);
    });
}

function newScoreText(viewer) {
    const pos = viewer.location;

    const ui = new ModalFormData()
        .title("New Scoreboard + Text")
        .textField("Text to Display", "the Counter is at : [time:counters]")
        .textField("Text Position", "Coordinates X Y Z", [pos.x, pos.y, pos.z].map((n) => n.toFixed(2)).join(" "));

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        const coords = parseCoordinates(formValues[1], pos);

        const template = formValues[0] == "" ? "Scoreboard + Text" : formValues[0].replace(/\\n/g, "\n");

        const entity = viewer.dimension.spawnEntity("minecraft:egg<lilytext:score_text>", {
            x: coords.x,
            y: coords.y - 0.58,
            z: coords.z,
        });

        entity.setDynamicProperty("lilytext:scoreTextData", template);
        entity.nameTag = "LOADING...";
        saveFloatingTextBackup(entity, FLOATING_TEXT_TYPE_SCORE_TEXT);
    });
}

function showTextManager(viewer, error) {
    const form = new ActionFormData()
        .title("Floating Text Manager")
        .body(error ?? "What would you like to do?")
        .button("Edit Loaded Texts", "textures/ui/icon_book_writable")
        .button("§4§lDelete Floating Texts§r", "textures/ui/trash")
        .button("Show Addon Documentation", "textures/ui/settings_glyph_color_2x")
        .button("Show Developer /scriptevent Documentation", "textures/ui/settings_glyph_color_2x");

    form.show(viewer).then((response) => {
        if (response.canceled) return;

        switch (response.selection) {
            case 0:
                showTexts(viewer);
                break;

            case 1:
                showDeleteTexts(viewer);
                break;

            case 2:
                showDocumentation(viewer);
                break;

            case 3:
                showDeveloperScriptEventDocumentation(viewer);
                break;
        }
    });
}

function showDocumentation(viewer) {
    viewer.sendMessage("§d§l--- Lily's Floating Texts Documentation ---");
    viewer.sendMessage("§fUse the §bFloating Text Menu§f item to create and edit floating texts.");
    viewer.sendMessage("§eTypes: §fFloating Text, Floating Scoreboard, Scoreboard + Text, Blinking Text + Scoreboard.");

    viewer.sendMessage("§aFloating Text: §fNormal static text. Use §b\\n§f to make new lines.");
    viewer.sendMessage(
        "§aFloating Scoreboard: §fShows a live leaderboard from a scoreboard objective. Supports custom title, online-only players, colors, bold sections, hidden scores, and move-to-me.",
    );
    viewer.sendMessage("§aScoreboard + Text: §fNormal text with live scoreboard placeholders like §b[player:objective]§f.");
    viewer.sendMessage("§aBlinking Text + Scoreboard: §fSwaps between two scoreboard/text messages every chosen number of ticks.");

    viewer.sendMessage("§6Basic placeholder: §b[player_or_fake_player:objective]");
    viewer.sendMessage("§7Example: §fCounter: §b[counter:time]");

    viewer.sendMessage("§6Best/Worst score placeholders:");
    viewer.sendMessage("§b[best.player:objective] §7/ §b[worst.player:objective] §f= best/worst score from all visible participants.");
    viewer.sendMessage("§b[best.realplayer:objective] §7/ §b[worst.realplayer:objective] §f= best/worst real player score.");
    viewer.sendMessage("§b[best.fakeplayer:objective] §7/ §b[worst.fakeplayer:objective] §f= best/worst fake player score.");
    viewer.sendMessage("§b[best.onlineplayer:objective] §7/ §b[worst.onlineplayer:objective] §f= best/worst online real player score.");
    viewer.sendMessage("§b[best.offlineplayer:objective] §7/ §b[worst.offlineplayer:objective] §f= best/worst offline real player score.");

    viewer.sendMessage("§6Name placeholders:");
    viewer.sendMessage("§b[best.player.name:objective] §7/ §b[worst.player.name:objective]");
    viewer.sendMessage("§b[best.realplayer.name:objective] §7/ §b[worst.realplayer.name:objective]");
    viewer.sendMessage("§b[best.fakeplayer.name:objective] §7/ §b[worst.fakeplayer.name:objective]");
    viewer.sendMessage("§b[best.onlineplayer.name:objective] §7/ §b[worst.onlineplayer.name:objective]");
    viewer.sendMessage("§b[best.offlineplayer.name:objective] §7/ §b[worst.offlineplayer.name:objective]");

    viewer.sendMessage("§6List placeholders:");
    viewer.sendMessage("§b[list.player:objective] §f= list all participant names.");
    viewer.sendMessage("§b[list.realplayer:objective] §f= list all real player names.");
    viewer.sendMessage("§b[list.fakeplayer:objective] §f= list all fake player names.");
    viewer.sendMessage("§b[list.onlineplayer:objective] §f= list all online real player names.");
    viewer.sendMessage("§b[list.offlineplayer:objective] §f= list all offline real player names.");

    viewer.sendMessage("§6Math/stat placeholders:");
    viewer.sendMessage("§b[sum.player:objective] §f= sum of all participant scores.");
    viewer.sendMessage("§b[average.player:objective] §f= average score.");
    viewer.sendMessage("§b[median.player:objective] §f= median score.");
    viewer.sendMessage("§b[range.player:objective] §f= best score minus worst score.");
    viewer.sendMessage("§b[count.player:objective] §f= amount of participants.");
    viewer.sendMessage(
        "§7The math/stat placeholders also support §brealplayer§7, §bfakeplayer§7, §bonlineplayer§7, and §bofflineplayer§7.",
    );
    viewer.sendMessage("§7Examples: §b[sum.onlineplayer:money] §7/ §b[average.realplayer:kills] §7/ §b[count.fakeplayer:points]");

    viewer.sendMessage("§6Top/Bottom list placeholders:");
    viewer.sendMessage("§b[top.3.player:objective] §f= scores of the top 3 participants.");
    viewer.sendMessage("§b[top.3.player.names:objective] §f= names of the top 3 participants.");
    viewer.sendMessage("§b[bottom.3.player:objective] §f= scores of the bottom 3 participants.");
    viewer.sendMessage("§b[bottom.3.player.names:objective] §f= names of the bottom 3 participants.");
    viewer.sendMessage("§7Tip: You can change the number, like §b[top.5.player.names:kills]§7.");

    viewer.sendMessage("§7Examples:");
    viewer.sendMessage("§fTop killer: §b[best.player.name:kills] §fwith §b[best.player:kills] §fkills.");
    viewer.sendMessage("§fBest online: §b[best.onlineplayer.name:money] §fhas §b[best.onlineplayer:money]§f.");
    viewer.sendMessage("§fWorst fake player: §b[worst.fakeplayer.name:points] §f= §b[worst.fakeplayer:points]§f.");
    viewer.sendMessage("§fOnline total money: §b[sum.onlineplayer:money]");
    viewer.sendMessage("§fTop 3 names: §b[top.3.player.names:kills]");

    viewer.sendMessage(
        "§cDeletion: §fFloating texts are protected from /kill. Use the UI delete menus to §4permanently§r remove them. \n \n \n",
    );
    viewer.sendMessage("§9§lCredits: §dCreated by LilyTheCatgirl (LilyTheCat9862 in mc).");
    viewer.sendMessage("§9§lDiscord: §bhttps://discord.gg/mVJmmAuQeX §4(for support + updates)");
}

function showDeveloperScriptEventDocumentation(viewer) {
    viewer.sendMessage("§d§l--- Lily\\'s Floating Texts Developer /scriptevent Documentation ---");
    viewer.sendMessage("§fThis API lets commands, command blocks, functions, NPCs, and other systems create/edit/delete floating texts.");
    viewer.sendMessage("§7No UI is needed. Everything is controlled using §b/scriptevent§7.");

    viewer.sendMessage("§6§lImportant rule:");
    viewer.sendMessage("§fOnly floating texts created with §b/scriptevent§f can be edited or deleted with §b/scriptevent§f.");
    viewer.sendMessage("§fScript-created texts receive the internal tag §blilytext_scriptevent§f plus your custom tag.");
    viewer.sendMessage("§fThe custom tag also works with normal Minecraft §b/tag§f commands.");

    viewer.sendMessage("§6§lMessage format:");
    viewer.sendMessage("§b/scriptevent lilytext:<action> <custom_tag> <json_data>");
    viewer.sendMessage(
        "§7The custom tag cannot contain spaces. If multiple script-created texts have the same tag, edit/delete affects all of them.",
    );
    viewer.sendMessage("§7JSON data must use double quotes around keys and text values.");

    viewer.sendMessage("§6§lAvailable actions:");
    viewer.sendMessage("§bspawn_text §7= creates a normal floating text.");
    viewer.sendMessage("§bspawn_scoreboard §7= creates a floating scoreboard leaderboard.");
    viewer.sendMessage("§bspawn_score_text §7= creates Scoreboard + Text with placeholders.");
    viewer.sendMessage("§bspawn_blinking_score_text §7= creates blinking Scoreboard + Text.");
    viewer.sendMessage("§bedit §7= edits all script-created texts with the chosen tag.");
    viewer.sendMessage("§bdelete §7= permanently deletes all script-created texts with the chosen tag.");

    viewer.sendMessage("§6§lPosition data:");
    viewer.sendMessage("§fYou can use §bx§f, §by§f, §bz§f, and §bdimension§f in spawn/edit JSON.");
    viewer.sendMessage("§7Examples of dimensions: §boverworld§7, §bnether§7, §bthe_end§7.");
    viewer.sendMessage("§7If x/y/z are missing, it uses the command source position.");
    viewer.sendMessage('§7Example: §b{"x":"~","y":"~","z":"~"} §7spawns near the command source.');

    viewer.sendMessage("§6§lNormal Text:");
    viewer.sendMessage('§b/scriptevent lilytext:spawn_text my_text {"text":"Hello world","x":"~","y":"~","z":"~"}');
    viewer.sendMessage('§b/scriptevent lilytext:edit my_text {"text":"Edited text"}');
    viewer.sendMessage("§b/scriptevent lilytext:delete my_text");
    viewer.sendMessage("§7Use §b\\\\n§7 inside text to make new lines.");
    viewer.sendMessage('§7Example: §b{"text":"Line 1\\\\nLine 2"}');

    viewer.sendMessage("§6§lScoreboard + Text:");
    viewer.sendMessage('§b/scriptevent lilytext:spawn_score_text my_counter {"text":"Points: [Steve:points]","x":"~","y":"~","z":"~"}');
    viewer.sendMessage('§b/scriptevent lilytext:edit my_counter {"text":"Points: [Steve:points]\\\\nCows: [Steve:cows]"}');
    viewer.sendMessage("§7Supports all normal LilyText placeholders.");
    viewer.sendMessage(
        "§7Examples: §b[Steve:points]§7, §b[best.player:points]§7, §b[best.player.name:points]§7, §b[top.5.player.names:points]§7, §b[sum.player:cows]§7.",
    );

    viewer.sendMessage("§6§lBlinking Scoreboard + Text:");
    viewer.sendMessage(
        '§b/scriptevent lilytext:spawn_blinking_score_text my_blink {"text1":"Points: [Steve:points]","text2":"Cows: [Steve:cows]","ticks":20,"x":"~","y":"~","z":"~"}',
    );
    viewer.sendMessage('§b/scriptevent lilytext:edit my_blink {"text1":"First message","text2":"Second message","ticks":10}');
    viewer.sendMessage("§7text1 = first displayed message.");
    viewer.sendMessage("§7text2 = second displayed message.");
    viewer.sendMessage("§7ticks = how many ticks before swapping. 20 ticks = about 1 second.");

    viewer.sendMessage("§6§lFloating Scoreboard Leaderboard:");
    viewer.sendMessage(
        '§b/scriptevent lilytext:spawn_scoreboard my_board {"objective":"points","title":"Top Points","maxPlayers":8,"sortDescending":true,"x":"~","y":"~","z":"~"}',
    );
    viewer.sendMessage('§b/scriptevent lilytext:edit my_board {"title":"Edited Top Points","maxPlayers":5}');
    viewer.sendMessage('§7Required/important field: §bobjective§7. Example: §b"objective":"points"§7.');
    viewer.sendMessage(
        "§7Optional fields: §btitle§7, §bmaxPlayers§7, §bsortDescending§7, §benumeratePlayers§7, §bonlyOnlinePlayers§7, §bshowPlayerScore§7.",
    );
    viewer.sendMessage("§7Color fields: §benumerationColor§7, §bplayerNameColor§7, §bscoreColor§7.");
    viewer.sendMessage("§7Bold fields: §benumerationBold§7, §bplayerNameBold§7, §bscoreBold§7.");

    viewer.sendMessage("§6§lFloating Scoreboard field details:");
    viewer.sendMessage('§bobjective §7string scoreboard objective id. Example: §f"points"');
    viewer.sendMessage('§btitle §7string custom title. Example: §f"§d§lTop Points"');
    viewer.sendMessage("§bmaxPlayers §7number of listed players. Example: §f8");
    viewer.sendMessage("§bsortDescending §7true = highest first, false = lowest first.");
    viewer.sendMessage("§benumeratePlayers §7true = shows 1., 2., 3. before names.");
    viewer.sendMessage("§bonlyOnlinePlayers §7true = only online players show.");
    viewer.sendMessage("§bshowPlayerScore §7false = hides the score number.");
    viewer.sendMessage('§benumerationColor/playerNameColor/scoreColor §7use Minecraft color codes like §f"§a"§7 or §f"§c"§7.');
    viewer.sendMessage("§benumerationBold/playerNameBold/scoreBold §7true = makes that section bold.");

    viewer.sendMessage("§6§lMoving existing script-created texts:");
    viewer.sendMessage('§b/scriptevent lilytext:edit my_text {"x":"~","y":"~","z":"~"}');
    viewer.sendMessage('§b/scriptevent lilytext:edit my_board {"x":0,"y":70,"z":0,"dimension":"overworld"}');
    viewer.sendMessage("§7Moving works on all script-created text types.");

    viewer.sendMessage("§6§lDuplicate tag behavior:");
    viewer.sendMessage("§fIf two or more script-created texts have the same custom tag, §bedit§f changes all matching texts.");
    viewer.sendMessage("§fIf two or more script-created texts have the same custom tag, §bdelete§f deletes all matching texts.");
    viewer.sendMessage("§7Example: §b/scriptevent lilytext:delete lobby_texts");

    viewer.sendMessage("§6§lFull examples using objectives points and cows:");
    viewer.sendMessage(
        '§b/scriptevent lilytext:spawn_score_text points_text {"text":"§ePoints: §f[best.player:points]","x":"~","y":"~","z":"~"}',
    );
    viewer.sendMessage(
        '§b/scriptevent lilytext:spawn_score_text cows_text {"text":"§aBest cow score: §f[best.player:cows]","x":"~","y":"~","z":"~"}',
    );
    viewer.sendMessage(
        '§b/scriptevent lilytext:spawn_scoreboard points_board {"objective":"points","title":"§d§lTop Points","maxPlayers":10,"sortDescending":true,"x":"~","y":"~","z":"~"}',
    );
    viewer.sendMessage(
        '§b/scriptevent lilytext:spawn_blinking_score_text blink_stats {"text1":"§dPoints: [best.player:points]","text2":"§aCows: [best.player:cows]","ticks":20,"x":"~","y":"~","z":"~"}',
    );

    viewer.sendMessage("§6§lSafety notes:");
    viewer.sendMessage("§f/scriptevent delete uses the same safe delete system as the UI, so the text should not respawn after deletion.");
    viewer.sendMessage(
        "§f/scriptevent cannot delete normal UI-created floating texts because they do not have the internal §blilytext_scriptevent§f tag.",
    );
    viewer.sendMessage(
        '§fIf something says §cLOADING...§f forever, try editing/moving it with §b/scriptevent lilytext:edit <tag> {"x":"~","y":"~","z":"~"}§f.',
    );
    viewer.sendMessage("§d§l--- End of Developer Documentation ---");
}

function showTexts(viewer) {
    const foundEntities = getLoadedFloatingTexts();

    if (foundEntities.length == 0) {
        menuReject(viewer, "§cNo Floating Texts found in loaded chunks.", showTextManager);

        return;
    }

    const ui = new ActionFormData().title("Edit Floating Texts").body("Note: Only texts that are in loaded chunks will show up.");

    foundEntities.forEach((entity) => {
        entity.floatingTextType = getFloatingTextType(entity);

        ui.button(getFirstLine(entity.nameTag) + `§r\n§8[${getFloatingTextTypeLabel(entity)}]`);
    });

    ui.show(viewer).then(({ selection, canceled }) => {
        if (canceled) return;

        const entity = foundEntities[selection];

        editFloatingText(viewer, entity);
    });
}

function editBlinkingScoreText(viewer, entity) {
    const pos = entity.location;
    const data = safeJsonParse(entity.getDynamicProperty("lilytext:blinkingScoreTextData"), null);

    if (!Array.isArray(data)) {
        const ui = new ModalFormData().title("Broken Blinking Text").toggle("§cDelete this broken blinking text?§r", false);

        ui.show(viewer).then(({ formValues, canceled }) => {
            if (canceled) return;

            if (formValues[0]) {
                deleteFloatingText(entity);

                return;
            }

            showTextManager(viewer, "§cThis blinking text is missing its saved data.");
        });

        return;
    }

    const ui = new ModalFormData()
        .title("Edit Blinking Text + Scoreboard")
        .textField("First Text", "Example: The Counter is at : [counter:time]", String(data[0] ?? "").replace(/\n/g, "\\n"))
        .textField("Second Text", "Example: The Counter is at : [counter:time]", String(data[1] ?? "").replace(/\n/g, "\\n"))
        .textField("Swap displayed text every how many ticks?", "Example: 20", String(data[2] ?? 20))
        .textField("Text Position", "Coordinates X Y Z", [pos.x.toFixed(2), Number(pos.y + 0.58).toFixed(2), pos.z.toFixed(2)].join(" "))
        .toggle("Move Text To Me?", false)
        .toggle("§cDelete Floating Text?§r", false);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        if (formValues[5]) {
            deleteFloatingText(entity);

            return;
        }

        const firstText = formValues[0] == "" ? "First blinking text" : formValues[0].replace(/\\n/g, "\n");

        const secondText = formValues[1] == "" ? "Second blinking text" : formValues[1].replace(/\\n/g, "\n");

        const swapTicks = parseTickDelay(formValues[2], 20);

        const coords = formValues[4]
            ? viewer.location
            : parseCoordinates(formValues[3], {
                  x: pos.x,
                  y: pos.y + 0.58,
                  z: pos.z,
              });

        entity.setDynamicProperty("lilytext:blinkingScoreTextData", JSON.stringify([firstText, secondText, swapTicks]));

        entity.nameTag = "LOADING...";

        moveFloatingText(
            entity,
            {
                x: coords.x,
                y: coords.y - 0.58,
                z: coords.z,
            },
            FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT,
        );
    });
}

function showDeleteTexts(viewer) {
    const foundEntities = getLoadedFloatingTexts();

    if (foundEntities.length == 0) {
        menuReject(viewer, "§cNo Floating Texts found in loaded chunks.", showTextManager);

        return;
    }

    const ui = new ModalFormData().title("§4§lDelete Floating Texts§r");

    foundEntities.forEach((entity) => {
        const label = getFloatingTextTypeLabel(entity);
        const firstLine = getFirstLine(entity.nameTag);

        ui.toggle(`§8[${label}]§r ${firstLine}`, false);
    });

    ui.toggle("§4§lConfirm deletion?§r", false);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        const confirmed = formValues[foundEntities.length];

        if (!confirmed) {
            menuReject(viewer, "§7Nothing was deleted because confirmation was not enabled.", showTextManager);

            return;
        }

        let deletedCount = 0;

        for (let i = 0; i < foundEntities.length; i++) {
            if (!formValues[i]) continue;

            if (deleteFloatingText(foundEntities[i])) {
                deletedCount++;
            }
        }

        showTextManager(viewer, `§aDeleted ${deletedCount} floating text(s).`);
    });
}

function editText(viewer, entity) {
    const pos = entity.location;

    const ui = new ModalFormData()
        .title(getFirstLine(entity.nameTag))
        .textField("Text to Display", "Text", entity.nameTag.replace(/\n/g, "\\n"))
        .textField("Text Posistion", "Coordiates X Y Z", [pos.x.toFixed(2), Number(pos.y + 0.58).toFixed(2), pos.z.toFixed(2)].join(" "))
        .toggle("Move Text To Me?", false)
        .toggle("§cDelete Floating Text?§r", false);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        if (formValues[3]) {
            deleteFloatingText(entity);

            return;
        }

        const coords = formValues[2]
            ? viewer.location
            : parseCoordinates(formValues[1], {
                  x: pos.x,
                  y: pos.y + 0.58,
                  z: pos.z,
              });

        entity.nameTag = formValues[0] == "" ? "Floating Text" : formValues[0].replace(/\\n/g, "\n");

        moveFloatingText(
            entity,
            {
                x: coords.x,
                y: coords.y - 0.58,
                z: coords.z,
            },
            FLOATING_TEXT_TYPE_TEXT,
        );
    });
}

function editScoreboard(viewer, entity) {
    const pos = entity.location;
    const objectiveIDs = world.scoreboard.getObjectives().map((o) => o.id);
    const data = safeJsonParse(entity.getDynamicProperty("lilytext:scoreboardData"), null);

    if (!Array.isArray(data)) {
        const ui = new ModalFormData().title("Broken Floating Scoreboard").toggle("§cDelete this broken floating scoreboard?§r", false);

        ui.show(viewer).then(({ formValues, canceled }) => {
            if (canceled) return;

            if (formValues[0]) {
                deleteFloatingText(entity);

                return;
            }

            showTextManager(viewer, "§cThis scoreboard is missing its saved scoreboard data.");
        });

        return;
    }

    if (objectiveIDs.length == 0) {
        menuReject(viewer, "§cNo existing Scoreboard Objectives found in the world.", showTextManager);

        return;
    }

    const objectiveIndex = Math.max(0, objectiveIDs.indexOf(data[0]));
    const customTitle = typeof data[8] === "string" ? data[8] : "";
    const onlyOnlinePlayers = Boolean(data[7]);
    const showPlayerScore = data[9] !== false;
    const enumerationBold = data[10] === true;
    const playerNameBold = data[11] === true;
    const scoreBold = data[12] === true;

    const ui = new ModalFormData()
        .title(getFirstLine(entity.nameTag))
        .dropdown("Scoreboard Objective to Display", objectiveIDs, objectiveIndex)
        .textField("Custom Leaderboard Title", "Custom Leaderboard Title", customTitle)
        .textField(
            "Scoreboard Position",
            "Coordiates X Y Z",
            [pos.x.toFixed(2), Number(pos.y + 0.58).toFixed(2), pos.z.toFixed(2)].join(" "),
        )
        .toggle("Move Text To Me?", false)
        .dropdown("Scores Organization", ["ascending", "descending"], Number(data[1]) ? 1 : 0)
        .toggle("Enumerate Players", Boolean(data[2]))
        .toggle("Show Player Score", showPlayerScore)
        .dropdown("Enumeration Color", colorNames, getColorIndex(data[3], 4))
        .toggle("Enumeration Bold", enumerationBold)
        .dropdown("Player Name Color", colorNames, getColorIndex(data[4], 26))
        .toggle("Player Name Bold", playerNameBold)
        .dropdown("Score Color", colorNames, getColorIndex(data[5], 2))
        .toggle("Score Bold", scoreBold)
        .slider("Ammount of listed Players", 1, 15, 1, Number(data[6]) || 8)
        .toggle("Only Show Online Players", onlyOnlinePlayers)
        .toggle("§cDelete Floating Text?§r", false);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        if (formValues[15]) {
            deleteFloatingText(entity);

            return;
        }

        const coords = formValues[3]
            ? viewer.location
            : parseCoordinates(formValues[2], {
                  x: pos.x,
                  y: pos.y + 0.58,
                  z: pos.z,
              });

        entity.nameTag = "LOADING...";

        entity.setDynamicProperty(
            "lilytext:scoreboardData",
            JSON.stringify([
                objectiveIDs[formValues[0]] /** 0 Objective ID */,
                formValues[4] /** 1 Ascending | Descending */,
                formValues[5] /** 2 Enumerate Players */,
                colorCodes[formValues[7]] /** 3 Enumeration Color */,
                colorCodes[formValues[9]] /** 4 Player Name Color */,
                colorCodes[formValues[11]] /** 5 Score Color */,
                formValues[13] /** 6 Amount of listed Players */,
                formValues[14] /** 7 Only Show Online Players */,
                formValues[1] /** 8 Custom Leaderboard Title */,
                formValues[6] /** 9 Show Player Score */,
                formValues[8] /** 10 Enumeration Bold */,
                formValues[10] /** 11 Player Name Bold */,
                formValues[12] /** 12 Score Bold */,
            ]),
        );

        moveFloatingText(
            entity,
            {
                x: coords.x,
                y: coords.y - 0.58,
                z: coords.z,
            },
            FLOATING_TEXT_TYPE_SCOREBOARD,
        );
    });
}

function editScoreText(viewer, entity) {
    const pos = entity.location;
    const savedTemplate = entity.getDynamicProperty("lilytext:scoreTextData");

    const ui = new ModalFormData()
        .title("Edit Scoreboard + Text")
        .textField(
            "Text to Display",
            "the Counter is at : [time:counters]",
            (typeof savedTemplate === "string" ? savedTemplate : entity.nameTag).replace(/\n/g, "\\n"),
        )
        .textField("Text Position", "Coordinates X Y Z", [pos.x.toFixed(2), Number(pos.y + 0.58).toFixed(2), pos.z.toFixed(2)].join(" "))
        .toggle("Move Text To Me?", false)
        .toggle("§cDelete Floating Text?§r", false);

    ui.show(viewer).then(({ formValues, canceled }) => {
        if (canceled) return;

        if (formValues[3]) {
            deleteFloatingText(entity);

            return;
        }

        const coords = formValues[2]
            ? viewer.location
            : parseCoordinates(formValues[1], {
                  x: pos.x,
                  y: pos.y + 0.58,
                  z: pos.z,
              });

        const template = formValues[0] == "" ? "Scoreboard + Text" : formValues[0].replace(/\\n/g, "\n");

        entity.setDynamicProperty("lilytext:scoreTextData", template);
        entity.nameTag = "LOADING...";

        moveFloatingText(
            entity,
            {
                x: coords.x,
                y: coords.y - 0.58,
                z: coords.z,
            },
            FLOATING_TEXT_TYPE_SCORE_TEXT,
        );
    });
}

function moveFloatingText(entity, location, typeOverride = null) {
    try {
        entity.teleport(location);
        saveFloatingTextBackup(entity, typeOverride);

        system.runTimeout(() => {
            try {
                entity.teleport(location);
                saveFloatingTextBackup(entity, typeOverride);
            } catch {}
        }, 10);

        return true;
    } catch (error) {
        console.warn(`[LilyText] Failed to move floating text: ${error}`);

        return false;
    }
}
