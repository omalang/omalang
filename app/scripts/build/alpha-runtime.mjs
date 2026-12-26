// Next 16.4.5 client runtime syntax. Only called for actual script dependencies
// after worker/list/source verification. A marker alone never grants a span.
import {createHash} from 'node:crypto';

// The same bundled core-js implementation is shipped by both compilers. Pin
// its exact bytes independently of the producer, then select only the URL
// parser delimiters, string escaping and RegExp/JSON feature probes below.
// Source: next/dist/build/polyfills/polyfill-nomodule.js.
const polyfill='0973c1d64c88adc8e3c950410cb58b288f72118d5965b78049438deb8f2f9683';
const polyStrings=new Set(['/', '//', '/a/i', '/a/b', '/./', '\\\\', '\\\\x', '\\\\u', '\\\\x61b',
  '"\\\\udf06\\\\ud834"', '"\\\\udead"']);
const polyRegex=new Set(['/a/g','/./','/Version\\/10(?:\\.\\d+){1,2}(?: [\\w./]+)?(?: Mobile\\/\\w+)? Safari\\//']);
const processBase='/ROOT/node_modules/next/dist/compiled/process/';
const conflict="You can not have a '_next' folder inside of your public folder. This conflicts with the internal '/_next' route. https://nextjs.org/docs/messages/public-next-folder-conflict";

export function runtimeSites(source) {
  const poly=createHash('sha256').update(source).digest('hex')===polyfill;
  const turbo=source.startsWith('(()=>{') && source.includes('globalThis.TURBOPACK') &&
    source.includes('TURBOPACK_CHUNK_BASE_PATH');
  const webpack=source.startsWith('(()=>{') && source.includes('webpackChunk_N_E');
  const modules=source.startsWith('(self.webpackChunk_N_E=') || source.startsWith('"use strict";(self.webpackChunk_N_E=') ||
    source.startsWith('(globalThis.TURBOPACK||');
  if(!poly&&!turbo&&!webpack&&!modules)return null;

  return (node,parent,raw)=>{
    if(poly)return node.regex?polyRegex.has(raw):polyStrings.has(raw);
    if(!node.regex && !raw.startsWith('/') && raw!=='\\\\' && raw!=='x:/' && raw!==conflict)return false;
    const op=parent.operator,kind=parent.type;
    const left=source.slice(Math.max(0,node.start-80),node.start);
    const right=source.slice(node.end,node.end+80);
    if(webpack)return raw==='/_next/' && op==='=' && parent.left?.property?.name==='p' &&
      /\.createScriptURL\(\w+\),\w+\.p=$/.test(left);
    if(turbo){
      if(raw==='/_next/')return parent.alternate===node && parent.consequent?.name==='TURBOPACK_CHUNK_BASE_PATH';
      if(raw==='x:/')return kind==='NewExpression' && parent.callee.name==='URL' && parent.arguments[1]===node;
      if(kind!=='TemplateLiteral')return false;
      if(raw==='/ROOT/')return /\.P=function\(\w+\)\{return.$/.test(left) && /^\$\{\w+\?\?""\}/.test(right);
      return raw==='/' && left.endsWith('??"ROOT")}') && /^\$\{\w+\.split\("\/"\)\.map\(encodeURIComponent\)/.test(right);
    }
    // React DOM comment sentinels, CSS escape pattern and hex prefix.
    if(node.regex)return raw==='/[\\n"\\\\]/g' && kind==='VariableDeclarator' && right.includes('.charCodeAt(0)');
    if(raw==='\\\\')return op==='+' && /^\+\w+\.charCodeAt\(0\)\.toString\(16\)/.test(right);
    if(raw==='/$'||raw==='/&')return ['===','!=='].includes(op) &&
      /nodeType|\.data|\/\$|\/&|Sibling/.test(left+right);
    if(raw==='//'||raw===processBase)return op==='=' && parent.left?.property?.name==='ab' &&
      left.endsWith('.ab=') && /^,\w+\.exports=\w+\(156\)/.test(right);
    if(raw===conflict)return kind==='VariableDeclarator' && left.includes('next-rsc-action-client-wrapper');
    if(raw==='/_not-found')return (kind==='VariableDeclarator' && left.includes('"__DEFAULT__"')) ||
      (op==='!==' && left.includes('DEFAULT_SEGMENT_KEY')) || (op==='===' && right.includes('?"_not-found"'));
    if(raw==='/_index')return parent.consequent===node && left.endsWith('.ROOT_SEGMENT_REQUEST_KEY?');
    if(raw==='/_tree')return kind==='VariableDeclarator' && left.includes('.nextUrl') && right.includes('.RSC_HEADER]');
    if(raw==='/_head')return kind==='VariableDeclarator' && right.includes('"/_not-found"');
    if(kind==='CallExpression' && parent.arguments.length===1){
      const method=parent.callee.property?.name;
      if(raw==='/index.txt')return method==='endsWith' && right.includes('.normalize');
      if(raw==='/@')return method==='includes' && (left+right).includes('.localeCompare(');
      if(raw==='/')return ['startsWith','endsWith'].includes(method) &&
        /pathname|new URL|\.slice\(0,-1\)|index\.txt|:\x60\/\$\{/.test(left+right);
    }
    if(raw!=='/')return false;
    if(kind==='TemplateLiteral')return parent.expressions.length>0 && /pathname=|normalizeAppPath|\.join\("\/"\)|\.startsWith\("\/"\)|"route"===|"children"===|\.isGroupSegment|if\(null!==/.test(left+right);
    if(kind==='ReturnStatement')return left.endsWith('.cwd=function(){return') || right.includes('(__SLOT__)');
    if(kind==='Property')return parent.key?.name==='debugNameContext' && right.startsWith(',url:');
    if(kind==='AssignmentExpression')return left.endsWith('window.location.href=') && left.includes('history.back()');
    if(op==='||')return left.includes('isGroupSegment') && right.startsWith('}function');
    if(op==='===')return /__SLOT__|normalizeAppPath|Invalid interception route|\.slice\(1\)|\.split\("\/"\)/.test(left+right);
    if(op==='+')return /replace\(\w+,"\$&\/"\)\+$|\.startsWith\(\w+\+$|\.endsWith\("\/"\)\?\w+:\w+\+$/.test(left) ||
      /__SLOT__|case"\(\.\)"|case"\(\.\.\.\)"/.test(left) || right.startsWith('+("children"===');
    return false;
  };
}
