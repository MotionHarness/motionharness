import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { nodeCommand } from "../../../scripts/node-command.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
await mkdir(resolve(root, "dist"), { recursive: true });
const temporaryDirectory = resolve(root, "../../.tmp/build/ui");
await mkdir(temporaryDirectory, { recursive: true });
const temporary = resolve(temporaryDirectory, "tailwind.unscoped.css");
const invocation=nodeCommand("pnpm", ["exec", "tailwindcss", "-i", "src/styles/foundation.css", "-o", temporary, "--minify"]);
const result = spawnSync(invocation.program, invocation.args, { cwd: root, stdio: "inherit" });
if (result.status !== 0) throw new Error("MotionHarness UI CSS compilation failed");
const css = await readFile(temporary, "utf8");
const tokens = await readFile(resolve(root, "src/styles/tokens.css"), "utf8");
const forms = await readFile(resolve(root, "src/styles/forms.css"), "utf8");
const controls = await readFile(resolve(root, "src/styles/controls.css"), "utf8");
const surfaces = await readFile(resolve(root, "src/styles/surfaces.css"), "utf8");
const materials = await readFile(resolve(root, "src/styles/materials.css"), "utf8");
const corners = await readFile(resolve(root, "src/styles/corners.css"), "utf8");
const backdrops = await readFile(resolve(root, "src/styles/backdrops.css"), "utf8");
const marker = await readFile(resolve(root, "src/styles/marker.css"), "utf8");
const pageBackground = await readFile(resolve(root, "src/styles/page-background.css"), "utf8");
const timeline = await readFile(resolve(root, "src/styles/timeline.css"), "utf8");
const feedback = await readFile(resolve(root, "src/styles/feedback.css"), "utf8");
// No global preflight: styles stop at an authored MotionHarness scene boundary.
await writeFile(resolve(root, "dist/styles.css"), `@scope ([data-mh-ui]) to ([data-mh-scene]) {\n${css.replaceAll(":root,:host", ":scope")}\n}\n${tokens}\n${controls}\n${forms}\n${surfaces}\n${materials}\n${corners}\n${backdrops}\n${pageBackground}\n${marker}\n${timeline}\n${feedback}`);
await rm(temporary);
