// Previews run under `sandbox allow-scripts`, an opaque origin where merely
// reading window.localStorage or window.sessionStorage throws SecurityError. A
// bundled app that touches either while it starts dies there and shows a blank
// page. This script stands an in-memory Storage in for each one the browser
// refuses; what a page saves lasts until it is reloaded. It leaves working
// storage alone, and removes its own tag so the page's DOM is as uploaded.
//
// Changing what a preview is served with? Bump INJECT_REV in serve.ts.
export const STORAGE_SHIM = `<script>(function(){
function make(){
var m=new Map(),api={
getItem:function(k){k=String(k);return m.has(k)?m.get(k):null;},
setItem:function(k,v){m.set(String(k),String(v));},
removeItem:function(k){m.delete(String(k));},
clear:function(){m.clear();},
key:function(i){var k=Array.from(m.keys())[i>>>0];return k===undefined?null:k;}
};
return new Proxy(Object.create(window.Storage?window.Storage.prototype:null),{
get:function(t,k){if(typeof k==="symbol")return t[k];if(k==="length")return m.size;if(Object.prototype.hasOwnProperty.call(api,k))return api[k];return m.has(k)?m.get(k):t[k];},
set:function(t,k,v){if(typeof k==="symbol")t[k]=v;else m.set(k,String(v));return true;},
has:function(t,k){return m.has(k)||k in api||k in t;},
deleteProperty:function(t,k){if(typeof k==="symbol")return delete t[k];m.delete(k);return true;},
ownKeys:function(t){return Array.from(m.keys()).concat(Object.getOwnPropertySymbols(t));},
getOwnPropertyDescriptor:function(t,k){return m.has(k)?{value:m.get(k),writable:true,enumerable:true,configurable:true}:Object.getOwnPropertyDescriptor(t,k);}
});
}
["localStorage","sessionStorage"].forEach(function(n){
try{if(window[n])return;}catch(e){}
try{Object.defineProperty(window,n,{value:make(),enumerable:true,configurable:true});}catch(e){}
});
var s=document.currentScript;if(s)s.remove();
})();</script>`;

const WAIT = -1;
const SKIP = -2;

// Where the shim goes: ahead of every script the page has, but after its
// doctype, since a tag in front of a doctype puts the page in quirks mode.
// `head` holds one character per byte, so the result is a byte offset. WAIT
// asks for more bytes; SKIP leaves the page as it is.
function shimOffset(head: string, final: boolean): number {
  const undecided = final ? SKIP : WAIT;
  if (head.length < 3 && !final) return WAIT;
  // A UTF-16 byte order mark: ASCII bytes would not decode after it, and ahead
  // of it they would hide it from the browser.
  if (head.startsWith("\xff\xfe") || head.startsWith("\xfe\xff")) return SKIP;
  let i = head.startsWith("\xef\xbb\xbf") ? 3 : 0;
  for (;;) {
    while (i < head.length && "\t\n\f\r ".includes(head[i])) i++;
    const next = head.slice(i, i + 9).toLowerCase();
    if (next.startsWith("<!--")) {
      const close = /--!?>/g;
      close.lastIndex = i + 2; // so that the empty form `<!-->` closes too
      if (!close.exec(head)) return undecided;
      i = close.lastIndex;
    } else if (next === "<!doctype" || next.startsWith("<?")) {
      const end = head.indexOf(">", i) + 1;
      if (!end) return undecided;
      if (next === "<!doctype") return end;
      i = end; // `<?xml ...?>` parses as a comment
    } else if (!final && ("<!doctype".startsWith(next) || "<!--".startsWith(next))) {
      return WAIT; // the bytes so far could still become either
    } else {
      return i;
    }
  }
}

// How much of a page to read while looking for its doctype.
const MAX_HEAD_BYTES = 64 * 1024;

// Streams the page through with the shim inserted, holding back only the bytes
// before the insertion point.
export function injectStorageShim(): TransformStream<Uint8Array, Uint8Array> {
  const shim = new TextEncoder().encode(STORAGE_SHIM);
  let head: Uint8Array | null = new Uint8Array(0);

  function release(final: boolean, controller: TransformStreamDefaultController<Uint8Array>): void {
    if (!head) return;
    const seen = head.subarray(0, MAX_HEAD_BYTES);
    let text = "";
    for (let i = 0; i < seen.length; i += 4096) text += String.fromCharCode(...seen.subarray(i, i + 4096));
    const at = shimOffset(text, final || head.length >= MAX_HEAD_BYTES);
    if (at === WAIT) return;
    if (at > 0) controller.enqueue(head.subarray(0, at));
    if (at !== SKIP) controller.enqueue(shim);
    const rest = head.subarray(Math.max(at, 0));
    if (rest.length) controller.enqueue(rest);
    head = null;
  }

  return new TransformStream({
    transform(chunk, controller) {
      if (!head) {
        controller.enqueue(chunk);
        return;
      }
      const joined = new Uint8Array(head.length + chunk.length);
      joined.set(head, 0);
      joined.set(chunk, head.length);
      head = joined;
      release(false, controller);
    },
    flush(controller) {
      release(true, controller);
    },
  });
}
