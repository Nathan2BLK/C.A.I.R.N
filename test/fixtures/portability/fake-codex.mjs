// Stands in for the Codex program in test/portability.test.mjs: reads the profile Cairn installed and sends the
// requests a real one would. `node --test` also runs the files of this folder, so it does nothing without its flag.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args[0] === '--cairn-fake') {
  const mode = args[1];
  if (args.includes('--version')) { console.log('codex-cli 9.8.7'); process.exit(0); }
  const home = process.env.CODEX_HOME;
  if (process.env.CAIRN_FAKE_SECRET || !home || home !== join(process.env.HOME, '.codex')) { console.error('not isolated'); process.exit(3); }
  // Hooks run untrusted only in the folder the check made: never in one the person uses.
  if (args.includes('--dangerously-bypass-hook-trust') && !/[\\/]cairn-portability-[^\\/]+[\\/]/.test(home)) { console.error('hook trust skipped outside the temporary home'); process.exit(3); }
  if (mode === 'silent') { console.error(`no model for ${home}`); process.exit(1); }
  const url = /base_url = "([^"]+)"/.exec(readFileSync(join(home, 'config.toml'), 'utf8'))[1];
  const profile = readFileSync(join(home, 'cairn.config.toml'), 'utf8');
  const rules = readFileSync(join(home, 'AGENTS.md'), 'utf8');
  const folder = join(process.env.HOME, '.agents', 'skills');
  const skills = readdirSync(folder).filter((name) => !existsSync(join(folder, name, 'agents', 'openai.yaml'))).map((name) => `- ${name}:`).join('\n');
  const agents = readdirSync(join(home, 'agents')).map((file) => `${file.replace(/\.toml$/, '')}: {\nx\n}`).join('\n');
  const brain = { type: 'namespace', name: 'mcp__cairn', tools: [{ name: 'brain_search' }] };
  const spawn = { type: 'namespace', name: 'multi_agent_v1', tools: [{ name: 'spawn_agent', parameters: { properties: { agent_type: { description: `Roles:\n${agents}\ndefault: {\nx\n}` } } } }] };
  const shell = { type: 'function', name: 'exec_command' };
  const post = async (input, tools) => {
    const response = await fetch(`${url}/responses`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', input, tools }) });
    const text = await response.text();
    return JSON.parse(/response\.completed\ndata: (.+)/.exec(text)[1]).response.output[0];
  };
  const say = (text) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  const history = [say(`${profile}\n${rules}\n${skills}\nCairn session digest`)];
  for (let turn = 0; turn < 5; turn += 1) {
    const item = await post(history, [brain, spawn, shell]);
    if (item.type !== 'function_call') break;
    let output = '{"results":[]}';
    if (item.name === 'spawn_agent') {
      const { agent_type: role, message } = JSON.parse(item.arguments);
      const contract = readFileSync(join(home, 'agents', `${role}.toml`), 'utf8');
      await post([say(`${contract}\n${mode === 'no-rules' ? '' : rules}\n${message}`)], mode === 'chain' ? [brain, spawn, shell] : [brain]);
      output = 'started';
    }
    history.push(item, { type: 'function_call_output', call_id: item.call_id, output });
  }
  writeFileSync(join(process.cwd(), 'ran'), 'x');
}
