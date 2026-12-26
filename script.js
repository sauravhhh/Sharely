'use strict';
const $=id=>document.getElementById(id);
let peer=null,conn=null,pending=null,room='',isHost=false,approved=false;
let incoming=null;
const CHUNK=64*1024;
function toast(m){const t=$('toast');t.textContent=m;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),2600)}
function setStatus(m,on=false){$('status').textContent=m;$('status').classList.toggle('on',on)}
function setEnabled(){const ok=!!conn&&conn.open&&approved;['sendText','sendPass','sendFile'].forEach(id=>$(id).disabled=!ok);$('disconnectBtn').hidden=!peer}
function makeCode(){const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';let s='';const a=new Uint32Array(8);crypto.getRandomValues(a);for(let i=0;i<8;i++)s+=chars[a[i]%chars.length];return s}
function cleanCode(v){return (v||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,8)}
function roomLink(){return location.origin+location.pathname+'?room='+room}
async function copyText(t,msg){try{await navigator.clipboard.writeText(t);toast(msg)}catch(e){prompt('Copy:',t)}}
function resetPeer(){try{conn&&conn.close()}catch(e){}try{pending&&pending.close()}catch(e){}try{peer&&peer.destroy()}catch(e){}peer=null;conn=null;pending=null;approved=false;$('approveBox').hidden=true;setEnabled()}
function wire(c,hostSide){
  c.on('data',data=>handleData(c,data,hostSide));
  c.on('close',()=>{if(conn===c){conn=null;approved=false;setStatus('Disconnected');setEnabled();toast('Other device disconnected')}});
  c.on('error',e=>toast('Connection error'));
}
function acceptConnection(c){
  conn=c;approved=true;$('approveBox').hidden=true;setStatus('Connected',true);setEnabled();toast('Connected');
  if(isHost)c.send({type:'accepted'});
}
function handleData(c,data,hostSide){
  if(!data||typeof data!=='object')return;
  if(data.type==='hello'&&isHost){
    if(conn&&conn.open){c.send({type:'rejected',reason:'Room full'});setTimeout(()=>c.close(),300);return}
    pending=c;$('approveBox').hidden=false;setStatus('Approval needed');toast('Approve the other device');return;
  }
  if(data.type==='accepted'&&!isHost){acceptConnection(c);return}
  if(data.type==='rejected'){toast(data.reason||'Rejected');setStatus('Rejected');return}
  if(c!==conn||!approved)return;
  if(data.type==='text')addReceived('Text',data.value);
  else if(data.type==='password')addReceived('Password'+(data.label?' · '+data.label:''),data.value,true);
  else if(data.type==='file-start'){
    incoming={name:data.name,size:data.size,mime:data.mime||'application/octet-stream',parts:[],received:0};
    $('recvProgress').hidden=false;$('recvProgress').value=0;toast('Receiving '+data.name);
  }else if(data.type==='file-chunk'&&incoming){
    const buf=data.data instanceof ArrayBuffer?data.data:(data.data&&data.data.buffer?data.data.buffer:data.data);
    incoming.parts.push(buf);incoming.received+=buf.byteLength||0;
    $('recvProgress').value=incoming.size?Math.min(100,incoming.received/incoming.size*100):0;
  }else if(data.type==='file-end'&&incoming){
    const blob=new Blob(incoming.parts,{type:incoming.mime});
    addFileReceived(incoming.name,blob);incoming=null;$('recvProgress').hidden=true;toast('File received');
  }
}
function createRoom(){
  resetPeer();isHost=true;room=makeCode();
  $('roomCode').textContent=room;$('roomBox').hidden=false;$('qr').innerHTML='';
  new QRCode($('qr'),{text:roomLink(),width:190,height:190,correctLevel:QRCode.CorrectLevel.M});
  setStatus('Waiting');setEnabled();
  peer=new Peer('sharely-'+room.toLowerCase(),{debug:0});
  peer.on('open',()=>{setStatus('Waiting for device');toast('Room created')});
  peer.on('connection',c=>wire(c,true));
  peer.on('error',e=>{
    if(e.type==='unavailable-id'){createRoom();return}
    setStatus('Error');toast('Error: '+e.type);
  });
  peer.on('disconnected',()=>{if(peer&&!peer.destroyed)peer.reconnect()});
}
function joinRoom(code){
  code=cleanCode(code||$('joinCode').value);
  if(code.length!==8){toast('Enter 8 character code');return}
  resetPeer();isHost=false;room=code;$('joinCode').value=code;setStatus('Connecting');setEnabled();
  peer=new Peer(undefined,{debug:0});
  peer.on('open',()=>{
    const c=peer.connect('sharely-'+room.toLowerCase(),{reliable:true});
    wire(c,false);
    c.on('open',()=>{pending=c;setStatus('Waiting approval');c.send({type:'hello'})});
  });
  peer.on('error',e=>{setStatus('Error');toast(e.type==='peer-unavailable'?'Room not found. Check code.':'Error: '+e.type)});
}
function addReceived(kind,value,isPassword=false){
  $('emptyReceived')?.remove();
  const box=document.createElement('div');box.className='item';
  const k=document.createElement('div');k.className='kind';k.textContent=kind;
  const v=document.createElement('div');v.className='value';v.textContent=isPassword?'••••••••':value;
  const row=document.createElement('div');row.className='row';
  if(isPassword){
    const show=document.createElement('button');show.textContent='Show';
    show.onclick=()=>{const hidden=v.textContent.startsWith('•');v.textContent=hidden?value:'••••••••';show.textContent=hidden?'Hide':'Show'};
    row.append(show);
  }
  const copy=document.createElement('button');copy.textContent='Copy';copy.onclick=()=>copyText(value,'Copied');
  row.append(copy);box.append(k,v,row);$('received').prepend(box);
}
function addFileReceived(name,blob){
  $('emptyReceived')?.remove();
  const box=document.createElement('div');box.className='item';
  const k=document.createElement('div');k.className='kind';k.textContent='File';
  const v=document.createElement('div');v.className='value';v.textContent=name+' ('+formatSize(blob.size)+')';
  const a=document.createElement('a');a.className='download';a.textContent='Download';a.href=URL.createObjectURL(blob);a.download=name;
  box.append(k,v,a);$('received').prepend(box);
}
function formatSize(n){if(n<1024)return n+' B';if(n<1048576)return (n/1024).toFixed(1)+' KB';return (n/1048576).toFixed(1)+' MB'}
async function sendFile(){
  const f=$('fileInput').files[0];
  if(!f){toast('Choose a file');return}
  if(!conn||!approved)return;
  $('sendFile').disabled=true;$('sendProgress').hidden=false;$('sendProgress').value=0;
  try{
    conn.send({type:'file-start',name:f.name,size:f.size,mime:f.type});
    let offset=0;
    while(offset<f.size){
      const buf=await f.slice(offset,offset+CHUNK).arrayBuffer();
      conn.send({type:'file-chunk',data:buf});
      offset+=buf.byteLength;
      $('sendProgress').value=Math.min(100,offset/f.size*100);
      // Small pause keeps mobile browsers responsive and avoids flooding.
      await new Promise(r=>setTimeout(r,5));
    }
    conn.send({type:'file-end'});toast('File sent');
  }catch(e){toast('File sending failed')}
  $('sendProgress').hidden=true;setEnabled();
}
$('createBtn').onclick=createRoom;
$('joinBtn').onclick=()=>joinRoom();
$('joinCode').addEventListener('input',e=>e.target.value=cleanCode(e.target.value));
$('joinCode').addEventListener('keydown',e=>{if(e.key==='Enter')joinRoom()});
$('copyCode').onclick=()=>copyText(room,'Code copied');
$('copyLink').onclick=()=>copyText(roomLink(),'Link copied');
$('shareBtn').onclick=async()=>{if(navigator.share){try{await navigator.share({title:'Sharely',text:'Join my Sharely room: '+room,url:roomLink()})}catch(e){}}else copyText(roomLink(),'Link copied')};
$('approveBtn').onclick=()=>{if(pending)acceptConnection(pending);pending=null};
$('rejectBtn').onclick=()=>{if(pending){pending.send({type:'rejected',reason:'Host rejected'});setTimeout(()=>pending&&pending.close(),300)}pending=null;$('approveBox').hidden=true;setStatus('Waiting for device')};
$('disconnectBtn').onclick=()=>{resetPeer();setStatus('Not connected');toast('Disconnected')};
$('sendText').onclick=()=>{const v=$('textInput').value.trim();if(!v){toast('Enter text');return}conn.send({type:'text',value:v});$('textInput').value='';toast('Text sent')};
$('showPass').onclick=()=>{const i=$('passInput');i.type=i.type==='password'?'text':'password';$('showPass').textContent=i.type==='password'?'Show':'Hide'};
$('sendPass').onclick=()=>{const v=$('passInput').value;if(!v){toast('Enter password');return}conn.send({type:'password',label:$('passLabel').value.trim(),value:v});$('passInput').value='';toast('Password sent')};
$('fileInput').onchange=()=>{const f=$('fileInput').files[0];$('fileInfo').textContent=f?f.name+' · '+formatSize(f.size):''};
$('sendFile').onclick=sendFile;
$('clearBtn').onclick=()=>{$('received').innerHTML='<p class="muted" id="emptyReceived">Nothing received yet.</p>'};
let scanStream=null,scanTimer=null;
function stopScan(){if(scanTimer)clearInterval(scanTimer);scanTimer=null;if(scanStream)scanStream.getTracks().forEach(t=>t.stop());scanStream=null;$('scanBox').hidden=true}
async function startScan(){
  if(!('BarcodeDetector' in window)){toast('QR scan not supported in this browser. Use code or link.');return}
  try{
    scanStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}});
    $('scanBox').hidden=false;const video=$('scanVideo');video.srcObject=scanStream;await video.play();
    const detector=new BarcodeDetector({formats:['qr_code']});
    scanTimer=setInterval(async()=>{
      try{
        const codes=await detector.detect(video);
        if(!codes.length)return;
        const raw=codes[0].rawValue||'';
        let code='';
        try{code=new URL(raw).searchParams.get('room')||''}catch(e){}
        if(!code)code=cleanCode(raw);
        if(code.length===8){stopScan();joinRoom(code)}
      }catch(e){}
    },350);
  }catch(e){stopScan();toast('Camera permission needed for QR scan')}
}
$('scanBtn').onclick=startScan;
$('stopScan').onclick=stopScan;
const q=new URLSearchParams(location.search).get('room');
if(q)$('joinCode').value=cleanCode(q);
setEnabled();
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
