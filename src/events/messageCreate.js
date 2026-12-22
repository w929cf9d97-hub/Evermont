const { createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  NoSubscriberBehavior,
  VoiceConnectionStatus
} = require('@discordjs/voice');
const { ensureGuild } = require('./guildCreate');
const { isAdministrator } = require('../utils/permissions');

const PREFIX = '!';
const JOIN_TIMEOUT_MS = 15000;
const AUDIO_MAX_BYTES = 25 * 1024 * 1024;
const AUDIO_EXTENSIONS = new Set(['.aac', '.flac', '.m4a', '.mp3', '.oga', '.ogg', '.opus', '.wav']);
const DISCORD_CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const activePlaybacks = new Map();

function parsePrefixCommand(content) {
  if (typeof content !== 'string' || !content.startsWith(PREFIX)) return null;
  const [name, ...args] = content.slice(PREFIX.length).trim().split(/\s+/);
  if (!name) return null;
  return { name: name.toLowerCase(), args: args.join(' ') };
}

function parseVolume(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,2})$/.test(value)) return null;
  const volume = Number(value);
  return volume <= 500 ? volume : null;
}

function isSupportedAudioAttachment(attachment) {
  if (!attachment || typeof attachment.name !== 'string' || typeof attachment.url !== 'string') return false;
  const extension = path.extname(attachment.name).toLowerCase();
  if (!AUDIO_EXTENSIONS.has(extension) || !attachment.contentType?.startsWith('audio/')) return false;
  if (!Number.isInteger(attachment.size) || attachment.size <= 0 || attachment.size > AUDIO_MAX_BYTES) return false;
  try {
    return DISCORD_CDN_HOSTS.has(new URL(attachment.url).hostname);
  } catch {
    return false;
  }
}

function reply(message, content) {
  return message.reply({ content, allowedMentions: { parse: [] } });
}

async function removeTempDirectory(directory) {
  try {
    await fs.rm(directory, { recursive: true, force: true });
  } catch (error) {
    console.error('[audio] Could not remove temporary audio file:', error.message);
  }
}

async function downloadAudioAttachment(attachment) {
  if (!isSupportedAudioAttachment(attachment)) {
    throw new Error('Attach one supported audio file from Discord (25 MB maximum).');
  }

  const extension = path.extname(attachment.name).toLowerCase();
  const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'life-point-audio-'));
  const filePath = path.join(tempDirectory, `track${extension}`);
  try {
    let response;
    try {
      response = await fetch(attachment.url, {
        redirect: 'error',
        signal: AbortSignal.timeout(20000)
      });
    } catch {
      throw new Error('Could not download the audio attachment from Discord.');
    }
    if (!response.ok || !response.body) {
      throw new Error(`Discord audio download failed with HTTP ${response.status}.`);
    }
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > AUDIO_MAX_BYTES) {
      throw new Error('Audio attachments must be 25 MB or smaller.');
    }

    let totalBytes = 0;
    const sizeLimit = new Transform({
      transform(chunk, encoding, callback) {
        totalBytes += chunk.length;
        if (totalBytes > AUDIO_MAX_BYTES) callback(new Error('Audio attachments must be 25 MB or smaller.'));
        else callback(null, chunk);
      }
    });
    try {
      await pipeline(
        Readable.fromWeb(response.body),
        sizeLimit,
        createWriteStream(filePath, { flags: 'wx' })
      );
    } catch {
      throw new Error('Could not safely save the audio attachment.');
    }
    if (totalBytes === 0) throw new Error('The audio attachment is empty.');
    return { filePath, tempDirectory };
  } catch (error) {
    await removeTempDirectory(tempDirectory);
    throw error;
  }
}

function voiceChannelError(message, needsSpeak = false) {
  const channel = message.member?.voice?.channel;
  if (!channel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)) {
    return { error: 'Join a voice channel first, then use this command.' };
  }
  const botMember = message.guild.members.me;
  if (!botMember) return { error: 'I could not verify my voice permissions in this server.' };
  const permissions = channel.permissionsFor(botMember);
  if (!permissions?.has(PermissionFlagsBits.Connect)) {
    return { error: 'I need the Connect permission for that voice channel.' };
  }
  if (needsSpeak && !permissions.has(PermissionFlagsBits.Speak)) {
    return { error: 'I need the Speak permission to play audio in that voice channel.' };
  }
  if (needsSpeak && channel.type === ChannelType.GuildStageVoice) {
    return { error: 'Audio playback is not supported in Stage channels; use a standard voice channel.' };
  }
  return { channel };
}

