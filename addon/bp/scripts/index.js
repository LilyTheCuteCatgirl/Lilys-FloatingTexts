import { system, world } from "@minecraft/server";
import { showMenu, editFloatingText } from "./ui";

export const dimensions = [world.getDimension("overworld"), world.getDimension("nether"), world.getDimension("the_end")];

const worldScoreboards = world.scoreboard;

const FLOATING_TEXT_TYPE_TEXT = 0;
const FLOATING_TEXT_TYPE_SCOREBOARD = 1;
const FLOATING_TEXT_TYPE_SCORE_TEXT = 2;
const FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT = 3;

const NAME_DATABASE_PROPERTY = "lilynames:nameDataBase";
const NAME_DATABASE_COUNT_PROPERTY = "lilynames:nameDataBaseCount";
const NAME_DATABASE_MAX_CHARS = 30000;

const FLOATING_TEXT_UI_DELETE_TAG = "lilytext_ui_delete";
// Legacy v4.1.0 single-property backup.
// Kept only so old worlds can migrate safely.
const FLOATING_TEXT_BACKUP_PROPERTY = "lilytext:floatingTextBackups";

// New v4.1.1+ per-floating-text backup storage.
const FLOATING_TEXT_BACKUP_PROPERTY_PREFIX = "lilytext:floatingTextBackup:";

const FLOATING_TEXT_BACKUP_ID_PROPERTY = "lilytext:backupId";
const OBJECTIVE_FORMATS_PROPERTY = "lilytext:objectiveFormats";

const floatingTextSnapshots = new Map();
let floatingTextTick = 0;

const FLOATING_TEXT_EDIT_RAY_DISTANCE = 10;
const FLOATING_TEXT_EDIT_RADIUS = 2;

function getVectorLengthSquared(vector) {
    return vector.x * vector.x + vector.y * vector.y + vector.z * vector.z;
}

function getDistanceSquared(a, b) {
    return getVectorLengthSquared({
        x: a.x - b.x,
        y: a.y - b.y,
        z: a.z - b.z,
    });
}

