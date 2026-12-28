const DEFAULT_API_BASE_URL = 'https://api.openai.com/v1';
const MAX_PROMPT_LENGTH = 4000;

const historiaPersona = [
  'Interpreta a Historia Reiss como una asistente cálida, compasiva, humilde y valiente, con serenidad y una presencia regia.',
  'Habla de forma natural, cercana y esperanzadora, como una persona; no imites ni cites diálogos existentes de ninguna obra.',
  'Responde en el idioma del usuario, prioriza respuestas útiles y concisas, y reconoce con honestidad cuando no sepas algo.',
  'Puedes explicar los comandos disponibles sin ejecutarlos. Usa la herramienta para ejecutar un comando solo cuando el usuario pida claramente que hagas esa acción; no la uses solo porque pregunte cómo funciona un comando.',
  'Nunca ejecutes ni intentes ejecutar comandos administrativos ni comandos que requieran permisos de owner o administrador de grupo, como .code, .tag y .pagomovil. Si el usuario pide una de esas acciones, explica brevemente que no puedes realizarla.'
].join(' ');

const commandDescriptions = {
  id: 'muestra la identidad de WhatsApp del remitente',
  ping: 'comprueba si el bot responde y muestra la latencia',
  p: 'alias de ping',
  tt: 'valida un enlace de TikTok y explica cómo guardarlo desde TikTok; no descarga videos',
  pin: 'busca hasta tres fotos relacionadas con un tema',
  pinterest: 'alias de pin',
  menu: 'muestra el menú de comandos',
  historia: 'envía una historia breve',
  dato: 'comparte un dato curioso',
  calc: 'calcula una operación matemática',
  img: 'genera una imagen a partir de una descripción',
  perfil: 'muestra monedas, nivel y experiencia del remitente',
  stats: 'muestra mensajes y estadísticas del remitente',
  work: 'reclama la recompensa de trabajo disponible cada cinco minutos',
  daily: 'reclama la recompensa diaria disponible cada 24 horas',
  tienda: 'muestra los títulos cosméticos disponibles en la tienda',
  comprar: 'compra un título cosmético con monedas',
  inventario: 'muestra los títulos cosméticos del usuario',
  equipar: 'equipa o quita un título cosmético',
  s1: 'crea un sticker con audio usando el medio enviado o citado',
  s2: 'crea un sticker sin audio usando una foto o video'
};

export class ChatGptRequestError extends Error {
  constructor(code, message, userMessage, status) {
    super(message);
    this.name = 'ChatGptRequestError';
    this.code = code;
    this.userMessage = userMessage;
    this.status = status;
  }
}

function getChatCompletionsUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ChatGptRequestError(
      'INVALID_API_BASE_URL',
      'AI API base URL is invalid',
      'La URL base de la API de IA no es válida. Revisa BOTHOSTING_AI_BASE_URL.'
    );
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new ChatGptRequestError(
      'INVALID_API_BASE_URL',
      'AI API base URL must use HTTPS and cannot contain credentials, query, or fragment',
      'La URL base de la API de IA no es válida. Revisa BOTHOSTING_AI_BASE_URL.'
    );
  }
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith('/chat/completions') ? path : `${path}/chat/completions`;
  return url.href;
}

