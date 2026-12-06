import { afterEach, vi } from "vitest";

const { after, tasks } = vi.hoisted(() => {
  const tasks: (() => Promise<void>)[] = [];
  const after = vi.fn((task: () => Promise<void>) => { tasks.push(task); });
  return { after, tasks };
});

vi.mock("next/server", async (original) => ({
  ...await original<typeof import("next/server")>(),
  after,
}));

afterEach(() => {
  tasks.length = 0;
  after.mockClear();
});

export { after, tasks };

export async function drainAfter() {
  while (tasks.length) await Promise.all(tasks.splice(0).map((task) => task()));
}
