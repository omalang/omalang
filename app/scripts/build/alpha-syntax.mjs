// Lex only. Never import or evaluate a candidate member.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
import {runtimeSites} from './alpha-runtime.mjs';

const require=createRequire(import.meta.url);
export function scriptTree(source) {
  return require('next/dist/compiled/acorn').parse(source,{ecmaVersion:'latest',sourceType:'module'});
}
export function walk(node,visit,parent=null) {
  if(!node || typeof node!=='object')return;
  if(Array.isArray(node)) {
    for(const child of node)walk(child,visit,parent);
  } else if(node.type) {
    visit(node,parent);
    for(const child of Object.values(node))walk(child,visit,node);
  }
}

// A registration grants its two argument literals only. Resolve immutable
// module constants conservatively, refusing shadowing and unrelated uses.
function clientSites(tree) {
  const constants=new Map(),uses=new Map(),allowed=new Set(),roles=new Map();
  for(const statement of tree.body){
    const declaration=statement.type==='ExportNamedDeclaration'?statement.declaration:statement;
    if(declaration?.kind==='const')for(const {id,init} of declaration.declarations)
      if(id.type==='Identifier')constants.set(id.name,{id,init});
  }
  function bind(node,role,expected) {
    if(node.type==='Identifier'){
      const binding=constants.get(node.name);
      assert.ok(binding,'missing registration constant');
      allowed.add(node);
      allowed.add(binding.id);
      node=binding.init;
    }
    const token=node.type==='TemplateLiteral'&&node.expressions.length===0?node.quasis[0]:node;
    const value=token.type==='TemplateElement'?token.value.cooked:token.type==='Literal'?token.value:null;
    assert.equal(value,expected,'wrong registration '+role);
    roles.set(token,role);
  }
  walk(tree,node=>{
    if(node.type==='Identifier' && constants.has(node.name)){
      if(!uses.has(node.name))uses.set(node.name,[]);
      uses.get(node.name).push(node);
    }
    if(node.type!=='CallExpression')return;
    const {callee,arguments:args}=node;
    if(callee.property?.name==='register' && callee.object?.property?.name==='serviceWorker' &&
       !callee.computed&&!callee.object.computed){
      assert.ok(args.length===2 && args[1].type==='ObjectExpression','invalid registration');
      const fields=new Map();
      for(const field of args[1].properties){
        const key=field.key?.name??field.key?.value;
        assert.ok(field.kind==='init'&&!field.computed&&!field.method&&!fields.has(key) &&
          ['scope','updateViaCache'].includes(key),'invalid registration option');
        fields.set(key,field.value);
      }
      assert.ok(fields.has('scope'),'missing registration scope');
      if(fields.has('updateViaCache'))bind(fields.get('updateViaCache'),'cache','none');
      bind(args[0],'target','/app-shell-sw.js');
      bind(fields.get('scope'),'scope','/');
    }
    // React's emitted anchor and the Next router use the same public routes.
    const fn=callee.type==='SequenceExpression'?callee.expressions.at(-1):callee;
    if(['jsx','jsxs','createElement'].includes(fn.property?.name) &&
       args[0]?.value==='a' && args[1]?.type==='ObjectExpression'){
      for(const field of args[1].properties)
        if(!field.computed&&(field.key?.name??field.key?.value)==='href')roles.set(field.value,'route');
    }
    if(['push','replace','prefetch'].includes(callee.property?.name)&&
       callee.object?.name==='router'&&args.length)roles.set(args[0],'route');
  });
  for(const {id} of constants.values())if(allowed.has(id))
    assert.ok(uses.get(id.name).every(use=>allowed.has(use)),'ambiguous registration constant');
  return roles;
}

