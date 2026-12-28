import test from 'node:test';
import assert from 'node:assert/strict';
import {handleAdmin,visibleAdminNames,adminNames} from '../commands/admin.js';
import {commands} from '../commands/index.js';
test('el menú interactivo no expone comandos administrativos',async()=>{
 assert.deepEqual(visibleAdminNames(0),[]);
 assert.ok(visibleAdminNames(90).includes('reload'));
 assert.ok(visibleAdminNames(90).includes('setcode'));
 assert.ok(visibleAdminNames(90).includes('rollback'));
 assert.ok(visibleAdminNames(90).includes('code'));
 assert.ok(!visibleAdminNames(90).includes('setowner'));
 assert.deepEqual(visibleAdminNames(100),[...adminNames]);
 let output;
 const id='584149164536@s.whatsapp.net';
 const ctx={commands,userId:id,chatId:id,replyWithList:async list=>{output=list;}};
 await commands.get('menu').run(ctx);
 assert.deepEqual(output.sections[0].rows.map(row=>row.rowId),[
  'menu:category:general',
  'menu:category:tools',
  'menu:category:economy',
  'menu:category:stickers',
  'menu:category:community'
 ]);
 assert.doesNotMatch(JSON.stringify(output),/setcode|setowner|restart|getcode/);
 let adminOutput;
 await handleAdmin({command:'admin',reply:async text=>{adminOutput=text;}});
 assert.match(adminOutput,/\.setcode/);
 assert.match(adminOutput,/\.setowner — Solo owner principal/);
 assert.match(adminOutput,/\.code — Solicitar subbot; activar\/desactivar solo owners/);
});
test('solo los owners pueden pausar y reactivar solicitudes de subbot',async()=>{
 let enabled;
 const subbots={
  setCodeEnabled:async value=>{enabled=value;},
  getStatus:()=>({codeEnabled:enabled,connected:2,registered:2,pending:1})
 };
 const replies=[];
 const owner='584149164536@s.whatsapp.net';
 await handleAdmin({command:'code',args:['off'],userId:owner,subbots,reply:async text=>replies.push(text)});
 assert.equal(enabled,false);
 assert.match(replies[0],/desactivado/);
 await handleAdmin({command:'code',args:['status'],userId:owner,subbots,reply:async text=>replies.push(text)});
 assert.match(replies[1],/Subbots conectados: 2/);
 await handleAdmin({command:'code',args:['on'],userId:owner,subbots,reply:async text=>replies.push(text)});
 assert.equal(enabled,true);

 let denied;
 await handleAdmin({command:'code',args:['on'],userId:'999999999@s.whatsapp.net',subbots,reply:async text=>{denied=text;}});
 assert.equal(enabled,true);
 assert.match(denied,/Acceso administrativo denegado/);
});
test('solo un owner puede limpiar credenciales antiguas de un subbot',async()=>{
 let requestedPhone;
 const replies=[];
 const subbots={resetSession:async phone=>{requestedPhone=phone;return {ok:true};}};
 await handleAdmin({
  command:'code',args:['reset','123456789'],userId:'584149164536@s.whatsapp.net',
  subbots,reply:async text=>replies.push(text)
 });
 assert.equal(requestedPhone,'123456789');
 assert.match(replies[0],/Se borró la sesión guardada/);

 await handleAdmin({
  command:'code',args:['reset','123456789'],userId:'999999999@s.whatsapp.net',
  subbots,reply:async text=>replies.push(text)
 });
 assert.equal(requestedPhone,'123456789');
 assert.match(replies[1],/Acceso administrativo denegado/);
});
test('.restart reconecta WhatsApp sin terminar el proceso del hosting',async()=>{
 let restarted=0;
 const replies=[];
 await handleAdmin({
  command:'restart',args:[],userId:'584149164536@s.whatsapp.net',
  reloadSocket:()=>{restarted++;},
  reply:async text=>replies.push(text)
 });
 assert.equal(restarted,1);
 assert.match(replies[0],/el servidor seguirá encendido/);

 let unavailable;
 await handleAdmin({
  command:'restart',args:[],userId:'584149164536@s.whatsapp.net',
  reply:async text=>{unavailable=text;}
 });
 assert.match(unavailable,/No se puede reiniciar la conexión/);
});
test('.pagomovil publica solo avisos de pago reportado y limita el comando a owners',async()=>{
 const command=commands.get('pagomovil');
 const replies=[];
 await command.run({
  userId:'584149164536@s.whatsapp.net',
  args:['(Ana','Pérez)','(125,50)'],
  reply:async text=>replies.push(text)
 });
 assert.match(replies[0],/Ana Pérez/);
 assert.match(replies[0],/125,50/);
 assert.match(replies[0],/reportado \(no verificado\)/);
 assert.match(replies[0],/no ejecuta ni verifica una transferencia/);

 await command.run({
  userId:'999999999@s.whatsapp.net',
  args:['Ana','125'],
  reply:async text=>replies.push(text)
 });
 assert.match(replies[1],/solo un owner/);

 await command.run({
  userId:'584149164536@s.whatsapp.net',
  args:['Ana','ciento'],
  reply:async text=>replies.push(text)
 });
 assert.match(replies[2],/monto debe ser positivo/);
});
