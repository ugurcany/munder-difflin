'use strict';
/**
 * An Antigravity temp gets its job in its first prompt (`agy -i "<prompt>"`).
 *
 * Its dispatch used to arrive as a typed wake after boot. The queue held it at
 * agy's prompt (pty-submit `held`, reason `prompt-pending`) and never typed it,
 * so the temp read only its identity ("do not invent an assignment"), found no
 * task and stopped after a few steps (12 Dec 2026, three Gemini Neon temps).
 * Now the provider table marks agy `taskInInitialPrompt`, the spawn puts the
 * whole dispatch after the hive protocol as «YOUR TASK NOW», and the dispatch
 * is filed as read so no wake types it a second time.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const electron = require.resolve('electron');
require.cache[electron] = {
  id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return false; } } }
};

const { HiveManager } = loadTs('src/main/hive.ts');
const { providerPreset, taskRidesInitialPrompt, withInitialTask } = loadTs('src/shared/agentProvider.ts');

const TASK = '[TEMP JOB] You are a temp. The job: fix the login button.';

/** A fresh harness home, with HOME redirected so agy's hook install never touches the real ~/.gemini. */
function sandboxHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-agy-task-'));
  const realHome = process.env.HOME;
  const realProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
    if (realProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = realProfile;
    fs.rmSync(home, { recursive: true, force: true });
  });
  assert.equal(os.homedir(), home, 'home redirect failed: aborting before touching the real home');
  return home;
}

test('the provider table marks Antigravity alone as taking the task in its first prompt', () => {
  assert.equal(providerPreset('antigravity').taskInInitialPrompt, true);
  assert.equal(taskRidesInitialPrompt('antigravity'), true);
  for (const p of ['claude', 'codex', 'grok', 'gemini', 'qwen', 'opencode', 'crush', 'custom']) {
    assert.equal(taskRidesInitialPrompt(p), false, `${p} keeps the typed dispatch`);
  }
  assert.equal(taskRidesInitialPrompt(undefined), false, 'no provider means Claude');
});

test('withInitialTask puts the job after the protocol, marked as the task', () => {
  const out = withInitialTask('PROTOCOL', TASK);
  assert.ok(out.startsWith('PROTOCOL\n\nYOUR TASK NOW:'), out);
  assert.ok(out.endsWith(TASK));
  assert.match(out, /no wake will repeat it/);
  assert.equal(withInitialTask('PROTOCOL', undefined), 'PROTOCOL', 'no task leaves the prompt as it was');
  assert.equal(withInitialTask('PROTOCOL', '   '), 'PROTOCOL');
});

test('an agy temp spawns with its dispatch inside the -i prompt', async (t) => {
  const home = sandboxHome(t);
  const hive = new HiveManager(() => home);
  const inj = await hive.ensureAgent(
    { id: 'worker-agy-job', name: 'Phyllis', provider: 'antigravity', role: 'temp', cwd: home },
    { initialTask: TASK }
  );
  const i = inj.args.indexOf('-i');
  assert.ok(i >= 0, 'agy takes its first prompt under -i');
  const prompt = inj.args[i + 1];
  assert.ok(prompt.includes('YOUR TASK NOW:'), 'the job is marked as the task');
  assert.ok(prompt.endsWith(TASK), 'the whole dispatch rides in, after the protocol');
  assert.ok(prompt.indexOf('YOUR TASK NOW:') > prompt.indexOf('YOU ARE A TEMP'), 'protocol first, task after');
});

test('without a task, and for every other provider, the first prompt is unchanged', async (t) => {
  const home = sandboxHome(t);
  const hive = new HiveManager(() => home);
  const bare = await hive.ensureAgent({ id: 'worker-agy-bare', name: 'Stanley', provider: 'antigravity', role: 'temp', cwd: home });
  const prompt = bare.args[bare.args.indexOf('-i') + 1];
  assert.ok(!prompt.includes('YOUR TASK NOW'), 'a lasting start or a restart gets no task line');

  // Codex takes its first prompt positionally: the task is not added there.
  const codex = await hive.ensureAgent(
    { id: 'worker-codex-job', name: 'Oscar', provider: 'codex', role: 'temp', cwd: home },
    { initialTask: TASK }
  );
  assert.ok(!codex.args.some((a) => a.includes(TASK)), 'codex keeps the typed dispatch');
});

test('a dispatch filed as read leaves nothing for a wake to type', async (t) => {
  const home = sandboxHome(t);
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'worker-agy-file', name: 'Kelly', provider: 'antigravity', role: 'temp', cwd: home }, { initialTask: TASK });
  const msg = hive.send({ to: 'worker-agy-file', conversation: 'worker-agy-file', act: 'request', subject: 'Kelly', body: TASK }, 'god');
  const inbox = path.join(home, 'hive', 'agents', 'worker-agy-file', 'inbox');
  assert.ok(fs.existsSync(path.join(inbox, `${msg.id}.json`)), 'the dispatch is filed in the inbox first');
  const settled = hive.settleInbox('worker-agy-file', Number.POSITIVE_INFINITY, new Set([msg.id]));
  assert.equal(settled.moved, 1);
  assert.deepEqual(hive.inbox('worker-agy-file').map((m) => m.id), [], 'no pending mail: no wake');
  assert.ok(fs.existsSync(path.join(inbox, '.done', `${msg.id}.json`)), 'kept, as read, for the record');
});
