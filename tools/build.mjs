import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./project.mjs";
import { validate } from "./validate.mjs";
import { packZip } from "./zip.mjs";

export function build(output = join(root, "builds"), project) {
    const { files, version } = validate(project);
    mkdirSync(output, { recursive: true });
    const base = join(output, "Lilys Floating Texts v" + version);
    const pack = base + ".mcpack";
    const addon = base + ".mcaddon";
    writeFileSync(pack, packZip(files));
    writeFileSync(addon, packZip(files, "LilysFloatingTextsBP/"));

    return [pack, addon];
}
if (import.meta.main) for (const path of build()) console.log("Built " + path);
