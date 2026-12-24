/** The variables described in docs/OPERATIONS.md, such as ORIGIN, DATA_DIR and MASTER_KEY_FILE. */
export type Settings = Record<string, string | undefined>;

export interface Fumibako {
  /** Answers one request. `peerIp` is the address of the connection, used for rate limits. */
  fetch(request: Request, peerIp: string): Response | Promise<Response>;
  /** The link that creates the first organization; null once one exists. */
  setupUrl: string | null;
  /** Finishes background work and closes the database. */
  close(): Promise<void>;
}

/** The whole application without a listener, to mount in a server of your own. One instance for each DATA_DIR. */
export function createFumibako(settings?: Settings): Fumibako;
/** Listens on HOST and PORT until the process gets SIGTERM or SIGINT, or `stop` is called. */
export function serve(settings?: Settings): Promise<{ port: number; stop: () => Promise<void> }>;
