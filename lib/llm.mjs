// Run each stage in a fresh Codex session and read only its final response.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { cfg, ROOT } from "./store.mjs";

function launch(args, input, cwd) {
  let command = "codex";
  // Windows npm installs a .cmd shim. Launch its JS entry point without cmd.exe.
  if (process.platform === "win32") {
    for (const dir of process.env.PATH.split(delimiter).filter(Boolean)) {
      const exe = join(dir, "codex.exe");
      if (existsSync(exe)) { command = exe; break; }
      const cli = join(dir, "node_modules", "@openai", "codex", "bin", "codex.js");
      if (existsSync(cli)) { command = process.execPath; args = [cli, ...args]; break; }
    }
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
    let tail = "";
    child.stderr.on("data", chunk => { tail = (tail + chunk).slice(-2000); });
    child.on("error", reject);
    child.stdin.on("error", error => { if (error.code !== "EPIPE") reject(error); });
    child.on("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Codex exited ${signal || code}: ${tail.trim()}`));
    });
    child.stdin.end(input);
  });
}

async function run(prompt, { cwd = ROOT, model, schema, search = false, browserArgs, writable = false }) {
  const dir = await mkdtemp(join(tmpdir(), "bits-codex-"));
  try {
    const output = join(dir, "response.txt");
    const args = ["exec", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check",
      "--sandbox", writable ? "workspace-write" : "read-only",
      "-c", 'approval_policy="never"', "-c", `web_search="${search ? "live" : "disabled"}"`,
      "--output-last-message", output];
    if (!writable) args.push("--disable", "shell_tool");
    if (model) args.push("--model", model);
    if (browserArgs) args.push("-c", "mcp_servers.playwright.command=" + JSON.stringify(process.execPath),
      "-c", "mcp_servers.playwright.args=" + JSON.stringify(browserArgs),
      "-c", 'mcp_servers.playwright.enabled_tools=["browser_navigate","browser_snapshot","browser_click","browser_evaluate","browser_take_screenshot","browser_wait_for"]',
      "-c", 'mcp_servers.playwright.default_tools_approval_mode="approve"',
      "-c", "mcp_servers.playwright.required=true");
    if (schema) {
      const path = join(dir, "schema.json");
      const json = JSON.stringify(schema, (_, node) => node?.type === "object"
        ? { ...node, additionalProperties: false, required: Object.keys(node.properties) } : node);
      await writeFile(path, json);
      args.push("--output-schema", path);
    }
    await launch([...args, "-"], prompt, cwd);
    const result = (await readFile(output, "utf8")).trim();
    if (!result) throw new Error("Codex returned an empty response");
    return schema ? JSON.parse(result) : result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function ask(prompt, { system = "You are a sharp short-form video strategist. Be concrete.", model = cfg().models.text, ...options } = {}) {
  return run(system + "\n\n" + prompt, { model, ...options });
}

export function work(prompt, { cwd, model = cfg().models.video }) {
  return run(prompt, { cwd, model, writable: true });
}
