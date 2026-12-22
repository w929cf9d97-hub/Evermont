const { randomUUID } = require('node:crypto');
const { EmbedBuilder } = require('discord.js');
const { COLORS } = require('../utils/embeds');

async function createCase({ db, guildId, targetId, moderatorId, action, reason, scope = 'server', interactionId }) {
  const caseId = `LP-${randomUUID().slice(0, 8).toUpperCase()}`;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if (scope === 'global') {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [targetId]);
      const duplicate = await client.query(
        "SELECT case_id FROM moderation_cases WHERE target_id=$1 AND scope='global' AND action='ban' AND status IN ('pending','active') LIMIT 1",
        [targetId]
      );
      if (duplicate.rowCount) {
        const error = new Error(`An active or pending global ban already exists as case ${duplicate.rows[0].case_id}.`);
        error.code = 'GLOBAL_BAN_EXISTS';
        throw error;
      }
    }
    await client.query(
      `INSERT INTO moderation_cases(case_id,interaction_id,guild_id,target_id,moderator_id,action,reason,scope,status)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending')`,
      [caseId, interactionId || null, guildId, targetId, moderatorId, action, reason, scope]
    );
    await client.query(
      `INSERT INTO audit_logs(guild_id,actor_id,event,details)
       VALUES($1,$2,'moderation_case_created',$3::jsonb)`,
      [guildId, moderatorId, JSON.stringify({ caseId, targetId, action, reason, scope })]
    );
    if (scope === 'global') {
      await client.query(
        'INSERT INTO global_moderation_records(case_id,target_id,source_guild_id,moderator_id,reason) VALUES($1,$2,$3,$4,$5)',
        [caseId, targetId, guildId, moderatorId, reason]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return {
    caseId,
    guildId,
    targetId,
    moderatorId,
    action,
    reason,
    scope,
    async finish(status, enforcementStatus = {}) {
      await db.query(
        'UPDATE moderation_cases SET status=$2,enforcement_status=$3::jsonb WHERE case_id=$1',
        [caseId, status, JSON.stringify(enforcementStatus)]
      );
      await db.query(
        `INSERT INTO audit_logs(guild_id,actor_id,event,details)
         VALUES($1,$2,'moderation_case_finished',$3::jsonb)`,
        [guildId, moderatorId, JSON.stringify({ caseId, status })]
      );
    }
  };
}

async function enforceGlobalBan({ db, client, guild, targetId, reason, result }) {
  const eligible = await db.query(
    'SELECT guild_id,name FROM servers WHERE registered=TRUE AND global_bans_enabled=TRUE ORDER BY guild_id'
  );
  const outcomes = [];
  for (const server of eligible.rows) {
    const attempt = {
      guildId: server.guild_id,
      guildName: server.name || server.guild_id,
      status: 'pending',
      details: ''
    };
    const inserted = await db.query(
      `INSERT INTO global_enforcement_attempts(case_id,guild_id,status,details)
       VALUES($1,$2,'pending','') ON CONFLICT(case_id,guild_id) DO NOTHING RETURNING id`,
      [result.caseId, server.guild_id]
    );
    if (!inserted.rowCount) {
      const previous = await db.query(
        'SELECT status,details FROM global_enforcement_attempts WHERE case_id=$1 AND guild_id=$2',
        [result.caseId, server.guild_id]
      );
      if (previous.rows[0]?.status !== 'pending') {
        attempt.status = previous.rows[0].status;
        attempt.details = previous.rows[0].details;
        outcomes.push(attempt);
        continue;
      }
    }
    const persist = async () => db.query(
      'UPDATE global_enforcement_attempts SET status=$3,details=$4,attempted_at=NOW() WHERE case_id=$1 AND guild_id=$2',
      [result.caseId, server.guild_id, attempt.status, attempt.details]
    );
    const cachedGuild = client.guilds.cache.get(server.guild_id);
    if (!cachedGuild) {
      attempt.status = 'skipped';
      attempt.details = 'Bot is not present or server is unavailable';
    } else if (!cachedGuild.members.me?.permissions.has('BanMembers')) {
      attempt.status = 'failed';
      attempt.details = 'Bot lacks Ban Members permission';
    } else {
      let alreadyBanned = false;
      try {
        await cachedGuild.bans.fetch(targetId);
        alreadyBanned = true;
      } catch (error) {
        if (error.code !== 10026 && !/unknown ban/i.test(error.message)) {
          attempt.status = 'failed';
          attempt.details = `Could not verify existing ban: ${error.message}`.slice(0, 500);
        }
      }
      if (alreadyBanned) {
        attempt.status = 'success';
        attempt.details = 'Ban already present; enforcement recovered without repeating the action';
      } else if (attempt.status !== 'failed') {
        try {
          await cachedGuild.members.ban(targetId, { reason: `LIFE POINT global case ${result.caseId}: ${reason}` });
          attempt.status = 'success';
          attempt.details = '';
        } catch (error) {
          attempt.status = 'failed';
          attempt.details = error.message.slice(0, 500);
        }
      }
    }
    try {
      await persist();
      if (cachedGuild) await notifyCase(client, db, cachedGuild, result, attempt.status, attempt.details);
    } catch (error) {
      console.error(`[global] Could not persist enforcement attempt for ${attempt.guildId}:`, error.message);
      attempt.details = `${attempt.details}${attempt.details ? '; ' : ''}Could not persist attempt status`;
    }
    outcomes.push(attempt);
  }
  return outcomes;
}

async function recoverPendingGlobalBans({ db, client }) {
  const pending = await db.query(
    `SELECT c.case_id,c.guild_id,c.target_id,c.moderator_id,c.reason
     FROM moderation_cases c JOIN servers s ON s.guild_id=c.guild_id
     WHERE c.scope='global' AND c.action='ban' AND c.status='pending'
       AND s.registered=TRUE AND s.global_bans_enabled=TRUE
     ORDER BY c.created_at`
  );
  for (const row of pending.rows) {
    const result = {
      caseId: row.case_id, guildId: row.guild_id, targetId: row.target_id,
      moderatorId: row.moderator_id, action: 'ban', reason: row.reason, scope: 'global'
    };
    try {
      const enforcement = await enforceGlobalBan({
        db, client, guild: client.guilds.cache.get(row.guild_id), targetId: row.target_id, reason: row.reason, result
      });
      const successes = enforcement.filter((attempt) => attempt.status === 'success').length;
      await db.query(
        'UPDATE moderation_cases SET status=$2,enforcement_status=$3::jsonb WHERE case_id=$1 AND status=$4',
        [row.case_id, successes ? 'active' : 'failed', JSON.stringify(enforcement), 'pending']
      );
      console.info(`[global] Recovered case ${row.case_id}: ${successes}/${enforcement.length} successful`);
    } catch (error) {
      console.error(`[global] Failed to recover case ${row.case_id}:`, error.message);
    }
  }
}

async function notifyCase(client, db, guild, moderationCase, outcome, errorText = '') {
  try {
    const config = await db.query(
      'SELECT log_channel_id,notifications_enabled,case_logging_enabled FROM server_config WHERE guild_id=$1',
      [guild.id]
    );
    const row = config.rows[0];
    if (!row?.log_channel_id || !row.notifications_enabled || !row.case_logging_enabled) return;
    const channel = guild.channels.cache.get(row.log_channel_id);
    if (!channel?.isTextBased()) return;
    const embed = new EmbedBuilder()
      .setColor(outcome === 'success' ? COLORS.success : outcome === 'failed' ? COLORS.error : COLORS.warning)
      .setTitle(`LIFE POINT | ${moderationCase.action}`)
      .addFields(
        { name: 'Case', value: `\`${moderationCase.caseId}\``, inline: true },
        { name: 'Server', value: `${guild.name} (\`${guild.id}\`)`, inline: true },
        { name: 'Target', value: `<@${moderationCase.targetId}> (\`${moderationCase.targetId}\`)`, inline: true },
        { name: 'Moderator', value: `<@${moderationCase.moderatorId}>`, inline: true },
        { name: 'Reason', value: moderationCase.reason.slice(0, 1024) },
        { name: 'Enforcement', value: `${outcome}${errorText ? `: ${errorText}` : ''}`.slice(0, 1024) }
      )
      .setTimestamp()
      .setFooter({ text: 'LIFE POINT • Global Moderation Network' });
    const message = await channel.send({ embeds: [embed] });
    await db.query(
      'INSERT INTO moderation_notifications(guild_id,case_id,channel_id,event,delivery_status) VALUES($1,$2,$3,$4,$5)',
      [guild.id, moderationCase.caseId, channel.id, moderationCase.action, 'delivered']
    );
    return message;
  } catch (error) {
    try {
      await db.query(
        'INSERT INTO moderation_notifications(guild_id,case_id,channel_id,event,delivery_status,error) VALUES($1,$2,$3,$4,$5,$6)',
        [guild.id, moderationCase.caseId, null, moderationCase.action, 'failed', error.message.slice(0, 500)]
      );
    } catch (recordError) {
      console.error(`[logs] Could not persist delivery failure for ${moderationCase.caseId}:`, recordError.message);
    }
    console.error(`[logs] Failed to deliver case ${moderationCase.caseId} to ${guild.id}:`, error.message);
  }
}

module.exports = { createCase, enforceGlobalBan, recoverPendingGlobalBans, notifyCase };
