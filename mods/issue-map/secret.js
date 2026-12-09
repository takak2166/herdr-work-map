// The keys the map reads its source with (a Linear API key, a Notion token): on macOS in the
// keychain as `herdr-<name>`, elsewhere in a file only the person can read. GitHub needs none:
// `gh` keeps its own login.

import { exec, appHome, readTextFile } from "herdr";

const fileOf = (name) => `${appHome()}/data/issue-map/secrets/${name}`;

async function onMac() {
  try { return (await exec("uname", [])).stdout.trim() === "Darwin"; } catch { return false; }
}

/** The key saved under `name`, or null when there is none. */
export async function readSecret(name) {
  if (await onMac()) {
    const r = await exec("security", ["find-generic-password", "-s", `herdr-${name}`, "-w"]);
    return r.code === 0 ? r.stdout.trim() || null : null;
  }
  return (await readTextFile(fileOf(name)))?.trim() || null;
}

/** Saves `value` under `name`, replacing the one there. Throws when it can't. */
export async function saveSecret(name, value) {
  const r = (await onMac())
    ? await exec("sh", ["-c", 'security add-generic-password -U -a "$USER" -s "$1" -w "$2"', "sh", `herdr-${name}`, value])
    : await exec("sh", ["-c", 'mkdir -p "$(dirname "$2")" && umask 077 && printf %s "$1" > "$2"', "sh", value, fileOf(name)]);
  if (r.code !== 0) throw new Error(`保存できませんでした: ${r.stderr.trim().split("\n")[0]}`);
}
