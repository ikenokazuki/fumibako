// Checks the built image itself: what is in it, how it starts under restrictions, and how it stops.
import { appLogs, removeAll, run, start, stopApp } from "../e2e/containers.ts";

const CLI = process.env["E2E_CONTAINER_CLI"] ?? "docker";
const IMAGE = process.env["E2E_IMAGE"] ?? "fumibako:e2e";
const fail = (m: string): never => { throw new Error(m); };

const name = "fumibako-verify";
run(["rm", "-f", name], true);
run(["create", "--name", name, IMAGE]);
try {
  const tar = Bun.spawnSync([CLI, "export", name], { maxBuffer: 1 << 30 }).stdout;
  const listing = Bun.spawnSync(["tar", "t"], { stdin: tar, maxBuffer: 1 << 26 }).stdout.toString().split("\n");
  if (listing.length < 50) fail("the image could not be read");
  const unwanted = listing.filter((p) => /(^|\/)(sh|bash|dash|busybox|apt|dpkg|bun|node|npm)$|node_modules|\.tsx?$/.test(p));
  if (unwanted.length) fail(`unexpected files: ${unwanted.slice(0, 5).join(", ")}`);
  const user = run(["inspect", "-f", "{{.Config.User}}", name]).trim();
  if (user !== "10001:10001") fail(`runs as ${user}`);
} finally {
  run(["rm", "-f", name], true);
}
try {
  await start();
  run(["exec", "fumibako-e2e", "/app/fumibako", "health"]);
  if (!appLogs().includes("/setup#")) fail("no setup link in the log");
  const code = stopApp();
  if (code !== "0") fail(`exit code ${code} after SIGTERM`);
} finally {
  removeAll();
}
console.log("The image is as expected.");
