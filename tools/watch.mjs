import { createHash } from "node:crypto";
import {
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    watch,
    writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { debugName, minecraftRoot, packId, readProject, readTree, root } from "./project.mjs";
import { validate } from "./validate.mjs";

function digest(files) {
    const hash = createHash("sha256");

    for (const [name, bytes] of files) hash.update(JSON.stringify([name, bytes.length])).update(bytes);

    return hash.digest("hex");
}

function contains(parent, child) {
    const part = relative(parent, child);

    return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}

// Look only in the selected edition's development_behavior_packs directory.
// A matching UUID identifies the pack. Only identical files are safe to adopt automatically.
function adoptPreviousFolder(parent, dest, next) {
    const matches = [];

    for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;

        const dir = join(parent, entry.name);
        if (relative(dest, dir) === "") continue;

        const path = join(dir, "manifest.json");
        if (!existsSync(path) || !lstatSync(path).isFile()) continue;

        let manifest;
        try {
            manifest = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
        } catch (error) {
            if (error instanceof SyntaxError) continue;
            throw error;
        }
        if (String(manifest?.header?.uuid).toLowerCase() === packId) matches.push(dir);
    }
    if (!matches.length) return false;
    if (matches.length > 1 || existsSync(dest)) {
        const paths = existsSync(dest) ? [dest, ...matches] : matches;
        throw new Error(
            "Duplicate development packs. Back up and move extra copies outside Minecraft before retrying:\n" + paths.join("\n"),
        );
    }

    const [old] = matches;
    if (digest(readTree(old)) !== next) {
        throw new Error("Another development copy has different files. Back it up and move it outside Minecraft before retrying: " + old);
    }
    renameSync(old, dest);
    console.log("Renamed " + old + " to " + dest);

    return true;
}

export function syncPack(mc, base = root) {
    const { files } = validate(readProject(base));
    if (!existsSync(mc) || !lstatSync(realpathSync(mc)).isDirectory())
        throw new Error("Missing com.mojang directory. Launch Bedrock once or use --minecraft-path. Checked " + mc);

    const parent = join(realpathSync(mc), "development_behavior_packs");
    const project = realpathSync(base);
    if (contains(project, parent) || contains(join(parent, debugName), project))
        throw new Error("Use a development destination separate from your repository.");
    mkdirSync(parent, { recursive: true });
    if (lstatSync(parent).isSymbolicLink()) throw new Error("Refusing to write through a link: " + parent);

    const dest = join(parent, debugName);
    const state = join(project, ".local", createHash("sha256").update(dest).digest("hex") + ".txt");
    const next = digest(files);
    if (adoptPreviousFolder(parent, dest, next)) {
        mkdirSync(dirname(state), { recursive: true });
        writeFileSync(state, next);

        return true;
    }

    const existing = existsSync(dest);
    if (existing) {
        const previous = digest(readTree(dest));
        if (previous === next) {
            mkdirSync(dirname(state), { recursive: true });
            writeFileSync(state, next);

            return false;
        }
        if (!existsSync(state) || readFileSync(state, "utf8") !== previous)
            throw new Error("Unrecognized or edited debug folder. Back it up and move it outside Minecraft before retrying: " + dest);
    }

    mkdirSync(dirname(state), { recursive: true });
    const temp = mkdtempSync(join(parent, ".lft-"));
    const stage = join(temp, "next");
    const backup = join(temp, "previous");
    try {
        for (const [name, bytes] of files) {
            const path = join(stage, name);
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, bytes);
        }
        if (existing) renameSync(dest, backup);
        try {
            renameSync(stage, dest);
        } catch (error) {
            if (existing) renameSync(backup, dest);
            throw error;
        }
        writeFileSync(state, next);
        if (existing) rmSync(backup, { recursive: true });
    } finally {
        // Keep a recoverable copy if restoring the prior folder failed.
        if (!existsSync(backup)) rmSync(temp, { recursive: true, force: true });
    }

    return true;
}

if (import.meta.main) {
    const { values } = parseArgs({
        options: { preview: { type: "boolean" }, once: { type: "boolean" }, "minecraft-path": { type: "string" } },
    });
    const mc = minecraftRoot({ preview: values.preview, override: values["minecraft-path"] });
    const destination = join(existsSync(mc) ? realpathSync(mc) : mc, "development_behavior_packs", debugName);
    const sync = () => console.log((syncPack(mc) ? "Synced " : "Up to date: ") + destination);
    sync();
    if (!values.once) {
        let timer;
        watch(join(root, "addon"), { recursive: true }, () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                try {
                    sync();
                } catch (error) {
                    console.error("Sync paused until the next edit. " + error.message);
                }
            }, 250);
        });
        console.log("Watching addon/bp. Press Ctrl+C to stop.");
    }
}
