import {styleBotReply} from '../bot-style.js';
import {SHOP_ITEMS} from './economy.js';
import {adminNames,ownerPriority} from './admin.js';
// Cada objeto contiene el nombre del comando y la función que ejecuta.
const historiaImageUrl = 'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcQuJNQnSpOsMvWoDllNutNEUIvxnfcTcKNn2oCi76KyjQ&s=10';
const IMAGE_SEARCH_LIMIT=3;

export const interactiveMenuCategories = [
 {id:'general',title:'General',commands:['ping','p','id','historia','dato','perfil','stats','tt']},
 {id:'tools',title:'IA y herramientas',commands:['calc','chatgpt','pin','pinterest','img']},
 {id:'economy',title:'Economía',commands:['work','daily','tienda','comprar','inventario','equipar']},
 {id:'stickers',title:'Stickers',commands:['s1','s2']},
 {id:'community',title:'Comunidad y pagos',commands:['tag','pagomovil']}
];

export const interactiveMenuPrompts = {
 tt:'Envíame el enlace de TikTok que quieres consultar.',
 calc:'Escribe la operación que quieres calcular.',
 chatgpt:'Escribe tu pregunta para Historia.',
 pin:'Escribe el tema para buscar fotos.',
 pinterest:'Escribe el tema para buscar fotos.',
 img:'Describe la imagen que quieres generar.',
 comprar:'Escribe el ID del título que quieres comprar.',
 equipar:'Escribe el ID del título que quieres equipar, o “ninguno”.',
 tag:'Escribe el aviso que quieres enviar al grupo.',
 pagomovil:'Escribe el nombre de la persona y el monto, por ejemplo: Ana Pérez 125,50.',
 s1:'Ahora envía o responde con una foto o video para crear un sticker con audio.',
 s2:'Ahora envía o responde con una foto o video para crear un sticker.'
};

export const menuCommandDescriptions = {
 ping:'Ver estado y latencia',
 p:'Ver estado del bot',
 id:'Ver tu identidad',
 historia:'Leer una historia',
 dato:'Recibir un dato curioso',
 perfil:'Ver tu perfil',
 stats:'Ver tus estadísticas',
 tt:'Consultar un enlace de TikTok',
 calc:'Calcular una operación',
 chatgpt:'Preguntarle algo a Historia',
 pin:'Buscar fotos',
 pinterest:'Buscar fotos',
 img:'Generar una imagen',
 work:'Reclamar recompensa de trabajo',
 daily:'Reclamar recompensa diaria',
 tienda:'Ver la tienda',
 comprar:'Comprar un título',
 inventario:'Ver tus títulos',
 equipar:'Equipar un título',
 s1:'Crear sticker con audio',
 s2:'Crear sticker sin audio',
 tag:'Enviar aviso a los integrantes del grupo',
 pagomovil:'Publicar un aviso de pago móvil'
};

