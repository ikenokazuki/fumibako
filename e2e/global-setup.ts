import { removeAll, start } from "./containers.ts";

export default async function setup(): Promise<() => void> {
  await start();
  return removeAll;
}
