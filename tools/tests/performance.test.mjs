import { registerHooks } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

// Node resolves Bedrock imports only inside this test process.
test("Boards share work within a tick and see live edits on their next refresh", async (t) => {
    const callbacks = {};
    const properties = new Map();
    const dimensions = new Map();
    const event = (name) => ({
        subscribe(fn) {
            callbacks[name] = fn;
        },
    });
    let tick;
    let queries = 0;
    let backupReads = 0;
    const delayed = [];
    const system = {
        runTimeout(fn, delay) {
            assert.equal(delay, 200);
            delayed.push(fn);
        },
        afterEvents: { scriptEventReceive: event("scriptEventReceive") },
        runInterval(fn, interval) {
            assert.equal(interval, 1);
            tick = fn;
        },
    };
    let lists = 0;
    let lookups = 0;
    let reads = 0;
    let direct = 0;
    let writes = 0;
    let now = 0;
    const listTicks = [];
    let leadingScore = 40;
    const objective = {
        id: "coins",
        displayName: "Coins",
        getScores() {
            lists++;
            listTicks.push({ id: "coins", tick: now });

            return Array.from({ length: 41 }, (_, id) => ({
                participant: { id, displayName: id === 40 ? "#hidden" : "Player" + id },
                get score() {
                    reads++;

                    return id === 40 ? 1000 : id === 0 ? leadingScore : 40 - id;
                },
            }));
        },
        getScore(name) {
            assert.equal(name, "Player0");
            direct++;

            return leadingScore;
        },
    };
    const gems = {
        id: "gems",
        displayName: "Gems",
        getScores() {
            listTicks.push({ id: "gems", tick: now });

            return [{ score: 1, participant: { id: 1, displayName: "Lily" } }];
        },
    };
    const backupWrites = [];
    const world = {
        scoreboard: {
            getParticipants: () => [],
            getObjective: (id) => {
                lookups++;

                return id === "coins" ? objective : id === "gems" ? gems : undefined;
            },
        },
        getDimension(name) {
            if (!dimensions.has(name)) dimensions.set(name, { id: "minecraft:" + name, getEntities: () => [] });

            return dimensions.get(name);
        },
        getDynamicProperty(key) {
            if (key.startsWith("lilytext:floatingTextBackup:")) backupReads++;

            return properties.get(key);
        },
        setDynamicProperty(key, value) {
            if (key.startsWith("lilytext:floatingTextBackup:")) backupWrites.push(key);
            properties.set(key, value);
        },
        beforeEvents: { entityRemove: event("entityRemove"), playerLeave: event("playerLeave") },
        afterEvents: {
            entitySpawn: event("entitySpawn"),
            entityLoad: event("entityLoad"),
            dataDrivenEntityTrigger: event("trigger"),
            entityDie: event("entityDie"),
            itemUse: event("itemUse"),
            playerSpawn: event("playerSpawn"),
        },
    };
    globalThis.bedrockFixture = { system, world };
    const hooks = registerHooks({
        resolve(id, context, next) {
            if (id === "@minecraft/server")
                return { shortCircuit: true, url: "data:text/javascript,export const {world,system}=globalThis.bedrockFixture" };
            if (id === "@minecraft/server-ui")
                return { shortCircuit: true, url: "data:text/javascript,export class ActionFormData{} export class ModalFormData{}" };
            if (id === "./ui" || id === "./index") return next(id + ".js", context);

            return next(id, context);
        },
    });
    t.after(() => {
        hooks.deregister();
        delete globalThis.bedrockFixture;
    });
    await import("../../addon/bp/scripts/index.js");
    for (const name of ["itemUse", "playerSpawn", "playerLeave", "scriptEventReceive", "entityRemove", "entityDie"])
        assert.equal(typeof callbacks[name], "function", name);
    const overworld = dimensions.get("overworld");
    const nether = dimensions.get("nether");
    function makeText(id, dimension, type, key, config) {
        const props = new Map([
            ["lilytext:backupId", id],
            [key, JSON.stringify(config)],
        ]);
        let tag = "Loading";

        return {
            id,
            dimension,
            typeId: "minecraft:egg",
            location: { x: 1, y: 2, z: 3 },
            get nameTag() {
                return tag;
            },
            set nameTag(value) {
                writes++;
                tag = value;
            },
            getDynamicProperty: (key) => props.get(key),
            setDynamicProperty: (key, value) => props.set(key, value),
            matches: () => true,
            getProperty: () => type,
            hasTag: () => false,
        };
    }
    const boards = Array.from({ length: 8 }, (_, i) =>
        makeText("board" + i, i < 4 ? overworld : nether, 1, "lilytext:scoreboardData", ["coins", i % 2 === 0, true, "", "", "", 2]),
    );
    overworld.getEntities = () => {
        queries++;

        return boards.slice(0, 4);
    };
    nether.getEntities = () => boards.slice(4);
    const advance = (ticks) => {
        for (let i = 0; i < ticks; i++) {
            now++;
            tick();
        }
    };
    const plain = (item) => item.nameTag.replace(/§./g, "");
    advance(29);
    assert.equal(lists, 0);
    advance(1);
    assert.deepEqual({ lists, lookups, reads, writes }, { lists: 1, lookups: 1, reads: 40, writes: 8 });
    assert.equal(plain(boards[0]), "Coins\n1. Player0 40\n2. Player1 39");
    assert.equal(plain(boards[1]), "Coins\n1. Player39 1\n2. Player38 2");
    advance(59);
    assert.equal(lists, 1);
    advance(1);
    assert.deepEqual({ lists, lookups, reads, writes }, { lists: 2, lookups: 2, reads: 80, writes: 8 });
    leadingScore = 39;
    boards[1].nameTag = "external edit";
    advance(60);
    assert.equal(plain(boards[0]), "Coins\n1. Player0 39\n2. Player1 39");
    assert.equal(plain(boards[1]), "Coins\n1. Player39 1\n2. Player38 2");
    assert.equal(writes, 14);

    const blink = makeText("blink", nether, 3, "lilytext:blinkingScoreTextData", [
        "A [Player0:coins]",
        "B [Player0:coins] [Player0:coins]",
        1,
    ]);
    nether.getEntities = () => [...boards.slice(4), blink];
    callbacks.entitySpawn({ entity: blink });
    advance(1);
    assert.equal(blink.nameTag, "B 39 39");
    assert.equal(direct, 1);
    leadingScore = 91;
    callbacks.entitySpawn({ entity: blink });
    advance(1);
    assert.equal(blink.nameTag, "A 91");
    assert.equal(direct, 2);
    assert.equal(lists, 3);
    assert.equal(properties.has("lilytext:floatingTextBackup:board4"), true);
    // Both pages use the same rendered score until the next sampling bucket;
    // the one-tick animation continues even when the underlying score changes.
    leadingScore = 77;
    advance(1);
    assert.equal(blink.nameTag, "B 91 91");
    assert.equal(direct, 2);
    advance(6);
    assert.equal(blink.nameTag, "B 91 91");
    assert.equal(direct, 2);
    advance(1);
    assert.equal(blink.nameTag, "A 77");
    assert.equal(direct, 3);
    leadingScore = 91;
    advance(40);
    const backup = JSON.parse(properties.get("lilytext:floatingTextBackup:board4"));
    assert.equal(backup.dimensionId, "nether");
    // What is saved is the original display configuration. Live scores
    // and blinking must not dirty storage every time they change.
    assert.equal(backup.nameTag, "Loading");
    assert.equal(backup.scoreboardData, boards[4].getDynamicProperty("lilytext:scoreboardData"));
    assert.equal("configCache" in backup, false);
    assert.equal("backupCache" in backup, false);
    assert.equal("storedData" in backup, false);
    boards[4].setDynamicProperty("lilytext:scoreboardData", undefined);
    advance(20);
    assert.equal(boards[4].getDynamicProperty("lilytext:scoreboardData"), backup.scoreboardData);

    // Unchanged storage needs no writes. Missing, damaged and moved records
    // are checked in separate slots within a single rotation.
    assert.equal(backupWrites.length, 9);
    backupWrites.length = 0;
    advance(180);
    assert.deepEqual(backupWrites, []);
    const prefix = "lilytext:floatingTextBackup:";
    properties.delete(prefix + "board0");
    properties.set(prefix + "board1", "{broken");
    boards[2].location.y = 25;
    backupReads = 0;
    queries = 0;
    for (let i = 0; i < 200; i++) {
        const count = backupWrites.length;
        advance(1);
        assert.ok(backupWrites.length - count <= 1);
    }
    assert.equal(queries, 10);
    assert.equal(backupReads, 9);
    assert.deepEqual(backupWrites.sort(), [prefix + "board0", prefix + "board1", prefix + "board2"]);
    assert.equal(JSON.parse(properties.get(prefix + "board2")).location.y, 25);
    for (const i of [0, 1]) assert.equal(JSON.parse(properties.get(prefix + "board" + i)).nameTag, boards[i].nameTag);

    // Check a short cached ranking followed by a longer one, then the full list.
    boards[2].setDynamicProperty("lilytext:scoreboardData", JSON.stringify(["coins", true, true, "", "", "", 6]));
    boards[6].setDynamicProperty("lilytext:scoreboardData", JSON.stringify(["coins", true, true, "", "", "", 40]));
    advance(20);
    assert.equal(plain(boards[2]).split("\n").at(-1), "6. Player5 35");
    assert.equal(plain(boards[6]).split("\n").at(-1), "40. Player39 1");

    // Another objective refreshes in a different phase, while identical
    // objective boards continue to share a single score retrieval.
    const extra = makeText("gems", nether, 1, "lilytext:scoreboardData", ["gems", true, true, "", "", "", 2]);
    nether.getEntities = () => [...boards.slice(4), blink, extra];
    callbacks.entitySpawn({ entity: extra });
    advance(60);
    listTicks.length = 0;
    advance(60);
    assert.equal(listTicks.filter(({ id }) => id === "coins").length, 1);
    assert.equal(listTicks.filter(({ id }) => id === "gems").length, 1);
    assert.notEqual(listTicks[0].tick, listTicks[1].tick);
    assert.equal(plain(extra), "Gems\n1. Lily 1");

    // A pending unload timeout must leave a reloaded entity's death recovery intact.
    callbacks.entityRemove({ removedEntity: boards[0] });
    callbacks.entityLoad({ entity: boards[0] });
    advance(200);
    delayed.shift()();
    let recoveries = 0;
    system.run = () => {
        recoveries++;
    };
    callbacks.entityDie({ deadEntity: { id: boards[0].id } });
    assert.equal(recoveries, 1);
});
