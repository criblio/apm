// Node 24 imports the dependency-free TypeScript helper directly.
import { currentVariant, discoverFlags, setDemoFlag } from '../tests/helpers/flagd.ts';

const [command, variant, ...extra] = process.argv.slice(2);
try {
  if (['--list', '-l', '--status', '-s'].includes(command) && !variant) {
    const list = command === '--list' || command === '-l';
    let active = false;
    for (const [name, flag] of Object.entries(await discoverFlags())) {
      const current = currentVariant(name, flag);
      if (list) {
        console.log(`${name}  [${current ?? 'unknown'}]  variants: ${Object.keys(flag.variants).join(', ')}`);
        if (flag.description) console.log('    ' + flag.description);
      } else if (current == null) {
        console.log(`UNKNOWN: ${name} has unrecognized targeting`);
        active = true;
        process.exitCode = 1;
      } else if (current !== 'off') {
        console.log(`ACTIVE: ${name} = ${current}`);
        active = true;
      }
    }
    if (!list && !active) console.log('all flags off');
  } else if (command === '--all-off' && process.argv.length === 3) {
    await setDemoFlag(command, 'off');
    console.log('verified reset of flags with an off variant');
  } else if (command && !command.startsWith('-') && variant && !extra.length) {
    await setDemoFlag(command, variant);
    console.log(`verified: ${command} -> ${variant}`);
  } else {
    throw new Error('usage: flagd-set.sh <flagName> <variant> (or --list / --status / --all-off)');
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : 'flagd request failed');
  process.exitCode = 1;
}
