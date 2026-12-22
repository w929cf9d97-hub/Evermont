const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { branded } = require('../utils/embeds');
const { isAdministrator } = require('../utils/permissions');
const { audit } = require('../services/audit');
const { consume } = require('../utils/limiter');

const commands = [
  new SlashCommandBuilder().setName('appeal').setDescription('Submit an appeal for a moderation case'),
  new SlashCommandBuilder().setName('appeal-review').setDescription('Review a pending appeal')
    .addStringOption((o) => o.setName('appeal_id').setDescription('Appeal ID').setRequired(true))
    .addStringOption((o) => o.setName('decision').setDescription('Decision').addChoices({ name: 'Approve', value: 'approved' }, { name: 'Reject', value: 'rejected' }).setRequired(true))
    .addStringOption((o) => o.setName('notes').setDescription('Staff notes (shared with applicant)').setMaxLength(1000).setRequired(true)),
  new SlashCommandBuilder().setName('appeals').setDescription('List pending appeals for this server')
];

async function execute(interaction, { db, client }) {
  if (!interaction.guild) return interaction.reply({ content: 'Use appeals in the server where the case was issued.', ephemeral: true });
  if (interaction.commandName === 'appeal') {
    if (!consume(`${interaction.guild.id}:${interaction.user.id}:appeal`, 3, 60000)) {
      return interaction.reply({ content: 'Appeal rate limit reached. Please wait before submitting again.', ephemeral: true });
    }
    const { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
    const modal = new ModalBuilder().setCustomId('appeal:submit').setTitle('LIFE POINT | Submit appeal');
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('case_id').setLabel('Moderation case ID').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(40)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('explanation').setLabel('Why should this action be reconsidered?').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(2000))
    );
    return interaction.showModal(modal);
  }
  const staff = isAdministrator(interaction.member) || interaction.memberPermissions.has(PermissionFlagsBits.ModerateMembers);
  if (!staff) return interaction.reply({ content: 'Only authorized moderation staff can review appeals.', ephemeral: true });
  await interaction.deferReply({ ephemeral: true });
  if (interaction.commandName === 'appeals') {
    const rows = await db.query(
      "SELECT appeal_id,case_id,applicant_id,explanation,created_at FROM moderation_appeals WHERE guild_id=$1 AND status='pending' ORDER BY created_at ASC LIMIT 10",
      [interaction.guild.id]
    );
    return interaction.editReply({
      embeds: [branded('LIFE POINT | Pending appeals', rows.rows.length
        ? rows.rows.map((a) => `**${a.appeal_id}** · case \`${a.case_id}\` · <@${a.applicant_id}>\n${a.explanation.slice(0, 250)}`).join('\n\n')
        : 'There are no pending appeals.')],
    });
  }
  const appealId = interaction.options.getString('appeal_id').trim().toUpperCase();
  const decision = interaction.options.getString('decision');
  const notes = interaction.options.getString('notes');
  const updated = await db.query(
    `UPDATE moderation_appeals SET status=$3,staff_id=$4,staff_notes=$5,reviewed_at=NOW()
     WHERE appeal_id=$1 AND guild_id=$2 AND status='pending' RETURNING *`,
    [appealId, interaction.guild.id, decision, interaction.user.id, notes]
  );
  if (!updated.rowCount) return interaction.editReply({ content: 'Appeal not found, not pending, or it belongs to another server.' });
  const appeal = updated.rows[0];
  await audit(interaction.guild.id, interaction.user.id, 'appeal_reviewed', { appealId, decision });
  try {
    const applicant = await client.users.fetch(appeal.applicant_id);
    await applicant.send({ embeds: [branded(`LIFE POINT | Appeal ${decision}`, `Your appeal for case \`${appeal.case_id}\` was **${decision}**.\nStaff notes: ${notes}`)] });
  } catch (error) {
    console.warn(`[appeals] Applicant notification failed for ${appealId}:`, error.message);
  }
  return interaction.editReply({ embeds: [branded('LIFE POINT | Appeal reviewed', `Appeal \`${appealId}\` ${decision}. Applicant notification was attempted.`)] });
}

module.exports = { commands, execute };
