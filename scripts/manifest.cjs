/* Writes MANIFEST.json: release identity plus a hash for every tracked file. */
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const files = git("ls-files", "-z")
  .split("\0")
  .filter((f) => f && f !== "MANIFEST.json");
const releases = JSON.parse(fs.readFileSync("evidence/release-drill.json"));
fs.writeFileSync(
  "MANIFEST.json",
  JSON.stringify(
    {
      name: "lucid",
      sourceCommit: git("rev-parse", "HEAD"),
      buildDigest: releases[0].release,
      databaseVersion: releases[0].databaseVersion,
      history: git("log", "--format=%h %cI %s").split("\n"),
      files: Object.fromEntries(
        files.map((f) => [
          f,
          createHash("sha256").update(fs.readFileSync(f)).digest("hex"),
        ]),
      ),
    },
    null,
    1,
  ) + "\n",
);
