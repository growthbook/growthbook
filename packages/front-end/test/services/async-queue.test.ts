import { vi } from "vitest";
import {
  EnqueueOptions,
  enqueueTasks,
  QueueTask,
  TaskResult,
} from "@/services/async-queue";
import { deepFreeze } from "@/test/test-helpers";

describe("async queue", () => {
  type MyMockDataType = { n: number };
  type MyMockResultType = { echo: string };

  const tasks: QueueTask<MyMockDataType>[] = [
    {
      id: "one",
      data: { n: 1 },
    },
    {
      id: "two",
      data: { n: 2 },
    },
    {
      id: "three",
      data: { n: 3 },
    },
    {
      id: "four",
      data: { n: 4 },
    },
  ];

  beforeEach(() => {
    deepFreeze(tasks);
  });

  describe("when tasks are provided", () => {
    const PERFORM_MS = 20;

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    async function runQueue(
      resultFor: (n: number) => TaskResult<MyMockResultType>,
      options?: EnqueueOptions,
    ) {
      const start = Date.now();
      const attempts: { n: number; at: number }[] = [];
      const progress: [string, TaskResult<MyMockResultType>][] = [];
      const [result] = await Promise.all([
        enqueueTasks<MyMockDataType, MyMockResultType>(
          tasks,
          {
            perform: async ({ n }) => {
              attempts.push({ n, at: Date.now() - start });
              await new Promise((resolve) => setTimeout(resolve, PERFORM_MS));
              return resultFor(n);
            },
            onProgress: (id, taskResult) => progress.push([id, taskResult]),
          },
          options,
        ),
        vi.runAllTimersAsync(),
      ]);
      return { result, attempts, progress };
    }

    const attemptsEvery = (delayMs: number, order: number[]) =>
      order.map((n, i) => ({ n, at: delayMs + i * (delayMs + PERFORM_MS) }));

    const success = (n: number): TaskResult<MyMockResultType> => ({
      status: "success",
      data: { echo: `the number is ${n}` },
    });

    it("completes every task in order, waiting 500 ms before each by default", async () => {
      const { result, attempts, progress } = await runQueue(success);

      expect(attempts).toEqual(attemptsEvery(500, [1, 2, 3, 4]));
      expect(result).toEqual({
        completed: [
          { id: "one", result: success(1) },
          { id: "two", result: success(2) },
          { id: "three", result: success(3) },
          { id: "four", result: success(4) },
        ],
        failed: [],
      });
      expect(progress).toEqual([
        ["one", success(1)],
        ["two", success(2)],
        ["three", success(3)],
        ["four", success(4)],
      ]);
    });

    it("retries a task that asks for it, but not one that fails", async () => {
      const retry = { status: "retry", error: "try one again" } as const;
      const fail = { status: "fail", error: "three is broken" } as const;

      const { result, attempts, progress } = await runQueue(
        (n) => (n === 1 ? retry : n === 3 ? fail : success(n)),
        { retryCount: 2, delayMs: 100 },
      );

      expect(attempts).toEqual(attemptsEvery(100, [1, 2, 3, 4, 1, 1]));
      expect(result).toEqual({
        completed: [
          { id: "two", result: success(2) },
          { id: "four", result: success(4) },
        ],
        failed: [
          { id: "three", result: fail },
          { id: "one", result: retry },
        ],
      });
      expect(progress).toEqual([
        ["two", success(2)],
        ["three", fail],
        ["four", success(4)],
        ["one", retry],
      ]);
    });

    it("retries a task that throws, then fails it with the thrown message", async () => {
      const thrown = { status: "fail", error: "two exploded" } as const;

      const { result, attempts, progress } = await runQueue(
        (n) => {
          if (n === 2) throw new Error(thrown.error);
          return success(n);
        },
        { retryCount: 3, delayMs: 100 },
      );

      expect(attempts).toEqual(attemptsEvery(100, [1, 2, 3, 4, 2, 2, 2]));
      expect(result).toEqual({
        completed: [
          { id: "one", result: success(1) },
          { id: "three", result: success(3) },
          { id: "four", result: success(4) },
        ],
        failed: [{ id: "two", result: thrown }],
      });
      expect(progress).toEqual([
        ["one", success(1)],
        ["three", success(3)],
        ["four", success(4)],
        ["two", thrown],
      ]);
    });
  });

  describe("when no tasks provided", () => {
    it("should return empty results", async () => {
      const tasks: QueueTask<boolean>[] = [];
      const mockPerform = vi.fn().mockResolvedValue({
        status: "success",
        data: { echo: "the number is -1" },
      });
      const onProgress = () => undefined;

      const result = await enqueueTasks<boolean, MyMockResultType>(tasks, {
        perform: mockPerform,
        onProgress: onProgress,
      });

      expect(result).toEqual({
        completed: [],
        failed: [],
      });
    });
  });

  describe("when IDs are not unique", () => {
    it("should throw an error indicating the id's are not unique", async () => {
      const badTasks: QueueTask<boolean>[] = [
        {
          id: "1",
          data: true,
        },
        {
          id: "2",
          data: true,
        },
        {
          id: "1",
          data: true,
        },
      ];
      const mockPerform = vi.fn().mockResolvedValue({
        status: "success",
        data: { echo: "the number is -1" },
      });
      const onProgress = () => undefined;

      await expect(async () => {
        await enqueueTasks<boolean, MyMockResultType>(badTasks, {
          perform: mockPerform,
          onProgress: onProgress,
        });
      }).rejects.toThrow("all task identifiers must be unique: 1, 2, 1");
    });
  });
});