function evaluateExpression(expression) {
 const input=expression.trim();
 if(!input) throw new Error('Escribe una operación, por ejemplo: .calc (12 + 8) / 4');
 if(input.length>120) throw new Error('La operación no puede superar los 120 caracteres.');
 const tokens=[];
 const tokenPattern=/\s*(?:(\d+(?:[.,]\d*)?|[.,]\d+)|([()+\-*/%^×÷]))/gy;
 let offset=0;
 while(offset<input.length) {
  tokenPattern.lastIndex=offset;
  const match=tokenPattern.exec(input);
  if(!match) throw new Error('Operación no válida. Usa números, paréntesis y +, -, *, /, %, ^.');
  offset=tokenPattern.lastIndex;
  if(match[1]) tokens.push({type:'number',value:Number(match[1].replace(',','.'))});
  else tokens.push({type:'operator',value:match[2]==='×'?'*':match[2]==='÷'?'/':match[2]});
 }

 let position=0;
 const peek=()=>tokens[position];
 const take=()=>tokens[position++];
 const checked=value=>{
  if(!Number.isFinite(value)) throw new Error('El resultado no es un número finito.');
  return value;
 };
 const parsePrimary=()=>{
  const token=take();
  if(token?.type==='number') return checked(token.value);
  if(token?.value==='(') {
   const value=parseExpression();
   if(take()?.value!==')') throw new Error('Falta cerrar un paréntesis.');
   return value;
  }
  throw new Error('Operación no válida. Revisa los números y paréntesis.');
 };
 const parsePower=()=>{
  const base=parsePrimary();
  if(peek()?.value!=='^') return base;
  take();
  return checked(base**parseUnary());
 };
 const parseUnary=()=>{
  if(peek()?.value==='+') {take();return parseUnary();}
  if(peek()?.value==='-') {take();return checked(-parseUnary());}
  return parsePower();
 };
 const parseTerm=()=>{
  let value=parseUnary();
  while(['*','/','%'].includes(peek()?.value)) {
   const operator=take().value;
   const right=parseUnary();
   if(operator==='/'&&right===0) throw new Error('No se puede dividir entre cero.');
   value=checked(operator==='*'?value*right:operator==='/'?value/right:(value/100)*right);
  }
  return value;
 };
 const parseExpression=()=>{
  let value=parseTerm();
  while(['+','-'].includes(peek()?.value)) {
   const operator=take().value;
   const right=parseTerm();
   value=checked(operator==='+'?value+right:value-right);
  }
  return value;
 };
 const result=parseExpression();
 if(position!==tokens.length) throw new Error('Operación no válida. Revisa los operadores y paréntesis.');
 return Object.is(result,-0)?0:result;
}

