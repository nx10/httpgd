// Command line options: --key value, --key=value, and --flag, --no-flag or
// --flag=false for booleans. The type of each default sets the type.

export function parseArgs(argv, defaults) {
  const opt = { ...defaults };
  const bad = (msg) => {
    console.error(msg);
    process.exit(2);
  };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(no-)?([^=]+?)(?:=(.*))?$/.exec(argv[i]);
    const key = m?.[2];
    if (!m || !(key in defaults)) bad(`unknown argument ${argv[i]}`);
    const kind = typeof defaults[key];
    if (kind === 'boolean') {
      if (m[1]) {
        if (m[3] !== undefined) bad(`--no-${key} takes no value`);
        opt[key] = false;
      } else if (m[3] === undefined) {
        opt[key] = true;
      } else {
        const v = m[3].toLowerCase();
        if (!['true', '1', 'yes', 'false', '0', 'no'].includes(v)) bad(`--${key}: not a boolean: ${m[3]}`);
        opt[key] = ['true', '1', 'yes'].includes(v);
      }
      continue;
    }
    if (m[1]) bad(`unknown argument ${argv[i]}`);
    const v = m[3] ?? argv[++i];
    if (v === undefined || (m[3] === undefined && v.startsWith('--'))) bad(`--${key} needs a value`);
    if (kind === 'number') {
      const n = Number(v);
      if (v.trim() === '' || !Number.isFinite(n)) bad(`--${key}: not a number: ${v}`);
      opt[key] = n;
    } else {
      opt[key] = v;
    }
  }
  return opt;
}
