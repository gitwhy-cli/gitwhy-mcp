#!/usr/bin/env node

// GitWhy MCP Server — stdio wrapper
// Spawns the git-why binary in MCP mode, piping stdin/stdout for MCP protocol.
//
// SECURITY: Uses spawn (not exec) to avoid shell injection.
// Zero external dependencies.

"use strict";

const { spawn, execFileSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

const binaryName = os.platform() === "win32" ? "git-why.exe" : "git-why";

function findBinary() {
  // 1. Bundled binary from npm postinstall
  const bundled = path.join(__dirname, "bin", binaryName);
  if (fs.existsSync(bundled)) {
    return bundled;
  }

  // 2. System PATH (Homebrew, manual install, etc.)
  try {
    const cmd = os.platform() === "win32" ? "where" : "which";
    const systemPath = execFileSync(cmd, [binaryName], {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim().split("\n")[0];
    if (systemPath && fs.existsSync(systemPath)) {
      return systemPath;
    }
  } catch {
    // not found in PATH
  }

  return null;
}

const binary = findBinary();

if (!binary) {
  process.stderr.write(
    "Error: git-why binary not found.\n" +
      "Install via: brew install gitwhy-cli/tap/git-why\n" +
      "Or reinstall this package: npm install -g gitwhy-mcp\n"
  );
  process.exit(1);
}

// Prepend "mcp" subcommand, forward remaining args
const args = ["mcp", ...process.argv.slice(2)];

const child = spawn(binary, args, {
  stdio: "inherit",
  env: process.env,
});

child.on("error", (err) => {
  process.stderr.write(`Failed to start git-why: ${err.message}\n`);
  process.exit(1);
});

child.on("exit", (code) => {
  process.exit(code ?? 1);
});
