import test from 'node:test';
import assert from 'node:assert/strict';
import chatgptCommands, {answerAsHistoria, requestHistoriaAI} from '../commands/chatgpt.js';

test('.chatgpt consulta la API con la personalidad de Historia', async()=>{
 let request;
 const prompt='¿Cómo puedo ayudar a una amiga?';
 const answer=await requestHistoriaAI(prompt,{
  apiKey:'test-api-key',
  model:'test-model',
  fetchImpl:async(url,options)=>{
   request={url,options};
   return {ok:true,status:200,json:async()=>({choices:[{message:{content:'  Cuenta conmigo.  '}}]})};
  }
 });
 assert.equal(answer,'Cuenta conmigo.');
 assert.equal(request.url,'https://api.openai.com/v1/chat/completions');
 assert.equal(request.options.headers.authorization,'Bearer test-api-key');
 const body=JSON.parse(request.options.body);
 assert.equal(body.model,'test-model');
 assert.equal(body.messages[1].content,prompt);
 assert.match(body.messages[0].content,/Historia Reiss/);
});

test('usa la URL base y el modelo configurados por Bot Hosting',async()=>{
 let request;
 await requestHistoriaAI('Hola',{
  apiKey:'test-api-key',
  baseUrl:'https://bot-hosting.net/api/ai/v1',
  model:'gpt-6-luna',
  fetchImpl:async(url,options)=>{
   request={url,options};
   return {ok:true,status:200,json:async()=>({choices:[{message:{content:'Hola.'}}]})};
  }
 });
 assert.equal(request.url,'https://bot-hosting.net/api/ai/v1/chat/completions');
 assert.equal(JSON.parse(request.options.body).model,'gpt-6-luna');
});

test('.chatgpt reporta cuando falta la clave de API', async()=>{
 await assert.rejects(
  requestHistoriaAI('Hola',{apiKey:'',fetchImpl:async()=>assert.fail('No debe llamar a la API')}),
  error=>error.code==='NO_API_KEY' && /BOTHOSTING_AI_API_KEY/.test(error.userMessage)
 );
});

test('rechaza una URL base insegura antes de enviar la clave',async()=>{
 await assert.rejects(
  requestHistoriaAI('Hola',{
   apiKey:'test-api-key',
   baseUrl:'http://bot-hosting.net/api/ai/v1',
   fetchImpl:async()=>assert.fail('No debe llamar a una URL HTTP')
  }),
  error=>error.code==='INVALID_API_BASE_URL'
 );
});

test('.chatgpt pide una pregunta si no se proporciona texto', async()=>{
 let response;
 await chatgptCommands[0].run({
  args:[],
  reply:async text=>{response=text;}
 });
 assert.match(response,/Escribe tu pregunta/);
});

test('Historia puede invocar una función permitida mediante tools',async()=>{
 let request, executed;
 const result=await answerAsHistoria('Historia, muéstrame mis estadísticas',{
  allowedCommands:['stats'],
  executeCommand:async(command,args)=>{executed={command,args};},
  apiKey:'test-api-key',
  fetchImpl:async(url,options)=>{
   request={url,options};
   return {ok:true,status:200,json:async()=>({choices:[{message:{
    tool_calls:[{id:'call-1',type:'function',function:{
     name:'run_bot_command',
     arguments:JSON.stringify({command:'stats',arguments:''})
    }}]
   }}]})};
  }
 });
 assert.equal(result,null);
 assert.deepEqual(executed,{command:'stats',args:''});
 const body=JSON.parse(request.options.body);
 assert.deepEqual(body.tools[0].function.parameters.properties.command.enum,['stats']);
 assert.equal(body.parallel_tool_calls,false);
 assert.match(body.messages[0].content,/\.stats/);
});
