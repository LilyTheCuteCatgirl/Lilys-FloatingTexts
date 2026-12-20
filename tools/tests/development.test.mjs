import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { build } from "../build.mjs";
import { debugName, readTree, root } from "../project.mjs";
import { syncPack } from "../watch.mjs";
import { validate } from "../validate.mjs";

function setup(t) {
    const temp = mkdtempSync(join(tmpdir(), "Bedrock development "));
    t.after(() => rmSync(temp, { recursive: true, force: true }));
    const base = join(temp, "project");
    const mc = join(temp, "com.mojang");
    const parent = join(mc, "development_behavior_packs");
    const source = join(base, "addon", "bp");
    const dest = join(parent, "Lilys Floating Texts BP [debug]");
    const old = join(parent, "Lilys Floating Texts BP");
    mkdirSync(parent, { recursive: true });
    mkdirSync(base);
    for (const name of ["addon", "package.json", "package-lock.json"]) cpSync(join(root, name), join(base, name), { recursive: true });

    return { base, mc, source, dest, old };
}

test("Only the development folder has the debug suffix", (t) => {
    const { mc, base, source, dest } = setup(t);
    const { version } = validate();
    assert.equal(debugName, basename(dest));
    syncPack(mc, base);
    assert.deepEqual(readTree(dest), readTree(source));
    const [pack, addon] = build(join(base, "builds"));
    assert.equal(basename(pack), "LilysFloatingTexts-v" + version + ".mcpack");
    assert.equal(basename(addon), "LilysFloatingTexts-v" + version + ".mcaddon");
});

test("An identical development copy is renamed once and watched normally", (t) => {
    const { mc, base, source, dest, old } = setup(t);
    cpSync(source, old, { recursive: true });
    assert(syncPack(mc, base));
    assert(!existsSync(old));
    assert.deepEqual(readTree(dest), readTree(source));
    assert.equal(syncPack(mc, base), false);
    writeFileSync(join(source, "test.txt"), "edit");
    assert(syncPack(mc, base));
    assert.equal(readFileSync(join(dest, "test.txt"), "utf8"), "edit");
});

test("Edited or duplicate copies stop sync without overwriting either directory", (t) => {
    const { mc, base, source, dest, old } = setup(t);
    cpSync(source, old, { recursive: true });
    writeFileSync(join(old, "edited.txt"), "keep");
    const before = readTree(old);
    assert.throws(() => syncPack(mc, base), /different files/);
    assert(!existsSync(dest));
    cpSync(source, dest, { recursive: true });
    assert.throws(() => syncPack(mc, base), /Duplicate development packs/);
    assert.deepEqual(readTree(old), before);
    assert.deepEqual(readTree(dest), readTree(source));
});

test("Unrelated development packs and imported releases stay untouched", (t) => {
    const { mc, base, source, dest, old } = setup(t);
    const imported = join(mc, "behavior_packs", "LilysFloatingTextsBP");
    cpSync(source, imported, { recursive: true });
    mkdirSync(old);
    writeFileSync(join(old, "manifest.json"), JSON.stringify({ header: { uuid: "another-pack" } }));
    const before = readTree(old);
    assert(syncPack(mc, base));
    assert.deepEqual(readTree(old), before);
    assert.deepEqual(readTree(dest), readTree(source));
    assert.deepEqual(readTree(imported), readTree(source));
});
