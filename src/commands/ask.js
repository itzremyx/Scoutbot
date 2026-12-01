const { SlashCommandBuilder } = require('discord.js');
const ai = require('../ai');
const { fail, splitText, truncate, answerPayload } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ask')
    .setDescription('Ask the bot a question')
    .addStringOption((option) =>
      option.setName('question').setDescription('What do you want to ask?').setRequired(true).setMaxLength(1000),
    )
    .addAttachmentOption((option) =>
      option.setName('image').setDescription('Optional image for the bot to read').setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('effort')
        .setDescription('Reasoning effort for this answer (low/medium/high)')
        .setRequired(false)
        .addChoices(
          { name: 'low', value: 'low' },
          { name: 'medium', value: 'medium' },
          { name: 'high', value: 'high' },
        ),
    ),

  async execute(interaction) {
    await interaction.deferReply();
    const question = interaction.options.getString('question', true);
    const image = interaction.options.getAttachment('image');
    const imageUrls = image && (image.contentType?.startsWith('image/') || /\.(?:png|jpe?g|gif|webp|bmp|avif)(?:\?|$)/i.test(image.url ?? ''))
      ? [image.url]
      : [];
    if (image && !imageUrls.length) return fail(interaction, 'That attachment is not an image.');
    const effort = interaction.options.getString('effort');

    try {
      const answer = await ai.chat({
        channelId: interaction.channelId,
        guildId: interaction.guildId,
        botName: interaction.client.user.username,
        userId: interaction.user.id,
        speaker: interaction.user.username,
        question,
        imageUrls,
        effort,
      });
      const [first, ...rest] = splitText(answer, 1700);
      await interaction.editReply(answerPayload(`**Q:** ${truncate(question, 200)}\n\n${first}`));
      for (const part of rest) await interaction.followUp(answerPayload(part));
    } catch (err) {
      await fail(interaction, err.message);
    }
  },
};