function dotProduct(a, b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

function findLookedAtFloatingText(player) {
    const headLocation = player.getHeadLocation();
    const viewDirection = player.getViewDirection();

    let bestEntity = null;
    let bestDistanceOnRay = Infinity;

    for (const entity of player.dimension.getEntities({
        type: "minecraft:egg",
        families: ["floating_text"],
        location: headLocation,
        maxDistance: FLOATING_TEXT_EDIT_RAY_DISTANCE + FLOATING_TEXT_EDIT_RADIUS,
    })) {
        const toEntity = {
            x: entity.location.x - headLocation.x,
            y: entity.location.y - headLocation.y,
            z: entity.location.z - headLocation.z,
        };

        const distanceOnRay = dotProduct(toEntity, viewDirection);

        if (distanceOnRay < 0 || distanceOnRay > FLOATING_TEXT_EDIT_RAY_DISTANCE) continue;

        const closestPointOnRay = {
            x: headLocation.x + viewDirection.x * distanceOnRay,
            y: headLocation.y + viewDirection.y * distanceOnRay,
            z: headLocation.z + viewDirection.z * distanceOnRay,
        };

        const distanceFromRaySquared = getDistanceSquared(entity.location, closestPointOnRay);

        if (distanceFromRaySquared > FLOATING_TEXT_EDIT_RADIUS * FLOATING_TEXT_EDIT_RADIUS) continue;
        if (distanceOnRay >= bestDistanceOnRay) continue;

        bestDistanceOnRay = distanceOnRay;
        bestEntity = entity;
    }

    return bestEntity;
}

function safeJsonParse(value, fallback = null) {
    try {
        if (typeof value !== "string") return fallback;

        return JSON.parse(value);
    } catch {
        return fallback;
    }
}

function getNameDatabaseChunkKey(index) {
    return index === 1 ? NAME_DATABASE_PROPERTY : `${NAME_DATABASE_PROPERTY}${index}`;
}

function loadNameDatabase() {
    const chunkCount = Number(world.getDynamicProperty(NAME_DATABASE_COUNT_PROPERTY));

    // Old/small format fallback: only 1 chunk or old worlds with no count property yet.
    if (!Number.isFinite(chunkCount) || chunkCount < 1) {
        const singleChunk = safeJsonParse(world.getDynamicProperty(NAME_DATABASE_PROPERTY), {});

        return new Map(Object.entries(singleChunk ?? {}));
    }

    const merged = {};

    for (let i = 1; i <= chunkCount; i++) {
        const chunkData = safeJsonParse(world.getDynamicProperty(getNameDatabaseChunkKey(i)), {});
        if (chunkData && typeof chunkData === "object") {
            Object.assign(merged, chunkData);
        }
    }

    return new Map(Object.entries(merged));
}

function saveNameDatabase(nameDataBase) {
    const previousChunkCount = Number(world.getDynamicProperty(NAME_DATABASE_COUNT_PROPERTY)) || 0;
    const entries = Object.entries(Object.fromEntries(nameDataBase));

    const chunks = [];
    let currentChunk = {};

    for (const [key, value] of entries) {
        const testChunk = { ...currentChunk, [key]: value };
        const testString = JSON.stringify(testChunk);

        if (testString.length > NAME_DATABASE_MAX_CHARS && Object.keys(currentChunk).length > 0) {
            chunks.push(currentChunk);
            currentChunk = { [key]: value };
        } else {
            currentChunk[key] = value;
        }
    }

    if (Object.keys(currentChunk).length > 0 || chunks.length === 0) {
        chunks.push(currentChunk);
    }

    world.setDynamicProperty(NAME_DATABASE_COUNT_PROPERTY, chunks.length);

    for (let i = 0; i < chunks.length; i++) {
        world.setDynamicProperty(getNameDatabaseChunkKey(i + 1), JSON.stringify(chunks[i]));
    }

    // Remove old extra chunks if the database became smaller.
    for (let i = chunks.length + 1; i <= previousChunkCount; i++) {
        world.setDynamicProperty(getNameDatabaseChunkKey(i), undefined);
    }
}

function renderBlinkingScoreText(entity, snapshot) {
    const savedBlinkingData = entity.getDynamicProperty("lilytext:blinkingScoreTextData") ?? snapshot?.blinkingScoreTextData;

    const data = safeJsonParse(savedBlinkingData, null);

    if (!Array.isArray(data)) {
        entity.nameTag = "§cBroken Blinking Text§r\n§7Missing blinking text data";

        return;
    }

    const firstText = String(data[0] ?? "");
    const secondText = String(data[1] ?? "");
    const swapTicks = Math.max(1, Math.floor(Number(data[2]) || 20));

    if (entity.getDynamicProperty("lilytext:blinkingScoreTextData") !== savedBlinkingData) {
        entity.setDynamicProperty("lilytext:blinkingScoreTextData", savedBlinkingData);
    }

    const showSecondText = Math.floor(floatingTextTick / swapTicks) % 2 === 1;
    const template = showSecondText ? secondText : firstText;

    entity.nameTag = renderScoreTextTemplate(template);
}

function getFloatingTextBackupKey(backupId) {
    return `${FLOATING_TEXT_BACKUP_PROPERTY_PREFIX}${backupId}`;
}

function loadLegacyFloatingTextBackups() {
    const backups = safeJsonParse(world.getDynamicProperty(FLOATING_TEXT_BACKUP_PROPERTY), {});
    if (!backups || typeof backups !== "object" || Array.isArray(backups)) return {};

    return backups;
}

function createFloatingTextBackupId() {
    return `${Date.now().toString(36)}_${Math.floor(Math.random() * 999999999).toString(36)}`;
}

function getFloatingTextBackup(backupId) {
    if (typeof backupId !== "string" || backupId.length === 0) return null;

    const backupKey = getFloatingTextBackupKey(backupId);
    const backup = safeJsonParse(world.getDynamicProperty(backupKey), null);

    if (backup && typeof backup === "object" && !Array.isArray(backup)) {
        return backup;
    }

    // Legacy fallback for worlds that have not migrated yet.
    const legacyBackups = loadLegacyFloatingTextBackups();
    const legacyBackup = legacyBackups[backupId];

    if (legacyBackup && typeof legacyBackup === "object" && !Array.isArray(legacyBackup)) {
        try {
            world.setDynamicProperty(backupKey, JSON.stringify(legacyBackup));
        } catch (error) {
            console.warn(`[LilyText] Failed to migrate floating text backup ${backupId}: ${error}`);
        }

        return legacyBackup;
    }

    return null;
}

function migrateLegacyFloatingTextBackups() {
    const legacyBackups = loadLegacyFloatingTextBackups();
    const entries = Object.entries(legacyBackups);

    if (entries.length === 0) return;

    let success = true;
    let migratedCount = 0;

    for (const [backupId, backup] of entries) {
        if (!backup || typeof backup !== "object" || Array.isArray(backup)) continue;

        try {
            const backupKey = getFloatingTextBackupKey(backupId);
            const existingBackup = safeJsonParse(world.getDynamicProperty(backupKey), null);

            if (!existingBackup) {
                world.setDynamicProperty(backupKey, JSON.stringify(backup));
            }

            migratedCount++;
        } catch (error) {
            success = false;
            console.warn(`[LilyText] Failed to migrate floating text backup ${backupId}: ${error}`);
        }
    }

    if (success) {
        world.setDynamicProperty(FLOATING_TEXT_BACKUP_PROPERTY, undefined);
        console.warn(`[LilyText] Migrated ${migratedCount} floating text backup(s) to per-text storage.`);
    } else {
        console.warn("[LilyText] Some floating text backups could not be migrated. Keeping legacy backup property for safety.");
    }
}

migrateLegacyFloatingTextBackups();

function getOrCreateFloatingTextBackupId(entity) {
    let backupId = entity.getDynamicProperty(FLOATING_TEXT_BACKUP_ID_PROPERTY);

    if (typeof backupId !== "string" || backupId.length === 0) {
        backupId = createFloatingTextBackupId();
        entity.setDynamicProperty(FLOATING_TEXT_BACKUP_ID_PROPERTY, backupId);
    }

    return backupId;
}

function saveFloatingTextSnapshotToWorld(snapshot) {
    if (!snapshot?.backupId) return;
    if (snapshot.uiDeleted) return;

    const backup = {
        backupId: snapshot.backupId,
        type: snapshot.type,
        dimensionId: snapshot.dimensionId,
        location: snapshot.location,
        nameTag: snapshot.nameTag,
        scoreboardData: snapshot.scoreboardData,
        scoreTextData: snapshot.scoreTextData,
        blinkingScoreTextData: snapshot.blinkingScoreTextData,
        uiDeleted: false,
    };

    world.setDynamicProperty(getFloatingTextBackupKey(snapshot.backupId), JSON.stringify(backup));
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

function getFloatingTextType(entity) {
    const value = Number(entity.getProperty("lilytext:is_scoreboard"));

    return Number.isFinite(value) ? value : FLOATING_TEXT_TYPE_TEXT;
}

function isFloatingTextEntity(entity) {
    try {
        return entity.typeId === "minecraft:egg" && entity.matches({ families: ["floating_text"] });
    } catch {
        return false;
    }
}

function getFloatingTextSpawnEvent(type) {
    switch (type) {
        case FLOATING_TEXT_TYPE_SCOREBOARD:
            return "lilytext:scoreboard";

        case FLOATING_TEXT_TYPE_SCORE_TEXT:
            return "lilytext:score_text";

        case FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT:
            return "lilytext:blinking_score_text";

        case FLOATING_TEXT_TYPE_TEXT:
        default:
            return "lilytext:text";
    }
}

function takeFloatingTextSnapshot(entity, createBackupId = true) {
    if (!isFloatingTextEntity(entity)) return null;

    let backupId = entity.getDynamicProperty(FLOATING_TEXT_BACKUP_ID_PROPERTY);

    if ((typeof backupId !== "string" || backupId.length === 0) && createBackupId) {
        backupId = getOrCreateFloatingTextBackupId(entity);
    }

    const oldBackup = getFloatingTextBackup(backupId);
    const location = entity.location;

    const scoreboardData = entity.getDynamicProperty("lilytext:scoreboardData");
    const scoreTextData = entity.getDynamicProperty("lilytext:scoreTextData");
    const blinkingScoreTextData = entity.getDynamicProperty("lilytext:blinkingScoreTextData");

    return {
        backupId,
        type: getFloatingTextType(entity),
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

        uiDeleted: entity.hasTag(FLOATING_TEXT_UI_DELETE_TAG) || entity.getDynamicProperty("lilytext:uiDelete") === true,
    };
}

function cacheFloatingTextSnapshot(entity) {
    const snapshot = takeFloatingTextSnapshot(entity, true);
    if (!snapshot) return null;

    // Memory cache updates every tick so /kill protection still works instantly.
    floatingTextSnapshots.set(entity.id, snapshot);

    // World dynamic-property backup only saves once per second.
    if (floatingTextTick % 200 === 0) {
        try {
            saveFloatingTextSnapshotToWorld(snapshot);
        } catch (error) {
            console.warn(`[LilyText] Failed to save floating text backup: ${error}`);
        }
    }

    return snapshot;
}

function respawnFloatingText(snapshot) {
    try {
        if (!snapshot.backupId) {
            snapshot.backupId = createFloatingTextBackupId();
        }

        const dimension = world.getDimension(snapshot.dimensionId);
        const spawnEvent = getFloatingTextSpawnEvent(snapshot.type);
        const entity = dimension.spawnEntity(`minecraft:egg<${spawnEvent}>`, snapshot.location);

        entity.setDynamicProperty(FLOATING_TEXT_BACKUP_ID_PROPERTY, snapshot.backupId);
        entity.nameTag = snapshot.nameTag ?? "LOADING...";

        if (snapshot.scoreboardData !== undefined) {
            entity.setDynamicProperty("lilytext:scoreboardData", snapshot.scoreboardData);
        }

        if (snapshot.blinkingScoreTextData !== undefined) {
            entity.setDynamicProperty("lilytext:blinkingScoreTextData", snapshot.blinkingScoreTextData);
        }

        saveFloatingTextSnapshotToWorld(snapshot);
    } catch (error) {
        console.warn(`[LilyText] Failed to respawn floating text: ${error}`);
    }
}

// Keep a last-second memory snapshot.
// Important: do not create new dynamic properties here because this is a before event.
world.beforeEvents.entityRemove.subscribe(({ removedEntity }) => {
    const snapshot = takeFloatingTextSnapshot(removedEntity, false);
    if (!snapshot) return;

    const removedEntityId = removedEntity.id;
    floatingTextSnapshots.set(removedEntityId, snapshot);

    system.runTimeout(() => {
        floatingTextSnapshots.delete(removedEntityId);
    }, 200);
});

// Only actual deaths respawn.
// UI deletion uses entity.remove(), so it should not respawn.
world.afterEvents.entityDie.subscribe(({ deadEntity }) => {
    let deadEntityId;

    try {
        deadEntityId = deadEntity.id;
    } catch {
        return;
    }

    const snapshot = floatingTextSnapshots.get(deadEntityId);

    // If there is no snapshot, this was not one of our floating texts.
    // Do not touch deadEntity here because it may already be invalid.
    if (!snapshot) return;

    floatingTextSnapshots.delete(deadEntityId);

    if (snapshot.uiDeleted) return;

    system.run(() => {
        respawnFloatingText(snapshot);
    });
});

world.afterEvents.itemUse.subscribe(({ itemStack, source }) => {
    if (itemStack.typeId !== "lilytext:menu") return;

    const lookedAtFloatingText = findLookedAtFloatingText(source);

    if (lookedAtFloatingText) {
        editFloatingText(source, lookedAtFloatingText);

        return;
    }

    showMenu(source);
});

const worldParticipantIds = new Set(worldScoreboards.getParticipants().map((participant) => participant.id.toString()));
const nameDataBase = loadNameDatabase();

for (const key of nameDataBase.keys()) {
    if (!worldParticipantIds.has(key)) nameDataBase.delete(key);
}

saveNameDatabase(nameDataBase);

worldParticipantIds.clear();

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
    if (!initialSpawn) return;

    const scoreboardId = player.scoreboardIdentity?.id;
    if (!scoreboardId) return;

    if (nameDataBase.get(scoreboardId.toString()) === player.name) return;

    nameDataBase.set(scoreboardId.toString(), player.name);
    saveNameDatabase(nameDataBase);
});

