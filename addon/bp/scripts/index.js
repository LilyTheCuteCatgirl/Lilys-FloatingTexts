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

// Performance tuning (ticks, at 20 TPS). Ordinary score text retains its
// one-second cadence; the full scoreboard scans can be less frequent.
const SCORE_TEXT_REFRESH_TICKS = 20;
const LEADERBOARD_REFRESH_TICKS = 60;
const BLINK_SCORE_REFRESH_TICKS = 20;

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
        const location = entity.location;
        const toEntity = {
            x: location.x - headLocation.x,
            y: location.y - headLocation.y,
            z: location.z - headLocation.z,
        };

        const distanceOnRay = dotProduct(toEntity, viewDirection);

        if (distanceOnRay < 0 || distanceOnRay > FLOATING_TEXT_EDIT_RAY_DISTANCE) continue;

        const closestPointOnRay = {
            x: headLocation.x + viewDirection.x * distanceOnRay,
            y: headLocation.y + viewDirection.y * distanceOnRay,
            z: headLocation.z + viewDirection.z * distanceOnRay,
        };

        const distanceFromRaySquared = getDistanceSquared(location, closestPointOnRay);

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
    // Measure each JSON entry once. Braces and commas count toward the same
    // 30,000-character limit as JSON.stringify on the complete chunk.
    let chunkLength = 2;

    for (const [key, value] of entries) {
        const entryLength = JSON.stringify({ [key]: value }).length - 2;
        if (chunkLength > 2 && chunkLength + 1 + entryLength > NAME_DATABASE_MAX_CHARS) {
            chunks.push(currentChunk);
            currentChunk = {};
            chunkLength = 2;
        }
        currentChunk[key] = value;
        chunkLength += (chunkLength > 2 ? 1 : 0) + entryLength;
    }
    chunks.push(currentChunk);

    world.setDynamicProperty(NAME_DATABASE_COUNT_PROPERTY, chunks.length);

    for (let i = 0; i < chunks.length; i++) {
        world.setDynamicProperty(getNameDatabaseChunkKey(i + 1), JSON.stringify(chunks[i]));
    }

    // Remove old extra chunks if the database became smaller.
    for (let i = chunks.length + 1; i <= previousChunkCount; i++) {
        world.setDynamicProperty(getNameDatabaseChunkKey(i), undefined);
    }
}

function displayText(entity, snapshot, text) {
    if (snapshot.nameTag === text) return;
    entity.nameTag = text;
    snapshot.nameTag = text;
}

// Retain at most one valid parsed configuration per snapshot. Only exact
// string matches are reusable. Invalid data keeps its existing error path.
function parseDisplayConfig(snapshot, raw) {
    if (!snapshot.configCache) snapshot.configCache = {};

    const cache = snapshot.configCache;
    if (typeof raw === "string" && cache.configRaw === raw) return cache.config;

    const data = safeJsonParse(raw, null);
    if (typeof raw === "string" && Array.isArray(data)) {
        cache.configRaw = raw;
        cache.config = data;
    }

    return data;
}