async function connectToMemberChannel(message, needsSpeak = false) {
  const check = voiceChannelError(message, needsSpeak);
  if (check.error) return check;

  let connection = getVoiceConnection(message.guild.id);
  if (connection?.joinConfig.channelId === check.channel.id &&
      connection.state.status === VoiceConnectionStatus.Ready) {
    return { channel: check.channel, connection };
  }
  connection?.destroy();

  connection = joinVoiceChannel({
    channelId: check.channel.id,
    guildId: message.guild.id,
    adapterCreator: message.guild.voiceAdapterCreator,
    selfDeaf: false
  });
  try {
    await entersState(connection, VoiceConnectionStatus.Ready, JOIN_TIMEOUT_MS);
    return { channel: check.channel, connection };
  } catch (error) {
    connection.destroy();
    console.error(`[message] Could not join voice channel ${check.channel.id}:`, error.message);
    return { error: 'I could not connect. Check my Connect permission and try again.' };
  }
}

async function clearPlayback(guildId, expectedPlayback) {
  const playback = activePlaybacks.get(guildId);
  if (!playback || (expectedPlayback && playback !== expectedPlayback)) return false;
  activePlaybacks.delete(guildId);
  playback.player.stop(true);
  await removeTempDirectory(playback.tempDirectory);
  return true;
}

function canControlVoice(message) {
  if (isAdministrator(message.member)) return true;
  const botChannelId = message.guild.members.me?.voice?.channelId
    || getVoiceConnection(message.guild.id)?.joinConfig.channelId;
  return Boolean(botChannelId && message.member?.voice?.channelId === botChannelId);
}

async function configureAnnouncementChannel(message, args, db) {
  if (!isAdministrator(message.member)) return reply(message, 'Only a server administrator can configure the announcement channel.');
  if (!db) return reply(message, 'Database access is unavailable. Please try again later.');

  await ensureGuild(message.guild, db);
  if (!args) {
    const result = await db.query('SELECT announcement_channel_id FROM server_config WHERE guild_id=$1', [message.guild.id]);
    const channelId = result.rows[0]?.announcement_channel_id;
    return reply(message, channelId ? `Announcement channel: <#${channelId}>` : 'No announcement channel is configured. Use `!announce-channel #channel`.');
  }
  if (args.toLowerCase() === 'off') {
    await db.query('UPDATE server_config SET announcement_channel_id=NULL,updated_at=NOW() WHERE guild_id=$1', [message.guild.id]);
    return reply(message, 'Announcement channel cleared.');
  }

  const channelId = message.mentions.channels.first()?.id || args.match(/^<?#?(\d{17,20})>?$/)?.[1];
  if (!channelId) return reply(message, 'Usage: `!announce-channel #channel` or `!announce-channel off`.');
  const channel = await message.guild.channels.fetch(channelId);
  if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
    return reply(message, 'Choose a text or announcement channel in this server.');
  }
  const botMember = message.guild.members.me;
  if (!botMember) return reply(message, 'I could not verify my permissions in that channel.');
  const permissions = channel.permissionsFor(botMember);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.SendMessages)) {
    return reply(message, 'I need View Channel and Send Messages permissions in that channel.');
  }
  await db.query('UPDATE server_config SET announcement_channel_id=$2,updated_at=NOW() WHERE guild_id=$1', [
    message.guild.id,
    channel.id
  ]);
  return reply(message, `Announcements will be posted in <#${channel.id}>. Mentions will not notify users.`);
}

async function sendAnnouncement(message, text, db) {
  if (!isAdministrator(message.member)) return reply(message, 'Only a server administrator can send announcements.');
  if (!text || text.length > 1800) return reply(message, 'Usage: `!announce <message>` (up to 1,800 characters).');
  if (!db) return reply(message, 'Database access is unavailable. Please try again later.');

  const result = await db.query('SELECT announcement_channel_id FROM server_config WHERE guild_id=$1', [message.guild.id]);
  const channelId = result.rows[0]?.announcement_channel_id;
  if (!channelId) return reply(message, 'Set an announcement channel first with `!announce-channel #channel`.');
  const channel = await message.guild.channels.fetch(channelId);
  if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
    return reply(message, 'The configured announcement channel is unavailable. Set it again with `!announce-channel #channel`.');
  }
  const botMember = message.guild.members.me;
  if (!botMember) return reply(message, 'I could not verify my permissions in the configured announcement channel.');
  const permissions = channel.permissionsFor(botMember);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.SendMessages)) {
    return reply(message, 'I need View Channel and Send Messages permissions in the configured announcement channel.');
  }
  await channel.send({ content: `📣 ${text}`, allowedMentions: { parse: [] } });
  return reply(message, `Announcement posted in <#${channel.id}>. No users were pinged.`);
}

