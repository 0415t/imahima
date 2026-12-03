import { validateServerEnv } from './config';

// Imported before modules that read the environment so a misconfigured deploy
// fails with names only; values are never printed.
const { errors, warnings } = validateServerEnv(process.env);
for (const warning of warnings) console.warn(`[config] ${warning}`);
if (errors.length) throw new Error(`Invalid server configuration: ${errors.join('; ')}`);
