import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

// Start the real listener twice to verify the same SQLite volume, not just an in-memory app.
test('VPS login, static assets, origin checks, enrollment, budgeting and restart', async () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'agy-budget-test-')),
    db = join(dir, 'family.db');
  const env = {
    ...process.env,
    APP_ROOT: cwd,
    DB_PATH: db,
    PORT: '0',
    LISTEN_HOST: '127.0.0.1',
    PUBLIC_ORIGIN: 'https://family.example.test',
  };
  const entry = 'apps/worker/dist/vps.mjs',
    email = 'owner@example.test';
  const secret = execFileSync(process.execPath, [entry, '--login', email], {
    cwd,
    env,
    encoding: 'utf8',
  }).trim();
  const auth = 'Basic ' + Buffer.from(email + ':' + secret).toString('base64');
  let child, url;
  const start = async () => {
    child = spawn(process.execPath, [entry], { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] });
    const lines = createInterface({ input: child.stdout });
    for await (const line of lines) {
      const port = /listening on port (\d+)/.exec(line)?.[1];
      if (port) {
        url = 'http://127.0.0.1:' + port;
        break;
      }
    }
    assert.ok(url, 'server must report its port');
  };
  const stop = async () => {
    if (child && child.exitCode === null) {
      const done = once(child, 'exit');
      child.kill();
      await done;
    }
  };
  const api = (path, method = 'GET', body, authorization = auth, origin = env.PUBLIC_ORIGIN) =>
    fetch(url + '/api/v1/' + path, {
      method,
      headers: { Origin: origin, Authorization: authorization, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    await start();
    assert.match(await (await fetch(url + '/')).text(), /<div id="app">/);
    assert.equal((await api('dashboard/me', 'GET', undefined, '')).status, 401);
    const { member } = await (await api('dashboard/me')).json();
    assert.equal(member.role, 'admin');
    assert.equal(
      (
        await api(
          'dashboard/budgets/presence',
          'PUT',
          { heartbeat_seconds: 30, offline_seconds: 90 },
          auth,
          'https://elsewhere.example.test',
        )
      ).status,
      403,
    );
    const bind = await api('dashboard/enrollments', 'POST', { member_id: member.id });
    assert.equal(bind.status, 201);
    const { code } = await bind.json();
    const enroll = await api(
      'agent/enroll',
      'POST',
      { code, agent_version: '0.4.0', platform: 'windows-x64', device_label: 'Test PC' },
      '',
    );
    assert.equal(enroll.status, 201);
    const device = 'Bearer ' + (await enroll.json()).device_token,
      now = Date.now();
    const beat = await api(
      'agent/heartbeat',
      'POST',
      {
        agent_version: '0.4.0',
        notifications_enabled: false,
        pending_events: 0,
        quota_status: 'ok',
        quota: [
          {
            bucket_id: 'gemini-5h',
            remaining_ppm: 950000,
            reset_at_ms: now + 3600000,
            observed_at_ms: now,
          },
        ],
        collector: {
          hook_state: 'disabled',
          last_scan_at_ms: now,
          sessions: 0,
          read_errors: 0,
          native_errors: 0,
          malformed_lines: 0,
        },
      },
      device,
    );
    assert.equal(beat.status, 200);
    assert.equal((await beat.json()).heartbeat_seconds, 60);
    const save = await api('dashboard/budgets', 'PUT', {
      bucket: 'gemini-5h',
      when: 'now',
      base_revision: 0,
      rule: {
        mode: 'equal',
        allocation: [{ id: member.id, value: 1 }],
        reserve_bp: 0,
        warn_bp: 8000,
        action: 'block',
        capacity_micro: 10000,
        hold_micro: 10000,
      },
    });
    assert.equal(save.status, 200);
    const call = {
      family: 'gemini',
      request_key: 'a'.repeat(64),
      session_key: 'b'.repeat(64),
      first_step: 0,
    };
    assert.equal(
      (await (await api('agent/budget/check', 'POST', call, device)).json()).allow,
      true,
    );
    await stop();
    url = null;
    await start();
    assert.equal(
      (await (await api('agent/budget/check', 'POST', call, device)).json()).allow,
      true,
    );
    assert.equal(
      (
        await (
          await api('agent/budget/check', 'POST', { ...call, request_key: 'c'.repeat(64) }, device)
        ).json()
      ).allow,
      false,
    );
    const view = await (await api('dashboard/budgets')).json();
    assert.equal(view.devices[0].hook_state, 'disabled');
    assert.equal(view.rows.find((r) => r.bucket === 'gemini-5h').held, 10000);
  } finally {
    await stop();
    for (const suffix of ['', '-shm', '-wal']) rmSync(db + suffix, { force: true });
    rmdirSync(dir);
  }
});
