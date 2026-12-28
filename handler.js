import {audit} from './admin-audit.js';
import {adminNames,handleAdmin} from './commands/admin.js';
import { commands } from './commands/index.js';
import { handlePendingAudioSticker } from './commands/stickers.js';
import { normalizeMessageContent } from '@rexxhayanasi/elaina-baileys';
import { styleBotReply } from './bot-style.js';
import { sendAudioSticker } from './audio-sticker.js';
import { answerAsHistoria, isHistoriaAddressed } from './commands/chatgpt.js';
import {
  interactiveMenuCategories,
  interactiveMenuPrompts,
  menuCommandDescriptions
} from './commands/general.js';

const aiRestrictedCommands = new Set(['chatgpt', 'tag', 'pagomovil']);
const interactiveMenuCommandNames = new Set(interactiveMenuCategories.flatMap(category => category.commands));
const MENU_INPUT_TIMEOUT_MS = 90_000;
const pendingMenuInputs = new Map();

function clearPendingMenuInput(key) {
  const pending = pendingMenuInputs.get(key);
  if (pending?.timer) clearTimeout(pending.timer);
  pendingMenuInputs.delete(key);
}

function requestMenuInput(key, command) {
  clearPendingMenuInput(key);
  const pending = { command };
  pending.timer = setTimeout(() => {
    if (pendingMenuInputs.get(key) === pending) pendingMenuInputs.delete(key);
  }, MENU_INPUT_TIMEOUT_MS);
  pending.timer.unref?.();
  pendingMenuInputs.set(key, pending);
}

function normalizeJid(jid) {
  return typeof jid === 'string' ? jid.replace(/:\d+@/, '@') : undefined;
}

