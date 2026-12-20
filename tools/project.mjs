import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const debugName = "Lilys Floating Texts BP [debug]";
export const packId = "452752ee-38fa-41ec-a0f9-967ec21458de";

export function minecraftRoot({ preview = false, override } = {}) {
    const explicit = override ?? process.env.LILYS_FLOATING_TEXTS_MINECRAFT_PATH;
    if (explicit) return resolve(explicit);
    if (!process.env.APPDATA) throw new Error("Specify --minecraft-path pointing to your com.mojang directory.");

    return join(process.env.APPDATA, preview ? "Minecraft Bedrock Preview" : "Minecraft Bedrock", "Users", "Shared", "games", "com.mojang");
}

// Build and watch consume exactly the bytes that passed validation.
export function readTree(directory) {
    const files = new Map();
    function visit(relative) {
        const path = join(directory, relative);
        const info = lstatSync(path);
        if (info.isSymbolicLink()) throw new Error("Unexpected link in pack: " + path);
        if (info.isDirectory()) {
            for (const name of readdirSync(path).sort()) visit(relative ? relative + "/" + name : name);
        } else if (info.isFile() && relative) files.set(relative, readFileSync(path));
        else throw new Error("Unsupported pack path: " + path);
    }
    visit("");

    return files;
}
export function readProject(base = root) {
    const read = (name) => JSON.parse(readFileSync(join(base, name), "utf8"));

    return { files: readTree(join(base, "addon", "bp")), pkg: read("package.json"), lock: read("package-lock.json") };
}