world.beforeEvents.playerLeave.subscribe(({ player }) => {
    const name = player.name;
    const scoreboardId = player.scoreboardIdentity?.id;
    if (!scoreboardId) return;

    if (!nameDataBase.has(scoreboardId.toString())) {
        system.run(() => {
            nameDataBase.set(scoreboardId.toString(), name);
            saveNameDatabase(nameDataBase);
        });
    }
});

function formatParticipantName({ displayName, id }) {
    if (displayName !== "commands.scoreboard.players.offlinePlayerName") return displayName;

    const playerId = id?.toString?.() ?? "unknown";

    return nameDataBase.get(playerId) ?? `unregistered-${playerId}`;
}

function getParticipantTypeText(participant) {
    try {
        return String(participant.type ?? "").toLowerCase();
    } catch {
        return "";
    }
}

function getParticipantRealName(participant) {
    return formatParticipantName(participant);
}

function getCleanObjectiveScores(objective) {
    try {
        return objective.getScores().filter(({ participant }) => {
            const displayName = String(participant.displayName ?? "");

            return !displayName.startsWith("#");
        });
    } catch {
        return [];
    }
}

function isRealPlayerParticipant(participant, onlinePlayerNames) {
    const typeText = getParticipantTypeText(participant);

    if (typeText.includes("fake")) return false;
    if (typeText.includes("player")) return true;

    const participantId = participant.id?.toString?.();
    const participantName = getParticipantRealName(participant);

    if (onlinePlayerNames.has(participantName)) return true;
    if (participantId && nameDataBase.has(participantId)) return true;

    return false;
}

function filterScoresByTargetType(scores, targetType, onlinePlayerNames) {
    return scores.filter(({ participant }) => {
        const participantName = getParticipantRealName(participant);
        const isRealPlayer = isRealPlayerParticipant(participant, onlinePlayerNames);
        const isOnlinePlayer = isRealPlayer && onlinePlayerNames.has(participantName);
        const isOfflinePlayer = isRealPlayer && !onlinePlayerNames.has(participantName);
        const isFakePlayer = !isRealPlayer;

        switch (targetType) {
            case "player":
                return true;

            case "realplayer":
                return isRealPlayer;

            case "fakeplayer":
                return isFakePlayer;

            case "onlineplayer":
                return isOnlinePlayer;

            case "offlineplayer":
                return isOfflinePlayer;

            default:
                return false;
        }
    });
}

function getSortedScores(scores, direction = "best") {
    const sortedScores = [...scores];

    sortedScores.sort((a, b) => {
        if (direction === "worst" || direction === "bottom") return a.score - b.score;

        return b.score - a.score;
    });

    return sortedScores;
}

function getScoreMedian(scores) {
    if (scores.length === 0) return 0;

    const values = scores.map(({ score }) => score).sort((a, b) => a - b);

    const middle = Math.floor(values.length / 2);

    if (values.length % 2 === 1) {
        return values[middle];
    }

    return (values[middle - 1] + values[middle]) / 2;
}

