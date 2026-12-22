const { ChannelType, PermissionFlagsBits } = require('discord.js');
const {
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  VoiceConnectionStatus
} = require('@discordjs/voice');

const PREFIX = '!';
const JOIN_TIMEOUT_MS = 15000;

function parsePrefixCommand(content) {
  if (typeof content !== 'string' || !content.startsWith(PREFIX)) return null;
  const [name, ...args] = content.slice(PREFIX.length).trim().split(/\s+/);
  if (!name) return null;
  return { name: name.toLowerCase(), args: args.join(' ') };
}

function youtubeSearchUrl(query) {
  const url = new URL('https://www.youtube.com/results');
  url.searchParams.set('search_query', query);
  return url.toString();
}

function reply(message, content) {
  return message.reply({ content, allowedMentions: { parse: [] } });
}

async function handleMessage(message) {
  if (!message.guild || message.author.bot) return;
  const command = parsePrefixCommand(message.content);
  if (!command) return;

  if (command.name === 'help') {
    return reply(message, [
      '**LIFE POINT commands**',
      '`!play <song or search terms>` — get YouTube search results (opens YouTube; this bot does not stream audio)',
      '`!join` — join your current voice channel',
      '`!leave` — leave the voice channel',
      '`!ping` — check bot latency'
    ].join('\n'));
  }

  if (command.name === 'ping') {
    return reply(message, `Pong! Gateway latency: ${message.client.ws.ping} ms`);
  }

  if (command.name === 'play') {
    if (!command.args) return reply(message, 'Usage: `!play <song or search terms>`');
    if (command.args.length > 200) return reply(message, 'Search terms must be 200 characters or fewer.');
    return reply(message, `Open YouTube search results (this bot provides links, not audio streams):\n<${youtubeSearchUrl(command.args)}>`);
  }

  if (command.name === 'join') {
    const channel = message.member?.voice?.channel;
    if (!channel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)) {
      return reply(message, 'Join a voice channel first, then use `!join`.');
    }

    const botMember = message.guild.members.me;
    if (!botMember || !channel.permissionsFor(botMember)?.has(PermissionFlagsBits.Connect)) {
      return reply(message, 'I need the Connect permission for that voice channel.');
    }

    const current = getVoiceConnection(message.guild.id);
    if (current?.joinConfig.channelId === channel.id && current.state.status === VoiceConnectionStatus.Ready) {
      return reply(message, `I’m already connected to **${channel.name}**. Use \`!play\` for YouTube search links.`);
    }
    current?.destroy();

    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: message.guild.id,
      adapterCreator: message.guild.voiceAdapterCreator,
      selfDeaf: true
    });
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, JOIN_TIMEOUT_MS);
    } catch (error) {
      connection.destroy();
      console.error(`[message] Could not join voice channel ${channel.id}:`, error.message);
      return reply(message, 'I couldn’t connect to that voice channel. Check my Connect permission and try again.');
    }
    return reply(message, `Joined **${channel.name}**. Use \`!play\` for YouTube search links; I don’t stream audio.`);
  }

  if (command.name === 'leave') {
    const connection = getVoiceConnection(message.guild.id);
    if (!connection) return reply(message, 'I’m not connected to a voice channel.');
    connection.destroy();
    return reply(message, 'Left the voice channel.');
  }
}

module.exports = { handleMessage, parsePrefixCommand, youtubeSearchUrl };
