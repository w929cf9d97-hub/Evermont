const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../src/config');
const { isAdministrator, hasHighCommandRole, hierarchyCheck } = require('../src/utils/permissions');
const { consume } = require('../src/utils/limiter');
const { enforceGlobalBan } = require('../src/services/moderation');
const { commandModules, commandHandlers } = require('../src/events/interactionCreate');
const {
  handleMessage,
  isSupportedAudioAttachment,
  parsePrefixCommand,
  parseVolume
} = require('../src/events/messageCreate');

test('prefix parser and volume validation handle valid and invalid input', () => {
  assert.deepEqual(parsePrefixCommand('!VOL 500'), {
    name: 'vol',
    args: '500'
  });
  assert.equal(parsePrefixCommand('vol 50'), null);
  assert.equal(parsePrefixCommand('!'), null);
  assert.equal(parseVolume('0'), 0);
  assert.equal(parseVolume('500'), 500);
  assert.equal(parseVolume('501'), null);
  assert.equal(parseVolume('-1'), null);
  assert.equal(parseVolume('100.5'), null);
});

test('audio attachment validation accepts only supported Discord audio files', () => {
  const attachment = {
    name: 'licensed-track.mp3',
    url: 'https://cdn.discordapp.com/attachments/123/456/track.mp3',
    contentType: 'audio/mpeg',
    size: 1024
  };
  assert.equal(isSupportedAudioAttachment(attachment), true);
  assert.equal(isSupportedAudioAttachment({ ...attachment, url: 'https://example.com/track.mp3' }), false);
  assert.equal(isSupportedAudioAttachment({ ...attachment, name: 'video.mp4' }), false);
  assert.equal(isSupportedAudioAttachment({ ...attachment, size: 26 * 1024 * 1024 }), false);
});

test('!play requires an audio attachment and never accepts a YouTube URL as audio', async () => {
  let response;
  const message = {
    guild: { id: 'guild-1' },
    author: { bot: false },
    content: '!play https://youtube.com/watch?v=example',
    attachments: { first: () => undefined },
    reply: async (value) => { response = value; }
  };
  await handleMessage(message);
  assert.match(response.content, /Attach exactly one audio file/);
  assert.match(response.content, /YouTube links are not streamed/);
  assert.deepEqual(response.allowedMentions, { parse: [] });
});

test('announcement command refuses non-administrators before database access', async () => {
  let response;
  const message = {
    guild: { id: 'guild-1' },
    author: { bot: false },
    member: { permissions: { has: () => false } },
    content: '!announce hello',
    reply: async (value) => { response = value; }
  };
  await handleMessage(message, {
    db: { query: async () => { throw new Error('Database must not be queried'); } }
  });
  assert.match(response.content, /Only a server administrator/);
});

test('configuration requires secrets and returns the deployment settings', () => {
  assert.throws(() => loadConfig({}), /DISCORD_TOKEN, DATABASE_URL/);
  assert.deepEqual(loadConfig({
    DISCORD_TOKEN: 'token',
    DISCORD_CLIENT_ID: 'client',
    DATABASE_URL: 'postgres://localhost/life_point'
  }), {
    token: 'token',
    clientId: 'client',
    databaseUrl: 'postgres://localhost/life_point',
    nodeEnv: 'development'
  });
});

test('configuration accepts common host aliases and PostgreSQL parts', () => {
  assert.deepEqual(loadConfig({
    BOT_TOKEN: 'bot-token',
    DATABASE_PRIVATE_URL: 'postgres://db.example/life_point'
  }), {
    token: 'bot-token',
    clientId: undefined,
    databaseUrl: 'postgres://db.example/life_point',
    nodeEnv: 'development'
  });
  assert.equal(loadConfig({
    DISCORD_BOT_TOKEN: 'bot-token',
    PGHOST: 'db.example',
    PGUSER: 'life point',
    PGPASSWORD: 'secret',
    PGDATABASE: 'life_point'
  }).databaseUrl, 'postgres://life%20point:secret@db.example:5432/life_point');
});

test('administration, configured high-command roles, and target hierarchy are checked', () => {
  const admin = { permissions: { has: () => true } };
  assert.equal(isAdministrator(admin), true);
  const member = { roles: { cache: { has: (id) => id === 'staff-role' } } };
  assert.equal(hasHighCommandRole(member, 'ban', [{ role_id: 'staff-role', command: 'ban' }]), true);
  assert.equal(hasHighCommandRole(member, 'kick', [{ role_id: 'staff-role', command: 'ban' }]), false);
  const guild = { ownerId: 'owner', members: { me: { roles: { highest: { position: 10 } } } } };
  const moderator = { id: 'mod', roles: { highest: { position: 5 } } };
  const target = { id: 'target', roles: { highest: { position: 5 } } };
  assert.match(hierarchyCheck(guild, moderator, target), /above the target/);
  target.roles.highest.position = 4;
  assert.equal(hierarchyCheck(guild, moderator, target), null);
});

