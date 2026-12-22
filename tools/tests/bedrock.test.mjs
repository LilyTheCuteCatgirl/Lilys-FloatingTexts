import { registerHooks } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

// Node resolves Bedrock imports only inside this test process.
test("Original scripts register events, hide # entries and refresh a leaderboard", async (t) => {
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
    const system = {
        afterEvents: { scriptEventReceive: event("scriptEventReceive") },
        runInterval(fn, interval) {
            assert.equal(interval, 1);
            tick = fn;
        },
    };
    let score = 17;
    const objective = {
        id: "coins",
        displayName: "Coins",
        getScores: () => [
            { score: 999, participant: { id: 1, displayName: "#hidden" } },
            { score, participant: { id: 2, displayName: "Lily" } },
            { score: 25, participant: { id: 3, displayName: "Alex" } },
        ],
    };
    const world = {
        scoreboard: { getParticipants: () => [], getObjective: (id) => (id === "coins" ? objective : undefined) },
        getDimension(name) {
            if (!dimensions.has(name))
                dimensions.set(name, {
                    id: "minecraft:" + name,
                    getEntities: () => {
                        queries++;

                        return [];
                    },
                });

            return dimensions.get(name);
        },
        getDynamicProperty: (key) => properties.get(key),
        setDynamicProperty: (key, value) => properties.set(key, value),
        beforeEvents: { entityRemove: event("entityRemove"), playerLeave: event("playerLeave") },
        afterEvents: { entityDie: event("entityDie"), itemUse: event("itemUse"), playerSpawn: event("playerSpawn") },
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
    const dimension = dimensions.get("overworld");
    const data = new Map([
        ["lilytext:backupId", "fixture"],
        ["lilytext:scoreboardData", JSON.stringify(["coins", true, true])],
    ]);
    const board = {
        id: "example",
        typeId: "minecraft:egg",
        dimension,
        location: { x: 1, y: 2, z: 3 },
        nameTag: "Loading",
        getDynamicProperty: (key) => data.get(key),
        setDynamicProperty: (key, value) => data.set(key, value),
        matches: () => true,
        getProperty: () => 1,
        hasTag: () => false,
    };
    dimension.getEntities = () => {
        queries++;

        return [board];
    };
    for (let i = 0; i < 29; i++) tick();
    assert.equal(board.nameTag, "Loading");
    tick();
    const plain = () => board.nameTag.replace(/§./g, "");
    assert.equal(plain(), "Coins\n1. Alex 25\n2. Lily 17");
    score = 42;
    for (let i = 0; i < 60; i++) tick();
    assert.equal(plain(), "Coins\n1. Lily 42\n2. Alex 25");
    // This fixture does not provide discovery events. Even in fallback mode
    // scans are bounded to startup plus three per 20-tick cycle.
    assert.equal(queries, 17);
});