function plainMetadata(value,maxLength=120) {
 return String(value||'').replace(/<[^>]*>/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&')
  .replace(/&quot;/gi,'"').replace(/&#39;|&#039;/gi,"'").replace(/\s+/g,' ').trim().slice(0,maxLength);
}

export async function searchWikimediaImages(query,fetchImpl=globalThis.fetch) {
 const url=new URL('https://commons.wikimedia.org/w/api.php');
 for(const [key,value] of Object.entries({
  action:'query',generator:'search',gsrsearch:query,gsrnamespace:'6',gsrlimit:'50',
  prop:'imageinfo',iiprop:'url|extmetadata',iiurlwidth:'900',format:'json'
 })) url.searchParams.set(key,value);
 const response=await fetchImpl(url,{headers:{'user-agent':'HistoriaReissBot/1.0 (WhatsApp image search)'} ,signal:AbortSignal.timeout(12_000)});
 if(!response.ok) throw new Error(`Wikimedia search returned HTTP ${response.status}`);
 const data=await response.json();
 return Object.values(data.query?.pages||{})
  .sort((a,b)=>(a.index||0)-(b.index||0))
  .filter(page=>/\.(jpe?g|png|webp)$/i.test(page.title||''))
  .map(page=>{
   const info=page.imageinfo?.[0];
   if(!info) return null;
   const imageUrl=info.thumburl||info.url;
   let parsedUrl;
   try {parsedUrl=new URL(imageUrl);} catch {return null;}
   if(parsedUrl.protocol!=='https:' || !['thumb.wikimedia.org','upload.wikimedia.org'].includes(parsedUrl.hostname)) return null;
   const descriptionUrl=info.descriptionurl;
   let parsedDescription;
   try {parsedDescription=new URL(descriptionUrl);} catch {return null;}
   if(parsedDescription.protocol!=='https:' || parsedDescription.hostname!=='commons.wikimedia.org') return null;
   const metadata=info.extmetadata||{};
   return {
    imageUrl:parsedUrl.href,
    title:plainMetadata(metadata.ObjectName?.value||page.title.replace(/^File:/,'')),
    artist:plainMetadata(metadata.Artist?.value||metadata.Attribution?.value||'Autor no indicado'),
    license:plainMetadata(metadata.LicenseShortName?.value||'',40),
    descriptionUrl:parsedDescription.href
   };
  })
  .filter(Boolean)
  .filter((image,index,images)=>images.findIndex(item=>item.imageUrl===image.imageUrl)===index)
  .slice(0,IMAGE_SEARCH_LIMIT);
}

async function searchWikipediaImages(query,fetchImpl=globalThis.fetch) {
 const url=new URL('https://es.wikipedia.org/w/api.php');
 for(const [key,value] of Object.entries({
  action:'query',generator:'search',gsrsearch:query,gsrlimit:'20',
  prop:'pageimages',piprop:'thumbnail',pithumbsize:'900',format:'json'
 })) url.searchParams.set(key,value);
 const response=await fetchImpl(url,{headers:{'user-agent':'HistoriaReissBot/1.0 (WhatsApp image search)'},signal:AbortSignal.timeout(12_000)});
 if(!response.ok) throw new Error(`Wikipedia image search returned HTTP ${response.status}`);
 const data=await response.json();
 return Object.values(data.query?.pages||{})
  .sort((a,b)=>(a.index||0)-(b.index||0))
  .map(page=>{
   let imageUrl;
   let descriptionUrl;
   try {
    imageUrl=new URL(page.thumbnail?.source);
    descriptionUrl=new URL(page.fullurl);
   } catch {return null;}
   if(imageUrl.protocol!=='https:' || !['thumb.wikimedia.org','upload.wikimedia.org'].includes(imageUrl.hostname)) return null;
   if(descriptionUrl.protocol!=='https:' || descriptionUrl.hostname!=='es.wikipedia.org') return null;
   return {
    imageUrl:imageUrl.href,
    title:plainMetadata(page.title||'Imagen relacionada'),
    artist:'',
    license:'',
    descriptionUrl:descriptionUrl.href
   };
  })
  .filter(Boolean)
  .filter((image,index,images)=>images.findIndex(item=>item.imageUrl===image.imageUrl)===index)
  .slice(0,IMAGE_SEARCH_LIMIT);
}

async function searchBingImages(query,fetchImpl=globalThis.fetch) {
 const url=new URL('https://www.bing.com/images/search');
 url.searchParams.set('q',query);
 url.searchParams.set('form','HDRSC3');
 const response=await fetchImpl(url,{headers:{'user-agent':'Mozilla/5.0 (compatible; HistoriaReissBot/1.0)'},signal:AbortSignal.timeout(12_000)});
 if(!response.ok) throw new Error(`Bing image search returned HTTP ${response.status}`);
 const html=await response.text();
 const images=[];
 for(const match of html.matchAll(/\bm="([^"]+)"/g)) {
  let metadata;
  try {
   metadata=JSON.parse(match[1].replace(/&quot;/g,'"').replace(/&amp;/g,'&'));
  } catch {continue;}
  let imageUrl;
  let descriptionUrl;
  try {
   imageUrl=new URL(metadata.turl);
   descriptionUrl=new URL(metadata.purl);
  } catch {continue;}
  if(imageUrl.protocol!=='https:' || !/^ts(?:e)?\d+\.mm\.bing\.net$/i.test(imageUrl.hostname)) continue;
  if(descriptionUrl.protocol!=='https:') continue;
  images.push({
   imageUrl:imageUrl.href,
   title:plainMetadata(metadata.t||query),
   artist:'',
   license:'',
   descriptionUrl:descriptionUrl.href
  });
  if(images.length===IMAGE_SEARCH_LIMIT) break;
 }
 return images.filter((image,index,all)=>all.findIndex(item=>item.imageUrl===image.imageUrl)===index);
}

export default [
 // Diagnóstico en grupos y privados: muestra solo la identidad del remitente autenticado.
 {name:'id', async run({reply,chatId,userId,rawMessage,sock}) {
  const key=rawMessage?.key;
  const ids=[userId,...(chatId.endsWith('@g.us')?[key?.participantAlt,key?.participant]:[key?.remoteJidAlt,chatId])].filter(x=>typeof x==='string').map(x=>x.replace(/:\d+@/,'@'));
  const pn=ids.find(x=>/^\d+@s\.whatsapp\.net$/.test(x));
  let lid=ids.find(x=>/^\d+@lid$/.test(x));
  if(!lid && pn) try {lid=await sock?.signalRepository?.lidMapping?.getLIDForPN(pn);} catch {}
  if(lid && !/^\d+@lid$/.test(lid)) lid=undefined;
  await reply('Tu identidad de WhatsApp\nNúmero JID: '+(pn||'No disponible')+'\nLID: '+(lid||'No disponible'));
 }},
 // Ping público: mide el tiempo real de envío de una respuesta a WhatsApp.
 ...['ping','p'].map(name=>({name,async run({reply,sock,chatId}){
  const start=performance.now();
  const sent=await reply('🏓 ¡Pong!\nEstado: Activo\nLatencia: midiendo…');
  const elapsed=performance.now()-start;
  if(!sent?.key) throw new Error('No se recibió la clave del mensaje');
  await sock.sendMessage(chatId,{text:styleBotReply('🏓 ¡Pong!\nEstado: Activo\nLatencia: '+elapsed.toFixed(2)+' ms','ping'),edit:sent.key});
 }})),
 {name:'tt', async run({reply,args}) {
  const link=args.join(' ').trim();
  if(!link) return reply('Uso: .tt <enlace de TikTok>. Para descargar, usa la opción oficial si el creador la permite.');
  let url;
  try { url=new URL(link); } catch { return reply('El enlace no parece válido. Usa un enlace https://www.tiktok.com/...'); }
  const allowedHosts=new Set(['tiktok.com','www.tiktok.com','m.tiktok.com','vm.tiktok.com','vt.tiktok.com']);
  if(url.protocol!=='https:' || !allowedHosts.has(url.hostname.toLowerCase())) {
   return reply('Ese no parece ser un enlace válido de TikTok. Usa un enlace https://www.tiktok.com/...');
  }
  await reply('Para respetar los permisos del creador, no descargo el video automáticamente. Ábrelo en TikTok y usa Compartir → Guardar video si esa opción está habilitada.');
 }},
 ...['pin','pinterest'].map(name=>({name,async run({reply,replyWithImage,args}) {
  const query=args.join(' ').trim();
  if(!query) return reply('Uso: .pin <contexto>. Enviaré hasta tres fotos relacionadas y un enlace de Pinterest.');
  if(query.length>200) return reply('El tema de búsqueda no puede superar los 200 caracteres.');
  try {
   const images=await searchWikimediaImages(query);
   if(images.length<IMAGE_SEARCH_LIMIT) {
    try {
     const additionalImages=await searchWikipediaImages(query);
     for(const image of additionalImages) {
      if(!images.some(existing=>existing.imageUrl===image.imageUrl)) images.push(image);
      if(images.length===IMAGE_SEARCH_LIMIT) break;
     }
    } catch(error) {
     console.error('[PIN] Falló la búsqueda complementaria de Wikipedia:',error?.name||'Error');
     if(!images.length) throw error;
    }
   }
   if(images.length<IMAGE_SEARCH_LIMIT) {
    try {
     const additionalImages=await searchBingImages(query);
     for(const image of additionalImages) {
      if(!images.some(existing=>existing.imageUrl===image.imageUrl)) images.push(image);
      if(images.length===IMAGE_SEARCH_LIMIT) break;
     }
    } catch(error) {
     console.error('[PIN] Falló la búsqueda complementaria de Bing:',error?.name||'Error');
     if(!images.length) throw error;
    }
   }
   if(!images.length) return reply(`No encontré imágenes para “${query}”.`);
   for(const image of images) {
    await replyWithImage(image.imageUrl);
   }
  } catch(error) {
   console.error('[PIN] Falló la búsqueda de imágenes:',error?.name||'Error');
   await reply('No pude buscar fotos ahora. Inténtalo de nuevo más tarde.');
  }
 }})),
 // Menú dinámico: se actualiza al registrar otro comando.
 {name:'menu', async run(ctx) {
  const sections=interactiveMenuCategories
   .map(category=>({
    id:category.id,
    title:category.title,
    commands:category.commands.filter(name=>ctx.commands.has(name)&&!adminNames.has(name))
   }))
   .filter(section=>section.commands.length);
  await ctx.replyWithList({
   title:'Historia Reiss',
   text:'Elige una categoría para ver sus comandos.',
   footer:'Toca una opción para continuar',
   buttonText:'Ver categorías',
   sections:[{title:'Menú',rows:sections.map(section=>({
    title:section.title,
    rowId:'menu:category:'+section.id,
    description:`${section.commands.length} opciones`
   }))}]
  });
 }},
 // Texto narrativo editable sin tocar el motor del bot.
 {name:'historia', async run({replyWithImage}) { await replyWithImage(historiaImageUrl,'📖 *Historia Reiss*\n\nEn un pequeño pueblo oculto entre montañas, existía un reloj que no marcaba horas, sino recuerdos olvidados...'); }},
 // Dato fijo; puede ampliarse a una colección posteriormente.
 {name:'dato', async run({reply}) { await reply('🏛️ *Dato curioso:* La Universidad de Oxford es más antigua que el Imperio Azteca.'); }},
 {name:'calc', async run({reply,args}) {
  try {
   const result=evaluateExpression(args.join(' '));
   const formatted=Number.isInteger(result)?String(result):String(Number(result.toPrecision(12)));
   await reply(`🧮 Resultado: ${formatted}`);
  } catch(error) {
   await reply(`🧮 ${error.message}`);
  }
 }},
 {name:'pagomovil', async run({reply,args,userId}) {
  if(await ownerPriority({userId})<90) return reply('Acceso denegado: solo un owner puede publicar avisos de pago móvil.');
  const amountInput=(args.at(-1)||'').replace(/^\(/,'').replace(/\)$/,'');
  const name=args.slice(0,-1).join(' ').replace(/^\(/,'').replace(/\)$/,'').trim();
  if(!name||!amountInput) return reply('Uso: .pagomovil <nombre de la persona> <monto>. Ejemplo: .pagomovil Ana Pérez 125,50');
  if(name.length>80||/[\r\n]/.test(name)) return reply('Escribe un nombre de hasta 80 caracteres en una sola línea.');
  if(!/^\d+(?:[.,]\d{1,2})?$/.test(amountInput)) return reply('El monto debe ser positivo y usar hasta dos decimales, por ejemplo: 125,50.');
  const amount=Number(amountInput.replace(',','.'));
  if(!Number.isFinite(amount)||amount<=0||amount>1_000_000_000_000) return reply('El monto indicado no es válido.');
  const formatted=new Intl.NumberFormat('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2}).format(amount);
  return reply(`⚠️ *Pago Móvil reportado (no verificado)*\nSe reporta un pago para *${name}* por *Bs. ${formatted}*.\nConfirma el abono en BNC antes de marcarlo como pagado. Este aviso no ejecuta ni verifica una transferencia.`);
 }},
 {name:'tag', async run({reply,args,chatId,userId,rawMessage,sock}) {
  if(!chatId.endsWith('@g.us')) return reply('Este comando solo funciona en grupos.');
  const text=args.join(' ').trim();
  if(!text) return reply('Uso: .tag <mensaje>. Menciona a todos los integrantes del grupo.');
  if(text.length>1000) return reply('El mensaje no puede superar los 1000 caracteres.');
  const {participants}=await sock.groupMetadata(chatId);
  const normalizeJid=jid=>typeof jid==='string'?jid.replace(/:\d+@/,'@'):undefined;
  const sender=participants.find(participant=>
   [participant.id,participant.jid,participant.phoneNumber].some(jid=>normalizeJid(jid)===userId)
  );
  if(!['admin','superadmin'].includes(sender?.admin)) {
   return reply('Solo los administradores del grupo pueden usar .tag.');
  }
  return sock.sendMessage(chatId,{text,mentionAll:true},{quoted:rawMessage});
 }},
 // Consulta únicamente el perfil de quien envía el mensaje.
 {name:'perfil', async run({reply,db,userId}) { const u=await db.getStats(userId); const title=SHOP_ITEMS.find(item=>item.id===u.equipped_title)?.title||u.equipped_title; await reply('👤 *Tu perfil*\n• Coins: '+u.coins+'\n• Nivel: '+u.level+'\n• XP: '+u.xp+(title?'\n• Título: '+title:'')); }},
 // Muestra estadísticas personales sin publicar identificadores privados.
 {name:'stats', async run({reply,db,userId}) { const u=await db.getStats(userId); await reply('📊 *Estadísticas*\n• Mensajes: '+u.messages+'\n• Coins: '+u.coins+'\n• XP: '+u.xp+'\n• Nivel: '+u.level); }}
];
