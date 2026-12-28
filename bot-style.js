const plainTextCommands = new Set(['getcode', 'logs']);

export function styleBotReply(text, command) {
  if (typeof text !== 'string' || plainTextCommands.has(command)) return text;

  const body = text.split('\n').map(line => `            ${line}`).join('\n');
  return `╔═══ ⋆｡ﾟ☁︎｡⋆｡ ﾟ☾ ﾟ｡⋆ 👑 ⋆｡ﾟ☁︎｡⋆｡ ﾟ☾ ﾟ｡⋆ ═══╗\n\n               *Historia Reiss*\n${body}\n\n╚═══ ⋆｡ﾟ☁︎｡⋆｡ ﾟ☾ ﾟ｡⋆ ✨ ⋆｡ﾟ☁︎｡⋆｡ ﾟ☾ ﾟ｡⋆ ═══╝`;
}
