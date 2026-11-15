import { Bridge } from './core/bridge.js';
import { errorResult } from './core/errors.js';

const [workspace, taskId] = process.argv.slice(2);
if (!workspace || !taskId) process.exitCode = 2;
else {
  try { await new Bridge(workspace).runJob(taskId); }
  catch (error) { process.stderr.write(JSON.stringify(errorResult(error)) + '\n'); process.exitCode = 1; }
}
