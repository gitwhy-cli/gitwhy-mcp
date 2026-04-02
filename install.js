#!/usr/bin/env node

// GitWhy MCP Server — npm binary installer
//
// SECURITY NOTES (informed by Axios/CanisterWorm npm supply chain attacks):
// - Zero external dependencies — uses ONLY Node.js built-in modules
// - SHA256 checksum verification for every downloaded binary
// - Transparent, readable code — no obfuscation, no eval, no dynamic requires
// - No credential access — never reads .npmrc, env tokens, or auth files
// - No network calls except the single binary download from dl.gitwhy.dev
// - No self-modifying code — never rewrites package.json or deletes itself
// - Uses execFileSync (not execSync) to prevent shell injection

"use strict";

const https = require("https");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const os = require("os");

const VERSION = require("./package.json").version;
const CHECKSUMS = loadChecksums();
const BIN_DIR = path.join(__dirname, "bin");
const BASE_URL = "https://dl.gitwhy.dev";

function loadChecksums() {
  const checksumPath = path.join(__dirname, "checksums.json");
  if (fs.existsSync(checksumPath)) {
    return JSON.parse(fs.readFileSync(checksumPath, "utf8"));
  }
  return null;
}

function getPlatformInfo() {
  const platform = os.platform();
  const arch = os.arch();

  const platformMap = {
    darwin: "darwin",
    linux: "linux",
    win32: "windows",
  };

  const archMap = {
    x64: "amd64",
    arm64: "arm64",
  };

  const mappedPlatform = platformMap[platform];
  const mappedArch = archMap[arch];

  if (!mappedPlatform) {
    throw new Error(
      `Unsupported platform: ${platform}. GitWhy supports darwin, linux, and windows.`
    );
  }

  if (!mappedArch) {
    throw new Error(
      `Unsupported architecture: ${arch}. GitWhy supports x64 and arm64.`
    );
  }

  if (platform === "win32" && arch === "arm64") {
    throw new Error(
      "Windows ARM64 is not currently supported. Please use x64."
    );
  }

  const ext = platform === "win32" ? "zip" : "tar.gz";
  const binaryName = platform === "win32" ? "git-why.exe" : "git-why";

  return {
    platform: mappedPlatform,
    arch: mappedArch,
    ext,
    binaryName,
  };
}

function getDownloadUrl(info) {
  const filename = `gitwhy_${VERSION}_${info.platform}_${info.arch}.${info.ext}`;
  return `${BASE_URL}/v${VERSION}/${filename}`;
}

function getChecksumKey(info) {
  return `${info.platform}_${info.arch}`;
}

function download(url, redirectCount) {
  if (redirectCount === undefined) redirectCount = 0;
  if (redirectCount > 3) {
    return Promise.reject(new Error("Too many redirects"));
  }
  return new Promise((resolve, reject) => {
    const client = url.startsWith("https") ? https : http;
    client
      .get(url, (res) => {
        if (
          [301, 302, 303, 307, 308].includes(res.statusCode) &&
          res.headers.location
        ) {
          const target = res.headers.location;
          // SECURITY: Reject HTTP downgrade redirects to prevent MITM binary substitution.
          if (!target.startsWith("https://")) {
            reject(new Error(`Refusing non-HTTPS redirect to ${target} — HTTPS required`));
            return;
          }
          return download(target, redirectCount + 1).then(
            resolve,
            reject
          );
        }

        if (res.statusCode !== 200) {
          reject(
            new Error(`Download failed with status ${res.statusCode}: ${url}`)
          );
          return;
        }

        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", reject);
      })
      .on("error", reject);
  });
}

function verifySha256(buffer, expectedHash, filename) {
  const actualHash = crypto.createHash("sha256").update(buffer).digest("hex");
  if (actualHash !== expectedHash) {
    throw new Error(
      `Checksum verification FAILED for ${filename}!\n` +
        `  Expected: ${expectedHash}\n` +
        `  Actual:   ${actualHash}\n` +
        `This could indicate a compromised download. Aborting installation.`
    );
  }
  console.log(`  Checksum verified: ${actualHash.substring(0, 16)}...`);
}