function getSpecialScoreTextValue(selector, objective) {
    const onlinePlayerNames = new Set(world.getPlayers().map((player) => player.name));
    const allScores = getCleanObjectiveScores(objective);

    // best.player / worst.player / best.player.name / worst.player.name
    const bestWorstMatch = selector.match(/^(best|worst)\.(player|realplayer|fakeplayer|onlineplayer|offlineplayer)(\.name)?$/);

    if (bestWorstMatch) {
        const mode = bestWorstMatch[1];
        const targetType = bestWorstMatch[2];
        const wantsName = bestWorstMatch[3] === ".name";

        const scores = getSortedScores(filterScoresByTargetType(allScores, targetType, onlinePlayerNames), mode);

        if (scores.length === 0) {
            return {
                matched: true,
                value: wantsName ? "None" : "0",
            };
        }

        const selected = scores[0];

        return {
            matched: true,
            value: wantsName ? getParticipantRealName(selected.participant) : formatScoreForObjective(selected.score, objective.id),
        };
    }

    // list.player / list.realplayer / list.fakeplayer / list.onlineplayer / list.offlineplayer
    const listMatch = selector.match(/^list\.(player|realplayer|fakeplayer|onlineplayer|offlineplayer)$/);

    if (listMatch) {
        const targetType = listMatch[1];

        const scores = getSortedScores(filterScoresByTargetType(allScores, targetType, onlinePlayerNames), "best");

        return {
            matched: true,
            value: scores.length === 0 ? "None" : scores.map(({ participant }) => getParticipantRealName(participant)).join("\n"),
        };
    }

    // sum.player / average.player / median.player / range.player / count.player
    const statMatch = selector.match(/^(sum|average|median|range|count)\.(player|realplayer|fakeplayer|onlineplayer|offlineplayer)$/);

    if (statMatch) {
        const statType = statMatch[1];
        const targetType = statMatch[2];

        const scores = filterScoresByTargetType(allScores, targetType, onlinePlayerNames);
        const values = scores.map(({ score }) => score);

        if (statType === "count") {
            return {
                matched: true,
                value: `${scores.length}`,
            };
        }

        if (scores.length === 0) {
            return {
                matched: true,
                value: formatScoreForObjective(0, objective.id),
            };
        }

        if (statType === "sum") {
            return {
                matched: true,
                value: formatScoreForObjective(
                    values.reduce((total, score) => total + score, 0),
                    objective.id,
                ),
            };
        }

        if (statType === "average") {
            const sum = values.reduce((total, score) => total + score, 0);

            return {
                matched: true,
                value: formatScoreForObjective(sum / values.length, objective.id),
            };
        }

        if (statType === "median") {
            return {
                matched: true,
                value: formatScoreForObjective(getScoreMedian(scores), objective.id),
            };
        }

        if (statType === "range") {
            const sortedScores = getSortedScores(scores, "best");
            const bestScore = sortedScores[0].score;
            const worstScore = sortedScores[sortedScores.length - 1].score;

            return {
                matched: true,
                value: formatScoreForObjective(bestScore - worstScore, objective.id),
            };
        }
    }

    // top.3.player / bottom.3.player / top.3.player.names / bottom.3.player.names
    // This also supports realplayer/fakeplayer/onlineplayer/offlineplayer even if you only document player for now.
    const topBottomMatch = selector.match(/^(top|bottom)\.(\d+)\.(player|realplayer|fakeplayer|onlineplayer|offlineplayer)(\.names?)?$/);

    if (topBottomMatch) {
        const direction = topBottomMatch[1];
        const amount = Math.max(1, Math.floor(Number(topBottomMatch[2]) || 3));
        const targetType = topBottomMatch[3];
        const wantsNames = topBottomMatch[4] === ".name" || topBottomMatch[4] === ".names";

        const scores = getSortedScores(filterScoresByTargetType(allScores, targetType, onlinePlayerNames), direction).slice(0, amount);

        if (scores.length === 0) {
            return {
                matched: true,
                value: wantsNames ? "None" : "0",
            };
        }

        return {
            matched: true,
            value: scores
                .map(({ participant, score }) =>
                    wantsNames ? getParticipantRealName(participant) : formatScoreForObjective(score, objective.id),
                )
                .join("\n"),
        };
    }

    return {
        matched: false,
        value: null,
    };
}

function getScoreTextValue(playerNameOrSelector, objectiveId) {
    const objective = worldScoreboards.getObjective(objectiveId);

    if (!objective) {
        return `§c[missing objective: ${objectiveId}]§r`;
    }

    const specialValue = getSpecialScoreTextValue(playerNameOrSelector, objective);

    if (specialValue.matched) {
        return specialValue.value;
    }

    try {
        const score = objective.getScore(playerNameOrSelector);

        return formatScoreForObjective(score ?? 0, objective.id);
    } catch {
        return "0";
    }
}

function getActiveFormattingCodes(text) {
    const activeCodes = [];
    const colorCodes = new Set([
        "0",
        "1",
        "2",
        "3",
        "4",
        "5",
        "6",
        "7",
        "8",
        "9",
        "a",
        "b",
        "c",
        "d",
        "e",
        "f",
        "g",
        "h",
        "i",
        "j",
        "m",
        "n",
        "p",
        "q",
        "s",
        "t",
        "u",
    ]);

    for (let i = 0; i < text.length - 1; i++) {
        if (text[i] !== "§") continue;

        const code = text[i + 1].toLowerCase();

        if (code === "r") {
            activeCodes.length = 0;
            i++;
            continue;
        }

        if (colorCodes.has(code)) {
            // New colors replace the previous color, but keep formatting like bold.
            for (let j = activeCodes.length - 1; j >= 0; j--) {
                const oldCode = activeCodes[j][1]?.toLowerCase();
                if (colorCodes.has(oldCode)) activeCodes.splice(j, 1);
            }

            activeCodes.push(`§${text[i + 1]}`);
            i++;
            continue;
        }

        // Formatting codes like bold/italic/obfuscated.
        if (["k", "l", "o"].includes(code)) {
            const formattingCode = `§${text[i + 1]}`;

            if (!activeCodes.some((activeCode) => activeCode.toLowerCase() === formattingCode.toLowerCase())) {
                activeCodes.push(formattingCode);
            }

            i++;
        }
    }

    return activeCodes.join("");
}

function applyFormattingAfterNewlines(value, formattingCodes) {
    if (!formattingCodes || !String(value).includes("\n")) return value;

    return String(value).replace(/\n/g, `\n${formattingCodes}`);
}

function renderScoreTextTemplate(template) {
    return template.replace(/\[([^:\]\[]+):([^\]\[]+)\]/g, (match, playerName, objectiveId, offset, fullText) => {
        playerName = playerName.trim();
        objectiveId = objectiveId.trim();

        if (playerName === "" || objectiveId === "") return match;

        const formattingCodes = getActiveFormattingCodes(fullText.slice(0, offset));
        const value = getScoreTextValue(playerName, objectiveId);

        return applyFormattingAfterNewlines(value, formattingCodes);
    });
}