async function handleMessage(message, { db } = {}) {
  if (!message.guild || message.author.bot) return;
  const command = parsePrefixCommand(message.content);
  if (!command) return;

  if (command.name === 'help') {
    return reply(message, [
      '**LIFE POINT commands**',
      '`!play` with one audio attachment — play audio you own or are licensed to use',
      '`!vol [0-500]` — view or set playback volume (over 100 may distort)',
      '`!pause`, `!resume`, `!stop` — control playback',
      '`!join`, `!leave` — manage the voice connection',
      '`!announce-channel #channel`, `!announce-channel off` — admin-only destination setup',
      '`!announce <message>` — post to that channel (admin only; no pings)',
      '`!ping` — check bot latency'
    ].join('\n'));
  }

  if (command.name === 'ping') {
    return reply(message, `Pong! Gateway latency: ${message.client.ws.ping} ms`);
  }

  if (command.name === 'announce-channel') return configureAnnouncementChannel(message, command.args, db);
  if (command.name === 'announce') return sendAnnouncement(message, command.args, db);

  if (command.name === 'join') {
    const result = await connectToMemberChannel(message);
    if (result.error) return reply(message, result.error);
    return reply(message, `Joined **${result.channel.name}**.`);
  }

  if (command.name === 'leave') {
    const connection = getVoiceConnection(message.guild.id);
    if (!connection) return reply(message, 'I’m not connected to a voice channel.');
    if (!canControlVoice(message)) return reply(message, 'Join my voice channel first, or ask a server administrator to disconnect me.');
    await clearPlayback(message.guild.id);
    connection.destroy();
    return reply(message, 'Left the voice channel.');
  }

  if (command.name === 'play') {
    if (message.attachments.size !== 1) {
      return reply(message, 'Attach exactly one audio file to `!play`. YouTube links are not streamed.');
    }
    const attachment = message.attachments.first();
    if (!attachment) return reply(message, 'Attach one audio file to `!play`. YouTube links are not streamed.');
    if (!isSupportedAudioAttachment(attachment)) {
      return reply(message, 'Attach an audio file (MP3, WAV, OGG/Opus, M4A, AAC, or FLAC), up to 25 MB.');
    }
    const voice = await connectToMemberChannel(message, true);
    if (voice.error) return reply(message, voice.error);

    let downloaded;
    try {
      downloaded = await downloadAudioAttachment(attachment);
    } catch (error) {
      return reply(message, error.message);
    }
    await clearPlayback(message.guild.id);

    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Stop } });
    try {
      const resource = createAudioResource(downloaded.filePath, { inlineVolume: true });
      if (!resource.volume) throw new Error('Volume controls are unavailable for this audio format.');
      resource.volume.setVolume(1);
      const playback = { player, resource, tempDirectory: downloaded.tempDirectory };
      activePlaybacks.set(message.guild.id, playback);
      player.once(AudioPlayerStatus.Idle, () => {
        clearPlayback(message.guild.id, playback).catch((error) => {
          console.error(`[audio] Could not clean up completed playback in guild ${message.guild.id}:`, error.message);
        });
      });
      player.on('error', (error) => {
        console.error(`[audio] Playback failed in guild ${message.guild.id}:`, error.message);
        clearPlayback(message.guild.id, playback).catch((cleanupError) => {
          console.error(`[audio] Could not clean up failed playback in guild ${message.guild.id}:`, cleanupError.message);
        });
      });
      voice.connection.subscribe(player);
      player.play(resource);
    } catch (error) {
      await removeTempDirectory(downloaded.tempDirectory);
      throw error;
    }
    return reply(message, 'Playing the uploaded audio. Only use files you own or are licensed to use.');
  }

  if (['vol', 'pause', 'resume', 'stop'].includes(command.name)) {
    if (!canControlVoice(message)) return reply(message, 'Join my voice channel first, or ask a server administrator to control playback.');
    const playback = activePlaybacks.get(message.guild.id);
    if (!playback) return reply(message, 'Nothing is playing.');

    if (command.name === 'vol') {
      if (!command.args) return reply(message, `Current volume: ${Math.round(playback.resource.volume.volume * 100)}%.`);
      const volume = parseVolume(command.args);
      if (volume === null) return reply(message, 'Volume must be a whole number from 0 to 500.');
      playback.resource.volume.setVolume(volume / 100);
      return reply(message, `Volume set to ${volume}%. Values above 100% may distort.`);
    }
    if (command.name === 'pause') {
      return reply(message, playback.player.pause() ? 'Playback paused.' : 'Playback could not be paused.');
    }
    if (command.name === 'resume') {
      return reply(message, playback.player.unpause() ? 'Playback resumed.' : 'Playback could not be resumed.');
    }
    await clearPlayback(message.guild.id);
    return reply(message, 'Playback stopped.');
  }
}

module.exports = {
  handleMessage,
  isSupportedAudioAttachment,
  parsePrefixCommand,
  parseVolume
};
