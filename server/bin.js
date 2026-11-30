#!/usr/bin/env bun
// otoroshi-apim — one program, compiled into one executable (scripts/build-binary.js):
//   otoroshi-apim                  the server, with the roles of APIM_ROLES
//   otoroshi-apim serve            the same
//   … --config apim.toml|apim.env  its configuration from a file, said explicitly (server/config-file.js)
//   otoroshi-apim version          its version
//   otoroshi-apim setup …          what the product needs on the gateway (server/setup-command.js)
//   otoroshi-apim health           0 when the server of this machine answers (a probe for docker)
//   otoroshi-apim <command> …      the command line (otoroshi-apim help)

import pkg from '../package.json';

globalThis.__APIM_BIN__ = true;
const first = process.argv[2];
// `otoroshi-apim --config apim.toml` serves too
const cmd = !first || first === '--config' || first.startsWith('--config=') ? 'serve' : first;
let args = process.argv.slice(first === cmd ? 3 : 2);

// the server and its tools read their configuration from the environment, and from the file named — by
// --config or APIM_CONFIG_FILE —, before anything reads it
if (['serve', 'setup', 'health'].includes(cmd)) {
  try {
    const loaded = (await import('./config-file.js')).loadConfigFile(args);
    args = loaded.args;
    if (loaded.file && cmd === 'serve') console.log(`[apim] configuration read from ${loaded.file}: ${loaded.set.length} variable(s), the environment kept where it sets one`);
  } catch (e) {
    console.error(`[apim] failed to start: ${e.message}`);
    process.exit(1);
  }
}

if (cmd === 'serve') {
  const { start, stopOnSignals } = await import('./main.js');
  try {
    stopOnSignals(await start());
  } catch (e) {
    console.error('[apim] failed to start:', e.config ? e.message : e);
    process.exit(1);
  }
} else if (cmd === 'setup') {
  const { setupCommand } = await import('./setup-command.js');
  process.exit(await setupCommand(args));
} else if (cmd === 'health') {
  // the server of this machine, on its port: an image has no curl
  const port = process.env.APIM_PORT || process.env.PORT || '9000';
  const ok = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2500) })
    .then((r) => r.ok)
    .catch(() => false);
  if (!ok) console.error(`no server answering on 127.0.0.1:${port}/health`);
  process.exit(ok ? 0 : 1);
} else if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
  console.log(`otoroshi-apim ${pkg.version}`);
} else {
  // the command line reads its own arguments
  await import('../cli/apim.js');
}