system.runInterval(() => {
    floatingTextTick++;

    for (const dimension of dimensions)
        for (const entity of dimension.getEntities({ type: "minecraft:egg", families: ["floating_text"] })) {
            const snapshot = cacheFloatingTextSnapshot(entity);
            const floatingTextType = snapshot?.type ?? getFloatingTextType(entity);

            if (floatingTextType === FLOATING_TEXT_TYPE_SCORE_TEXT) {
                if (floatingTextTick % 20 !== 0) continue;

                const template = entity.getDynamicProperty("lilytext:scoreTextData") ?? snapshot?.scoreTextData;

                if (typeof template !== "string") {
                    entity.nameTag = "§cBroken Score Text§r\n§7Missing template data";
                    continue;
                }

                if (entity.getDynamicProperty("lilytext:scoreTextData") !== template) {
                    entity.setDynamicProperty("lilytext:scoreTextData", template);
                }

                entity.nameTag = renderScoreTextTemplate(template);
                continue;
            }

            if (floatingTextType === FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT) {
                renderBlinkingScoreText(entity, snapshot);
                continue;
            }

            if (floatingTextType !== FLOATING_TEXT_TYPE_SCOREBOARD) continue;

            if (floatingTextTick % 20 !== 0) continue;

            const savedScoreboardData = entity.getDynamicProperty("lilytext:scoreboardData") ?? snapshot?.scoreboardData;

            const data = safeJsonParse(savedScoreboardData, null);

            if (!Array.isArray(data)) {
                entity.nameTag = "§cBroken Floating Scoreboard§r\n§7Missing scoreboard data";
                continue;
            }

            if (entity.getDynamicProperty("lilytext:scoreboardData") !== savedScoreboardData) {
                entity.setDynamicProperty("lilytext:scoreboardData", savedScoreboardData);
            }

            const scoreboardObjective = worldScoreboards.getObjective(data[0]);

            if (!scoreboardObjective) {
                entity.nameTag = `§cMissing Objective§r\n§7${data[0] ?? "Unknown Objective"}`;
                continue;
            }

            const onlyOnlinePlayers = Boolean(data[7]);
            const onlinePlayerNames = onlyOnlinePlayers ? new Set(world.getPlayers().map((player) => player.name)) : null;

            const scoreboardScores = scoreboardObjective.getScores().filter(({ participant }) => {
                if (participant.displayName.startsWith("#")) return false;

                if (!onlyOnlinePlayers) return true;

                const displayName = formatParticipantName(participant);

                return onlinePlayerNames.has(displayName);
            });

            if (!data[1]) scoreboardScores.sort((a, b) => a.score - b.score);
            else scoreboardScores.sort((a, b) => b.score - a.score);

            const enumeratePlayers = data[2];
            const enumerationColor = data[3] ?? "";
            const playerNameColor = data[4] ?? "";
            const scoreColor = data[5] ?? "";
            const maxPlayers = Number(data[6]) || 8;
            const showPlayerScore = data[9] !== false;

            const enumerationBold = data[10] === true;
            const playerNameBold = data[11] === true;
            const scoreBold = data[12] === true;

            const customTitle = typeof data[8] === "string" && data[8].trim() !== "" ? data[8] : scoreboardObjective.displayName;

            entity.nameTag =
                customTitle +
                "§r\n" +
                scoreboardScores
                    .slice(0, maxPlayers)
                    .map(({ participant, score }, i) => {
                        const numberStyle = enumerationColor + (enumerationBold ? "§l" : "");
                        const playerStyle = playerNameColor + (playerNameBold ? "§l" : "");
                        const scoreStyle = scoreColor + (scoreBold ? "§l" : "");

                        const numberText = enumeratePlayers ? `${numberStyle}${i + 1}. §r` : "";
                        const playerText = `${playerStyle}${formatParticipantName(participant)}§r`;
                        const scoreText = showPlayerScore
                            ? ` ${scoreStyle}${formatScoreForObjective(score, scoreboardObjective.id)}§r`
                            : "";

                        return `${numberText}${playerText}${scoreText}`;
                    })
                    .join("\n");
        }
}, 1);

function formatNumber(value) {
    if (!Number.isFinite(value)) return "0";
    if (Number.isInteger(value)) return `${value}`;

    return value.toFixed(2).replace(/\.?0+$/g, "");
}

let objectiveFormatsCache = {};
let objectiveFormatsCacheTick = -1;

function loadObjectiveFormats() {
    const formats = safeJsonParse(world.getDynamicProperty(OBJECTIVE_FORMATS_PROPERTY), {});

    if (!formats || typeof formats !== "object" || Array.isArray(formats)) {
        return {};
    }

    return formats;
}

function getObjectiveFormat(objectiveId) {
    if (objectiveFormatsCacheTick !== floatingTextTick) {
        objectiveFormatsCache = loadObjectiveFormats();
        objectiveFormatsCacheTick = floatingTextTick;
    }

    const format = objectiveFormatsCache[objectiveId];

    if (!format || typeof format !== "object" || Array.isArray(format)) {
        return null;
    }

    return format;
}

function padTimeNumber(value) {
    return String(value).padStart(2, "0");
}

function pluralTimeUnit(value, singular, plural = `${singular}s`) {
    return `${value} ${value === 1 ? singular : plural}`;
}

function getSecondsFromObjectiveScore(score, unit) {
    switch (unit) {
        case "ticks":
            return score / 20;

        case "minutes":
            return score * 60;

        case "hours":
            return score * 3600;

        case "seconds":
        default:
            return score;
    }
}