function renderBlinkingScoreText(entity, snapshot, frame) {
    const stored = snapshot.storedData;
    const savedBlinkingData = stored ?? snapshot?.blinkingScoreTextData;

    const data = parseDisplayConfig(snapshot, savedBlinkingData);

    if (!Array.isArray(data)) {
        displayText(entity, snapshot, "§cBroken Blinking Text§r\n§7Missing blinking text data");

        return;
    }

    const firstText = String(data[0] ?? "");
    const secondText = String(data[1] ?? "");
    const swapTicks = Math.max(1, Math.floor(Number(data[2]) || 20));

    if (stored !== savedBlinkingData) {
        entity.setDynamicProperty("lilytext:blinkingScoreTextData", savedBlinkingData);
    }

    // Animation timing is independent of score sampling. Cache only the
    // rendered strings, not native scores, entities or objective handles.
    const bucket = Math.floor(floatingTextTick / BLINK_SCORE_REFRESH_TICKS);
    const cache = snapshot.configCache;
    if (cache.blinkRaw !== savedBlinkingData || cache.blinkBucket !== bucket) {
        cache.blinkPages = [renderScoreTextTemplate(firstText, frame), renderScoreTextTemplate(secondText, frame)];
        cache.blinkRaw = savedBlinkingData;
        cache.blinkBucket = bucket;
    }

    const page = Math.floor(floatingTextTick / swapTicks) % 2;
    displayText(entity, snapshot, cache.blinkPages[page]);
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

function getFloatingTextBackup(backupId, frame) {
    if (typeof backupId !== "string" || backupId.length === 0) return null;

    const backupKey = getFloatingTextBackupKey(backupId);
    const backup = safeJsonParse(world.getDynamicProperty(backupKey), null);
    if (backup && typeof backup === "object" && !Array.isArray(backup)) return backup;

    // Legacy fallback for worlds that have not migrated yet.
    if (frame && !frame.legacyBackups) frame.legacyBackups = loadLegacyFloatingTextBackups();

    const legacyBackups = frame?.legacyBackups ?? loadLegacyFloatingTextBackups();
    const legacyBackup = legacyBackups[backupId];

    if (legacyBackup && typeof legacyBackup === "object" && !Array.isArray(legacyBackup)) {
        if (!frame) return legacyBackup;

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

// Memory snapshots protect against /kill. Persistent records are written on
// create, edit, move and recovery. A rotating check also catches missing
// storage and changes made outside our UI. No global backup sweep.
const BACKUP_CHECK_TICKS = 200;
const loadedTexts = new Map();
const pendingEggs = new Map();
let nextCheckSlot = 0;

function trackText(entity, refresh = false) {
    const id = entity.id;
    let entry = loadedTexts.get(id);
    if (!entry) {
        entry = { id, entity, dirty: true, slot: nextCheckSlot };
        // Relatively prime to 200 so even a small batch spreads over the cycle.
        nextCheckSlot = (nextCheckSlot + 37) % BACKUP_CHECK_TICKS;
        loadedTexts.set(id, entry);
    } else {
        entry.entity = entity;
        if (refresh) entry.dirty = true;
    }

    return entry;
}

// UI and script-event edits can happen between two renders. Keep the death
// snapshot current immediately, including when a text was just teleported.
export function rememberSavedText(entity, backup) {
    const entry = trackText(entity, true);
    entry.forceBoardRender = true;
    floatingTextSnapshots.set(entity.id, { ...backup });
}

function queueEgg({ entity }) {
    try {
        if (entity.typeId === "minecraft:egg") pendingEggs.set(entity.id, entity);
    } catch {
        // A projectile can disappear before its spawn event is delivered.
    }
}

function subscribeToTextEvents() {
    const { entityLoad, entitySpawn, dataDrivenEntityTrigger } = world.afterEvents;
    if (!entityLoad || !entitySpawn || !dataDrivenEntityTrigger) return false;

    try {
        entityLoad.subscribe(queueEgg);
        entitySpawn.subscribe(queueEgg);
        dataDrivenEntityTrigger.subscribe(queueEgg, { entityTypes: ["minecraft:egg"] });

        return true;
    } catch (error) {
        console.warn(`[LilyText] Using dimension queries for discovery: ${error}`);

        return false;
    }
}

// Even if discovery subscriptions are unavailable, the periodic scan
// below finds existing texts without querying all dimensions every tick.
subscribeToTextEvents();

function releaseText(id, snapshot) {
    pendingEggs.delete(id);
    loadedTexts.delete(id);
    if (!snapshot) return;

    // Retain only plain data during the original death-event grace period.
    floatingTextSnapshots.set(id, snapshot);
    system.runTimeout(() => {
        if (floatingTextSnapshots.get(id) === snapshot) floatingTextSnapshots.delete(id);
    }, 200);
}

function scanDimension(dimension) {
    const dimensionId = getShortDimensionId(dimension);
    const entities = dimension.getEntities({ type: "minecraft:egg", families: ["floating_text"] });
    const seen = new Set();

    for (const entity of entities) {
        seen.add(entity.id);
        trackText(entity);
    }

    // Drop stale references even if the engine missed an unload notification.
    for (const [id, entry] of loadedTexts) {
        const snapshot = floatingTextSnapshots.get(id);
        if (seen.has(id) || (snapshot && snapshot.dimensionId !== dimensionId)) continue;

        if (!isFloatingTextEntity(entry.entity)) releaseText(id, snapshot);
        else entry.dirty = true;
    }
}

function discoverTexts() {
    // Defer family checks until the spawn event has applied component groups.
    for (const [id, entity] of pendingEggs) {
        if (isFloatingTextEntity(entity)) trackText(entity, true);
        else if (loadedTexts.has(id)) releaseText(id, floatingTextSnapshots.get(id));
    }
    pendingEggs.clear();

    if (floatingTextTick === 1) {
        for (const dimension of dimensions) scanDimension(dimension);

        return;
    }

    // Also use this bounded reconciliation cadence as the discovery fallback.
    const phase = floatingTextTick % 20;
    if (phase === 3) scanDimension(dimensions[0]);
    if (phase === 9) scanDimension(dimensions[1]);
    if (phase === 15) scanDimension(dimensions[2]);
}

function backupMatches(record, snapshot) {
    // Dynamic name tags are output. Score changes and blinking do not edit
    // the template, so they never need to trigger a persistent write.
    return (
        record &&
        record.backupId === snapshot.backupId &&
        record.type === snapshot.type &&
        record.dimensionId === snapshot.dimensionId &&
        record.location?.x === snapshot.location.x &&
        record.location.y === snapshot.location.y &&
        record.location.z === snapshot.location.z &&
        typeof record.nameTag === "string" &&
        (snapshot.type !== FLOATING_TEXT_TYPE_TEXT || record.nameTag === snapshot.nameTag) &&
        record.scoreboardData === snapshot.scoreboardData &&
        record.scoreTextData === snapshot.scoreTextData &&
        record.blinkingScoreTextData === snapshot.blinkingScoreTextData &&
        record.uiDeleted === false
    );
}

function readSnapshot(entity, previous, frame, verify) {
    // Removal handlers are read-only and never create IDs or write to storage.
    const uiDeleted = entity.hasTag(FLOATING_TEXT_UI_DELETE_TAG) || entity.getDynamicProperty("lilytext:uiDelete") === true;
    const backupId =
        frame && !uiDeleted ? getOrCreateFloatingTextBackupId(entity) : entity.getDynamicProperty(FLOATING_TEXT_BACKUP_ID_PROPERTY);
    const location = entity.location;
    const type = getFloatingTextType(entity);
    const board = entity.getDynamicProperty("lilytext:scoreboardData");
    const text = entity.getDynamicProperty("lilytext:scoreTextData");
    const blinking = entity.getDynamicProperty("lilytext:blinkingScoreTextData");
    const storedData = type === FLOATING_TEXT_TYPE_SCOREBOARD ? board : type === FLOATING_TEXT_TYPE_SCORE_TEXT ? text : blinking;
    const missing = type !== FLOATING_TEXT_TYPE_TEXT && typeof storedData !== "string";
    const check = verify || !previous || previous.backupId !== backupId || previous.type !== type;
    const record = check || missing ? getFloatingTextBackup(backupId, frame) : previous;
    const snapshot = {
        configCache: previous?.storedData === storedData ? previous?.configCache : undefined,
        storedData,
        backupId,
        type,
        dimensionId: getShortDimensionId(entity.dimension),
        location: { x: location.x, y: location.y, z: location.z },
        nameTag: entity.nameTag,
        scoreboardData: typeof board === "string" ? board : record?.scoreboardData,
        scoreTextData: typeof text === "string" ? text : record?.scoreTextData,
        blinkingScoreTextData: typeof blinking === "string" ? blinking : record?.blinkingScoreTextData,
        uiDeleted,
    };

    if (frame && check && !uiDeleted && !backupMatches(record, snapshot)) {
        try {
            saveFloatingTextSnapshotToWorld(snapshot);
        } catch (error) {
            console.warn(`[LilyText] Failed to save floating text backup: ${error}`);
        }
    }

    return snapshot;
}

// Same-objective boards share a phase, so the existing synchronous frame
// still shares their score reads and ranking. Different objectives spread
// across ticks instead of all refreshing on the same tick.
function leaderboardRefreshDue(snapshot) {
    const raw = snapshot.storedData ?? snapshot.scoreboardData;
    let schedule = snapshot.boardSchedule;
    if (!schedule || schedule.raw !== raw) {
        const data = parseDisplayConfig(snapshot, raw);
        const objectiveId = String(Array.isArray(data) ? (data[0] ?? "") : "");
        let hash = 0;

        for (let i = 0; i < objectiveId.length; i++) hash = (Math.imul(hash, 31) + objectiveId.charCodeAt(i)) >>> 0;
        schedule = { raw, phase: hash % LEADERBOARD_REFRESH_TICKS };
        snapshot.boardSchedule = schedule;
    }

    return floatingTextTick % LEADERBOARD_REFRESH_TICKS === schedule.phase;
}

function snapshotForTick(entry, frame) {
    const { entity, id } = entry;
    const previous = floatingTextSnapshots.get(id);
    const verify = entry.dirty || !previous || floatingTextTick % BACKUP_CHECK_TICKS === entry.slot;

    if (!verify) {
        // Commands may teleport an egg without going through our editor. Keep
        // the cheap live death snapshot current even if entityDie supplies
        // only an ID. These reads do not touch the persistent backup.
        const position = entity.location;
        const last = previous.location;
        if (position.x !== last.x || position.y !== last.y || position.z !== last.z) {
            previous.location = { x: position.x, y: position.y, z: position.z };
            previous.dimensionId = getShortDimensionId(entity.dimension);
        }
        if (previous.type === FLOATING_TEXT_TYPE_TEXT) {
            previous.nameTag = entity.nameTag;

            return null;
        }

        const isBoard = previous.type === FLOATING_TEXT_TYPE_SCOREBOARD;
        const boardDue = isBoard && (entry.forceBoardRender || leaderboardRefreshDue(previous));
        const scoreTextDue = floatingTextTick % SCORE_TEXT_REFRESH_TICKS === 0;
        // Look for external template edits at the original one-second cadence,
        // even when a leaderboard isn't scheduled for a full score refresh.
        if (previous.type !== FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT && !scoreTextDue && !boardDue) return null;

        const key =
            previous.type === FLOATING_TEXT_TYPE_SCOREBOARD
                ? "lilytext:scoreboardData"
                : previous.type === FLOATING_TEXT_TYPE_SCORE_TEXT
                  ? "lilytext:scoreTextData"
                  : "lilytext:blinkingScoreTextData";
        const raw = entity.getDynamicProperty(key);
        if (typeof raw === "string" && raw === previous.storedData) {
            if (isBoard && !boardDue) return null;
            previous.nameTag = entity.nameTag;

            return previous;
        }
    }

    const snapshot = readSnapshot(entity, previous, frame, verify);
    if (snapshot.type === FLOATING_TEXT_TYPE_SCOREBOARD) {
        // Explicit UI/script edits, external config edits and missing config
        // recovery should not wait for the next scheduled leaderboard refresh.
        if (
            previous &&
            (previous.type !== snapshot.type ||
                previous.storedData !== snapshot.storedData ||
                (typeof snapshot.storedData !== "string" && typeof snapshot.scoreboardData === "string"))
        ) {
            entry.forceBoardRender = true;
        }
    }
    // A real discovery/refresh event may follow an edit or a reload. Discard
    // rendered pages immediately, but retain them through routine backup checks.
    if (entry.dirty && snapshot.configCache) snapshot.configCache.blinkBucket = undefined;
    floatingTextSnapshots.set(id, snapshot);
    entry.dirty = false;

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

        if (snapshot.scoreTextData !== undefined) {
            entity.setDynamicProperty("lilytext:scoreTextData", snapshot.scoreTextData);
        }

        if (snapshot.blinkingScoreTextData !== undefined) {
            entity.setDynamicProperty("lilytext:blinkingScoreTextData", snapshot.blinkingScoreTextData);
        }

        rememberSavedText(entity, snapshot);
        saveFloatingTextSnapshotToWorld(snapshot);
    } catch (error) {
        console.warn(`[LilyText] Failed to respawn floating text: ${error}`);
    }
}

// Keep a last-second memory snapshot.
// Important: do not create new dynamic properties here because this is a before event.
world.beforeEvents.entityRemove.subscribe(({ removedEntity }) => {
    if (!isFloatingTextEntity(removedEntity)) return;

    const id = removedEntity.id;
    let snapshot = floatingTextSnapshots.get(id);
    try {
        snapshot = readSnapshot(removedEntity, snapshot, undefined, true);
    } catch {
        // Already invalid during unload. The last live snapshot is still safe.
    } finally {
        releaseText(id, snapshot);
    }
});

// Unloading alone never respawns a text. Some hosts deliver death before
// removal, and the entity may already be invalid when the callback runs.
world.afterEvents.entityDie.subscribe(({ deadEntity }) => {
    let id;
    try {
        id = deadEntity.id;
    } catch {
        return;
    }

    let snapshot = floatingTextSnapshots.get(id);
    if (!snapshot && !pendingEggs.has(id) && !loadedTexts.has(id)) return;
    if (!snapshot?.uiDeleted && isFloatingTextEntity(deadEntity)) {
        try {
            snapshot = readSnapshot(deadEntity, snapshot, undefined, true);
        } catch {
            // Use the last safe snapshot if the dying entity became invalid.
        }
    }

    pendingEggs.delete(id);
    loadedTexts.delete(id);
    floatingTextSnapshots.delete(id);
    if (!snapshot || snapshot.uiDeleted) return;

    system.run(() => respawnFloatingText(snapshot));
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

function formatParticipantName(participant, displayName = participant.displayName) {
    if (displayName !== "commands.scoreboard.players.offlinePlayerName") return displayName;

    const playerId = participant.id?.toString?.() ?? "unknown";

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

function getOnlineNames(frame) {
    if (!frame.online) frame.online = new Set(world.getPlayers().map((player) => player.name));

    return frame.online;
}

function getScoreRows(objective, frame, onlineOnly = false) {
    const id = objective.id;
    if (!frame.rows) frame.rows = new Map();

    let group = frame.rows.get(id);
    if (!group) {
        const rows = [];
        const scores = objective.getScores();

        for (let i = 0; i < scores.length; i++) {
            const info = scores[i];
            const participant = info.participant;
            const displayName = participant.displayName;
            if (String(displayName ?? "").startsWith("#")) continue;
            rows.push({ participant, displayName, info });
        }
        group = { rows };
        frame.rows.set(id, group);
    }

    const slot = onlineOnly ? "online" : "all";
    if (!group[slot]) {
        const online = onlineOnly ? getOnlineNames(frame) : null;
        const selected = online
            ? group.rows.filter((row) => online.has(formatParticipantName(row.participant, row.displayName)))
            : group.rows;

        // Only cross the native score getter once for each included entry.
        // Overlapping boards share numeric values, never last tick's scores.
        for (const row of selected) {
            if (row.info) {
                row.score = row.info.score;
                row.info = undefined;
            }
        }
        group[slot] = selected;
    }

    return group[slot];
}

function getCleanObjectiveScores(objective, frame) {
    try {
        return getScoreRows(objective, frame);
    } catch {
        return [];
    }
}

// Small leaderboards only need the first few entries. Insert after equal scores
// to match the stable full sort, even on ties at the last displayed position.
function leadingRows(rows, descending, limit) {
    const best = [];

    for (const row of rows) {
        if (best.length === limit) {
            const last = best[limit - 1].score;
            if (descending ? row.score <= last : row.score >= last) continue;
        }

        let low = 0;
        let high = best.length;

        while (low < high) {
            const middle = (low + high) >>> 1;
            const score = best[middle].score;
            if (descending ? row.score > score : row.score < score) high = middle;
            else low = middle + 1;
        }
        if (best.length === limit) best.pop();
        best.splice(low, 0, row);
    }

    return best;
}

function rankedRows(rows, frame, descending, limit = rows.length) {
    const slot = descending ? "descending" : "ascending";
    if (!frame[slot]) frame[slot] = new Map();

    const rankings = frame[slot];
    const cached = rankings.get(rows);
    const small = Number.isInteger(limit) && limit > 0 && limit <= 32 && rows.length >= 4 * limit;
    if (cached && (cached.length === rows.length || (small && cached.length >= limit))) return cached;

    // If another display requests a longer prefix, sort once for all remaining displays.
    const ranked = small && !cached ? leadingRows(rows, descending, limit) : getSortedScores(rows, descending ? "best" : "worst");
    rankings.set(rows, ranked);

    return ranked;
}

function isRealPlayerParticipant(participant, onlinePlayerNames, participantName) {
    const typeText = getParticipantTypeText(participant);

    if (typeText.includes("fake")) return false;
    if (typeText.includes("player")) return true;

    const participantId = participant.id?.toString?.();

    if (onlinePlayerNames.has(participantName)) return true;
    if (participantId && nameDataBase.has(participantId)) return true;

    return false;
}

function filterScoresByTargetType(scores, targetType, onlinePlayerNames) {
    return scores.filter(({ participant, displayName }) => {
        const participantName = formatParticipantName(participant, displayName);
        const isRealPlayer = isRealPlayerParticipant(participant, onlinePlayerNames, participantName);
        const isOnlinePlayer = isRealPlayer && onlinePlayerNames.has(participantName);
        const isOfflinePlayer = isRealPlayer && !onlinePlayerNames.has(participantName);
        const isFakePlayer = !isRealPlayer;

        switch (targetType) {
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
    const ascending = direction === "worst" || direction === "bottom";

    return scores.slice().sort(ascending ? (a, b) => a.score - b.score : (a, b) => b.score - a.score);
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

function getSpecialScoreTextValue(selector, objective, frame) {
    // Literal [name:objective] references need only getScore(name).
    function scoresFor(targetType) {
        const scores = getCleanObjectiveScores(objective, frame);

        if (targetType === "player") return scores;
        if (!frame.filters) frame.filters = new Map();
        if (!frame.filters.has(scores)) frame.filters.set(scores, new Map());

        const filters = frame.filters.get(scores);
        if (!filters.has(targetType)) filters.set(targetType, filterScoresByTargetType(scores, targetType, getOnlineNames(frame)));

        return filters.get(targetType);
    }

    // best.player / worst.player / best.player.name / worst.player.name
    const bestWorstMatch = selector.match(/^(best|worst)\.(player|realplayer|fakeplayer|onlineplayer|offlineplayer)(\.name)?$/);

    if (bestWorstMatch) {
        const mode = bestWorstMatch[1];
        const targetType = bestWorstMatch[2];
        const wantsName = bestWorstMatch[3] === ".name";

        const scores = scoresFor(targetType);

        if (scores.length === 0) {
            return {
                matched: true,
                value: wantsName ? "None" : "0",
            };
        }

        // Strict comparisons preserve the first participant in a tie.
        let selected = scores[0];

        for (let i = 1; i < scores.length; i++) {
            const next = scores[i];
            if (mode === "best" ? next.score > selected.score : next.score < selected.score) selected = next;
        }

        return {
            matched: true,
            value: wantsName ? getParticipantRealName(selected.participant) : formatScoreForObjective(selected.score, objective.id),
        };
    }

    // list.player / list.realplayer / list.fakeplayer / list.onlineplayer / list.offlineplayer
    const listMatch = selector.match(/^list\.(player|realplayer|fakeplayer|onlineplayer|offlineplayer)$/);

    if (listMatch) {
        const targetType = listMatch[1];

        const scores = rankedRows(scoresFor(targetType), frame, true);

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

        const scores = scoresFor(targetType);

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
                    scores.reduce((total, row) => total + row.score, 0),
                    objective.id,
                ),
            };
        }

        if (statType === "average") {
            const sum = scores.reduce((total, row) => total + row.score, 0);

            return {
                matched: true,
                value: formatScoreForObjective(sum / scores.length, objective.id),
            };
        }

        if (statType === "median") {
            return {
                matched: true,
                value: formatScoreForObjective(getScoreMedian(scores), objective.id),
            };
        }

        if (statType === "range") {
            let bestScore = scores[0].score;
            let worstScore = bestScore;

            for (const { score } of scores) {
                if (score > bestScore) bestScore = score;
                if (score < worstScore) worstScore = score;
            }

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

        const scores = rankedRows(scoresFor(targetType), frame, direction === "top", amount).slice(0, amount);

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

function getFrameObjective(id, frame) {
    if (!frame.objectives) frame.objectives = new Map();
    if (!frame.objectives.has(id)) frame.objectives.set(id, worldScoreboards.getObjective(id));

    return frame.objectives.get(id);
}

function getScoreTextValue(playerNameOrSelector, objectiveId, frame) {
    const objective = getFrameObjective(objectiveId, frame);

    if (!objective) {
        return `§c[missing objective: ${objectiveId}]§r`;
    }

    const specialValue = getSpecialScoreTextValue(playerNameOrSelector, objective, frame);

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

function getActiveFormattingCodes(text) {
    const activeCodes = [];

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

function renderScoreTextTemplate(template, frame) {
    return template.replace(/\[([^:\]\[]+):([^\]\[]+)\]/g, (match, playerName, objectiveId, offset, fullText) => {
        playerName = playerName.trim();
        objectiveId = objectiveId.trim();

        if (playerName === "" || objectiveId === "") return match;

        // Cache the raw value, since identical placeholders can have different colors.
        if (!frame.values) frame.values = new Map();
        if (!frame.values.has(objectiveId)) frame.values.set(objectiveId, new Map());

        const values = frame.values.get(objectiveId);
        if (!values.has(playerName)) values.set(playerName, getScoreTextValue(playerName, objectiveId, frame));

        const value = values.get(playerName);
        if (!String(value).includes("\n")) return value;

        return applyFormattingAfterNewlines(value, getActiveFormattingCodes(fullText.slice(0, offset)));
    });
}

function renderFloatingText(entity, snapshot, frame, forceBoardRender) {
    const floatingTextType = snapshot.type;

    if (floatingTextType === FLOATING_TEXT_TYPE_SCORE_TEXT) {
        if (floatingTextTick % SCORE_TEXT_REFRESH_TICKS !== 0) return;

        const stored = snapshot.storedData;
        const template = stored ?? snapshot.scoreTextData;

        if (typeof template !== "string") {
            displayText(entity, snapshot, "§cBroken Score Text§r\n§7Missing template data");

            return;
        }

        if (stored !== template) {
            entity.setDynamicProperty("lilytext:scoreTextData", template);
        }

        displayText(entity, snapshot, renderScoreTextTemplate(template, frame));

        return;
    }

    if (floatingTextType === FLOATING_TEXT_TYPE_BLINKING_SCORE_TEXT) {
        renderBlinkingScoreText(entity, snapshot, frame);

        return;
    }

    if (floatingTextType !== FLOATING_TEXT_TYPE_SCOREBOARD) return;
    if (!forceBoardRender && !leaderboardRefreshDue(snapshot)) return;

    const stored = snapshot.storedData;
    const savedScoreboardData = stored ?? snapshot.scoreboardData;

    const data = parseDisplayConfig(snapshot, savedScoreboardData);

    if (!Array.isArray(data)) {
        displayText(entity, snapshot, "§cBroken Floating Scoreboard§r\n§7Missing scoreboard data");

        return;
    }

    if (stored !== savedScoreboardData) {
        entity.setDynamicProperty("lilytext:scoreboardData", savedScoreboardData);
    }

    if (!frame.boards) frame.boards = new Map();
    if (frame.boards.has(savedScoreboardData)) {
        displayText(entity, snapshot, frame.boards.get(savedScoreboardData));

        return;
    }

    const scoreboardObjective = getFrameObjective(data[0], frame);

    if (!scoreboardObjective) {
        displayText(entity, snapshot, `§cMissing Objective§r\n§7${data[0] ?? "Unknown Objective"}`);

        return;
    }

    const maxPlayers = Number(data[6]) || 8;
    const scoreboardScores = rankedRows(getScoreRows(scoreboardObjective, frame, Boolean(data[7])), frame, Boolean(data[1]), maxPlayers);
    const objectiveId = scoreboardObjective.id;
    const enumeratePlayers = data[2];
    const enumerationColor = data[3] ?? "";
    const playerNameColor = data[4] ?? "";
    const scoreColor = data[5] ?? "";
    const showPlayerScore = data[9] !== false;

    const enumerationBold = data[10] === true;
    const playerNameBold = data[11] === true;
    const scoreBold = data[12] === true;

    const customTitle = typeof data[8] === "string" && data[8].trim() !== "" ? data[8] : scoreboardObjective.displayName;

    const text =
        customTitle +
        "§r\n" +
        scoreboardScores
            .slice(0, maxPlayers)
            .map(({ participant, score, displayName }, i) => {
                const numberStyle = enumerationColor + (enumerationBold ? "§l" : "");
                const playerStyle = playerNameColor + (playerNameBold ? "§l" : "");
                const scoreStyle = scoreColor + (scoreBold ? "§l" : "");

                const numberText = enumeratePlayers ? `${numberStyle}${i + 1}. §r` : "";
                const playerText = `${playerStyle}${formatParticipantName(participant, displayName)}§r`;
                const scoreText = showPlayerScore ? ` ${scoreStyle}${formatScoreForObjective(score, objectiveId)}§r` : "";

                return `${numberText}${playerText}${scoreText}`;
            })
            .join("\n");
    frame.boards.set(savedScoreboardData, text);
    displayText(entity, snapshot, text);
}

system.runInterval(() => {
    floatingTextTick++;
    discoverTexts();
    if (!loadedTexts.size) return;

    // Score data is scoped to one synchronous render across dimensions.
    const frame = {};

    for (const entry of loadedTexts.values()) {
        try {
            const snapshot = snapshotForTick(entry, frame);
            if (!snapshot || snapshot.uiDeleted) continue;
            renderFloatingText(entry.entity, snapshot, frame, entry.forceBoardRender);
            entry.forceBoardRender = false;
            entry.failed = false;
        } catch (error) {
            if (!isFloatingTextEntity(entry.entity)) {
                releaseText(entry.id, floatingTextSnapshots.get(entry.id));
                continue;
            }

            // An error in one board must not block other players' displays.
            if (!entry.failed) console.warn(`[LilyText] Failed to update floating text: ${error}`);
            entry.failed = true;
        }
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

        const backup = {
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
        };
        rememberSavedText(entity, backup);
        saveFloatingTextSnapshotToWorld(backup);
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
