const args = process.argv.slice(2);
const mode = args.at(-1);
if (mode === 'hang') { setInterval(() => {}, 1000); }
else if (mode === 'invalid') { process.stdout.write('invalid'); }
else if (mode === 'large') { process.stdout.write('X'.repeat(300000)); }
else {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  process.stdout.write(JSON.stringify({ schemaVersion: 1, status: mode?.startsWith('status:') ? mode.slice(7) : 'succeeded', data: { args, input } }));
}
