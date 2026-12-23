import { client, useCurrent as current } from "hooklike";

export function busyLabel({ route, idle = "idle" }: { route?: string; idle?: string } = {}) {
  const status = current(route);
  return status.state !== idle ? `${status.name} is busy` : null;
}

export async function visitSummary(id: string) {
  const user = await client.user.find({ id: id.trim() });
  return `${user.id}: ${user.visits > 1 ? "returning" : "new"}`;
}
