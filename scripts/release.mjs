#!/usr/bin/env node
/**
 * Mainline 发布脚本：提升版本号、更新 changelog、提交并打 tag 推送。
 * 用法：pnpm release -- patch|minor|major|<version>
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packagePath = join(root, "package.json");
const tauriConfigPath = join(root, "src-tauri/tauri.conf.json");
const cargoPath = join(root, "src-tauri/Cargo.toml");
const cargoLockPath = join(root, "src-tauri/Cargo.lock");
const changelogPath = join(root, "changelog.md");

function fail(message) {
  console.error(`发布失败：${message}`);
  process.exit(1);
}

function git(args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) {
    fail(result.stderr.trim() || `git ${args.join(" ")} 执行失败`);
  }
  return result.stdout.trim();
}

function optionalGit(args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) {
    fail(`版本号必须是 SemVer 三段格式，当前值为 ${version}`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function nextVersion(current, requested) {
  const [major, minor, patch] = parseVersion(current);
  if (/^\d+\.\d+\.\d+$/.test(requested)) return requested;

  switch (requested) {
    case "major":
      return `${major + 1}.0.0`;
    case "minor":
      return `${major}.${minor + 1}.0`;
    case "patch":
      return `${major}.${minor}.${patch + 1}`;
    default:
      fail(`请传入 patch、minor、major 或完整版本号（例如 1.2.3），收到 ${requested}`);
  }
}

function releaseNotes() {
  const range = optionalGit(["describe", "--tags", "--abbrev=0"]);
  const commits = git(
    range
      ? ["log", `${range}..HEAD`, "--pretty=format:%s (%h)", "--no-merges"]
      : ["log", "-20", "--pretty=format:%s (%h)", "--no-merges"],
  );
  return commits ? commits.split("\n").map((commit) => `- ${commit}`) : ["- 版本号更新。"];
}

const args = process.argv.slice(2);
if (args[0] === "--") args.shift();
const [requested] = args;
if (!requested || requested.startsWith("-")) {
  console.error("用法：pnpm release -- patch|minor|major|<version>");
  process.exit(1);
}

if (git(["status", "--porcelain"])) {
  fail("工作区存在未提交改动，请先提交或暂存后再发布。");
}

const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));
const version = nextVersion(packageJson.version, requested);
const date = new Date().toISOString().slice(0, 10);

packageJson.version = version;
writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);

const tauriConfig = JSON.parse(readFileSync(tauriConfigPath, "utf8"));
tauriConfig.version = version;
writeFileSync(tauriConfigPath, `${JSON.stringify(tauriConfig, null, 2)}\n`);

const cargo = readFileSync(cargoPath, "utf8");
const updatedCargo = cargo.replace(/^(version\s*=\s*")[^"]+("\s*$)/m, `$1${version}$2`);
if (updatedCargo === cargo) {
  fail("无法在 src-tauri/Cargo.toml 中找到 package.version。");
}
writeFileSync(cargoPath, updatedCargo);

const cargoLock = readFileSync(cargoLockPath, "utf8");
const updatedCargoLock = cargoLock.replace(
  /(\[\[package\]\]\nname = "mainline"\nversion = ")[^"]+("\n)/,
  `$1${version}$2`,
);
if (updatedCargoLock === cargoLock) {
  fail("无法在 src-tauri/Cargo.lock 中找到 mainline 包版本。");
}
writeFileSync(cargoLockPath, updatedCargoLock);

const changelog = existsSync(changelogPath)
  ? readFileSync(changelogPath, "utf8")
  : "# 更新日志\n\n所有重要变更都会记录在这里。\n";
const entry = [`## [${version}] - ${date}`, "", "### 变更", ...releaseNotes(), ""].join("\n");
const changelogBody = changelog.replace(/^# 更新日志\s*/, "").trim();
const firstRelease = changelogBody.search(/^## \[/m);
const preamble = (firstRelease === -1 ? changelogBody : changelogBody.slice(0, firstRelease)).trim();
const previousReleases = (firstRelease === -1 ? "" : changelogBody.slice(firstRelease)).trim();
const changelogSections = [preamble, entry.trim(), previousReleases].filter(Boolean);
writeFileSync(changelogPath, `# 更新日志\n\n${changelogSections.join("\n\n")}\n`);

git([
  "add",
  "package.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
  "changelog.md",
]);
git(["commit", "-m", `chore(release): v${version}`]);
const tag = `v${version}`;
git(["tag", "-a", tag, "-m", tag]);
git(["push", "--set-upstream", "origin", "HEAD", "--follow-tags"]);

console.log(`已发布 ${tag}，版本文件、changelog.md 和发布标签已推送到远端。`);
