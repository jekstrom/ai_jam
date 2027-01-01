import { firefox } from '/workspace/repos/ai_jam-spike/node_modules/playwright-core/index.mjs';
const env={...process.env};
if(process.argv[2]==='nodisplay'){delete env.DISPLAY; delete env.WAYLAND_DISPLAY;}
if(process.argv[3]==='soft'){env.LIBGL_ALWAYS_SOFTWARE='1';env.GALLIUM_DRIVER='llvmpipe';}
const b=await firefox.launch({headless:process.argv[4]!=='headed',env});
try{
 const p=await b.newPage();
 p.on('console',m=>console.log('console',m.text()));
 await p.goto('data:text/html,<canvas id=c></canvas>');
 console.log(JSON.stringify(await p.evaluate(async()=>{
   const c=document.getElementById('c'); let err=null;
   c.addEventListener('webglcontextcreationerror',e=>err=e.statusMessage);
   const gl=c.getContext('webgl2');
   let gpu=null;
   if(navigator.gpu){try{const a=await navigator.gpu.requestAdapter();gpu=a?'adapter':'null';}catch(e){gpu=String(e)}}
   return {webgl2:!!gl,renderer:gl&&gl.getParameter(gl.RENDERER),err,gpu};
 })));
}finally{await b.close()}
