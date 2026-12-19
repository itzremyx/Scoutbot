const PROCESS_STARTED_AT = Date.now();
const { MessageFlags, Client, Events, GatewayIntentBits, Partials } = require('discord.js');
const config = require('./src/config');
const loader = require('./src/loader');
const logs = require('./src/logs');
const migrate = require('./src/migrate');
const giveaways = require('./src/giveaways');
const levels = require('./src/levels');
const chat = require('./src/chat');
const automod = require('./src/automod');
const updates = require('./src/updates');
const botrepo = require('./src/botrepo');
const presence = require('./src/presence');
const stickies = require('./src/stickies');
const reminders = require('./src/reminders');
const errors = require('./src/errors');
const databackup = require('./src/databackup');
const autorole = require('./src/autorole');
const welcome = require('./src/welcome');
const snipe = require('./src/snipe');
const digest = require('./src/digest');
const raid = require('./src/raid');
const afk = require('./src/afk');
const tickets = require('./src/tickets');
const health = require('./src/health');
const statusboard = require('./src/statusboard');
const voiceMod = require('./src/voice-mod');
const antinuke = require('./src/antinuke');
const alts = require('./src/alts');
const punishments = require('./src/punishments');
const appeals = require('./src/appeals');
const backups = require('./src/backups');
const antiphish = require('./src/antiphish');
const metrics = require('./src/metrics');
const stats = require('./src/stats');
const weeklyreport = require('./src/weeklyreport');
const dashboard = require('./src/dashboard');
const starboard = require('./src/starboard');
const birthdays = require('./src/birthdays');
const counting = require('./src/counting');
const suggestionClose = require('./src/suggestionClose');
const mark = require('./src/mark');
const { fail, isBotOwner, makeEmbed, sendLog } = require('./src/utils');
const build = require('./src/build');

if (!config.token) {
  console.error('Missing DISCORD_TOKEN. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

console.log(`ScoutBot build ${build.label()}`);

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.DirectMessageReactions,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildWebhooks,
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.GuildEmojisAndStickers,
    GatewayIntentBits.GuildScheduledEvents,
    GatewayIntentBits.AutoModerationConfiguration,
    GatewayIntentBits.AutoModerationExecution,
    GatewayIntentBits.MessageContent,
  ],
  // Partials let the bot receive edits and deletes of messages sent before it started, and
  // reactions on messages it has not cached (suggestion votes survive a restart this way).
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
});

logs.register(client);
levels.register(client);
chat.register(client);
automod.register(client);
updates.register(client);
botrepo.register(client);
autorole.register(client);
welcome.register(client);
snipe.register(client);
stickies.register(client);
digest.register(client);
raid.register(client);
afk.register(client);
tickets.register(client);
health.register(client);
statusboard.register(client);
antinuke.register(client);
alts.register(client);
antiphish.register(client);
// Registered at load like the modules above: a throw in one of the ClientReady schedulers used to
// skip this one, which made reaction-based closing silently do nothing after a restart.
suggestionClose.register(client);
mark.register(client);
starboard.register(client);
birthdays.register(client);
counting.register(client);

function friendlyError(err) {
  if (err.code === 50013) return 'I am missing the permissions needed for this action.';
  if (err.name === 'TypeError' && /fetch failed/i.test(err.message)) {
    return 'Could not reach an external service. It looks like a connection problem, try again in a moment.';
  }
  return err.message || 'Something went wrong.';
}

client.once(Events.ClientReady, (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  // Start everything local first so a slow Discord call (presence, command registration) does
  // not hold up the schedulers or the dashboard.
  dashboard.start(c);
  giveaways.startScheduler(c);
  levels.startScheduler(c);
  reminders.startScheduler(c);
  digest.startScheduler(c);
  tickets.startScheduler(c);
  punishments.startScheduler(c);
  voiceMod.register(c);
  backups.startScheduler(c);
  appeals.startScheduler(c);
  metrics.startScheduler(c);
  stats.startScheduler();
  weeklyreport.startScheduler(c);
  console.log(`ScoutBot ready in ${((Date.now() - PROCESS_STARTED_AT) / 1000).toFixed(1)}s`);
  presence.apply(c).catch((err) => {
    console.error('Presence update failed:', err.message);
    health.alertOwner('Presence update failed', err.message, { key: 'presence' }).catch(() => {});
  });
  loader.registerCommands(c, config.mainGuildId)
    .then((count) => console.log(`Registered ${count} slash commands. Global commands can take up to an hour to show up.`))
    .catch((err) => {
      console.error('Registering slash commands failed:', err.message);
      // Slash commands silently missing from Discord is easy to miss in the logs, so tell the owner.
      health.alertOwner('Slash command registration failed', err.message, { key: 'register-commands' }).catch(() => {});
    });
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      const command = loader.findCommand(interaction.commandName);
      if (!command) return;
      if (command.guildOnly && !interaction.guild) {
        return interaction.reply({ content: 'This command only works in a server.', flags: MessageFlags.Ephemeral });
      }
      if (command.ownerOnly && !(await isBotOwner(client, interaction.user.id))) {
        return fail(interaction, 'Only the bot owner can use this command.');
      }
      stats.recordCommand(interaction.commandName);
      return await command.execute(interaction);
    }

    if (interaction.isStringSelectMenu() || interaction.isButton()) {
      return await loader.handleComponent(interaction);
    }

    if (interaction.isAutocomplete()) {
      const command = loader.findCommand(interaction.commandName);
      if (command && typeof command.autocomplete === 'function') {
        return await command.autocomplete(interaction);
      }
      return;
    }
  } catch (err) {
    console.error(err);
    await fail(interaction, friendlyError(err)).catch(() => {});
  }
});

// Start the Discord handshake before loading the slash command files so the network wait and
// the synchronous file loading overlap instead of adding up. The sync init finishes before any
// gateway event can be dispatched, so listeners always see the loaded commands.
const loginPromise = client.login(config.token);

// Idempotent store migrations (re-created dev channels, commit cursor rewind). Runs before
// the first botrepo tick so the gap is already visible on the very first check.
if (migrate.migrate()) console.log('Store migrations applied');
loader.init();

// Chat replies (mentions in servers, plain conversation in DMs) live in src/chat.js.
loginPromise.catch(async (err) => {
  console.error('Login failed:', err.message);
  // A failed login leaves no client to DM from, so this relies on ALERT_WEBHOOK_URL.
  await health.alertOwner('ScoutBot login failed', err.message, { key: 'login', force: true }).catch(() => {});
  process.exit(1);
// Absorb any rejection raised inside the handler itself so it never surfaces as unhandled.
}).catch(() => {});

// Reports crashed never reach the event loop without these: uncaught exceptions,
// rejected promises and client/rest/shard errors are posted to the bot repo channel.
errors.install(client);

// Snapshot data/store.json every 8 hours so user data and settings can be restored.
databackup.register();
