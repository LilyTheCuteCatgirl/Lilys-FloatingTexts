import { registerHooks } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

const prefix = "lilytext:floatingTextBackup:";
const idKey = "lilytext:backupId";
const templateKey = "lilytext:scoreTextData";
const blinkKey = "lilytext:blinkingScoreTextData";

test("Bedrock entity lifecycle, persistent configuration and death recovery", async (t) => {
    const callbacks = {};
    const event = (name) => ({
        subscribe(fn) {
            callbacks[name] = fn;
        },
    });
    const entities = new Set();
    const props = new Map();
    const tasks = [];
    let now = 0;
    let serial = 0;
    let scans = 0;
    let writes = 0;
    let readOnly = false;
    let illegalWrites = 0;

    function later(fn, delay = 1) {
        tasks.push({ fn, due: now + delay });
    }
    function step(n = 1) {
        for (let i = 0; i < n; i++) {
            now++;
            for (const task of tasks.filter((job) => job.due === now)) {
                tasks.splice(tasks.indexOf(task), 1);
                task.fn();
            }
            callbacks.tick();
        }
    }

    function egg(dimension, type = 0, emit = true) {
        const tags = new Set();
        const data = new Map();
        const entity = {
            id: "egg" + ++serial,
            typeId: "minecraft:egg",
            type,
            dimension,
            location: { x: 1, y: 2, z: 3 },
            nameTag: "Welcome",
            data,
            reads: 0,
            matches() {
                return entities.has(this) && this.type >= 0;
            },
            hasTag: (tag) => tags.has(tag),
            addTag: (tag) => tags.add(tag),
            getProperty() {
                return this.type;
            },
            getDynamicProperty(key) {
                this.reads++;

                return data.get(key);
            },
            setDynamicProperty(key, value) {
                if (readOnly) illegalWrites++;
                data.set(key, value);
            },
            teleport(location, options) {
                if (!entities.has(this)) throw Error("unloaded");
                this.dimension = options?.dimension ?? this.dimension;
                this.location = { ...location };
            },
            remove() {
                readOnly = true;
                try {
                    callbacks.remove({ removedEntity: this });
                } finally {
                    readOnly = false;
                }
                entities.delete(this);
            },
        };
        entities.add(entity);
        if (emit) callbacks.spawn({ entity });

        return entity;
    }

    const dimensions = new Map();
    const world = {
        scoreboard: { getParticipants: () => [] },
        getDimension(id) {
            if (!dimensions.has(id)) {
                dimensions.set(id, {
                    id: "minecraft:" + id,
                    getEntities(query) {
                        scans++;

                        return [...entities].filter(
                            (e) => e.dimension === this && e.matches() && (query.tags ?? []).every((tag) => e.hasTag(tag)),
                        );
                    },
                    spawnEntity(event, location) {
                        const type = ["text", "scoreboard", "score_text", "blinking_score_text"].indexOf(
                            event.split(":").at(-1).slice(0, -1),
                        );
                        assert.notEqual(type, -1);
                        const entity = egg(this, type);
                        entity.location = { ...location };

                        return entity;
                    },
                });
            }

            return dimensions.get(id);
        },
        getDynamicProperty: (key) => props.get(key),
        setDynamicProperty(key, value) {
            if (readOnly) illegalWrites++;
            if (key.startsWith(prefix)) writes++;
            if (value === undefined) props.delete(key);
            else props.set(key, value);
        },
        beforeEvents: { entityRemove: event("remove"), playerLeave: event("leave") },
        afterEvents: {
            entitySpawn: event("spawn"),
            entityLoad: event("load"),
            dataDrivenEntityTrigger: event("trigger"),
            entityDie: event("die"),
            itemUse: event("item"),
            playerSpawn: event("join"),
        },
    };
    const system = {
        run: later,
        runTimeout: later,
        runInterval(fn, delay) {
            assert.equal(delay, 1);
            callbacks.tick = fn;
        },
        afterEvents: { scriptEventReceive: event("script") },
    };
    const responses = [];
    class Form {
        title() {
            return this;
        }
        body() {
            return this;
        }
        textField() {
            return this;
        }
        toggle() {
            return this;
        }
        button() {
            return this;
        }
        show() {
            return Promise.resolve(responses.shift());
        }
    }
    globalThis.fixture = { world, system, Form };
    const hooks = registerHooks({
        resolve(id, context, next) {
            if (id === "@minecraft/server")
                return { shortCircuit: true, url: "data:text/javascript,export const {world,system}=globalThis.fixture" };
            if (id === "@minecraft/server-ui")
                return {
                    shortCircuit: true,
                    url: "data:text/javascript,export const ActionFormData=globalThis.fixture.Form,ModalFormData=globalThis.fixture.Form",
                };
            if (id === "./ui" || id === "./index") return next(id + ".js", context);

            return next(id, context);
        },
    });
    t.after(() => {
        hooks.deregister();
        delete globalThis.fixture;
    });
    const overworld = world.getDimension("overworld");
    const initial = egg(overworld, 0, false);
    initial.data.set(idKey, "welcome");
    await import("../../addon/bp/scripts/index.js");
    const ui = await import("../../addon/bp/scripts/ui.js");
    const keyOf = (e) => prefix + e.data.get(idKey);
    const saved = (e) => JSON.parse(props.get(keyOf(e)));

    await t.test("Startup discovers old texts, then leaves idle storage alone", () => {
        step();
        assert.equal(scans, 3);
        assert.equal(saved(initial).nameTag, "Welcome");
        const reads = initial.reads;
        step(198);
        assert.equal(initial.reads, reads);
        assert.equal(writes, 1);
        step();
        assert.equal(scans, 33);
        assert.equal(writes, 1);
    });

    await t.test("Eggs are ignored until converted, and missed spawn events self-heal", () => {
        const ordinary = egg(overworld, -1);
        step();
        assert.equal(ordinary.reads, 0);
        assert.equal(ordinary.data.size, 0);
        ordinary.type = 3;
        ordinary.data.set(blinkKey, JSON.stringify(["A", "B", 1]));
        callbacks.trigger({ entity: ordinary });
        step();
        assert.equal(ordinary.nameTag, "A");
        const hidden = egg(world.getDimension("the_end"), 0, false);
        step();
        assert.equal(ordinary.nameTag, "B");
        step(20);
        assert.equal(saved(hidden).dimensionId, "the_end");
        const count = writes;
        step(400);
        assert.equal(writes, count);
        ordinary.data.delete(blinkKey);
        step();
        assert.equal(ordinary.data.get(blinkKey), JSON.stringify(["A", "B", 1]));
    });

    await t.test("UI creation, editing and deletion are persisted before the next tick", async () => {
        const viewer = { dimension: overworld, location: { x: 1, y: 3, z: 4 } };
        responses.push({ selection: 0 }, { formValues: ["First", "5 6 7"] });
        ui.showMenu(viewer);
        await Promise.resolve();
        await Promise.resolve();
        const created = [...entities].at(-1);
        assert.equal(saved(created).nameTag, "First");
        responses.push({ formValues: ["Updated", "10 12 13", false, false] });
        ui.editFloatingText(viewer, created);
        await Promise.resolve();
        assert.equal(saved(created).nameTag, "Updated");
        assert.equal(saved(created).location.x, 10);
        const size = entities.size;
        responses.push({ formValues: ["", "", "", true] });
        ui.editFloatingText(viewer, created);
        await Promise.resolve();
        callbacks.die({ deadEntity: { id: created.id } });
        step(215);
        assert.equal(entities.size, size - 1);
        assert.equal(props.has(keyOf(created)), false);
    });

    await t.test("Unloading is distinct from death, and a reloaded ID survives its old timeout", () => {
        const text = egg(overworld, 2);
        text.data.set(templateKey, "Line one\nLine two");
        step(20);
        const size = entities.size;
        text.remove();
        step(3);
        assert.equal(entities.size, size - 1);
        text.dimension = world.getDimension("nether");
        entities.add(text);
        callbacks.load({ entity: text });
        step(201);
        assert.equal(saved(text).dimensionId, "nether");
        entities.delete(text);
        callbacks.die({ deadEntity: { id: text.id } });
        step();
        const replacement = [...entities].at(-1);
        assert.equal(entities.size, size);
        assert.equal(replacement.dimension, text.dimension);
        assert.equal(replacement.data.get(idKey), text.data.get(idKey));
        assert.equal(replacement.data.get(templateKey), "Line one\nLine two");
        assert.equal(replacement.nameTag, "Line one\nLine two");
    });

    await t.test("External movement is remembered even for an ID-only death event", () => {
        const entity = egg(overworld);
        step();
        entity.nameTag = "Moved outside the editor";
        entity.location.x = 111;
        step();
        entities.delete(entity);
        callbacks.die({ deadEntity: { id: entity.id } });
        step();
        const replacement = [...entities].at(-1);
        assert.equal(replacement.location.x, 111);
        assert.equal(replacement.nameTag, "Moved outside the editor");
        assert.equal(replacement.data.get(idKey), entity.data.get(idKey));
    });

    await t.test("Last-second movement is preserved on death after removal", () => {
        initial.nameTag = "Moved";
        initial.location.z = 100;
        initial.remove();
        callbacks.die({ deadEntity: { id: initial.id } });
        step();
        const replacement = [...entities].at(-1);
        assert.equal(replacement.location.z, 100);
        assert.equal(replacement.nameTag, "Moved");
        assert.equal(replacement.data.get(idKey), "welcome");
    });

    await t.test("Script-event edits and intentional deletion keep working across checks", () => {
        const send = (action, data = {}) => callbacks.script({ id: "lilytext:" + action, message: "my_text " + JSON.stringify(data) });
        send("spawn_score_text", { text: "Hello" });
        step(20);
        const created = [...entities].at(-1);
        assert.equal(saved(created).scoreTextData, "Hello");
        send("edit", { text: "New", x: 42 });
        assert.equal(saved(created).scoreTextData, "New");
        assert.equal(saved(created).location.x, 42);
        step(20);
        assert.equal(created.nameTag, "New");
        send("delete");
        step(210);
        assert.equal(props.has(keyOf(created)), false);
        assert.equal(entities.has(created), false);
    });
    assert.equal(illegalWrites, 0);
});
