import makeWASocket, {useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion} from '@rexxhayanasi/elaina-baileys';
import {startHealthServer} from './health.js';
import pino from 'pino';
import {createInterface} from 'node:readline/promises';
import Database from './database.js';
import {createCommandHandler} from './handler.js';
import {MessageDeduplicator} from './message-deduplicator.js';
import {SubbotManager} from './subbot-manager.js';
import {clearWhatsAppAuthState} from './whatsapp-session.js';

// Una base de datos para toda la vida del proceso, no una por reconexión.
// Permisos privados para los archivos nuevos de sesión y base de datos.
process.umask(0o077);
const db=new Database();
let socket, retry, stopping=false, attempts=0, queue=Promise.resolve(), rl;
let subbots;
let lastBufferRecovery=0;
const messageDeduplicator=new MessageDeduplicator();
// Render y otros servidores sin terminal pueden proporcionar el número por variable de entorno.
// Render Web Service exige un puerto HTTP. No expone datos ni credenciales del bot.
const healthServer=process.env.PORT ? startHealthServer(process.env.PORT) : undefined;
let phone=process.env.WHATSAPP_PHONE?.replace(/\D/g,'');
let baileysVersionPromise;
function getBaileysVersion() {
  if (!baileysVersionPromise) {
    baileysVersionPromise=fetchLatestBaileysVersion().catch(error=>{
      baileysVersionPromise=undefined;
      throw error;
    });
  }
  return baileysVersionPromise;
}
// Crea el socket y recupera la sesión existente; no pide otro código si ya está registrada.
async function connect() {
  if(stopping) return;
  const authDirectory=process.env.WHATSAPP_SESSION_DIR || 'sesion_historia';
  const {state,saveCreds}=await useMultiFileAuthState(authDirectory);
  if(!state.creds.registered && !phone) {
    if (!process.stdin.isTTY) throw new Error('Configura WHATSAPP_PHONE en las variables de entorno del servidor');
    rl=createInterface({input:process.stdin,output:process.stdout});
    try { phone=(await rl.question('Número internacional sin +: ')).replace(/\D/g,''); }
    finally { rl.close(); rl=null; }
  }
  if(!state.creds.registered && !/^\d{8,15}$/.test(phone || '')) throw new Error('Número internacional inválido');
  const {version}=await getBaileysVersion();
  if(stopping) return;
  // Detecta vaciados forzados repetidos del búfer sin depender del tráfico de los grupos.
  let bufferWarnings=0, lastBufferWarning=0, recoveryTimer;
  const logger=pino({level:process.env.WHATSAPP_LOG_LEVEL || 'warn',hooks:{logMethod(args,method){
    const message=args.find(x=>typeof x==='string') || '';
    if(message.includes('Buffer timeout reached')){
      const now=Date.now();
      bufferWarnings=now-lastBufferWarning<180000?bufferWarnings+1:1;
      lastBufferWarning=now;
      if(bufferWarnings>=2 && now-lastBufferRecovery>300000 && !recoveryTimer){
        recoveryTimer=setTimeout(()=>{
          recoveryTimer=undefined;
          if(stopping||socket!==sock||!openedAt||bufferWarnings<2) return;
          lastBufferRecovery=Date.now();
          console.warn('[WATCHDOG] Bloqueos repetidos del búfer; recuperando conexión.');
          sock.end(undefined);
        },5000);
        recoveryTimer.unref();
      }
    }
    return method.apply(this,args);
  }}});
  const sock=makeWASocket({version,auth:state,logger,browser:['Ubuntu','Chrome','22.04']});
  socket=sock;
  // Recarga solo la conexión actual, conservando la sesión y la base de datos.
  const handler=createCommandHandler(sock,db,()=>{
    setTimeout(()=>{if(!stopping && socket===sock) sock.end(undefined);},500).unref();
  },subbots);
  let pairingRequested=false;
  let watchdog, probing=false, failures=0, openedAt=0, lastMessageAt=0;
  // Comprueba el transporte con una consulta IQ; el silencio de los chats no es un fallo.
  const checkSocket=async()=>{
    if(probing||stopping||socket!==sock||!openedAt) return;
    probing=true;
    let timeout;
    try {
      if(typeof sock.query!=='function') {console.warn('[WATCHDOG] El proveedor no expone consulta de conexión.');clearInterval(watchdog);return;}
      await Promise.race([sock.query({tag:'iq',attrs:{to:'s.whatsapp.net',type:'get',xmlns:'w:p'},content:[{tag:'ping',attrs:{}}]},10000),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('timeout')),12000);})]);
      failures=0;
      console.log('[WATCHDOG] Transporte responde; segundos desde último evento:',Math.floor((Date.now()-(lastMessageAt||openedAt))/1000));
    } catch(error){
      failures++;
      console.warn('[WATCHDOG] Consulta fallida:',failures,'/ 2');
      if(failures>=2 && !stopping && socket===sock){console.warn('[WATCHDOG] Reconectando socket sin borrar sesión.');sock.end(undefined);}
    } finally {clearTimeout(timeout);probing=false;}
  };
  // Espera la señal QR de Baileys: indica que el servidor está listo para vincular.
  const requestCode=async()=>{
    if(pairingRequested || state.creds.registered || stopping || socket!==sock) return;
    pairingRequested=true;
    try {
      const code=await sock.requestPairingCode(phone);
      if(socket===sock && !stopping) console.log('Código de vinculación:',code);
    } catch(err) {
      console.error('Solicitud de vinculación fallida; estado:',err?.output?.statusCode ?? err?.name ?? 'desconocido');
      if(socket===sock && !stopping) sock.end(undefined);
    }
  };
  // La cola evita escrituras y procesamiento simultáneos fuera de orden.
  const onCreds=()=>{queue=queue.then(saveCreds).catch(()=>console.error('No se pudo guardar la sesión'));};
  const onMessages=({messages=[],type})=>{
    if(messages.length) {lastMessageAt=Date.now();bufferWarnings=0;clearTimeout(recoveryTimer);recoveryTimer=undefined;}
    // Registra solo metadatos del evento, nunca el texto ni los números.
    const timestamp=Number(messages[0]?.messageTimestamp);
    const ageSeconds=Number.isFinite(timestamp)?Math.max(0,Math.floor(Date.now()/1000-timestamp)):'desconocida';
    console.log('[EVENTO] messages.upsert:',type,'cantidad:',messages.length,'edad_segundos:',ageSeconds);
    if(stopping||socket!==sock||!['notify','append'].includes(type)) { console.log('[EVENTO] Ignorado por tipo o estado del socket'); return; }
    queue=queue.then(async()=>{for(const msg of messages) {
      // Solo admite append recientes; nunca ejecuta comandos del historial antiguo.
      const ts=Number(msg.messageTimestamp);
      if(type==='append' && (!Number.isFinite(ts)||Math.abs(Date.now()/1000-ts)>30)) continue;
      await messageDeduplicator.dispatch(handler,msg);
    }}).catch(()=>console.error('[ERROR] Cola de mensajes'));
  };
  // Retira los listeners del socket anterior para evitar respuestas duplicadas.
  const cleanup=()=>{
    clearInterval(watchdog);
    clearTimeout(recoveryTimer);
    sock.ev.off('creds.update',onCreds);
    sock.ev.off('messages.upsert',onMessages);
    sock.ev.off('connection.update',onConnection);
  };
  // Distingue desconexiones recuperables de una sesión revocada.
  const onConnection=({connection,lastDisconnect,qr})=>{
    if(socket!==sock||stopping) return;
    if(qr && !state.creds.registered) void requestCode();
    if(connection==='open'){attempts=0;openedAt=Date.now();clearInterval(watchdog);watchdog=setInterval(()=>void checkSocket(),30000);watchdog.unref();console.log('Historia Reiss conectada. Prefijo .; vigilancia de conexión activa.');}
    if(connection==='close'){
      cleanup();socket=null;
      const code=lastDisconnect?.error?.output?.statusCode;
      console.log('Conexión cerrada; estado:',code ?? 'desconocido');
      if(code===DisconnectReason.loggedOut) {
        console.log('Sesión desvinculada. Limpiando credenciales para solicitar una nueva vinculación.');
        void queue.then(()=>clearWhatsAppAuthState(authDirectory)).then(()=>{
          if(!stopping) schedule();
        }).catch(error=>{
          console.error('No se pudo limpiar la sesión de WhatsApp:',error?.message||error?.name||'Error');
          void shutdown();
        });
        return;
      }
      if(code===DisconnectReason.connectionReplaced) {
        console.error('La sesión fue reemplazada por otra conexión. Deteniendo este proceso para evitar conflictos.');
        void shutdown();return;
      }
      schedule();
    }
  };
  sock.ev.on('creds.update',onCreds);
  sock.ev.on('messages.upsert',onMessages);
  sock.ev.on('connection.update',onConnection);
  // El código se solicita desde connection.update, no mediante un tiempo fijo.
}
// Espera creciente para evitar reconectar sin parar.
function schedule(){
  if(stopping||retry) return;
  retry=setTimeout(()=>{retry=null;void queue.then(connect).catch(err=>{console.error('Error de conexión:',err.name);schedule();});},Math.min(60000,2000*2**Math.min(attempts++,5)));
}
// Cierre ordenado: cancela temporizadores, espera mensajes y cierra SQLite.
async function shutdown(){
  if(stopping)return;stopping=true;clearTimeout(retry);rl?.close();
  socket?.end(undefined);healthServer?.close();await subbots?.shutdown();await queue;await db.close();
}
process.on('SIGINT',()=>void shutdown());
process.on('SIGTERM',()=>void shutdown());
try {
  await db.init();
  console.log('[SQLite] Base de datos lista');
  subbots=new SubbotManager({
    createCommandHandler:sock=>createCommandHandler(sock,db,undefined,subbots),
    dispatchMessage:(handler,msg)=>messageDeduplicator.dispatch(handler,msg),
    getBaileysVersion
  });
  await subbots.start();
  await connect();
}
catch(err){console.error('No se pudo iniciar:',err.message);process.exitCode=1;await shutdown();}
