import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "../examples/local-auto-update/update.sh")

// Runs the real script against stub curl/pi/npm/gh in a scratch HOME. The stub assets fail checksum verification, so a
// run that decides to install stops right after the download and never reaches npm.
const run = (piVersion, releaseVersion, mode = "--run") => {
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
    stub("pi", `echo '${piVersion}'`)
    stub("gh", "exit 1")
    stub("npm", `echo "$@" >> '${dir}/npm.log'`)
    stub("curl", `
      out=""; url=""
      while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; https:*) url="$1" ;; esac; shift; done
      echo "$url" >> '${dir}/curl.log'
      case "$url" in *api.github.com*) cat '${dir}/releases.json' > "$out" ;; *) echo stub > "$out" ;; esac`)
    const env = { HOME: dir, TMPDIR: dir, PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":") }
    const res = spawnSync("bash", [SCRIPT, mode], { env, encoding: "utf8", timeout: 30_000 })
    return {
      status: res.status,
      log: res.stderr,
      downloaded: readFileSync(join(dir, "curl.log"), "utf8").includes(asset),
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
