import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "../examples/local-auto-update/update.sh")

// Runs the real script against stub curl/pi/npm/gh in a scratch HOME. The stub assets fail checksum verification, so a
// run that decides to install stops right after the download and never reaches npm, unless `install` is set: then the
// checksum is right and `install` is the body of the npm stub for global installs. `prepare(state)` fills the state
// directory first. The stub pi prints the file `version`.
const run = (piVersion, releaseVersion, mode = "--run", { install, prepare } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "prismantis-update-"))
  try {
    const bin = join(dir, "bin")
    mkdirSync(bin)
    const asset = `prismantis-pi-coding-agent-${releaseVersion}.tgz`
    const releases = [{
      tag_name: `v${releaseVersion}`,
      assets: [asset, "checksums.txt"].map((name) => ({ name, browser_download_url: `https://example.invalid/${name}` })),
    }]
    writeFileSync(join(dir, "releases.json"), JSON.stringify(releases))
    const stub = (name, body) => {
      writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`)
      chmodSync(join(bin, name), 0o755)
    }
    const state = join(dir, ".pi/agent/prismantis-pi-update")
    mkdirSync(join(state, "releases"), { recursive: true })
    prepare?.(state)
    writeFileSync(join(dir, "version"), piVersion)
    stub("pi", `cat '${dir}/version'`)
    stub("gh", "exit 1")
    stub("npm", `
      echo "$@" >> '${dir}/npm.log'
      if [ "$3" = --prefix ]; then
        mkdir -p "$4/bin"; printf '#!/bin/bash\\necho "${releaseVersion} (prismantis)"\\n' > "$4/bin/pi"; chmod +x "$4/bin/pi"; exit 0
      fi
      tarball="\${@: -1}"; version='${dir}/version'
      ${install ?? ":"}`)
    const sum = createHash("sha256").update("stub\n").digest("hex")
    stub("curl", `
      out=""; url=""
      while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; https:*) url="$1" ;; esac; shift; done
      echo "$url" >> '${dir}/curl.log'
      case "$url" in *api.github.com*) cat '${dir}/releases.json' > "$out" ;; *checksums.txt) echo '${install ? sum : "0".repeat(64)}  ${asset}' > "$out" ;; *) echo stub > "$out" ;; esac`)
    const env = { HOME: dir, TMPDIR: dir, PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":") }
    const res = spawnSync("bash", [SCRIPT, mode], { env, encoding: "utf8", timeout: 30_000 })
    return {
      status: res.status,
      log: res.stderr,
      downloaded: existsSync(join(dir, "curl.log")) && readFileSync(join(dir, "curl.log"), "utf8").includes(asset),
      version: readFileSync(join(dir, "version"), "utf8").trim(),
      tag: existsSync(join(state, "installed-tag")) ? readFileSync(join(state, "installed-tag"), "utf8").trim() : undefined,
      npmRan: existsSync(join(dir, "npm.log")),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("update.sh keeps a pi that is newer than the latest patched release", { skip: process.platform === "win32" }, () => {
  for (const installed of ["1.11.0", "1.11.0 (prismantis)", "1.10.10", "2.0.0-beta.1"]) {
    const res = run(installed, "1.10.9")
    assert.equal(res.status, 0, res.log)
    assert.match(res.log, /is newer than the latest patched release/)
    assert.equal(res.downloaded, false)
    assert.equal(res.npmRan, false)
  }
})

test("update.sh still updates, heals an official overwrite, and obeys --force", { skip: process.platform === "win32" }, () => {
  assert.equal(run("1.10.0 (prismantis)", "1.11.0").downloaded, true)
  assert.equal(run("1.11.0", "1.11.0").downloaded, true)
  assert.equal(run("1.12.0", "1.11.0", "--force").downloaded, true)
})

test("update.sh takes over a lock left without a pid once it is old", { skip: process.platform === "win32" }, () => {
  const lock = (ageSeconds, withPid) => (state) => {
    const dir = join(state, ".lock")
    mkdirSync(dir)
    const at = Date.now() / 1000 - ageSeconds
    if (withPid) {
      writeFileSync(join(dir, "pid"), "1")
      utimesSync(join(dir, "pid"), at, at)
    }
    utimesSync(dir, at, at)
  }
  const locked = (ageSeconds, withPid) => run("1.10.0 (prismantis)", "1.11.0", "--run", { prepare: lock(ageSeconds, withPid) })
  for (const withPid of [true, false]) {
    const fresh = locked(5, withPid)
    assert.match(fresh.log, /another update is running/)
    assert.equal(fresh.downloaded, false)
    assert.equal(locked(7200, withPid).downloaded, true)
  }
})

test("update.sh puts the previous release back when an install fails", { skip: process.platform === "win32" }, () => {
  const cached = (state) => {
    for (const tag of ["v1.9.0", "v1.10.0"]) writeFileSync(join(state, "releases", `${tag}.tgz`), tag)
    // The older release has the newer file date; the installed tag decides.
    utimesSync(join(state, "releases", "v1.10.0.tgz"), 1000, 1000)
    writeFileSync(join(state, "installed-tag"), "v1.10.0\n")
  }
  const update = (install) => run("1.10.0 (prismantis)", "1.11.0", "--run", { install, prepare: cached })
  const old = `case "$tarball" in */releases/v*.tgz) echo "$(basename "$tarball" .tgz | cut -c2-) (prismantis)" > "$version"; exit 0 ;; esac`

  const done = update(`${old}; echo "1.11.0 (prismantis)" > "$version"`)
  assert.equal(done.status, 0, done.log)
  assert.equal(done.version, "1.11.0 (prismantis)")
  assert.equal(done.tag, "v1.11.0")

  for (const broken of [`${old}; echo > "$version"; echo "npm error ENOSPC" >&2; exit 1`, `${old}; echo wrong > "$version"`]) {
    const res = update(broken)
    assert.equal(res.status, 1)
    assert.match(res.log, /rolled back to v1\.10\.0/)
    assert.equal(res.version, "1.10.0 (prismantis)")
    assert.equal(res.tag, "v1.10.0")
  }

  // Repairing the current release: its tag must not survive an install that left something else, or nothing, behind.
  const heal = (install) => run("1.11.0", "1.11.0", "--run", { install, prepare: (state) => {
    cached(state)
    writeFileSync(join(state, "installed-tag"), "v1.11.0\n")
  } })
  const healed = heal(`${old}; echo > "$version"; exit 1`)
  assert.match(healed.log, /rolled back to v1\./)
  assert.equal(`${healed.tag.slice(1)} (prismantis)`, healed.version)
  const lost = heal('echo > "$version"; exit 1')
  assert.match(lost.log, /rolling back to .* failed/)
  assert.equal(lost.tag, undefined)

  const official = heal('echo "npm error EACCES" >&2; exit 1')
  assert.equal(official.tag, undefined, "an official pi is no patched release")

  const untouched = update('echo "npm error EACCES" >&2; exit 1')
  assert.equal(untouched.status, 1)
  assert.match(untouched.log, /npm error EACCES/)
  assert.doesNotMatch(untouched.log, /roll/)
  assert.equal(untouched.version, "1.10.0 (prismantis)")
  assert.equal(untouched.tag, undefined)
})
