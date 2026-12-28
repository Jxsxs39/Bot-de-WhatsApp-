const plainTextCommands = new Set(['getcode', 'logs']);

export function styleBotReply(text, command) {
  if (typeof text !== 'string' || plainTextCommands.has(command)) return text;

  return `╭─ ☁️ 🌙 👑 ─╮\n\n*Historia Reiss*\n\n${text}\n\n╰─ ✨ ☾ ☁️ ─╯`;
}
