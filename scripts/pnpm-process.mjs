import { spawn } from "node:child_process";
import { basename } from "node:path";
import { nodeCommand } from './node-command.mjs';

export function isolatedPnpmEnvironment(cache, userConfig) {
  const environment = { ...process.env };
  for (const key of Object.keys(environment)) {
    if (["npm_config_cache", "npm_config_userconfig", "npm_config_store_dir", "npm_config_manage_package_manager_versions"].includes(key.toLowerCase()))
      delete environment[key];
  }
  environment.npm_config_store_dir = cache;
  environment.npm_config_manage_package_manager_versions = "false";
  environment.npm_config_userconfig = userConfig;
  environment.npm_config_update_notifier = "false";
  environment.npm_config_fund = "false";
  return environment;
}

export const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

export function run(command, args, options = {}) {
  const {
    capture = false,
    timeoutMs,
    acceptableExitCodes = [0],
    ...spawnOptions
  } = options;
  return new Promise((accept, reject) => {
    const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
    const invocation=nodeCommand(command,args,{env:spawnOptions.env ?? process.env});
    const child = spawn(invocation.program, invocation.args, {
      ...spawnOptions,
      signal,
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    let stdout = "";
    let stderr = "";
    if (capture) {
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
    }
    child.once("error", (error) => {
      reject(
        error.name === "AbortError"
          ? new Error(`${basename(command)} timed out after ${timeoutMs}ms`)
          : error,
      );
    });
    child.once("close", (code, signal) => {
      if (acceptableExitCodes.includes(code))
        return accept({ stdout, stderr, code });
      const detail = [stderr.trim(), stdout.trim()].filter(Boolean).join("\n");
      reject(
        new Error(
          `${basename(command)} ${args.join(" ")} failed (${signal ?? `exit ${code}`})${detail ? `\n${detail}` : ""}`,
        ),
      );
    });
  });
}

export function parsePnpmJson(output, label) {
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`${label} did not return valid JSON: ${error.message}`);
  }
}