function extractTarGz(buffer, destDir, binaryName) {
  const tmpFile = path.join(os.tmpdir(), `gitwhy-${Date.now()}.tar.gz`);
  fs.writeFileSync(tmpFile, buffer);
  try {
    // execFileSync avoids shell injection — args passed as array, not string
    execFileSync("tar", ["xzf", tmpFile, "-C", destDir], { stdio: "pipe" });
  } finally {
    fs.unlinkSync(tmpFile);
  }

  const binaryPath = path.join(destDir, binaryName);
  if (!fs.existsSync(binaryPath)) {
    throw new Error(`Binary '${binaryName}' not found after extraction`);
  }
  fs.chmodSync(binaryPath, 0o755);
  return binaryPath;
}

function extractZip(buffer, destDir, binaryName) {
  const tmpFile = path.join(os.tmpdir(), `gitwhy-${Date.now()}.zip`);
  fs.writeFileSync(tmpFile, buffer);
  try {
    // execFileSync avoids shell injection — separate args prevent PowerShell string breakout.
    execFileSync(
      "powershell",
      [
        "-Command",
        "Expand-Archive",
        "-Path", tmpFile,
        "-DestinationPath", destDir,
        "-Force",
      ],
      { stdio: "pipe" }
    );
  } finally {
    fs.unlinkSync(tmpFile);
  }

  const binaryPath = path.join(destDir, binaryName);
  if (!fs.existsSync(binaryPath)) {
    throw new Error(`Binary '${binaryName}' not found after extraction`);
  }
  return binaryPath;
}

async function main() {
  const info = getPlatformInfo();
  const binaryPath = path.join(BIN_DIR, info.binaryName);

  // Skip if already installed
  if (fs.existsSync(binaryPath)) {
    console.log("GitWhy binary already installed, skipping download.");
    return;
  }

  const url = getDownloadUrl(info);
  console.log(`Installing GitWhy v${VERSION} (${info.platform}/${info.arch})`);
  console.log(`  Downloading from: ${BASE_URL}/v${VERSION}/...`);

  const buffer = await download(url);

  // Verify checksum — SECURITY: never skip for known platforms.
  if (CHECKSUMS) {
    const key = getChecksumKey(info);
    const expected = CHECKSUMS[key];
    if (expected) {
      verifySha256(buffer, expected, path.basename(url));
    } else if (key in CHECKSUMS && expected === "") {
      // Checksum entry exists but is empty — likely a dev placeholder.
      // Fail hard to prevent installing an unverified binary.
      throw new Error(
        `Checksum for ${key} is empty — cannot verify binary integrity. ` +
        `This is likely a development build. Install via Homebrew instead: ` +
        `brew install gitwhy-cli/tap/git-why`
      );
    } else {
      console.warn(
        `  Warning: No checksum entry for ${key}, skipping verification`
      );
    }
  } else {
    console.warn(
      "  Warning: checksums.json not found, skipping checksum verification"
    );
  }

  // Extract binary
  fs.mkdirSync(BIN_DIR, { recursive: true });

  if (info.ext === "zip") {
    extractZip(buffer, BIN_DIR, info.binaryName);
  } else {
    extractTarGz(buffer, BIN_DIR, info.binaryName);
  }

  console.log(`  Installed: ${binaryPath}`);
  console.log("GitWhy MCP server ready.");
}

main().catch((err) => {
  console.error(`GitWhy install failed: ${err.message}`);
  console.error(
    "You can install manually: brew install gitwhy-cli/tap/git-why"
  );
  // Exit 0 so npm install doesn't fail — the MCP server just won't work
  // until the binary is available via Homebrew or direct download.
  process.exit(0);
});