test('moderation rate limiter rejects excess actions in the active window', () => {
  const key = `test:${Date.now()}`;
  for (let i = 0; i < 5; i += 1) assert.equal(consume(key, 5, 60000), true);
  assert.equal(consume(key, 5, 60000), false);
});

test('global enforcement reports missing bot permissions and unavailable servers accurately', async () => {
  const queries = [];
  const db = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes('SELECT guild_id,name FROM servers')) {
        return { rows: [{ guild_id: 'guild-no-ban', name: 'No Ban Permission' }, { guild_id: 'not-cached', name: 'Unavailable' }] };
      }
      if (sql.includes('SELECT status,details FROM global_enforcement_attempts')) return { rowCount: 0, rows: [] };
      if (sql.includes('INSERT INTO global_enforcement_attempts')) return { rowCount: 1, rows: [{ id: 1 }] };
      if (sql.includes('UPDATE global_enforcement_attempts')) return { rowCount: 1, rows: [] };
      if (sql.includes('SELECT log_channel_id,notifications_enabled,case_logging_enabled')) return { rows: [{ log_channel_id: null }] };
      throw new Error(`Unexpected query: ${sql}`);
    }
  };
  const guild = {
    id: 'guild-no-ban',
    members: { me: { permissions: { has: () => false } } }
  };
  const client = { guilds: { cache: new Map([[guild.id, guild]]) } };
  const result = await enforceGlobalBan({
    db, client, guild, targetId: 'user-id', reason: 'test',
    result: { caseId: 'LP-TEST000' }
  });
  assert.deepEqual(result.map((item) => item.status), ['failed', 'skipped']);
  assert.match(result[0].details, /Ban Members/);
  assert.match(result[1].details, /not present/);
  assert.equal(queries.filter((entry) => entry.sql.includes('INSERT INTO global_enforcement_attempts')).length, 2);
});

test('global enforcement does not repeat a previously recorded server attempt', async () => {
  let banCalls = 0;
  const db = {
    async query(sql) {
      if (sql.includes('SELECT guild_id,name FROM servers')) return { rows: [{ guild_id: 'guild-1', name: 'Guild' }] };
      if (sql.includes('INSERT INTO global_enforcement_attempts')) return { rowCount: 0, rows: [] };
      if (sql.includes('SELECT status,details FROM global_enforcement_attempts')) return { rowCount: 1, rows: [{ status: 'success', details: '' }] };
      throw new Error(`Unexpected query: ${sql}`);
    }
  };
  const guild = {
    id: 'guild-1',
    members: {
      me: { permissions: { has: () => true } },
      ban: async () => { banCalls += 1; }
    }
  };
  const result = await enforceGlobalBan({
    db, client: { guilds: { cache: new Map([[guild.id, guild]]) } }, guild,
    targetId: 'user-id', reason: 'test', result: { caseId: 'LP-TEST001' }
  });
  assert.equal(banCalls, 0);
  assert.equal(result[0].status, 'success');
});

test('all required application commands are registered once with handlers', () => {
  const names = commandModules.flatMap((module) => module.commands.map((command) => command.name));
  const required = [
    'help','ping','bot-info','server-info','user-info','moderation-history','lookup','appeal',
    'high-commands-ranks','mod-settings','mod-logs','staff-ranks','command-settings','global-settings',
    'ban','unban','timeout','untimeout','kick','disconnect'
  ];
  for (const name of required) assert.ok(names.includes(name), `missing /${name}`);
  assert.equal(names.length, new Set(names).size);
  for (const name of names) assert.equal(typeof commandHandlers.get(name), 'function', `no handler for /${name}`);
  for (const module of commandModules) {
    for (const command of module.commands) {
      const options = command.toJSON().options || [];
      let optionalSeen = false;
      for (const option of options) {
        if (!option.required) optionalSeen = true;
        else assert.equal(optionalSeen, false, `/${command.name}: required option ${option.name} follows an optional option`);
      }
    }
  }
});

test('migration declares durable case, network, permission, and appeals structures', () => {
  const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/001_initial.sql'), 'utf8');
  for (const table of [
    'servers', 'server_config', 'staff_ranks', 'staff_permissions', 'high_command_roles',
    'moderation_cases', 'global_moderation_records', 'global_enforcement_attempts',
    'moderation_appeals', 'moderation_notifications', 'audit_logs'
  ]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
  }
  assert.match(sql, /UNIQUE\(case_id, guild_id\)/);
  assert.match(sql, /interaction_id TEXT UNIQUE/);
});

test('announcement migration adds only the channel destination', () => {
  const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/002_announcement_channel.sql'), 'utf8');
  assert.match(sql, /ADD COLUMN IF NOT EXISTS announcement_channel_id TEXT/);
});
