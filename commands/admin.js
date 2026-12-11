import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

import {audit,readAudit} from '../admin-audit.js';
const run=promisify(execFile);
// Eval en un proceso separado, sin variables de entorno ni permisos de archivos.
async function evaluateJS(code){
  const program = `const {inspect}=require('node:util'); const vm=require('node:vm'); const code=process.argv[1]; const context=vm.createContext({}); const script=new vm.Script('globalThis.logs=[]; globalThis.console={log:(...a)=>logs.push(a.map(x=>typeof x===\"string\"?x:String(x)).join(\" \"))};'); script.runInContext(context,{timeout:1000}); (async()=>{let value; try {value=await new vm.Script(code).runInContext(context,{timeout:1500});} catch(e){if(e.name!==\"SyntaxError\")throw e; value=await new vm.Script(\"(async()=>{\"+code+\"})()\").runInContext(context,{timeout:1500});} console.log(context.logs.length?context.logs.join(\"\\n\"):inspect(value,{depth:2,customInspect:false}));})().catch(e=>{console.log(String(e));});`;
  const {stdout}=await run(process.execPath,['--permission','--max-old-space-size=64','-e',program,code],{env:{},timeout:3000,maxBuffer:16384});
  return stdout.trim().slice(0,3000)||'undefined';
}
const files=new Set(['general.js','economy.js','stickers.js']);
// El propietario principal fijo tiene prioridad 100 y no puede eliminarse por chat.
const primary=()=> '584149164536@s.whatsapp.net';
// Ambos identificadores pertenecen al mismo propietario principal.
const primaryLid='10707890389140@lid';
const isPrimary=id=>id===primary() || id===primaryLid;
const ownerFile=()=>process.env.BOT_OWNERS_FILE || 'data/owners.json';
async function owners(){
  try {const list=JSON.parse(await readFile(ownerFile(),'utf8'));if(!Array.isArray(list)) throw new Error('Formato de owners inválido');return list;}
  catch(e){if(e.code==='ENOENT') return [];throw e;}
}
function authenticatedSender(ctx){
  return /^\d+@(s\.whatsapp\.net|lid)$/.test(ctx.userId);
}
export async function ownerPriority(ctx){
  // Los permisos dependen del remitente autenticado, no del tipo de chat.
  if(!authenticatedSender(ctx)) return 0;
  // Conserva los dos identificadores autenticados del mensaje y resuelve sus equivalencias.
  const ids=new Set([ctx.userId,...(ctx.senderIds || [])].filter(id=>typeof id==='string' && /^\d+@(s\.whatsapp\.net|lid)$/.test(id)));
  if([...ids].some(isPrimary)) return 100;
  const map=ctx.sock?.signalRepository?.lidMapping;
  for(const id of [...ids]){
    try{
      const other=id.endsWith('@lid')?await map?.getPNForLID(id):await map?.getLIDForPN(id);
      if(typeof other==='string' && /^\d+@(s\.whatsapp\.net|lid)$/.test(other)) ids.add(other);
    }catch{}
  }
  if([...ids].some(isPrimary)) return 100;
  const list=await owners();
  return [...ids].some(id=>list.includes(id)) ? 90 : 0;
}
export async function isAdmin(ctx){return (await ownerPriority(ctx))>=90;}
export const adminNames=new Set(['code','getcode','setcode','savefile','test','update','restart','reload','logs','setowner','delowner','owners','admin','rollback','eval','e','execute']);
// Una sola política controla el menú y la ejecución administrativa.
const primaryOnly=new Set(['setowner','delowner']);
export function visibleAdminNames(priority){return [...adminNames].filter(name=>priority>=90 && (priority>=100 || !primaryOnly.has(name)));}
export function adminMenuLines(){return [...adminNames].map(n=>'• .'+n+' — '+(n==='admin'?'Todos':n==='code'?'Solicitar subbot; activar/desactivar solo owners':primaryOnly.has(n)?'Solo owner principal':n==='reload'?'Owners o dueño del socket':'Solo owners'));}
export async function handleAdmin(ctx) {
  if(ctx.command==='admin') return ctx.reply('👑 *Administración*\n\n'+adminMenuLines().join('\n'));
  if(ctx.command==='code' && !['on','off','status','reset'].includes((ctx.args?.[0] || '').toLowerCase())) {
    if(ctx.args?.length) return ctx.reply('Uso: .code para vincular tu propia cuenta; .code on/off/status para administración.');
    if(!ctx.subbots) return ctx.reply('El servicio de subbots no está disponible.');
    return ctx.subbots.requestPairingCode(ctx);
  }
  const priority=await ownerPriority(ctx);
  // El dueño del socket se verifica con la identidad de la sesión vinculada.
  const socketIds=[ctx.sock?.user?.id,ctx.sock?.user?.lid,ctx.sock?.user?.phoneNumber].filter(x=>typeof x==='string').map(x=>x.replace(/:\d+@/,'@'));
  const socketOwner=authenticatedSender(ctx) && socketIds.includes(ctx.userId);
  if(priority<90 && !(ctx.command==='reload' && socketOwner)) return ctx.reply('Acceso administrativo denegado.');
  if(primaryOnly.has(ctx.command) && priority<100) return ctx.reply('Solo el propietario principal puede ejecutar este comando.');
  const [file,token]=ctx.args;
  const cmd=ctx.command;
  audit('administración: '+cmd);
  if(cmd==='code') {
    if(!ctx.subbots) return ctx.reply('El servicio de subbots no está disponible.');
    const action=(ctx.args?.[0] || '').toLowerCase();
    if(action==='status') {
      const {codeEnabled,connected,registered,pending}=ctx.subbots.getStatus();
      return ctx.reply(`.code está ${codeEnabled?'activado':'desactivado'}.\nSubbots conectados: ${connected}.\nSesiones registradas: ${registered}.\nVinculaciones pendientes: ${pending}.`);
    }
    if(action==='reset') {
      if(ctx.args.length!==2 || !/^\+?\d{8,15}$/.test(ctx.args[1])) {
        return ctx.reply('Uso: .code reset <número internacional sin espacios>. Solo borra la sesión guardada para ese número.');
      }
      const phone=ctx.args[1].replace(/^\+/,'');
      const result=await ctx.subbots.resetSession(phone);
      if(!result.ok) {
        if(result.reason==='online') return ctx.reply('Esa sesión está conectada. Desconéctala primero antes de reiniciarla.');
        return ctx.reply('Hay una vinculación en curso para ese número. Espera a que termine antes de reiniciarla.');
      }
      return ctx.reply(`Se borró la sesión guardada para ${phone}. Ahora esa cuenta puede solicitar un nuevo código con .code.`);
    }
    if(action!=='on' && action!=='off') return ctx.reply('Uso: .code on, .code off o .code status.');
    if(ctx.args.length!==1) return ctx.reply('Uso: .code on, .code off o .code status.');
    await ctx.subbots.setCodeEnabled(action==='on');
    return ctx.reply(action==='on'?'El comando .code está activado.':'El comando .code está desactivado; las sesiones actuales siguen conectadas.');
  }
  if(['eval','e','execute'].includes(cmd)){
    const code=ctx.code?.trim() || ctx.args.join(' ');
    if(!code || code.length>8000) return ctx.reply('Uso: +eval 2+2 (máximo 8000 caracteres).');
    let result;try{result=await evaluateJS(code);}catch{result='Evaluación interrumpida o límite excedido.';}
    return ctx.reply('Resultado JS\n```\n'+result+'\n```');
  }
  if(cmd==='owners') return ctx.reply('Principal: '+primary().split('@')[0]+' (100)\n'+(await owners()).map(x=>x.split('@')[0]+' (90)').join('\n'));
  if(cmd==='setowner' || cmd==='delowner'){
    if(priority<100) return ctx.reply('Solo el propietario principal puede administrar owners.');
    // Usa las menciones reales de WhatsApp o el autor del mensaje citado.
    const info=Object.values(ctx.rawMessage?.message || {}).find(x=>x?.contextInfo)?.contextInfo;
    const mentions=info?.mentionedJid || [];
    if(mentions.length>1) return ctx.reply('Menciona solo a un usuario.');
    const number=ctx.args.join('').replace(/^\+/,'').replace(/-/g,'');
    let jid=mentions[0] || (info?.quotedMessage && info.participant) || (/^\d{8,15}$/.test(number)?number+'@s.whatsapp.net':null);
    jid=typeof jid==='string'?jid.replace(/:\d+@/,'@'):null;
    if(!jid || !/^\d+@(s\.whatsapp\.net|lid)$/.test(jid)) return ctx.reply('Menciona a un usuario, responde a su mensaje o indica su número internacional.');
    const ids=new Set([jid]);
    try {
      const map=ctx.sock?.signalRepository?.lidMapping;
      const other=jid.endsWith('@lid')?await map?.getPNForLID(jid):await map?.getLIDForPN(jid);
      if(typeof other==='string' && /^\d+@(s\.whatsapp\.net|lid)$/.test(other)) ids.add(other);
    } catch {}
    if([...ids].some(isPrimary)) return ctx.reply('El propietario principal no se puede modificar.');
    const list=new Set(await owners());
    for(const id of ids) {if(cmd==='setowner') list.add(id); else list.delete(id);}
    const path=ownerFile();
    await mkdir((await import('node:path')).dirname(path),{recursive:true,mode:0o700});
    await writeFile(path+'.tmp',JSON.stringify([...list]),{mode:0o600});
    await rename(path+'.tmp',path);
    return ctx.reply(cmd==='setowner'?'Owner agregado.':'Owner eliminado.');
  }
  if(cmd==='getcode' || cmd==='setcode' || cmd==='savefile' || cmd==='test' || cmd==='rollback'){
    const aliases={menu:'general.js',historia:'general.js',dato:'general.js',perfil:'general.js',stats:'general.js',work:'economy.js',daily:'economy.js',sticker:'stickers.js'};
    const target=aliases[file] || file;
    if(!files.has(target)) return ctx.reply('Archivos permitidos: '+[...files].join(', '));
    if(cmd==='getcode'){
      const source=await readFile('commands/'+target,'utf8');
      for(let i=0;i<source.length;i+=3000) await ctx.reply('commands/'+target+'\n'+source.slice(i,i+3000));
      return;
    }
    if(cmd==='rollback'){
      const previous=await readFile('.admin-stage/'+target+'.backup','utf8');
      await writeFile('commands/'+target+'.tmp',previous,{mode:0o600});
      await rename('commands/'+target+'.tmp','commands/'+target);
      return ctx.reply('Archivo restaurado. Reinicia o recarga para aplicarlo.');
    }
    // El código citado se valida antes de reemplazar el archivo activo.
    const source=ctx.rawMessage?.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const code=source?.conversation || source?.extendedTextMessage?.text;
    if(!code || Buffer.byteLength(code)>65536) return ctx.reply('Responde a un mensaje de código de hasta 64 KiB.');
    await mkdir('.admin-stage',{recursive:true,mode:0o700});
    const candidate='.admin-stage/'+target;
    await writeFile(candidate,code,{mode:0o600});
    try {await run(process.execPath,['--check',candidate],{timeout:10000});}
    catch{return ctx.reply('Sintaxis inválida. El archivo activo no cambió.');}
    if(cmd==='test') return ctx.reply('Sintaxis válida. No se ejecutó el código.');
    // Todos los owners autorizados pueden instalar código ejecutable.
    const path='commands/'+target;
    await writeFile(candidate+'.backup',await readFile(path),{mode:0o600});
    await writeFile(path+'.tmp',code,{mode:0o600});
    await rename(path+'.tmp',path);
    return ctx.reply('Archivo activo actualizado: '+path+'. Usa .reload para cargarlo. Respaldo disponible con .rollback '+target+'.');
  }
  if(cmd==='logs') return ctx.reply(readAudit().join('\n') || 'Sin eventos registrados.');
  if(cmd==='reload'){
    if(typeof ctx.reloadSocket!=='function') return ctx.reply('La recarga del socket no está disponible.');
    await ctx.reply('Recargando socket…');
    ctx.reloadSocket();return;
  }
  if(cmd==='update'){
    // Responde antes de contactar el servicio; nunca muestra el enlace secreto.
    await ctx.reply('Actualizando bot…');
    const hook=process.env.BOT_DEPLOY_HOOK || process.env.RENDER_DEPLOY_HOOK;
    if(!hook) return ctx.reply('Actualización no disponible: falta configurar el enlace de despliegue.');
    try {
      const url=new URL(hook);
      if(url.protocol!=='https:' || url.username || url.password) return ctx.reply('Configuración de actualización inválida.');
      const result=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000)});
      return ctx.reply(result.ok?'Actualización iniciada. El bot se reiniciará al completar el despliegue.':'Actualización fallida: HTTP '+result.status+'.');
    } catch(error){
      console.error('[UPDATE]',error?.name || 'Error');
      return ctx.reply('No se pudo iniciar la actualización. Revisa la configuración o la conexión.');
    }
  }
  if(cmd==='restart'){
    if(typeof ctx.reloadSocket!=='function') return ctx.reply('No se puede reiniciar la conexión desde este proceso.');
    await ctx.reply('Reconectando WhatsApp; el servidor seguirá encendido…');
    ctx.reloadSocket();
    return;
  }
  return ctx.reply('Comando administrativo no implementado.');
}