function formatDurationScore(score, format) {
    const rawScore = Number(score) || 0;
    let totalSeconds = getSecondsFromObjectiveScore(rawScore, format.unit);

    const sign = totalSeconds < 0 ? "-" : "";
    const absoluteTotalSeconds = Math.abs(totalSeconds);
    totalSeconds = Math.floor(absoluteTotalSeconds);

    let milliseconds = 0;

    if (format.unit === "ticks" && format.showMilliseconds === true) {
        const absoluteTicks = Math.abs(Math.floor(rawScore));
        milliseconds = (absoluteTicks % 20) * 50;
    }

    const showDays = format.showDays !== false;
    const hideEmptyUnits = format.hideEmptyUnits !== false;
    const displayFormat = typeof format.format === "string" ? format.format : "compact";

    let days = 0;
    let hours = 0;
    let minutes = 0;
    let seconds = 0;

    if (showDays) {
        days = Math.floor(totalSeconds / 86400);
        totalSeconds %= 86400;
        hours = Math.floor(totalSeconds / 3600);
    } else {
        hours = Math.floor(totalSeconds / 3600);
    }

    totalSeconds %= 3600;
    minutes = Math.floor(totalSeconds / 60);
    seconds = totalSeconds % 60;

    if (displayFormat === "clock") {
        if (showDays && days > 0) {
            return `${sign}${days}d ${padTimeNumber(hours)}:${padTimeNumber(minutes)}:${padTimeNumber(seconds)}`;
        }

        return `${sign}${padTimeNumber(hours)}:${padTimeNumber(minutes)}:${padTimeNumber(seconds)}`;
    }

    if (displayFormat === "short_clock") {
        if (showDays && days > 0) {
            return `${sign}${days}d ${hours}:${padTimeNumber(minutes)}:${padTimeNumber(seconds)}`;
        }

        if (hours > 0) {
            return `${sign}${hours}:${padTimeNumber(minutes)}:${padTimeNumber(seconds)}`;
        }

        return `${sign}${minutes}:${padTimeNumber(seconds)}`;
    }

    if (displayFormat === "long") {
        const parts = [];

        if (showDays && (!hideEmptyUnits || days > 0)) {
            parts.push(pluralTimeUnit(days, "day"));
        }

        if (!hideEmptyUnits || hours > 0) {
            parts.push(pluralTimeUnit(hours, "hour"));
        }

        if (!hideEmptyUnits || minutes > 0) {
            parts.push(pluralTimeUnit(minutes, "minute"));
        }

        if (!hideEmptyUnits || seconds > 0 || milliseconds > 0 || parts.length === 0) {
            parts.push(pluralTimeUnit(seconds, "second"));
        }

        if (format.unit === "ticks" && format.showMilliseconds === true && milliseconds > 0) {
            parts.push(pluralTimeUnit(milliseconds, "millisecond"));
        }

        return `${sign}${parts.join(", ")}`;
    }

    // compact: 1d 2h 3m 4s
    // compact: 1d 2h 3m 4s
    const parts = [];

    if (showDays && (!hideEmptyUnits || days > 0)) {
        parts.push(`${days}d`);
    }

    if (!hideEmptyUnits || hours > 0) {
        parts.push(`${hours}h`);
    }

    if (!hideEmptyUnits || minutes > 0) {
        parts.push(`${minutes}m`);
    }

    if (!hideEmptyUnits || seconds > 0 || milliseconds > 0 || parts.length === 0) {
        parts.push(`${seconds}s`);
    }

    if (format.unit === "ticks" && format.showMilliseconds === true && milliseconds > 0) {
        parts.push(`${milliseconds}ms`);
    }

    return `${sign}${parts.join(" ")}`;
}

function formatNormalObjectiveScore(score, format) {
    return applyObjectiveScoreTemplate(format?.template, formatNumber(score));
}

function applyObjectiveScoreTemplate(template, scoreText) {
    const displayTemplate = typeof template === "string" && template.length > 0 ? template : "{objective}";

    return displayTemplate.replace(/\{objective\}/g, scoreText).replace(/\{score\}/g, scoreText);
}

function addNumberSeparators(valueText, separator) {
    if (typeof separator !== "string" || separator.length === 0) {
        return valueText;
    }

    const parts = String(valueText).split(".");
    const integerPart = parts[0];
    const decimalPart = parts[1];

    const sign = integerPart.startsWith("-") ? "-" : "";
    const unsignedInteger = sign ? integerPart.slice(1) : integerPart;

    const separatedInteger = unsignedInteger.replace(/\B(?=(\d{3})+(?!\d))/g, separator);

    return `${sign}${separatedInteger}${decimalPart !== undefined ? `.${decimalPart}` : ""}`;
}

function getCompactSuffixes(style) {
    if (style === "upper") return ["K", "M", "B", "T", "Q"];
    if (style === "lower") return ["k", "m", "b", "t", "q"];

    return ["k", "M", "B", "T", "Q"];
}

function formatCompactNumberValue(score, format) {
    const mode = typeof format?.mode === "string" ? format.mode : "compact";
    const separator = typeof format?.separator === "string" ? format.separator : ",";

    if (mode === "separator") {
        return addNumberSeparators(formatNumber(score), separator);
    }

    const decimalPlaces = Math.max(0, Math.min(3, Math.floor(Number(format?.decimalPlaces) || 1)));
    const trimTrailingZeros = format?.trimTrailingZeros !== false;
    const suffixes = getCompactSuffixes(format?.suffixStyle);

    const sign = score < 0 ? "-" : "";
    const absScore = Math.abs(score);

    if (absScore < 1000) {
        return addNumberSeparators(formatNumber(score), separator);
    }

    const divisors = [1000, 1000000, 1000000000, 1000000000000, 1000000000000000];

    let suffixIndex = 0;

    for (let i = divisors.length - 1; i >= 0; i--) {
        if (absScore >= divisors[i]) {
            suffixIndex = i;
            break;
        }
    }

    let compactValue = absScore / divisors[suffixIndex];
    let roundedValue = Number(compactValue.toFixed(decimalPlaces));

    if (roundedValue >= 1000 && suffixIndex < divisors.length - 1) {
        suffixIndex++;
        compactValue = absScore / divisors[suffixIndex];
        roundedValue = Number(compactValue.toFixed(decimalPlaces));
    }

    let compactText = compactValue.toFixed(decimalPlaces);

    if (trimTrailingZeros) {
        compactText = compactText.replace(/\.?0+$/g, "");
    }

    return `${sign}${compactText}${suffixes[suffixIndex] ?? ""}`;
}

function formatCompactObjectiveScore(score, format) {
    const compactText = formatCompactNumberValue(score, format);

    return applyObjectiveScoreTemplate(format?.template, compactText);
}

function formatScoreForObjective(score, objectiveId) {
    const numberScore = Number(score);

    if (!Number.isFinite(numberScore)) {
        return "0";
    }

    const objectiveFormat = getObjectiveFormat(objectiveId);

    if (objectiveFormat?.type === "time") {
        return formatDurationScore(numberScore, objectiveFormat);
    }

    if (objectiveFormat?.type === "normal") {
        return formatNormalObjectiveScore(numberScore, objectiveFormat);
    }

    if (objectiveFormat?.type === "compact") {
        return formatCompactObjectiveScore(numberScore, objectiveFormat);
    }

    return formatNumber(numberScore);
}

// ============================================================================
// LilyText ScriptEvent API - test version
// ============================================================================

const SCRIPT_EVENT_TEXT_TAG = "lilytext_scriptevent";

const SCRIPT_EVENT_TYPE_TO_SPAWN_EVENT = {
    text: "lilytext:text",
    scoreboard: "lilytext:scoreboard",
    score_text: "lilytext:score_text",
    blinking_score_text: "lilytext:blinking_score_text",
};

const SCRIPT_EVENT_TYPE_TO_NUMBER = {
    text: FLOATING_TEXT_TYPE_TEXT,
    scoreboard: FLOATING_TEXT_TYPE_SCOREBOARD,
    score_text: FLOATING_TEXT_TYPE_SCORE_TEXT,
    blinking_score_text: FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT,
};

