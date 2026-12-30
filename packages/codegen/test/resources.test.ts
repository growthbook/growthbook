import { loadResources, resolveOperations } from "../src/resources";
import { resources, spec } from "./fixture";

describe("resolveOperations", () => {
  it("finds collection and item operations from the path", () => {
    expect(resolveOperations(spec, resources.widget)).toEqual({
      create: "postWidget",
      list: "listWidgets",
      get: "getWidget",
      update: "putWidget",
      delete: "deleteWidget",
    });
    expect(resolveOperations(spec, resources.part)).toEqual({
      create: "postPart",
      get: "getPart",
      update: "putPart",
      delete: "deletePart",
    });
  });
});

describe("loadResources", () => {
  it("reads and validates resources.yaml", () => {
    expect(loadResources().sdk_connection.sensitive).toContain("encryptionKey");
  });
});
