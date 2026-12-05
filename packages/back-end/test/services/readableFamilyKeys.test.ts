import type { ConfigInterface } from "shared/types/config";
import type { ReqContext } from "back-end/types/request";
import { readableFamilyKeys } from "back-end/src/services/constants";

const config = (key: string, project?: string) =>
  ({ key, project }) as unknown as ConfigInterface;

const byKey = new Map(
  [
    config("base", "prj_hidden"),
    config("child", "prj_open"),
    config("global"),
  ].map((c) => [c.key, c]),
);

const contextReading = (readable: string[]) =>
  ({
    permissions: {
      canReadSingleProjectResource: (project?: string) =>
        !project || readable.includes(project),
    },
  }) as unknown as ReqContext;

describe("readableFamilyKeys", () => {
  it("drops family members in projects the caller can't read", () => {
    expect(
      readableFamilyKeys(
        contextReading(["prj_open"]),
        ["base", "child", "global"],
        byKey,
      ),
    ).toEqual(["child", "global"]);
  });

  it("keeps the whole family, in order, for a caller who can read it", () => {
    expect(
      readableFamilyKeys(
        contextReading(["prj_open", "prj_hidden"]),
        ["base", "child", "global"],
        byKey,
      ),
    ).toEqual(["base", "child", "global"]);
  });
});
