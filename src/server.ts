// The listener of the container image: Bun's own server.
import { loadConfig } from "./config.ts";
import { announce, createInstance, DRAIN_TIMEOUT, wait } from "./instance.ts";
import { MAX_BODY } from "./limits.ts";

export function startServer(env: Record<string, string | undefined>): { stop: () => Promise<void> } {
  const config = loadConfig(env);
  const instance = createInstance(config);
  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    maxRequestBodySize: MAX_BODY,
    idleTimeout: 120,
    fetch: (req, srv) => instance.fetch(req, srv.requestIP(req)?.address ?? ""),
  });
  announce(config, instance, server.port!);
  return {
    async stop() {
      await Promise.race([server.stop(), wait(DRAIN_TIMEOUT)]);
      await server.stop(true);
      await instance.close();
    },
  };
}
