import assert from 'node:assert/strict';
import { stopIssue36Server } from './issue36-process.mjs';

export async function cleanupCustomTimer({ server, agent, stack }) {
  const errors = [];
  try {
    if (server) {
      const stopped = await stopIssue36Server(server.child, server.done, server.ended);
      assert.equal(stopped.code, 0, 'Production server cleanup failed');
    }
  } catch (error) { errors.push(error); }
  try { agent.destroy(); } catch (error) { errors.push(error); }
  try { await stack.stop(); } catch (error) { errors.push(error); }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'Custom timer cleanup failed');
}