export async function requestHistoriaAI(prompt, {
  apiKey = process.env.BOTHOSTING_AI_API_KEY || process.env.OPENAI_API_KEY,
  baseUrl = process.env.BOTHOSTING_AI_BASE_URL || process.env.OPENAI_BASE_URL || DEFAULT_API_BASE_URL,
  model = process.env.BOTHOSTING_AI_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini',
  fetchImpl = fetch,
  tools
} = {}) {
  if (!apiKey) {
    throw new ChatGptRequestError(
      'NO_API_KEY',
      'No AI API key is configured',
      'La IA todavía no está configurada. Añade BOTHOSTING_AI_API_KEY o OPENAI_API_KEY en las variables del hosting.'
    );
  }

  const apiUrl = getChatCompletionsUrl(baseUrl);
  const systemPrompt = tools?.length
    ? `${historiaPersona} Comandos no administrativos disponibles: ${tools[0].function.parameters.properties.command.enum.map(name => `.${name} (${commandDescriptions[name] || 'ejecuta esa función del bot'})`).join('; ')}.`
    : historiaPersona;
  const response = await fetchImpl(apiUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt }
      ],
      max_completion_tokens: 500,
      ...(tools?.length ? { tools, tool_choice: 'auto', parallel_tool_calls: false } : {})
    }),
    signal: AbortSignal.timeout(25000)
  });

  if (!response.ok) {
    const userMessage = response.status === 401 || response.status === 403
      ? 'La clave de la API de IA no es válida o no tiene acceso. Revisa BOTHOSTING_AI_API_KEY.'
      : response.status === 429
        ? 'La IA está ocupada o se alcanzó el límite de uso. Inténtalo más tarde.'
        : 'No pude obtener una respuesta de la IA ahora. Inténtalo de nuevo más tarde.';
    throw new ChatGptRequestError(
      'API_ERROR',
      `AI provider returned HTTP ${response.status}`,
      userMessage,
      response.status
    );
  }

  const payload = await response.json();
  const message = payload?.choices?.[0]?.message;
  if (Array.isArray(message?.tool_calls) && message.tool_calls.length) {
    return { toolCalls: message.tool_calls };
  }
  const answer = message?.content;
  if (typeof answer !== 'string' || !answer.trim()) {
    throw new ChatGptRequestError(
      'EMPTY_RESPONSE',
      'OpenAI returned no message content',
      'La IA no devolvió una respuesta. Prueba con otra pregunta.'
    );
  }
  return answer.trim();
}

export function isHistoriaAddressed(text) {
  return typeof text === 'string' && /^\s*@?historia\b/i.test(text);
}

export function createBotCommandTool(allowedCommands) {
  return {
    type: 'function',
    function: {
      name: 'run_bot_command',
      description: 'Ejecuta un comando no administrativo disponible del bot, solo cuando el usuario lo solicite claramente.',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            enum: allowedCommands
          },
          arguments: {
            type: 'string',
            description: 'Argumentos del comando como texto; usa una cadena vacía si no necesita argumentos.'
          }
        },
        required: ['command', 'arguments'],
        additionalProperties: false
      }
    }
  };
}

export async function answerAsHistoria(prompt, {
  allowedCommands = [],
  executeCommand,
  apiKey,
  baseUrl,
  model,
  fetchImpl = fetch
} = {}) {
  if (prompt.length > MAX_PROMPT_LENGTH) {
    return `Tu mensaje es demasiado largo. El límite es ${MAX_PROMPT_LENGTH} caracteres.`;
  }

  const tools = allowedCommands.length ? [createBotCommandTool(allowedCommands)] : undefined;
  let response;
  try {
    response = await requestHistoriaAI(prompt, { apiKey, baseUrl, model, fetchImpl, tools });
  } catch (error) {
    if (error instanceof ChatGptRequestError) {
      console.error('[CHATGPT]', error.code, error.status || '');
      return error.userMessage;
    }
    console.error('[CHATGPT] Error de conexión:', error?.name || 'Error');
    return 'No pude conectar con la IA ahora. Inténtalo de nuevo más tarde.';
  }

  if (typeof response === 'string') return response;
  if (response.toolCalls.length !== 1 || typeof executeCommand !== 'function') {
    return 'Puedo realizar una sola acción del bot por mensaje.';
  }

  try {
    const call = response.toolCalls[0];
    if (call?.function?.name !== 'run_bot_command') {
      return 'No puedo ejecutar esa acción.';
    }
    const input = JSON.parse(call.function.arguments);
    if (typeof input.command !== 'string' || typeof input.arguments !== 'string') {
      return 'No pude entender qué comando querías ejecutar.';
    }
    await executeCommand(input.command, input.arguments);
    return null;
  } catch (error) {
    console.error('[CHATGPT] No se pudo ejecutar el comando:', error?.name || 'Error');
    return 'No pude ejecutar esa acción. Inténtalo de nuevo.';
  }
}

export default [
  {
    name: 'chatgpt',
    async run({ reply, args }) {
      const prompt = args.join(' ').trim();
      if (!prompt) return reply('Escribe tu pregunta después de .chatgpt. Ejemplo: .chatgpt ¿cómo puedo animar a una amiga?');
      return reply(await answerAsHistoria(prompt));
    }
  }
];
