import express from "express";
import request from "supertest";
import { uploadRouter } from "back-end/src/routers/upload/upload.router";

const app = express().use("/upload", uploadRouter);

// These paths end in an image extension, which CDNs cache by default.
it.each([
  ["get", "/upload/signed-url/org_1/2026-01/img_1.png"],
  ["get", "/upload/org_1/2026-01/img_1.png"],
  ["post", "/upload/signed-url-for-upload"],
] as const)("%s %s is marked no-store", async (method, path) => {
  const res = await request(app)[method](path);
  expect(res.headers["cache-control"]).toBe("no-store");
});
