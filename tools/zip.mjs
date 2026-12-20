import { zipSync } from "fflate";

// Use fixed timestamps so repeated local builds produce the same archive.
export function packZip(files, prefix = "") {
    return zipSync(Object.fromEntries(Array.from(files, ([name, data]) => [prefix + name, data])), {
        level: 9,
        mtime: new Date(2000, 0, 1),
    });
}
