// esbuild options that bundle src/ui/fonts.css into fonts.css plus fonts/*.woff2, shared by the
// extension build and the web preview so both ship the same local fonts.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const fontsEntry = { fonts: resolve(here, "src/ui/fonts.css") };
export const fontOptions = { loader: { ".woff2": "file", ".woff": "file" }, assetNames: "fonts/[name]-[hash]" };
