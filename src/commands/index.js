const commandModules = [
  require('./info'),
  require('./moderation'),
  require('./configuration'),
  require('./history'),
  require('./appeals')
];

const commandHandlers = new Map();
for (const module of commandModules) {
  for (const command of module.commands) {
    if (commandHandlers.has(command.name)) throw new Error(`Duplicate slash command definition: ${command.name}`);
    commandHandlers.set(command.name, module.execute);
  }
}

module.exports = { commandModules, commandHandlers };