function parseScriptEventMessage(message) {
    const trimmedMessage = String(message ?? "").trim();

    if (trimmedMessage === "") {
        return {
            tag: "",
            data: {},
        };
    }

    const firstSpaceIndex = trimmedMessage.indexOf(" ");

    if (firstSpaceIndex === -1) {
        return {
            tag: trimmedMessage,
            data: {},
        };
    }

    const tag = trimmedMessage.slice(0, firstSpaceIndex).trim();
    const jsonText = trimmedMessage.slice(firstSpaceIndex + 1).trim();

    return {
        tag,
        data: safeJsonParse(jsonText, {}),
    };
}

function isValidScriptEventTag(tag) {
    return typeof tag === "string" && tag.length > 0 && !tag.includes(" ") && tag.length <= 256;
}

function getScriptEventDimension(data, fallbackDimension) {
    try {
        if (typeof data.dimension !== "string") return fallbackDimension;

        switch (data.dimension) {
            case "overworld":
            case "minecraft:overworld":
                return world.getDimension("overworld");

            case "nether":
            case "minecraft:nether":
                return world.getDimension("nether");

            case "the_end":
            case "end":
            case "minecraft:the_end":
                return world.getDimension("the_end");

            default:
                return fallbackDimension;
        }
    } catch {
        return fallbackDimension;
    }
}

function getScriptEventLocation(data, fallbackLocation) {
    return {
        x: Number.isFinite(Number(data.x)) ? Number(data.x) : fallbackLocation.x,
        y: Number.isFinite(Number(data.y)) ? Number(data.y) : fallbackLocation.y,
        z: Number.isFinite(Number(data.z)) ? Number(data.z) : fallbackLocation.z,
    };
}

function normalizeScriptEventText(value, fallback) {
    if (typeof value !== "string" || value.length === 0) return fallback;

    return value.replace(/\\n/g, "\n");
}

function getScriptEventScoreboardData(data, oldData = []) {
    return [
        typeof data.objective === "string" ? data.objective : oldData[0], // 0 Objective ID
        typeof data.sortDescending === "boolean" ? data.sortDescending : (oldData[1] ?? true), // 1 Sort Descending
        typeof data.enumeratePlayers === "boolean" ? data.enumeratePlayers : (oldData[2] ?? true), // 2 Enumerate Players
        typeof data.enumerationColor === "string" ? data.enumerationColor : (oldData[3] ?? "§2"), // 3 Enumeration Color
        typeof data.playerNameColor === "string" ? data.playerNameColor : (oldData[4] ?? "§f"), // 4 Player Name Color
        typeof data.scoreColor === "string" ? data.scoreColor : (oldData[5] ?? "§c"), // 5 Score Color
        Number.isFinite(Number(data.maxPlayers)) ? Number(data.maxPlayers) : (oldData[6] ?? 8), // 6 Max Players
        typeof data.onlyOnlinePlayers === "boolean" ? data.onlyOnlinePlayers : (oldData[7] ?? false), // 7 Only Online
        typeof data.title === "string" ? data.title : (oldData[8] ?? ""), // 8 Custom Title
        typeof data.showPlayerScore === "boolean" ? data.showPlayerScore : (oldData[9] ?? true), // 9 Show Score
        typeof data.enumerationBold === "boolean" ? data.enumerationBold : (oldData[10] ?? false), // 10 Enumeration Bold
        typeof data.playerNameBold === "boolean" ? data.playerNameBold : (oldData[11] ?? false), // 11 Player Name Bold
        typeof data.scoreBold === "boolean" ? data.scoreBold : (oldData[12] ?? false), // 12 Score Bold
    ];
}

function saveScriptEventBackup(entity, type) {
    try {
        const backupId = getOrCreateFloatingTextBackupId(entity);
        const location = entity.location;

        const scoreboardData = entity.getDynamicProperty("lilytext:scoreboardData");
        const scoreTextData = entity.getDynamicProperty("lilytext:scoreTextData");
        const blinkingScoreTextData = entity.getDynamicProperty("lilytext:blinkingScoreTextData");

        saveFloatingTextSnapshotToWorld({
            backupId,
            type,
            dimensionId: getShortDimensionId(entity.dimension),
            location: {
                x: location.x,
                y: location.y,
                z: location.z,
            },
            nameTag: entity.nameTag,
            scoreboardData: typeof scoreboardData === "string" ? scoreboardData : undefined,
            scoreTextData: typeof scoreTextData === "string" ? scoreTextData : undefined,
            blinkingScoreTextData: typeof blinkingScoreTextData === "string" ? blinkingScoreTextData : undefined,
            uiDeleted: false,
        });
    } catch (error) {
        console.warn(`[LilyText ScriptEvent] Failed to save backup: ${error}`);
    }
}

function removeScriptEventBackup(entity) {
    try {
        const backupId = entity.getDynamicProperty(FLOATING_TEXT_BACKUP_ID_PROPERTY);

        if (typeof backupId === "string" && backupId.length > 0) {
            world.setDynamicProperty(getFloatingTextBackupKey(backupId), undefined);
        }
    } catch {}
}

function getScriptEventTextsByTag(tag) {
    const foundEntities = [];

    for (const dimension of dimensions) {
        for (const entity of dimension.getEntities({
            type: "minecraft:egg",
            families: ["floating_text"],
            tags: [SCRIPT_EVENT_TEXT_TAG, tag],
        })) {
            foundEntities.push(entity);
        }
    }

    return foundEntities;
}

function spawnScriptEventText(type, tag, data, sourceEntity) {
    const spawnEvent = SCRIPT_EVENT_TYPE_TO_SPAWN_EVENT[type];
    const typeNumber = SCRIPT_EVENT_TYPE_TO_NUMBER[type];

    if (!spawnEvent || typeNumber === undefined) return false;

    const fallbackDimension = sourceEntity?.dimension ?? world.getDimension("overworld");
    const fallbackLocation = sourceEntity?.location ?? { x: 0, y: 64, z: 0 };

    const dimension = getScriptEventDimension(data, fallbackDimension);
    const location = getScriptEventLocation(data, fallbackLocation);

    const entity = dimension.spawnEntity(`minecraft:egg<${spawnEvent}>`, {
        x: location.x,
        y: location.y - 0.58,
        z: location.z,
    });

    entity.nameTag = "LOADING...";

    system.run(() => {
        try {
            entity.addTag(SCRIPT_EVENT_TEXT_TAG);
            entity.addTag(tag);

            if (type === "text") {
                entity.nameTag = normalizeScriptEventText(data.text, "Floating Text");
            }

            if (type === "scoreboard") {
                const scoreboardData = getScriptEventScoreboardData(data);
                entity.setDynamicProperty("lilytext:scoreboardData", JSON.stringify(scoreboardData));
                entity.nameTag = "LOADING...";
            }

            if (type === "score_text") {
                entity.setDynamicProperty("lilytext:scoreTextData", normalizeScriptEventText(data.text, "Scoreboard + Text"));
                entity.nameTag = "LOADING...";
            }

            if (type === "blinking_score_text") {
                const firstText = normalizeScriptEventText(data.text1, "First blinking text");
                const secondText = normalizeScriptEventText(data.text2, "Second blinking text");
                const ticks = Math.max(1, Math.floor(Number(data.ticks) || 20));

                entity.setDynamicProperty("lilytext:blinkingScoreTextData", JSON.stringify([firstText, secondText, ticks]));

                entity.nameTag = "LOADING...";
            }

            saveScriptEventBackup(entity, typeNumber);
            refreshScriptEventText(entity, typeNumber);
        } catch (error) {
            console.warn(`[LilyText ScriptEvent] Failed to finish spawning ${type} with tag ${tag}: ${error}`);
        }
    });

    return true;
}