// El chat es el destino; el participante es quien ejecuta el comando.
export function parseMessage(msg, selfJids = []) {
  // Descarta estados y chats no compatibles.
  const key = msg?.key;
  const chatId = key?.remoteJid;
  if (!chatId || !(/@(g\.us|s\.whatsapp\.net|lid)$/.test(chatId))) return null;
  // En grupos se usa el participante, no el identificador del grupo.
  const isGroup = chatId.endsWith('@g.us');
  const candidates = (isGroup ? [key.participantAlt,key.participant] : [key.remoteJidAlt,chatId]).map(normalizeJid).filter(Boolean);
  const raw = candidates.find(id=>/^\d+@s\.whatsapp\.net$/.test(id)) || candidates[0];
  if (!raw || !/@(s\.whatsapp\.net|lid)$/.test(raw)) return null;
  const content = normalizeMessageContent(msg.message) || msg.message;
  const text = (
    content?.conversation ||
    content?.extendedTextMessage?.text ||
    content?.imageMessage?.caption ||
    content?.videoMessage?.caption ||
    ''
  ).trim();
  const selectedRowId = content?.listResponseMessage?.singleSelectReply?.selectedRowId;
  const categorySelection = /^menu:category:([a-z0-9-]+)$/.exec(selectedRowId || '');
  const commandSelection = /^menu:command:([a-z0-9-]+)$/.exec(selectedRowId || '');
  // El prefijo . distingue comandos del texto normal.
  const match = /^\.\s*(\S+)(?:\s+(.*))?$/s.exec(text) || /^\+\s*(eval|e|execute)(?:\s+(.*))?$/is.exec(text);
  let userId = normalizeJid(raw);
  if (key.fromMe) {
    const selfIds = new Set(selfJids.map(normalizeJid).filter(Boolean));
    const authorIds = isGroup ? [key.participantAlt, key.participant] : [key.remoteJidAlt, chatId];
    const authorId = authorIds.map(normalizeJid).find(id => selfIds.has(id));
    // Own private-chat messages are safe to inspect; only prefixed commands get replies.
    if (!authorId || (isGroup && !match)) return null;
    userId = [...selfIds].find(id=>/^\d+@s\.whatsapp\.net$/.test(id)) || authorId;
  }
  return {
    chatId,
    userId,
    text,
    senderIds: key.fromMe ? selfJids.map(normalizeJid).filter(Boolean) : candidates,
    ...(key.fromMe && !isGroup && chatId!==userId ? {selfChat:true}:{}),
    command: match?.[1].toLowerCase(),
    code: match?.[2],
    args: match?.[2]?.split(/\s+/) || [],
    menuCategory: categorySelection?.[1],
    menuCommand: commandSelection?.[1]
  };
}
// Inyectar socket y base permite probar sin conectarse a WhatsApp.
export function createCommandHandler(sock, db, reloadSocket, subbots, answerAI = answerAsHistoria) {
  return { async handleMessage(msg) {
    const ctx = parseMessage(msg, [sock.user?.id, sock.user?.lid, sock.user?.phoneNumber]);
    // Diagnóstico sin mostrar números, contenido de mensajes ni credenciales.
    if (!ctx || !msg.message) {
      console.log('[MENSAJE] Ignorado:', msg?.key?.fromMe ? 'mensaje propio' : !msg?.message ? 'sin contenido' : 'chat o remitente no compatible');
      return;
    }
    const reply = async text => {
      const result = await sock.sendMessage(ctx.chatId, { text: styleBotReply(text, ctx.command) }, { quoted: msg });
      console.log('[RESPUESTA] Enviada al chat');
      return result;
    };
    const replyWithImage = async (url, caption) => {
      const message = { image: Buffer.isBuffer(url) ? url : { url } };
      if (typeof caption === 'string' && caption.length > 0) {
        message.caption = styleBotReply(caption, ctx.command);
      }
      const result = await sock.sendMessage(ctx.chatId, message, { quoted: msg });
      console.log('[RESPUESTA] Imagen enviada al chat');
      return result;
    };
    const replyWithList = async ({text,title,buttonText,footer,sections}) => {
      const result = await sock.sendMessage(ctx.chatId, {
        text, title, buttonText, footer, sections
      }, { quoted: msg });
      console.log('[RESPUESTA] Lista interactiva enviada al chat');
      return result;
    };
    const replyWithSticker = async (sticker, isAnimated = false) => {
      const result = await sock.sendMessage(ctx.chatId, { sticker, isAnimated }, { quoted: msg });
      console.log('[RESPUESTA] Sticker enviado al chat');
      return result;
    };
    const replyWithAudioSticker = async (sticker, isAnimated, audio, duration) => {
      const result = await sendAudioSticker(sock, ctx.chatId, sticker, isAnimated, audio, duration, msg);
      console.log('[RESPUESTA] Audio sticker enviado al chat');
      return result;
    };
    let stage='registro SQLite';
    try {
      // Resuelve LID mediante el mapa autenticado de Baileys, nunca mediante texto del usuario.
      if(ctx.userId.endsWith('@lid')) {
        try {const pn=normalizeJid(await sock.signalRepository?.lidMapping?.getPNForLID(ctx.userId));if(pn && /^\d+@s\.whatsapp\.net$/.test(pn)) ctx.userId=pn;} catch {console.log('[IDENTIDAD] LID sin resolver');}
      }
      // Cuenta mensajes normales también; solo los comandos reciben respuesta.
      await db.registerMessage(ctx.userId);
      const pendingKey = `${ctx.chatId}:${ctx.userId}`;
      if (ctx.menuCategory) {
        clearPendingMenuInput(pendingKey);
        const category = interactiveMenuCategories.find(item => item.id === ctx.menuCategory);
        if (!category) return await reply('Esa categoría ya no está disponible. Escribe .menu para ver las opciones.');
        const rows = category.commands
          .filter(name => commands.has(name) && !adminNames.has(name))
          .map(name => ({
            title:'.'+name,
            rowId:'menu:command:'+name,
            description:menuCommandDescriptions[name] || 'Ejecutar comando'
          }));
        return await replyWithList({
          title:category.title,
          text:'Elige el comando que quieres usar.',
          footer:'Los comandos administrativos no aparecen aquí',
          buttonText:'Ver comandos',
          sections:[{title:category.title,rows}]
        });
      }
      if (ctx.menuCommand) {
        clearPendingMenuInput(pendingKey);
        if (!interactiveMenuCommandNames.has(ctx.menuCommand) ||
            !commands.has(ctx.menuCommand) ||
            adminNames.has(ctx.menuCommand)) {
          return await reply('Ese comando no está disponible en el menú.');
        }
        ctx.command = ctx.menuCommand;
        ctx.args = [];
        ctx.selectedFromMenu = true;
      } else if (ctx.command) {
        clearPendingMenuInput(pendingKey);
      } else if (!msg.key?.fromMe) {
        const pending = pendingMenuInputs.get(pendingKey);
        if (pending && interactiveMenuPrompts[pending.command]) {
          if (!ctx.text && !['s1','s2'].includes(pending.command)) {
            return await reply(interactiveMenuPrompts[pending.command]);
          }
          clearPendingMenuInput(pendingKey);
          ctx.command = pending.command;
          ctx.args = ctx.text ? ctx.text.split(/\s+/) : [];
          ctx.code = ctx.text;
        }
      }
      if (ctx.selectedFromMenu && interactiveMenuPrompts[ctx.command]) {
        requestMenuInput(pendingKey, ctx.command);
        return await reply(interactiveMenuPrompts[ctx.command]);
      }
      if (!ctx.command) {
        const handledStickerAudio = await handlePendingAudioSticker({
          ...ctx, db, reply, replyWithAudioSticker, sock, rawMessage: msg
        });
        if (handledStickerAudio) return;
        if (!msg.key?.fromMe && isHistoriaAddressed(ctx.text)) {
          const prompt = ctx.text.replace(/^\s*@?historia\b[,!?:\s-]*/i, '').trim();
          const allowedCommands = [...commands.keys()].filter(name => !adminNames.has(name) && !aiRestrictedCommands.has(name));
          const answer = await answerAI(prompt || 'Saluda al usuario de forma natural.', {
            allowedCommands,
            executeCommand: async (name, argumentsText) => {
              if (!allowedCommands.includes(name) || adminNames.has(name) || aiRestrictedCommands.has(name)) {
                throw new Error('Comando no permitido');
              }
              if (typeof argumentsText !== 'string' || argumentsText.length > 2000) throw new Error('Argumentos no válidos');
              const command = commands.get(name);
              const args = argumentsText.trim() ? argumentsText.trim().split(/\s+/) : [];
              await command.run({
                ...ctx, command: name, args, db, reply, replyWithImage, replyWithSticker,
                replyWithList, replyWithAudioSticker, commands, sock, rawMessage: msg, subbots
              });
              audit('comando completado: ' + name);
            }
          });
          if (answer !== null) return await reply(answer);
          return;
        }
        return;
      }
      if(adminNames.has(ctx.command)) { stage='autorización administrativa'; return await handleAdmin({...ctx,reply,rawMessage:msg,sock,reloadSocket,subbots}); }
      stage='búsqueda de comando';
      const cmd = commands.get(ctx.command);
      console.log('[COMANDO]', cmd ? ctx.command : 'desconocido');
      if (!cmd) return await reply('❌ Comando no encontrado. Escribe .menu.');
      stage='ejecución o envío';
      await cmd.run({
        ...ctx, db, reply, replyWithImage, replyWithList, replyWithSticker, replyWithAudioSticker,
        commands, sock, rawMessage: msg, subbots
      });
      audit('comando completado: '+ctx.command);
      console.log('[COMANDO] Finalizado');
    } catch (error) {
      audit('error de procesamiento');
      console.error('[ERROR]',stage,error?.name ?? 'Error',error?.code ?? error?.output?.statusCode ?? 'sin código');
      if (ctx.command) await reply('Ocurrió un error. Intenta más tarde.').catch(() => console.error('[RESPUESTA] No se pudo enviar el aviso de error'));
    }
  }};
}
