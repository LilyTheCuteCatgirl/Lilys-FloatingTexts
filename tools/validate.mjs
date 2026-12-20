import assert from "node:assert/strict";
import { posix } from "node:path";
import { parse } from "acorn";
import { readProject, packId } from "./project.mjs";

export function validate({ files, pkg, lock } = readProject()) {
    const json = new Map();

    for (const [name, bytes] of files) {
        if (!name.endsWith(".json")) continue;
        try {
            json.set(name, JSON.parse(bytes.toString("utf8")));
        } catch (error) {
            throw new Error(name + ": " + error.message, { cause: error });
        }
    }
    const manifest = json.get("manifest.json");
    assert(manifest, "Missing manifest.json");
    const { header, modules, dependencies } = manifest;
    const version = header.version.join(".");
    assert(header.version.length === 3 && header.version.every((n) => Number.isSafeInteger(n) && n >= 0), "Invalid header version");
    assert.equal(header.uuid, packId, "Unexpected pack UUID");
    assert.equal(header.name, "Lily's Floating Texts v" + version, "Incorrect in-game name");
    assert(
        modules.some((m) => m.type === "data"),
        "Missing data module",
    );
    const ids = new Set();

    for (const item of [header, ...modules]) {
        assert.match(item.uuid, /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i);
        assert(!ids.has(item.uuid.toLowerCase()), "Duplicate UUID");
        ids.add(item.uuid.toLowerCase());
        assert.deepEqual(item.version, header.version, "Module version mismatch");
    }
    for (const meta of [pkg, lock, lock.packages[""]]) assert.equal(meta.version, version, "Package version mismatch");
    assert(files.has("pack_icon.png"), "Missing pack icon");
    assert.equal(json.get("items/floating_text_menu.json")?.["minecraft:item"]?.description.identifier, "lilytext:menu");
    assert.equal(json.get("entities/egg.json")?.["minecraft:entity"]?.description.identifier, "minecraft:egg");
    const entry = modules.find((m) => m.type === "script")?.entry;
    assert(entry && files.has(entry), "Missing script entry point");
    const deps = new Set(dependencies.map((d) => d.module_name));
    let count = 0;

    for (const [name, bytes] of files) {
        if (!name.endsWith(".js")) continue;
        count++;
        let program;
        try {
            program = parse(bytes.toString("utf8"), { ecmaVersion: "latest", sourceType: "module" });
        } catch (error) {
            throw new Error(name + ": " + error.message, { cause: error });
        }
        for (const node of program.body) {
            const target = node.source?.value;
            if (!target) continue;
            if (!target.startsWith(".")) {
                assert(deps.has(target), name + " imports undeclared dependency " + target);
                continue;
            }

            const path = posix.join(posix.dirname(name), target);
            assert(files.has(path) || files.has(path + ".js"), name + " cannot resolve " + target);
        }
    }

    return { version, manifest, count, files };
}
if (import.meta.main) {
    const { version, count, files } = validate();
    console.log("Validated Lily's Floating Texts v" + version + " (" + files.size + " files, " + count + " scripts).");
}