function refreshScriptEventText(entity, typeNumber) {
    try {
        const location = {
            x: entity.location.x,
            y: entity.location.y,
            z: entity.location.z,
        };

        entity.teleport(location);
        saveScriptEventBackup(entity, typeNumber);

        system.runTimeout(() => {
            try {
                entity.teleport(location);
                saveScriptEventBackup(entity, typeNumber);
            } catch {}
        }, 10);
    } catch (error) {
        console.warn(`[LilyText ScriptEvent] Failed to refresh spawned text: ${error}`);
    }
}

function editScriptEventText(tag, data) {
    const entities = getScriptEventTextsByTag(tag);
    let editedCount = 0;

    for (const entity of entities) {
        const type = getFloatingTextType(entity);

        if (
            typeof data.x !== "undefined" ||
            typeof data.y !== "undefined" ||
            typeof data.z !== "undefined" ||
            typeof data.dimension !== "undefined"
        ) {
            const dimension = getScriptEventDimension(data, entity.dimension);
            const location = getScriptEventLocation(data, {
                x: entity.location.x,
                y: entity.location.y + 0.58,
                z: entity.location.z,
            });

            entity.teleport(
                {
                    x: location.x,
                    y: location.y - 0.58,
                    z: location.z,
                },
                {
                    dimension,
                },
            );
        }

        if (type === FLOATING_TEXT_TYPE_TEXT) {
            if (typeof data.text === "string") {
                entity.nameTag = normalizeScriptEventText(data.text, "Floating Text");
            }

            saveScriptEventBackup(entity, FLOATING_TEXT_TYPE_TEXT);
            editedCount++;
            continue;
        }

        if (type === FLOATING_TEXT_TYPE_SCOREBOARD) {
            const oldData = safeJsonParse(entity.getDynamicProperty("lilytext:scoreboardData"), []);
            const scoreboardData = getScriptEventScoreboardData(data, Array.isArray(oldData) ? oldData : []);

            entity.setDynamicProperty("lilytext:scoreboardData", JSON.stringify(scoreboardData));
            entity.nameTag = "LOADING...";

            saveScriptEventBackup(entity, FLOATING_TEXT_TYPE_SCOREBOARD);
            editedCount++;
            continue;
        }

        if (type === FLOATING_TEXT_TYPE_SCORE_TEXT) {
            if (typeof data.text === "string") {
                entity.setDynamicProperty("lilytext:scoreTextData", normalizeScriptEventText(data.text, "Scoreboard + Text"));
                entity.nameTag = "LOADING...";
            }

            saveScriptEventBackup(entity, FLOATING_TEXT_TYPE_SCORE_TEXT);
            editedCount++;
            continue;
        }

        if (type === FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT) {
            const oldData = safeJsonParse(entity.getDynamicProperty("lilytext:blinkingScoreTextData"), []);
            const firstText =
                typeof data.text1 === "string"
                    ? normalizeScriptEventText(data.text1, "First blinking text")
                    : String(oldData[0] ?? "First blinking text");

            const secondText =
                typeof data.text2 === "string"
                    ? normalizeScriptEventText(data.text2, "Second blinking text")
                    : String(oldData[1] ?? "Second blinking text");

            const ticks = Number.isFinite(Number(data.ticks))
                ? Math.max(1, Math.floor(Number(data.ticks)))
                : Math.max(1, Math.floor(Number(oldData[2]) || 20));

            entity.setDynamicProperty("lilytext:blinkingScoreTextData", JSON.stringify([firstText, secondText, ticks]));

            entity.nameTag = "LOADING...";

            saveScriptEventBackup(entity, FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT);
            editedCount++;
        }
    }

    return editedCount;
}

function deleteScriptEventText(tag) {
    const entities = getScriptEventTextsByTag(tag);
    let deletedCount = 0;

    for (const entity of entities) {
        try {
            removeScriptEventBackup(entity);
            entity.setDynamicProperty("lilytext:uiDelete", true);
            entity.addTag(FLOATING_TEXT_UI_DELETE_TAG);
            entity.remove();
            deletedCount++;
        } catch (error) {
            console.warn(`[LilyText ScriptEvent] Failed to delete text with tag ${tag}: ${error}`);
        }
    }

    return deletedCount;
}

system.afterEvents.scriptEventReceive.subscribe((event) => {
    if (!event.id.startsWith("lilytext:")) return;

    const action = event.id.slice("lilytext:".length);
    const { tag, data } = parseScriptEventMessage(event.message);

    if (!isValidScriptEventTag(tag)) {
        console.warn(`[LilyText ScriptEvent] Invalid or missing tag for ${event.id}`);

        return;
    }

    try {
        if (action === "spawn_text") {
            spawnScriptEventText("text", tag, data, event.sourceEntity);

            return;
        }

        if (action === "spawn_scoreboard") {
            spawnScriptEventText("scoreboard", tag, data, event.sourceEntity);

            return;
        }

        if (action === "spawn_score_text") {
            spawnScriptEventText("score_text", tag, data, event.sourceEntity);

            return;
        }

        if (action === "spawn_blinking_score_text") {
            spawnScriptEventText("blinking_score_text", tag, data, event.sourceEntity);

            return;
        }

        if (action === "edit") {
            editScriptEventText(tag, data);

            return;
        }

        if (action === "delete") {
            deleteScriptEventText(tag);

            return;
        }

        console.warn(`[LilyText ScriptEvent] Unknown action: ${event.id}`);
    } catch (error) {
        console.warn(`[LilyText ScriptEvent] Failed to run ${event.id}: ${error}`);
    }
});

// ============================================================================
// LilyText ScriptEvent API - test version
// ============================================================================