function script(source,base,tokens,client,runtime=false) {
  const runtimeSite=runtime?runtimeSites(source):null;
  const tree=scriptTree(source);
  const roles=client?clientSites(tree):new Map();
  const next=new Set();
  walk(tree,(node,parent)=>{
    if(node.type==='CallExpression' && node.callee.property?.name==='push' &&
        node.callee.object?.property?.name==='__next_f' && node.callee.object.object?.name==='self' &&
        !node.callee.computed && !node.callee.object.computed && node.arguments.length===1 &&
        node.arguments[0]?.type==='ArrayExpression' && node.arguments[0].elements.length===2 &&
        node.arguments[0].elements[0]?.value===1)
      next.add(node.arguments[0].elements[1]);
    if(runtimeSite && node.regex && runtimeSite(node,parent,node.raw)){
      tokens.push({kind:'runtime',start:base+node.start,raw:node.raw,value:node.raw});
      return;
    }
    const template=node.type==='TemplateElement';
    if(!template && !(node.type==='Literal'&&typeof node.value==='string'))return;
    const value=template?node.value.cooked:node.value;
    assert.equal(typeof value,'string');
    const start=node.start+(template?0:1),end=node.end-(template?0:1);
    const raw=source.slice(start,end);
    const call=parent.type==='CallExpression'&&parent.arguments[0]===node;
    const delimiter=call && ['split','join'].includes(parent.callee.property?.name) && raw==='/';
    const kind=delimiter?'delimiter':parent.type==='ImportExpression'?'import':next.has(node)?'flight':'string';
    const role=roles.get(node)??kind;
    const site=role==='string' && runtimeSite?.(node,parent,raw);
    tokens.push({kind:site?'runtime':role,start:base+start,raw,value});
  });
}

export function tokensOf(name,text,client=false,runtime=false) {
  const tokens=[];
  if(/\.html$/i.test(name)||(!/\.m?js$/i.test(name)&&/<script\b/i.test(text))) {
    const doc=require('next/dist/compiled/node-html-parser').parse(text,{comment:true});
    for(const tag of doc.querySelectorAll('script,link,img,a,source,meta')) {
      const open=tag.range[0],name=tag.rawTagName.toLowerCase();
      // A quote followed by a void tag's closing slash is markup. Keep the
      // complete attribute and its closing quote in the subsequent scan.
      const close=tag.range[1]-2;
      if(['link','meta','img','source'].includes(name) && text.slice(close,close+2)==='/>')
        tokens.push({kind:'close',start:close,raw:'/',value:'/'});
      const attrs=tag.rawAttrs,offset=text.indexOf(attrs,open);
      for(const match of attrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
        const key=match[1].toLowerCase(),raw=match[2]??match[3]??match[4];
        if(!['src','href'].includes(key))continue;
        tokens.push({scriptSrc:name==='script'&&key==='src',kind:name==='a'?'page':'asset',start:offset+match.index+match[0].indexOf(raw,match[0].indexOf('=')+1),
          raw,value:tag.getAttribute(key)});
      }
      if(name==='script')for(const body of tag.childNodes){
        if(!body.rawText.trim())continue;
        if(/json/i.test(tag.getAttribute('type')??'')) {
          script('('+body.rawText+')',body.range[0]-1,tokens,false);
        } else script(body.rawText,body.range[0],tokens,client);
      }
    }
  } else if(/\.m?js$/i.test(name)||/^\s*(?:const|let|var)\s/.test(text))script(text,0,tokens,client,runtime);
  return tokens.sort((a,b)=>a.start-b.start);
}

// Only literal delimiter arguments and parsed tag closures need no inventory.
export function strings(name,text) {
  const values=[];
  let clean='',last=0;
  for(const token of tokensOf(name,text)) {
    if(token.kind==='delimiter'||token.kind==='close') {
      clean+=text.slice(last,token.start)+(token.kind==='close'?' ':'public');
      last=token.start+token.raw.length;
    } else values.push(token.value);
  }
  return {text:clean+text.slice(last),values};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
{
  const text=fs.readFileSync(0,'utf8'),name=process.argv[2];
  const result=process.argv[3]==='chunk'?tokensOf(name,text,true,true)
    .filter(t=>t.kind==='runtime'||(['scope','target','route','import'].includes(t.kind)&&t.value.startsWith('/')))
    .map(t=>[Buffer.byteLength(text.slice(0,t.start)),t.raw,t.kind]):
    process.argv[3]==='client'?tokensOf(name,text,true)
    .filter(t=>t.kind==='target'||t.kind==='scope')
    .map(t=>[Buffer.byteLength(text.slice(0,t.start)),t.raw]):strings(name,text);
  process.stdout.write(JSON.stringify(result));
}
