#!/usr/bin/env node
// pnpm applies minimumReleaseAge only when resolving, so check versions the lockfile gains since <base-ref>.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const baseRef = process.argv[2];
if (!baseRef) {
  console.error("Usage: check-release-age.mjs <base-ref>");
  process.exit(2);
}

const pnpmConfig = (key) =>
  JSON.parse(
    execFileSync("pnpm", ["config", "get", key, "--json"], {
      encoding: "utf8",
    }) || "null",
  );

const minutes = Number(pnpmConfig("minimumReleaseAge"));
if (!minutes) {
  console.log("minimumReleaseAge is not set; nothing to check.");
  process.exit(0);
}
const excludeEntries = pnpmConfig("minimumReleaseAgeExclude");
// pnpm accepts `name@1.0.0 || 1.1.0`, which excludes each listed version.
const excludes = (Array.isArray(excludeEntries) ? excludeEntries : [])
  .flatMap((entry) => {
    const [first, ...more] = entry.split("||").map((part) => part.trim());
    const name = first.slice(0, first.lastIndexOf("@"));
    return [first, ...more.map((version) => `${name}@${version}`)];
  })
  .map(
    (pattern) =>
      new RegExp(
        `^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`,
      ),
  );

// Keys of the lockfile's `packages:` section, e.g. `tedious@20.6.0` or `'@scope/x@1.0.0'`.
function lockedVersions(lockfile) {
  const section = lockfile.split(/^packages:\n/m)[1]?.split(/^\S/m)[0] ?? "";
  return new Set(
    [...section.matchAll(/^ {2}'?(.+?)'?:$/gm)].map(([, key]) => key),
  );
}

const base = lockedVersions(
  execFileSync("git", ["show", `${baseRef}:pnpm-lock.yaml`], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  }),
);
const added = [...lockedVersions(readFileSync("pnpm-lock.yaml", "utf8"))]
  .filter((key) => !base.has(key))
  .map((key) => {
    const at = key.lastIndexOf("@");
    return { name: key.slice(0, at), version: key.slice(at + 1) };
  })
  // Tarball, git and link: entries have no registry publish time.
  .filter(({ version }) => /^\d/.test(version))
  .filter(
    ({ name, version }) =>
      !excludes.some((re) => re.test(name) || re.test(`${name}@${version}`)),
  );

const cutoff = Date.now() - minutes * 60_000;
const tooNew = [];
for (const { name, version } of added) {
  const res = await fetch(
    `https://registry.npmjs.org/${name.replace("/", "%2F")}`,
  );
  if (!res.ok) throw new Error(`${name}: registry returned ${res.status}`);
  const published = (await res.json()).time?.[version];
  if (!published) throw new Error(`${name}@${version}: no publish time`);
  if (Date.parse(published) > cutoff)
    tooNew.push(`${name}@${version} (published ${published})`);
}

console.log(
  `Checked ${added.length} new locked version(s) against ${minutes} minutes.`,
);
if (tooNew.length) {
  console.error(
    `These versions are newer than minimumReleaseAge (${minutes} minutes):\n  ${tooNew.join("\n  ")}\n` +
      "Wait until they are old enough, pin older versions, or list them under minimumReleaseAgeExclude in pnpm-workspace.yaml.",
  );
  process.exit(1);
}
