import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { root, readTree, readProject, debugName } from "../project.mjs";
import { build } from "../build.mjs";
import { syncPack } from "../watch.mjs";
import { setVersion } from "../set-version.mjs";
import { validate } from "../validate.mjs";

function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(), "Floating Texts "));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const base = join(dir, "checkout");
    const mc = join(dir, "com.mojang");
    const dest = join(mc, "development_behavior_packs", debugName);
    mkdirSync(base);
    mkdirSync(mc);
    for (const name of ["addon", "package.json", "package-lock.json"]) cpSync(join(root, name), join(base, name), { recursive: true });

    return { dir, base, mc, dest };
}
test("Each release contains the validated pack and nothing else", (t) => {
    const { dir } = fixture(t);
    const { files } = validate();
    const [pack, addon] = build(join(dir, "out"));

    for (const [path, prefix] of [
        [pack, ""],
        [addon, "LilysFloatingTextsBP/"],
    ]) {
        const entries = unzipSync(readFileSync(path));
        assert.equal(Object.keys(entries).length, files.size);
        for (const [name, bytes] of files) assert.deepEqual(Buffer.from(entries[prefix + name]), bytes, name);
    }
});
test("Missing local imports fail validation", () => {
    const p = readProject();
    p.files.delete("scripts/ui.js");
    assert.throws(() => validate(p), /cannot resolve/);
});
test("Mismatched pack versions fail validation", () => {
    const p = readProject();
    p.pkg.version = "invalid";
    assert.throws(() => validate(p), /version mismatch/);
});
test("Identical or malformed versions leave every byte alone", (t) => {
    const { base } = fixture(t);
    const before = readTree(base);
    assert.equal(setVersion(validate().version, base), false);
    for (const v of ["4.2", "4.2.-1", "4.02.1", "4.2.1beta"]) assert.throws(() => setVersion(v, base));
    assert.deepEqual(readTree(base), before);
});
test("Version command updates only the version fields and in-game title", (t) => {
    const { base } = fixture(t);
    const { manifest, version } = validate();
    const next = version === "4.2.1" ? "4.2.2" : "4.2.1";
    setVersion(next, base);
    const updated = validate(readProject(base));
    assert.equal(updated.version, next);
    manifest.header.name = "Lily's Floating Texts v" + next;
    for (const module of [manifest.header, ...manifest.modules]) module.version = next.split(".").map(Number);
    assert.deepEqual(updated.manifest, manifest);
    assert(!updated.manifest.header.name.includes("[debug]"));
});
test("Sync preserves the display name and mirrors additions and removals", (t) => {
    const { base, mc, dest } = fixture(t);
    assert(syncPack(mc, base));
    assert.equal(syncPack(mc, base), false);
    assert.deepEqual(readTree(dest), readProject(base).files);
    assert(!existsSync(join(mc, "development_resource_packs")));
    const extra = join(base, "addon", "bp", "extra.txt");
    writeFileSync(extra, "test");
    syncPack(mc, base);
    assert.equal(readFileSync(join(dest, "extra.txt"), "utf8"), "test");
    rmSync(extra);
    syncPack(mc, base);
    assert(!existsSync(join(dest, "extra.txt")));
});
test("Invalid source leaves the working development pack intact", (t) => {
    const { base, mc, dest } = fixture(t);
    syncPack(mc, base);
    const original = readTree(dest);
    writeFileSync(join(base, "addon", "bp", "manifest.json"), "{");
    assert.throws(() => syncPack(mc, base), /manifest.json/);
    assert.deepEqual(readTree(dest), original);
});
test("Sync refuses to replace unknown folders or edits in Minecraft", (t) => {
    const { base, mc, dest } = fixture(t);
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, "mine.txt"), "important");
    assert.throws(() => syncPack(mc, base), /Unrecognized/);
    assert.equal(readFileSync(join(dest, "mine.txt"), "utf8"), "important");
    rmSync(dest, { recursive: true });
    syncPack(mc, base);
    writeFileSync(join(dest, "scripts", "index.js"), "local changes");
    assert.throws(() => syncPack(mc, base), /edited/);
    assert.equal(readFileSync(join(dest, "scripts", "index.js"), "utf8"), "local changes");
});
