// What `import "fumibako"` gives. Built by scripts/build-npm.ts, which puts the web client beside it.
import { fileURLToPath } from "node:url";
import * as node from "../src/node.ts";

const webDir = fileURLToPath(new URL("public", import.meta.url));

export const createFumibako = (settings: node.Settings = process.env) => node.createFumibako(settings, webDir);
export const serve = (settings: node.Settings = process.env) => node.serveOnNode(settings, webDir);
