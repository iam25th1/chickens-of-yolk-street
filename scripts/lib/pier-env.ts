// Reads a Pier project's environment (default: yolkstreet) from Pier's own encrypted store on this
// machine, read only, with Pier's own reader (~/.pier/agent/src/core/secrets.js). The values never
// leave the calling process: callers must not print them.
//
//   const env = await pierEnv();            // PIER_PROJECT picks another slug, PIER_HOME another Pier
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function pierEnv(slug = process.env.PIER_PROJECT ?? 'yolkstreet'): Promise<Record<string, string>> {
  const root = process.env.PIER_HOME ?? join(homedir(), '.pier');
  const registry = JSON.parse(readFileSync(join(root, 'data', 'projects.json'), 'utf8')) as { projects?: { id: string; slug: string }[] };
  const project = registry.projects?.find((p) => p.slug === slug);
  if (!project) throw new Error(`no Pier project "${slug}" on this machine`);
  const secrets = (await import(pathToFileURL(join(root, 'agent', 'src', 'core', 'secrets.js')).href)) as { readEnv(id: string): Record<string, string> };
  const env = secrets.readEnv(project.id);
  if (!Object.keys(env).length) throw new Error(`Pier has no environment for "${slug}"`);
  return env;
}

/** The game database's address: DATABASE_URL if this process has one, else the yolkstreet project's in Pier. */
export async function gameDatabaseUrl(): Promise<string> {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const url = (await pierEnv()).DATABASE_URL;
  if (!url) throw new Error('the Pier project has no DATABASE_URL');
  return url;
}
